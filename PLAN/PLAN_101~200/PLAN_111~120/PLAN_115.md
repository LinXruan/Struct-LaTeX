# PLAN 115 — 源码预览渲染状态机、语法透明光标与指针拖拽架构收敛（`pl_111` + `pl_113` 审计修复）

日期：2027-01-01

## 1. 需求与根因

- 审计基线 `d8373c0` 对 `pl_111`（源码预览光标与严格选区）与 `pl_113`（源码预览鼠标点击与拖拽选区）复核出 **29 项缺陷**（`BUG-09`、`BUG-13`～`15`、`BUG-32`～`34`、`BUG-36`～`37`、`BUG-55`～`60`、`BUG-64`～`65`、`BUG-77`～`80`、`BUG-83`～`86`、`BUG-99`～`102`），并联动收口 `BUG-26` 在 `MathPreviewStage` 中的渲染就绪竞态。
- **核心根因**：
  1. **语法透明与边界解析缺口**：`\tag`/`\tag*` 未登记命令签名导致被拆成 3 个 `\class` 报错（`BUG-79`）；不可见修饰符、`\color` raw 槽与 `%` 注释被折叠入相邻停靠点，在「严格隐藏」下误显实心光标（`BUG-33`）；末行 `\hline`/`\hdashline` 及尾随空白/注释缺少边界归属导致返回 `null` 或将光标瞬移至 `0` 并让 `Shift+Click` 全选整式（`BUG-34`、`BUG-77`）；精确选中 `\middle|` 缺少无标记回退选区（`BUG-59`）；纯 `%` 注释公式误走非空渲染（`BUG-57`）。
  2. **渲染状态与 DOM 挂载非原子**：`MathPreviewStage` 依赖零散布尔标志，切换公式或失败回退时残留旧 `annotatedActive`/覆层（`BUG-09`）、先挂 `<mjx-merror>` 闪烁一帧红错（`BUG-32`）、异步切换未及时通知 `is-measuring`（`BUG-26`）、未按 `contentFrom` 重置 `scrollLeft`（`BUG-55`）；编辑排版缺帧合并、重复量测、`getComputedStyle` 重复读与失败无短缓存（`BUG-80`）；`blockMathPreview` 缺少原生 `.math-block` 重建观察、同行双块与嵌入块过滤过宽（`BUG-56`、`BUG-60`、`BUG-78`、`BUG-99`）。
  3. **指针交互状态机与生命周期漏守卫**：`VisualHandleController` 构造 `MathMouseController` 时漏传 `onDragStateChanged` 且未调用 `this.stop()`（`BUG-14`）；`MathMouseController` 在 `dispatchCollapsed` 后缺销毁/代次守卫（`BUG-13`）、缺少 `mousemove` `rAF` 合并（`BUG-85`）、缺少超高块纵向边缘滚（`BUG-84`）、`Shift+mousedown` 未延续拖拽（`BUG-101`）；`dragSession` 漏检 `ev.button === 0` / `Escape` / `visibilitychange`（`BUG-83`）；`syncOverlay()` 在指针点击/拖拽期强行 `scrollXIntoView` 引发点击横移与双倍加速滚动（`BUG-15`）；交互资格判定分裂且漏检 Vim 命令态（`BUG-36`、`BUG-64`）；悬浮模式无条件吃掉下方正文点击（`BUG-37`）；同位置点击漏清 tabstop（`BUG-65`）、三击忽略第 3 击坐标（`BUG-102`）、inline-block 缝隙误判滚动条（`BUG-100`）、样式与触控支持待补齐（`BUG-58`、`BUG-86`）。

## 2. 目标语义与方案

### 2.1 纯解析与可视化语义（零 Obsidian/DOM 依赖）
1. **`\tag`/`\tag*` 统一签名与免包裹**：在 `COMMAND_SIGNATURES` 注册 `["\\tag", RAW1_STAR]`；在 `visualTreeModel.ts` 将 `\tag`/`\tag*` 纳入数学态不可见修饰符（原样透传不包 `\class`），并在 `visualProjection.ts` 文本槽排除 `\tag` 使其安全降级为字面文本（`BUG-79`）。
2. **语法透明与末行表格线收口**：保留 `caretModel.ts` 不变，在 `sourcePreviewModel.ts`（超 300 行时拆分 `sourcePreviewCaret.ts` 并 re-export）新增 `isPosInsideHiddenSyntax` 识别不可见修饰符/`\middle` 词内及数学 `%` 注释区间（`BUG-33`）；在 `resolveEnclosingBoundaryOffset` 中识别末行 `isTrailingTableRule` 全区（含 `\hline`/`\hdashline` 及尾随空白/注释）与末尾无停靠点空隙，精准收敛至父环境 `coreTo` 或前 `\\` `coreFrom`（`BUG-34`、`BUG-77`）。
3. **无标记 `\middle|` 选区与纯注释公式判定**：`collectStrictMathList` 对独立/边界精确选中的 `\middle|` 输出 `markers: []` 选区走现有光标边界回退渲染（`BUG-59`）；`tokenizer.ts` 导出 `hasRenderableMathContent` 供行内/外显预览过滤纯 `%` 注释公式（`BUG-57`）。

### 2.2 四态渲染管线、零红闪与模块拆分（每文件 ≤300 行）
1. **错误隔离渲染与短缓存**：`MathJaxCacheController` 新增有界 `errorDomCache`（32 条，不污染 `getCachedTexDom`）与 `skipMountOnError`；`VisualRenderController` 新增 `resetRenderState()` 清零全部渲染字段、改用离屏 staging sink 校验无 `<mjx-merror>` 后再一次性 `replaceChildren` 上屏（零红闪），已缓存且已连接时同步完成一次量测避免同帧二次 `measureGeometryNow`；`geometryMap.ts` 为纯 `mjx-sl-*` 节点按父元素缓存 `fontSize`（`BUG-09`、`BUG-32`、`BUG-80`）。
2. **拆分 `mathPreviewStage.ts` → `mathPreviewStage.ts` + `mathPreviewOverlay.ts`**：
   - 以四态 `renderState: "idle" | "pending" | "annotated" | "fallback"` 替代零散布尔标志；变更 `renderKey` 立即转 `pending`、清覆层、停拖拽并撤交互态；
   - 同公式编辑经单次 `rAF` 合并排版（首次挂载/切公式与纯光标移动仍同步 O(1)）；已加载 MathJax 时同步执行回退渲染；`pending` 态通知 `onRenderPending` 触发 `is-measuring`（`BUG-26`、`BUG-32`、`BUG-80`）；
   - 按 `prev.contentFrom !== next.contentFrom` 精准重置 `viewportEl.scrollLeft = 0`（`BUG-55`）；指针交互期间抑制 `scrollXIntoView`（`BUG-15`）。
3. **拆分 `blockMathPreview.ts` → `blockMathPreview.ts` + `blockMathNativeSuppressor.ts`**：
   - 严格过滤 `.cm-callout`/`.cm-table-widget`/`.markdown-embed`/`.internal-embed` 避免误藏嵌入块（`BUG-99`）；按块区间校验避免 `$$a$$ $$b$$` 误藏右侧块（`BUG-56`）；活跃态在 `view.contentDOM` 挂轻量 `MutationObserver({ childList: true })` 应对原生 `.math-block` 异步重建（`BUG-78`）；移除 `observeTargets` 中的 `view.contentDOM`（`BUG-80`）与无用类名 `.sl-block-preview-active`（`BUG-60`）。

### 2.3 统一指针交互、拖拽状态机与 VisualHandleController 修复
1. **`dragSession.ts` 与 `touchGesture.ts`**：校验 `ev.button === 0`，新增 `Escape` 取消与 `visibilitychange` 收尾（`BUG-83`）；`TouchGestureHandle` 新增 `cancel()`（`BUG-86`）。
2. **`MathMouseController`**：增加 `destroyed` 与 `dragGeneration` 双守卫（`BUG-13`）、leading+trailing `rAF` `mousemove` 合并与 `mouseup` 同步 flush（`BUG-85`）、水平+纵向 2D 边缘自动滚动（`BUG-84`）、`Shift+mousedown` 返回锚点衔接连续拖选（`BUG-101`）。
3. **`VisualHandleController` & `VisualSelectionOverlay`**：补传 `onDragStateChanged`，`onMouseDownAccepted` 改调 `this.stop()`，新增 `destroy()` 由 `VisualSelectionOverlay.destroy()` 调用（`BUG-13`、`BUG-14`、`BUG-101`）。
4. **`MathPreviewPointerController` & 样式**：
   - 单一真源 `canInteract()` 汇总全部门禁（含 `isVimCommandModeView`、几何就绪、非空 `stops`、`!readOnly`、`!composing`、`allowInteraction`）（`BUG-36`、`BUG-37`、`BUG-64`）；行内悬浮模式传 `allowInteraction: target.occupyLine` 不遮挡下方正文点击（`BUG-37`）；
   - 同位置点击若存在活跃 tabstop 仍派发 `clearTabstopsEffect`（`BUG-65`）；精确几何判定经典滚动条区域 + `.sl-preview-canvas` `vertical-align: top`（`BUG-100`）；三击校验第 3 击坐标归属（`BUG-102`）；接入 `attachTouchGesture` 与 `-webkit-touch-callout: none`、行内 `flex-shrink: 0`（`BUG-58`、`BUG-86`）。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_115.md`
- `src/editor/mathPreviewOverlay.ts`
- `src/editor/blockMathNativeSuppressor.ts`
- `src/visual/sourcePreviewCaret.ts`（按需从 `sourcePreviewModel.ts` 拆出并 re-export）

### 修改
- 解析/可视化：`src/parser/commandTable.ts`、`src/parser/tokenizer.ts`、`src/visual/visualTreeModel.ts`、`src/visual/visualProjection.ts`、`src/visual/sourcePreviewModel.ts`
- 渲染与预览：`src/editor/mathJaxCacheCore.ts`、`src/editor/mathJaxCache.ts`、`src/editor/visual/geometryMap.ts`、`src/editor/visual/visualRenderController.ts`、`src/editor/mathPreviewStage.ts`、`src/editor/blockMathPreviewState.ts`、`src/editor/inlineMathPreviewState.ts`、`src/editor/blockMathPreview.ts`、`src/editor/inlineMathPreviewView.ts`
- 指针与样式：`src/editor/visual/dragSession.ts`、`src/editor/visual/touchGesture.ts`、`src/editor/visual/mathMouseController.ts`、`src/editor/visual/visualHandleController.ts`、`src/editor/visual/visualSelectionOverlay.ts`、`src/editor/mathPreviewPointer.ts`、`styles.css`、`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `199` → `200`）
- 单测：`tests/parser/tokenizerAndCommands.test.ts`、`tests/visual/renderTexBuilder.test.ts`、`tests/visual/caretModel.test.ts`、`tests/visual/sourcePreviewModel.test.ts`、`tests/visual/geometryMap.test.ts`、`tests/visual/visualOverlayAndTouch.test.ts`、`tests/editor/mathJaxCacheAndPreview.test.ts`、`tests/editor/bug7VisualLifecycle.test.ts`、`tests/editor/blockMathPreviewState.test.ts`、`tests/editor/mathPreviewPointer.test.ts`

### 删除
- 移除 `blockMathPreview.ts` 中无引用 CSS 类 `.sl-block-preview-active` 与冗余 `view.contentDOM` 尺寸监听；移除 `mathPreviewStage.ts` 中 `<mjx-merror>` 误判 `rendered = true` 的分支。

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 基线）、`npm run build` 全绿。
2. 覆盖全部 29 项缺陷的自动化单测全通过。
3. 所有批次完成后统一部署至 `TestObsidian` 并执行真机 CDP 回归验证。

## 5. 回退方案

不改变持久化格式；如需回退，直接 `git revert` 本次提交即可还原至 `199_pl_114`。
