# BUG 批次 4 — 输入方言转换、正则模板与预览一致性（6 项）

- 依赖：建议在批次 1–3 之后执行（复用 `commandTable.ts` 的 raw 槽定义与批次 3 的输入引擎）
- 涉及文件：`src/input/dialectConverter.ts`、`src/input/ruleEngine.ts`、`src/input/contextBuilder.ts`、`src/input/previewEvaluator.ts`、`src/input/triggerEngine.ts`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，补充 `tests/input/` 回归单测
- 注意：完成本批即收口整个 `src/input/` 层（14/14）；先落盘 `PLAN/PLAN_<n>.md`

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 2.6 | 中 | 方言转换对“命令与 `{` 之间有空白”的文本槽失去保护 |
| 2.7 | 中 | 方言转换不保护 raw 参数槽，会改写 `\label` / `\href` 等内容 |
| 2.11 | 低 | 正则替换结果中的捕获内容含 `$0` 时会被当成光标占位符删除 |
| 2.12 | 低 | 规则预览使用的 helpers 不包含规则替换中收集到的额外命令，与实际运行不一致 |
| 2.13 | 低 | 触发器预览对正则规则默认用 trigger 源码当样例，合法正则经常预览“未命中” |
| 2.15 | 低 | 预览求值按单个 UTF-16 码元切分 `exampleInput`，代理对输入与实际运行不一致 |

---

### [2.6] [中] 方言转换对“命令与 `{` 之间有空白”的文本槽失去保护
- 位置：`src/input/dialectConverter.ts:151-158`
- 触发场景：`\text {\alpha}` 在 `outputDialect = "unicode"` 下转换；或 `\text {α}` 在 `latex` 下转换。
- 问题分析：`expectingTextBrace` 遇到紧随 `\text` 的空白 token 即重置为 `false`，与解析器及 `contextBuilder.isInTextModeSlot` 不一致。
- 验证结论：**已复现（Node）**。`unicode` 下 `\text {\alpha}` → `\text {α}`（`\text{\alpha}` 保持不变）；`latex` 下 `\text {α}` → `\text {\alpha}`。

### [2.7] [中] 方言转换不保护 raw 参数槽，会改写 `\label` / `\href` 等内容
- 位置：`src/input/dialectConverter.ts:167-255`
- 触发场景：`\label{sec:α}` 在 `latex` 下转换；`\label{sec:\alpha}` 在 `unicode` 下转换；`\href{http://x/α}{y}` 在 `latex` 下转换。
- 问题分析：`buildConvertedChunks` 只识别 `\text` 类文本槽，不知道 `commandTable.ts` 的 `RAW1`/`RAW_MATH` raw 槽，会改写 URL、标签名、颜色名等非数学内容。
- 验证结论：**已复现（Node）**。实测三例均被改写（`\label{sec:\alpha}` / `\label{sec:α}` / `\href{http://x/\alpha}{y}`）。

### [2.11] [低] 正则替换结果中的捕获内容含 `$0` 时会被当成光标占位符删除
- 位置：`src/input/ruleEngine.ts:95-97`、`src/input/contextBuilder.ts:12-36`
- 触发场景：正则规则 `trigger: "(.*)"`、`replacement: "$1"`，输入 `q$0r`。
- 问题分析：`expandRegexTemplate` 先代入捕获文本，随后 `expandTemplate` 在整段结果上扫描 `$0`，把捕获内容里的字面 `$0` 误认作作者模板光标占位符删除。
- 验证结论：**已复现（Node）**。`"q$0r"` 得 `{ insert: "qr", cursorOffset: 1 }`。

### [2.12] [低] 规则预览使用的 helpers 不包含规则替换中收集到的额外命令，与实际运行不一致
- 位置：`src/input/previewEvaluator.ts:162-171`、`src/input/ruleEngine.ts:129-136`
- 触发场景：规则 A 的 `replacement` 含 `\mycmd`；规则 B（JS）判断 `ctx.helpers.isKnownCommand("\\mycmd")`。
- 问题分析：运行时 `matchFirstFromList` 使用 `CompiledRuleSet.helpers`（含额外提取命令）；`evaluateRulePreview` 只拿静态命令表的 `DEFAULT_HELPERS`。
- 验证结论：**已复现（Node）**。同一输入下运行时返回 `insert: "OK"`，预览报 `"示例 \"x\" 返回 null（未触发）"`。

### [2.13] [低] 触发器预览对正则规则默认用 trigger 源码当样例，合法正则经常预览“未命中”
- 位置：`src/input/triggerEngine.ts:231-235`
- 触发场景：创建 regex 触发器 `trigger: "[a-z]+"`（未填 `exampleInput`），打开预览。
- 问题分析：无 `exampleInput` 时将正则源码 `"[a-z]+"` 本身作为待匹配样例喂给 `(?:(?:[a-z]+))$`，当然不命中。
- 验证结论：**已复现（Node）**。返回 `{ matched: false, summary: "示例 \"[a-z]+\" 未命中" }`。

### [2.15] [低] 预览求值按单个 UTF-16 码元切分 `exampleInput`，代理对输入与实际运行不一致
- 位置：`src/input/previewEvaluator.ts:156-158`、`src/input/triggerEngine.ts:237-238`
- 触发场景：JS 自动规则/触发器 `exampleInput: "𝔸"`（代理对 `\uD835\uDD38`），读取 `ctx.key.length` 或比较 `ctx.key === "𝔸"`。
- 问题分析：预览用 `sample.slice(0, -1)` / `sample.slice(-1)` 按码元切分，产生孤立代理项；而 `smartInput.ts` 用 `isSurrogatePair` 保留完整代理对。
- 验证结论：**已复现（Node）**。规则预览输出 `"𝔸len=1;eq=false"`；触发器预览返回 `"示例 \"𝔸\" 未命中"`。
