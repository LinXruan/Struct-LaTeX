# PLAN 117 — 行内公式预览弹窗布局、守恒补偿账本与缩放/移动端/弹窗适配（`pl_109` 审计修复）

日期：2027-01-01

## 1. 需求与根因

- 审计基线 `d8373c0` 对 `pl_109`（行内公式实时渲染弹窗）复核出 **15 项缺陷**（`BUG-05`～`07`、`BUG-25`～`28`、`BUG-47`～`51`、`BUG-72`～`74`）。
- **核心根因**：
  1. **缺少守恒的撑高/滚动账本**：`above`+`occupyLine` 在视口底部写入撑高后行首被推出视口导致 CM6 跳过 `positioned()`（`BUG-05`）；复用 `TooltipView` 切换公式时盲目清零补偿状态引发 `scrollTop` 泄漏与退出跳变（`BUG-06`）；记录未经浏览器钳制的 `comp.nextApplied` 在文档底端引发反向过冲（`BUG-07`）；CJK 字体下 `height: 1em` 撑高偏小 5~6px（`BUG-49`）；Canvas `transform: scale(S)` 混用视口 px 与本地 CSS px（`BUG-74`）。
  2. **CM6 `knownHeight` 毒化与裁切**：悬浮模式开启 `this.resize = true` 配 `overflow: hidden` 导致 CM6 永久记住曾出现的高公式高度并把矮公式拉成空白框，同时高公式不可纵滚（`BUG-50`、`BUG-72`）；水平钳制在离屏时拉回屏幕内、`clampFlushLeft` 缺左界与 `100vw` 导致窄分栏溢出（`BUG-25`）；悬浮自动翻转未读取 `.cm-tooltip-above`/`.cm-tooltip-below` 且缺失端点时覆盖首行（`BUG-47`）；引用块/列表/任务/标题多行公式锚在 Markdown 标记左侧（`BUG-51`）；移动端缺 `tooltipSpace` 与 `visualViewport` 监听被软键盘遮挡（`BUG-73`）。
  3. **状态机与跨窗口生命周期缺口**：未接入 Vim 命令态与 `view.composing`（`BUG-27`）；未闭合公式 `Ctrl+A` 与跨公式拖选漏拦截（`BUG-28`）；构造期早于 popout 文档领养即建 `ResizeObserver`/`rAF`（`BUG-48`）；切换公式/异步回退时 `is-measuring` 门禁待收口（`BUG-26`）。

## 2. 目标语义与方案

### 2.1 五层清晰拆解（每文件 ≤260 行，零循环依赖）
1. **`src/editor/inlineMathPreviewState.ts`（纯 `EditorState`，零 DOM）**：
   - 接入 `isVimCommandModeState`、`prevVimCommand`/`nextVimCommand`、`prevComposing`/`nextComposing`（`BUG-27`）；
   - `resolveInlineRegionForSelection` 的 `direct` 分支拦截 `!direct.isClosed` 越界全选及跨公式定界符选区，同时保留正文→闭合公式持续显示语义（`BUG-28`）。
2. **`src/editor/inlineMathPreviewLayout.ts`（新增，纯几何/缩放/翻转/Markdown 前缀数学，零 DOM）**：
   - 统一水平钳制至 `clampHorizontalLeft`，并在钳制前先校验原始水平区间与视口重叠（离屏返回 `null`）（`BUG-25`）；
   - 新增 `resolveFloatingEffectiveSide` 预测并对齐 CM6 翻转方向，缺对应端点时返回 `null`（`BUG-47`）；
   - 新增 `resolveMarkdownLineContentStartOffset` 跳过嵌套引用/列表/任务/标题前缀（`BUG-51`）；
   - 新增 `computeInlinePreviewStrutMarginPx` 配合 `styles.css` `height: 0` 保证任意字高（含 CJK/标题/缩放）下精确净空（`BUG-49`）；
   - 新增 `computeInlineTooltipMaxSize` 与 `resolveViewportRectSpace`（复用 `getVisibleViewportRect`），处理窄分栏 `max-width`、悬浮/占行 `max-height`、Canvas 缩放归一化与移动端软键盘裁切（`BUG-25`、`BUG-50`、`BUG-72`、`BUG-73`、`BUG-74`）。
3. **`src/editor/inlineMathPreviewLedger.ts`（新增，纯守恒撑高/滚动账本，零 DOM）**：
   - 抽象 4 方法宿主 `InlinePreviewScrollHost`；
   - **不变量 1（后钳制真实增量）**：每次写 `scrollTop` 后读回实际变化量更新 `appliedAboveCompPx`（`BUG-07`）；
   - **不变量 2（先增高后滚动 / 先回滚后缩高 + 同帧补偿）**：`above` 增高在同帧预测并补偿 `scrollTop`，确保视口底部的行不被推离视口，第 2 帧仅校 ±1–2px 残差；缩高/退出先回滚 `scrollTop` 再减撑高避免底端双重钳制（`BUG-05`、`BUG-07`）；
   - **不变量 3（守恒公式切换与离屏挂起）**：`resetForFormulaSwitch()` 守恒清零旧公式补偿；公式滚出视口时 `suspendOffscreen()` 挂起撑高与 CSS 变量（`BUG-05`、`BUG-06`）。
4. **`src/editor/inlineMathPreviewView.ts`（薄 CM6 `TooltipView` 适配层）**：
   - 恒设 `readonly resize = false` 彻底根除 CM6 `knownHeight` 毒化（`BUG-50`、`BUG-72`）；
   - 实现 CM6 `mount(view)` 在节点被 popout 文档领养后再创建 `MathPreviewStage` 与绑定 `visualViewport` 监听（`BUG-48`、`BUG-73`）；
   - 在 `update(update)` 中经 `update.changes.mapPos` 映射 `lastBlockFrom` 避免前部编辑误判切换公式（`BUG-06`）；
   - 复用 `measureElementScale` 归一化 `editorScale`/`tooltipScale` 驱动 `layout` 与 `ledger`（`BUG-74`），同步守卫 `view.composing`（`BUG-27`）与 `is-measuring`（`BUG-26`）。
5. **`src/editor/inlineMathPreview.ts`（薄 CM6 扩展装配）**：
   - 注册 `tooltips({ tooltipSpace })`（与表格 `tooltipPortalCompartment` 并存无冲突）（`BUG-73`）；
   - 将 `editorFocusField` 升级为 `editorViewFlagsField`（`{ focused, composing }`）并监听 `setVimModeEffect` / `compositionstart` / `compositionend`（`BUG-27`）。
6. **`src/editor/visual/visualRenderController.ts` & `src/editor/mathPreviewStage.ts`（`BUG-48`）**：
   - `VisualRenderHost` 支持 `getWindow?: () => Window`；`ResizeObserver` 与 `rAF` 始终绑定到所属窗口并在跨窗领养时自动重绑。
7. **`styles.css`**：
   - `align-items: flex-start`、`overflow-x: hidden; overflow-y: auto`、`max-width: min(48em, var(--struct-latex-inline-preview-max-width, calc(100vw - 24px)))`、`strut` `height: 0`（`BUG-25`、`BUG-49`、`BUG-50`）。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_117.md`
- `src/editor/inlineMathPreviewLayout.ts`
- `src/editor/inlineMathPreviewLedger.ts`
- `tests/editor/inlineMathPreviewLedger.test.ts`

### 修改
- `src/editor/inlineMathPreviewState.ts`、`src/editor/inlineMathPreviewView.ts`、`src/editor/inlineMathPreview.ts`、`src/editor/mathPreviewStage.ts`、`src/editor/visual/visualRenderController.ts`、`styles.css`、`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `201` → `202`）
- 单测：`tests/editor/inlineMathPreviewState.test.ts`、`tests/editor/bug7VisualLifecycle.test.ts`、`tests/editor/editorCoreGuards.test.ts`、`tests/editor/nestedTableEditor.test.ts`

### 删除
- 删除 `inlineMathPreviewState.ts` 中缺左界钳制的 `clampFlushLeft`（统一收敛至 `clampHorizontalLeft`）。

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 基线）、`npm run build` 全绿。
2. 覆盖全部 15 项缺陷的自动化单测全通过（同时保持 `inlineMathPreviewState.test.ts` 正文→闭合公式持续显示及 `mathPreviewPointer.test.ts` CSS 契约不变）。
3. 所有批次完成后统一部署至 `TestObsidian` 并执行真机 CDP 回归验证。

## 5. 回退方案

不改变持久化格式；如需回退，直接 `git revert` 本次提交即可还原至 `201_pl_116`。
