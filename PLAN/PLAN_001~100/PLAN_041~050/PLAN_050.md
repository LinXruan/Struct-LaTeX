# PLAN 50 — 修复移动端单光标水滴单击闪退与内容编辑必隐

日期：2026-12-15

## 1. 需求与根因

### 1.1 移动端聚焦公式后继续单击单水滴只闪一下
- **根因**：
  1. `touchGesture.ts` 为避免阻塞页面与长公式滚动，以 `{ passive: true }` 监听 `touchstart` 与 `touchend`。用户手指抬起触发 `touchend` → `onTap` 时，`VisualSelectionOverlay` 调用 `setCaretHandleVisible(true)` 并同步渲染出单光标水滴（`.is-caret-handle`）。
  2. 随后移动端 WebView 按标准派发合成鼠标事件 `mousedown` → `mouseup` → `click`。`VisualHandleController.bindRootMouseEvents` 在命中 `700ms` 触控保护窗口（`syntheticMouseGuardMs`）后直接 `return`，未调用 `event.preventDefault()` 与 `event.stopPropagation()`；手柄自身绑定的 `bindHandlePointerStart` 的 `mousedown` 守卫亦未阻断默认行为。
  3. 未被阻断的合成 `mousedown` 落在 `contenteditable="false"` 的 `.sl-visual-math` 上，触发浏览器默认焦点转移，导致隐藏代理框 `.sl-visual-proxy` 立即失焦（`blur`）。`VisualProxyAdapter` 的 `blur` 监听器执行 `hideTransientUi()` 将 `showCaretHandle` 置为 `false`、清掉 `.is-caret-handle`。紧接着合成 `click` 虽把焦点重新拉回 `.sl-visual-proxy`，但不会恢复水滴，于是单水滴只闪现一瞬间便消失（同理也会在双击选词时误关操作胶囊）。

### 1.2 编辑必隐与原地单击边界缺口
- **移动端工具栏编辑绕过代理输入框**：Obsidian 移动端工具栏按钮（如智能退格、撤销/重做）触发文档修改时不经由 `.sl-visual-proxy` 的输入事件（且 `blur` 刻意放行 `.mobile-toolbar`），若 `VisualWidgetSession.update()` 不在 `source` 变化时主动调用 `hideTransientUi()`，水滴仍可能残留。
- **原地单击同位置坐标同步**：输入隐藏水滴后若直接单击当前光标位置，`VisualMathWidget.eq()` 返回 `true` 跳过 `syncVisual()`，`onTap` 需主动按 `lastCaretRect` 刷新一次单水滴坐标。

---

## 2. 目标语义与方案

1. **阻断合成 `mousedown` 默认失焦（`visualHandleController.ts`、`dragSession.ts`）**：
   - 在 `VisualHandleController.bindRootMouseEvents` 中先校验 `isHandleNode` 与 `event.button !== 0`，在命中 `syntheticMouseGuardMs` 保护窗口返回前先调用 `event.preventDefault()` 与 `event.stopPropagation()`，阻止合成 `mousedown` 抢夺 `.sl-visual-proxy` 焦点触发 `blur`，同时保留后续 `click` 的 iOS 聚焦兜底。
   - 在 `dragSession.ts` 的 `bindHandlePointerStart` 中同步校验 `ev.button !== 0` 并在命中触控保护窗口时调用 `ev.preventDefault()` 与 `ev.stopPropagation()`。
2. **原地单击刷新单水滴坐标（`visualSelectionOverlay.ts`）**：
   - `createTouchGesture().onTap` 在 `syncClasses(false)` 后补全 `if (this.lastCaretRect) this.renderer.positionCaretHandle(this.lastCaretRect)`，与 `revealTouchCaretHandle()` 行为一致。
3. **任何内容编辑必隐藏瞬态水滴与胶囊（`visualWidgetSession.ts`）**：
   - `VisualWidgetSession.update()` 检测 `this.data.source !== nextData.source` 时调用 `this.overlay.hideTransientUi()`，保证软键盘、IME、剪切/粘贴及移动端工具栏按钮触发的任意输入与删除都能立刻收起单水滴与操作胶囊；纯光标移动/选区变更不触发隐藏。
4. **内部版本号与回归单测**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增至 `"147"`。
   - `tests/visual/visualOverlayAndTouch.test.ts` 补齐单击出单水滴、同偏移重显刷新坐标、合成 `mousedown` 防失焦阻断及手柄 `mousedown` 保护窗口拦截测试。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_050.md`：本计划归档文档。

### 修改
- `src/editor/visual/visualHandleController.ts`：触控保护窗口内的合成 `mousedown` 调用 `preventDefault()` 与 `stopPropagation()`。
- `src/editor/visual/dragSession.ts`：`bindHandlePointerStart` 的触控保护窗口内 `mousedown` 同步阻断默认行为与冒泡。
- `src/editor/visual/visualSelectionOverlay.ts`：`onTap` 同步刷新 `lastCaretRect` 对应水滴位置。
- `src/editor/visual/visualWidgetSession.ts`：`update()` 在 `source` 变化时调用 `hideTransientUi()`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 更新为 `"147"`。
- `tests/visual/visualOverlayAndTouch.test.ts`：补充移动端单水滴与合成 `mousedown` 拦截回归测试。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、改动 `.ts` 文件 `npx eslint`、`npm run build` 全部通过，确认 `main.js` 未内联外部依赖。
2. 将 `manifest.json`、`main.js`、`styles.css` 同步至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\` 供用户实机验收：
   - 首次点入公式、公式内继续连续单击不同位置及当前光标同位置，均稳定显示单水滴；
   - 键盘输入、退格删除、工具栏命令等任何内容变更后，单水滴立即消失。

---

## 5. 回退方案

- 不涉及任何持久化配置结构变更；如需回退，直接 `git checkout` 回 `146_pl_49`（`aed8625`）并重新构建即可。
