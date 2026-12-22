# BUG 批次 2 — 解析层 Raw 槽、脚本/删除/环境触发与自动伸缩（5 项）

- 依赖：建议在批次 1 之后执行（同一 `src/parser/` 层）
- 涉及文件：`src/parser/bracketBuilders.ts`、`src/parser/builder.ts`、`src/parser/objectFactory.ts`、`src/parser/deleteResolver.ts`、`src/parser/rainbowResolver.ts`、`src/parser/jumpResolver.ts`、`src/parser/autoDelimResolver.ts`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，补充 `tests/parser/` 对应单测；真机 MathJax 4 验证 `\left( a \middle| b \right)` 缩小时不触发 `Extra \middle`
- 注意：完成本批即收口整个 `src/parser/` 层（11/11）；先落盘 `PLAN/PLAN_<n>.md`

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 1.2 | 中 | Raw 槽位仍按数学内容解析括号，URL/标签内退格会整对删除 |
| 1.5 | 中 | 前向结构删除位于无花括号命令脚本的子命令起点时，只删子命令留下悬空 `_` / `^` |
| 1.6 | 中 | 无花括号命令脚本在 `_`/`^` 后带空白时删除提升失效，且彩虹括号把空白当开界着色 |
| 1.9 | 低 | 带空白头的环境开头触发区与无头环境不一致，空白处退格不会结构删除环境 |
| 1.7 | 中 | 自动缩小忽略 `\middle` 与 `\overbrace`/`\underbrace` 等高大内容 |

---

### [1.2] [中] Raw 槽位仍按数学内容解析括号，URL/标签内退格会整对删除
- 位置：`src/parser/bracketBuilders.ts:225-227`、`src/parser/builder.ts:80-98`、`src/parser/rainbowResolver.ts:60-68`
- 触发场景：`\href{https://a.com/(x)}{y}` 中光标放在 `(` 与 `x` 之间按退格；或对同一公式 / `\label{eq:(1)}` 调用 `collectRainbowBracketSpans` / 源码模式跳转。
- 问题分析：raw 槽调用 `buildRange(..., draft.textMode)`，而 raw 槽 `textMode === false`，因此 raw 内容仍按 math 解析，内部 `(...)` 被建成 `delim` 括号。`rainbowResolver` / `jumpResolver` 也未跳过 `slot.raw`。预期 raw 槽保持不透明原始语义。
- 验证结论：**已复现（Node）**。`\href{https://a.com/(x)}{y}` 退格删 `"(x)"`，彩虹着色 `(`/`）`，跳转拆出 `(`, `x`, `)`；`\label{eq:(1)}` 同样着色 `(`/`）`。

### [1.5] [中] 前向结构删除位于无花括号命令脚本的子命令起点时，只删子命令留下悬空 `_` / `^`
- 位置：`src/parser/deleteResolver.ts:152-165,166-178`
- 触发场景：`resolveForwardStructuralDelete(buildMathTree("a_\\frac{1}{2}"), 2)`。
- 问题分析：无花括号命令脚本由 `script` 括号对象包裹 `\frac` 命令括号。前向删除递归进槽后在 `relPos === cmd.coreFrom` 只删除子命令，留下非法悬空 `a_`。反向删除有 `braceless script` 提升逻辑（`deleteResolver.ts:128-135`），前向路径没有，同一位置 Backspace 与 Delete 行为不一致。
- 验证结论：**已复现（Node）**。`fwd@2` 删 `\frac{1}{2}` 留 `"a_"`；`bwd@2` 与 `bwd@8` 均删整段脚本得 `"a"`。

### [1.6] [中] 无花括号命令脚本在 `_`/`^` 后带空白时删除提升失效，且彩虹括号把空白当开界着色
- 位置：`src/parser/bracketBuilders.ts:263-276`、`src/parser/deleteResolver.ts:128-135`、`src/parser/rainbowResolver.ts:60-63`
- 触发场景：`a_ \frac▮{1}{2}` 按退格；或 `a_ \mathbb{R}` 调用 `collectRainbowBracketSpans`。
- 问题分析：脚本槽坐标设为 `openFrom: opTok.to`、`openCoreTo: argTok.from`；中间有空白时两者不相等，反向删除条件 `openCoreTo === openFrom` 不成立，只删 `\frac{1}{2}` 留下悬空 `a_ `。另 `rainbowResolver` 会把 `[opTok.to, argTok.from)` 的空白当作深度 0 开界 span 着色。
- 验证结论：**已复现（Node）**。`a_ \frac{1}{2}` 退格 `{` 留 `"a_ "`（无空白时得 `"a"`）；`a_ \mathbb{R}` 彩虹返回 `{ from: 2, to: 3, depth: 0, slice: " " }`。

### [1.9] [低] 带空白头的环境开头触发区与无头环境不一致，空白处退格不会结构删除环境
- 位置：`src/parser/objectFactory.ts:164-170`、`src/parser/bracketBuilders.ts:117-120`
- 触发场景：`\begin{array} ▮{cc}a&b\end{array}` 按退格；对比 `\begin{cases} ▮x` 会删除整个环境。
- 问题分析：有头环境只通过 `extraOpenTrigger = openTok.to` 生成零宽点 trigger，而槽位 trigger `[openCoreTo, bodyFrom]` 仅用于无头环境。有头环境在 `openTok.to` 到首个头部参数之间的空白位置没有触发器。
- 验证结论：**已复现（Node）**。`array` triggers 为 `[{13,13},{18,18},{32,32}]`，`pos=14` 返回 `null`；`cases` 在 `pos=14` 返回 `{ from: 0, to: 26 }`。

### [1.7] [中] 自动缩小忽略 `\middle` 与 `\overbrace`/`\underbrace` 等高大内容
- 位置：`src/parser/autoDelimResolver.ts:11-51,128-149,178-185`
- 触发场景：对 `\left( a \middle| b \right)▮` 或 `\left(\overbrace{a+b}\right)▮` 执行 `resolveAutoDelimSizing(tree, pos, "shrink")`。
- 问题分析：`\middle|` 被建成普通 `WordObject`，不在 `TALL_WORD_COMMANDS` 也不是 `delim`；`\overbrace`/`\underbrace` 是 `subtype === "cmd"` 的 `BracketObject`，未收录进 `TALL_CMD_BRACKETS`。`hasTallOrNestedContent` 返回 `false`，外层 `\left(`/`\right)` 被缩成普通括号。
- 验证结论：**已复现（Node + 真机 MathJax 4）**。`\left( a \middle| b \right)` 被缩为 `( a \middle| b )`，MathJax 直接报错 `Extra \middle`；`\overbrace`/`\underbrace` 同样被缩小。
