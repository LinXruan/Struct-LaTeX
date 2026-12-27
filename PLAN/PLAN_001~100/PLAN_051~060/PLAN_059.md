# PLAN 59 — 面向竖屏手机观看的全片字体与 UI 比例放大升级

日期：2026-12-16

## 1. 需求与根因

在手机竖屏（16:9 横屏视频等比缩放至 ~360–400px 宽度，约 `0.20×` 缩放比）观看 `PLAN 58` 成片时，多处小号微文案（`12–16px`）、节点卡片、公式代码与键帽偏小，阅读吃力。需在不破坏 1920×1080 精致比例、不产生任何重叠遮挡与鼠标错位的前提下，对全部 8 幕的字体、公式、卡片、徽章与指针进行系统性放大。

---

## 2. 目标语义与方案

### 2.1 竖屏可读性基线原则
- **消除极小字号**：全片次级标注与徽章底线提升至 `18–22px`（较原 `12–15px` 提升约 `+40%～50%`）；正文与卡片标题提升至 `24–38px`；核心公式/代码提升至 `36–66px`；大标题提升至 `56–66px`。
- **释放边缘留白**：主体容器左右外边距由 `88–96px` 收紧至 `56px`（有效宽度扩展至 `1808px`），把多余暗边转化为卡片与公式的放大空间。
- **零错位指针放大**：[VisualGuideCursor.tsx](promo/src/components/VisualGuideCursor.tsx) 指针矢量放大至 `44×50`（按比例锁死尖端原点 `3.1px, 3.1px`），随行提示胶囊提升至 `19px`；所有动态几何常量（键帽中心、模式卡中心、按钮中心）继续单一数据源计算，并对公式内点击/拖拽坐标通过静帧逐点校准。

### 2.2 逐幕升级清单
1. **Act 01（解析树而非正则 + `{ Σ }` 拼块合成）**：顶部胶囊 `22px`、公式条代码 `48px`、正则错配/孤立标签 `18–19px`、解析树节点全面放大（`26px` 节点名 + `18px` 分类 + `56×54` KaTeX 徽标）、底标题 **「解析树，而非正则」** 升至 `64px`；`3×3` 拼块底座放大至 `288×288px`（`TILE_SIZE=92`）与 `{ Σ }` 图标 `196px`。
2. **Act 02（经典居中品牌幕）**：保持 `sources/pl_56/image.png` 对称构图，顶部 Obsidian 胶囊 `27px`、中央 `BrandLogoSvg` 宽扩至 `1040px`、荧光高亮主副标题 `56px`、技术栈解码条 `24px`、底部探索按钮 `460×74` / `28px`，同步校准中英指针手刷荧光起止坐标。
3. **Act 03（所见即所得四阶段）**：顶栏标题 `60px`、4 张阶段卡 `437×108`（标题 `24px` / 描述 `18px`）、渲染态核心公式放大至 `50–66px`、悬浮操作菜单与跳转/删除标签 `20px`、底部 8 键帽放大至高 `62px` / `20–21px`，同步校准拖拽选中与粘贴落标坐标。
4. **Act 04（智能删除）**：顶栏 `60px`、对比条 `24–26px`、单行彩虹源码 `36px`、右侧 `⌫ Backspace` 键 `224×64` / `25px`、底部实时 KaTeX 渲染 `52px`，同步校准矩阵与根式点击坐标。
5. **Act 05（JS 自定义输入）**：左 Rule Studio 面板 `814px` 宽（JS 代码 `22px`、底部 3 触发卡高 `114px` / `25px`），右 KaTeX 渲染区 `968px` 宽（公式 `39–66px`）。
6. **Act 06（四模式双向跳转）**：4 张模式卡 `437×136`（图标 `28px` / 标题 `25px` / 描述 `19px`）、中央公式 `44px`、底部跨度标注 `22px`。
7. **Act 07（顺手细节巡礼）**：顶胶囊 `28px`、4 张细节卡 `437×700`（标题 `38px` / 描述 `23px`）、内部 KaTeX / 彩虹代码 / `< 0.1 ms` (`66px`) 同步放大。
8. **Act 08（终幕收束）**：顶部徽章 `24px`、`BrandLogoSvg` `980px`、口号 `52px`、5 大能力胶囊 `25px`、CTA 按钮 `94px` 高 / `34px`、页脚 `23px`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_059.md`

### 修改
- `promo/src/components/VisualGuideCursor.tsx`
- `promo/src/components/openingParseTreeModel.ts`、`OpeningFormulaRibbon.tsx`、`OpeningParseTreeStage.tsx`、`IconAssemblyPortal.tsx`
- `promo/src/components/wysiwygLiveModel.ts`、`PureWysiwygLiveFormula.tsx`、`WysiwygLivePrimitives.tsx`
- `promo/src/scenes/Act01ParseTreeVsRegex.tsx`、`Act02BrandIntro.tsx`、`Act03WysiwygLiveEdit.tsx`、`Act04SmartDelete.tsx`、`Act05JsSmartInput.tsx`、`Act06SmartJump.tsx`、`Act07ExtrasRibbon.tsx`、`Act08FinaleLogo.tsx`

---

## 4. 验证方式

1. `promo/` 执行 `npm run typecheck`，确认零类型错误。
2. 渲染覆盖全部 8 幕的 10+ 关键交互静帧并逐张目检，核验字号/UI 在缩略图尺度下清晰易读、零重叠裁切、全部指针点击与拖拽选区 100% 精准对齐。
3. 导出最新中文版 1080p60 宣传片（`promo/out/struct-latex-promo-zh-1080p60.mp4`），并在仓库根目录跑通 `npm run typecheck`、`npm test`、`npm run build`。

---

## 5. 回退方案

- 通过 `git checkout -- promo/`（或回退至 `PLAN 58` 状态）即可还原调整前字号与尺寸。
