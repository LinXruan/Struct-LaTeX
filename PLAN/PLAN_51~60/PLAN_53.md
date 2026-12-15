# PLAN 53 — 搭建 Struct LaTeX 宣传片 Remotion 制作工作流

日期：2026-12-15

## 1. 需求与根因

- **需求**：为 `Struct LaTeX` 插件制作一支 60 秒、1080p60、支持中英双语的 16:9 横屏宣传片（Linear/Raycast 快节奏纯视觉风格，配合 BGM 与交互音效卡点），并搭建可长期复用的代码化制作工作流（覆盖 `v1.2` 及后续版本迭代）。
- **现状**：插件核心能力（所见即所得公式编辑、基于解析树的结构删除与双向光标跳转、智能输入与括号自适应、彩虹括号、行内悬浮预览、移动端水滴手柄与 JavaScript API）已完善，且仓库内置了 `assets/logo-dark.svg` 与无线 ADB 脚本 `tools/wifi_adb.bat`，但缺乏独立的视频合成工程、分镜配置、录屏占位与一键渲染流程。

---

## 2. 目标语义与方案

1. **独立 `promo/` Remotion 工程（零侵入插件本体）**：
   - 在 `promo/` 下建立独立的 `package.json`、`tsconfig.json`、`remotion.config.ts`，锁定 `remotion@4.0.550`（含 `@remotion/cli`、`@remotion/transitions`、`@remotion/media-utils`），不修改 `src/`、`tests/`、`manifest.json` 及根目录 `package.json`（不触发插件发版或 `BUILD_TAG` 变更）。
   - 忽略 `promo/node_modules/`、`promo/out/`、`promo/.remotion/` 及大体积音视频素材文件，避免污染 Git 仓库；在根目录 `eslint.config.mjs` 中忽略 `promo`。
2. **双模机制（Real Clip + High-Craft Fallback）**：
   - `promo/scripts/sync-assets.mjs` 自动扫描 `promo/public/clips/` 与 `promo/public/audio/`，生成 `promo/src/generated/assetManifest.ts`。
   - 当某镜头已放入实机录屏（`.mp4` / `.webm` / `.mov`）时，`ObsidianWindowFrame` 使用 `<OffthreadVideo>` 配合 `trimStartSec`、`playbackRate`、`ZoomKeyframe` 镜头推拉与 `KeycapHud` 按键气泡包装输出。
   - 当对应录屏尚未录制时，自动渲染基于 `../src/parser/` 真实解析树引擎（`buildMathTree`、`collectRainbowBracketSpans`、`buildRainbowPreviewTex`）驱动的高品质模拟画面，并标注 `REC SLOT · clips/<id>.mp4`，保证第 0 天即可预览与渲染完整 60 秒成片。
3. **8 幕 60.00 秒时间线（3600 帧 @ 60fps，7 处 15 帧转场）**：
   - `Scene01PainHook`（345 帧）：原生嵌套 LaTeX 痛点与疯狂回退 → Smash-Cut 主题金句；
   - `Scene02ParseTree`（465 帧）：告别正则，实时运行 `buildMathTree` 绘制真实 AST 节点与连接线；
   - `Scene03Wysiwyg`（615 帧）：所见即所得公式编辑与一键临时源码切换；
   - `Scene04SmartInput`（585 帧）：智能输入规则（`sm1n`、`it-+`）与括号自适应伸缩；
   - `Scene05StructOps`（585 帧）：解析树层级 `Tab` / `Shift+Tab` 跳转与单次 `Backspace` 整块删除；
   - `Scene06RainbowPreview`（405 帧）：6 层彩虹括号与行内公式悬浮实时预览；
   - `Scene07MobileAndJsApi`（375 帧）：JavaScript API 扩展能力 + 手机端 Obsidian 实机框（含水滴手柄）；
   - `Scene08BrandOutro`（330 帧）：基于 `assets/logo-dark.svg` 原生路径的紫色 `\underbrace` 描边动效与社区插件库检索引导。
4. **摄影棚配套脚本与文档**：
   - 提供 `promo/scripts/record-mobile.bat`（复用 `tools/wifi_adb.bat` 无线录屏并自动拉取为 `07-mobile.mp4`）、`promo/scripts/render-all.mjs`、`promo/vault-template/Promo-Demo-Sheet.md` 录制专用演示笔记与 `promo/WORKFLOW.md` 中文制作手册。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_51~60/PLAN_53.md`：本计划文档。
- `promo/package.json`、`promo/tsconfig.json`、`promo/remotion.config.ts`
- `promo/WORKFLOW.md`、`promo/vault-template/Promo-Demo-Sheet.md`
- `promo/scripts/sync-assets.mjs`、`promo/scripts/render-all.mjs`、`promo/scripts/record-mobile.bat`
- `promo/public/clips/.gitkeep`、`promo/public/audio/.gitkeep`、`promo/public/audio/sfx/.gitkeep`
- `promo/src/index.ts`、`promo/src/Root.tsx`、`promo/src/PromoVideo.tsx`
- `promo/src/generated/assetManifest.ts`（由 `sync-assets.mjs` 生成）
- `promo/src/config/theme.ts`、`promo/src/config/storyboard.ts`、`promo/src/config/i18n.ts`
- `promo/src/utils/treeLayout.ts`
- `promo/src/components/StageBackground.tsx`、`KineticTitle.tsx`、`RainbowTexCode.tsx`、`KeycapHud.tsx`、`ObsidianWindowFrame.tsx`、`BrandLogoSvg.tsx`、`AudioLayer.tsx`
- `promo/src/scenes/Scene01PainHook.tsx` ~ `Scene08BrandOutro.tsx`

### 修改
- `.gitignore`：忽略 `promo` 依赖、输出产物与大体积媒体文件。
- `eslint.config.mjs`：在 `globalIgnores` 中忽略 `promo`。

---

## 4. 验证方式

1. `promo/` 内执行 `npm run sync-assets` 与 `npm run typecheck`，确认零报错且正确生成 `assetManifest.ts`。
2. 使用 Remotion CLI 实际渲染两帧关键静帧验证打包与真实 `../src/parser/` 编译、双语渲染与 SVG Logo：
   - `npx remotion still src/index.ts StructLatexPromo-ZH out/_smoke_ast_zh.png --frame=540`
   - `npx remotion still src/index.ts StructLatexPromo-EN out/_smoke_outro_en.png --frame=3450`
   验证生成非空图片后清理临时 `_smoke_*.png`。
3. 根目录执行 `npm run typecheck`、`npm test`、`npm run build` 与 `npm run lint`，确认插件本体构建、单测与 lint 全绿。

---

## 5. 回退方案

- 删除 `promo/` 目录并还原 `.gitignore` 与 `eslint.config.mjs` 即可完全移除宣传片工作流，对插件本体零影响。
