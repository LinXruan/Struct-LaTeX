# PLAN 107 — 统一控制词-字母词法边界防粘连（智能输入展开、可视化粘贴替换与结构化删除）

日期：2026-12-30

## 1. 需求与根因

在公式内光标位于已有英文字母前（如 `a+|x`）输入 `sum` 时，规则展开产生 `a+\sum|x`，导致 `\sum` 与 `x` 词法粘连为非法命令 `\sumx` 直接报错。经全链路与 Git 历史排查，定位出三处同源根因：

1. **智能输入展开管线缺少控制词-字母边界保护（主因）**：
   - 现有默认后置规则 `js-cmd-space` 仅向左检查 `ctx.before + ctx.key`（解决 `\sum|` 后新键入 `x` 的粘连），`dialectConverter.ts` 中的 `needsTrailingSpaceAfterCmd` 仅检查单次展开片段内部字符；
   - `ruleEngine.ts` 在所有规则（`auto` / `confirm` / `hotkey` / `chord`、源码与可视化模式、以及 `latex` / `unicode` / `raw` 三种方言）完成展开与方言转换后，从未检查 `ctx.after`（落位后紧跟字符）及左侧未替换前缀的词法接缝；
   - 该问题波及所有末尾为裸 `\\[a-zA-Z]+` 的规则（`\sum`、`\alpha`、`\sin`、`\det`、`\to`、以及中置 `$0` 但尾端为控制词的 `\left\langle$0\right\rangle` / `\lfloor $0 \rfloor` 等），且在 `PLAN 046` 将 `\sum`/`\prod` 移出 Unicode 映射后在 `unicode` 方言下同样暴露；此外，快捷键或非字母触发规则在 `\sin|` 后插入字母开头片段（如 `dx`）时也存在左接缝粘连隐患。
2. **可视化数学模式粘贴与选区替换缺少控制词边界保护**：
   - 可视化模式中用户不可见底层 `\` 与空格，`extractSelectionLatex` 复制时会剥除尾随空格；将 `\sum` 粘贴到 `a+|x`、将 `x` 粘贴到 `\sum|`、或在 `a+bx` 中选中 `b` 粘贴 `\sum` / 在 `\sin(a)x` 中选中 `(a)` 替换为 `y`，均会直接产生 `\sumx` / `\sinyx` 粘连。
3. **结构化删除缺少残余控制词边界保护**：
   - 按正常手顺输入 `sum` → `;a` → `x` 生成合法公式 `\sum\alpha x` 后，因 `\alpha` 吸收了尾随空格，按退格或前向删除移除 `\alpha `（或移除 `\sum(a)x` 中的 `(a)`、`\sum_{i}x` 中的 `_{i}`、`\sum+x` 中的 `+`）时，会将左侧 `\sum` 与右侧 `x` 直接粘成 `\sumx`。

---

## 2. 目标语义与方案

遵循「纯粹对象与零特例」「分层解耦」「单文件 ≤300 行」原则，抽离零依赖的统一词法原语，在不逐条修改任何输入规则、不改变配置 Schema（`data.json` / `rules.json` / `trigger.json` 零变更）的前提下，在三处编辑收口统一防粘连：

### 2.1 统一词法原语（`src/parser/tokenizer.ts` & `src/input/dialectConverter.ts`）
- 在 `src/parser/tokenizer.ts` 新增纯函数：
  - `endsWithControlWord(text: string): boolean`：从字符串尾部 O(词长) 反向扫描，判定是否以**奇数个反斜杠引导的纯 ASCII 字母控制词**结尾（`\sum`、`\right\rangle`、`\\\alpha` 为真；`\\sum`、`\{`、`\|`、`\sum `、`∑` 均为假），零正则回溯；
  - `wouldMergeControlWord(left: string, right: string): boolean`：先 O(1) 判定 `right[0]` 为 ASCII 字母 `[A-Za-z]`，再调用 `endsWithControlWord(left)`。
- `src/input/dialectConverter.ts` 中的 `needsTrailingSpaceAfterCmd` 复用 `wouldMergeControlWord`。

### 2.2 智能输入统一收口（`src/input/ruleEngine.ts`）
- 将 `finalizeDialect` 封装升级为 `finalizeRuleAction(rule, rawAction, ctx, dialect)`，在 `finalizeDialect` **之后**执行 `applyControlWordBoundarySpacing`（覆盖 `evaluateAutoInput`、`evaluateConfirmKey`、`evaluateHotkey`、`evaluateSingleRule`，同时涵盖源码模式、可视化模式、IME 整词提交与全部三种方言）：
  - **上下文守卫**：仅在 `ctx.inMath && !ctx.inCode && !ctx.inTextMode && !ctx.inEnvName` 生效；
  - **左接缝保护**：当 `isExcludedInCommand(rule)` 为真且 `wouldMergeControlWord(leftBefore, insert)` 成立时，前置 `" "` 且 `cursorOffset += 1`（防止 `\sin|` + 快捷键插入 `dx` 粘成 `\sindx`，且不影响 `rx-chain-*` 等 `excludeInCommand: false` 规则与 `js-cmd-space`）；
  - **右接缝保护**：对 `leftBefore + insert` 与 `rightAfter = ctx.after.slice(action.deleteAfter)` 判定 `wouldMergeControlWord`，成立时**仅在展开文本末尾追加 `" "`、保持 `cursorOffset` 不变**：
    - `a+|x` + `sum` → `a+\sum| x`（光标在空格前，后续打 `_` 得 `a+\sum_{|} x`、打 `<=` 后打 `>` 仍触发链式 `a+\Leftrightarrow| x`、打 `sin` 后打 `h` 仍拼出 `a+\sinh| x`、按一次退格整体删净 `\sum `、可视化 `CaretStop` 覆盖 `[coreTo, to]` 全交互一步到位）；
    - `a+|x` + `lra` → `a+\left\langle|\right\rangle x`（中置 `$0` 规则无需特判，同样避免 `\right\ranglex`）；
    - `a+|h` + `sin` → `a+\sin| h`、`a+|p` + `->` → `a+\to| p`（不做 `isCommandPrefix` 跳过，绝不静默篡改数学语义）；
    - `unicode` 方言下 `a+|x` + `int` 经方言转换为 `∫`，不再匹配控制词，保持 `a+∫|x` 不补多余空格；`a+|x` + `sum` 仍输出 `\sum`，精准补为 `a+\sum| x`；
    - 规则预览（`previewEvaluator.ts` 中 `after: ""`）不受影响。

### 2.3 可视化模式粘贴与选区替换（`src/editor/visual/visualEditSession.ts`）
- 新增纯辅助函数 `applyMathBoundarySpacing(source, relFrom, relTo, insertText, inTextOrRaw)`，在非 `text`/`raw` 槽位下对左右接缝调用 `wouldMergeControlWord`：
  - `commitTextInput(..., isPaste = true)`（粘贴）与 `replaceSelection(...)`（选区替换/粘贴）统一复用该辅助函数；
  - 右接缝补空格时同样将光标停留在空格前，单步原子撤销语义不变。

### 2.4 结构化删除防粘连（`src/parser/deleteResolver.ts`、`src/editor/smartBackspace.ts`、`src/editor/visual/visualEditSession.ts`）
- 在 `src/parser/deleteResolver.ts` 保持既有 `resolveStructuralDelete` 签名与返回语义零破坏，新增纯函数：
  - `resolveDeleteBoundarySeparator(tree, span): "" | " "`：当 `span.from` 位于数学槽位（排除已闭合与未闭合的 `text`/`raw` 槽）且 `wouldMergeControlWord(tree.source.slice(0, span.from), tree.source.slice(span.to))` 成立时返回 `" "`，否则返回 `""`；
  - `resolveStructuralDeleteEdit(tree, relPos, options): StructuralDeleteEdit | null`：对结构化删除结果附加 `insert = resolveDeleteBoundarySeparator(tree, span)`；若命中单字符非字母独立对象（如 `\sum+|x` 中的 `+`、`\sum2|x` 中的 `2`，排除 `\al|pha` 或降级字母编辑）且会引发粘连，同样返回 `{ from, to, insert: " " }`。
- `src/editor/smartBackspace.ts`（`executeSmartBackspace` 与 `tryDispatchTriggerDelete`）与 `src/editor/visual/visualEditSession.ts`（`executeVisualDeleteSelection` 与 `deleteForwardFallback`）在删除区间需要分隔符时将 `[absFrom, absTo]` 替换为 `" "` 且光标停在 `absFrom`（`\sum| x`），再次按 Backspace 仍一击删净 `\sum ` 回到 `|x`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_107.md`：本计划文档。

### 修改
- `src/parser/tokenizer.ts`：新增 `endsWithControlWord`、`wouldMergeControlWord`。
- `src/parser/deleteResolver.ts`：新增 `StructuralDeleteEdit`、`resolveDeleteBoundarySeparator`、`resolveStructuralDeleteEdit`。
- `src/input/dialectConverter.ts`：`needsTrailingSpaceAfterCmd` 复用 `wouldMergeControlWord`。
- `src/input/ruleEngine.ts`：在 `finalizeRuleAction` 中统一接入 `applyControlWordBoundarySpacing`。
- `src/editor/smartBackspace.ts`：`executeSmartBackspace` 与 `tryDispatchTriggerDelete` 接入 `resolveStructuralDeleteEdit` / `resolveDeleteBoundarySeparator`。
- `src/editor/visual/visualEditSession.ts`：粘贴、选区替换、选区删除与前向删除接入控制词边界防粘连。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"192"`。
- `tests/parser/tokenizerAndCommands.test.ts`：补充 `endsWithControlWord` / `wouldMergeControlWord` 边界单测。
- `tests/parser/structuralDelete.test.ts`：补充 `resolveDeleteBoundarySeparator` 与 `resolveStructuralDeleteEdit` 单测。
- `tests/input/ruleEngine.test.ts`：补充右接缝、左接缝、三种方言、中置 `$0`、链式规则、非跳过前缀、文本/环境名豁免单测。
- `tests/editor/smartInputPipeline.test.ts`：补充源码管线端到端用例（`a+|x` + `sum`/`<=>`/`sinh`/`lra`、IME、单步撤销、立即退格与 `\sum\alpha x` 删除）。
- `tests/editor/visualEditSession.test.ts`：补充可视化模式 `a+|x` + `sum`、粘贴 `\sum` / `x`、选区替换、选区删除与前向删除防粘连用例。

### 删除
- 无。

---

## 4. 验证方式

1. **自动化单测与静态门禁**：
   - 执行 `node tools/gemini-console/call.mjs verify deploy=true`，确认 `npm run typecheck`、`npm test`（全量含新增用例）、`npm run lint`（维持 2E/1W 基线零新增）、`npm run build`（未内联外部依赖）全部通过，并同步部署至 `TestObsidian`。
2. **真机 CDP 回归与实测**：
   - 使用 `tools/obs-debug/cli.mjs` 热重载插件，运行回归剧本（`run --all`）确认零回归、控制台零报错；
   - 在 `TestObsidian` 真机编辑器实测：
     - 源码模式与可视化模式下 `$a+x$` 光标置于 `a+|x` 输入 `sum`、`lra`、`<=>`、`sin`+`h`，验证自动补分隔空格且光标位于空格前、公式渲染正常、单步 `Ctrl+Z` 撤销与单次 `Backspace` 删净；
     - 可视化模式粘贴 `\sum` 到 `a+|x` 及删除 `\sum\alpha x` 中的 `\alpha` 均不再产生 `\sumx` 报红；
   - 清理沙盒，确保仓库与测试库无临时残留。

---

## 5. 回退方案

本次改动不涉及任何持久化数据结构变化；如需回退，直接还原上述 6 个源码文件与 5 个单测文件并移除 `PLAN_107.md` 即可。
