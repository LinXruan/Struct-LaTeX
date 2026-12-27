# PLAN 57 — 电影感破壁开篇重构与所见即所得合幕升级（含选中/剪切/粘贴）

日期：2026-12-16

## 1. 需求与根因

审阅 `PLAN 56` 新版成片后明确三项核心优化方向：

1. **开篇不够抓人眼球**：
   - 原 `Act01ParseTreeVsRegex` 首帧即铺满顶部胶囊、VS 切换条、公式栏、正则框与底标题，静态 UI 信息过密，缺少聚焦视觉锚点与动态戏剧张力。
   - 对标参考片 `sources/149/洛链映射 新一代公益.mp4`（00:00–00:10）：开篇以暗空单点声呐脉冲瞬间锁眼 → 物理高墙轰然落幕、光束连撞反弹红 `✕` → 音乐 Drop 整点一道强光直接轰碎物理砖墙飞散 → 巨型品牌图标居中重击后滑向左、右侧亮出标题与荧光高亮副标题，实现极具冲击力的 10 秒电影感开场。
2. **精简冗余的静态所见即所得幕**：
   - 原 `Act03WysiwygPure`（Jacobi 点选/切源码与移动端卡片）信息价值偏弱且与紧随其后的渲染态全功能幕割裂，直接删除该幕及其专属组件（遵循删除优先原则，不留死代码）。
3. **升级所见即所得主幕标题并补全「选中 · 剪切与粘贴」**：
   - 将原 `Act03bWysiwygLiveEdit` 提升为正式 `Act03WysiwygLiveEdit`，主标题改为 **「直接编辑渲染公式，所见即所得」**；
   - 在现有「渲染态输入 → 渲染态跳转 → 渲染态整块删除」闭环中，无缝嵌入 **「渲染态选中 · 剪切与粘贴」**（鼠标直接在渲染分母根式上拖拽框选 → 弹出 Obsidian 操作菜单 → 点击 `Ctrl+X` 剪切至剪贴板并保留干净虚线空槽 → 点击分式右侧落光标 → 点击 `Ctrl+V` 将渲染根式原地粘贴回来，再顺势衔接整块删除）。

---

## 2. 目标语义与方案

### 2.1 电影感破壁开篇（`Act01ParseTreeVsRegex.tsx`，0.0–6.4s / `0..384f`）

- **`0.0–0.9s`（孤光聚焦）**：深空暗场中仅保留中央脉冲核心与扩散声呐环，下方打字解码 `• 你的 Obsidian 公式` 与嵌套公式源码，瞬间抓住观众视线。
- **`0.9–4.0s`（红墙受阻）**：核心滑向左侧，中央轰然落下由 36 块暗红磨砂砖块拼成的物理高墙（`⊗ 正则嵌套 · 源码壁垒`），右侧淡入蓝紫声呐目标核心（`• 实时解析树 · 所见即所得`）；核心连续发射两道光弹撞墙反弹并爆红 `✕`，底部极简提示痛点。
- **`4.0–6.4s`（整点 Drop 破墙）**：`f = 240`（4.00s，Bar 3 Beat 1）解析树高能光束瞬间穿透高墙连通右侧核心，36 块砖墙在物理初速度、旋转与重力下向四周轰然飞散，光束上方依次点亮 `\left(` → `\frac` → `\sqrt` 解析树节点徽章，底部翻转为 `01 · Struct LaTeX 解析树引擎 · 击穿公式编辑壁垒`。

### 2.2 巨型图标重击品牌幕（`Act02BrandIntro.tsx`，6.0–10.4s / `360..624f`）

- 复刻 `洛链映射` 00:07–00:10 黄金节奏：巨型 Obsidian 紫晶徽章居中重击定格（带旋转科技轨道虚线环与声呐扩散）→ 顺滑滑向左侧 → 右侧依次展开大号 `Struct LaTeX`、荧光笔刷亮的 `可能是「新一代」Obsidian LaTeX 编辑插件` 与解码特性条 → 指针以极克制点击微动效轻点底部探索胶囊切入所见即所得幕。

### 2.3 所见即所得四阶段完整闭环（`Act03WysiwygLiveEdit.tsx`，10.0–25.4s / `600..1524f`）

- 顶部 4 张苹果高光模式卡（与 `Act06` 同源 `418px × 96px` 固定几何）：`渲染态输入` / `渲染态跳转` / `选中 · 剪贴` / `渲染态删块`。
- 底部固定几何实体键帽栏扩展至 8 键（`it0+` · `/` · `sq` | `»` · `→|` | `Ctrl+X` · `Ctrl+V` | `⌫ Backspace`），与 `VisualGuideCursor` 共享单一坐标源，0px 精准命中。
- 四阶段一气呵成、零跳切：
  1. **输入（`0..240f`）**：`it0+` → `/` → 键入 $a x^2 + b$ → `sq` → 键入 $x^2 + 1$ → 完成 $I = \int_0^{+\infty}\frac{a x^2 + b}{\sqrt{x^2 + 1}}\,dx$；
  2. **跳转（`240..420f`）**：`»` 跨分子 → `→|` 二维跨槽入分母根式 → `»` 跨被开方数；
  3. **选中 · 剪切与粘贴（`420..690f`）**：指针直接在分母渲染根式 $\sqrt{x^2 + 1}$ 上水平拖拽框选（紫色选区 1:1 跟随）并弹出 Obsidian 悬浮操作菜单 → 点击 `Ctrl+X` 剪切至右上角剪贴板胶囊、分母自动保留虚线空槽 $\square$ → 指针点选分式右侧落光标 → 点击 `Ctrl+V` 将渲染根式 $\sqrt{x^2 + 1}$ 顺滑粘贴至分式后方；
  4. **整块删除（`690..924f`）**：红框锁定刚粘贴的 $\sqrt{x^2 + 1}$ → `⌫ Backspace ×1` 粒子解体 → 红框锁定整块分式 → `⌫ Backspace ×1` 整块秒删，留下零报错的 $I = \int_0^{+\infty}\,dx$。

### 2.4 全片 8 幕 54.00 秒时间线与 120 BPM 配乐（`3240` 帧 / 27 小节）

- 全部转场中心（`6.0s, 10.0s, 25.0s, 31.5s, 39.0s, 45.5s, 49.5s`）严格落拍，破墙 Drop 落于 `4.00s`（Bar 3 Beat 1），终幕 CTA 点击落于 `52.00s`（Bar 27 Beat 1）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_057.md`
- `promo/src/scenes/Act03WysiwygLiveEdit.tsx`（由 `Act03bWysiwygLiveEdit.tsx` 提升并升级为四阶段主幕）

### 修改
- `promo/src/scenes/Act01ParseTreeVsRegex.tsx`（重构为暗空孤光 → 物理红墙撞击 → 4.0s 整点光束碎墙）
- `promo/src/scenes/Act02BrandIntro.tsx`（重构为巨型图标居中重击 → 左移亮品牌名与荧光副标题）
- `promo/src/components/wysiwygLiveModel.ts`（扩展至 4 阶段 / 8 键帽 / 924 帧状态机，含选中/剪切/粘贴）
- `promo/src/components/WysiwygLivePrimitives.tsx`（支持渲染根式 1:1 拖拽紫色选区与悬浮操作菜单）
- `promo/src/components/PureWysiwygLiveFormula.tsx`（支持分母空槽与分式后粘贴根式、剪贴板动效与四阶段删块）
- `promo/src/config/i18n.ts`（更新开篇文案与 `act03` 标题「直接编辑渲染公式，所见即所得」及四阶段双语文案）
- `promo/src/config/storyboard.ts`（8 幕 54.00s / 3240f 节拍与全量音效卡点）
- `promo/src/PromoVideo.tsx`、`promo/src/Root.tsx`、`promo/WORKFLOW.md`
- `promo/scripts/generate-soundtrack.py`（54.00s / 27 小节 @ 120 BPM，4.0s 破墙整点 Drop）

### 删除（消除冗余旧幕与无用组件）
- `promo/src/scenes/Act03WysiwygPure.tsx`
- `promo/src/scenes/Act03bWysiwygLiveEdit.tsx`
- `promo/src/components/PureWysiwygEditor.tsx`
- `promo/src/components/PureMobileTeardropCard.tsx`
- `promo/src/components/LiveParseTreeGraph.tsx`（检查全库无其他引用后一并清除）

---

## 4. 验证方式

1. `promo/` 执行 `npm run gen-audio` 与 `npm run typecheck`，全库检索确认无已删除组件残留引用。
2. 渲染并逐张目检关键静帧：`Act01` 孤光聚焦 / 红墙撞击 / 4.0s 碎墙瞬间、`Act02` 图标重击与左移品牌定格、`Act03` 渲染态拖拽选中（核验指针与根式选区像素级 1:1 贴合）、剪切空槽 + 剪贴板胶囊、分式后落光标粘贴、两步原子删块，以及英文版校验。
3. 根目录执行 `npm run typecheck`、`npm test`、`npm run build` 验证插件本体零回归；导出最新中文 1080p60 宣传片并通过 `ffprobe` 校验 54.00s 音视频流。

---

## 5. 回退方案

- 通过 `git checkout c7a1352 -- promo/`（或回退至 `PLAN 56`）即可还原全部宣传片文件。
