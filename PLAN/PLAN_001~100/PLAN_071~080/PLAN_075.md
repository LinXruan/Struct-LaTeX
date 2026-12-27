# PLAN 75 — 输入引擎与触发器层（`src/input/`）极端环境与模糊测试

日期：2026-12-22

## 1. 需求与根因

- **背景**：`PLAN 72` 已完成 `src/parser/` 与 `src/visual/` 层的模糊测试与不变量验证；由于 `pl_73`、`pl_74` 未按原 `HANDOVER.md` 推进（分别完成了统一输入管线重构与文档/QQ群更新），本轮从 `PLAN 75` 衔接 `HANDOVER.md` 路线，开展 `src/input/` 层的极端环境与模糊测试。
- **目标**：通过确定性固定种子（Mulberry32）大规模验证输入规则引擎、触发器引擎、上下文构建、方言转换、规则校验编译与快捷键规范化在极端/畸形输入下的稳定性、边界安全、幂等性与异常隔离，并修复暴露出的真实缺陷（如有）。

## 2. 目标语义与方案

1. **新增 `tests/input/inputFuzzInvariants.test.ts`**（全局唯一文件名，规避 `scripts/run-tests.mjs` 的 `basename` 碰撞），复用 `tests/helpers/fuzzGenerator.ts`：
   - **模板展开安全**：`expandTemplate` 与 `expandRegexTemplate` 在多 `$0`、反斜杠转义、`$1..$99`、中文与代理对组合下 `cursorOffset` 合法且零崩溃。
   - **上下文与护栏边界**：`buildRuleContext` / `slicesBackslashToken` 在空文本、行首/行尾、多重反斜杠、嵌套/未闭合 `\text{`、`\begin{`/`\end{`、表格 `|`、引用块 `>`、中文/全角符号混排下零崩溃且状态判定准确。
   - **方言转换不变量**：`convertOutputDialect` 与 `convertSourceForMathJaxRender` 在 `latex`/`unicode`/`raw` 三方言下满足零崩溃、光标不越界、不破坏 `\text{}` / `\left` / `\right` / `\begin` / `\end`、不劈裂 UTF-16 代理对、单方言幂等。
   - **默认规则与多步连续输入漫步**：默认中英文规则零 `compileErrors`；在极端语料与 `math`/`text`/`inCode`/`inTextMode`/`inEnvName`/`inCommandTyping` 模式下验证护栏隔离与 action 边界合法；执行多组多步随机键入+规则触发+方言切换模拟，验证零崩溃、零越界。
   - **异常规则与触发器隔离**：覆盖非法正则/flags、重复 ID、畸形对象、运行时抛错或返回 `NaN`/`Infinity`/负值/超大值的 JS 规则与触发器，验证被安全拦截与 clamp；覆盖 `resolvePureStructuralJumpWithTrigger` / `resolvePureStructuralDeleteWithTrigger` 与 `keybindUtils` 畸形输入幂等性。
2. **缺陷修复与文档交接**：
   - 如测试暴露出 `src/input/` 真实缺陷，按「最小根因修复 + 定向回归用例」原则修复，并递增 `BUILD_TAG` 至 `"162"`。
   - 同步更新 `HANDOVER.md`，记录实际编号（`pl_73`/`pl_74` 偏差说明 + `pl_75` 完成情况）并清晰切分下一站任务（`PLAN 76`：CM6 集成层多步状态与撤销栈不变量测试；`PLAN 77`：Obsidian 真机 CDP 回归剧本库）。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_071~080/PLAN_075.md`：本计划文档。
- `tests/input/inputFuzzInvariants.test.ts`：输入引擎与触发器层模糊测试与不变量验证。

### 修改
- `src/input/ruleEngine.ts`：修复 `passesContextGuards` 中 `scope === "math"` 遗漏 `ctx.inCode` 守卫的缺陷，与 `triggerEngine.ts` 对称。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"162"`。
- `HANDOVER.md`：同步实际提交与 PLAN 编号进度，切分 `PLAN 76` / `PLAN 77` 交接路线。

## 4. 验证方式

1. 运行 `node tools/gemini-console/call.mjs verify deploy=true`，确认 `typecheck`、`test`、`lint`（零新增告警）、`build` 与测试库部署全绿。
2. 若改动 `src/`，通过 `obs_reload` + `obs_run` 执行真机冒烟验证，确认控制台零报错。

## 5. 回退方案

- 删除 `tests/input/inputFuzzInvariants.test.ts` 与本轮对 `src/input/` 的改动（如有），恢复 `BUILD_TAG` 与 `HANDOVER.md` 即可。
