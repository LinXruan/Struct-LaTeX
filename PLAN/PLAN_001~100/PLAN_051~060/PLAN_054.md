# PLAN 54 — 纯代码高动感重构宣传片：聚焦五大核心优势与丝滑粒子转场

日期：2026-12-15

## 1. 需求与根因

- **问题根因**：v2 宣传片仍存在三类核心问题——（1）直接贴入了静态截图（`<Img>`），缺少纯代码动态交互质感；（2）场景之间硬切、缺乏连贯的纵深镜头穿越与持续粒子运动；（3）篇幅分配失衡，将“极低延迟、彩虹括号”等锦上添花功能放大，而未将 **Struct LaTeX 相对 `LaTeX Suite` 等纯正则方案的五大核心优势** 直观打透。
- **目标**：打造 **100% 纯代码（零外部截图）**、**42.00 秒（2520 帧 @ 60fps，120 BPM）**、支持中英双语的宣传片：
  1. **核心聚焦五大优势（横向对比 `LaTeX Suite`）**：解析树引擎 → 所见即所得原地编辑 → 解析树级智能删除 → 高上限 JS 自定义智能输入 → 四模式双向智能光标跳转；
  2. **次要亮点极速收束**：彩虹括号、自适应括号、行内预览与 `< 0.1 ms` 压缩为 3.5 秒高速掠影条；
  3. **丝滑相机穿越 + 全程连续粒子宇宙**：24 帧重叠动态镜头转场（`zoom-through` / `whip-left` / `whip-up` + 运动模糊）配合跨全片持续流动、转场时自动光速拉丝的 3D 粒子场。

---

## 2. 目标语义与方案

1. **零图片纯代码 UI 复刻**：
   - 彻底删除 `promo/public/screenshots/` 与 `sync-assets.mjs` 的截图同步逻辑，确保 `promo/src/` 中无任何 `<Img>` 或 `.png`/`.jpg` 引用。
   - 参照 `sources/149/` 真机截图规范，纯代码复刻 Obsidian 所见即所得公式盒（`#171324` 背景、`#8B5CF6` 发光边、高光标、紫色选区、悬浮菜单 `剪切 · 复制 · 选择 · </> 源码`、移动端紫色水滴手柄）以及设置页规则中心（`194` 条规则 · `JS / 正则 / 纯替换` · `Unicode / LaTeX`）和四模式光标跳转卡片。
2. **7 幕 42.00 秒（2520 帧，24 帧重叠穿插转场）**：
   - **Act 1（0–384f）**：`LaTeX Suite` 纯正则嵌套碰撞 vs 真实 `buildMathTree` 实时拓扑发光解析树（第 150 帧激光爆裂粒子冲击波）；
   - **Act 2（360–804f）**：对比传统光标一进即炸回源码 → 纯代码 Obsidian 桌面所见即所得（Jacobi 方程组 / 洛必达法则）+ 一键临时源码 + 移动端水滴手柄浮窗；
   - **Act 3（780–1164f）**：对比 `Backspace ×24` 残缺报错 → 真实 `resolveStructuralDelete` 单次退格将整块 `\begin{pmatrix}` 与 `\sqrt{...}` 粒子化爆散秒删；
   - **Act 4（1140–1614f）**：纯代码 Rule Studio + `ctx.tree` / `ctx.prevObject` JS API，连跳演示 `sm0n` → 范德蒙德 `vdm<x>` → 完整 KaTeX 雅可比矩阵 `jac<y,x>`；
   - **Act 5（1590–2004f）**：对比 `LaTeX Suite` 一次性死占位符 → 四模式双向跳转 + 真实 `resolveStructuralJump` 彗星粒子拖尾跃迁演示（单对象逐槽 vs 多实心对象跨块飞跃）；
   - **Act 6（1980–2214f）**：3.5 秒高速 3D 横移掠影带走彩虹括号、`\left...\right` 自适应、行内预览与 `< 0.1 ms`；
   - **Act 7（2190–2520f）**：80 粒子向心聚拢冲击波 + `BrandLogoSvg` + 五大核心支柱徽章 + 指针点击安装爆散特效。
3. **42 秒 120 BPM 配乐与 `laser.wav` 扩展**：
   - `promo/scripts/generate-soundtrack.py` 扩展至 42.00 秒（21 小节 @ 120 BPM），第 2.5s Drop、转场 Risers、新增 `sfx/laser.wav`（彗星跃迁/光束声）。

---

## 3. 文件清单

### 新增 / 重构
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_054.md`
- `promo/src/components/GlobalParticleUniverse.tsx`、`ParticleBurst.tsx`、`ActCameraPortal.tsx`、`LiveParseTreeGraph.tsx`、`PureWysiwygEditor.tsx`
- `promo/src/scenes/Act01ParseTreeVsRegex.tsx` ~ `Act07FinaleLogo.tsx`
- 更新 `promo/scripts/generate-soundtrack.py`、`sync-assets.mjs`、`promo/WORKFLOW.md`、`promo/src/config/storyboard.ts`、`i18n.ts`、`PromoVideo.tsx`、`Root.tsx`

### 删除
- `promo/public/screenshots/` 目录及全部静态截图副本
- `promo/src/scenes/Beat01BreakWall.tsx` ~ `Beat09OutroCta.tsx`、`promo/src/components/RegexWall.tsx`

---

## 4. 验证方式

1. 全库检索 `promo/src/` 确认零 `<Img` / `.png` / `.jpg` 引用，且单文件尽量控制在 ≤300 行。
2. `promo/` 内执行 `npm run gen-audio`、`npm run typecheck`，确认零报错。
3. 渲染 7 幕关键静帧 + 2 帧重叠转场中帧并逐张人工目检，确认粒子、KaTeX 公式、纯代码 UI 与转场动态无瑕疵后清理临时静帧。
4. 执行 `npm run render:zh` 生成 42 秒 1080p60 MP4，用 `ffprobe` 校验音视频流；根目录运行 `npm run typecheck`、`npm test`、`npm run build`、`npm run lint` 确认插件本体零回归。

---

## 5. 回退方案

- 可通过 `git checkout` 还原 `promo/` 对应提交，或直接删除 `promo/` 恢复纯插件仓库。
