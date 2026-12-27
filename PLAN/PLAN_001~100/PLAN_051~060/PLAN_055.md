# PLAN 55 — 鼠标视觉指引贯穿全片重构宣传片：开篇点明 Obsidian 身份与全量光效/选区像素级对齐

日期：2026-12-16

## 1. 需求与根因

复盘 `PLAN 54` 成片（`promo/out/struct-latex-promo-zh-1080p60.mp4`）后发现四类核心体验与工程问题：

1. **所见即所得幕标题与交互缺陷**：
   - 原标题「直接编辑渲染公式，光标不炸源码」表达生硬，改为 **「直接编辑渲染的公式，所见即所得」**；
   - 原 `Act02WysiwygPure` 的桌面卡片使用 `flex` 垂直居中 + `rotateY(5deg)` + 正弦上下漂移，切换源码后卡片高度变化导致按钮跳移，而 `AnimatedCursor` 使用写死屏幕坐标 `(975, 295)`，最终指针点在按钮上方空白处。
2. **开篇缺少产品品类定调**：
   - 对比参考视频 `sources/149/洛链映射 新一代公益.mp4`（0:00–0:06 破壁引子 → 0:07–0:10 立即亮出 Logo 与「新一代公益内网穿透提供商」品类定位），原片直到终幕才点出 Obsidian，开篇未明确告知观众这是 **Obsidian 的 LaTeX 插件**。
3. **缺少贯穿全片的鼠标视觉指引主线（核心理念）**：
   - 原片仅在所见即所得与终幕零星出现鼠标，其余幕画面“自动变化”缺少视觉焦点引导；本次以 **统一的鼠标视觉指引系统（`VisualGuideCursor`）贯穿全部 8 幕**，让观众视线自然跟随指针移动、悬停、点击、拖拽、巡礼，获得极度顺滑舒适的观看体验。
4. **多处光效、粒子、彗星与选区错位**：
   - 洛必达法则移动端卡片在 340px 窄框内用写死 `left/top/width` 模拟紫色选区和双水滴手柄，导致选区偏移、手柄脱节；
   - 智能删除的粒子解体与爆炸写死在 `y=650`，比实际公式行（`y≈850`）偏高约 200px；
   - JS 输入右侧爆发点 `(1380, 540)` 偏离右侧公式视口中心；
   - 智能跳转按估算字符宽 `21.65px` 绘制彗星且原演示步长仅 1 字符（`(`），造成彗星垂直下坠；
   - `RainbowTexCode` 高亮对每个子片段独立描边，割裂成碎片红框。

---

## 2. 目标语义与方案

### 2.1 全片核心架构升级（像素级零错位原则）

1. **统一多路径视觉指引指针（`VisualGuideCursor.tsx`）**：
   - 取代单段式 `AnimatedCursor.tsx`，支持多段 `waypoints` 连续直线丝滑轨迹（无点击上下跳动、无人工垂直弹弧）、悬停聚光灯柔光、克制的苹果风极细点击光环、以及拖拽/按键微标签提示。
2. **三项零错位铁律**：
   - **固定几何布局常量**：每幕交互卡片与按钮采用显式坐标常量定义（无 `rotateY` 坐标偏折、无点击时漂移、展开源码时顶栏位置纹丝不动），按钮渲染与指针路径共享同一份几何中心坐标。
   - **组件本地坐标锚定特效（`LocalBurst.tsx`）**：按钮点击爆发、公式展开爆发直接挂载于目标元素 `position: relative` 内部 `left: 50%; top: 50%`；代码行内粒子解体与彗星轨迹直接挂载于 `letterSpacing: 0` 的等宽代码容器内，使用 CSS `calc(pos * 1ch)` 与真实字符格 100% 锁死。
   - **DOM 绑定公式选区与水滴手柄**：
     - 桌面 Jacobi 方程组改为定制左大括号 + 3 行独立布局，高光标直接插在行内公式节点之间（永不切字），第 2 行紫色选区绑定整行容器并随鼠标横拖实时推进；
     - 移动端洛必达法则扩展至宽裕的手机屏幕框，并将 `\frac{f}{g} = \lim_{x\to x_0}\frac{f'}{g'}` 置于独立 `inline-flex` 选区包裹容器内，紫色选区背景与左右 45° 水滴手柄分别锚定在 `left: 0` 与 `left: ${selPct}%` 的底边，鼠标拖着右水滴同步拉选，彻底杜绝任何错位。
   - **统一选区框渲染**：升级 `RainbowTexCode.tsx`，采用外层连续高亮层渲染 `highlightRange` 与零偏移绝对定位光标，消除碎片红框与字符挤动。

### 2.2 8 幕 46.00 秒鼠标视觉指引全片编排（2760 帧 @ 60fps，120 BPM）

| 幕次 | 时间 (s) | 帧区间 | 主题与鼠标视觉指引编排 |
|---|---|---|---|
| **Act 01** | 0.0–5.4s | `0..324` | **破壁引子 · 解析树引擎**：Obsidian 数学公式栏嵌套正则崩溃 → 鼠标精准点击 `Struct LaTeX · 实时解析树`（2.0s 整点 Drop 击碎正则墙）→ 真实 `buildMathTree` 树展开，鼠标依次指向 `\frac` 与 `\sqrt` 节点，同步点亮上方对应公式源码片段。 |
| **Act 02** | 5.0–9.4s | `300..564` | **品牌定调（对标洛链映射开篇）**：纯矢量 Obsidian 宝石标志 + `Struct LaTeX` Logo 凌空定格 → **鼠标横向划过副标题，亲手刷出紫色荧光笔高亮 `「新一代」Obsidian`**（完整文案：`可能是「新一代」Obsidian LaTeX 编辑插件`）→ 解码技术栈 → 点击底部探索按钮切入。 |
| **Act 03** | 9.0–17.4s | `540..1044` | **02 · 直接编辑渲染的公式，所见即所得**：鼠标点击 Jacobi 第 1 行落光标 → 横拖框选第 2 行弹出悬浮操作菜单 → 精准点击固定顶栏 `</> 源码` 按钮展开彩虹源码 → 横跨至右侧移动端洛必达法则卡片，拖着右紫色水滴手柄精准拉大选区。 |
| **Act 04** | 17.0–23.9s | `1020..1434` | **03 · 解析树级智能删除**：真实 `resolveStructuralDelete` 驱动 `T(x) = \alpha \begin{pmatrix}...\end{pmatrix} \sqrt{x^2+1}`；鼠标点矩阵末尾触发统一高亮 → 点击 `Backspace` 键中心，粒子从矩阵真实 `1ch` 范围解体；再点根式末尾 → 再次点击 `Backspace` 粒子解体，留下干净 `T(x) = \alpha`（底部实时同步 KaTeX 渲染验证零报错）。 |
| **Act 05** | 23.5–31.4s | `1410..1884` | **04 · 极高上限的 JS 自定义输入**：左侧 Rule Studio（194 条规则 · JS/正则/纯替换），鼠标依次点击 `sm0n` → `vdm<x>` → `jac<y,x>` 三张卡片正中心，右侧视口正中心同步粒子绽放求和式、范德蒙德行列式与符号雅可比矩阵。 |
| **Act 06** | 31.0–37.9s | `1860..2274` | **05 · 四模式双向智能光标跳转**：真实 `resolveStructuralJump` 验证四模式对称跃迁（`18→24→39→24→18`，覆盖 `\frac{` 与 15 字符 `a x^2 + b x + c`）；鼠标依次点击 `→|`、`»`、`«`、`|←` 四张模式卡正中心，驱动下方 `1ch` 精准锚定的 **极简光标横移光刃 + 起点残影光标 + 底部结构跨度标注（`└────┘`）**（摒弃浮夸球状动效，聚焦代码本身）。 |
| **Act 07** | 37.5–41.9s | `2250..2514` | **更多顺手细节 · 指针巡礼**：4 张细节卡（彩虹括号、括号自适应、行内悬浮预览、`< 0.1 ms`）稳态排布，鼠标从左到右流畅巡礼扫过，逐卡抬起发光并实时触发括号自适应伸缩动画。 |
| **Act 08** | 41.5–46.0s | `2490..2760` | **终幕收束 · Obsidian 社区插件安装**：向心粒子汇聚绽放 Obsidian 标志与 `Struct LaTeX` Logo → 鼠标精准落点底部 CTA 按钮正中心点击，按钮本地爆散青紫冲击波与礼花粒子收尾。 |

### 2.3 苹果发布会风格转场系统（`ActCameraPortal.tsx`）

- 摒弃模糊重影式叠加转场，全片采用零模糊光学锐利转场语言：
  - `aperture-dive`（Act 01→02、Act 07→08）：前幕景深退隐入深邃纯黑留白 + 横向电影感变形光丝轻扫 → 主幕品牌 Logo / 终幕凌空绽放；
  - `iris-expand`（Act 02→03）：点击探索按钮后，圆角玻璃视口由中心展开为全屏所见即所得工作区；
  - `glass-wipe-left` / `glass-wipe-up`（Act 03→04、05→06、06→07）：不透明黑曜石玻璃幕帘配 `2px` 高光折射边沿极速切入，前幕微退暗化、后幕带视差滑入，零重影零糊边；
  - `depth-push-left`（Act 04→05）：macOS 120Hz 全屏空间横向顺滑推镜。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_055.md`
- `promo/src/components/VisualGuideCursor.tsx`（多路径视觉指引指针 + 悬停柔光 + 动作徽章）
- `promo/src/components/ObsidianGemSvg.tsx`（纯矢量 Obsidian 紫晶图标）
- `promo/src/scenes/Act02BrandIntro.tsx`（开篇品牌与 Obsidian 品类定调幕）

### 修改 / 重构
- `promo/src/config/storyboard.ts`（8 幕 46.00s / 2760f 节拍与全量精准音效卡点）
- `promo/src/config/i18n.ts`（更新所见即所得标题与 8 幕中英双语文案）
- `promo/src/components/ParticleBurst.tsx`（新增容器中心锚定 `LocalExplosionBurst` 与 `1ch` 字符区间锚定 `CharSpanDisintegrate`）
- `promo/src/components/RainbowTexCode.tsx`（零挤动 `1ch` 光标、连续统一高亮层）
- `promo/src/components/LiveParseTreeGraph.tsx`（导出节点坐标计算函数以供指针精准巡检与高亮联动）
- `promo/src/components/PureWysiwygEditor.tsx`（固定几何桌面编辑器 + DOM 绑定洛必达选区与双水滴手柄）
- `promo/src/scenes/Act01ParseTreeVsRegex.tsx`
- `promo/src/scenes/Act03WysiwygPure.tsx`（原 `Act02WysiwygPure.tsx` 重编号重构）
- `promo/src/scenes/Act04SmartDelete.tsx`（原 `Act03SmartDelete.tsx` 重编号重构）
- `promo/src/scenes/Act05JsSmartInput.tsx`（原 `Act04JsSmartInput.tsx` 重编号重构）
- `promo/src/scenes/Act06SmartJump.tsx`（原 `Act05SmartJump.tsx` 重编号重构）
- `promo/src/scenes/Act07ExtrasRibbon.tsx`（原 `Act06ExtrasRibbon.tsx` 重编号重构）
- `promo/src/scenes/Act08FinaleLogo.tsx`（原 `Act07FinaleLogo.tsx` 重编号重构）
- `promo/src/PromoVideo.tsx`、`promo/src/Root.tsx`、`promo/WORKFLOW.md`
- `promo/scripts/generate-soundtrack.py`（扩展至 46.00s / 23 小节 @ 120 BPM，2.0s 整点 Drop）

### 删除（消除旧壳残留）
- `promo/src/components/AnimatedCursor.tsx`
- 旧编号文件 `promo/src/scenes/Act02WysiwygPure.tsx`、`Act03SmartDelete.tsx`、`Act04JsSmartInput.tsx`、`Act05SmartJump.tsx`、`Act06ExtrasRibbon.tsx`、`Act07FinaleLogo.tsx`

---

## 4. 验证方式

1. `promo/` 内执行 `npm run gen-audio` 与 `npm run typecheck`，确认 46.00s 配乐与 TypeScript 零报错；全库检索确认无 `AnimatedCursor` 等旧文件残留。
2. 使用 Remotion 渲染全部 8 幕的关键交互静帧（重点覆盖：Act 01 点击按钮与树节点指向、Act 02 指针刷高亮、Act 03 点击 `</> 源码` 按钮正中心与洛必达选区/双水滴拖拽、Act 04 矩阵与根式 `1ch` 解体瞬间、Act 05 点击卡片与右侧中心爆发、Act 06 四模式点击与彗星轨迹、Act 07 巡礼点亮、Act 08 CTA 正中心点击），逐张人工目检确认 **指针 100% 精准命中、光效与选区零错位**。
3. 执行 `npm run render:zh`（及 `npm run render:en`），用 `ffprobe` 核验 46.00s 1080p60 音视频流；清理所有临时静帧；根目录执行 `npm run typecheck`、`npm test`、`npm run build` 确认插件本体零回归。

---

## 5. 回退方案

- 通过 `git checkout 6c022da -- promo/` 即可一键回滚至 `PLAN 54` 版本。
