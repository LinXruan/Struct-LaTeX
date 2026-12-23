# BUG 9 — 可视化 CM6 大重构（三）：单点归一化缩放坐标系与移动端触控浮层

- **所属阶段**：Phase 6 — 可视化 CM6 集成层重构（几何与交互收官）
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：5.5 项（**High 0** / **Medium 2** / **Low 3.5**：`VE-10`、`VE-12`、`VE-14`、`VE-15`、`VE-18`、`S-22b`）
- **前置依赖**：[BUG_6.md](BUG_6.md)（视觉投影层与哨兵边界）、[BUG_7.md](BUG_7.md)（渲染/测量控制器）
- **解除阻塞**：彻底修齐 Obsidian Canvas 缩放视图下的光标/选区/手柄错位、移动端软键盘遮挡胶囊、手柄层级压盖与双击重开胶囊异常，同时将 467 行的 [geometryMap.ts](../src/editor/visual/geometryMap.ts) 拆瘦至 ≤300 行。
- **改动影响域**：`src/editor/visual/{geometryMap,selectionGeometry,visualSelectionRenderer,visualActionPill,visualHandleController,visualSelectionOverlay}.ts`、`styles.css`；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么拒绝在每个渲染点零散乘除缩放系数
这 5.5 项全部属于“几何坐标系与浮层定位契约”的缺失：
1. **视口像素与本地 CSS 像素混算**（`VE-10`）：`getBoundingClientRect()` 返回受祖先 `transform: scale(s)` 影响后的视口像素，而 `translate3d(...)`、`fontSize`、`scrollLeft` 均为本地未缩放像素。如果在 `selectionGeometry`、`visualSelectionRenderer`、光标、代理位置、命中测试 5 个地方分别打补丁乘除 `scale`，代码会迅速失控。
2. **单维纵向裁切忽略水平相交**（`VE-18`）：`resolveNonOverlappingRowRects` 仅按 `top` 排序裁切，未校验 `[left, right]` 是否水平重叠。
3. **浮层视口与层级假设停留在桌面端**（`VE-12`、`S-22b`）：`VisualActionPill` 用 `window.innerHeight` 忽略 `visualViewport`（软键盘遮挡）；`styles.css` 中胶囊的 `z-index: var(--layer-popover, 60)` 在 Obsidian 解析为 `30`，低于手柄层的 `210`。
4. **触控交互状态机缺两处闭合**（`VE-14`、`VE-15`）：手柄 `onEnd` 忽略了 `cancelled` 参数；移动端双击已选中对象时因 `VisualMathWidget.eq()` 返回 `true` 跳过 `updateDOM()`，导致 `pendingPillOnSync` 无法消费而滞留。

### 核心极简重构设计
1. **坐标系单点归一化（在 `measureVisualGeometry` 入口彻底解决 `VE-10`，并拆瘦 `geometryMap.ts` ≤300 行）**：
   - 在 `measureVisualGeometry` 入口基于参考元素的 `getBoundingClientRect()` 与 `offsetWidth`/`offsetHeight`（回退为 1）计算出本地缩放因子 `{ scaleX, scaleY }` 并存入 `MeasuredGeometry`；
   - **所有** `toRelativeRect` 输出立即除以 `(scaleX, scaleY)` 统一归一化为**本地未缩放 CSS 像素**；命中测试 `hitTestCaretStop` / `hitTestOffset` 在入口将事件 `(clientX - origin.left) / scaleX` 一次转为本地坐标；
   - **下游零补丁**：`selectionGeometry`、`visualSelectionRenderer`、`caretEl`、`proxy.positionAt`、滚动平移 `translateMeasuredGeometry` 全部天然处于本地 CSS 像素空间，任意 Canvas 缩放比例（如 0.5x / 1.5x）自动精确对齐！
   - 顺手将 467 行的 `geometryMap.ts` 拆为 `geometryMap.ts`（测量与坐标归一化，≤220 行）与 `caretGeometry.ts`（光标框计算与命中测试，≤250 行）。
2. **二维相交行裁切（`selectionGeometry.ts`）**：
   - `resolveNonOverlappingRowRects` 仅当两矩形在水平区间 `[left, right]` 存在交集且纵向重叠时才沿中线裁切，同行左右分段互不裁切、不颠倒起止锚点（`VE-18`）。
3. **统一 `visualViewport` 边界与明确 z-index 层级梯队（`visualActionPill.ts`、`styles.css`）**：
   - 抽极简 `getVisibleViewportRect(win)` 读取 `win.visualViewport`（`offsetLeft/offsetTop/width/height`，不支持时回退 `innerWidth/innerHeight`），胶囊钳位与上下翻转统一对齐可视视口，彻底避开软键盘与移动工具栏（`VE-12`）；
   - 在 `styles.css` 明确可视数学内部层级梯队（如选区层 < 手柄层 `210` < 浮动操作胶囊 `220`），不再依赖值仅 `30` 的 `--layer-popover`（`S-22b`）。
4. **触控取消态与已选对象直接开胶囊（`visualHandleController.ts`、`visualSelectionOverlay.ts`）**：
   - 手柄 `onEnd: (didMove, cancelled)` 遇 `cancelled === true` 直接返回，绝不误切胶囊（`VE-14`）；
   - 移动端双击/长按命中的选区若与当前 `getSelectionRange()` 完全相等，**不排队 `pendingPillOnSync`**，直接同步打开/重定位操作胶囊（顺手检查 `dragSession.ts` 的 touch 模式补齐 `blur` 清理）（`VE-15`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| `measureVisualGeometry` 单点 `(scaleX, scaleY)` 本地坐标归一（+ 拆瘦 ≤300 行） | `VE-10` |
| 二维水平相交判定后再纵向裁切 | `VE-18` |
| `getVisibleViewportRect(win)` + 内部显式 `z-index` 梯队 | `VE-12`、`S-22b` |
| 校验 `cancelled` + 等选区直开胶囊（消除 `pendingPillOnSync` 滞留） | `VE-14`、`VE-15` |

---

## 二、涉及文件清单

- **新增（拆瘦 `geometryMap.ts` 至 ≤300 行）**：
  - `src/editor/visual/caretGeometry.ts`（光标框解析、垂直导航与命中测试，≤250 行）
- **核心重构**：
  - [src/editor/visual/geometryMap.ts](../src/editor/visual/geometryMap.ts)（目标 467 → ≤220 行，单点缩放归一化）
  - [src/editor/visual/selectionGeometry.ts](../src/editor/visual/selectionGeometry.ts)
  - [src/editor/visual/visualSelectionRenderer.ts](../src/editor/visual/visualSelectionRenderer.ts)
  - [src/editor/visual/visualActionPill.ts](../src/editor/visual/visualActionPill.ts)
  - [src/editor/visual/visualHandleController.ts](../src/editor/visual/visualHandleController.ts)
  - [src/editor/visual/visualSelectionOverlay.ts](../src/editor/visual/visualSelectionOverlay.ts)
  - [src/editor/visual/dragSession.ts](../src/editor/visual/dragSession.ts)（附带补齐 touch `blur` 清理）
  - [styles.css](../styles.css)（修正 `.sl-visual-action-pill` `z-index`）
- **测试目录**：`tests/editor/`

---

## 三、涵盖缺陷全量明细（5.5 项）

### VE-10｜Medium｜Confirmed｜CSS 缩放（如 Obsidian Canvas）下混用缩放后与未缩放像素坐标
- **位置**：[src/editor/visual/geometryMap.ts:36-50](../src/editor/visual/geometryMap.ts#L36-L50)、[src/editor/visual/selectionGeometry.ts:357-362](../src/editor/visual/selectionGeometry.ts#L357-L362)、[src/editor/visual/visualSelectionRenderer.ts:186-200](../src/editor/visual/visualSelectionRenderer.ts#L186-L200)
- **复现输入**：在 Obsidian Canvas 节点（`transform: scale(s)`, `s !== 1`）编辑可视公式。
- **根因**：直接混算缩放后的 `getBoundingClientRect()` 与本地未缩放 `translate3d`/`fontSize`/`scrollLeft`。
- **影响**：非 `1x` 缩放下光标、选区与手柄全线错位。

### VE-12｜Medium｜Confirmed｜`VisualActionPill` 定位未考虑 `visualViewport`（移动端软键盘遮挡）
- **位置**：[src/editor/visual/visualActionPill.ts:100-109](../src/editor/visual/visualActionPill.ts#L100-L109)
- **复现输入**：移动端弹起软键盘后在屏幕底部公式打开操作胶囊。
- **根因**：仅读 `win.innerWidth` / `win.innerHeight`，未读 `win.visualViewport`。
- **影响**：胶囊被钳位至软键盘后方不可见。

### VE-14｜Low｜Confirmed｜单光标手柄被取消（`touchcancel`/`blur`）时误切换操作胶囊
- **位置**：[src/editor/visual/visualHandleController.ts:184-189](../src/editor/visual/visualHandleController.ts#L184-L189)
- **复现输入**：按住单光标手柄未达移动阈值时触发 `touchcancel` 或窗口 `blur`。
- **根因**：`onEnd` 回调忽略 `cancelled` 参数。
- **影响**：被系统取消的手势误开/误关胶囊。

### VE-15｜Low｜Confirmed｜移动端双击已选中的对象无法重开胶囊且残留 `pendingPillOnSync`
- **位置**：[src/editor/visual/visualSelectionOverlay.ts:311-328](../src/editor/visual/visualSelectionOverlay.ts#L311-L328)、[src/editor/visual/visualMathWidget.ts:69-80](../src/editor/visual/visualMathWidget.ts#L69-L80)
- **复现输入**：双击选中对象 → 关闭胶囊 → 再次双击同一对象。
- **根因**：相同选区下 `Widget.eq()` 返回 `true` 跳过 `updateDOM()`，导致 `pendingPillOnSync` 未消费且滞留。
- **影响**：本次不弹胶囊，下次无关操作意外弹出。

### VE-18｜Low｜Likely｜`resolveNonOverlappingRowRects()` 未判断水平重叠即按 `top` 纵向裁切
- **位置**：[src/editor/visual/selectionGeometry.ts:209-230](../src/editor/visual/selectionGeometry.ts#L209-L230)
- **复现输入**：同一水平行存在两个独立 `VisualSelectionRun`。
- **根因**：未判 `[left, right]` 水平相交即纵向裁切。
- **影响**：同行左右两个选区被错切成上下半截并颠倒锚点。

### S-22b｜Low｜Confirmed｜`.sl-visual-action-pill` 的 `z-index` 低于 `.sl-visual-handle-layer`（原 `S-22` 样式部分）
- **位置**：[styles.css:1516,1600](../styles.css#L1516)
- **复现输入**：移动端触发操作胶囊且位置与选区/光标手柄重叠。
- **根因**：Obsidian 中 `--layer-popover` 为 `30`，低于手柄层 `210`。
- **影响**：触控手柄遮挡浮动操作胶囊。

---

## 四、不变量与验收清单

1. **自动化单测（`tests/editor/`）**：
   - 构造 `scale = 0.5` 与 `scale = 1.5` 模拟几何测试，验证归一化后本地坐标、光标与命中偏移精确一致；
   - 验证同行非重叠左右选区不被纵向裁切；验证 `visualViewport` 缩小时胶囊钳位于可见视口内；验证 `cancelled === true` 不触发 `onToggleCaretPill`；验证双击已选对象直接弹胶囊且不残留 `pendingPillOnSync`。
2. **文件规模核查**：`geometryMap.ts` 与新拆 `caretGeometry.ts` 均 ≤300 行。
3. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 实测 Canvas 缩放节点内可视公式光标/选区对齐，以及窄屏模拟下胶囊层级位于手柄上方且不被遮挡。
