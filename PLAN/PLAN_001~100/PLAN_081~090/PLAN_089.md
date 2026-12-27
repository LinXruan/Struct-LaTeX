# PLAN 89 — 智能输入纯引擎重构：唯一命令真源、Schema 边界与预览复用（BUG 4）

日期：2026-12-23

## 1. 需求与根因

一次性根除 `BUG/BUG_4.md` 中的 10 项输入纯层缺陷（`I-01`、`I-02`、`I-04`、`I-05`、`S-11`、`I-08`、`I-10`、`I-11`、`I-12`、`I-14`），避免局部打补丁，通过 4 项架构收口彻底消除重复实现与边界缺口：

1. **非数学槽位判定滞后于 `SlotMode` 模型**（`I-02`）：`contextBuilder.ts` 的 `isInTextModeSlot` 仅检查 `slot.mode === "text"` 与 `isTextModeCommand`，遗漏 `\href` / `\label` / `\textcolor` 等 `raw` 槽位（闭合与未闭合态）。
2. **命令词典与反斜杠奇偶缺少单一真源**（`I-01`、`I-04`、`I-08`、`I-12`）：内置 AMS 命令表缺失 30 个常用长命令导致 `js-cmd-space` 拆断手输；`extractLatexCommands` 未校验反斜杠奇偶；`collectRuleHelpers` 混入 `scope: "text"` 规则；`mathTriggerRunner` 未注入 `helpers`；默认规则 `rx-chain-*` 与 `js-math-delim` 漏判前导反斜杠奇偶性。
3. **预览器与执行引擎双份实现**（`I-05`、`I-10`、`I-11`）：`previewEvaluator.ts` 自行 `new RegExp` 绕过 `ruleEngine.ts` 守卫，对自定义 `rule.preview` 未做 `toCanonicalLatex` 归一，`formatTexForMathJax` 的空 `{}` 正则消费前置字符导致相邻 `{}{}` 漏填。
4. **入口 Schema 校验与执行安全边界缺失**（`S-11`、`I-14`）：`validateRule` / `validateTriggerRule` 未拦截非对象 `guards`、非布尔 `enabled`、非字符串 `name`/`group`；用户正则无静态嵌套量词 ReDoS 校验，JS 规则/触发器缺少输入长度截断与连续慢执行熔断保护。

## 2. 目标语义与方案

1. **统一非数学槽守卫（`src/parser/tokenizer.ts`、`src/input/contextBuilder.ts`）**：
   - 从 `src/parser/tokenizer.ts` 导出已有的 `NonMathScopeTracker` 封装函数 `isInsideUnclosedNonMathScope(src)`，作为未闭合非数学槽的唯一真源；
   - `contextBuilder.ts` 将 `isInTextModeSlot` 重构为 `isInNonMathSlot(before, tree, relPos)`：已闭合槽直接检查 `slot.mode !== "math"`，未闭合态直接复用 `isInsideUnclosedNonMathScope(before)`，删除对 `isTextModeCommand` 的手工维护扫描。
2. **完整 AMS 命令真源 + 反斜杠奇偶统一 + `helpers` 贯通**：
   - 补全 `src/input/commandCatalog.ts` 中的标准 AMS / MathJax 4 命令词典（覆盖 `I-01` 全部 30 个缺失长命令及其同族变体）；
   - `extractLatexCommands` 改为匹配 `(\\+)([a-zA-Z]+)` 并仅在反斜杠计数为奇数时提取；
   - `collectRuleHelpers` 过滤 `rule.scope === "text"`；
   - `mathTriggerRunner.ts`、`smartJump.ts`、`smartBackspace.ts` 与 `main.ts` 贯通 `getHelpers: () => this.ruleStore.getCompiled().helpers`（`evaluateTriggerPreview` 亦支持可选 `helpers`）；
   - `defaultRules.ts` 的 `rx-chain-*` 采用 `(^|[^\\])((?:\\\\)*)(?:\\le|≤)=` 风格保证偶数前导反斜杠（零 lookbehind，兼容全平台）；
   - `defaultJsRules.ts` 的 `js-math-delim` 增加 `hasOddBackslashesBefore` 辅助，确保 `a \$$$` 空 `$|$` 正确升级为块级公式。
3. **预览器直接复用 `ruleEngine.ts` 管线（`src/input/ruleCompiler.ts`、`src/input/ruleEngine.ts`、`src/input/previewEvaluator.ts`）**：
   - `ruleCompiler.ts` 导出 `compileValidatedRule`，`ruleEngine.ts` 导出 `evaluateSingleRule`；
   - `previewEvaluator.ts` 删除独立的正则 `re.exec(...)` 与 JS `compileJsCallback` 分支，正则（有 `exampleInput`）与 JS 规则统一走 `compileValidatedRule` + `buildRuleContext` + `evaluateSingleRule`，与真实编辑器 100% 共享全部守卫；
   - 自定义 `rule.preview` 统一走 `toDialectOutput` + `toCanonicalLatex` + `formatTexForMathJax`；
   - `formatTexForMathJax` 的空 `{}` 替换改为线性非重叠扫描器 `fillEmptyBraces`，保证相邻 `{}{}{}` 全量填充 `\square`。
4. **统一入口 Schema 校验 + 静态 ReDoS / JS 慢执行熔断（`src/input/validation.ts`、`src/input/triggerEngine.ts`、`src/input/ruleEngine.ts`、`src/i18n/*`）**：
   - 在 `validation.ts` 抽出共享 `validateCommonRuleFields`（校验 `id`、`type`、`enabled` 为布尔、`name`/`group` 为字符串、`guards` 为纯对象且已知守卫键为布尔、`exampleInput` 为字符串）与 `validateRegexTrigger`（含线性单趟嵌套量词检测 `hasUnsafeRegexQuantifiers`），供 `validateRule` 与 `validateTriggerRule` 共用；
   - 在 `cloneRule` / `cloneTriggerRule` 中规范化 `guards` 字段，确保进入内存的 `guards` 必为纯对象或 `undefined`；
   - 在 `validation.ts` 实现 `runGuardedJsCallback`：对 JS 回调执行输入长度截断（`before` 尾 4096 / `after` 头 1024）与基于 `WeakMap` 的连续慢执行熔断（默认连续 3 次 ≥ 50ms 触发熔断并经 `onJsError` 告警），`ruleEngine.ts` 与 `triggerEngine.ts` 共同复用。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_081~090/PLAN_089.md`
- **修改**：
  - `src/parser/tokenizer.ts`（导出 `isInsideUnclosedNonMathScope`）
  - `src/input/commandCatalog.ts`（补全 AMS 命令表；`extractLatexCommands` 校验反斜杠奇偶）
  - `src/input/contextBuilder.ts`（`isInNonMathSlot` 消费 `Slot.mode !== "math"` 与 `isInsideUnclosedNonMathScope`）
  - `src/input/ruleCompiler.ts`（`collectRuleHelpers` 过滤 `scope === "text"`；导出 `compileValidatedRule`）
  - `src/input/ruleEngine.ts`（导出 `evaluateSingleRule`；JS 执行接入 `runGuardedJsCallback`）
  - `src/input/previewEvaluator.ts`（删除独立正则/JS 执行分支，统一复用 `ruleEngine`、`toCanonicalLatex` 与 `fillEmptyBraces`）
  - `src/input/validation.ts`（共享 Schema 校验、静态 ReDoS 检测、`guards` 规范化与 `runGuardedJsCallback`）
  - `src/input/triggerEngine.ts`（复用共享 Schema/ReDoS 校验与 `runGuardedJsCallback`；`evaluateTriggerPreview` 支持 `helpers`）
  - `src/input/defaultRules.ts`（`rx-chain-*` 偶数反斜杠前导约束）
  - `src/input/defaultJsRules.ts`（`js-math-delim` 转义 `\$` 判定）
  - `src/editor/mathTriggerRunner.ts`、`src/editor/smartJump.ts`、`src/editor/smartBackspace.ts`、`src/main.ts`（贯通 `getHelpers`）
  - `src/settings/ruleEditorFields.ts`（基于规范化 Schema 精简/明确守卫对象使用）
  - `src/i18n/types.ts`、`src/i18n/en.ts`、`src/i18n/zh.ts`（补充 4 条校验与熔断文案）
  - `src/settings/settingAboutAndSpecial.ts`（提交前递增 `BUILD_TAG` 至 `174`）
  - `tests/input/defaultRules.test.ts`、`tests/input/ruleEngine.test.ts`、`tests/input/triggerEngine.test.ts`（补齐 10 项缺陷全量回归与不变量测试）

## 4. 验证方式

1. **自动化门禁**：运行 `node tools/gemini-console/call.mjs verify deploy=true`，确认 `typecheck`、`test`、`lint`（零新增告警）、`build` 与本地测试库部署全绿。
2. **新增单测覆盖**：
   - 30 个缺失 AMS 命令逐字符输入零拆断、零误触回归；
   - `\href` / `\label` / `\textcolor` 闭合与未闭合态输入 `/` / `_` 零误触；
   - `\\le=` / `\\le>` / `\\leftarrow>` 与 `a \$$$` 升级回归；
   - 预览-执行一致性不变量测试（全量内置正则规则 + `xbfy` / `\pw2` + `{}{}{}` + Unicode `rule.preview`）；
   - 畸形导入 JSON 与 ReDoS 正则 `(a+)+b` 拦截测试、JS 慢执行熔断与输入截断测试、`collectRuleHelpers` 过滤与 `mathTriggerRunner` 注入测试。
3. **真机 CDP 验证**：通过 `tools/gemini-console/call.mjs` 执行 `obs_reload` + `obs_run` 冒烟/回归及真机逐字符输入 `\rightsquigarrow`、`\divideontimes`、`\href{https://a.b}{x}`，验证控制台零报错后执行 `obs_clean`。

## 5. 回退方案

本批改动全部集中于纯输入层、触发器上下文接线与对应单测，无外部存储格式破坏性迁移；若发现回归，可直接 `git revert` 对应提交恢复至 `173_pl_88` 基线。
