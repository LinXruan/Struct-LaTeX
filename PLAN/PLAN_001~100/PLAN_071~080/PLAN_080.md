# PLAN 80 — 修复已确认 Bug 批次 1–4（纯解析层与纯输入层全量收口）

日期：2026-12-22

## 1. 需求与根因

依据 [BUG.md](../../../BUG.md) 总索引，一次性完成前 4 批共 **25 项**已复现确认的缺陷修复，彻底收口纯解析层 `src/parser/`（11/11）与纯输入层 `src/input/`（14/14），并由 4 个独立子代理按依赖分两波并行实施：

- **批次 1（`BUG/BUG_1.md`，6 项：`1.1, 1.8, 1.10, 1.3, 1.11, 1.4`）**：解析层词法与命令表基础缺陷。
  - `readAlignBreak` 未吸收 `\\[4pt]` 可选行距，导致 `[4pt]` 被拆成独立可见 `delim` 括号并破坏 MathJax 渲染；
  - `readFollowingDelim` / `tryReadEnv` 使用 `skipHspace` 而非 `skipWhitespace`，`\left\n(` / `\begin\n{pmatrix}` / `\bigl\n(` 丢失结构；
  - 独立 `\lvert...\rvert` / `\lVert...\rVert` 未列入非对称定界符表；
  - `flalign` 误列入 `ENV_MANDATORY_HEADER_ARGS`，吞掉正文首个 `{...}`；
  - 缺少 `\texttt` / `\textsf` / `\textnormal` 等文本槽命令声明；
  - `CommandSignature` 仅支持必填槽前单个可选 `[...]`，导致 `\enclose{circle}[padding:2px]{x}` 与 `\raisebox{1pt}[2pt][3pt]{x}` 构建失败。
- **批次 2（`BUG/BUG_2.md`，5 项：`1.2, 1.5, 1.6, 1.9, 1.7`）**：解析层 Raw 槽、脚本/删除/环境触发与自动伸缩缺陷。
  - raw 槽仍按数学模式递归解析子括号，导致 `\href` / `\label` 内 `(...)` 被整对删除、彩虹着色、拆分跳转；
  - 前向结构删除在无花括号命令脚本（`a_\frac{1}{2}`）子命令起点只删子命令留下悬空 `_`/`^`；
  - 无花括号命令脚本在 `_`/`^` 后带空白时将空白误设为 `[openFrom, openCoreTo)`，使删除提升失效并被彩虹括号着色；
  - 带头参数环境（如 `\begin{array} {cc}`）头部空白处缺少删除触发区；
  - `autoDelimResolver` 忽略 `\middle` 与 `\overbrace` / `\underbrace`，缩小 `\left(a \middle| b\right)` 导致 MathJax 报错 `Extra \middle`。
- **批次 3（`BUG/BUG_3.md`，8 项：`2.1, 2.2, 2.10, 2.9, 2.3, 2.5, 2.4, 2.14`）**：输入引擎核心校验、编译与执行安全缺陷。
  - 零长度正则匹配（如 `a?`）未被拦截，每次按键反复触发插入；
  - 重复正则 flags（如 `ii`）配合空 trigger 的 hotkey 规则绕过校验并在编译期抛 `SyntaxError`；
  - hotkey 规则的非字符串 `trigger`（如 `null`）绕过校验并在编译/运行期访问 `.length` 崩；
  - 校验未检查可选字段 `preview` / `exampleInput` 类型，非字符串值导致预览直接抛 `TypeError`；
  - JS 规则/触发器抛出 `null`/`undefined` 时 `catch` 访问 `(err as Error).message` 二次抛错；
  - JS 规则/触发器返回的 `replaceLength` / `deleteAfter` / `cursorOffset` 缺少 `Number.isFinite` 防护，`NaN` 透传至编辑器事务；
  - 5 条 `brk-*` 换行对齐规则显式设置 `excludeInCommand: false`，在 `\\` 后键入 `\e`/`\=`/`\~`/`\>`/`\<` 时误触发破坏命令；
  - `normalizeKeyCombo(" ")` 首行 `raw.trim().length === 0` 提前返回 `null`，使单空格键 `Space` 别名不可达。
- **批次 4（`BUG/BUG_4.md`，6 项：`2.6, 2.7, 2.11, 2.12, 2.13, 2.15`）**：输入方言转换、正则模板与预览一致性缺陷。
  - `dialectConverter` 在 `\text` 与 `{` 之间出现空白时丢失文本槽保护；
  - `dialectConverter` 不识别 `COMMAND_SIGNATURES` 中的 raw 槽，会改写 `\label` / `\href` / `\textcolor` 等原始内容；
  - 正则替换先代入捕获再跑 `expandTemplate`，导致捕获内容中的字面 `$0` 被误当光标占位符删除；
  - `evaluateRulePreview` 仅使用静态 `DEFAULT_HELPERS`，未注入规则集采集的额外命令，与运行期不一致；
  - `evaluateTriggerPreview` 对无 `exampleInput` 的正则触发器用正则源码当样例，导致合法正则误报“未命中”；
  - `previewEvaluator` / `triggerEngine` 用 `.slice(0, -1)` / `.slice(-1)` 按 UTF-16 码元切分 `exampleInput`，拆碎代理对字符。

## 2. 目标语义与方案

### 2.1 批次 1 — 解析层词法与命令表基础
1. **`[1.1]` `readAlignBreak` 吸收可选行距**：在 `src/parser/tokenizer.ts` 的 `readAlignBreak` 中，于 `\\` 后可选吸收紧随的 `*` 及同行水平空白后的单行 `[...]`（无未闭合 `]`、无换行/嵌套 `[` / `{` / `}` / `&` / `\\`），其后再匹配 `ALIGN_BREAK_RELATIONS` + `&`（兼容 `\\[4pt]`、`\\*[4pt]`、`\\ [4pt]`、`\\[4pt] =&`）；不跨行吸收以免吞掉下一行区间 `[0, 1]`。`builder.ts` 保持将 `align_break` 构建为单个 `WordObject`。
2. **`[1.8]` 跨换行命令定界符与环境**：`readFollowingDelim` 与 `tryReadEnv` 改用 `skipWhitespace`，统一支持 `\left\n(`、`\right\n)`、`\middle\n|`、`\bigl\n(`、`\begin\n{pmatrix}`、`\end\n{pmatrix}`。
3. **`[1.10]` 独立 `\lvert...\rvert` / `\lVert...\rVert`**：在 `tokenizer.ts` 的 `ASYMMETRIC_OPEN` / `ASYMMETRIC_CLOSE` 中新增 `\lvert`/`\rvert`（`cmd_vert`）与 `\lVert`/`\rVert`（`cmd_Vert`）；不改动 `autoDelim` 支持列表。
4. **`[1.3]` 移除 `flalign` 误判**：从 `commandTable.ts` 的 `ENV_MANDATORY_HEADER_ARGS` 移除 `"flalign"`。
5. **`[1.11]` 补齐文本槽命令**：在 `commandTable.ts` 中新增 `\texttt`、`\textsf`、`\textnormal`（以及 `\textsc`、`\textsl`、`\textup`、`\textmd`、`\hbox`）的 `TEXT1` 声明，并导出 `isTextModeCommand(cmd)` 供输入层复用。
6. **`[1.4]` 声明式有序参数签名**：将 `CommandSignature` 升级为有序参数列表 `params: readonly CommandParam[]`（每项含 `kind: "brace" | "bracket"`、`optional?: boolean`、`mode: SlotMode`），保留只读 `mandatory: number` 派生计数与 `hasNonMathSlot?: boolean`；在 `objectFactory.ts` 提取共享函数 `matchCommandSignatureSlots(tokens, matches, cmdIdx, endIdx, sig, strictMandatory)`，由 `bracketBuilders.ts` 与 `matcher.ts` 共用，消除重复槽位扫描逻辑。`\enclose` 声明 `[brace(raw), bracket?(raw), brace(math)]`，`\raisebox` 声明 `[brace(raw), bracket?(raw), bracket?(raw), brace(math)]`。

### 2.2 批次 2 — 解析层 Raw 槽、脚本/删除/环境触发与自动伸缩
1. **`[1.2]` Raw 槽保持不透明**：`bracketBuilders.ts` 对 `draft.slot.raw === true` 的槽位不再调用 `buildRange` 解析数学子对象（`children = []`）；`rainbowResolver.ts` 跳过 `slot.raw` 子树遍历；`jumpResolver.ts` 在 `slot.raw` 非空（`bodyTo > bodyFrom`）时发射单个实心不透明段 `[bodyFrom, bodyTo)`，避免把 URL/标签内部拆碎为独立括号/原子，同时支持光标跳至 raw 槽末尾。
2. **`[1.5]` 前向结构删除提升无花括号命令脚本**：在 `deleteResolver.ts` 提取共享谓词 `isBracelessScriptBracket(node)`，当 `resolveForwardInList` 命中 `relPos === obj.coreFrom` 且 `obj.parent` 为无花括号命令脚本时，与反向删除对称提升目标至 `obj.parent`，整体删除 `_`/`^` 与子命令。
3. **`[1.6]` 修复无花括号命令脚本带空白时的槽位坐标**：`bracketBuilders.ts` 构建无花括号命令脚本时设为 `openFrom: opTok.to`、`openCoreTo: opTok.to`、`bodyFrom: argTok.from`（开界零宽，中间空白归入标准 `[openCoreTo, bodyFrom)` 槽前空白），天然修复删除提升条件与彩虹括号零误着色。
4. **`[1.9]` 有头环境头部空白触发区**：`buildEnvBracket` 与 `buildBracketTriggers` 将 `extraOpenTrigger` 升级为触发区间列表（覆盖 `openTok.to` 至首个头参数及可选/必填头参数间的空白区间），使 `\begin{array} ▮{cc}` 与 `\begin{cases} ▮x` 退格行为一致，同时不影响 `{cc}` 内部正常编辑。
5. **`[1.7]` 自动缩小识别 `\middle` 与 `\overbrace`/`\underbrace`**：`autoDelimResolver.ts` 的 `isTallLeaf` 识别 `\middle` 定界符词（`\\middle` 后非字母字符），`TALL_CMD_BRACKETS` 补充 `\overbrace` 与 `\underbrace`，并将 `stripDelimPrefix` 改为 `/^\s+/` 兼容跨行 `\left\n(`。

### 2.3 批次 3 — 输入引擎核心校验、编译与执行安全
1. **`[2.1]` 拒绝零长度正则命中**：`ruleEngine.ts` 在 `compiled.pattern.exec(ctx.text)` 后检查 `if (!match || match[0].length === 0) return null;`；`previewEvaluator.ts` 同步校验 `m[0].length === 0`。
2. **`[2.2]` 严格正则标志去重与无条件编译校验**：在 `validation.ts` 导出 `hasUniqueValidRegexFlags(flags)`（校验 `/^[ius]*$/` 且无重复字符）并在 `triggerEngine.ts` 复用；`validateRule` 对 `type === "regex"` 无论 `trigger` 是否为空均执行 `new RegExp` 语法/标志试编译。
3. **`[2.10]` 严格校验 `trigger` / `replacement` 字符串类型**：`validateRule` 与 `validateTriggerRule` 要求 `text`/`regex` 的 `trigger` 必须为 `string`（hotkey 模式允许空串 `""` 但拒绝 `null`/非字符串），`replacement` 必须为非空 `string`。
4. **`[2.9]` 校验可选字符串字段类型**：`validateRule` 校验 `preview`、`exampleInput`（若不为 `undefined` 必须为 `string`），`validateTriggerRule` 校验 `exampleInput`（若不为 `undefined` 必须为 `string`）；在 `src/i18n/{types,en,zh}.ts` 新增 `"val.invalidStringField"` 提示，并在 `previewEvaluator.ts` / `triggerEngine.ts` 增加类型守卫。
5. **`[2.3]` 安全错误格式化**：在 `validation.ts` 导出 `formatErrorMessage(err: unknown): string`（`err instanceof Error ? (err.message || String(err)) : String(err)`），替换 `ruleEngine.ts`、`triggerEngine.ts`、`previewEvaluator.ts`、`validation.ts` 中所有 `(err as Error).message` 直接访问。
6. **`[2.5]` JS 返回值 `Number.isFinite` 防护**：`ruleEngine.ts`、`triggerEngine.ts` 与 `previewEvaluator.ts` 对 JS 回调返回的 `replaceLength`、`deleteAfter`、`cursorOffset` 校验 `typeof === "number" && Number.isFinite(...)`（非有限或负 `replaceLength`/`deleteAfter` 视为无效返回 `null`，有限值向下取整并钳位至合法区间；`ruleEngine.ts` 同步校验 `typeof raw.insert === "string"`）。
7. **`[2.4]` 恢复 `brk-*` 规则命令保护**：移除 `defaultSymbolRules.ts` 中 5 条 `brk-*` 规则的 `{ excludeInCommand: false }` 覆盖（`UNESCAPED_CMD_TAIL_RE` 与 `slicesBackslashToken` 对偶数反斜杠 `\\` 均放行，对奇数反斜杠 `\\\` 准确拦截），使 `\\e`/`\\=`/`\\~`/`\\>`/`\\<` 正常生效而 `\\\e`/`\\\=`/`\\\~`/`\\\>`/`\\\<` 不再破坏后续命令。
8. **`[2.14]` 单空格键识别**：`keybindUtils.ts` 的 `normalizeKeyCombo` 与 `normalizeHotkey` 放行单字符 `" "`（`raw !== " "` 时才检查 `raw.trim().length === 0`），恢复 `" " -> "Space"` 可达性。

### 2.4 批次 4 — 输入方言转换、正则模板与预览一致性
1. **`[2.6]` & `[2.7]` 方言转换统一复用 `COMMAND_SIGNATURES`**：重构 `src/input/dialectConverter.ts` 与 `src/input/contextBuilder.ts`，删除两处硬编码的 `TEXT_MODE_COMMANDS`：
   - `contextBuilder.ts` 改用 `isTextModeCommand`；
   - `dialectConverter.ts` 结合 `matchDelimiters(tokens, source, { parseAmbiguousBars: false })` 与 `COMMAND_SIGNATURES`（支持命令与 `{` 间任意空白及有序可选/必填参数，含未闭合前缀兜底），保护全部 `text` 与 `raw` 槽内容原样输出，同时继续正常转换同一命令后续的 `math` 槽与嵌套内容，且保持 `cursorOffset` 精确映射。
2. **`[2.11]` 正则模板与 `$0` 单遍展开**：在 `ruleEngine.ts`（或 `contextBuilder.ts`）新增 `expandRegexReplacement(replacement, groups)`，单遍扫描模板字符串，仅解析模板自身未转义的 `$0` 为光标位置，将 `$1`..`$n` 捕获文本原样追加，永不误删捕获内容中的字面 `$0`；`ruleEngine.ts` 与 `previewEvaluator.ts` 统一改用该函数（保留 `expandRegexTemplate` 导出兼容现有单测）。
3. **`[2.12]` 预览复用规则集采集命令 helpers**：`buildRuleContext` 接收可选 `helpers?: InputRuleHelpers | null`；`ruleCompiler.ts` 抽出 `buildRuleHelpers(rules)` 复用命令采集逻辑；`evaluateRulePreview` 扩展第 3 参数 `RulePreviewOptions`（向后兼容 `MathParseOptions`，新增 `helpers?: InputRuleHelpers | null` 与 `allRules?: readonly InputRule[]`），并在 `settingRuleList.ts` / `ruleRowRenderer.ts` / `settingTab.ts` / `ruleEditorView.ts` 透传 `ruleStore.getCompiled().helpers`。
4. **`[2.13]` 正则触发器空样例预览**：`triggerEngine.ts` 的 `evaluateTriggerPreview` 移除将 `rule.trigger` 正则源码当样例的回退，无 `exampleInput` 时统一返回 `{ matched: false, summary: t("preview.jsNoSample") }`。
5. **`[2.15]` 代理对安全的样例切分**：在 `contextBuilder.ts` 导出 `splitLastCodePoint(text)`，在 `previewEvaluator.ts` 与 `triggerEngine.ts` 中替换 `sample.slice(0, -1)` / `sample.slice(-1)`，确保代理对（如 `𝔸`）与编辑器 `smartInput.ts` 行为一致。

### 2.5 版本递增
- `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"166"` 递增至 `"167"`（由主控代理在 4 个子代理汇总验收后统一更新）。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_071~080/PLAN_080.md`：本计划文档。

### 修改
- **批次 1**：`src/parser/tokenizer.ts`、`src/parser/commandTable.ts`、`src/parser/objectFactory.ts`、`src/parser/bracketBuilders.ts`、`src/parser/matcher.ts`、`tests/parser/*.test.ts`
- **批次 2**：`src/parser/bracketBuilders.ts`、`src/parser/objectFactory.ts`、`src/parser/deleteResolver.ts`、`src/parser/rainbowResolver.ts`、`src/parser/jumpResolver.ts`、`src/parser/autoDelimResolver.ts`、`tests/parser/*.test.ts`
- **批次 3**：`src/input/validation.ts`、`src/input/ruleCompiler.ts`、`src/input/ruleEngine.ts`、`src/input/triggerEngine.ts`、`src/input/previewEvaluator.ts`、`src/input/defaultSymbolRules.ts`、`src/input/keybindUtils.ts`、`src/i18n/types.ts`、`src/i18n/en.ts`、`src/i18n/zh.ts`、`tests/input/*.test.ts`
- **批次 4**：`src/input/dialectConverter.ts`、`src/input/contextBuilder.ts`、`src/input/ruleCompiler.ts`、`src/input/ruleEngine.ts`、`src/input/previewEvaluator.ts`、`src/input/triggerEngine.ts`、`src/settings/ruleRowRenderer.ts`、`src/settings/settingRuleList.ts`、`src/settings/ruleEditorView.ts`、`src/settings/settingTab.ts`、`tests/input/*.test.ts`
- **收尾**：`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `"166"` → `"167"`）

### 删除
- 无独立文件删除；删除 `CommandSignature` 旧的 `optionalBracket` / `optionalMode` / `slotModes` 冗余字段、`dialectConverter.ts` 与 `contextBuilder.ts` 中硬编码的 `TEXT_MODE_COMMANDS` 集合。

## 4. 验证方式

1. 两波子代理分批交付后执行全量 `npm run typecheck`、`npm test`（含新增的 25 项 Bug 回归单测与模糊测试）。
2. 全库搜索确认旧 `optionalBracket` / `slotModes` / `TEXT_MODE_COMMANDS` 零残留。
3. 执行 `node tools/gemini-console/call.mjs verify deploy=true` 确认 `typecheck` / `test` / `lint`（基线零新增） / `build` / 部署至 `TestObsidian` 全绿。
4. 通过 `tools/obs-debug/cli.mjs` 在 `TestObsidian` 真机 CDP 验证：
   - `a \\[4pt] b` 与 `aligned` 中 `x &= 1 \\[4pt]` 在 MathJax 4 下正确渲染无字面 `[4pt]`；
   - `\left( a \middle| b \right)` 在开启自动缩小时保持完整不触发 `Extra \middle`；
   - 运行 `node tools/obs-debug/cli.mjs run --all` 确认全部真机回归剧本全绿且控制台零报错，完成后执行 `clean`。

## 5. 回退方案

- 所有改动严格限定在 `src/parser/`、`src/input/`、`src/i18n/`、`src/settings/`（少量预览透传与 `BUILD_TAG`）及 `tests/`，不改变现有持久化配置 schema 兼容性；若出现回归可直接 `git revert` 本次提交完整回退。
