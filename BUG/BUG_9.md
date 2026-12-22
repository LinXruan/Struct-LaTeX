# BUG 批次 9 — 可视化编辑器几何、选区手柄与触控交互（6 项）

- 依赖：建议在批次 8 之后执行（涉及相同的 `visualWidgetSession.ts` 与 `visualMathInteractions.ts`）
- 涉及文件：`src/editor/visual/geometryMap.ts`、`src/editor/visual/selectionGeometry.ts`、`src/editor/visual/visualWidgetSession.ts`、`src/editor/visual/visualMathInteractions.ts`、`src/editor/visual/visualHandleController.ts`、`src/editor/visual/touchGesture.ts`、`src/editor/visual/dragSession.ts`、`src/editor/visual/visualSelectionOverlay.ts`、`src/editor/visual/visualSelectionRenderer.ts`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，补充 `tests/visual/geometryMap.test.ts` 与 `visualOverlayAndTouch.test.ts` + `verify deploy=true` + `TestObsidian` 验证软换行点击、右键菜单、移动端模式失焦手柄隐藏
- 注意：完成本批即收口整个 Section 5（12/12）；先落盘 `PLAN/PLAN_<n>.md`

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 5.6 | 中 | 软换行断点处的光标矩形与点击命中位置不一致 |
| 5.10 | 低 | 冷启动 MathJax 渲染超过 400ms 时点击落点被直接丢弃 |
| 5.12 | 低 | 横向滚动宽公式时每帧同步全量重测几何，存在明显性能热点 |
| 5.4 | 中 | 在已有选区外右键仍沿用旧选区，Cut/Paste 作用于错误内容 |
| 5.7 | 中 | 触控长按滑动期间多指按下/抬起未取消滑动，首指抬起即结束拖拽 |
| 5.9 | 低 | `hideTransientUi` 未隐藏移动端选区手柄，blur 后旧手柄仍悬浮 |

---

### [5.6] [中] 软换行断点处的光标矩形与点击命中位置不一致
- 位置：`src/editor/visual/geometryMap.ts:211-234,290-302`
- 触发场景：行内公式软换行折到第二行，点击第二行起始字符左侧。
- 问题分析：`hitTestCaretStop()` 对跨行 stop 额外按 `rightMarker`（第二行）评分并命中该 stop，但 `computeCaretRect()` 只用 `leftMarkers`（第一行）计算矩形，光标渲染在上一行末尾。
- 验证结论：**已复现（Node）**。点击第二行行首 `(1, 28)` 命中 `stop0`，而 `computeCaretRect(stop0)` 返回第一行末尾 `{ left: 100, top: 0, height: 16, width: 1.5 }`。

### [5.10] [低] 冷启动 MathJax 渲染超过 400ms 时点击落点被直接丢弃
- 位置：`src/editor/visual/visualWidgetSession.ts:239-243,295-304`、`src/editor/visual/visualMathInteractions.ts:265-270`
- 触发场景：首次加载 MathJax 耗时超过 400ms 或用户按住鼠标超过 400ms 后才完成首次测量。
- 问题分析：`consumePendingClickIfAny()` 先 `clearPendingClick()` 再判断 `Date.now() - pending.at > 400` 并直接 `return`，丢失原始点击位置与拖拽意图。
- 验证结论：**代码确认**。

### [5.12] [低] 横向滚动宽公式时每帧同步全量重测几何，存在明显性能热点
- 位置：`src/editor/visual/visualWidgetSession.ts:345-354`、`src/editor/visual/geometryMap.ts:117-148`、`src/editor/visual/selectionGeometry.ts:240-253`
- 触发场景：宽矩阵/长公式在块级可视化 widget 中横向滚动，或窗口尺寸连续变化。
- 问题分析：`scroll` 监听每次同步清 `this.geom = null` 并重跑 `querySelectorAll` + `getComputedStyle` + `getBoundingClientRect`，未用 `requestAnimationFrame` 合并。
- 验证结论：**代码确认**。

### [5.4] [中] 在已有选区外右键仍沿用旧选区，Cut/Paste 作用于错误内容
- 位置：`src/editor/visual/visualHandleController.ts:82-93`
- 触发场景：公式 `a+b` 中选中 `a`，在 `b` 上右键并选择 Paste（或 Cut）。
- 问题分析：`contextmenu` 仅在 `!hasSel` 时移动光标，选区非空时无论落点在哪都保持旧选区（正确行为应为：选区内右键保留旧选区，选区外右键移动光标到点击位置）。
- 验证结论：**代码确认**。

### [5.7] [中] 触控长按滑动期间多指按下/抬起未取消滑动，首指抬起即结束拖拽
- 位置：`src/editor/visual/touchGesture.ts:71-78`、`src/editor/visual/dragSession.ts:50-61`
- 触发场景：移动端长按进入 `sliding` 后第二指按下，随后任意手指抬起。
- 问题分析：`onTouchStart` 未处理 `phase === "sliding"`；`startDragSession` 的 `onTouchEnd` 不检查 `ev.touches.length` 且 `onTouchMove` 始终取 `ev.touches[0]` 未按 `identifier` 追踪主触点。
- 验证结论：**代码确认**。

### [5.9] [低] `hideTransientUi` 未隐藏移动端选区手柄，blur 后旧手柄仍悬浮
- 位置：`src/editor/visual/visualSelectionOverlay.ts:161-165`、`src/editor/visual/visualSelectionRenderer.ts:128-133`（样式 `styles.css:1556-1559`）
- 触发场景：移动端选中公式显示 start/end 手柄后失焦、横向滚动或触发 `hideTransientUi()`。
- 问题分析：`hideTransientUi()` 未调用 `setTouchHandlesVisible(false)`；CSS `.sl-visual-handle-layer.has-selection.is-touch-handles` 不要求 `.is-focused`。
- 验证结论：**代码确认**。
