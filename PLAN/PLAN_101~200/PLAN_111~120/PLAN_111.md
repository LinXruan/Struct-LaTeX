# PLAN 111 — 源码态行内悬浮窗与外显公式的所见即所得光标与严格选区提示

日期：2026-12-31

## 1. 需求与根因

- **痛点与需求**：
  1. 在实时预览（Live Preview）中以源码态编辑公式（包括关闭所见即所得、临时切至「源码」模式、Vim 非插入态、或引用块/Callout/非独占行等自动降级源码态）时，行内公式实时渲染弹窗（`$...$` / `\(...\)`）与外显公式渲染预览（`$$...$$` / `\[...\]`）均仅显示静态 MathJax 结果，缺乏实时视觉光标与源码选区联动高亮。
  2. 在源码态下拖选公式文本时，用户期望**严格完整对象选区提示**：仅当源码选区完整覆盖某个语法对象（`AtomObject` / `WordObject` / `BracketObject`）时才在渲染区将其标为选中；未选满的词元（如 `\al`）或外壳（如 `\frac{a+b}{c`、`(a+b`）不高亮外壳，而仅递归高亮内部已被完整选中的子对象，且不向外补宿、跨槽位不错误粘连。
  3. 当源码光标停留在不可拆分的词元/命令头/定界符/raw 槽内部（如 `\al|pha`、`\fr|ac{a}{b}`、`\textcolor{r|ed}{x}`、`x_|1`）时，需要提供用户可选策略（「弱化吸附边界」与「严格隐藏」），且绝不误跳入子槽位。
  4. 配置项需纳入「特殊设置」独立二级页面（对标「公式自动规范化」与「行内公式实时渲染弹窗」），为行内弹窗与外显公式提供独立开关及词元内光标模式选项；本期仅聚焦 Live Preview 下的纯视觉光标与选区提示，点击预览反控源码留待后续计划增量接入。
- **架构约束**：
  - 最大化复用 `src/visual/` 与 `src/editor/visual/` 既有单源投影 IR（`visualProjection`）、标注渲染（`buildAnnotatedRenderTex`）、停靠点（`collectCaretStops`）、marker 收集器（`collectUnitMarkerGroups`）、渲染生命周期（`VisualRenderController`）与几何/选区管线（`measureVisualGeometry` / `computeCaretRect` / `computeSelectionOverlay`），零特例补丁；
  - 外显公式预览须安全接管并精准抑制同位置 Obsidian 原生 `.math-block` 实时预览，杜绝双渲染与误藏相邻折叠公式块，并在不支持标注的 TeX（如 `\over` / `\def` / 自定义宏异常）下原地平滑降级为无标注原生渲染。

---

## 2. 目标语义与方案

### 2.1 纯视觉源码预览模型（`src/visual/`，零 Obsidian/DOM 依赖）
- **`src/visual/caretModel.ts`**：
  - 抽离并导出 `findExactCaretStopIndex(stops, relPos)`（仅命中 `offset === relPos` 或 `[rangeFrom, rangeTo]`，未命中返回 `-1`）；现有 `findCaretStopIndex` 先调用它再走最近距离兜底，保持原有行为 100% 不变。
- **`src/visual/selectionOps.ts`**：
  - 导出既有纯函数 `collectUnitMarkerGroups`，供严格源码选区直接复用全部 DOM marker 收集规则。
- **`src/visual/sourcePreviewModel.ts`（新增）**：
  - `resolveSourcePreviewCaret(tree, stops, relPos, mode)`：
    - 优先调用 `findExactCaretStopIndex(stops, relPos)`，命中返回 `{ stop, approx: false }`；
    - 未命中时，若 `mode === "hide"` 直接返回 `null`；若 `mode === "dim-boundary"`，沿 `MathTree` 查找包含 `relPos` 的最深对象（绝不跨入无关子槽位）：槽位夹缝（如 `\frac{a}|{b}`）吸附前槽尾 `prevSlot.bodyTo`（非 `raw` 槽），闭定界符内（如 `\rig|ht)`、`\en|d{...}`）吸附右外缘 `obj.coreTo`，其余词元/命令头/开定界符/raw 槽内（如 `\al|pha`、`\fr|ac`、`x_|1`、`{r|ed}`）吸附左外缘 `obj.coreFrom`，再经 `findExactCaretStopIndex` 映射到真实 `CaretStop` 并标记 `approx: true`（零虚拟停靠点）。
  - `collectStrictSourceSelectionRuns(tree, selFrom, selTo)`：
    - 将选区钳制到 `[0, tree.source.length]`，沿 `planVisualMathList` / `planVisualTextSlot` 递归遍历；
    - 所有对象遵循唯一统一谓词 `selFrom <= obj.coreFrom && selTo >= obj.coreTo`（文本槽空格按 `selFrom <= item.from && selTo >= item.to`）：
      - 完整覆盖 → 直接调用 `collectUnitMarkerGroups` 归集 marker（不向上抬升、不向外补宿；宿主完整选中时与同组从属物合并，宿主未选中时独立成 run 避免横跨未选中的 `\sum` 等宿主）；
      - 部分重叠且为非 raw 字面量 `BracketObject` → 刷新截断当前 run，递归进入重叠的非 `raw` 槽位独立收集（跨槽、遇到未选兄弟或 `\\` 均切分 run，防止跨层合框覆盖未选定界符/分式线）；
      - 部分重叠的非括号对象或不可见修饰符 → 跳过；最终无完整可见对象命中时返回 `[]`。

### 2.2 共享预览舞台（`src/editor/mathPreviewStage.ts`，新增）
- 统一构建分层 DOM：`.sl-preview-stage` → `.sl-preview-viewport` → `.sl-preview-canvas`（内含 z=0 `.sl-preview-selection-layer`、z=1 `.sl-preview-content`、z=2 `.sl-preview-caret`），滚动视口包裹整个画布使选区、内容与光标原生同步滚动零漂移。
- 直接复用 `VisualRenderController` 驱动标注 TeX 渲染、异步代次取消、离屏保护与 `ResizeObserver` 重测；遇 `annotatedTex === null` 或 `mjx-merror` 渲染失败时，在同容器内无缝回退渲染无标注原始 TeX 并隐藏覆层。
- 复用 `computeCaretRect`、`computeSelectionOverlay` 与抽离导出的 `syncRectPool`（`src/editor/visual/visualSelectionRenderer.ts`）同步光标（支持 `.is-approx` 弱化态与仅在位移时重置闪烁）与选区高亮；纯光标/选区变化时 0 次解析与 0 次 MathJax 重渲染；宽公式自动水平滚动跟随光标/选区端。
- 空槽位沿用与所见即所得一致的 `.mjx-sl-ph` 淡虚线占位框样式。

### 2.3 行内公式悬浮窗与外显公式双宿主接入
- **行内公式悬浮窗（`src/editor/inlineMathPreview*.ts`）**：
  - `InlineMathPreviewTarget` 补充 `contentFrom`、`contentTo`、`cursorEnabled`、`tokenCaretMode`、`parseAmbiguousBars`（不纳入 `selAnchor`/`selHead`，确保移动光标与框选时零 Tooltip 重建、零行占据重算）；
  - `InlinePreviewTooltipController` 改由 `MathPreviewStage` 驱动渲染与覆层同步，`update()` 内直接以 O(1) 同步光标/选区；当 `inlinePreviewCursorEnabled === false` 时退回纯原始 TeX 渲染。
- **外显公式预览（`src/editor/blockMathPreviewState.ts` + `src/editor/blockMathPreview.ts`，新增）**：
  - 仅在 Live Preview、非只读、单选区、`!isVisualMathActive(state)`、且位于**已闭合**块级公式（`region.isBlock && region.isClosed`）非空内容内时生效（自动跳过 Markdown 表格单元格，支持引用块/Callout 与列表缩进块级公式，全选整个 `$$...$$` 块时持续高亮，排除 `Ctrl+A` 全文选区）；
  - 在 `endLine.to` 以 `Prec.highest` 挂载 `Decoration.widget({ widget, block: true, side: 1 })`（类名 `.sl-block-preview`，不携带 `.math`/`.math-block` 以免与 Visual Math 点击拦截器及探针冲突）；失焦时保留预览块、仅隐藏光标，与 Obsidian 原生表现一致；
  - **位置校验精准抑制 Obsidian 原生 `.math-block` 实时预览**：由于真实 Obsidian 的实时预览 `.math-block` 与折叠态 `.math-block` 同带 `.edit-block-button`，伴随 `ViewPlugin` 在 `view.requestMeasure`（同帧绘制前）扫描 `.sl-block-preview` 相邻非行兄弟节点并以 `view.posAtDOM(el)` 严格校验位置确属当前编辑块（`blockFrom <= pos <= endLineTo`）再施加/清理 `.sl-native-block-preview-hidden`，实现零首帧闪影、零双渲染且绝不误藏紧邻的下一个折叠公式块。

### 2.4 特殊设置二级页面、持久化与国际化
- **`src/input/types.ts` & `src/settings/settingsNormalizer.ts`**：
  - 新增类型 `SourcePreviewTokenCaretMode = "dim-boundary" | "hide"` 与接口 `SourcePreviewCursorConfig`；
  - `PluginSettings` / `DEFAULT_PLUGIN_SETTINGS` 新增：
    - `inlinePreviewCursorEnabled: true`
    - `blockPreviewCursorEnabled: true`
    - `sourcePreviewTokenCaretMode: "dim-boundary"`
  - 向后兼容校验与非法值回退默认值。
- **`src/editor/editorRefresh.ts` & `src/main.ts`**：
  - 新增刷新作用域 `"blockMathPreview"` 并注册 `createBlockMathPreviewExtension`；`parseAmbiguousBars` 切换时一并刷新 `inlineMathPreview` 与 `blockMathPreview`。
- **`src/settings/sourcePreviewCursorSection.ts`（新增） & `src/settings/settingAboutAndSpecial.ts` & `src/settings/settingTab.ts`**：
  - 在「特殊设置」共享导航卡片新增第 3 行入口「源码预览光标与选区」（带状态点与动态摘要：`已启用 2/2 项` / `仅行内弹窗` / `仅外显公式` / `已关闭`），泛化 `SpecialSubPage = "inlineMathPreview" | "sourcePreviewCursor" | "normalization"`（桌面端面包屑 + 移动端滑屏栈）；
  - 二级页包含两张卡片：生效载体（行内弹窗开关 + 外显公式开关）与光标行为（词元内部光标显示方式下拉，两项全关时自动折叠隐藏）；
  - 递增 `BUILD_TAG`：`"195"` → `"196"`。
- **`src/i18n/{types,zh,en}.ts`** 与 **`tools/obs-debug/probes.mjs`**：补全中英双语文案与探针快照字段。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_111.md`：本计划文档。
- `src/visual/sourcePreviewModel.ts`：纯源码光标双模式解析与严格完整对象选区收集器。
- `src/editor/mathPreviewStage.ts`：行内与外显共享的标注渲染、测量与光标/选区覆层舞台。
- `src/editor/blockMathPreviewState.ts`：外显公式预览目标解析与状态转移纯函数（零 DOM 依赖）。
- `src/editor/blockMathPreview.ts`：外显公式块级预览 Widget、CM6 `StateField` 与原生 `.math-block` 位置校验抑制器。
- `src/settings/sourcePreviewCursorSection.ts`：「源码预览光标与选区」导航行、摘要格式化与二级设置页。
- `tests/visual/sourcePreviewModel.test.ts`：严格选区与双模式源码光标全场景单测。
- `tests/editor/blockMathPreviewState.test.ts`：外显公式预览目标解析、跨边界选区、表格/未闭合保护与状态转移单测。

### 修改
- `src/visual/caretModel.ts`：抽离并导出 `findExactCaretStopIndex`。
- `src/visual/selectionOps.ts`：导出既有 `collectUnitMarkerGroups`。
- `src/editor/visual/visualSelectionRenderer.ts`：导出既有 `syncRectPool`。
- `src/editor/editorRefresh.ts`：新增 `"blockMathPreview"` 刷新作用域。
- `src/editor/inlineMathPreviewState.ts`、`src/editor/inlineMathPreview.ts`、`src/editor/inlineMathPreviewView.ts`：接入 `MathPreviewStage` 实现行内悬浮窗光标与严格选区同步。
- `src/input/types.ts`、`src/settings/settingsNormalizer.ts`：新增 3 项配置字段与规范化校验。
- `src/settings/settingAboutAndSpecial.ts`、`src/settings/settingTab.ts`：注册二级设置页入口、路由并递增 `BUILD_TAG` 至 `"196"`。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：补全双语文案。
- `src/main.ts`：接入 `createBlockMathPreviewExtension` 与 `refreshBlockMathPreviewEffect`。
- `styles.css`：新增 `.sl-preview-*`、`.sl-block-preview`、原生预览隐藏类及共用 `.mjx-sl-ph` / `.mjx-sl-raw` 样式。
- `tools/obs-debug/probes.mjs`：补充外显预览与新设置字段探测信息。
- `tests/editor/inlineMathPreviewState.test.ts`、`tests/editor/editorCoreGuards.test.ts`、`tests/editor/mathJaxCacheAndPreview.test.ts`、`tests/editor/calloutCompat.test.ts`、`tests/settings/settingsNormalizerAndDrafts.test.ts`、`tests/settings/toolbarAndI18n.test.ts`：同步接口与新增配置/摘要断言。

### 删除
- 无（保持既有 `VisualMath` 与 `InlineMathPreview` 完整功能零破坏）。

---

## 4. 验证方式

1. **静态检查与单测门禁**：
   - 保持核心新增单文件 ≤300 行、单函数 ≤120 行，`src/visual/sourcePreviewModel.ts` 与 `src/editor/blockMathPreviewState.ts` 零 Obsidian/DOM 依赖；
   - `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 既定基线零新增）、`npm run build`（验证 `main.js` 未内联外部依赖）全部通过。
2. **自动化单测覆盖**：
   - 严格选区：单词元部分选中（`\al`）不亮、完整选中（`\alpha`）亮；普通括号 `(a+b` 仅亮 `a+b`、`(a+b)` 全亮；无花括号上下标 `x_1` 只选 `1` 不亮、选 `_1` 亮；分式 `\frac{a+b}{c` 仅亮 `a+b` 与 `c` 且切分独立 run；`\sum_{i=1}^{n}` 只选 `_{i=1}^{n}` 不盖住 `\sum`；文本槽空格与跨行矩阵 `\\` 切分；
   - 源码光标：合法停靠点精确命中；词元/命令头/raw 槽/闭定界符/槽位夹缝在 `dim-boundary` 模式下精准外缘吸附且绝不跳入子槽，在 `hide` 模式下严格隐藏；
   - 外显预览状态：闭合块级公式、引用块/Callout、全选块保持、拖入跨边界、`Ctrl+A` 放行、未闭合 `$$` 放行、表格单元格放行、失焦保留预览、只读与 VisualMath 激活自动清除；
   - 设置校验与摘要格式化、中英字典键对齐。
3. **本机部署与真机 CDP 实测**：
   - 部署至 `TestObsidian`，使用 `node tools/obs-debug/cli.mjs` 拉起独立调试分身，先跑全量官方回归剧本（`run --all`）确认零回归；
   - 真机实测：行内悬浮窗（上方/下方、占行/悬浮）光标移动、部分/完整对象拖选、词元内两种光标模式切换；外显公式 `$$...$$` 光标与选区、原生 `.math-block` 无双渲染且紧邻第二块不被误藏、临时切「源码」与 Callout 内外显公式预览、宽公式横滚跟随、`\over` 降级无报错、关闭开关即时退回原生 `.math-block` 以及「特殊设置 → 源码预览光标与选区」二级页交互，确认控制台零报错、测试库零残留。

---

## 5. 回退方案

- 新配置项全部向后兼容且带独立开关：用户可在「特殊设置 → 源码预览光标与选区」中随时关闭行内或外显开关立即退回原纯预览 / Obsidian 原生 `.math-block`；代码层面可通过 Git 回退本计划新增与修改文件恢复至 `195_pl_110`。
