# PLAN 60 — 全片大字号高可读性重排升级（按钮 / 卡片 / 代码 / 公式全面放大）

日期：2026-12-16

## 1. 需求与根因

虽然 `PLAN 59` 将部分微文案从 `12–16px` 略微上调至 `17–22px`，但在 1920×1080 视频画幅中，绝大多数按钮、键帽、卡片说明、窗口栏、状态标签与代码文字仍停留在 `17–28px`，画面内存在大量未利用的暗色留白，导致在常规播放器与手机端观看时文字依然偏小、辨识吃力；此外 `promo/out/struct-latex-promo-zh-1080p60.mp4` 亦未同步至最新大字号版本。

本计划对全部 8 幕及通用交互组件进行二次大幅字号与控件比例升级，消除全部低于 `22px` 的细小文本，让包括按钮、键帽、状态胶囊、卡片描述与源码在内的每一处字号都达到清晰醒目的成片标准，并同步重新导出 1080p60 成片。

---

## 2. 目标语义与方案

### 2.1 新排版字号阶梯（1920×1080 画幅）
- **次级标签 / 卡片说明 / 底部元信息**：提升至 `23–32px`（较 `PLAN 59` 的 `17–22px` 再提升 `+35%～50%`），同时适当提高次级文本明度至 `#CBD5E1` / `#94A3B8`。
- **按钮 / 键帽 / 操作菜单 / 徽章胶囊**：提升至 `27–42px`（Act 02 CTA `38px`、Act 03 8 键帽 `27–28px` 与悬浮操作菜单 `29px`、Act 04 `⌫ Backspace` `32px`、Act 05 筛选芯片 `28px` 与触发卡 `34px/26px`、Act 08 能力胶囊 `33px` 与 CTA `42px`）。
- **核心公式 / 源码展示**：Act 01 主公式条 `60px`、Act 03 所见即所得公式 `64–84px`、Act 04 单行源码 `40px` + 实时 KaTeX `72px`、Act 05 JS 代码 `28px` + KaTeX `52–92px`、Act 06 跳转公式 `48px`。
- **大标题与主口号**：全面提升至 `66–78px`；Act 03/06 顶栏改为双行布局（首行左右排布 kicker 与右侧状态胶囊，次行独占整宽渲染主标题），彻底杜绝中英长标题换行或碰撞。
- **画布边距与指针同步放大**：主体容器左右边距收紧至 `40px`（有效宽度 `1840px`），[VisualGuideCursor.tsx](promo/src/components/VisualGuideCursor.tsx) 指针放大至 `52×59`（尖端锚点 `3.7px, 3.7px`），随行提示胶囊提升至 `26px` 并增加右侧/底部边缘自动翻转防裁切。

### 2.2 逐幕升级要点
1. **Act 01（解析树而非正则 + `{ Σ }` 合成）**：顶部状态胶囊 `30px`、主公式条 `60px`、错配/孤立标签 `27–28px`、正则诊断条 `26–34px`、痛点横幅 `44px`；解析树 7 节点横向舒展至 `x=215..1825`（节点标题 `36px` / 分类 `25px` / KaTeX `29–34px` / 分支槽标签 `25px`）；底部核心论断 `78px` + 副标题 `32px`；3×3 拼块底座放大至 `326px`（`TILE_SIZE=104`）、`{ Σ }` 图标 `222px`、底部签名 `32px`。
2. **Act 02（居中品牌幕）**：顶部 Obsidian 胶囊 `36px`（图标 `44px`）、`BrandLogoSvg` `1160px`、荧光高亮主标题 `70px`、技术栈解码条 `31px`（紧缩字距 `0.08em`）、底部探索 CTA 按钮 `600×96` / `38px`，静帧实测校准中英手刷荧光起止坐标（ZH `476..1156`、EN `328..1014`）。
3. **Act 03（所见即所得四阶段）**：顶栏 kicker `28px` / 主标题 `68px`（EN `60px`） / 右上角纯视觉胶囊 `28px`（EN `25px`）；4 阶段卡 `446×124`（图标 `66×66` `28px`、标题 `31px`、描述 `24px`/EN `21px`）；窗口顶栏 `23–26px`；阶段与剪贴板胶囊 `26px`；核心公式 `64–84px`、跳转/删块标签 `28px`、悬浮操作菜单 `29px`；底栏 `122px` 高（状态条 `26px`/EN `22px`，8 枚 `76px` 高键帽 `27–28px`），静帧实测校准拖拽选区（`952..1244, y=722`）与粘贴落标（`1266, 653`）。
4. **Act 04（智能删除）**：顶栏 `28px` / `68px`（EN `60px`）；对比条 `30–31px` + `Backspace ×24` `29px`；主卡控制栏标题 `34px` / 状态 `28px` / `⌫ Backspace` 按钮 `284×76` `32px`；单行彩虹源码 `40px`；底部实时渲染框 `372px` 高（徽章 `27px`、KaTeX `72px`），静帧实测校准矩阵（`x=1440`）与根式（`x=728`）点击坐标。
5. **Act 05（JS 自定义输入）**：顶栏 `28px` / `68px`（EN `58px`）；左 Rule Studio `870px` 宽（标题 `36px` / 计数 `26px` / 方言 `25px` / 筛选芯片 `28px` / JS 代码拆行后放大至 `28px` / 底部 3 触发卡 `144px` 高 `34px`+`26px`）；右渲染区 `948px` 宽（触发键 `38px` / 标题 `34px` / KaTeX `52–92px` / 底注 `24px`）。
6. **Act 06（四模式双向跳转）**：顶栏 `28px` / `66px`（EN `62px`） / 对比胶囊 `28px`（EN `25px`）；4 模式卡 `446×152`（图标 `74×74` `36px`、标题 `34px`、描述 `26px`/EN `23px`）；主舞台模式胶囊 `33px` / `relPos` `30px` / 公式 `48px` / 底部跨度胶囊 `30px` / 底注 `26px`。
7. **Act 07（顺手细节巡礼）**：顶胶囊 `38px`；4 细节卡 `446×816`（标题 `46px`/EN `42px`、描述 `29px`/EN `26px`）；内预览框 `490px` 高（彩虹代码 `30px`、自适应 KaTeX `68px`+标注 `28px`、行内源码 `21px`+悬浮卡 `54px`、`< 0.1 ms` `74px`+`Desktop & Mobile` `31px`）。
8. **Act 08（终幕收束）**：顶部徽章 `33px`（图标 `40px`）、`BrandLogoSvg` `1120px`、口号 `68px`、5 能力胶囊 `33px`（EN `31px`）、CTA 按钮 `112px` 高 / `42px`、页脚 `31px`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_060.md`

### 修改
- `promo/src/components/VisualGuideCursor.tsx`、`ScrambleText.tsx`
- `promo/src/components/openingParseTreeModel.ts`、`OpeningFormulaRibbon.tsx`、`OpeningParseTreeStage.tsx`、`IconAssemblyPortal.tsx`
- `promo/src/components/wysiwygLiveModel.ts`、`PureWysiwygLiveFormula.tsx`、`WysiwygLivePrimitives.tsx`
- `promo/src/scenes/Act01ParseTreeVsRegex.tsx`、`Act02BrandIntro.tsx`、`Act03WysiwygLiveEdit.tsx`、`Act04SmartDelete.tsx`、`Act05JsSmartInput.tsx`、`Act06SmartJump.tsx`、`Act07ExtrasRibbon.tsx`、`Act08FinaleLogo.tsx`
- 导出刷新：`promo/out/struct-latex-promo-zh-1080p60.mp4`

---

## 4. 验证方式

1. `promo/` 执行 `npm run typecheck`，确认零类型错误。
2. 渲染完整合片（深色背景）覆盖全部 8 幕的中英关键静帧并逐张目检，确认所有文本与按钮清晰易读、零裁切、零重叠、全部交互指针点击/拖拽与高亮扫掠 100% 精准对齐。
3. 导出最新中文版 1080p60 宣传片（`promo/out/struct-latex-promo-zh-1080p60.mp4`），并在仓库根目录执行 `npm run typecheck`、`npm test`、`npm run build` 确认主工程全绿。

---

## 5. 回退方案

- 通过 `git checkout -- promo/` 回退至 `PLAN 59` 状态即可还原全部字号与布局改动。
