# PLAN 53 — 搭建 Struct LaTeX 宣传片 Remotion 制作工作流（v2 路线 1 成片版）

日期：2026-12-15

## 1. 需求与根因

- **需求**：为 `Struct LaTeX` 插件制作高节奏、强视觉引导的 1080p60 宣传片（支持中英双语 `StructLatexPromo-ZH` / `StructLatexPromo-EN`），完全采用 **路线 1（零手录，纯代码 + 真实截图 + 真实 KaTeX + 自合成配乐音效）**，对齐 `sources/149/洛链映射 新一代公益.mp4` 的镜头语言与节拍张力。
- **初稿复盘与重构**：v1 60 秒初稿采用大卡片 + 标题框的 PPT 式结构，缺少强焦点与节奏起伏；v2 全面重构为 **36.00 秒（2160 帧 @ 60fps，严格对齐 120 BPM 节拍网格，1 拍 = 30 帧）的 9 幕高对比度动效成片**。

---

## 2. 目标语义与方案

1. **独立 `promo/` Remotion 工程（零侵入插件本体）**：
   - 依赖：`remotion@4.0.550`、`@remotion/cli`、`@remotion/transitions`、`@remotion/media-utils`、`katex@0.19.1`；不修改根目录 `src/`、`tests/`、`manifest.json` 与 `package.json`。
   - `.gitignore` 忽略 `promo/node_modules/`、`promo/out/`、`promo/.remotion/`、`promo/public/screenshots/` 及音视频产物；根目录 `eslint.config.mjs` 忽略 `promo`。
2. **真实截图同步与 120 BPM 原创配乐/音效**：
   - `promo/scripts/sync-assets.mjs` 自动将 `sources/149/` 与 `assets/` 中的桌面/移动端实机截图同步至 `promo/public/screenshots/`，并扫描音频生成 `promo/src/generated/assetManifest.ts`。
   - `promo/scripts/generate-soundtrack.py`（由 Conda `gemini` Python 环境驱动 `numpy`/`scipy`）合成 **36.00 秒 48kHz 立体声 120 BPM 电子科技配乐 `bgm.wav`**（0–4 秒悬念铺垫 → 4.0 秒整点 Drop → 律动脉冲与侧链抽吸 → 32–36 秒尾声收束）及 7 种分层交互音效（`shatter` / `impact` / `whoosh` / `key` / `pop` / `click` / `chime`）。
3. **9 幕 120 BPM 节拍编排（2160 帧，零连续同构版式）**：
   - `Beat01BreakWall`（0–330f）：左侧发光公式节点撞击 `Regex · 嵌套高墙` 弹回 ×2 → 第 240 帧（4.0s）Drop 激光击碎 39 块物理飞溅砖块，点亮右侧 `MathTree · AST` 节点；
   - `Beat02BrandSlam`（330–540f）：`BrandLogoSvg` 矢量入场 + 紫色荧光笔扫过「新一代」+ 解码乱码副标题；
   - `Beat03ColorInversion`（540–660f）：2 秒高反差亮紫反色爆发（4 层反向滚动描边水印 + 黑体巨字「所见即所得」）；
   - `Beat04Wysiwyg3D`（660–930f）：左侧极简导引 + 右侧 3D 透视浮卡轮播 `sources/149/` 真实桌面截图，向量指针滑向并点击 `</> 源码` 切换双态；
   - `Beat05SmartInput`（930–1170f）：4 卡片错峰弹入展示真实 **KaTeX** 公式（`sm1n`、`it-+`、`eye3`、`(\frac{a}{b})`）+ 底部实时演示小括号自适应升级为 `\left...\right`；
   - `Beat06ParseTreeMetric`（1170–1410f）：`< 0.1 ms` 巨型渐变指标 + 正则 vs 解析树双进度条 + 调用真实 `buildMathTree` / `resolveStructuralDelete` 的单次 `Backspace` 整块删除演示；
   - `Beat07RuleWallSpotlight`（1410–1650f）：3D 斜向滚动 KaTeX 规则马赛克背景墙 + 前景聚光灯展示真实行内悬浮预览截图 `assets/3.png` 与 6 色彩虹色盘；
   - `Beat08MobileDesktop`（1650–1890f）：3D 扇形三联屏（左 JS API 代码卡 + 中手机真机框轮播 `sources/149/` 移动端水滴手柄截图 + 右 `assets/2.png` 规则列表）；
   - `Beat09OutroCta`（1890–2160f）：双层冲击波光环 + Logo + 指针精准滑落并点击 `立即安装 →`（触发物理按压回弹、发光波纹与 `click.wav`）。

---

## 3. 文件清单

### 新增 / 重构
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_053.md`
- `promo/package.json`、`promo/tsconfig.json`、`promo/remotion.config.ts`、`promo/WORKFLOW.md`
- `promo/scripts/generate-soundtrack.py`、`promo/scripts/sync-assets.mjs`、`promo/scripts/render-all.mjs`
- `promo/src/index.ts`、`promo/src/Root.tsx`、`promo/src/PromoVideo.tsx`
- `promo/src/config/theme.ts`、`storyboard.ts`、`i18n.ts`
- `promo/src/components/AudioLayer.tsx`、`BrandLogoSvg.tsx`、`StageBackground.tsx`、`RainbowTexCode.tsx`、`KaTeXMath.tsx`、`ScrambleText.tsx`、`HighlightSweep.tsx`、`AnimatedCursor.tsx`、`RegexWall.tsx`
- `promo/src/scenes/Beat01BreakWall.tsx` ~ `Beat09OutroCta.tsx`

### 修改 / 清理
- `.gitignore`、`eslint.config.mjs`
- 删除已被 v2 取代的 v1 场景与录屏占位文件（`Scene01~08`、`ObsidianWindowFrame.tsx`、`KineticTitle.tsx`、`KeycapHud.tsx`、`treeLayout.ts`、`record-mobile.bat`、`Promo-Demo-Sheet.md`）。

---

## 4. 验证方式

1. `promo/` 内执行 `npm run gen-audio` 与 `npm run typecheck`，确认音频合成与 TS 编译零报错。
2. 逐帧渲染并人工检查全部 9 幕关键静帧，确认 KaTeX 字体渲染、真实截图融合、光标命中点与对比度无误后清理临时静帧。
3. 渲染完整 36 秒 1080p60 成片 `npm run render:zh`，用 `ffprobe` 校验音视频流完整。
4. 插件根目录运行 `npm run typecheck`、`npm test`、`npm run build`、`npm run lint` 确认插件本体零回归。

---

## 5. 回退方案

- 删除 `promo/` 目录并还原 `.gitignore` 与 `eslint.config.mjs` 即可完全移除宣传片工程。
