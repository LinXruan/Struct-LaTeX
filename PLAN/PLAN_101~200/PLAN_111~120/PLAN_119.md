# PLAN 119 — 统一 Markdown 容器分类、数学单行策略、换行清理层与编辑器模块解耦重构

日期：2027-01-02

## 1. 需求与根因

- **架构痛点**：
  1. **职责错位与超长文件膨胀**：
     - `src/editor/blockquoteContext.ts`（412 行）混杂了 3 项无关职责：引用块前缀解析/遮罩、GFM/实时预览表格检测（`isPosInMarkdownTable`）与多行模板换行压平（`flattenMultilineInsert`），并因此被迫耦合 `editorHostContext.ts`；
     - `src/editor/blockMathContainer.ts`（350 行）混杂了列表/标题/缩进代码块解析、块级规范化缩进策略与顶层外侧断行适配；
     - `src/editor/smartInput.ts`（629 行）、`src/editor/visual/visualEditSession.ts`（638 行）与 `src/editor/smartJump.ts`（462 行）远超项目 300 行单文件目标，同时各自内联了零散的容器与换行判定。
  2. **换行清理双轨重复且行为漂移**：
     - 智能输入使用 `blockquoteContext.ts` 的 `flattenMultilineInsert`（正则 `/\r?\n[ \t]*/g`，不吞换行前空格，会把 `"a   \n  b"` 压出 4 个空格，把矩阵末尾 `" & \n\\end{bmatrix}"` 压出双空格）；
     - 所见即所得使用 `visualEditSession.ts` 的 `sanitizeVisualInsertText`（正则 `/(?:[ \t]*(?:\r\n|\r|\n)+)+[ \t]*/g`），两套逻辑重复维护。
  3. **单行约束口径分散导致 2 处真实边界遗漏**：
     - **ATX 标题行漏判**：`blockMathContainer.ts` 知道标题不能折行，但 `smartInput.ts` 的 `mustStaySingleLine` 与 `smartJump.ts` 均漏掉标题行，导致在 `# 标题 $$|$$` 内触发多行矩阵模板（如 `mb22`）或跳出块级公式时会插入真 `\n` 扯断标题；
     - **表格单行 `$$...$$` 末尾回车漏防 `\\$$`**：`visualEditSession.ts` 的 `insertEnter()` 仅用 `if (!region.isBlock)` 拦截了行内公式末尾的 `\\$`，未对所有 `!allowNewlines` 单行公式统一防护，导致表格单行 `$$x|$$` 末尾按 `Enter` 生成 `$$x\\$$` 触发 Obsidian 闭合解析异常。

---

## 2. 目标语义与方案

遵循「纯粹对象与零特例」「分层解耦」「删除优先」「单文件 ≤300 行」原则，建立严格的四层无环单向依赖架构，彻底删除旧兼容壳：

### 2.1 Layer 0：纯文本换行清理原语（新增 `src/editor/textLineSanitizer.ts`，零 CM6/Obsidian/DOM 依赖）
- 抽出单一换行折叠引擎 `collapseLineBreakRunsWithOffsets`（统一使用 `/(?:[ \t]*(?:\r\n|\r|\n)+)+[ \t]*/g` 折叠连续换行及前后水平空白为单个空格，并同步精确映射任意数量的光标/跳点偏移）：
  - `normalizeLineEndings(text)`：将 `\r\n` / `\r` 规范为 `\n`；
  - `sanitizeMathInsertText(text, allowNewlines)`：取代并删除 `visualEditSession.ts` 的 `sanitizeVisualInsertText`，单行模式下剥离首尾纯空行并走同一折叠引擎；
  - `flattenMultilineInsert(insert, cursorOffset, extraOffsets?)`：取代并删除 `blockquoteContext.ts` 的同名旧实现，按 `cursorOffset` 切分以保留模板空槽两侧呼吸空格，复用同一折叠引擎，并对称清理最外层 `$$...$$` 内侧空白、精确重映射主光标与多跳点偏移。

### 2.2 Layer 1：正交的 Markdown 结构容器识别层
- **`src/editor/blockquoteContext.ts`（瘦身至 ≤190 行）**：
  - 仅保留纯引用块/Callout 行前缀解析、懒延续回溯、语法节点深度校验与续行 `>` 遮罩；
  - 删除 `isPosInMarkdownTable` 与 `flattenMultilineInsert`，切断对 `editorHostContext.ts` 的耦合。
- **`src/editor/markdownTable.ts`（新增，≤110 行）**：
  - 承接 `isPosInMarkdownTable`（含 `isTableCellEditorState` 与按 `Text` 缓存的 GFM 表格扫描），彻底从引用块模块解耦。
- **`src/editor/markdownContainer.ts`（新增，≤290 行）**：
  - 承接列表/标题/缩进代码块结构查询（`getLeadingIndentWidth`、`getMarkdownListPrefixLen`、`getMarkdownHeadingPrefixLen`、`getListContinuationIndentWidth`、`isMarkdownListLine`、`isMarkdownHeadingLine`、`isIndentedCodeLine`、`findEnclosingListContentIndent`、`isLineInMarkdownListContinuation`、`isPosInMarkdownListItem`）；
  - 提供全库唯一容器分类真相源 `classifyMarkdownContainer(state, pos): MarkdownContainerInfo`，按严格优先级判定 `kind`: `"table" | "blockquote" | "heading" | "list-item" | "list-continuation" | "indented-code" | "top-level"`，统一返回 `inBody`、`singleLineOnly`（表格、引用块正文、标题正文、列表项正文均为 `true`）、`quote`、`listPrefixLen`、`headingPrefixLen` 与 `enclosingListIndent`。

### 2.3 Layer 2：统一数学换行/容器策略与块级退出规划层
- **`src/editor/mathLinePolicy.ts`（新增，≤220 行，取代并删除 `src/editor/blockMathContainer.ts`）**：
  - 聚合全插件全部「某位置/某公式能否换行以及如何适配」策略：
    - `canMathRegionUseNewlines(state, region)`：行内公式与 `singleLineOnly` 容器（含表格、引用块、标题、列表项）一律禁止在公式体内写入 `\n`；
    - `canMathBlockExitWithNewline(state, region)`：块级公式左右跳出时禁止在表格与标题行插入 `\n`（保留引用块带 `continuationPrefix` 换行语义，且引用块内表格因 `"table"` 优先于 `"blockquote"` 自动受保护）；
    - `mustStaySingleLine(state, from, to, region)`：行内数学内容区或 `classifyMarkdownContainer(state, from).singleLineOnly`（自动修复 ATX 标题行漏判）；
    - `isTopLevelBlockEligibleLine(state, pos)`：退化为 `classifyMarkdownContainer(state, pos).kind === "top-level"` 一行表达；
    - `resolveBlockMathNormalizationIndent(state, blockFrom, blockTo)`：复用 `classifyMarkdownContainer` 统一解析顶层与列表项/续行规范化缩进；
    - `adaptTopLevelBlockMathInsert` 与统一入口 `adaptMathInsertForContainer`：为 `smartInputPlanner` 提供单一容器适配管道（单行压平 vs 顶层块外侧断行）；
    - `planVisualEnterInsert(state, region, selTo)`：统一处理所见即所得 `Enter`——凡 `!canMathRegionUseNewlines` 均统一拦截末尾产生 `\\$` / `\\$$`（修复表格单行 `$$x|$$` 末尾回车漏点），非末尾返回 `"\\\\"`；允许换行时保留块首缩进返回 `\\\\\n${blockIndent}`。
- **`src/editor/mathBlockExit.ts`（新增，≤130 行，从 `smartJump.ts` 抽离纯退出规划）**：
  - 承接 `JumpAction`、`resolveMathBlockLeftExit`、`resolveMathBlockExit`，接入 `canMathBlockExitWithNewline`。

### 2.4 Layer 3：超长消费模块按职责解耦（全部压回 ≤300 行）
- **拆分 `src/editor/smartInput.ts`（629 行）→ `src/editor/smartInputPlanner.ts`（纯上下文与编辑规划，≤230 行） + `src/editor/smartInput.ts`（CM6 运行时、和弦状态与扩展装配，≤280 行）**：
  - `computeSmartInputEdit` 直接调用 `adaptMathInsertForContainer`，移除零散双分支。
- **拆分 `src/editor/visual/visualEditSession.ts`（638 行）→ `src/editor/visual/visualSelectionActions.ts`（选区删除/替换/剪贴板/全选与文本预处理，≤280 行） + `src/editor/visual/visualDeleteActions.ts`（空块与前后结构化退格回退，≤160 行） + `src/editor/visual/visualEditSession.ts`（活跃编辑会话、回车与输入提交管线，≤270 行）**：
  - `prepareVisualCommittedText` 与 `insertEnter` 统一走 `canMathRegionUseNewlines`、`sanitizeMathInsertText` 与 `planVisualEnterInsert`。
- **拆分 `src/editor/smartJump.ts`（462 行）→ `src/editor/mathBlockExit.ts`（纯块级退出，≤120 行） + `src/editor/smartJumpTrigger.ts`（触发器跳转原子派发，≤160 行） + `src/editor/smartJump.ts`（主跳转与扩展装配，≤240 行）**：
  - 严格单向无环依赖：`mathBlockExit` → `smartJumpTrigger` → `smartJump`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_119.md`：本计划文档。
- `src/editor/textLineSanitizer.ts`：零依赖纯换行规范化、单行清理与带偏移映射的模板压平模块。
- `src/editor/markdownTable.ts`：GFM 与实时预览嵌套表格单元格识别与按 `Text` 缓存。
- `src/editor/markdownContainer.ts`：统一 Markdown 容器分类（列表、标题、缩进代码块与 `classifyMarkdownContainer`）。
- `src/editor/mathLinePolicy.ts`：单一真相源的数学容器/换行策略、插入适配与可视化回车规划。
- `src/editor/mathBlockExit.ts`：纯块级公式左右退出动作规划（从 `smartJump.ts` 抽离）。
- `src/editor/smartJumpTrigger.ts`：输入触发器跳转原子派发模块（从 `smartJump.ts` 抽离，严格无环）。
- `src/editor/smartInputPlanner.ts`：纯智能输入上下文构造、文本规则求值与编辑规划（从 `smartInput.ts` 抽离）。
- `src/editor/visual/visualSelectionActions.ts`：可视化选区删除/替换/剪贴板/全选与单行文本预处理（从 `visualEditSession.ts` 抽离）。
- `src/editor/visual/visualDeleteActions.ts`：可视化空块删除、前后退格回退与退格入口（从 `visualEditSession.ts` 抽离）。
- `tests/editor/mathLinePolicy.test.ts`：针对统一换行清理、容器分类、单行策略、标题行防撕裂与表格单行 `$$x|$$` 末尾回车防 `\\$$` 的专项单测。

### 修改
- `src/editor/blockquoteContext.ts`：瘦身为纯引用块/Callout 模块，删除 `isPosInMarkdownTable`、`flattenMultilineInsert` 及对 `editorHostContext.ts` 的依赖。
- `src/editor/smartInput.ts`：瘦身为 CM6 运行时与扩展入口，委托 `smartInputPlanner.ts`。
- `src/editor/smartJump.ts`：委托 `mathBlockExit.ts` 并保持 ≤300 行。
- `src/editor/visual/visualEditSession.ts`：瘦身并委托 `visualSelectionActions.ts` 与 `mathLinePolicy.ts`。
- `src/editor/mathNormalization.ts`：切换导入 `resolveBlockMathNormalizationIndent` 自 `mathLinePolicy.ts`。
- `src/editor/blockMathPreviewState.ts`：切换导入 `isPosInMarkdownTable` 自 `markdownContainer.ts`。
- `src/editor/visual/visualNavigation.ts`：切换导入 `resolveMathBlockExit` / `resolveMathBlockLeftExit` 自 `mathBlockExit.ts`。
- `src/main.ts`：切换导入 `executeVisualDeleteSelectionIfInsideMath` 自 `visualSelectionActions.ts`。
- `src/settings/settingAboutAndSpecial.ts`：递增 `BUILD_TAG`（`"203"` → `"204"`）。
- `GEMINI.md`：同步更新第 2 节 `src/editor/` 模块目录说明。
- 现有测试文件导入与断言同步：`tests/editor/calloutCompat.test.ts`、`tests/editor/editorExtremeContexts.test.ts`、`tests/editor/mathNormalization.test.ts`、`tests/editor/nestedTableEditor.test.ts`、`tests/editor/smartInputPipeline.test.ts`、`tests/editor/smartJumpExit.test.ts`、`tests/editor/tabstopSession.test.ts`、`tests/editor/visualEditSession.test.ts`、`tests/visual/visualInputAndKeyboard.test.ts`。

### 删除
- `src/editor/blockMathContainer.ts`（已被 `markdownContainer.ts` + `mathLinePolicy.ts` 完全取代，零残留兼容壳）。
- `blockquoteContext.ts` 中被迁移的 `isPosInMarkdownTable` 与 `flattenMultilineInsert`。
- `visualEditSession.ts` 中被取代的 `sanitizeVisualInsertText`。
- `smartInput.ts` 中被迁移的 `mustStaySingleLine`。

---

## 4. 验证方式

1. **架构与规模检查**：
   - 全库检索确认无 `blockMathContainer`、`sanitizeVisualInsertText` 残留，无循环依赖；
   - 新增及重构的 `src/editor/` 核心模块均保持在 ≤300 行、`textLineSanitizer.ts` 保持零 CM6/Obsidian/DOM 依赖。
2. **静态门禁与自动化单测**：
   - `npm run typecheck`、`npm test`（含新增 `tests/editor/mathLinePolicy.test.ts`）、`npm run lint`（维持 2E/1W 既定基线零新增）、`npm run build`（校验 `main.js` 未内联外部依赖）全部通过。
3. **本机部署与真机 CDP 验证**：
   - 通过 `tools/deploy_pc.bat --no-pause --skip-build` 部署至 `TestObsidian`；
   - 使用 `node tools/obs-debug/cli.mjs` 拉起独立调试分身（纯内存 `official-default` 覆盖层），跑通 `run --all`（`smoke`、`editing-core`、`extreme-containers`、`visual-math` 全套剧本）并专项实测：
     - 标题行 `# 标题 $$|$$` 键入 `mb22` 保持单行不撕裂标题、Tab 跳出不插 `\n`；
     - 实时预览表格单元格独占 `$$x$$` 末尾按 `Enter` 被安全拦截不生成 `$$x\\$$`、中间按 `Enter` 生成 `\\` 无 `<br>`、粘贴多行文本干净压成单空格；
     - 控制台零报错且测试库零残留文件。

---

## 5. 回退方案

本次重构不改变任何持久化配置格式（`data.json` / `rules.json` / `trigger.json`）或用户交互契约（仅修复标题行撕裂、表格单行末尾 `\\$$` 与矩阵多空格 3 处边界缺陷）；如需回退，可直接通过 Git 还原本次提交回到 `203_pl_118`。
