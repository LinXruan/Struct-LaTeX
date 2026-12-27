# PLAN 58 — 重构宣传片「解析树而非正则」开篇、`{ Σ }` 图标拼块合成转场与第二幕经典构图回归

日期：2026-12-16

## 1. 需求与根因

审阅 `PLAN 57` 成片后明确三项核心问题与升级方向：

1. **开篇（Act 01）脱离产品核心基因**：
   - `PLAN 57` 沿用了网络穿透类的「撞红墙/轰碎砖墙」隐喻，与 Struct LaTeX「**基于实时解析树而非正则**」的核心架构关联较弱，无法一眼证明正则在嵌套公式上的先天失效，也未充分展现真实解析树的结构之美。
2. **缺少插件专属官方图标 `{ Σ }` 的视觉凝聚与动效转场**：
   - 插件拥有极富辨识度的矢量图标 `lucide-braces-sigma`（由左大括号 `{`、数学求和符 `Σ`、右大括号 `}` 三块结构组成），天然象征「作用域配对括号 + 数学语义对象」。
   - 将解析树节点直接转化为 **3×3 黑曜石玻璃拼块 + `{` / `Σ` / `}` 三大核心结构件的磁吸拼块合成**，再以 `{   }` 括号水平展开揭幕品牌全称，可实现开篇到品牌幕的无缝电影级衔接。
3. **第二幕（Act 02）构图需回归 `sources/pl_56/image.png`（即 `PLAN 55` 居中构图）**：
   - `PLAN 57` 在 `Struct LaTeX` 左侧放置巨型 Obsidian 图标破坏了官方字标的对称美感；应恢复 `PLAN 55`（`c7a1352`）的居中纯享构图——顶部精致 Obsidian 社区开源胶囊、中央大号 `Struct LaTeX` 字标与同心光环、指针手刷紫色荧光高亮副标题、技术栈解码条与底部探索按钮点击。

---

## 2. 目标语义与方案

### 2.1 开篇 Act 01：「解析树，而非正则」+ `{ Σ }` 拼块合成转场（`0.00s–8.40s` / `0..504f`）

以真实嵌套公式 `\frac{\sqrt{x^2+1}}{1+\frac{\alpha}{\beta}}`（实时接入 `src/parser/builder.ts` 与 `src/parser/rainbowResolver.ts`）贯穿四个精准卡拍段落（120 BPM）：

1. **阶段一 · 暗空聚焦与正则错配实证（`0..216f` / `0.0s–3.6s`）**：
   - 深空暗场中展开大号等宽嵌套公式 `\frac{\sqrt{x^2+1}}{1+\frac{\alpha}{\beta}}`；
   - 红色正则扫描光束（`/\\frac\{([^}]*)\}/`）自左向右扫过：
     - `f = 90`（`1.5s`）：贪婪/惰性正则在 `\frac{` 后撞上首个 `}`（实际属于 `\sqrt{x^2+1}`），拉出刺眼红弧直接将 `\sqrt` 拦腰截断并遗留孤立 `}`；
     - `f = 150`（`2.5s`）：二次尝试在嵌套分式处彻底错配，红色故障裂纹与 `ERR: NESTING > 1` 警示脉冲爆发，底部点明痛点「传统正则面对多层嵌套，括号错配即崩坏」。
2. **阶段二 · 词法光刃清障与 4.00s 整点 Drop 真实解析树绽放（`216..360f` / `3.6s–6.0s`）**：
   - `216..240f`：青紫词法光刃自左向右切碎红色正则报错，瞬间点亮来自真实 `collectRainbowBracketSpans()` 的多层彩虹括号；
   - **`f = 240`（`4.00s`，Bar 3 Beat 1 整点 Drop）**：公式条优雅上移至顶部，由真实 `buildMathTree()` 解析出的 3 层对称发光对象树自上而下丝滑展开（`\frac` → `\sqrt` / `1+` / `\frac` → `x²+1` / `α` / `β`），顶部配对彩虹括号弧线同步点亮；
   - `274..354f`：结构光脉冲依次点亮 `\sqrt{x²+1}` 与内层 `\frac{\alpha}{\beta}` 子树，并与顶部公式精确字符区间 `1:1` 联动高亮；底部定调核心主张 **「解析树，而非正则」**。
3. **阶段三 · `{ Σ }` 官方图标 3×3 拼块磁吸合成（`360..462f` / `6.0s–7.7s`）**：
   - 解析树 7 个节点与顶部 2 个外层大括号锚点（共 9 处精确坐标）化作 **9 块倒角黑曜石玻璃拼块**，带微妙 3D 透视旋转向中心 `(960, 412)` 逐层磁吸合拢成 `3×3` 精致应用图标底座，接缝闪光融合成一体；
   - 同步飞入官方 `lucide-braces-sigma` 图标的 3 条矢量结构件：左大括号 `{` 自左切入、右大括号 `}` 自右切入、中心 `Σ` 自上落位，于 **`f = 420`（`7.00s`，Bar 4 Beat 3）** 内敛夹紧锁合，触发 45° 镜面高光扫过、青紫冲击波环与微粒子，完整定格 `{ Σ }` 插件徽标。
4. **阶段四 · `{   }` 括号展开转场无缝揭幕 Act 02（`462..504f` / `7.7s–8.4s`）**：
   - 9 块玻璃底座轻柔化作星尘隐退，纯矢量 `{` 与 `}` 以苹果风贝塞尔曲线水平对称展开，犹如打开一对巨型 LaTeX 作用域大括号 `{        }`，中心 `Σ` 化作光晕于 `(960, 412)` 原地绽放出 Act 02 的居中 `Struct LaTeX` 字标，实现零黑场、零割裂的几何连贯转场。

### 2.2 第二幕 Act 02：回归 `sources/pl_56/image.png` 经典居中构图（`8.00s–12.40s` / `480..744f`）

- 完整恢复 `PLAN 55`（`c7a1352`）对称居中视觉：
  - 顶部 `y = 214`：精致 Obsidian 社区开源胶囊（`ObsidianGemSvg size={26}` + `Obsidian 社区开源插件 · Desktop & Mobile`）；
  - 中央 `y = 412`：大号居中 `BrandLogoSvg`（`width = 820`，无左侧累赘大图标）+ 同心光环；
  - `y = 566`：`VisualGuideCursor` 指针横向划过并 1:1 刷出紫色荧光高亮 `「新一代」Obsidian`；
  - `y = 668`：解码技术栈条（`PARSE TREE` 置首，与 `sources/pl_56/image.png` 一致）；
  - `y = 787`：指针精准点中底部探索胶囊触发 `iris-expand` 切入所见即所得实战幕。
- 新增轻量无黑幕的 `brace-bloom` 入场转场模式，确保 Act 01 展开的 `{  }` 括号与 Act 02 字标绽放自然叠合。

### 2.3 全片 8 幕 56.00 秒时间线与 120 BPM 配乐同步（`3360` 帧 / 28 小节）

- Act 01 净时长由 `6.0s` 调整为 `8.0s`（+1 完整音乐小节），`Act02`–`Act08` 整体顺延 `+120f`（`+2.00s`）：
  - 转场中心：`8.0s, 12.0s, 27.0s, 33.5s, 41.0s, 47.5s, 51.5s`，全部精确卡拍；
  - 破墙/解析树 Drop 仍锚定 `4.00s`（Bar 3 Beat 1），`{ Σ }` 图标锁合锚定 `7.00s`（Bar 4 Beat 3），终幕 CTA 点击锚定 `54.00s`（Bar 28 Beat 1）；
- 同步扩展 `promo/scripts/generate-soundtrack.py` 至 `56.00s`（28 小节），并更新 `storyboard.ts` 全量音效卡点。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_058.md`
- `promo/src/components/PluginIconSvg.tsx`（官方 `lucide-braces-sigma` `{ Σ }` 矢量图标，支持三段独立位移动效与描边光效）
- `promo/src/components/openingParseTreeModel.ts`（接入真实 `src/parser/builder.ts` 提取节点区间、彩虹括号配对与 9 处拼块起点）
- `promo/src/components/OpeningFormulaRibbon.tsx`（公式条、正则错配弧、词法光刃左至右擦除与彩虹括号匹配弧）
- `promo/src/components/OpeningParseTreeStage.tsx`（真实 `buildMathTree` 驱动的 3 层发光解析树与子树联动高亮）
- `promo/src/components/IconAssemblyPortal.tsx`（9 块黑曜石拼块磁吸合拢 + `{ Σ }` 三结构件锁定 + `{  }` 括号展开揭幕转场）

### 修改
- `promo/src/scenes/Act01ParseTreeVsRegex.tsx`（重构为正则嵌套错配实证 → 4.0s 解析树展开 → 6.0s `{ Σ }` 拼块合成与括号展开转场）
- `promo/src/scenes/Act02BrandIntro.tsx`（恢复 `sources/pl_56/image.png` / `PLAN 55` 居中构图与指针手刷荧光高亮）
- `promo/src/components/ActCameraPortal.tsx`（新增 `brace-bloom` 零黑幕平滑绽放入场模式）
- `promo/src/PromoVideo.tsx`（Act 01→02 切换为 `exitMode="none"` + `enterMode="brace-bloom"` 无缝接力）
- `promo/src/config/storyboard.ts`（更新 8 幕 56.00s / `3360f` 节拍与全量精准音效卡点）
- `promo/src/config/i18n.ts`（更新 `act01` 解析树对比文案与 `act02` `PARSE TREE` 置首技术栈条，中英双语同步）
- `promo/scripts/generate-soundtrack.py`（配乐扩展至 `56.00s` / 28 小节 @ 120 BPM，适配 4.0s Drop 与 8.0s 品牌揭幕）
- `promo/WORKFLOW.md`（同步最新 56.00s 开篇与结构说明）

---

## 4. 验证方式

1. 在 `promo/` 执行 `npm run gen-audio` 与 `npm run typecheck`，确认 56.00s 配乐生成与 TypeScript 零报错。
2. 使用 Remotion 渲染并逐张目检关键静帧（覆盖中/英双语）：
   - Act 01：公式初现（`f=36`）、正则首撞截断 `\sqrt`（`f=102`）、嵌套崩坏（`f=162`）、词法光刃清障（`f=226`）、4.0s 解析树展开与子树联动高亮（`f=295`、`f=335`）、3×3 拼块磁吸聚合（`f=390`）、`{ Σ }` 图标锁合定格（`f=432`）、`{  }` 括号展开与 Act 02 `Struct LaTeX` 叠合瞬间（全局 `f=486`）；
   - Act 02：指针刷高亮中段与终段、点击底部 CTA 瞬间，核验与 `sources/pl_56/image.png` 一致且零错位。
3. 清理全部临时静帧；在仓库根目录执行 `npm run typecheck`、`npm test`、`npm run build`，确保插件本体构建与单测 100% 通过。

---

## 5. 回退方案

- 通过 `git checkout 37fac64 -- promo/` 并删除新增的 5 个 `promo/src/components/` 文件即可一键还原至 `PLAN 57` 状态。
