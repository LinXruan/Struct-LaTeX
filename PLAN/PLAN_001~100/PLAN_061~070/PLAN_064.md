# PLAN 64 — 修复 Callouts 与引用块中公式编辑兼容性（Issue #1）

日期：2026-12-19

## 1. 需求与根因

- **需求**：修复 GitHub Issue #1（`https://github.com/LinXruan/Struct-LaTeX/issues/1`）反馈的在 Obsidian Callouts（`> [!note] ...` 等引用呼叫块）中公式编辑不兼容的问题，并按规范递增 `BUILD_TAG`（`"151"` → `"152"`）。
- **根因（结合复现录屏逐帧定位与全链路源码审计）**：
  1. **所见即所得代理抢焦导致 Callout 折叠并将光标踢出块外（录屏主因）**：
     - 在展开态 Callout 内键入 `$` 生成 `> $|$` 或点击进入公式后，`VisualMathWidget` 挂载并将 DOM 焦点移入隐藏 `<textarea class="sl-visual-proxy">`；
     - CodeMirror 6 的 `EditorView.hasFocus` 严格判定 `root.activeElement == contentDOM`，10ms 后触发 `updateForFocusChange` / `focusChangeEffect(false)`，Obsidian Live Preview 识别失焦后立即将整块 Callout 折叠为 `.cm-callout` 替换组件；
     - `VisualMathWidget` 被卸载并执行 `handoffVisualFocusOnDestroy` 交还焦点给 `contentDOM` 时，浏览器将原生选区落至不可编辑的 `.cm-callout` 之后的新行，用户继续键入的字符（如 `afafafaf`）脱离 `> ` 前缀并落在块尾触发 CommonMark 懒延续，导致排版与结构错乱；
     - 同时，`visualMathInteractions.ts` 的 `interceptMathPointer` 未排除 `.cm-callout` 内的渲染态 `.math` 元素，点击折叠 Callout 内公式也会误劫持点击。
  2. **`findEmptyInlinePairRegion` 误将块级公式定界符 `$$` 识别为空行内公式 `$|$`**：
     - 光标点入已有块级公式（闭合 `$$...$$` 或闭合尾 `$$`）的两个 `$` 之间时，`findMathRegion` 未命中任何完整节点区间，直接回落至仅做纯文本比对的 `findEmptyInlinePairRegion`，把块级 `$$` 误判为空行内 `$|$`（录屏中点击 `> $$` 中间立即触发空视觉框并再次引发折叠）。
  3. **多行引用块/Callout 公式在解析、输入、跳转与删除全链路缺失 `> ` 前缀语义**：
     - `mathRegion.ts`：`findMathRegion` 与 `collectVisibleMathRegions` 遍历 HyperMD 语法树时，遇到续行 `>` 引用前缀 token（含 `quote` 但不含 `math`）会直接重置 `beginFrom = -1` 或中止扫描，导致 `> $$\n> ...\n> $$` 无法识别数学区；`isPosInsideMathTree` 与 `findEmptyMathBlockDeleteSpan` 也未剥离行首 `> `，导致空引用行 `> |` 失灵；
     - `analyzeMathRegion`：`buildMathTree` 直接解析含 `\n> ` 的原始切片，把续行 `>` 误拆为数学大于号原子，导致智能退格、智能跳转、`>=`/`>>` 规则误触发与预览异常；
     - `smartInput.ts`：`js-math-delim`（`$$\n\n$$`）与矩阵/`cases`/`align` 等所有多行输出规则在 Callout/引用块内若插入多行 `> $$\n> ...\n> $$`，会直接触发 Obsidian Live Preview 原生渲染缺陷（将续行 `>` 漏入 MathJax 渲染为字面 `>>` 运算符，且导致普通引用块丢失单行视觉数学体验）；改为统一压平为单行 `> $$|$$` 与单行 `\begin{...} ... \end{...}` 即可彻底规避；
     - `smartJump.ts`：块级左/右跳出与行内左跳出未识别行首引用前缀，在 `> $$` 处左跳会插入裸 `\n` 截断前缀，在 `> $x$` 处左跳会吞掉 `> ` 后的空格，右跳至下一引用行会落在 `>` 之前或文件尾插入无前缀空行。

---

## 2. 目标语义与方案

1. **统一抽象纯模块 `src/editor/blockquoteContext.ts`（零 Obsidian/DOM 依赖）**：
   - `extractBlockquotePrefix(lineText)` / `stripBlockquotePrefix(lineText)` / `getBlockquoteDepth(lineText)`：统一提取/剥离单层与多层嵌套引用前缀（如 `> `、`> > `、`>>`）。
   - `isLineInCallout(doc, lineNumber)` / `isPosInCallout(state, pos)`：按 CommonMark/Obsidian 嵌套深度与懒延续语义判定光标是否位于 Callout（含标题行、正文行、嵌套 Callout 与非空懒延续行）内，限定向上扫描行上限避免长文档开销。
   - `isMultilineBlockquoteRegion(doc, region)`：判定数学区域是否跨行且处于引用块中。
   - `maskContinuationQuotePrefixes(source, quoteDepth)`：仅当公式首行处于引用块（`quoteDepth > 0`）时，将续行开头至多 `quoteDepth` 个引用 `>` 替换为等长空格 `' '`——保持字符串长度与所有 AST/跳转/删除/彩虹括号/奇数竖线/自动伸缩括号偏移 **1:1 严格对齐**，且保留超出 `quoteDepth` 的真实数学 `>` 运算符。
   - `flattenMultilineInsertForBlockquote(insert, cursorOffset)`：将引用块/Callout 内的多行智能输入压平为单行形式（先按 `cursorOffset` 切分再折叠 `\r?\n[ \t]*` 为单个空格以保留光标后空格，并剔除外层 `$$` 紧邻空白，`$$\n\n$$` → `$$$$` 光标居中），彻底避免触发 Obsidian Live Preview 多行引用数学块的 `>>` 泄露缺陷。
2. **修复 `mathRegion.ts` 与关联解析调用点**：
   - `isPosInsideMathTree`：拒绝光标位于行首引用前缀内部（`pos < line.from + prefixLen`）时误判入数学区；支持引用空行（`> |`）向上穿透至前一行数学 token（同时禁止无前缀空行跨出引用块）。
   - `findMathRegion` & `collectVisibleMathRegions`：当起始定界符位于引用行（`beginQuoteDepth > 0`）时，放行后续行首的纯引用前缀节点（`isQuotePrefixNode`），不截断也不误合并非数学正文。
   - `findEmptyInlinePairRegion` & `findEmptyBlockPairRegion`：结合 `syntaxTree(state)` 排除闭合块级定界符 `formatting-math-end` 与已闭合块级公式的开头 `formatting-math-begin`，避免误把块级 `$$` 当成空行内 `$|$`；同时新增 `findEmptyBlockPairRegion` 识别单行空块级公式 `$$|$$`（防范 `$$x$$|$$y$$` 误判），自动打通 `> $$|$$` 的空块退格清理、智能跳转与普通引用块视觉数学编辑。
   - `findEmptyMathBlockDeleteSpan`：Case 2（`> $$|`）剥离引用前缀判断，Case 3（`> $$\n> |\n> $$` 与 `> $$|$$`）统一使用掩码后文本判空并整块删除，保留 `> |`。
   - `analyzeMathRegion`：对引用块内多行数学区先做 `maskContinuationQuotePrefixes` 再交由 `buildMathTree` 构建并缓存；`smartInput.ts`、`smartBackspace.ts`、`smartJump.ts`、`mathTriggerRunner.ts` 与 `inlineMathPreviewState.ts` 复用掩码后的数学源码，杜绝 `\n>` 误触发 `>=`/`>>` 或污染预览。
3. **统一多行输入压平与跳出的引用前缀保持**：
   - `smartInput.ts`：`dispatchInputAction` 对任何包含 `\n` 的规则输出（`js-math-delim`、矩阵、`cases`/`align` 与用户自定义规则）在引用行自动调用 `flattenMultilineInsertForBlockquote`，生成单行 `> $$|$$` 与单行环境（零改动兼容既有 `rules.json`），彻底规避 Obsidian 原生多行引用数学块渲染 bug。
   - `smartJump.ts`：`resolveMathBlockLeftExit` 与 `resolveMathBlockExit` 统一感知引用前缀——行内左跳停在 `> |$`；块级左跳识别 `> $$` 前无正文时跳至上一行行尾（首行则插入 `> \n`）；块级右跳落入下一引用行的 `> ` 之后或在文件尾插入 `\n> `；行内文本拆分保留 `\n> `。
   - `visualEditSession.ts`：`insertEnter` 在单行引用块级公式（如 `> $$x$$`）内按回车时插入单行 `\\`，不再拆成多行 `> $$x\\\n> $$`。
4. **所见即所得在 Callout 与跨行引用公式中优雅降级为源码编辑**：
   - `visualRegionLocator.ts`：`findActiveVisualRegion` 与 `findAdjacentClosedMathRegion` 在 `isPosInCallout(state, pos)` 或 `isMultilineBlockquoteRegion(state.doc, region)` 时返回 `null`；`resolveRegionFromClickedMathEl` 忽略 `.cm-callout` 内元素。
   - `visualMathInteractions.ts`：`interceptMathPointer` 直接放行 `.cm-callout` 内指针事件，点击折叠态 Callout 交由 Obsidian 原生展开。
   - 降级为源码编辑后，焦点始终留在原生 `view.contentDOM`，Callout 永不意外折叠；同时完整保留智能输入、结构删除、四向跳转、行内实时预览浮窗（`inlineMathPreview`）、彩虹括号、奇数竖线与自动伸缩括号；普通单行引用块 `> $x$` / `> $$x$$` 的所见即所得体验保持不变。
5. **内部版本号递增**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 从 `"151"` 递增至 `"152"`（保持发布版本 `1.2.1` 不变）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_064.md`：本计划文档。
- `src/editor/blockquoteContext.ts`：引用块与 Callout 识别、前缀提取、续行掩码与多行插入单行压平纯工具模块。
- `tests/editor/calloutCompat.test.ts`：Callout/引用块识别、多行引用数学区解析、`findEmptyInlinePairRegion` / `findEmptyBlockPairRegion` 护栏、空块删除、单行压平输入、跳转退出、行内预览掩码与视觉模式降级自动化单测。

### 修改
- `src/editor/mathRegion.ts`：支持引用块续行 `>` token、引用空行判定、掩码后建树、`findEmptyInlinePairRegion` 块级 `$$` 护栏、新增 `findEmptyBlockPairRegion` 及 `findEmptyMathBlockDeleteSpan` 引用支持。
- `src/editor/smartInput.ts`：使用掩码后的 `tree.source` 构造数学上下文，并在 `dispatchInputAction` 将引用块内多行插入压平为单行。
- `src/editor/smartBackspace.ts`：触发器删除改用 `analyzed.tree.source`。
- `src/editor/smartJump.ts`：块级/行内左右跳出保持引用前缀，触发器跳转改用 `analyzed.tree.source`。
- `src/editor/mathTriggerRunner.ts`：使用 `analyzed.tree.source` 构造触发器上下文。
- `src/editor/inlineMathPreviewState.ts`：行内多行引用公式预览掩码续行前缀。
- `src/editor/visual/visualRegionLocator.ts`：Callout 与跨行引用公式自动降级放行，并忽略 `.cm-callout` 内点击目标。
- `src/editor/visual/visualMathInteractions.ts`：放行 `.cm-callout` 内点击，避免劫持折叠 Callout。
- `src/editor/visual/visualEditSession.ts`：`insertEnter` 在引用块级公式内保持单行 `\\`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"152"`。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run build` 全部通过，且改动 `.ts` 文件 `npx eslint` 无新增错误/警告。
2. 确认产物 `main.js` 未内联 `obsidian`、`electron`、`@codemirror/*`、`@lezer/*`。
3. 新增 `tests/editor/calloutCompat.test.ts` 覆盖：
   - 单层/嵌套 Callout、标题行、普通引用块、懒延续与空行分隔判定；
   - `> $$\n> \frac{a}{b}\n> $$` 与 `> $$\n> |\n> $$` 的数学区定位、可见区收集、结构删除、空块清理与跳转；
   - 点击闭合/未闭合 `$$` 中间不误触发空行内 `$|$`，空行新键入 `$|$` 与 `$$|$$` 均正常触发，相邻非空 `$$x$$|$$y$$` 不误判；
   - `js-math-delim`、`matb`、`mb22` 等多行输入在单/双层 Callout 内自动压平为单行 `> $$|$$` / 单行环境并精确落标（`> $$|$$` 内再按 `$` 不重复触发）；
   - `> $$\n> x\n> $$` 与 `> $x$` 的左右跳出不破坏引用前缀；
   - Callout 内视觉模式自动降级、`inlineMathPreview` 正常生成且普通单行 `> $x$` / `> $$x$$` / `> $$|$$` 视觉模式回归全绿（单行引用块回车保持 `\\`）。
4. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex` 供用户真机实测。

---

## 5. 回退方案

- 本次修改不涉及任何持久化配置格式或外部接口变更；如需回退，直接 `git checkout` 相关文件并删除新增模块与测试后重新执行 `npm run build` 即可无损恢复至 `151_pl_63`。
