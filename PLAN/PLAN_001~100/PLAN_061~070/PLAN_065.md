# PLAN 65 — 极简重构 Callout/引用块与非独占块级公式兼容架构并修复多重缺陷

日期：2026-12-19

## 1. 需求与根因

- **需求**：修复用户反馈的引用块/Callout 公式双渲染与拉长光标缺陷（`> $$\sin\left(x+1\sum\right)$$` 同屏渲染两遍且光标高度异常拉长），同时遵循「极简、少补丁、少特例」原则对引用块/Callout 兼容架构进行重构与删除优先收敛，并顺手修复全链路审计发现的边界 bug；按双轨版本规范将 `BUILD_TAG` 从 `"152"` 递增至 `"153"`（保持发布版本 `1.2.1` 不变）。
- **根因**：
  1. **非独占块级公式误挂行内视觉组件（截图双渲染 + 拉长光标主因）**：
     - `PLAN_64` 允许普通单行引用块 `> $$...$$`（以及 `- $$...$$`、缩进 `  $$...$$`、`foo $$...$$` 和漏判的 Callout 如 `- > [!note]`、`> [!note]标题`、超过 500 行的 Callout）通过 `findActiveVisualRegion` / `findAdjacentClosedMathRegion`；
     - 因 `isStandaloneBlockMath` 返回 `false`，`visualMathField` 将 `<mjx-container display="true">` 包裹在 `.sl-visual-inline` / `.sl-passive-inline` 行内组件内塞进 `.cm-line`：不仅破坏行高与光标测量，还无法命中 `styles.css` 中的 `.sl-visual-block + .math-block { display: none; }` 隐藏规则，导致 Obsidian Live Preview 在下方再次渲染出一份完全相同的显示公式。
  2. **Callout 与普通引用块脆弱双轨拆分**：
     - `isLineInCallout` 通过 500 行上限正则回溯 `CALLOUT_HEADER_RE`，在超长 Callout、列表嵌套 Callout（`- > [!note]`）、无空格标题（`> [!note]标题`）、引用块内围栏代码块包含 `[!note]` 文本、空 `>` 行后的普通段落等场景均会出现误判或漏判，同时留下普通 `> $$...$$` 的双渲染缺陷。
  3. **审计发现的 6 项额外边界缺陷**：
     - `findEmptyMathBlockDeleteSpan` Case 2 在闭合非空多行块开头 `> $$|\n> x\n> $$` 会误删开界 `$$`，在闭合空块开头 `> $$|\n> \n> $$` 只删开界留下孤立闭合 `$$`；
     - `isPosInsideMathTree` 空行向上穿透仅拦截了 `curQuoteDepth === 0 && prevQuoteDepth > 0`，漏防 `curQuoteDepth !== prevQuoteDepth`（如 `$$\na\n\n> |`、`> > $$\n> > a\n> |`）；
     - `isQuotePrefixNode` 未校验引用深度下限（`info.depth < expectedQuoteDepth`），未闭合的内层 `> > $$` 可能扫描穿入外层 `> ` 行；
     - `flattenMultilineInsertForBlockquote` 在 `cursorOffset` 不在两处 `\n` 之间时对外层 `$$ ` / ` $$` 修剪不对称；
     - `visualMathInteractions.ts` 中 `interceptMathPointer` 在 `mathEl` 命中非资格区域（如引用块/列表 `.math-block`）时直接 `return`，未重置 `wantsFocus` / `pendingClick` / `pendingDrag`；
     - `mathRegion.ts` 已膨胀至 499 行（超过项目 300 行目标）。

---

## 2. 目标语义与方案

1. **极简重构 `src/editor/blockquoteContext.ts`（零 Obsidian/DOM 依赖）**：
   - **删除** `CALLOUT_HEADER_RE`、`MAX_CALLOUT_SCAN_LINES`、`isLineInCallout`、`isPosInCallout` 与 `isMultilineBlockquoteRegion`；
   - 新增统一行级引用解析 `LineBlockquoteInfo` 与 `getLineBlockquoteInfo(lineText)`，一次正则同时兼容普通/嵌套/缩进/列表嵌套引用（如 `> `、`> > `、`  > `、`- > `、`1. > `），并提供 `continuationPrefix`（列表项续行以等宽空格替代列表标记）；`extractBlockquotePrefix`、`stripBlockquotePrefix`、`getBlockquoteDepth` 均退化为其薄包装；
   - 新增 `isLineInBlockquote` / `isPosInBlockquote`：O(1) 判定引用行，仅在普通非空行按 CommonMark 规则向上回溯（上限 `200` 行）识别懒延续（且空 `>` 行不再错误承接懒延续，标题/围栏代码/列表/分割线均终止懒延续）；
   - `isQuotePrefixNode` 增加深度下限校验（`info.depth < expectedQuoteDepth`）与 `to <= line.from + info.prefixLen` 严格边界；
   - `flattenMultilineInsertForBlockquote` 改为合并后再对称修剪外层 `$$` 内部首尾空白，并精确映射任意 `cursorOffset`。
2. **拆分 `src/editor/mathRegionScan.ts` + `src/editor/mathRegion.ts` 并修复边界 bug**：
   - 将纯树扫描与区域边界函数迁入 `mathRegionScan.ts`，`mathRegion.ts` 保留全部原对外导出（re-export），两个文件均保持精简（≤300 行）；
   - `isPosInsideMathTree` 改用 `getLineBlockquoteInfo(line.text).prefixLen`，空行向上穿透改为严格要求 `prevQuoteDepth === curQuoteDepth`；
   - `findEmptyMathBlockDeleteSpan` Case 2 改用 `getLineBlockquoteInfo(line.text).prefixLen`，且仅在 `!closedBlock || !closedBlock.isClosed` 时才删除单独 `$$`，使闭合空块交由 Case 3 整块删除、闭合非空块安全返回 `null`。
3. **单一视觉资格门控与删除特判**：
   - `src/editor/visual/visualRegionLocator.ts`：引入唯一门控 `isVisualEligibleRegion(state, region)`——要求公式已闭合、不在引用块/Callout 内（`!isPosInBlockquote`），且所有块级公式必须满足 `isStandaloneBlockMath(state.doc, region)`（从根源消除一切非独占块级公式双渲染与行内拉长光标，零 CSS 特判）；
   - `findActiveVisualRegion`、`findAdjacentClosedMathRegion` 与 `resolveRegionFromClickedMathEl` 全部复用 `isVisualEligibleRegion`（保留 `.cm-callout` DOM 守卫）；
   - `src/editor/visual/visualEditSession.ts`：**删除** `extractBlockquotePrefix` 与 `insertEnter()` 中的 `inBlockquote` 特判（能进入视觉编辑的块级公式现保证均为顶层独占块）；
   - `src/editor/visual/visualMathInteractions.ts`：抽出 `resetPointerIntent(isClick)`，在 `!mathEl`、`!region`、`isRegionCoveredBySourceRange` 与 `!canRenderVisualTree` 提前返回前统一清理过期点击/聚焦状态。
4. **同步输入与跳转引用前缀信息**：
   - `src/editor/smartInput.ts`：`dispatchInputAction` 改用 `getLineBlockquoteInfo(fromLine.text).prefixLen`；
   - `src/editor/smartJump.ts`：`resolveMathBlockLeftExit` / `resolveMathBlockExit` 改用 `getLineBlockquoteInfo`，使用 `continuationPrefix` 统一处理顶层、`> $$x$$` 与 `- > $$x$$` 列表嵌套引用。
5. **内部版本号递增**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 从 `"152"` 递增至 `"153"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_065.md`：本计划文档。
- `src/editor/mathRegionScan.ts`：从 `mathRegion.ts` 拆出的 HyperMD 数学区扫描与基础判定纯模块。

### 修改
- `src/editor/blockquoteContext.ts`：删除 Callout 特判回溯，统一为 `getLineBlockquoteInfo` / `isLineInBlockquote` / `isPosInBlockquote`，加固 `isQuotePrefixNode` 与对称 `flattenMultilineInsertForBlockquote`。
- `src/editor/mathRegion.ts`：瘦身并 re-export `mathRegionScan.ts`，修复 `findEmptyMathBlockDeleteSpan` Case 2 误删闭合块开界 bug。
- `src/editor/visual/visualRegionLocator.ts`：统一 `isVisualEligibleRegion` 门控（排除引用块与一切非独占块级公式）。
- `src/editor/visual/visualEditSession.ts`：删除 `insertEnter()` 的引用块特判。
- `src/editor/visual/visualMathInteractions.ts`：抽出 `resetPointerIntent` 清理提前返回分支的过期焦点意图。
- `src/editor/smartInput.ts`：改用 `getLineBlockquoteInfo`。
- `src/editor/smartJump.ts`：改用 `getLineBlockquoteInfo` 与 `continuationPrefix`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"153"`。
- `tests/editor/calloutCompat.test.ts`：全面更新并扩充回归用例。

### 删除（模块内符号）
- `blockquoteContext.ts` 中 `CALLOUT_HEADER_RE`、`MAX_CALLOUT_SCAN_LINES`、`isLineInCallout`、`isPosInCallout`、`isMultilineBlockquoteRegion`；
- `visualEditSession.ts` 中 `inBlockquote` 分支与 `extractBlockquotePrefix` 引用。

---

## 4. 验证方式

1. 全库检索确认无 `isLineInCallout`、`isPosInCallout`、`isMultilineBlockquoteRegion` 残留。
2. `npm run typecheck`、`npm test`、全部新增/修改 `.ts` 文件 `npx eslint`、`npm run build` 全绿，且产物 `main.js` 未内联 `obsidian`、`electron`、`@codemirror/*`、`@lezer/*`。
3. `tests/editor/calloutCompat.test.ts` 覆盖：
   - `getLineBlockquoteInfo`（单层/嵌套/缩进/列表嵌套 `- > ` 与 `1. > `）与 `isLineInBlockquote` / `isPosInBlockquote`（超 500 行 Callout、无空格标题、列表嵌套、真懒延续、空 `>` 后普通段、标题/代码/列表/分割线中断）；
   - 截图回归 `> $$\sin\left(x+1\sum\right)$$` 以及 `> $x$`、`> $$|$$`、`- $$x$$`、`  $$x$$`、`foo $$x$$`、`- > [!note]\n  > $x$` 均被 `findActiveVisualRegion` 与 `findAdjacentClosedMathRegion` 拒绝，而顶层 `$x$`、独占 `$$x$$` / `$$\nx\n$$` / `$$|$$` 正常启用；
   - `isQuotePrefixNode` 深度下限、`isPosInsideMathTree` 空行深度匹配、`findEmptyMathBlockDeleteSpan` Case 2 修复、对称 `flattenMultilineInsertForBlockquote`、以及 `smartInput`/`smartJump` 对列表嵌套引用的处理。
4. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\` 供用户真机实测。

---

## 5. 回退方案

- 不涉及任何持久化配置格式或外部接口变更；如需回退，直接 `git checkout` 至提交 `d76da94`（或 `242bbc7`）并重新执行 `npm run build` 即可。
