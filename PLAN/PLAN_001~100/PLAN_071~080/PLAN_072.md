# PLAN 72 — Parser 与 Visual 层随机模糊测试（Fuzzing）与核心不变量验证

日期：2026-12-22

## 1. 需求与根因

- **需求**：项目已积累大量结构化解析、删除、跳转、自动伸缩与所见即所得可视化编辑逻辑，但现有 23 个单测以人工构造的已知用例为主，缺少大规模组合、残缺语法与多步交互序列的自动化覆盖。作为「稳定性与极端输入环境攻坚」第一阶段，需先在零 DOM 依赖的 `src/parser/` 与 `src/visual/` 层建立可复现（固定种子）的随机模糊测试与不变量断言，自动暴露潜在崩溃、越界、死循环与结构破坏问题，并修复所发现的真实缺陷。
- **设计约束**：
  - 所有随机用例使用确定性 PRNG 固定种子，保证任何失败均可 100% 稳定复现；
  - 单测总耗时控制在数秒内，避免拖慢日常 `npm test`；
  - 单文件 ≤300 行，共享生成器独立抽离为测试辅助模块；
  - 若发现 `src/` 缺陷，按「最小根因修复 + 回归用例固化」原则处理，不打局部补丁。

## 2. 目标语义与方案

1. **确定性极端公式生成器（`tests/helpers/fuzzGenerator.ts`）**：
   - 提供确定性 PRNG（Mulberry32）与多策略公式生成器：
     - 递归语法片段：命令（`\frac`、`\sqrt`、`\textcolor`、`\color`、`\text`）、定界符（`(...)`、`[...]`、`|...|`、`\|...\|`、`∥...∥`、`\left...\right`、`\bigl...\bigr`）、环境（`aligned`、`pmatrix`、`cases`、`array`）、上下标（带花括号/无花括号）、撇号 `'`、后缀修饰（`\limits`、`\nolimits`）、`\middle|`、对齐符 `&` / `\\`；
     - 极端/残缺变异：随机截断、随机删除/插入危险裸字符（`{`、`}`、`\`、`_`、`^`、`&`、`%`、`#`、`$`、`~`）、未闭合定界符、空白/换行混排、中英文混排、空公式与纯空白。
2. **Parser 层模糊测试与不变量（`tests/parser/fuzzInvariants.test.ts`）**：
   - AST 结构不变量（覆盖 `parseAmbiguousBars: true / false`）：节点坐标边界合法、Slot 坐标单调、`id` 唯一、无 `parent`/`host`/`dependents` 环；
   - `collectJumpSegments` 与 `resolveStructuralJump`（四方向模式）：严格单调、绝不越界、严格推进、有限步必终止（零死循环）；
   - `resolveStructuralDelete`、`resolveForwardStructuralDelete` 与多步随机编辑序列（插入/退格/前删/自动伸缩交替执行）：绝不抛异常、删区合法、从末尾连续退格必能有限步清空；
   - `resolveAutoDelimSizing` 与 `collectRainbowBracketSpans`：返回区间严格升序且不重叠，光标映射不越界。
3. **Visual 层模糊测试与不变量（`tests/visual/fuzzInvariants.test.ts`）**：
   - `collectCaretStops`、`findCaretStopIndex` 与 `resolveVisualJumpTarget`：至少 1 个停靠点、偏移合法、跳转严格推进且有限步终止；
   - `buildAnnotatedRenderTex`：任意畸形输入绝不抛异常，返回有效结果；
   - `planBracelessScriptNormalization`：编辑区间严格升序不重叠、光标映射不越界、执行后幂等；
   - `resolveStructuralSelection`、`resolveSelectionDeleteSpan`、`resolveSelectionReplaceSpan`、`extractSelectionLatex`：任意 `(anchor, head)` 组合不抛异常且返回合法区间。
4. **缺陷修复与交接**：
   - 运行模糊测试并逐一排查暴露出的真实 Bug（如有则修复 `src/` 并补充定向回归用例，递增 `BUILD_TAG`）；
   - 在仓库根目录输出 `HANDOVER.md`，记录本轮进度、已修问题与后续分阶段排查计划（`PLAN_73`+）。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_071~080/PLAN_072.md`：本计划文档。
- `tests/helpers/fuzzGenerator.ts`：确定性 PRNG 与极端/畸形 LaTeX 公式生成器。
- `tests/parser/parserFuzzInvariants.test.ts`：Parser 层模糊测试与核心不变量验证。
- `tests/visual/visualFuzzInvariants.test.ts`：Visual 层模糊测试与核心不变量验证。
- `HANDOVER.md`：跨对话交接文档（供下一轮攻坚直接衔接）。

### 修改
- `src/visual/bracelessNormalizer.ts`：修复模糊测试暴露出的嵌套无花括号上下标单次归一化遗漏缺陷（如 `x_\frac{a_1}{b^2}`）；将外层命令型无花括号上下标改为头尾边界插入 `{` / `}` 并递归处理子节点，实现真正单遍幂等归一化与精准光标映射。
- `tests/visual/caretModel.test.ts`：补充嵌套无花括号上下标单遍归一化与光标映射回归用例。
- `src/settings/settingAboutAndSpecial.ts`：递增 `BUILD_TAG` 至 `"159"`。

## 4. 验证方式

1. 运行 `npm run typecheck`、`npm test`、`npm run lint`、`npm run build` 全部通过且无新增 lint 告警。
2. 确认模糊测试覆盖数百个随机与畸形样本且总测试耗时保持在可接受范围（秒级）。

## 5. 回退方案

- 若需回退，删除 `tests/helpers/fuzzGenerator.ts`、`tests/parser/fuzzInvariants.test.ts`、`tests/visual/fuzzInvariants.test.ts`、`HANDOVER.md` 及本轮对 `src/` 的任何改动（若有），恢复 `BUILD_TAG` 即可。
