# PLAN 116 — 嵌套编辑器宿主抽象与 Markdown 表格全面兼容收敛（`pl_112` 及跨提交联动修复）

日期：2027-01-01

## 1. 需求与根因

- 审计基线 `d8373c0` 对 `pl_112`（嵌套编辑器宿主与表格兼容）及其与 `pl_109`/`pl_111` 的交叉面复核出 **9 项缺陷**（`BUG-10`、`BUG-11`、`BUG-12`、`BUG-35`、`BUG-61`、`BUG-62`、`BUG-63`、`BUG-81`、`BUG-82`）。
- **核心根因**：
  1. **表格单行退出漏接上下文**：`smartJump.ts` 的 `resolveMathBlockLeftExit` / `resolveMathBlockExit` 未接入 `isPosInMarkdownTable`，导致单元格内 `$$y^2$$`、GFM 表格行与引用块表格行左右退出插入真实 `\n` 撕裂表格或生成 `<br>`（`BUG-10`）。
  2. **嵌套宿主滚动/视口/所有权抽象不完整**：
     - 行内预览弹窗直接读写窄小且 `overflow-y: hidden` 的单元格 `cellView.scrollDOM`、缺少 `.cm-table-widget` 横滚与外层 `.cm-scroller` 监听、未在单元格内降级非占行浮动且 iOS/Canvas 下 `position: absolute` 会被单元格裁切（`BUG-11`）；
     - `blockPreviewField` 初始早于 `ViewPlugin` 且漏听 `setTableCellEditorEffect`，且 `syncHostState` 缺少 DOM 所有权校验（`BUG-12`）；
     - `VisualWidgetSession` 表格横滚监听在 detached 构造期永久漏绑，且漏听非冒泡 `cellView.scrollDOM` 横滚（`BUG-35`）；
     - `editorHostContext.ts` 在 `view.dom` 脱离表格祖先时误降级 `true → false`（`BUG-61`）、`resolveVisualHandleScrollContainer` 未限定表格且爬至最外层 `.cm-scroller`（`BUG-62`）、`resolveActiveEditorView` 依赖未公开 `editor.activeCM` 且未判 `isConnected !== false`（`BUG-63`）；
     - `liveViews.dispatchEffects()` 遇 `!view.dom.isConnected` 永久剔除存活 `EditorView`（`BUG-81`）；
     - `styles.css` 相邻隐藏选择器未限定 `.cm-math`/排除非数学嵌入块，可能误藏紧邻 `$$a$$` 的表格或 Callout（`BUG-82`）。

## 2. 目标语义与方案

### 2.1 宿主上下文与宿主滚动双模块拆分（每文件 ≤260 行）
1. **`src/editor/editorHostContext.ts`**：
   - 新增 `findOwnedElementBySelector(container, editorDom, selector)` 按 `isNodeOwnedByEditorDom` 过滤嵌套编辑器 DOM（`BUG-12`）；
   - 新增 `resolveNextTableCellFlag(editorDom, prev)`：保留 detached 初始 `false → true` 晋升，仅拦截 detached 态 `true → false` 降级（`BUG-61`）；
   - 重写 `resolveActiveEditorView(editor)`：维护 `viewByDom` `WeakMap` + 官方 `EditorView.findFromDOM`，优先基于 `ownerDocument.activeElement` 归属与 `.table-cell-wrapper .cm-editor` 公开 DOM 解析，仅对已连接（`isConnected !== false`）视图生效，`activeCM` 降为末位兼容兜底（`BUG-63`）。
2. **`src/editor/editorHostScroll.ts`（新增，单向依赖 `editorHostContext`）**：
   - `resolveHostScrollContainer(view)`（取代并删除 `resolveVisualHandleScrollContainer`）：仅对表格单元格返回**最近**外层 `.cm-scroller` 祖先，非表格嵌套编辑器保留自身 `scrollDOM`（`BUG-62`、`BUG-11`）；
   - `resolveTableTooltipPortalParent(editorDom)`：表格单元格返回 `ownerDocument.body`，脱离表格裁切与缩放容器（`BUG-11`）；
   - `createTableHostScrollObserver(view, onScroll, { includeOwnScroller, includeHostScroller })`：统一监听 `cellView.scrollDOM`（非冒泡横滚）、`.cm-table-widget` 捕获横滚（跨窗口鸭子类型过滤兄弟单元格）与外层 `.cm-scroller`，并在 detached 构造期经 microtask + 幂等 `sync()` 自愈重绑（`BUG-35`、`BUG-11`）。

### 2.2 表格单行退出、存活视图刷新与样式收窄
1. **`src/editor/smartJump.ts`（`BUG-10`）**：`resolveMathBlockLeftExit` / `resolveMathBlockExit` 遇 `isPosInMarkdownTable` 走单行行内退出语义，禁止插入 `\n`。
2. **`src/editor/editorRefresh.ts`（`BUG-81`）**：`dispatchEffects()` 遇 `!view.dom.isConnected` 时改为按 `effect.type` 去重缓存到 `pendingEffects` 并 `continue`（绝不 `views.delete`），待视图重新连接后在 `update()` 中经微任务补发，仅在 `ViewPlugin.destroy()` 回收。
3. **`src/editor/visual/visualWidgetSession.ts`（`BUG-35`、`BUG-62`）**：接入 `resolveHostScrollContainer` 与 `createTableHostScrollObserver(..., { includeOwnScroller: true, includeHostScroller: false })`，在 `update()` 与 `positionCaretAndProxy()` 幂等调用 `sync()`。
4. **`src/editor/blockMathPreview.ts` & `blockMathNativeSuppressor.ts`（`BUG-12`）**：`blockPreviewField.update` 的 `relevantEffect` 加入 `e.is(setTableCellEditorEffect)`；`BlockMathNativeSuppressor` 查找 `.sl-block-preview` 时使用 `findOwnedElementBySelector`。
5. **`src/editor/inlineMathPreviewState.ts`、`inlineMathPreview.ts`、`inlineMathPreviewView.ts`（`BUG-11`）**：
   - 表格单元格内自动降级 `occupyLine = false`；导出 `computeHostVisibleClipRect` 与 `isAnchorIntersectingClip`；
   - `inlineMathPreview.ts` 监听 `setTableCellEditorEffect`，并通过 `Compartment` 为表格单元格配置 `tooltips({ parent: ownerDocument.body })`；
   - `inlineMathPreviewView.ts` 接入 `createTableHostScrollObserver(..., { includeOwnScroller: false, includeHostScroller: true })` 与 `resolveHostScrollContainer`，用外层视口/表格交集裁切不可见公式并用外层宽度作为水平钳制兜底。
6. **`styles.css`（`BUG-82`）**：将 `.sl-visual-block`/`.sl-passive-block` 相邻隐藏选择器收窄至 `.math-block`、`.cm-embed-block.cm-math` 及排除 `.cm-table-widget`/`.cm-callout`/`.markdown-embed`/`.internal-embed` 的 `:has(.math-block)`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_116.md`
- `src/editor/editorHostScroll.ts`

### 修改
- `src/editor/editorHostContext.ts`、`src/editor/editorRefresh.ts`、`src/editor/smartJump.ts`、`src/editor/visual/visualWidgetSession.ts`、`src/editor/blockMathPreview.ts`、`src/editor/blockMathNativeSuppressor.ts`、`src/editor/inlineMathPreviewState.ts`、`src/editor/inlineMathPreview.ts`、`src/editor/inlineMathPreviewView.ts`、`styles.css`、`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `200` → `201`）
- 单测：`tests/editor/nestedTableEditor.test.ts`、`tests/editor/smartJumpExit.test.ts`、`tests/editor/inlineMathPreviewState.test.ts`、`tests/editor/editorCoreGuards.test.ts`

### 删除
- 删除 `src/editor/editorHostContext.ts` 中被取代的 `resolveVisualHandleScrollContainer`（全库替换为 `resolveHostScrollContainer`）。

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 基线）、`npm run build` 全绿。
2. 覆盖全部 9 项缺陷的自动化单测全通过。
3. 所有批次完成后统一部署至 `TestObsidian` 并执行真机 CDP 回归验证。

## 5. 回退方案

不改变持久化格式；如需回退，直接 `git revert` 本次提交即可还原至 `200_pl_115`。
