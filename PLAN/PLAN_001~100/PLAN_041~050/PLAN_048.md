# PLAN 48 — 行内所见即所得编辑框自适应高度重构与设置页核心入口提升

日期：2026-12-14

> 说明：因 `PLAN_47` 已在上一提交 `144_pl_47`（`0cfac34`）落盘并入库，按 `GEMINI.md` 编号不复用规则，本次计划顺延为 `PLAN_48`（对应提交 `145_pl_48`）。

## 1. 需求与根因

### 1.1 行内公式淡紫色编辑框未自适应公式高度
- **根因（CSS 行内盒模型的根本约束）**：
  - `143_pl_46` 为支持 Obsidian MathJax 4.1.2 行内公式自动软换行（`<mjx-math breakable="true">` + `<mjx-break>`），将 `.sl-visual-math.sl-visual-inline` 设为 `display: inline` 并直接在该 `<span>` 上绘制 `background` 与 `box-shadow`。
  - 根据 CSS Inline Formatting 规范，非替换 `display: inline` 元素的背景与边框高度严格固定为其自身字体的单行 `content area`（约 1 行正文高度），**绝不会**随内部高大的 `inline-block` 子盒（如矩阵 `pmatrix`、分式 `\frac`、`\sum\limits`、高括号 `\left(...\right)`）增高，导致公式上下大量溢出淡紫色框。
  - 若通过切换 `inline` / `inline-block` 打补丁，不仅无法解决「软换行后某一行包含矩阵/分式」的场景，还会因改变布局触发 `ResizeObserver` 振荡；而给 `display: inline` 强塞 `padding-top/bottom` 也会污染所有换行片段且无法适配非对称上下标。

### 1.2 将「所见即所得」移出「特殊设置」，提升至首页核心功能同级
- **根因（设置页导航结构冗深）**：
  - 当前「所见即所得」藏在 `首页 → 特殊设置 → 所见即所得` 的二级子页中；为此 `settingTab.ts` 不得不专门维护 `activeSpecialSubPage`、`savedSpecialScrollTop` 以及桌面端面包屑/移动端页面栈两套 `page === "special"` 嵌套路由特判。
  - 将其提升为与「智能输入」「结构删除」「光标跳转」同级的一级核心入口后，不但符合功能重要度，还能彻底删除 `settingTab.ts` 中整套「特殊设置二级嵌套子页」的特判状态与路由代码。

---

## 2. 目标语义与方案

### 2.1 行内编辑框：统一的几何驱动逐行外框层（零 CSS 特判、兼容高矩阵与软换行）

利用 MathJax CHTML 的天然结构不变式——只有 `<mjx-container>`、`<mjx-math>` 以及带 `[inline-breaks]` 属性的容器（如 `\color{red}` 生成的 `<mjx-mstyle inline-breaks="true">`）是可折行的 `display: inline` 容器，其余非 `<mjx-break>` 子节点（`<mjx-mrow>` 矩阵、`<mjx-mfrac>` 分式、`<mjx-munderover>` `\sum\limits`、`<mjx-msup>`/`<mjx-msubsup>` 等）全都是浏览器不可拆分的原子 `inline-block` 盒：

1. **几何采集（`src/editor/visual/geometryMap.ts`）**：
   - `MeasuredGeometry` 新增可选字段 `atomicBoxes?: RelativeRect[]`；
   - `measureVisualGeometry` 中新增纯递归函数 `collectInlineAtomicBoxes(root)`：仅沿 `mjx-container`、`mjx-math` 与 `[inline-breaks]` 下钻，跳过 `mjx-break` / `mjx-assistive-mml` / `mjx-help`，将其余直接原子子元素统一转换到现有 `originEl`（零尺寸原点层）坐标系。矩阵、分式与 `\sum\limits` 各自天然是单个完整盒，内部上下行绝不会被误判为软换行。
2. **统一逐行聚盒算法（`src/editor/visual/selectionGeometry.ts`）**：
   - 抽离唯一的纯函数 `groupBoxesIntoVisualRows(boxes)`，同时供 **选区高亮（`computeRunRects`）** 与 **行内编辑框（`computeInlineFrameRects`）** 复用（删除重复逐行判断逻辑）；
   - 换行判定同时覆盖小字号/窄符号（`verticalOverlap <= 2`）与相邻高行轻触场景（`boxMidY > cur.bottom && curMidY < box.top`），且排除同行负字距/微调（`\!` 等）；
   - `resolveNonOverlappingRowRects(rects, gap = 0)` 支持可选行间距 `gap`：选区保持 `gap = 0`，行内编辑框使用 `gap = 2`（防止折行相邻 1px 外边框叠加发暗）；
   - `computeInlineFrameRects(geom)`：输入 `geom.atomicBoxes`（为空时自动回退至 `[geom.contentRect]`，兜底空公式与异常渲染），每行保证不低于 `geom.baseFontPx` 高度并统一外扩 `padX = 3px, padY = 2px` 后做无重叠裁剪。
3. **共享矩形层渲染（`src/editor/visual/visualSelectionRenderer.ts`、`visualSelectionOverlay.ts`、`visualWidgetSession.ts`）**：
   - `VisualSelectionRenderer` 抽离通用矩形池同步函数 `syncRectPool`，同时管理新增的零尺寸背景框层 `frameLayerEl`（`.sl-visual-frame-layer`，DOM 顺序位于 `.sl-visual-selection-layer` 之前、`z-index: 0`）与原选区层 `layerEl`；
   - `VisualWidgetSession` 仅对 `!isBlockWidget`（即行内 `$...$` 及非独占 `> $$...$$`）挂载 `frameLayerEl`，且仅在 `geom` 重新测量（渲染完成或 `ResizeObserver` 触发）时刷新外框，纯光标移动零 DOM 写入、零回流、零 `ResizeObserver` 反馈环；
   - 独占块级 `.sl-visual-math.sl-visual-block` 继续直接由原生 CSS 块盒承载边框与背景（自带高度自适应与水平滚动裁剪）。
4. **样式精简（`styles.css`）**：
   - 将 `background` 与 `box-shadow` 从 `.sl-visual-math` 基类移至 `.sl-visual-math.sl-visual-block` 与 `.sl-visual-frame-rect`；
   - `.sl-visual-math.sl-visual-inline` 删去失效的行内 `padding`/`margin`/`box-decoration-break`，回归极简 `display: inline;`；
   - `.sl-visual-frame-layer` 与 `.sl-visual-selection-layer` 共享零尺寸原点层样式。

### 2.2 设置页重构：将「所见即所得」提升为一级核心功能并删除嵌套特判

1. **路由扁平化与删除优先（`src/settings/settingGeneralSection.ts`、`settingTab.ts`）**：
   - `SettingsSubPage` 扩展为 `"visualMath" | "input" | "delete" | "jump" | "special" | "about"`；
   - **删除** `settingTab.ts` 中的 `activeSpecialSubPage`、`savedSpecialScrollTop`、桌面端与移动端两套 `page === "special"` 二级嵌套路由代码，让 `special` 与 `visualMath` 均走统一的一级页面分发分支。
2. **首页入口提升与职责拆分（`src/settings/settingHomeView.ts`、`settingVisualMathPage.ts`、`settingAboutAndSpecial.ts`）**：
   - 在 `settingHomeView.ts` 的「核心功能」（`coreCard`）卡片第 4 位新增「所见即所得」导航项（顺序：智能输入 / 结构删除 / 光标跳转 / 所见即所得，使用 `eye` 图标并显示绿/灰状态点及 `已开启`/`已关闭` 摘要）；
   - 将 `renderVisualMathSettingsPage` 从 `settingAboutAndSpecial.ts` 独立迁出至 [settingVisualMathPage.ts](src/settings/settingVisualMathPage.ts)，并从 `renderSpecialSettingsPage` 中彻底移除 `visualCard` 与 `onOpenVisualMath` 回调参数（`settingAboutAndSpecial.ts` 回归纯粹的特殊设置与关于页）。
3. **国际化键位整理（`src/i18n/types.ts`、`zh.ts`、`en.ts`）**：
   - 新增 `settings.nav.visualMath`（`所见即所得` / `Visual Math Editing`）与 `settings.nav.visualMathDesc`（`隐藏源码原地渲染编辑公式` / `Edit rendered formulas in place without raw TeX`）；
   - 将原 `settings.special.visualMath.*` 提升为平级 `settings.visualMath.*`，并删除已被 `settings.nav.visualMath` 取代的 `navTitle` 冗余键（不改动任何持久化设置字段名，100% 向后兼容 `data.json`）。
4. **内部版本号递增**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"144"` 递增至 `"145"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_048.md`：本计划文档。
- `src/settings/settingVisualMathPage.ts`：独立的「所见即所得」一级设置页渲染模块。

### 修改
- `src/editor/visual/geometryMap.ts`：`MeasuredGeometry` 增加 `atomicBoxes` 及 `collectInlineAtomicBoxes` 采集。
- `src/editor/visual/selectionGeometry.ts`：统一 `groupBoxesIntoVisualRows`、支持 `resolveNonOverlappingRowRects(..., gap)`、新增 `computeInlineFrameRects`。
- `src/editor/visual/visualSelectionRenderer.ts`、`visualSelectionOverlay.ts`、`visualWidgetSession.ts`：共享矩形池渲染行内编辑框层 `frameLayerEl`，按需同步且仅作用于非块级组件。
- `styles.css`：将边框/背景迁移至 `.sl-visual-block` 与 `.sl-visual-frame-rect`，精简 `.sl-visual-inline`。
- `src/settings/settingGeneralSection.ts`、`settingHomeView.ts`、`settingTab.ts`、`settingAboutAndSpecial.ts`：提升「所见即所得」为一级核心页面，删除 `activeSpecialSubPage` 嵌套路由特判，递增 `BUILD_TAG` 至 `"145"`。
- `src/i18n/types.ts`、`zh.ts`、`en.ts`：新增平级导航与 `settings.visualMath.*` 键位，清理旧 `settings.special.visualMath.*`。
- `tests/visual/geometryMap.test.ts`、`tests/visual/visualOverlayAndTouch.test.ts`、`tests/settings/toolbarAndI18n.test.ts`：补充行内高公式/跨行软换行/空公式外框几何与渲染单测，以及设置页 i18n 单测。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、全部改动 `.ts` 文件 `npx eslint`、`npm run build` 全部通过，确认 `main.js` 不内联 `obsidian` / `@codemirror/*` / `@lezer/*`。
2. 自动化单测覆盖：
   - 单行高矩阵 `$A = \begin{pmatrix}...\end{pmatrix}$` 与 `\sum\limits` 外框完整包覆最高子盒且绝不误拆行；
   - 跨行软换行行内公式（含第二行带高矩阵/分式、行间轻触）生成逐行自适应高度的无重叠外框；
   - 短符号（`$-$`）保底字高与空公式（`atomicBoxes` 为空时回退 `contentRect`）；
   - `VisualSelectionOverlay` 清除选区（`clearSelection`）绝不影响 `.sl-visual-frame-layer`；
   - `zh`/`en` 字典键位完全一致且旧 `settings.special.visualMath.*` 零残留。
3. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\` 供用户实机验收。

---

## 5. 回退方案

- 不涉及任何持久化配置字段（`data.json` / `rules.json` / `trigger.json`）变更；如需回退，直接 `git checkout` 回 `144_pl_47`（`0cfac34`）并重新构建即可。
