# PLAN 46 — 修复所见即所得三项缺陷：移动端删公式块键盘消失、`∑`/`∏` 角标显示分叉与行内公式软换行

日期：2026-12-14

## 1. 需求与根因

基于 `142_pl_45` 实机与桌面端验收，集中修复所见即所得（WYSIWYG）模式的 3 项体验与渲染缺陷：

1. **移动端删除公式块（如 `$$$$`、`$|$`、`$$\n|\n$$`）后软键盘消失**：
   - 在 CM6 `EditorView.update()` 同步更新链路中，`DocView.update()` 先调用 `destroyDropped()` 执行 `VisualWidgetSession.destroy()`（此时隐藏代理 `<textarea class="sl-visual-proxy">` 仍在 DOM 中且持有焦点），随后才执行 `this.tile.sync()` 将旧 widget 与聚焦中的 `<textarea>` 从 DOM 摘除，最后才由 `docView.updateSelection()` 同步原生选区。
   - 现有 `VisualWidgetSession.destroy()` 未在 `tile.sync()` 摘除 DOM 前同步交还焦点，而是延迟到 `queueMicrotask(() => view.focus())`；焦点先跌落至不可编辑的 `document.body`，导致 Android WebView / iOS WKWebView 立即断开 IME 并收起软键盘（Obsidian `MobileToolbar` 同步收到 `focusout` 隐藏）。
   - 同时 `VisualProxyAdapter` 的 `blur` 监听未判断销毁态，代理 `<textarea>` 卸载时触发 `blur`（`relatedTarget === null`）会执行 `setWantsFocus(false)`，使微任务中的 `if (!isVisualActive && getWantsFocus)` 竞态失效、甚至完全跳过 `view.focus()`。
2. **Unicode 方言 `∑` / `∏` 导致块级公式角标在编辑态与显示态分叉（PC 与移动端均存在）**：
   - 实测 Obsidian `1.15.1` 内置 MathJax `4.1.2`（及 `3.2.2`）：只有 TeX 宏 `\sum` / `\prod` 附带 `movesupsub: true`，在块级 `$$...$$` 中生成 `<mjx-munderover>`（角标在正上/正下）；裸 Unicode 字符 `∑`（`U+2211`）与 `∏`（`U+220F`）走字符兜底 `Other()`，无 `movesupsub: true`，在块级 `$$...$$` 中会生成 `<mjx-msubsup>`（角标在右上/右下角）。
   - `dialectConverter.ts` 在 `unicode` 方言下此前把 `\sum` / `\prod` 转为裸 `∑` / `∏`（尽管已为渲染质量排除了 `\bigcup` / `\bigcap`），而所见即所得层（`renderTexBuilder.ts`）与边界被动组件（`PassiveMathWidget`）又在渲染时把 `∑` / `∏` 转回 `\sum` / `\prod`，造成退出编辑显示侧角标、进入所见即所得瞬间跳成正上/正下的割裂现象。
3. **行内公式所见即所得始终显示为单行，不随边缘自动软换行（PC 与移动端均存在）**：
   - 实测 Obsidian `1.15.1`（MathJax `4.1.2`）：行内公式默认开启自动折行，即使经过 `\class{mjx-sl-o ...}` 注解，MathJax 依然会输出 `<mjx-math breakable="true">`（`display: inline`）并在顶层二元/关系运算符前生成等量 `<mjx-break>`（`white-space: normal`）。
   - 根因是 `styles.css` 将激活态 `.sl-visual-math.sl-visual-inline` 设为 `display: inline-block`，把整条行内公式锁死为不可跨行折断的原子盒（而 Obsidian 原生 `<span class="math">` 与 `.sl-passive-math.sl-passive-inline` 均为 `display: inline`）。
   - 切回 `display: inline` 后还须同步解决三项跨行几何耦合：
     1. 跨行 `display: inline; position: relative` 的 `root.getBoundingClientRect()` 是多行并集外接框，而非内部 `position: absolute` 子节点所参照的首行包含块原点，直接沿用会导致光标/选区整段偏移；
     2. `selectionGeometry.ts` 将单个 `VisualSelectionRun` 合并为单矩形，跨软换行选中时会画出覆盖正文与空白的大矩形并错位水滴锚点；
     3. 普通定界符 `(...)`/`[...]` 此前在开闭括号上复用同一 `mjx-sl-id-N`，跨软换行后 `unionRects` 合并两端会破坏括号附近光标与选区测量。

---

## 2. 目标语义与方案

1. **同步焦点交接与销毁态防竞态（Bug 1）**：
   - `src/editor/visual/visualProxyAdapter.ts`：新增 `destroy()` 与 `destroyed` 守卫，`blur`/`focus`/输入与剪贴板监听在销毁后立即忽略，杜绝卸载阶段误清空 `wantsFocus`。
   - `src/editor/visual/visualMathField.ts` & `visualMathInteractions.ts`：`VisualMathRuntime` 增加 `WeakSet<EditorView>` 追踪已销毁视图（由 `VisualMathInteractionPlugin.destroy()` 在 `docView.destroy()` 之前标记），防止关闭标签页时误触焦点。
   - `src/editor/visual/visualEditorFocusBridge.ts` & `visualWidgetSession.ts`：新增 `handoffVisualFocusOnDestroy()`，`destroy()` 先记录 `proxyWasFocused` 并调用 `this.proxy.destroy()`；若视图未销毁且需保留焦点：
     - 退出所见即所得（`!runtime.isVisualActive(view)`）：清空 `wantsFocus`，在 CM6 `tile.sync()` 卸载 `<textarea>` **之前**同步调用 `view.contentDOM.focus({ preventScroll: true })`（不提前触发未同步的 `docView.updateSelection()`，由 CM6 紧随其后的 `updateSelection` 自动落标），并附仅在焦点意外跌落至 `body`/`null` 时才介入的微任务兜底；
     - 活动态组件重建（`isVisualActive(view)` 为真且 `proxyWasFocused`）：同样在摘除旧代理前将焦点临时停靠到可编辑的 `view.contentDOM`，避免移动端软键盘在两帧交替间闪退。
2. **`∑` / `∏` 方言源头修复与渲染保真对齐（Bug 2）**：
   - `src/input/dialectConverter.ts`：
     - 从 `LATEX_CMD_TO_UNICODE` 移除 `["\\sum", "∑"]` 与 `["\\prod", "∏"]`（与已排除的 `\bigcup`/`\bigcap` 一致），使 Unicode 方言新输入的求和/连乘保持 `\sum`/`\prod`，在 PC 与移动端块级公式中原生渲染为标准正上/正下角标；保留 `UNICODE_TO_LATEX_CMD` 中的映射供显式 `latex` 方言转换；
     - 新增 `convertTokenForMathJaxRender(text)` 与 `convertSourceForMathJaxRender(source)`：对文档中已存在的历史裸 `∑`/`∏` 原样透传给 MathJax，其余 Unicode 符号照常规范化。
   - `src/visual/renderTexBuilder.ts`、`src/editor/visual/visualMathField.ts`（`PassiveMathWidget`）与 `src/editor/inlineMathPreviewState.ts`：统一改用上述 MathJax 渲染保真 helper，确保历史含裸 `∑`/`∏` 笔记在所见即所得、被动占位、行内预览与 Obsidian 原生显示之间 100% 零跳变。
3. **行内公式软换行及跨行几何/选区全链路适配（Bug 3）**：
   - `styles.css`：
     - `.sl-visual-math.sl-visual-inline` 改为 `display: inline; box-decoration-break: clone; -webkit-box-decoration-break: clone;`（移除 `display: inline-block`）；
     - `.sl-visual-selection-layer` 改为 `position: absolute; left: 0; top: 0; width: 0; height: 0; overflow: visible;`，作为跨浏览器（Blink/WebKit）精确对齐 `position: absolute` 包含块 `(0, 0)` 的零尺寸坐标原点锚点。
   - `src/editor/visual/geometryMap.ts`、`visualSelectionRenderer.ts`、`visualSelectionOverlay.ts`、`visualWidgetSession.ts`：
     - `measureVisualGeometry(widgetRoot, mathHost, originEl = widgetRoot)` 支持传入 `originEl`，`VisualWidgetSession` 统一传入 `this.overlay.layerEl`；
     - 覆层命中测试、水滴手柄图层偏移、水滴拖拽抓手偏移与胶囊锚点统一改用 `layerEl.getBoundingClientRect()`（无选区且无光标时的最后兜底仍使用 `root.getBoundingClientRect()`）。
   - `src/visual/visualTreeModel.ts`、`renderTexBuilder.ts`、`caretModel.ts`、`selectionOps.ts`、`geometryMap.ts`：
     - 抽离共享 `isPlainSplitDelim(node, source)`、`delimOpenMarker(id)`（`mjx-sl-do-<id>`）与 `delimCloseMarker(id)`（`mjx-sl-dc-<id>`），普通非 `\left/\right` 定界符开闭两端分别标注，避免跨行合并成大框；
     - `caretModel.ts` 区分对象起始 marker（光标在左）与终止 marker（光标在右及宿主锚定），确保跨行括号两端光标高度与位置准确；
     - `selectionOps.ts` 为 `VisualSelectionRun` 增加 `markerGroups?: string[][]`（同一 `host` 的连续 `SelectionUnit` 如 `\sum` + `_{...}` + `^{...}` 或 `[a+b]` + `^{T}` 合并为不可折断原子组，普通括号可沿内部子项自然展开）。
   - `src/editor/visual/selectionGeometry.ts`：将 `computeRunRect` 升级为 `computeRunRects`，按原子组（或降级按单 marker）的纵向重叠与横向回折判定将单个跨软换行 run 自动拆为逐行高亮矩形，双水滴锚点紧贴首行左下与末行右下。
4. **内部版本号递增**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"142"` 递增至 `"143"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_046.md`：本计划文档。

### 修改
- `src/editor/visual/visualProxyAdapter.ts`：新增 `destroy()` 与销毁态事件守卫。
- `src/editor/visual/visualMathWidget.ts`、`visualMathField.ts`、`visualMathInteractions.ts`：增加 `isViewDestroyed` 追踪；`PassiveMathWidget` 改用 `convertSourceForMathJaxRender`。
- `src/editor/visual/visualEditorFocusBridge.ts` & `visualWidgetSession.ts`：新增 `handoffVisualFocusOnDestroy()` 在销毁前同步转移焦点至 `view.contentDOM`；几何测量与待处理点击统一使用 `overlay.layerEl` 原点锚点。
- `src/input/dialectConverter.ts`：`LATEX_CMD_TO_UNICODE` 排除 `\sum`/`\prod`；新增 `convertTokenForMathJaxRender` 与 `convertSourceForMathJaxRender`。
- `src/editor/inlineMathPreviewState.ts`：改用 `convertSourceForMathJaxRender`。
- `src/visual/visualTreeModel.ts`、`renderTexBuilder.ts`、`caretModel.ts`、`selectionOps.ts`：普通定界符拆分 `mjx-sl-do`/`mjx-sl-dc`、渲染保真透传 `∑`/`∏`、`VisualSelectionRun` 附带 `markerGroups`。
- `src/editor/visual/geometryMap.ts`、`selectionGeometry.ts`、`visualSelectionRenderer.ts`、`visualSelectionOverlay.ts`：零尺寸坐标原点锚点、识别 `mjx-sl-do`/`mjx-sl-dc`、跨软换行选区逐行拆框。
- `styles.css`：`.sl-visual-math.sl-visual-inline` 改 `display: inline` + `box-decoration-break: clone`，`.sl-visual-selection-layer` 改为零尺寸原点层。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 更新为 `"143"`。
- `tests/input/defaultRules.test.ts`、`tests/input/ruleEngine.test.ts`、`tests/editor/inlineMathPreviewState.test.ts`、`tests/visual/renderTexBuilder.test.ts`、`tests/visual/caretModel.test.ts`、`tests/visual/geometryMap.test.ts`、`tests/visual/visualFocusBridge.test.ts`、`tests/visual/visualOverlayAndTouch.test.ts`：同步并新增覆盖三项修复的单测。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run lint`、`npm run build` 全部通过，确认产物 `main.js` 未内联 `obsidian` / `@codemirror/*` / `@lezer/*`。
2. 自动化单测覆盖：
   - `VisualWidgetSession.destroy()` 在退出公式块与重建 widget 时于 DOM 摘除前同步聚焦 `view.contentDOM`、忽略销毁后 `blur`、并在编辑器关闭时跳过聚焦；
   - `dialectConverter` 中 `sm=`/`sum_`/`pd0n` 在 `unicode` 模式下保留 `\sum`/`\prod`；`renderTexBuilder`、`PassiveMathWidget`、`inlineMathPreviewState` 透传历史裸 `∑`/`∏` 不再跳变为 `\sum`/`\prod`；
   - 跨行软换行行内公式的负偏移坐标测量（首行中段起点锚定）、跨行普通括号 `(...)` 的开闭双端独立 marker、以及跨软换行选区自动拆为多行矩形与准确双水滴锚点（同时验证 `\sum_{i=1}^{n}` 与 `\frac{a}{b}` 绝不被误拆行）。
3. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\`，供用户回来进行 PC 与移动端真机验收。

---

## 5. 回退方案

- 本次修改仅涉及视觉编辑焦点生命周期、Unicode 方言 `\sum`/`\prod` 转换规则与行内公式样式/几何测量，不修改持久化配置文件格式；如需回退，直接 `git checkout` 至 `142_pl_45` 并重新构建即可。
