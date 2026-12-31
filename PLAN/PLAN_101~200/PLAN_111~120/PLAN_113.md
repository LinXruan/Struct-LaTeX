# PLAN 113 — 行内与外显源码预览渲染框的鼠标点击与鼠标选择

日期：2027-01-01

## 1. 需求与根因

- **痛点与需求**：
  - PLAN 111 已在 Live Preview 源码态下为行内公式实时渲染弹窗与外显公式预览渲染框接入了实时视觉光标与严格完整对象选区高亮（共享 `MathPreviewStage`），但两类渲染框仍仅支持「源码 → 预览」单向展示（行内弹窗为 `pointer-events: none`，外显预览 `ignoreEvent() => true` 且无指针处理）。
  - 用户在源码态阅读和微调复杂公式时，希望直接在行内或外显渲染框内**鼠标点击定位源码光标**、**左键拖选结构化片段**，并支持 **Shift + 单击扩选**、**双击选对象**与**三击渐进选槽位/整式**。
- **架构原则（极简、少补丁、允许重构）**：
  - 核心鼠标点击/拖选状态机与所见即所得完全一致，不应在两套预览宿主中重复实现，也不应向耦合了代理输入框/水滴手柄/浮动胶囊的 `VisualHandleController` 塞条件分支；而是将桌面鼠标状态机抽离为共享控制器 `MathMouseController`，让所见即所得与源码预览共用同一套状态机，底层 `hitTestCaretStop`、`startDragSession`、`VisualSelectionModel`、`resolveObjectSelectionAtOffset`、`resolveVisualSelectAll` 全部直接复用。
  - 源码预览仅在薄适配层处理与所见即所得真正不同的 4 处宿主边界：
    1. **焦点归宿**：行内弹窗 `mousedown` 阻止默认失焦防止闪退，失焦态外显预览点击后静默归还 `view.contentDOM` 焦点（`preventScroll: true`）；
    2. **源码尾随空白裁切**：数学槽位选区末位收口至 `lastObj.coreTo`（保留 `\text{}` 文本槽空格），防止原生复制/删除/覆盖输入误吞空格、扯断多行 `$$` 换行或破坏引用块 `> ` 前缀；
    3. **宽外显公式滚动条放行**：仅拦截画布内容区 `.sl-preview-canvas`，点击 `.sl-preview-viewport` 原生滚动条直接放行；
    4. **零视口跳动与降级保护**：派发选区使用 `scrollIntoView: false` 与 `userEvent: "select.pointer"`（自动清理 tabstop、避免渲染框在鼠标下跳走），并在无标注降级态（如 `\over`）、`view.composing`、`readOnly` 下自动静默退出交互；不新增冗余配置开关，直接跟随行内/外显光标预览开关生效；移动端不拦截 `touchstart`/`touchmove`，保持原生滚动顺滑。

---

## 2. 目标语义与方案

### 2.1 纯源码预览选区解析（`src/visual/sourcePreviewSelection.ts`，新增，零 DOM 依赖）
- 复用 `resolveContainerSpan`、`getFormulaSelectableSpan`、`resolveObjectSelectionAtOffset`、`resolveVisualSelectAll`、`resolveSourcePreviewCaret`：
  - `resolveSourcePreviewSelection(tree, rawAnchor, rawHead)`：将起止偏移钳制到 `[0, tree.source.length]`，调用 `resolveContainerSpan` 做结构化 LCA 抬升与宿主扩展，并对数学模式末单元将尾端收口至 `lastObj.coreTo`（文本模式保留空格），返回方向保真的 `{ anchor, head, from, to }`。
  - `resolveSourcePreviewShiftSelection(tree, stops, rawAnchor, hitOffset)`：先通过 `resolveSourcePreviewCaret(..., "dim-boundary")` 将源码态锚点对齐到对应视觉停靠点（消除光标停留在对象尾随空格或词元内部时的偏移误差），再调用 `resolveSourcePreviewSelection`；若与目标落点重合则返回 `null`（收拢光标）。
  - `resolveSourcePreviewObjectSelection(tree, relPos)`：双击选中对象并应用数学尾随空白裁切。
  - `resolveSourcePreviewSelectAll(tree, selFrom, selTo)`：三击渐进选中当前单元格 → 槽位 → 整式（到达整式后保持整式，不跳出误选整篇笔记），同样应用数学尾随空白裁切。

### 2.2 重构抽离共享桌面鼠标控制器（`src/editor/visual/mathMouseController.ts`，新增）
- 从 `src/editor/visual/visualHandleController.ts` 抽离标准左键点击 / Shift+单击 / 双击 / 三击 / 4px 阈值拖拽状态机（复用 `startDragSession`），并内置可选的宽公式水平视口边缘 `rAF` 自动横滚（仅在拖拽指针靠近/越出 `viewportEl` 左右边缘且 `scrollWidth > clientWidth` 时激活，松手/取消立即停止）。
- `VisualHandleController` 改由 `MathMouseController` 驱动 `mousedown` 与 `startMouseDrag`，自身仅保留所见即所得专属的右键菜单与水滴手柄拖拽，保持既有行为与单测 100% 不变。

### 2.3 共享源码预览指针接入（`src/editor/mathPreviewPointer.ts` 新增 + `src/editor/mathPreviewStage.ts` 集成）
- `MathPreviewPointerController`（薄适配层，约 110 行）封装 `MathMouseController`，供 `MathPreviewStage` 统一装配：
  - **交互条件**：`enabled && annotatedActive && !view.state.readOnly && !view.composing`，且跳过带 `ctrlKey`/`metaKey`/`altKey` 修饰键与非左键事件；
  - **滚动条放行**：当 `allowScrollbarBypass === true` 且 `viewportEl.scrollWidth > viewportEl.clientWidth` 且 `event.target` 不在 `canvasEl` 内时直接返回（不 `preventDefault`）；
  - **焦点管理**：`mousedown` 通过 `MathMouseController` 阻止默认失焦（行内弹窗零闪退），并在 `!view.hasFocus` 时调用 `view.contentDOM.focus({ preventScroll: true })`（失焦外显预览即时恢复焦点）；另在 `click` 做移动端 WebView 焦点兜底；
  - **跨边界 Shift+单击**：当现有 `main.anchor` 落在 `[contentFrom, contentTo]` 之外时保留外部锚点仅移动 `head`，否则走 `resolveSourcePreviewShiftSelection`；
  - **事务派发**：同选区去重后派发 `{ selection, scrollIntoView: false, userEvent: "select.pointer" }`；文档/公式变化或降级回退时自动中止进行中的拖拽会话。
- `MathPreviewStage`：
  - `MathPreviewStageOptions` 增加可选 `interactive?: { view, hitRootEl?, allowScrollbarBypass }`，`MathPreviewStagePayload` 增加 `contentFrom` / `contentTo`；
  - 在标注几何就绪（`annotatedActive && showOverlay`）时统一为 `stageEl` 及可选 `hitRootEl` 同步 `.is-interactive` 类，降级无标注态或关闭开关时自动移除并取消拖拽。

### 2.4 双宿主薄接线与样式
- **`src/editor/inlineMathPreviewView.ts`**：构造 `MathPreviewStage` 时传入 `interactive: { view, hitRootEl: this.dom, allowScrollbarBypass: false }`，并在 `sync` 中传递 `contentFrom` / `contentTo`。
- **`src/editor/blockMathPreview.ts`**：构造 `MathPreviewStage` 时传入 `interactive: { view, allowScrollbarBypass: true }`，并在 `sync` 中传递 `contentFrom` / `contentTo`。
- **`styles.css`**：
  - `.cm-tooltip.struct-latex-inline-preview-tooltip.is-interactive:not(.is-measuring)` 启用 `pointer-events: auto; user-select: none; cursor: text;`；
  - `.sl-preview-stage.is-interactive .sl-preview-canvas` 设置 `cursor: text;`（保持外显滚动条区域为默认指针）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_113.md`：本计划文档。
- `src/visual/sourcePreviewSelection.ts`：纯源码预览结构化选区、Shift 对齐扩选、双击对象选与三击渐进选（含数学尾随空白裁切）。
- `src/editor/visual/mathMouseController.ts`：所见即所得与源码预览共用的桌面鼠标点击/拖选状态机与可选边缘横滚。
- `src/editor/mathPreviewPointer.ts`：源码预览指针薄适配层（焦点保活/归还、滚动条放行、跨边界 Shift+点击、事务派发）。
- `tests/editor/mathPreviewPointer.test.ts`：指针点击、拖拽选区、Shift+点击（含跨边界与尾随空白对齐）、双击/三击、滚动条放行、失焦聚焦、降级失效与拖拽中止自动化单测。

### 修改
- `src/editor/visual/visualHandleController.ts`：复用 `MathMouseController` 消除重复桌面鼠标逻辑。
- `src/editor/mathPreviewStage.ts`：集成 `MathPreviewPointerController` 与 `.is-interactive` 状态同步。
- `src/editor/inlineMathPreviewView.ts`：接入 `MathPreviewStage` 交互参数与 `contentFrom`/`contentTo`。
- `src/editor/blockMathPreview.ts`：接入 `MathPreviewStage` 交互参数与 `contentFrom`/`contentTo`。
- `src/settings/settingAboutAndSpecial.ts`：递增内部版本号 `BUILD_TAG`（`"197"` → `"198"`）。
- `styles.css`：新增 `.is-interactive` 交互指针与 `cursor: text` 样式。
- `tests/visual/sourcePreviewModel.test.ts`：补充源码预览选区、尾随空白裁切、Shift 对齐、双击/三击纯模型单测。

### 删除
- 无（复用既有开关，零新增配置字段，保持持久化格式 100% 兼容）。

---

## 4. 验证方式

1. **静态与自动化单测门禁**：
   - 新增与改动模块单文件控在 ≤300 行、`src/visual/sourcePreviewSelection.ts` 保持零 Obsidian/DOM 依赖；
   - `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 基线零新增）、`npm run build`（`main.js` 零外部依赖内联）全部通过。
2. **本机部署与真机 CDP 验证**：
   - 遵循并发调试隔离原则（不干扰、不强停其他正在运行的调试实例），部署并验证：
     - 行内弹窗（占行/悬浮、上方/下方）单击跳光标保焦点零闪退、左键拖选结构化片段、Shift+点击扩选、双击选对象、三击选槽位/整式、宽行内公式拖拽自动横滚；
     - 外显预览（普通 `$$...$$`、多行矩阵/分式、Callout/引用块内、临时切源码态）单击定位、失焦态直接点击恢复焦点并落点、左键拖选不吞尾随空格与换行、双击/三击、宽外显公式滚动条正常拖拽不被拦截、长多行公式点击不引发视口跳动；
     - `\over` 降级无标注态自动静默非交互，关闭光标开关即时退回只读/穿透，控制台零报错且测试库零残留。

---

## 5. 回退方案

本次改动不改变配置持久化格式，未修改 `src/parser/`、`src/input/` 与 `src/i18n/`；如需回退，删除本计划新增文件并还原上述修改文件即可恢复原状。
