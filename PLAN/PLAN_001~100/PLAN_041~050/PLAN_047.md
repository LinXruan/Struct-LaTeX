# PLAN 47 — 所见即所得四项架构统一与 12 项缺陷根治

日期：2026-12-14

## 1. 需求与根因

基于 `143_pl_46` 后的全面代码排查及 Obsidian `1.15.1`（MathJax `4.1.2`）DOM 实测，定位出所见即所得链路中 12 项具体缺陷。遵循「纯粹对象、零特例、删除优先、分层解耦」原则，这些缺陷并非孤立表象，而是集中在 4 处架构分裂：

1. **解析层将原子前缀语法拆散并在文本槽误用数学语法（根因覆盖 4 项渲染与红字缺陷）**：
   - `builder.ts` 在 `textMode === true` 下仍把 `_`/`^` 与 `'` 按数学脚本/附着撇号解析，导致 `\text{foo_1}`、`\text{foo_{1}}`、`\text{don't}` 渲染崩溃或 DOM marker 失配；
   - `tokenizer.ts` 仅合并 `\left`/`\right` + 定界符，而将 `\bigl(`、`\bigr)`、`\bigm|`、`\middle|` 与 `\not=`/`\not\in` 拆散，逼着 `autoDelimResolver.ts` 与 `bracelessNormalizer.ts` 维护冗长特判表，且导致 `\bigl(...\bigr)` 与 `\left(a\middle|b\right)` 全员报红、`\not=` 退化为零宽 `⧸` 并可被行内软换行撕裂；
   - `commandTable.ts` 误将 `\color` 设为 2 参（标准 MathJax 语法为 1 参样式开关 `\color{red} x`）；`bracketBuilders.ts` 的 `tryBuildScript` 遇到 `a_\mathbb{R}` / `e^\frac{1}{2}` 时直接截断命令名而丢弃其花括号参数，触发红字报错。
2. **视觉层对附着撇号与文本槽引入特例分支（根因覆盖 `f'(x)` 光标错位与 `\text{}` 吞空格/跳空格）**：
   - `renderTexBuilder.ts` 对 `isAttachedPrime(obj)` 直接输出裸 `'`（无 DOM marker），`caretModel.ts` 与 `selectionOps.ts` 也同步跳过 `isAttachedPrime`，导致 `f'|(x)` 光标画在 `f|'(x)`、`f''(x)` 停靠点完全重叠、选区高亮漏掉 `'`；
   - `renderTexBuilder.ts` 的 `delim`/`group` 分支未按 `slot.textMode` 分发，吞掉 `\text{f(a b)}` 与 `\text{{a b}}` 内全部空格；
   - `VisualNavigator.moveHorizontal` 绕道 `jumpResolver`（为源码结构跳转跳过 `textMode` 空格），导致所见即所得下 `\text{hello world}` 左右方向键越过空格及相邻字符。
3. **空行内公式与隐藏 `$`/`$$` 定界符缺乏单一契约（根因覆盖 `$|$` 死锁与首尾删坏公式）**：
   - `findEmptyInlinePairRegion` 仅存在于 `visualRegionLocator.ts` 而不在 `mathRegion.ts`，导致 `$|$` 下 `Tab` 跳不出且 `smartInput`/触发器误判 `inMath = false`；
   - `VisualEditSession` 的 `deleteBackwardFallback` / `deleteForwardFallback` 未将删除范围钳制在 `[contentFrom, contentTo]` 内，非空公式首尾按 `Backspace`/`Delete` 会直接啃掉隐藏的 `$`/`$$` 定界符，且 `Delete` 在结构前仅单字符破坏结构。
4. **几何命中、控件判等与容器裁剪边界（根因覆盖 4 项微瑕）**：
   - `hitTestCaretStop` 在行内软换行折断处未兼顾次行首 `rightRect.left`，点击次行首词左半侧易落到词后；
   - `findVerticalCaretStop` 硬编码 `5px` 阈值，导致小字号嵌套脚本内 `↑`/`↓` 失效；
   - `VisualMathWidget.eq()` 未比较 `source`，同长度文本重排会滞留旧 `stops`；
   - `exitVertically` 未按 `isStandaloneBlockMath` 区分行内 `$$x$$`；超宽块级公式水平滚动时未在 `.sl-visual-block` 上水平裁剪，出界光标与高亮会悬空溢出容器。

---

## 2. 目标语义与方案

### 2.1 Pillar 1 — 解析层归位（`src/parser/`）
- **`src/parser/builder.ts`**：`buildRange` 在 `textMode === true` 时禁用 `script_op`、`prime` 与 `POSTFIX_MODIFIER_COMMANDS` 的数学依赖解析，令文本槽内 `_`/`^`/`'` 回归纯粹 `AtomObject`；未配对的尺寸定界符（`pairKey?.startsWith("sized_")`）降级为合法单个 `WordObject`（如半开区间 `\bigl[a, b)`）而非逐字拆散。
- **`src/parser/commandTable.ts` & `tokenizer.ts`**：
  - `\color` 修正为 `{ mandatory: 1 }`；共享手动尺寸定界符前缀表；
  - `tokenizer.ts` 将前缀定界符统一泛化：`\left`/`\right` 保持 `left_delim`/`right_delim`；`\bigl`/`\Bigl`/`\biggl`/`\Biggl` 与 `\big`/`\Big`/`\bigg`/`\Bigg` 配对开闭定界符生成带分级 `pairKey`（`sized_big` 等）的 `delim_open`/`delim_close`；`\bigm`/`\Bigm`、对称 `\big|` 与 `\middle|` 读作单一完整 `command` token；`\not` + 紧随可否定关系符号/无参命令读作单一 `command` token（如 `\not=`、`\not\in`、`\not\equiv`）。
- **`src/parser/autoDelimResolver.ts`**：**删除** `MANUAL_LEFT_SIZE_COMMANDS`、`MANUAL_RIGHT_SIZE_COMMANDS` 及前驱/尾节点特判补丁（`\bigl(` 已自然区别于裸 `(`）。
- **`src/parser/bracketBuilders.ts` & `src/visual/bracelessNormalizer.ts`**：`tryBuildScript` 遇到后接带参命令（如 `a_\mathbb{R}`、`e^\frac{1}{2}`）时复用 `tryBuildCommandBracket` 构造成无花括号 `script` 括号节点；`bracelessNormalizer` 识别该类无花括号 `script` 括号并自动补全为 `a_{\mathbb{R}}`、`e^{\frac{1}{2}}`。

### 2.2 Pillar 2 — 视觉模型去特例化（`src/visual/` & `visualNavigation.ts`）
- **删除 `isAttachedPrime` 在光标与选区层的特殊排除**：
  - `renderTexBuilder.ts`：在 `renderObjectList` 中将紧邻同宿主的连续上标附属（`'` 与 `^` 脚本，且包含至少一个附着 `'`）合并输出为单个 `^{...}`，其中每个 `'` 携带独立 `\class{mjx-sl-o mjx-sl-id-<id>}{\prime}`（如 `f'(x)`、`f''(x)`、`f'^{2}`、`f'_{1}`、`f_{1}'`）。
  - `caretModel.ts`：删除 `getObjectEdgeMarker` 中的 `isAttachedPrime` 排除与下方专属特判，让所有带 `obj.host` 的可见附属走同一套 `clusterMarkers` 追加与 `hostMarker` 行高维持逻辑。
  - `selectionOps.ts`：删除 `collectObjectTreeMarkers` 中的 `isAttachedPrime` 排除，使 `f'` 选区自动完整高亮 `'`。
- **统一槽位分发与无盒开关透传**：
  - `renderTexBuilder.ts` 抽出唯一 `renderSlot(slot, slotKey, inEnv)` 供 `delim`/`group`/`cmd` 全量复用；
  - `visualTreeModel.ts` 将 1 参 `\color{...}` 纳入 `isInvisibleModifier`（从 `RAW_FIRST_SLOT_COMMANDS` 移除）直接无盒透传；新增 `isMiddleDelimWord` 在 `\left...\right` 中无盒透传并在 `caretModel` 两侧断开 marker 粘连。
- **`VisualNavigator.moveHorizontal`**：直接按 `this.active.stops` 严格单调步进，越界则水平退出，与源码 `Tab` 结构跳转完全解耦，彻底修复 `\text{hello world}` 空格跳过且零重复解析。

### 2.3 Pillar 3 — 数学区与隐藏定界符单一契约（`src/editor/`）
- **`src/editor/mathRegion.ts` & `visualRegionLocator.ts`**：将 `findEmptyInlinePairRegion` 上移并合入 `findMathRegion`，删除 `visualRegionLocator.ts` 中的重复实现，统一视觉编辑、`Tab` 跳转、智能输入与输入触发器对 `$|$` 的判定。
- **`src/parser/deleteResolver.ts` & `src/editor/visual/visualEditSession.ts`**：
  - 新增纯函数 `resolveForwardStructuralDelete(tree, relPos)`：查找在 `relPos` 处立即开始的可见结构对象（括号、词或带依赖的原子），复用 `computeDeleteClosureSpan` 返回原子前向删除范围；
  - `VisualEditSession`：`deleteBackwardFallback` 钳制于 `contentFrom` 内不啃隐藏开头 `$`/`$$`；`deleteForwardFallback` 钳制于 `contentTo` 内不啃隐藏结尾 `$`/`$$`，并优先调用 `resolveForwardStructuralDelete` 实现对称前向结构删除。

### 2.4 Pillar 4 — 几何命中、控件保鲜与容器裁剪
- `src/editor/visual/geometryMap.ts`：`hitTestCaretStop` 在软换行折断处同时评估次行首 `rightRect.left`；`findVerticalCaretStop` 最小纵向差改为 `Math.max(2, Math.min(5, cur.height * 0.3))`。
- `src/editor/visual/visualMathWidget.ts`：`eq()` 增加 `this.data.source === other.data.source`。
- `src/editor/visual/visualNavigation.ts`：`exitVertically` 改用 `isStandaloneBlockMath(doc, region)`。
- `styles.css`：`.sl-visual-math.sl-visual-block` 增加 `overflow-x: clip; overflow-y: visible;`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"144"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_047.md`：本计划文档。

### 修改
- `src/parser/commandTable.ts`、 `tokenizer.ts`、 `builder.ts`、 `bracketBuilders.ts`、 `autoDelimResolver.ts`、 `deleteResolver.ts`
- `src/input/dialectConverter.ts`（适配 `\not<unicode>` 复合 token 转换，如 `\not∈` → `\not\in`）
- `src/visual/visualTreeModel.ts`、 `bracelessNormalizer.ts`、 `renderTexBuilder.ts`、 `caretModel.ts`、 `selectionOps.ts`
- `src/editor/mathRegion.ts`、 `src/editor/visual/visualRegionLocator.ts`、 `visualNavigation.ts`、 `visualEditSession.ts`、 `visualMathWidget.ts`、 `geometryMap.ts`
- `styles.css`
- `src/settings/settingAboutAndSpecial.ts`
- `tests/`：新增并更新覆盖 4 大块及全部 12 项缺陷的自动化单测。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、所有改动 `.ts` 文件 `npx eslint` 与 `npm run build` 全部通过，确认 `main.js` 未内联外部依赖。
2. 自动化单测覆盖：
   - `f'(x)` / `f''(x)` / `f'_1(x)` / `f_{1}'(x)` / `f'^2` / `(a)'` 的合并上标渲染、独立光标定位与选区高亮；
   - `\text{hello world}` 左右方向键不跳空格、`\text{f(a b)}` / `\text{{a b}}` / `\text{foo_1}` / `\text{foo_{1}}` / `\text{don't}` 渲染与光标全对齐；
   - `\not=` / `\not\in`、`\bigl(...\bigr)` / `\bigl[a,b)` / `\bigm|`、`\left(a\middle|b\right)`、`\color{red} x`、`a_\mathbb{R}` / `e^\frac{1}{2}` 全程无误报红字且 MathJax 零报错；
   - `$|$` 被 `findMathRegion` 识别并支持 `Tab` 跳出与数学域智能输入；非空公式首尾 `Backspace`/`Delete` 不破坏隐藏 `$`/`$$` 且支持对称前向结构删除；
   - 软换行次行首点击、小字号纵向导航、`VisualMathWidget.eq` 源码变化检测与非独占 `$$x$$` 垂直退出。
3. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\` 供用户实机验收。

---

## 5. 回退方案

- 本次不修改任何持久化配置结构与文件格式；如需回退，直接 `git checkout` 回 `143_pl_46`（`dded08e`）并重新构建即可。
