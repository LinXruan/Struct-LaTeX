# BUG 批次 1 — 解析层词法与命令表基础（6 项）

- 依赖：无（最底层纯解析层，建议最先修复）
- 涉及文件：`src/parser/tokenizer.ts`、`src/parser/commandTable.ts`、`src/parser/bracketBuilders.ts`、`src/parser/builder.ts`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，新增/补充 `tests/parser/` 单测，并通过 `TestObsidian` MathJax 4 验证 `\\[4pt]` 渲染
- 注意：先按 `GEMINI.md` 落盘 `PLAN/PLAN_<n>.md`，再开始编码；`[1.10]` 仅修定界符识别，不扩展 `autoDelim` 支持列表

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 1.1 | 高 | `\\[4pt]` 等对齐换行可选间距被误解析成可见的 `[4pt]` 括号对象 |
| 1.8 | 中 | 换行未被当作空白跳过，`\left` / `\begin` / 尺寸定界符后换行会失去结构 |
| 1.10 | 低 | 独立 `\lvert...\rvert` / `\lVert...\rVert` 未被识别为定界符括号 |
| 1.3 | 中 | `flalign` 被错误列为带必填头参数的环境，吞掉正文首个 `{...}` |
| 1.11 | 低 | 缺少 `\texttt` 等文本槽命令声明，空格在 AST/渲染中丢失 |
| 1.4 | 中 | `\enclose` / `\raisebox` 的“必填槽之后的可选参数”导致整个命令括号构建失败 |

---

### [1.1] [高] `\\[4pt]` 等对齐换行可选间距被误解析成可见的 `[4pt]` 括号对象
- 位置：`src/parser/tokenizer.ts:280-296`、`src/parser/builder.ts:137-143`
- 触发场景：`buildMathTree("a \\\\[4pt] b")`，或在 `aligned` / `cases` 中写 `x &= 1 \\\\[4pt]`。
- 问题分析：`readAlignBreak` 只识别 `\\ =&` 形式，未吸收 `\\` 后紧跟的 `[...]` 可选行距，`[4pt]` 被建成普通 `delim` 括号对象。彩虹括号给 `[4pt]` 上色；光标在 `[` 后按退格按结构删除整个 `[4pt]`；渲染层把 `\\` 与 `[4pt]` 分开包装后 MathJax 不再将其视为行距参数。预期将可选 `[...]` 并入 `align_break` 词法单元（或至少不作为可见括号）。
- 验证结论：**已复现（Node + 真机 MathJax 4）**。退格删 `"[4pt] "`；MathJax 包 `\class` 后渲染出字面 `𝑎[4𝑝𝑡]𝑏`（未包裹时为 `𝑎𝑏`）。

### [1.8] [中] 换行未被当作空白跳过，`\left` / `\begin` / 尺寸定界符后换行会失去结构
- 位置：`src/parser/tokenizer.ts:90-100,150-195,257-277`
- 触发场景：`buildMathTree("\\left\n(x\\right)")`、`\begin\n{pmatrix} a \end\n{pmatrix}`、`\bigl\n( x \bigr)`。
- 问题分析：`skipHspace` 只跳过空格与 `\t`，而 `readFollowingDelim`、`tryReadEnv`、`tryReadPrefixedDelim` 都用它读取命令后的参数/定界符；换行导致 `\left`/`\begin`/`\bigl` 失去识别。项目语义明确“空格与换行同归 whitespace”。
- 验证结论：**已复现（Node）**。三例全部退化；`\left\n(x\right)` 中 `\right)` 碎裂成单字符原子 `\`,`r`,`i`,`g`,`h`,`t`,`)`。

### [1.10] [低] 独立 `\lvert...\rvert` / `\lVert...\rVert` 未被识别为定界符括号
- 位置：`src/parser/tokenizer.ts:51-69`、`src/parser/commandTable.ts:112-139`
- 触发场景：`\lvert x \rvert`、`\lVert x \rVert` 或 `(\lvert \sum \rvert▮)`。
- 问题分析：`COMMAND_DELIMS` 只在前缀命令后认识这些命令，`ASYMMETRIC_OPEN`/`ASYMMETRIC_CLOSE` 未包含它们，独立出现时被产出为普通 `command` 词，不生成 `BracketObject`，彩虹不着色、结构退格只删单词。注：`autoDelim` 本身仅支持 `()`/`|`/`\|`/`∥`（不含 `\langle`/`\{`），自动伸缩不支持属独立范围。
- 验证结论：**已复现（Node）**。均分词为普通 `command` 词，无括号树与彩虹着色。

### [1.3] [中] `flalign` 被错误列为带必填头参数的环境，吞掉正文首个 `{...}`
- 位置：`src/parser/commandTable.ts:142-148`
- 触发场景：`buildMathTree("\\begin{flalign} {a+b} & = c \\end{flalign}")`。
- 问题分析：`ENV_MANDATORY_HEADER_ARGS` 包含 `flalign`，但标准 LaTeX 中它与 `align` 一样不接受必填 `{...}` 头参数。`resolveEnvHeaderEndIdx` 把正文开头 `{a+b}` 吸收进 `openCoreTo`，既不在 `slot.children` 也不在 `allObjects` 中。
- 验证结论：**已复现（Node）**。`openSlice` 为 `\begin{flalign} {a+b}`，`children` 仅剩 `&`, `=`, `c`。

### [1.11] [低] 缺少 `\texttt` 等文本槽命令声明，空格在 AST/渲染中丢失
- 位置：`src/parser/commandTable.ts:90-95`、`src/parser/bracketBuilders.ts:193-207`
- 触发场景：`buildMathTree("\\texttt{a b}")`、`\textsf{a b}`、`\textnormal{a b}`。
- 问题分析：上述标准文本命令未列入 `COMMAND_SIGNATURES`，走未知命令分支，槽位默认 `"math"` 模式，空格被前实体吸收，也享受不到 `\text{}` 文本边界保护。预期应与 `\textrm`/`\textbf` 一样声明 `TEXT1`。
- 验证结论：**已复现（Node）**。三者均为 `textMode: false`，空格被 `a` 吸收；`\textrm` 为 `textMode: true`。

### [1.4] [中] `\enclose` / `\raisebox` 的“必填槽之后的可选参数”导致整个命令括号构建失败
- 位置：`src/parser/commandTable.ts:76,83`、`src/parser/bracketBuilders.ts:179-192`
- 触发场景：`\enclose{circle}[padding:2px]{x}` 或 `\raisebox{1pt}[2pt]{x}`（标准 LaTeX 的 `\raisebox{dist}[height][depth]{text}` 还支持连续两个可选 `[...]`）。
- 问题分析：`CommandSignature` 只支持可选 `[...]` 出现在必填槽之前。构建时遇到 `[` 非 `brace_open` 即 `return null`，命令退化为普通词，后续 `{...}`/`[...]` 被拆成独立可见括号。预期应支持必填参数后的可选参数（包括 `\raisebox` 最多两个可选 `[...]`）。
- 验证结论：**已复现（Node）**。二者均退化为普通 `word` + 独立 `{...}` / `[...]` / `{...}`，全部括号被彩虹单独着色。
