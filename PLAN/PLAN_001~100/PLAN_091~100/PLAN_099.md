# PLAN 99 — 统一公式进入时自动规范化模块、特殊设置配置与行内末尾回车防爆

日期：2026-12-26

## 1. 需求与根因

- **现象与根因**：
  1. Obsidian 原生 HyperMD 数学定界符解析器存在经典反斜杠转义缺陷：当 `\\` 直接紧贴闭合定界符（`\\$$` 或 `\\$`，中间无空格或换行）时，Obsidian 误判为转义美元符 `\$`，导致末尾 `$$` / `$` 标红且公式退化为未闭合状态（无法渲染，并影响后续正文）。
  2. 在单行块级公式 `$$...$$` 中，由于缺少闭合 `$$` 前的保护换行，视觉编辑最末尾光标紧贴 `$$`，输入 `\` 瞬间即触发上述未闭合故障；而标准多行块级公式 `$$\n...\n$$` 受 `builder.ts` 中 `resolveTrailingSpaceEnd` 尾行换行保护，最末光标天然与闭合 `$$` 隔着 `\n`，彻底免疫 `\$`、`\\$$`、`%$$` 碰撞。
  3. 在行内公式 `$...$` 中，Obsidian 同时禁止尾随 `\\$` 与尾随空格 `$... $`；现有 `VisualEditSession.insertEnter()` 在行内公式末尾（无后续非空白内容）直接插入 `\\`，必然立刻产生 `\\$` 导致公式炸回源码。
  4. 现有视觉模块已有 `bracelessNormalizer.ts`（进入视觉编辑时自动将 `x_1`、`e^\frac{1}{2}` 规范为 `x_{1}`、`e^{\frac{1}{2}}`），但缺少统一的公式进入规范化抽象，也无法在进入公式时统一整理单行 `$$...$$` 换行、行内公式外侧与正文间的空格（如 `我$\sum$你` → `我 $\sum$ 你`），或让用户在「特殊设置」中按需配置作用范围与单项开关。

## 2. 目标语义与方案

遵循「纯粹对象与零特例」「分层解耦（纯逻辑零 DOM/Obsidian 依赖）」「单步原子事务」「不与用户抢键盘」原则，落地统一进入时自动规范化模块：

### 2.1 纯规划层（新增 `src/visual/mathNormalizer.ts`，零 Obsidian/DOM 依赖）
- **配置与作用范围类型**（`src/input/types.ts`）：
  - `MathNormalizationScope = "off" | "visual" | "all"`（默认 `"visual"`）。
  - `MathNormalizationConfig`：`mathNormalizationScope`、`normalizeBlockMathNewlines`（默认 `true`）、`normalizeInlineMathOuterSpaces`（默认 `true`）、`normalizeBracelessScripts`（默认 `true`）。
  - `resolveEffectiveNormalizationOptions(config, isVisualContext)`：
    - `visual` 上下文中 `bracelessScripts` 始终开启（所见即所得光标模型必需不变式）；
    - `blockMathNewlines` 与 `inlineMathOuterSpaces` 在 `scope === "all"` 或 `(scope === "visual" && isVisualContext)` 时按各自开关生效；
    - 源码模式下（`!isVisualContext`），三项规则仅在 `scope === "all"` 时按各自开关生效。
- **三条正交纯规范化规则**（统一合并为单份严格递增、互不重叠的 `TextRangeEdit[]` + 精确 `mappedAnchor`/`mappedHead` 与 `nextBlockFrom`/`nextBlockTo`/`nextContentFrom`/`nextContentTo`）：
  1. **`blockMathNewlines`**：仅对已闭合、非空（`content.trim().length > 0`）、顶层独占（`isStandaloneBlock && !blockquote && !table`）的 `$$...$$` 块生效；若开头 `$$` 后非 `[ \t]*\r?\n` 则清理同行前导水平空白并插 `\n`（光标偏置落于 `\n` 后）；若结尾 `$$` 前非 `\r?\n[ \t]*$` 则清理同行尾随水平空白并插 `\n`（光标偏置落于 `\n` 前）。
  2. **`inlineMathOuterSpaces`**：仅对已闭合行内公式生效；检查同行紧邻 `blockFrom` 左侧与 `blockTo` 右侧的完整 Unicode 码点字符，仅当命中正文文字/数字白名单 `/^[\p{L}\p{N}]$/u` 时在外侧补单个空格（天然避开中英文标点 `，` `。` `.` `,` `(` `)`、Markdown 修饰符 `*` `_` `~` `=` `[` `]`、引用/表格分隔符 `>` `|`、相邻 `$` 以及行首/行尾）。
  3. **`bracelessScripts`**：直接复用 `planBracelessScriptNormalization(tree, relPos, { deferUnknownCommandAtCursor })`，将相对偏移提升至文档绝对偏移后与边界变更一次性合并。

### 2.2 CM6 集成层：进入时触发与视觉无缝协同
- **新增 `src/editor/mathNormalization.ts`**：
  - `planEditorMathNormalization(state, region, anchor, head, options, tree?)`：封装行内码点采样、`isPosInBlockquote` / `isPosInMarkdownTable` / `isStandaloneBlockMath` 守卫与 `planMathNormalization` 调用。
  - `createMathNormalizationExtension(options)`：轻量 CM6 `ViewPlugin`，记录 `lastRegionBlockFrom: number | null`（构造时从初始文档状态初始化，不因打开文件就改写文档；文档变更时经 `tr.changes.mapPos` 映射追踪）：
    - **严格“进入时触发”（Edge-triggered）**：仅当 `!update.docChanged && update.selectionSet`、单空光标、`!state.readOnly`、`!view.composing`、非 `undo`/`redo` 历史导航、非排除 Markdown 区域、且 `curRegion.isClosed && curRegion.blockFrom !== lastRegionBlockFrom` 时，经代次守卫的 `queueMicrotask` 派发单步非撤销栈原子事务（`Transaction.addToHistory.of(false)`、`userEvent: "struct-latex.normalize"`）。
    - 在同一公式内部继续编辑或手动删改空格/换行时不重触发，绝不与用户抢键盘。
- **视觉进入同步融合（`src/editor/visual/visualBoundaryEntry.ts` & `visualMathRuntime.ts`）**：
  - `VisualMathExtensionOptions` 新增可选 `getNormalizationConfig?: () => MathNormalizationConfig`。
  - `enterVisualRegionAtBoundary` 直接改用 `planEditorMathNormalization`（`isVisualContext = true`），将外侧空格 / 块级换行 / 无花括号上下标合并进进入视觉编辑的**单笔同步原子事务**，并同步修正 `PendingClickCoords.regionBlockFrom = plan.nextBlockFrom`，保证点击 `我$x$你` 或 `$$x$$` 时的坐标命中测试零偏差、零闪屏。
  - `src/main.ts` 将 `createMathNormalizationExtension` 注册于 `createVisualMathExtension` 之前，确保通过 `ArrowUp`/`ArrowDown` 等非边界路径进入视觉公式时亦由单一事务完成全部规范化，随后 `VisualNormalizationScheduler` 幂等跳过。
- **行内末尾回车防爆（`src/editor/visual/visualEditSession.ts`）**：
  - `insertEnter()` 在行内公式（`!region.isBlock`）下，若 `sel.to` 至 `region.contentTo` 之间无任何非空白内容，则直接拦截放行（不插裸 `\\`），彻底杜绝行内末尾按回车拼出 `\\$` 炸回源码；环境内部或公式中间按回车照常插入 `\\`。

### 2.3 设置项、国际化与 UI
- `src/input/types.ts`、`src/settings/settingsNormalizer.ts`：新增并严格校验上述 4 个持久化字段（缺省与非法值安全回退默认）。
- 新增 `src/settings/mathNormalizationSection.ts`（并接入 `src/settings/settingAboutAndSpecial.ts` 与 `src/settings/settingTab.ts`）：在「特殊设置」页渲染「公式自动规范化」导航入口行（含状态点与实时摘要），点击进入独立的次级设置页（桌面端面包屑 `[特殊设置, 公式自动规范化]` + `Escape` 返回与滚动位置恢复，移动端 `MobileModalStack` 滑入并在返回时自动刷新摘要）；次级页内含作用范围卡片与可折叠的三项独立规范化条目卡片（范围为 `visual` 时无花括号上下标条目保持禁用勾选态）。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：补全中英双语文案。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 从 `"183"` 递增至 `"184"`。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_091~100/PLAN_099.md`
  - `src/visual/mathNormalizer.ts`
  - `src/editor/mathNormalization.ts`
  - `src/settings/mathNormalizationSection.ts`
  - `tests/visual/mathNormalizer.test.ts`
  - `tests/editor/mathNormalization.test.ts`
- **修改**：
  - `src/input/types.ts`
  - `src/settings/settingsNormalizer.ts`
  - `src/settings/settingAboutAndSpecial.ts`
  - `src/settings/settingTab.ts`
  - `src/i18n/types.ts`
  - `src/i18n/zh.ts`
  - `src/i18n/en.ts`
  - `src/editor/visual/visualMathRuntime.ts`
  - `src/editor/visual/visualBoundaryEntry.ts`
  - `src/editor/visual/visualEditSession.ts`
  - `src/main.ts`
  - `tests/settings/settingsNormalizerAndDrafts.test.ts`
  - `tests/editor/visualEditSession.test.ts`
- **删除**：无。

## 4. 验证方式

1. **规模与架构检查**：所有新增及核心改造源码文件 ≤300 行、单函数 ≤120 行；`src/visual/mathNormalizer.ts` 零 Obsidian/DOM 依赖。
2. **纯模块单测（`tests/visual/mathNormalizer.test.ts`）**：
   - `blockMathNewlines`：单行、单边缺换行、带首尾水平空格、空块跳过、非独占块跳过、光标首/尾/中精准映射、幂等性；
   - `inlineMathOuterSpaces`：中英文/数字/代理对补空格，中英文标点（`，。.,()（）`）、Markdown 修饰符（`*_~=[]`）、相邻 `$`、行首行尾绝不补空格；
   - 三规则联合合并与光标/选区映射、`resolveEffectiveNormalizationOptions` 真值表。
3. **CM6 集成单测（`tests/editor/mathNormalization.test.ts` & `visualEditSession.test.ts`）**：
   - `visual` / `all` / `off` 范围下进入触发、同区域内手动删空格/压单行不抢键盘、`undo`/`redo` 不反弹、打开文档不自动改写、引用块/Callout/表格/代码块/Frontmatter 严格跳过；
   - `enterVisualRegionAtBoundary` 单事务同步规范化 + `PendingClickCoords.regionBlockFrom` 同步更新；
   - 行内公式最末尾按 `Enter` 拦截防 `\\$`，环境内/中间按 `Enter` 正常插 `\\`。
4. **设置与双语单测**：`normalizePluginSettings` 默认值与异常值回退、中英 i18n 键齐备。
5. **全量门禁与部署**：执行 `node tools/gemini-console/call.mjs verify deploy=true`（`typecheck` + `test` + `lint` 零新增告警 + `build` + 部署至 `TestObsidian`），并按环境可用性完成真机 CDP 冒烟与专项验证。

## 5. 回退方案

所有新规范化行为通过 `mathNormalizationScope` 及三项独立开关完全隔离，设置项均具备向后兼容默认值；如遇异常可随时将 `mathNormalizationScope` 设为 `"off"` 立即停用，或整体回退上述文件恢复至 `183_pl_98`。
