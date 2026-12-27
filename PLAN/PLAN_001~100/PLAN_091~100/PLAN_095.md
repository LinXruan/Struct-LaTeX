# PLAN 95 — 可视化 CM6 大重构（三）：单点归一化缩放坐标系与移动端触控浮层（BUG 9）

日期：2026-12-25

## 1. 需求与根因

解决 `BUG/BUG_9.md` 中的全部 5.5 项缺陷（`VE-10`、`VE-12`、`VE-14`、`VE-15`、`VE-18`、`S-22b`），并将 467 行的 `geometryMap.ts` 拆瘦至 ≤300 行，彻底补齐可视数学编辑器的几何坐标系与浮层定位契约：

1. **视口缩放像素与本地未缩放 CSS 像素混算（`VE-10`）**：在 Obsidian Canvas 节点（祖先存在 `transform: scale(s)`, `s !== 1`）中，`getBoundingClientRect()` 返回缩放后的视口像素，而 `translate3d(...)`、`fontSize`、`scrollLeft` / `clientLeft` 均为本地未缩放像素。原实现直接混算二者，导致非 `1x` 缩放下光标、选区、内联编辑框、滚动手柄层、指针命中测试及浮动胶囊锚点全线错位。
2. **同行左右独立选区被单维纵向裁切错切并颠倒锚点（`VE-18`）**：`resolveNonOverlappingRowRects()` 仅按 `top` 排序并直接纵向裁切，未校验水平区间 `[left, right]` 是否相交；同行左右两段选区不仅被错切成上下半截，还因按 `top` 重排导致 `startAnchor` 与 `endAnchor` 颠倒。
3. **移动端操作胶囊忽略 `visualViewport` 与层级被手柄压盖（`VE-12`、`S-22b`）**：`VisualActionPill` 仅读取 `win.innerWidth` / `win.innerHeight`，软键盘弹起时被钳位到键盘后方；`styles.css` 中 `.sl-visual-action-pill` 使用 `z-index: var(--layer-popover, 60)`，在 Obsidian 中解析为 `30`，低于 `.sl-visual-handle-layer` 的 `210`。
4. **触控交互状态机缺两处闭合（`VE-14`、`VE-15`）**：单光标手柄与边界手柄的 `onEnd` 回调忽略 `cancelled` 参数（`dragSession.ts` 的 touch 模式亦缺少 `blur` 取消清理），导致 `touchcancel` / `blur` 误触发胶囊切换；移动端双击已选中对象时，因 `VisualMathWidget.eq()` 返回 `true` 跳过 `updateDOM()`，导致 `pendingPillOnSync` 无法消费而滞留，本次不弹胶囊、下次无关操作意外弹出。

## 2. 目标语义与重构方案

### 2.1 单点归一化缩放坐标系 + 拆瘦 `geometryMap.ts`（消解 `VE-10`）
- **拆分模块**：
  - `src/editor/visual/geometryMap.ts`（≤220 行）：负责 `Scale2D` / `RelativeRect` / `CaretRect` / `MeasuredGeometry` 类型、`getGeometryScale`、本地缩放因子测量 `measureElementScale`、`measureVisualGeometry` 与 `translateMeasuredGeometry`。
  - `src/editor/visual/caretGeometry.ts`（≤250 行）：负责 `ResolvedCaretRects`、`resolveCaretRects`、`computeCaretRect`、`hitTestCaretStop`、`findVerticalCaretStop`。
- **单点归一化契约**：
  - `measureVisualGeometry` 在入口基于有效布局参考元素（块级用 `widgetRoot`，行内优先 `widgetRoot.offsetParent` 再回退 `widgetRoot` / `mathHost`，过滤 `offsetWidth` 亚像素取整抖动与退化零布局）计算 `{ scaleX, scaleY }` 并存入 `MeasuredGeometry`（`translateMeasuredGeometry` 透传保留）。
  - 所有 `toRelativeRect` 输出在入口一次性除以 `(scaleX, scaleY)`，统一进入**本地未缩放 CSS 像素空间**；下游光标渲染、内联框、选区矩形、水平滚动平移（`scrollLeft`）天然对齐零补丁。
  - 视口指针坐标进入本地空间（`hitTestCaretStop`、`isPointInSelectionOverlay`）统一除以 `(scaleX, scaleY)`；本地坐标转回视口/滚动容器坐标（`computeHandleLayerOffset` 除缩放、`computeOverlayViewportAnchor` 与手柄拖拽指尖偏移 `dx/dy` 乘缩放）统一从 `getGeometryScale(geom)` 读取。

### 2.2 二维水平相交行裁切（消解 `VE-18`）
- `resolveNonOverlappingRowRects(rects, gap)` 保留输入逻辑顺序（保证 `computeSelectionOverlay` 的首尾 `startAnchor` / `endAnchor` 永不颠倒），按 `top` 索引顺序仅在两矩形水平区间存在交集（`Math.min(aRight, bRight) - Math.max(a.left, b.left) > -gap`）且纵向重叠时才沿中线裁切，同行左右分段互不干涉。

### 2.3 `visualViewport` 边界钳位与显式 z-index 层级梯队（消解 `VE-12`、`S-22b`）
- 在 `selectionGeometry.ts` 新增 `ViewportRect` 与 `getVisibleViewportRect(win)`：优先读取 `win.visualViewport`（`offsetLeft/offsetTop/width/height`），不支持时回退 `innerWidth/innerHeight`；扩展 `computeActionPillPosition` 支持 `viewportLeft`/`viewportTop` 并在 `above`/`below` 两分支均钳位在可视视口 `[minTop, maxTop]` 内。
- `VisualActionPill` 使用 `getVisibleViewportRect(win)` 定位，并同步监听/解绑 `win.visualViewport` 的 `resize` / `scroll` 事件。
- `styles.css` 明确可视数学内部层级梯队（选区 `0` < 内容/代理 `1` < 光标 `2` < 手柄层 `210` < 浮动操作胶囊 `220`），将 `.sl-visual-action-pill` 的 `z-index` 从 `var(--layer-popover, 60)` 改为显式 `220`。

### 2.4 触控取消守卫与等选区直开胶囊（消解 `VE-14`、`VE-15`）
- `dragSession.ts` 的 touch 模式补齐 `win` 的 `blur` 监听并在 `detach` 移除，窗口失焦时以 `cancelled = true` 结束拖拽。
- `VisualHandleController` 在单光标手柄、边界手柄与鼠标拖拽的 `onEnd(didMove, cancelled)` 均校验 `if (cancelled) return;`，确保被取消的手势绝不误切胶囊或抢焦点。
- `VisualSelectionOverlay.selectObjectAtPoint` 若命中选区与当前 `getSelectionRange()` 完全一致，清除 `pendingPillOnSync = false`、同步手柄样式类并在 `openPill === true` 时直接同步调用 `this.openPill(true)`，彻底消除 `pendingPillOnSync` 滞留。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_091~100/PLAN_095.md`
  - `src/editor/visual/caretGeometry.ts`
  - `tests/editor/bug9VisualGeometryAndTouch.test.ts`
- **修改**：
  - `src/editor/visual/geometryMap.ts`（拆瘦至 ≤220 行，引入 `Scale2D` 与单点缩放归一化）
  - `src/editor/visual/selectionGeometry.ts`（二维相交行裁切、`getVisibleViewportRect`、`scale` 感知的 `computeHandleLayerOffset` / `computeOverlayViewportAnchor` / `isPointInSelectionOverlay`）
  - `src/editor/visual/visualSelectionRenderer.ts`（传递 `scale` 计算 `computeHandleOffset`）
  - `src/editor/visual/visualActionPill.ts`（接入 `getVisibleViewportRect` 与 `visualViewport` 监听）
  - `src/editor/visual/visualHandleController.ts`（`onEnd` 校验 `cancelled`、`scale` 感知的手柄拖拽偏移与右键命中）
  - `src/editor/visual/visualSelectionOverlay.ts`（等选区直开胶囊、向渲染器/控制器透传缩放因子、改从 `caretGeometry` 导入）
  - `src/editor/visual/dragSession.ts`（touch 模式补齐 `blur` 取消清理）
  - `src/editor/visual/visualBoundaryEntry.ts`、`src/editor/visual/visualNavigation.ts`、`src/editor/visual/visualWidgetSession.ts`（更新 `caretGeometry` 导入路径）
  - `styles.css`（`.sl-visual-action-pill` `z-index: 220`）
  - `tests/visual/geometryMap.test.ts`（更新 `caretGeometry` 导入路径）
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` 递增至 `"180"`）

## 4. 验证方式

1. **自动化单测（`tests/editor/bug9VisualGeometryAndTouch.test.ts` + 既有全量测试）**：
   - `scale = 0.5` 与 `scale = 1.5` 模拟几何测试：验证 `measureVisualGeometry` 归一化后本地坐标、`computeCaretRect`、`hitTestCaretStop`、`computeHandleLayerOffset`、`computeOverlayViewportAnchor`、`isPointInSelectionOverlay` 与 `translateMeasuredGeometry` 精确一致；
   - `resolveNonOverlappingRowRects`：验证同行左右非重叠选区不被纵向裁切、逻辑首尾顺序不颠倒，同时跨行水平重叠选区仍消除双倍半透明叠缝；
   - `getVisibleViewportRect` / `computeActionPillPosition`：验证 `visualViewport` 缩小（模拟软键盘弹起）及存在 `offsetTop/offsetLeft` 时胶囊被钳位于可见视口内；
   - `VisualHandleController` & `dragSession`：验证 `touchcancel` 或 `blur` 触发 `cancelled === true` 时绝不调用 `onToggleCaretPill` 或 `onShowSelectionPillIfSelected`；
   - `VisualSelectionOverlay`：验证移动端双击已选中对象直接同步弹胶囊且不残留 `pendingPillOnSync`（后续无关 `syncVisual` 不误弹）。
2. **文件规模核查**：确认 `geometryMap.ts` 与 `caretGeometry.ts` 均 ≤300 行。
3. **门禁与部署**：执行 `node tools/gemini-console/call.mjs verify deploy=true` 确认 `typecheck`、`test`、`lint`、`build`、`deploy_pc` 全绿。
4. **真机 CDP 验证**：在 `TestObsidian` 运行 `smoke.json` 与 `visual-math.json`，并实测模拟 Canvas 缩放（`transform: scale(0.5)` / `1.5`）下可视公式光标/选区对齐，以及移动端窄屏下 `.sl-visual-action-pill` 计算 `z-index` 为 `220` 高于 `.sl-visual-handle-layer`（`210`）且胶囊不被遮挡，确认零控制台报错后执行 `obs_clean`。

## 5. 回退方案

若出现回归，可直接回滚本次变更涉及的 `src/editor/visual/`、`styles.css`、`src/settings/settingAboutAndSpecial.ts` 与测试文件至提交 `97c65cf`（`179_pl_94`），不影响纯解析层、纯输入层与纯视觉模型层。
