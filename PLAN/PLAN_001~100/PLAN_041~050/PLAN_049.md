# PLAN 49 — 所见即所得临时源码模式与 PC 端块级公式源码按钮接入

日期：2026-12-14

## 1. 需求与根因

### 1.1 所见即所得缺少「临时切回源码编辑」能力
- **需求**：开启「所见即所得」后，在聚焦某个公式时，用户仍需要临时查看/修改该公式的原始 LaTeX 源码（桌面端右键菜单新增「源码」项；移动端光标操作胶囊新增「源码」项），期间由未开启所见即所得时的全部编辑能力全权接管；当光标/选区离开该公式区间时自动退回所见即所得渲染态。
- **架构契合点**：当前编辑器层已有统一的 `visualField`（`StateField<VisualFieldValue>`）总控装饰器、`visualMathActiveFacet`（`isVisualMathActive(state)`）以及专注切焦桥接（`handoffVisualFocusOnDestroy`）。在 `VisualFieldValue` 中引入单一 `sourceRange` 状态即可零补丁完成全局让权。

### 1.2 PC 端 Obsidian 块级公式右上角 `</>` 按钮失效
- **根因**：`visualMathInteractions.ts` 中 `interceptMathPointer` 此前直接放行 `.edit-block-button` 的点击事件；Obsidian 将光标置入块级公式后，`visualField` 立即在同一帧用 `VisualMathWidget` 或 `PassiveMathWidget` 重新覆盖 `[blockFrom, blockTo]`，导致按下 `</>` 按钮后源码被立即吞掉、无法显现。

---

## 2. 目标语义与方案

### 2.1 单一 `sourceRange` 临时源码状态机（`visualRegionLocator.ts`、`visualMathField.ts`）
1. **状态字段与 Effect**：
   - `VisualSourceRange = { from: number; to: number }` 固定锚定公式完整闭区间 `[region.blockFrom, region.blockTo]`。
   - 新增 `enterVisualSourceModeEffect` 与统一入口 `VisualMathRuntime.enterSourceMode(view, region, anchorPos?)`。
2. **随文档编辑自动追踪**：
   - 每次 `tr.docChanged` 通过 `tr.changes.mapPos(from, 1)` 与 `tr.changes.mapPos(to, -1)` 映射 `sourceRange`：在公式内部增删会自适应伸缩区间，在定界符外侧输入不会吞进外侧正文；若 `from >= to`（整块被删空）则归 `null`。
3. **完全让权与自动退回**：
   - 当 `sourceRange` 非空且当前选区所有范围均落在 `[sourceRange.from, sourceRange.to]` 内时，`computeVisualFieldValue` 直接返回 `{ ...EMPTY_FIELD_VALUE, sourceRange }`（无装饰器、`active: false`）。
   - 此时 `isVisualMathActive(state)` 自动变为 `false` 且焦点回到原生 `view.contentDOM`，智能输入、结构删除、四向光标跳转、彩虹括号、奇数竖线标红、行内公式预览弹窗、块级底部预览与撤销栈**零改动全权接管**；窗口短暂失焦（右键菜单、移动端工具栏、切窗对照）不强行退出。
   - 一旦光标/选区移出 `[sourceRange.from, sourceRange.to]`，或切出 Live Preview / 只读 / `refreshVisualMathEffect`，`sourceRange` 立即归 `null` 并无缝退回渲染态。

### 2.2 三个统一入口、文案精简与零延迟切焦
1. **PC 端右键菜单（`visualActionMenu.ts`）**：移除「粘贴」与下方项之间的分割线，将原「全选」改名为「选择」（`Select`），并在末尾新增「源码」菜单项（`code-2` 图标），保留当前光标或选区原地切换为源码模式。
2. **移动端光标胶囊（`visualActionPill.ts`）**：以声明式描述符精简按钮管理，同步将「全选」改名为「选择」并在右侧新增「源码」项（折叠态 `粘贴 | 选择 | 源码`，选区态 `剪切 | 复制 | 粘贴 | 选择 | 源码`）。
3. **移动端切源码性能优化（`visualMathField.ts`、`inlineMathPreview.ts`）**：
   - `enterSourceMode` 在 `view.dispatch()` **之前**同步把焦点从 `.sl-visual-proxy` 交还 `view.contentDOM`（`preventScroll: true`）并始终显式传递 `selection`（`scrollIntoView` 仅在变更 `anchorPos` 时开启），避免在 `DocView.update()` 卸载不可编辑组件中途切焦触发 Android Chromium `blur`/`focus` 键盘重连及 CM6 10ms `updateForFocusChange` 二次刷新；
   - `inlineMathPreview.ts` 在切换源码弹出实时预览浮窗时，命中 `getCachedTexDom` 立即显示，未命中缓存时通过 `requestAnimationFrame` 延后至源码首帧绘制后排版，消除切换瞬间的 MathJax 主线程阻塞。
4. **接入 PC 端块级公式 `.edit-block-button`（`visualMathInteractions.ts`、`visualRegionLocator.ts`）**：
   - 通过 `resolveMathBlockFromEditButton` 精准识别归属 `.math-block, .math, .cm-math` 的 `.edit-block-button`（不误伤 Callout/代码块等其他嵌入块的按钮）；
   - `mousedown` 阻断默认全选展开，`click` 时调用 `enterSourceMode(view, region, resolveSourceEntryPos(doc, region))` 落标至公式正文首行起始处并展开源码（聚焦态 `.sl-visual-block` 不额外绘制重复按钮）。
5. **交互边界护栏**：
   - `createBoundaryArrowExtension` 在 `sourceRange` 激活时放行，避免在源码模式定界符边缘按 `←`/`→` 被再次劫持回渲染态；
   - `interceptMathPointer` 命中当前正在源码模式中的同一块级公式（含底部预览）时放行，点击其他公式则正常切换并自动收起旧公式源码。

### 2.3 国际化与内部版本号
- `src/i18n/types.ts`、`zh.ts`、`en.ts` 新增 `"visual.action.source"`（`源码` / `Source`），并将 `"visual.action.selectAll"` 文案调整为 `选择` / `Select`。
- `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增至 `"146"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_049.md`：本计划归档文档。
- `tests/visual/visualSourceMode.test.ts`：临时源码区间映射、选区退出判定、入标位置与 `.edit-block-button` 识别单测。

### 修改
- `src/editor/visual/visualRegionLocator.ts`：新增 `VisualSourceRange`、`mapVisualSourceRange`、`isSelectionInsideSourceRange`、`isRegionCoveredBySourceRange`、`resolveSourceEntryPos`、`resolveMathBlockFromEditButton`。
- `src/editor/visual/visualMathField.ts` & `visualMathWidget.ts`：新增 `enterVisualSourceModeEffect`、`sourceRange` 状态追踪及 `VisualMathRuntime.enterSourceMode`。
- `src/editor/visual/visualMathInteractions.ts`：接入块级 `.edit-block-button` 及源码态边界方向键/底部预览点击放行。
- `src/editor/visual/visualActionMenu.ts`、`visualActionPill.ts`、`visualWidgetSession.ts`：桌面右键菜单、移动端胶囊与组件回调新增「源码」项。
- `src/editor/inlineMathPreview.ts`：未命中缓存的行内公式预览延后至 `requestAnimationFrame` 排版。
- `src/i18n/types.ts`、`zh.ts`、`en.ts`：新增 `visual.action.source` 并更新 `visual.action.selectAll` 文案。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 更新为 `"146"`。
- `tests/visual/visualOverlayAndTouch.test.ts`：补全 `VisualActionPill` 第 5 项「源码」按钮与触发断言。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、改动 `.ts` 文件 `npx eslint`、`npm run build` 全部通过，确认 `main.js` 未内联外部依赖。
2. 自动化单测覆盖：
   - `mapVisualSourceRange` 内外编辑映射与空区间归零；
   - `isSelectionInsideSourceRange` 单/多光标边界判定；
   - `resolveSourceEntryPos` 单行/多行/空块入标位置；
   - `resolveMathBlockFromEditButton` 区分数学块与非数学嵌入块；
   - `VisualActionPill` 5 按钮渲染与点击「源码」触发 `onShowSource`。
3. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\` 供用户实机验收。

---

## 5. 回退方案

- 不涉及任何持久化配置字段变更；如需回退，直接 `git checkout` 回 `145_pl_48`（`02882a2`）并重新构建即可。
