# PLAN 104 — 支持纯空白边距缩进块级公式所见即所得与列表带缩进自动规范化

日期：2026-12-30

## 1. 需求与根因

针对用户反馈的缩进单行块级公式在所见即所得模式下无法点击打开问题：

```markdown
   $$\begin{cases} u_{t} - u_{xx} = 0, & -\infty < x < \infty,\; t > 0, \\ u(x, 0) = 0, & -\infty < x < \infty. \end{cases}$$
```

以及同类场景（顶层 1–3 空格缩进、顶层多行缩进块、列表续行纯缩进块 `1. item\n   $$...$$`、列表首行/续行带文字同行块 `1. 考虑方程：   $$...$$` / `- item\n  说明：   $$...$$`）的统一体验需求（用户确认采用 **1B + 2B + 3A** 方案）：

1. **`isStandaloneBlockMath` 过度严格，拒绝纯水平空白边距的独立块级公式**：
   - 原实现要求 `region.blockFrom === startLine.from && region.blockTo === endLine.to`（零前导/尾随空白）。
   - Obsidian 1.16.2 真机 CDP 探测确认：只要块级公式 `$$...$$` 不在引用块/Callout 内且开界行 `$$` 前与闭界行 `$$` 后仅含水平空白（`/^[ \t]*$/`），Obsidian Live Preview 均将其按独立块级 `Decoration.replace({ block: true })` 渲染于 `[region.blockFrom, region.blockTo]`，聚焦时紧随 `region.blockTo` 输出 `.math-block`；与我们的 `.sl-visual-block` 覆盖 `[region.blockFrom, region.blockTo]` 完全一致，可由 `.sl-visual-block + .math-block { display: none; }` 零双渲染、零跳动隐藏（方案 **3A**）。
2. **容器分类与自动规范化缺少统一缩进模型**：
   - 原 `blockMathContainer.ts` 使用单行正则 `/^(?:\t| {2,})/` 一刀切排除所有 ≥2 空格缩进行，既误伤顶层 2–3 空格普通段落，也无法为列表项与列表续行提供对齐缩进；
   - 原 `mathNormalizer.ts` 仅支持 0 缩进（`"\n"`）的外侧/内侧换行，无法在列表项（`1. 考虑方程：   $$...$$` → 方案 **1B**）和列表续行（`1. 考虑方程：\n   $$...$$` → 方案 **2B**）上保持列表缩进自动折行与内侧换行，且未对顶层多行缩进块的闭界行缩进做对称清理（`   $$\n   x+1\n   $$` 仅删开界缩进导致闭界残留 `   `）。
3. **列表续行向上扫描边界**：
   - 向上扫描列表续行时须屏蔽带 1–3 空格缩进的围栏代码块（`  ``` `）以及前置多行 `$$...$$` 公式体内的 0 缩进内容行，避免假列表误判或错误断链。

---

## 2. 目标语义与方案

遵循「纯粹对象与零特例」「分层解耦」「单一真相源」「单文件 ≤300 行」原则，构建统一缩进契约 `blockLineIndent`：

### 2.1 独立块级公式边界与交互（方案 3A）
- **`src/editor/visual/visualNavigation.ts`**：`isStandaloneBlockMath(doc, region)` 放宽为开界行 `$$` 前与闭界行 `$$` 后仅含水平空白（`/^[ \t]*$/`），保留与 Obsidian 一致的前导空白行以实现进出零跳动；同行含非空白文本的块级公式仍返回 `false` 杜绝双渲染；引用块/Callout（含懒延续）仍由 `isVisualEligibleRegion` 拦截。
- **`src/editor/visual/visualRegionLocator.ts`**：`findEntryRegionForArrow` 跨行步入块级公式时对称跳过行首/行尾水平空白。
- **`src/editor/visual/visualEditSession.ts`**：`insertEnter()` 在缩进块级公式内按回车插入 `\\\\\n${blockIndent}`，保持多行续行缩进整洁不掉回 0 列。

### 2.2 统一容器缩进解析（`src/editor/blockMathContainer.ts`）
- 新增 CommonMark 列宽计算 `getLeadingIndentWidth` 与健壮的 `findEnclosingListContentIndent` / `isLineInMarkdownListContinuation`：
  - 向上有界扫描（≤200 行），精确处理紧凑列表、松散列表内容缩进列宽、嵌套外层列表回溯、零缩进正文+空行断链；
  - 遇到 0 列围栏直接终止、遇到 1–3 列缩进围栏成对跳过内部代码块；遇到独立 `$$` 分隔行成对跳过前置多行公式体内的 0 缩进内容行。
- 新增统一入口 `resolveBlockMathNormalizationIndent(state, blockFrom, blockTo): string | null`：
  - 引用块/Callout、Markdown 表格、ATX 标题、裸列表标记行（`- $$x$$`、`1. $$x$$`、`- [ ] $$x$$`，marker 与 `$$` 之间无正文）→ 返回 `null`；
  - **列表标记行含正文**（如 `1. 考虑方程：   $$...$$`、`- 考虑方程：$$...$$`、`- [ ] 任务 $$...$$`、`  - 子项 $$...$$`，方案 **1B**）→ 返回该列表项的 CommonMark 续行缩进空格（如 `"   "` / `"  "` / `"    "`）；
  - **列表续行**（含紧凑/松散/嵌套列表续行，如 `1. item\n   $$...$$`、`1. item\n   说明：   $$...$$`、`- a\n  - b\n    $$...$$`，方案 **1B + 2B**；若缩进相对列表内容缩进再多 ≥4 列即列表内缩进代码块则返回 `null`）→ 返回当前行前导缩进（若紧凑列表缩进窄于列表内容缩进则补齐至列表内容缩进）；
  - **顶层 ≥4 列/Tab 缩进代码块**（无上文列表）→ 返回 `null`（不改写源码，Live Preview 下仍可原地进入所见即所得）；
  - **顶层 0–3 空格普通行** → 返回 `""`。

### 2.3 统一带缩进规范化规划与对称清理（`src/visual/mathNormalizer.ts` & `src/editor/mathNormalization.ts` & `src/editor/visual/visualBoundaryEntry.ts`）
- **`src/visual/mathNormalizer.ts`**：`MathNormalizationInput` 新增可选 `blockLineIndent?: string`（默认 `""`）：
  - 外侧断行/整理：同行前有正文时以 `"\n" + indent` 替换尾部空格；纯空白前缀与 `indent` 不同时替换为 `indent`（相同时零编辑保持幂等）；同行后有正文时以 `"\n" + indent` 替换前导空格，纯尾随空白删除；
  - 内侧换行与闭界行对称清理：无前导换行时以 `"\n" + indent` 替换前导空格；无尾随换行时以 `"\n" + indent` 替换尾随空格；已有尾随换行但闭界行前缩进与 `indent` 不一致时（如顶层 `   $$\n   x+1\n   $$` 闭界残留 `"   "`，或列表 `1. item\n   $$\n   x+1\n$$` 闭界缺 `"   "`），将其对称整理为 `indent`（保留公式体自身的故意缩进）。
- **`src/editor/mathNormalization.ts`**：`canPromoteBlockMathToVisual` 与 `planEditorMathNormalization` 统一复用 `resolveBlockMathNormalizationIndent`，透传 `blockLineIndent`，使 `1B`（列表同行文字 + `$$` 自动带缩进折行晋升）与 `2B`（列表续行单行块自动带缩进内侧换行）同源生效并兼容 `PLAN_103` Vim 模态切入规范化。
- **`src/editor/visual/visualBoundaryEntry.ts`**：当块级公式发生 `e.from < region.blockFrom`（如剥离顶层 `"   "` 导致上方空 `.cm-line` 消失产生垂直位移）或 `e.from <= region.blockFrom && e.insert.includes("\n")`（折行下移）时清理过期 `PendingClickCoords`，其余原地展开场景（如 `1. item\n   $$x+1$$` 保留原缩进直接三行化）保持点击坐标精确落标。
- **`src/i18n/zh.ts` & `src/i18n/en.ts`**：同步更新 `settings.special.normalization.blockNewlines.desc` 描述文案。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_104.md`：本计划文档。

### 修改
- `src/editor/blockMathContainer.ts`：新增 `getLeadingIndentWidth`、`isLineInMarkdownListContinuation`、`resolveBlockMathNormalizationIndent`，加固围栏代码块与前置多行公式体扫描边界。
- `src/visual/mathNormalizer.ts`：新增 `blockLineIndent` 支持带缩进外侧/内侧换行规划与闭界行缩进对称清理。
- `src/editor/mathNormalization.ts`：接入 `resolveBlockMathNormalizationIndent` 与 `blockLineIndent`，统一守卫顶层与列表容器规范化与晋升。
- `src/editor/visual/visualNavigation.ts`：`isStandaloneBlockMath` 支持开/闭界行纯水平空白边距（方案 3A）。
- `src/editor/visual/visualRegionLocator.ts`：`findEntryRegionForArrow` 跨行步入跳过块级公式行首/行尾水平空白。
- `src/editor/visual/visualBoundaryEntry.ts`：块级公式存在 `e.from < region.blockFrom` 编辑时清理过期 `PendingClickCoords`。
- `src/editor/visual/visualEditSession.ts`：`insertEnter()` 在缩进块级公式内续行保留块前导缩进。
- `src/i18n/zh.ts` & `src/i18n/en.ts`：更新 `blockNewlines.desc` 文案。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"189"`。
- 单测扩充：`tests/editor/calloutCompat.test.ts`、`tests/editor/mathNormalization.test.ts`、`tests/visual/mathNormalizer.test.ts`、`tests/visual/visualInputAndKeyboard.test.ts`。

### 删除
- `src/editor/blockMathContainer.ts` 中被 `resolveBlockMathNormalizationIndent` 取代的 `isBlockMathNormalizableTopLevel` 与粗粒度单行正则 `isIndentedContinuationLine`。

---

## 4. 验证方式

1. **自动化单测与全量门禁**：
   - `npm run typecheck`、`npm test`、`npm run lint`（2E/1W 基线零新增）、`npm run build`（产物 `main.js` 无外部依赖内联）全绿，并部署至 `TestObsidian`。
   - 单元测试全覆盖：
     - 用户原用例（顶层 3 空格 `\begin{cases}...\end{cases}` 开启/关闭规范化）；
     - 顶层多行缩进块 `   $$\n   x+1\n   $$` 开闭界对称去缩进及幂等性；
     - 方案 1B：`1. 考虑方程：   $$x+1$$`、`- 考虑方程：$$x+1$$`、`- [ ] 任务 $$x+1$$`、`  - 子项 $$x+1$$`、`1. 条目\n   说明：   $$x+1$$   后文` 带缩进自动折行晋升；裸标记 `- $$x+1$$` / `1. $$x+1$$` / `- [ ] $$x+1$$` 保持安全跳过；
     - 方案 2B：`1. item\n   $$x+1$$`、`- item\n  $$x+1$$`、嵌套 `- a\n  - b\n    $$x+1$$`、闭界漏缩进 `1. item\n   $$\n   x+1\n$$` 带缩进三行化与幂等性，以及 `insertEnter()` 保留块缩进；
     - 列表内缩进代码块（`- item\n      $$x+1$$`）、顶层 4 空格/Tab、引用块/懒引用块、表格、标题严格不改写；
     - 回溯边界：缩进围栏代码块内伪列表不误判、列表内前置顶格公式体 `1. item\n   $$\na\n   $$\n\n   $$b$$` 不误断链；
     - 跨行方向键步入对称性与 `PLAN_103` Vim 模式叠加兼容。
2. **真机 CDP 联调验证（叠加 `PLAN_103` Vim 模式）**：
   - 热重载插件后，实测用户原用例（开启/关闭规范化）、1B（`1. 考虑方程：   $$...$$` 点击自动带缩进折行进所见即所得）、2B（`1. 考虑方程：\n   $$...$$` 点击带缩进三行化进所见即所得 + 按 Enter 保留缩进）、3A（零跳动、零双渲染）、顶层多行对称清理、以及 **Vim Normal → Insert (`i`/`a`) → `<Esc>` 退出**在缩进块级公式上的模态联动；
   - 跑完 `smoke.json`、`editing-core.json`、`extreme-containers.json`、`visual-math.json` 全套回归剧本，确认控制台零报错并清理测试沙盒。

---

## 5. 回退方案

所有改动均不涉及持久化数据结构变更；如需回退，撤回上述文件修改并删除 `PLAN_104.md` 即可恢复至 `188_pl_103`（`2d6bd36`）。
