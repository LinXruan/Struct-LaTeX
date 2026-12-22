# BUG 批次 5 — 可视化模型与国际化纯层（7 项）

- 依赖：建议在批次 1–2 之后执行（`src/visual/` 依赖 `src/parser/` 的 AST 与槽定义）
- 涉及文件：`src/visual/renderTexBuilder.ts`、`src/visual/caretModel.ts`、`src/visual/selectionModel.ts`、`src/visual/selectionOps.ts`、`src/i18n/index.ts`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，补充 `tests/visual/` 与 i18n 单测；真机 MathJax 4 验证 `a_&b` / `\begin{cases} a_&c \end{cases}` 不再报 `Misplaced &`
- 注意：先落盘 `PLAN/PLAN_<n>.md`；原 `3.1`（误报）、`3.2`（符合设计）、`3.8`（模型必然）均已剔除，请勿修改；完成本批即收口 Section 3（7/7）

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 3.3 | 中 | 附着在无 marker 宿主上的上下标产生不存在的 `hostMarker` |
| 3.4 | 中 | 无花括号上下标的 `&` 未做 TeX 转义 |
| 3.7 | 低 | `findUnsafeVisualCommand` 扫描 text/raw slot 内部对象导致误回退源码 |
| 3.5 | 中 | 无花括号命令上下标带尾随空格时，左右跳转不对称且跳过 stop |
| 3.6 | 中 | 前导不可见修饰符被选择模型丢弃，公式级 Select All/复制遗漏命令 |
| 3.10 | 低 | `extractSelectionLatex` 仅裁剪空格/Tab，复制会残留换行 |
| 3.9 | 低 | i18n `t()` 的字符串替换把变量值中的 `$` 当作替换模式且可二次插值 |

---

### [3.3] [中] 附着在无 marker 宿主上的上下标产生不存在的 `hostMarker`
- 位置：`src/visual/caretModel.ts:61-66,228-300`；渲染分支 `src/visual/renderTexBuilder.ts:276-290`
- 触发场景：`\begin{cases} a & ^2 \end{cases}`、`\color{red}^2`、`a \\ ^2`、`\left( a \middle| ^2 \right)`、`\displaystyle^2`。
- 问题分析：Builder 把 `&`、`\\`、`\middle|`、`\color{...}` 等当作前一个对象，后续 `^2` 的 `host` 指向它们。`caretModel` 写入 `mjx-sl-id-N` 到 `leftMarkers`/`hostMarker`，但渲染器不对 env 分隔符、`isMiddleDelimWord`、`isInvisibleModifier` 输出该 class，几何映射找不到宿主框。
- 验证结论：**已复现（Node）**。5 例全部产生渲染 TeX 中不存在的 `mjx-sl-id-*` 引用。

### [3.4] [中] 无花括号上下标的 `&` 未做 TeX 转义
- 位置：`src/visual/renderTexBuilder.ts:123-128,296-302`
- 触发场景：`a_&b` 或 `\begin{cases} a_&c \end{cases}`。
- 问题分析：`isSafeSingleScriptBody` 将 `&` 列为不安全，但 `renderSingleScriptBody` 依赖的 `DANGEROUS_BARE_ATOMS` 不含 `&`，输出裸 `&`（对比原子分支 `:309` 已处理 `&`）。
- 验证结论：**已复现（Node + 真机 MathJax 4）**。两例均输出 `_{\class{...}{&}}`，MathJax 均报 `Misplaced &`。

### [3.7] [低] `findUnsafeVisualCommand` 扫描 text/raw slot 内部对象导致误回退源码
- 位置：`src/visual/renderTexBuilder.ts:134-141`
- 触发场景：`\text{\def}`、`\frac{\text{\over}}{x}`、`\label{\def}`。
- 问题分析：`findUnsafeVisualCommand` 无差别扫描 `tree.allObjects`，将 text/raw 槽内的字面量 `\def`/`\over` 误判为不安全宏。
- 验证结论：**已复现（Node）**。三例 `canRenderVisualTree` 均返回 `false`。

### [3.5] [中] 无花括号命令上下标带尾随空格时，左右跳转不对称且跳过 stop
- 位置：`src/visual/caretModel.ts:259-268,339-357`
- 触发场景：`x_\frac{1}{2} + y`（`\frac` 后有一个空格）。
- 问题分析：外层 script 的 `slot.bodyTo === coreTo === 13` 使闭括号 jump segment 因零长度被丢弃，`obj.to = 14` 的尾随空白区间无 segment，导致正向跳过 14、反向跳过 13，左右键无法互逆。
- 验证结论：**已复现（Node）**。`stops=[0,1,2,8,9,11,12,13,14,16,17]`，`fwd=[1,2,8,9,11,12,13,16,17]`（跳 14），`bwd=[16,14,12,11,9,8,2,1,0]`（跳 13）。

### [3.6] [中] 前导不可见修饰符被选择模型丢弃，公式级 Select All/复制遗漏命令
- 位置：`src/visual/selectionModel.ts:67-88,127-137,229-233`
- 触发场景：`\color{blue} x+y`、`\displaystyle x+y`、`\color{red}`。
- 问题分析：`buildMathUnits` 在 `units.length === 0` 时直接跳过 `isInvisibleModifier(obj)`，root 可选范围丢失前导颜色/样式命令；仅有 `\color{red}` 时 `getFormulaSelectableSpan()` 返回 `null`。
- 验证结论：**已复现（Node）**。前两例可选范围均为 `"x+y"`；`\color{red}` 返回 `span: null`、`selectAll: document`。

### [3.10] [低] `extractSelectionLatex` 仅裁剪空格/Tab，复制会残留换行
- 位置：`src/visual/selectionOps.ts:86-93`
- 触发场景：多行矩阵 `\begin{pmatrix}\n a\n & b\n\end{pmatrix}` 中选中 `a` 并复制。
- 问题分析：Math 模式下 `obj.to` 吸收了尾随换行，第 93 行仅 `raw.replace(/[ \t]+$/, "")`，残留 `\r`/`\n`。
- 验证结论：**已复现（Node）**。选中 `"a"` 实际提取 `"a\n"`。

### [3.9] [低] i18n `t()` 的字符串替换把变量值中的 `$` 当作替换模式且可二次插值
- 位置：`src/i18n/index.ts:32-39`
- 触发场景：`t("preview.regexMismatch", { sample: "$&" })`、`{ sample: "$'" }`、`t("trigger.preview.matched", { sample: "{count}", count: 99 })`。
- 问题分析：`text.replace(new RegExp(...), String(v))` 解析 `$&`/`$'` 特殊替换符，且逐变量循环允许先替换的变量值被后续变量二次插值。应改为单次替换并用函数返回 `() => String(v)`。
- 验证结论：**已复现（Node）**。实测分别输出 `示例 "{sample}" 未匹配当前正则`、`示例 "" 未匹配当前正则" 未匹配当前正则`、`示例 "99" 命中：删除末尾 99 个字符并触发`。
