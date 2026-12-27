# PLAN 41 — 所见即所得选区架构精简、`\limits` 闭环修复与移动端手势/胶囊重构

日期：2026-12-13

## 1. 需求与根因

基于 `137_pl_40` 真机与桌面端实测，集中解决 4 项问题并重构臃肿的交互覆层代码（`visualSelectionOverlay.ts` 767 行）：

1. **移动端水滴拖拽偏小、难按中且热区偏心**：
   - 视觉水滴仅 `14px × 14px`、触控盒仅 `36px × 36px`，左右水滴 `translateX(±7px)` 导致水滴中心距外侧热区边缘仅 `11px`，易点空取消选区，且窄选区时左右热区重叠；
   - 拖动采用写死的 `HANDLE_TOUCH_Y_OFFSET_PX = 20`，起手易产生纵向跳动。
2. **`\lim\limits_{x→x_{0}}` 选区漏掉宿主、手柄错位、视觉删除与跳转卡顿（PC / 移动端均存在）**：
   - `selectionModel.ts` 将宿主 `\lim\limits` 与下标 `_{x→x_{0}}` 拆为独立兄弟且未对选区左缘的悬空后缀绑定宿主，拖选命中更靠左的下标内停靠点后，LCA 仅提升至 `_{x→x_{0}}`，复制缺失 `\lim\limits`；同时高亮按外接矩形框住 `lim` 掩盖了漏选，左手柄却按 `offset=11` 卡在 `lim` 右下角；
   - 视觉模式隐藏了 `\lim|\limits` 之间的停靠点，导致 `lim` 右侧退格命中隐形 `\limits` 却未连带删宿主（画面不动），方向键/跳转也会落到不可见偏移卡顿一步。
3. **移动端长按进入选区及不离屏滑动选区缺失/冲突**：
   - `bindTouchEvents` 的 `touchmove` 为 `passive: true` 且未在长按触发后驱动扩选；
   - 光标附近 `24px` 半径拦截（`CARET_LONG_PRESS_RADIUS_PX`）会抢走长按去弹 `粘贴 | 全选`，且 `350ms~400ms` 之间存在点击/长按死区；`.sl-visual-math` 缺少 `-webkit-touch-callout: none`。
4. **浮动操作栏外观不符合极简胶囊风格**：
   - 外层采用 `8px` 小圆角而非真半圆胶囊（`9999px`）；
   - 内部按钮使用原生 `<button>` 且单类名 `.sl-visual-action-btn` 权重（`0,1,0`）低于 Obsidian 全局 `button:not(.clickable-icon)`（`0,1,1`），被强加 `--interactive-normal` 灰色块背景、阴影与移动端高 `--input-height`。

---

## 2. 目标语义与方案

### 2.1 三条统一设计原则

1. **视觉层隐形修饰符不独立存在**：在所见即所得模式下，`\limits`/`\nolimits` 等不可见后缀与宿主合成一体——退格命中后缀时自动提升删宿主（联动删附属上下标），四向跳转/左右方向键自动跳过非 `CaretStop` 偏移；源码模式完全保持原语义。
2. **选区含后缀必带宿主**：后缀（`_{...}`、`^{...}`、`_1`、`'` 等 `obj.host` 非空对象）仅在选区完全位于其内部槽位时独立可选；一旦选区起始单元落在同层后缀上，自动将左缘回扩至其宿主单元，确保选区与剪贴板 LaTeX 永远结构完整，同时完整保留「单选宿主（如 `x`）原地替换为 `y_{1}^{2}`」的能力。
3. **统一拖拽会话 + 精简手势机**：鼠标拖选、单光标水滴、双选区水滴与移动端长按不离屏滑选共用同一 `dragSession` 抽象，拆分独立模块使各文件控制在 300 行以内。

### 2.2 分项落地设计

1. **`\limits` 删除、跳转与宿主绑定选区**：
   - `src/parser/deleteResolver.ts`：`resolveStructuralDelete` 增加可选参数 `{ promotePostfixModifiers?: boolean }`；开启时若命中带 `host` 的 `POSTFIX_MODIFIER_COMMANDS` 词对象，提升为删除 `target.host`（零 DOM/UI 耦合）。同步经 `smartBackspace.ts`、`triggerEngine.ts`、`visualInputBridge.ts` 与 `main.ts`（视觉激活态）透传。
   - `src/visual/caretModel.ts`：新增纯函数 `resolveVisualJumpTarget`，按指定方向连续调用 `resolveStructuralJump` 直到落于真实可见 `CaretStop` 偏移（或返回 `null` 跳出公式），彻底消除 `\lim|\limits` 与 `\textcolor{red}{...}` 等不可见偏移卡顿；在 `visualInputBridge.ts`、`smartJump.ts` 与 `main.ts` 的视觉激活态下复用。
   - `src/visual/selectionModel.ts`：在 `resolveContainerSpan` 与 `resolveObjectSelectionAtOffset` 中对起始单元应用统一辅助函数 `expandStartToHost`（若首单元主对象存在 `host`，前扩至宿主单元）；`stepStructuralSelection` 在步进因宿主回扩未变化时沿同方向继续步进，避免反向 `Shift+→` 缩选卡死。
2. **水滴尺寸、热区对齐与无跳动跟手拖拽**：
   - `src/editor/visual/selectionGeometry.ts`：取消按 `caretAtOffset` 独立计算选区手柄坐标，直接以首高亮矩形左下角 `startAnchor` 与末高亮矩形右下角 `endAnchor` 作为双水滴锚点（删除旧 `startCaret`/`endCaret` 字段），手柄永远紧贴高亮框且不再卡入 `lim` 下方。`computeActionPillPosition` 下翻避让间距默认由 `24` 调整为 `30` 以避让加大水滴。
   - `styles.css`：水滴本体放大至 `22px × 22px`，触控热区扩大至 `48px × 48px`；单光标居中、左右手柄按外侧偏置（左 `margin-left: -40px`、右 `margin-left: -8px`，均 `margin-top: 0` 向下延伸不挡公式），兼顾外侧宽热区与窄选区零重叠。
   - `src/editor/visual/dragSession.ts`：统一鼠标/触摸拖拽控制器；拖动手柄时记录 `grabOffsetX`/`grabOffsetY`（按下点与目标锚点/行中线的差值），全程保持差值实现零跳动跟手拖拽。
3. **移动端激活公式内长按不离屏滑选**：
   - `src/editor/visual/touchGesture.ts`：专责已激活公式框内的触控手势识别（轻点、双击、400ms 长按及长按后不离屏滑动）。注册非 passive `touchmove`：仅在长按触发后调用 `preventDefault()` 锁死滚动（触发前移动 > 8px 则取消长按并放行原生滚动），消除 `350~400ms` 死区与 `24px` 光标拦截。
   - 激活公式内任意位置长按 400ms（忽略原光标位置）：空公式直接弹出 `粘贴 | 全选`；非空公式轻微震动、在按压处选中语义对象 `[objFrom, objTo]`（等价双击选对象），隐藏胶囊并无缝接管 `dragSession`；手指不离屏向左/向右/跨行滑动时以 `[objFrom, objTo]` 为锚区间双向扩选，松手后展示双水滴并弹出操作胶囊。
   - 空光标态保留「轻点单光标水滴手柄」切换 `粘贴 | 全选`；选区态保留「轻点高亮内」切换胶囊显隐、「轻点高亮外」折叠回光标、「再次长按」在按压处重新长按滑选。`.sl-visual-math` 补齐 `-webkit-touch-callout: none`。
4. **极简半圆操作胶囊**：
   - `src/editor/visual/visualActionPill.ts`（从 `visualActionMenu.ts` 拆出以解耦 Obsidian `Menu` 依赖并支持纯单测）：操作项改用 `<span role="button" tabindex="-1" class="sl-visual-action-btn">`，从根源避开 Obsidian 全局 `button:not(.clickable-icon)` 样式污染。
   - `styles.css`：外层 `.sl-visual-action-pill` 改为 `height: 32px; padding: 0 4px; border-radius: 9999px;`（真半圆胶囊），保留编辑器底色 `var(--background-primary)`、`1px` 细边框与淡阴影；按钮自身完全透明无独立背景色，按压仅轻降透明度。
5. **内部版本号迭代**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增至 `"138"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_041.md`：本计划文档。
- `src/editor/visual/dragSession.ts`：统一鼠标/触控拖拽会话控制器与手柄事件绑定辅助。
- `src/editor/visual/touchGesture.ts`：激活公式内触控手势识别与长按不离屏滑选桥接。
- `src/editor/visual/visualActionPill.ts`：独立的移动端极简浮动操作胶囊（零 Obsidian 依赖）。

### 修改
- `src/parser/deleteResolver.ts`：新增可选 `promotePostfixModifiers` 选项，视觉模式删除隐形后缀时提升至宿主。
- `src/input/triggerEngine.ts`：`resolvePureStructuralDeleteWithTrigger` 透传 `promotePostfixModifiers`。
- `src/visual/caretModel.ts`：新增 `resolveVisualJumpTarget` 跳过不可见停靠偏移。
- `src/visual/selectionModel.ts`：新增起始后缀宿主回扩规则，并在 `stepStructuralSelection` 中防卡死步进。
- `src/editor/smartBackspace.ts`、`src/editor/smartJump.ts`、`src/main.ts`：在视觉激活态下启用视觉模式退格提升与可见停靠点跳转。
- `src/editor/visual/visualInputBridge.ts`：水平方向键、Smart Jump 与退格接入视觉模式语义。
- `src/editor/visual/selectionGeometry.ts`：改用高亮框角点 `startAnchor`/`endAnchor` 定位水滴，集中视口锚点与命中辅助，微调 `belowGap`。
- `src/editor/visual/visualSelectionOverlay.ts`：推倒重写覆层控制器，接入 `dragSession`、`touchGesture` 与角点手柄锚定。
- `src/editor/visual/visualActionMenu.ts`、`src/editor/visual/visualMathWidget.ts`：菜单仅保留桌面端 Obsidian 原生右键 `Menu`，胶囊拆入 `visualActionPill.ts` 并同步导入与兜底高度 `32`。
- `styles.css`：放大水滴本体与偏置热区、补充 `-webkit-touch-callout: none`、重写极简半圆操作胶囊样式。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 更新为 `"138"`。
- `tests/parser/structuralDelete.test.ts`、`tests/visual/caretModel.test.ts`、`tests/visual/selectionModel.test.ts`、`tests/visual/geometryMap.test.ts`、`tests/visual/mobileVisualBridge.test.ts`：补充并同步单测。

### 删除（被取代旧逻辑）
- `visualSelectionOverlay.ts` 中重复的鼠标/光标手柄/选区手柄三套拖拽循环、`CARET_LONG_PRESS_RADIUS_PX` 光标拦截分支、`HANDLE_TOUCH_Y_OFFSET_PX` 固定偏移与 `350ms` 点击死区过滤；
- `selectionGeometry.ts` 中用于选区手柄定位的 `startCaret`/`endCaret` 字段。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run lint` 与 `npm run build` 全部通过，确认 `main.js` 未内联外部依赖且无废弃符号残留；
2. 自动化单测覆盖：
   - `\lim\limits_{x→x_{0}}\frac{f}{g}=\lim\limits_{x→x_{0}}\frac{f'}{g'}` 选区、复制与反向 `Shift+→` 缩选；
   - 视觉模式退格提升删除 `\lim\limits` 及源码模式向后兼容；
   - `resolveVisualJumpTarget` 跨 `\lim\limits` 与 `\textcolor{red}{x}` 双向无卡顿；
   - `computeSelectionOverlay` 高亮框角点 `startAnchor`/`endAnchor`；
   - `touchGesture` 长按进入不离屏左右滑选、8px 滚动取消与无 350ms 死区；
3. 真机移动端与桌面端手工验收由用户执行。

---

## 5. 回退方案

- 本次仅涉及解析删除可选参数、纯视觉选区/跳转模型、视觉编辑覆层与样式，不改动持久化数据结构与配置格式；如需回退，删除新增的 `dragSession.ts` / `touchGesture.ts` 并 `git checkout` 修改文件后重新构建即可恢复至 `137_pl_40`。
