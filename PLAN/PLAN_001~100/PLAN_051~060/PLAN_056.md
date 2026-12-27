# PLAN 56 — 宣传片扩充所见即所得全功能实战幕与极克制鼠标点击动效

日期：2026-12-16

## 1. 需求与根因

复盘 `PLAN 55` 宣传片（8 幕 46.00s）后明确两项核心增强需求：

1. **加大所见即所得（WYSIWYG）功能展示深度**：
   - 原 `Act03WysiwygPure` 仅展示了渲染态点击落光标、拖拽框选菜单、临时源码切换与移动端水滴手柄；后文 `Act04`～`Act06` 的智能删除、智能输入与智能跳转均处于源码态演示。
   - 观众需要直观看到：**无需退回源码，全程停留在渲染态即可完成智能输入、结构化光标跳转与整块原子删除的完整编辑闭环**。
2. **补充极克制的鼠标点击微动效**：
   - `PLAN 55` 为消除大幅弹跳而让指针 SVG 在点击瞬间完全静止，仅靠外圈光环反馈，导致点击瞬间略显僵硬。
   - 需在**保持指针尖端坐标 100% 锁死、绝不跳动回弹**的前提下，加入极其轻微的按压微缩放、微小倾角与阴影收紧，让每次点击具备真实细腻的物理触感。

---

## 2. 目标语义与方案

### 2.1 极克制鼠标点击微动效（`promo/src/components/VisualGuideCursor.tsx`）

- 锚点锁死于指针尖端 `transformOrigin: "2.4px 2.4px"`，保证指针尖端 `(cur.x, cur.y)` 在点击全程零偏移。
- 触发 `wp.click` 时（窗口 `age ∈ [-1, 10]`，约 183ms @ 60fps）：
  - `age -1..2`（50ms）二次缓出压下至峰值 `press = 1`；`age 2..10`（133ms）三次缓出平稳回正至 `0`，**零过冲、零弹跳**。
  - 峰值形变极克制：`scale(1 → 0.90)`、`rotate(0 → -3.8deg)`、纵向微沉 `+1.1px`，同时 `drop-shadow` 轻度收紧贴近画面玻璃。
  - 拖拽态（`cur.isDragging`）叠加极轻按住感（`press = 0.35`）。

### 2.2 新增所见即所得全功能实战幕（`Act03bWysiwygLiveEdit`，10.00s 可见 / 624 帧含转场）

- 在原 `Act03WysiwygPure`（点击落光标、框选菜单、`</> 源码`、移动端水滴拖拽）之后，通过 `depth-push-left` 120Hz 空间横推无缝衔接 **`Act03bWysiwygLiveEdit`**（归属同一支柱 `02 · 所见即所得`，保持「五大核心能力」体系与整片黑曜石玻璃视觉完全统一）。
- 顶栏配备与 `Act06SmartJump` 同源的 3 张苹果高光模式卡（`渲染态智能输入` / `渲染态智能跳转` / `渲染态整块删除`），主体为与 `PureWysiwygDesktop` 同源的固定几何 Obsidian Live Preview 窗口，底部配置固定几何实体键帽操作栏（`it0+` · `/` · `sq` | `»` · `→|` | `⌫ Backspace`），键帽坐标与 `VisualGuideCursor` 共享单一数据源，实现 0px 精准命中。
- 中央采用 **纯 DOM 结构化 KaTeX 渲染公式组件（`PureWysiwygLiveFormula`）**，复现 Struct-LaTeX 真实虚线空槽占位框（`.mjx-sl-ph`）、高大 MathType 光标、与 `Act06` 同源的水平光刃/残影光标/底部标注，以及直接锚定在渲染根式与渲染分式上的红框高亮与粒子解体，完整演绎三阶段：
  1. **阶段一 · 渲染态智能输入（`0..252f`）**：自 `I = |` 起步，依次点击 `it0+`（展开 $\int_0^{+\infty}$）、`/`（展开带虚线空槽的渲染分式）并实时键入分子 $a x^2 + b$、点击 `sq`（在分母空槽展开渲染根式）并键入 $x^2 + 1$，全程留在渲染态生成 $I = \int_0^{+\infty} \frac{a x^2 + b}{\sqrt{x^2 + 1}}\,dx$。
  2. **阶段二 · 渲染态智能跳转（`252..432f`）**：由真实 `src/parser/jumpResolver` 校验跃迁路径——点击 `»` 光标携青色光刃一次跨过整个渲染分子 $a x^2 + b$；点击 `→|` 二维跨槽直入渲染分母根式内；再点击 `»` 一次跨过整个被开方数 $x^2 + 1$。
  3. **阶段三 · 渲染态整块删除（`432..624f`）**：由真实 `src/parser/deleteResolver` 校验删块语义——先于分母根式尾红框高亮 $\sqrt{x^2+1}$，单次点击 `⌫ Backspace` 原子粒子解体并自动保留干净虚线空槽；再于分式外尾红框高亮整个分式，单次点击 `⌫ Backspace` 整块秒删，留下零报错的 $I = \int_0^{+\infty}\,dx$。

### 2.3 全片 9 幕 56.00 秒节拍与配乐同步（3360 帧 @ 60fps，28 小节 @ 120 BPM）

- `Act03b` 插入于 `1020..1644f`（17.0s–27.4s，净长 600f = 10.0s = 5 小节），`Act04`～`Act08` 起始帧与所有音效卡点统一顺延 `+600f`，终幕 CTA 点击仍精准落于 Bar 28 Beat 1（`3240f` = 54.00s）。
- 同步扩展 `promo/scripts/generate-soundtrack.py` 至 `56.0s`（28 小节 / 112 拍），全部转场 Riser 与终幕收束精确卡拍。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_056.md`
- `promo/src/components/wysiwygLiveModel.ts`（固定几何布局、键帽精确中心、帧状态机与真实解析器校验）
- `promo/src/components/WysiwygLivePrimitives.tsx`（高大 MathType 光标、虚线空槽占位框、水平光刃与无缝渲染根式原语）
- `promo/src/components/PureWysiwygLiveFormula.tsx`（DOM 锁死渲染态公式、二维跨槽指示与删块粒子解体）
- `promo/src/scenes/Act03bWysiwygLiveEdit.tsx`（所见即所得输入/跳转/删除全功能实战幕）

### 修改
- `promo/src/components/VisualGuideCursor.tsx`（新增指针尖端锁死的极克制点击微动效与轻拖拽按压）
- `promo/src/config/storyboard.ts`（9 幕 56.00s / 3360f 时间线与全量音效卡点）
- `promo/src/config/i18n.ts`（新增 `act03b` 中英双语文案）
- `promo/src/PromoVideo.tsx`（接入 `Act03bWysiwygLiveEdit` 与 `depth-push-left` / `glass-wipe-left` 转场）
- `promo/src/Root.tsx`（注册 `Act03b-WysiwygLiveEdit` 单幕 Composition）
- `promo/scripts/generate-soundtrack.py`（配乐扩展至 56.00s / 28 小节 @ 120 BPM）
- `promo/WORKFLOW.md`（同步最新 9 幕 56.00s 说明）

---

## 4. 验证方式

1. 在 `promo/` 执行 `npm run gen-audio` 与 `npm run typecheck`，确认 56.00s 配乐生成与 TypeScript 零报错。
2. 使用 Remotion 渲染 `Act03b-WysiwygLiveEdit` 关键交互静帧（点击 `it0+` 瞬间含指针微压动效、`/` 空槽展开、`sq` 根式输入、`»` 分子光刃跳跃、`→|` 跨槽入分母、`⌫ Backspace` 删根式留空槽与删整块分式）及既有幕点击帧，逐张人工目检确认：
   - 鼠标点击微动效克制自然、尖端 100% 精准命中键帽中心；
   - 渲染态公式排版（分式线、根号勾线、虚线空槽、高光标、红框与粒子）零错位且风格与全片统一。
3. 根目录执行 `npm run typecheck`、`npm test`、`npm run build`，确保插件本体零回归；按需确认中英双语成片可无错渲染，清理临时静帧不留脏文件。

---

## 5. 回退方案

- 通过 `git checkout c7a1352 -- promo/` 并删除新增的 3 个 `promo/src/` 文件即可一键回退至 `PLAN 55` 状态。
