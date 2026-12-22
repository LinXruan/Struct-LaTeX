# BUG 批次 3 — 输入引擎核心校验、编译与执行安全（8 项）

- 依赖：纯输入层 `src/input/`（可独立执行；包含全部 2 个高危输入 Bug）
- 涉及文件：`src/input/validation.ts`、`src/input/ruleCompiler.ts`、`src/input/ruleEngine.ts`、`src/input/triggerEngine.ts`、`src/input/previewEvaluator.ts`、`src/input/defaultSymbolRules.ts`、`src/input/keybindUtils.ts`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，补充 `tests/input/` 回归单测
- 注意：先落盘 `PLAN/PLAN_<n>.md`；原 `2.8`（`scope: "any"` 与 `inCode`）已剔除，请勿修改 `passesContextGuards` 中 `scope === "any"` 的行为

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 2.1 | 高 | 零长度正则匹配会拦截每次输入并反复插入内容 |
| 2.2 | 高 | 重复正则 flags 配合空 trigger 的 hotkey 规则绕过校验，并在编译期抛错 |
| 2.10 | 中 | hotkey 规则的 `trigger` 非字符串可通过校验，编译或运行期访问 `.length` 崩 |
| 2.9 | 中 | 校验不检查可选字段类型；非字符串 `preview`/`exampleInput` 会让预览直接抛错 |
| 2.3 | 中 | JS 规则抛出 `null`/`undefined` 时，异常处理自身还会再抛错 |
| 2.5 | 中 | JS 规则/触发器返回的数值字段缺少 `Number.isFinite` 防护，NaN 会传入编辑事务 |
| 2.4 | 中 | 换行对齐规则 `excludeInCommand: false` 会破坏 `\\` 后的 `e`/`~`/`=` 等控制序列 |
| 2.14 | 低 | `normalizeKeyCombo(" ")` 无法识别单个空格键，`Space` 别名分支实际不可达 |

---

### [2.1] [高] 零长度正则匹配会拦截每次输入并反复插入内容
- 位置：`src/input/ruleEngine.ts:84-98`
- 触发场景：新增启用状态的 `math` 自动正则规则 `trigger: "a?"`、`replacement: "X"`，然后在数学环境输入任意字符（如 `x`）。
- 问题分析：`validateRule` 允许 `a?`；编译为 `/(?:a?)$/` 后 `exec("x")` 在末尾匹配到空串，函数未像 `triggerEngine.ts:168` 那样检查 `match[0].length === 0`，仍返回 `replaceLength: 0, insert: "X"`。结合 `smartInput.ts:139-151`，每次按键插入 `unmatchedPrefix + "X"`（即 `xX`）。预期拒绝零长度匹配或视为未命中。
- 验证结论：**已复现（Node）**。`validateRule` 返回 `valid: true`，`evaluateAutoInput` 对 `"x"` 返回 `{ replaceLength: 0, deleteAfter: 0, insert: "X", cursorOffset: 1 }`。

### [2.2] [高] 重复正则 flags 配合空 trigger 的 hotkey 规则绕过校验，并在编译期抛错
- 位置：`src/input/validation.ts:77-85`、`src/input/ruleCompiler.ts:59-62`
- 触发场景：`{ type: "regex", triggerMode: "hotkey", hotkey: "Alt+R", trigger: "", flags: "ii", replacement: "x" }`。
- 问题分析：`validateRule` 返回 `{ valid: true }`；随后 `compileRules` 无条件执行 `new RegExp("(?:)$", "ii")` 抛 `SyntaxError: Invalid flags`。`RuleStore.save` 先写盘再 `applyRules`（`ruleStore.ts:222-223`），坏内容已落盘。
- 验证结论：**已复现（Node）**。`validateRule` 返回 `valid: true`，`compileRules` 抛 `SyntaxError: Invalid flags supplied to RegExp constructor 'ii'`。

### [2.10] [中] hotkey 规则的 `trigger` 非字符串可通过校验，编译或运行期访问 `.length` 崩
- 位置：`src/input/validation.ts:57-76`、`src/input/ruleCompiler.ts:50-61`、`src/input/ruleEngine.ts:85`
- 触发场景：`rules.json` 含 `{ type: "text"|"regex", triggerMode: "hotkey", hotkey: "Alt+X", trigger: null, replacement: "y", ... }`。
- 问题分析：`validateRule` 用归一化临时值检查且 hotkey 模式跳过空 trigger 检查，导致 `trigger: null` 校验通过。text 规则编译期抛错；regex 规则编译为 `/(?:null)$/` 并在快捷键运行期抛错。
- 验证结论：**已复现（Node）**。text 在 `compileRules` 抛 `TypeError: Cannot read properties of null (reading 'length')`；regex 在 `evaluateHotkey` 抛同款 `TypeError`。

### [2.9] [中] 校验不检查可选字段类型；非字符串 `preview`/`exampleInput` 会让预览直接抛错
- 位置：`src/input/previewEvaluator.ts:113`、`src/input/triggerEngine.ts:231-235`、`src/input/validation.ts:25-104`
- 触发场景：`rules.json` 中规则含 `preview: 123` 后打开预览；或 `trigger.json` 中触发器含 `exampleInput: 123` 后调用预览。
- 问题分析：`validateRule` 与 `validateTriggerRule` 未校验 `preview`/`exampleInput` 是否为字符串，预览在 `try` 之前调用 `.trim()` 抛 `TypeError`。
- 验证结论：**已复现（Node）**。两处校验均 `valid: true`，分别抛 `rule.preview.trim is not a function` 与 `(rule.exampleInput ?? "").trim is not a function`。

### [2.3] [中] JS 规则抛出 `null`/`undefined` 时，异常处理自身还会再抛错
- 位置：`src/input/ruleEngine.ts:110-113`、`src/input/triggerEngine.ts:187-190`、`src/input/previewEvaluator.ts:187-189`
- 触发场景：JS 自动规则或 JS 触发器代码为 `throw null;` / `throw undefined;`。
- 问题分析：`catch` 内直接访问 `(err as Error).message`，`err` 为 `null`/`undefined` 时再次抛 `TypeError`，异常逃出而非经 `onJsError` 隔离。应使用 `err instanceof Error ? err.message : String(err)`。
- 验证结论：**已复现（Node）**。`auto` / `preview` / `trigger` 三处均逃出 `TypeError: Cannot read properties of null/undefined (reading 'message')`。

### [2.5] [中] JS 规则/触发器返回的数值字段缺少 `Number.isFinite` 防护，NaN 会传入编辑事务
- 位置：`src/input/ruleEngine.ts:103-109`、`src/input/triggerEngine.ts:180-184`
- 触发场景：JS 自动规则返回 `{ replaceLength: Number("x"), insert: "oko", cursorOffset: Number("y"), deleteAfter: Number("z") }`；JS 触发器对象返回 `{ replaceLength: Number("x"), deleteAfter: Number("z") }`。
- 问题分析：`Math.max(0, Math.min(NaN, len))` 得到 `NaN`，而触发器数字返回分支已使用 `Number.isFinite`。后续 `smartInput` 计算出 `NaN` 范围交给 CM6 dispatch。
- 验证结论：**已复现（Node）**。`auto` 返回 `replaceLength/deleteAfter/cursorOffset: NaN`；`trigger` 对象分支返回 `replaceLength/deleteAfter: NaN`。

### [2.4] [中] 换行对齐规则 `excludeInCommand: false` 会破坏 `\\` 后的 `e`/`~`/`=` 等控制序列
- 位置：`src/input/defaultSymbolRules.ts:136-140`、`src/input/ruleEngine.ts:127-132`
- 触发场景：数学环境中输入 `\\` 换行，随后输入 `\epsilon`（序列 `\` `\` `\` `e`）；或 `\\` 后接 `\=`、`\~`、`\>`、`\<`。
- 问题分析：5 条 `brk-*` 规则显式设置 `excludeInCommand: false`，同时关闭了命令输入保护与 `slicesBackslashToken` 前缀切分保护。取末尾三字符 `\\e` 命中 `brk-iff`，残留单个 `\` 并插入 `\\ \Leftrightarrow& `。
- 验证结论：**已复现（Node）**。`"\\\\\\e"`/`"\\\\\\="`/`"\\\\\\~"`/`"\\\\\\>"`/`"\\\\\\<"` 全部命中对应 `brk-*` 且 `replaceLength: 3`。

### [2.14] [低] `normalizeKeyCombo(" ")` 无法识别单个空格键，`Space` 别名分支实际不可达
- 位置：`src/input/keybindUtils.ts:69-71`
- 触发场景：调用 `normalizeKeyCombo(" ")`、`isValidConfirmKey(" ")`、`resolveFeatureKeybind(" ", "Tab")`。
- 问题分析：开头 `raw.trim().length === 0` 对 `" "` 直接返回 `null`，后续 `splitComboTokens` 中的 `trimmed === " "` 与 `NAMED_KEY_ALIASES` 的 `" " -> "Space"` 不可达。
- 验证结论：**已复现（Node）**。三者分别返回 `null`、`false`、`"Tab"`。
