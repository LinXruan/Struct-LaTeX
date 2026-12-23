# BUG 6 — 可视化纯模型大重构：单一视觉投影层（IR）与结构选区

- **所属阶段**：Phase 5 — 可视化纯模型层（零 Obsidian/DOM 依赖）
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：11 项（**High 1** / **Medium 7** / **Low 3**：`VM-01`、`VM-02`、`VM-03`、`VM-04`、`VM-05`、`VM-06`、`VM-07`、`VM-08`、`VM-10`、`VM-11`、`VM-12`）
- **前置依赖**：[BUG_2.md](BUG_2.md)（`Slot.mode: SlotMode` 与 `*` 命令签名）
- **解除阻塞**：从数学模型上根除“渲染 TeX / 光标停靠点 / 选区高亮”三层口径漂移，并把 3 个超过 300 行的核心文件瘦身达标，为 Phase 6 的 CM6 集成重构（[BUG_7.md](BUG_7.md) ~ [BUG_9.md](BUG_9.md)）提供绝对一致的纯模型不变量。
- **改动影响域**：`src/visual/*` 全层重构；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么这里必须大重构而不是打补丁
`src/visual/` 爆发 11 个 Bug（且 `renderTexBuilder.ts` 384 行、`caretModel.ts` 313 行、`selectionOps.ts` 330 行全部突破 300 行红线），核心原因只有一句话：**对同一棵 `MathTree`，三个消费者各自重写了一遍“树 → 视觉元素”的映射逻辑**：
- `renderTexBuilder` 忘了在文本槽识别 `isInvisibleModifier`（`VM-04`），又在非分隔符槽忘了判“全不可见修饰符需占位符”（`VM-05`），又在 `\left...\right` 外盲目透传 `\middle|`（`VM-06`）；
- `caretModel` 在文本槽用 `?? objectMarker(id)` 给 `\color{red}` 造了幽灵停靠点（`VM-04`），又给末尾 `\middle|` 造了无 marker 停靠点（`VM-06`）；
- `bracelessNormalizer` 与 `renderTexBuilder` 各自校验安全/不完整命令，遇到 `WordObject.text === "_\\over"` / `"_\\middle|"` / `"_\\not"` 时漏拆角标前缀导致双双漏检（`VM-03`）；
- `selectionModel` 用闭区间 `[bodyFrom, bodyTo]` 处理无定界符角标（`bodyTo === closeTo`），把外侧右边界误吸进子槽（`VM-02`）。

### 核心极简重构设计（单一视觉投影层 IR）
1. **建立单点 Token/脚本安全分类器（收口 `bracelessNormalizer.ts` 与 `renderTexBuilder.ts`）**：
   - 统一封装 `inspectScriptOrToken(obj, source)`：无论普通命令还是无花括号角标（`_x`、`_\over`、`^\middle|`、`_\not`），先拆解出纯 `bodyText`，再经**同一份** `UNSAFE_BLOCK_COMMANDS` 与 `INCOMPLETE_PREFIX_COMMANDS`（补入 `\middle|`、`\not`，并显式包含不安全宏拒绝）判定安全性与完整性；
   - **删除**两处各自重复的判定逻辑，一次性根除 `VM-03`。
2. **引入单一视觉投影层 `planVisualSlot`（重构升级 `visualTreeModel.ts` 或拆出极简 `visualProjection.ts`）**：
   - 输入 `(slotOrList, mode, ctx: { inEnv, inLeftRight })`，输出结构极简的规范视觉条目序列（`VisualSlotPlan`）：
     - **文本槽（`mode === "text"`）**：先合并 `\r\n` 为单个空白段（`VM-12`）；透明跳过 `isInvisibleModifier`（如 `\color{red}` 保留在输出流但不包 `\class{...}{...}`、不产生幽灵光标/选区 marker，彻底消灭 `VM-04`）；区分已转义控制符号 `WordObject`（`\%`/`\$`/`\&`/`\_`/`\#`/`\ `/`\,`/`\\` 直接透传）与裸 `AtomObject`（安全转义）（`VM-01`）；文本模式下的 Unicode 数学定界符与不兼容数学结构做文本安全降级，绝不误发数学命令（`VM-10`）。
     - **数学槽/分隔单元（`mode === "math"`）**：无论是否含 `&`/`\\`，**统一**走“可见性判定”——只要某单元/槽位不含任何可见对象（全空或仅含不可见修饰符，末尾 `\hline`/`\hdashline` 除外），一律产出规范 `placeholder` 条目（彻底消灭 `VM-05`）。
     - **上下文感知 `\middle|`**：携带 `inLeftRight` 布尔上下文；`\middle|` 仅在 `\left...\right` 内作为有效定界符发射，且不产生无左/右 marker 的悬空停靠点；在 `\left...\right` 外统一降级为 `raw` 安全字面量，不炸 MathJax（彻底消灭 `VM-06`）。
     - **`\class` 哨兵命名空间隔离**：渲染层对 `node.name === "\\class"` 的 `raw` 类名槽清洗/改写以 `mjx-sl-` 开头的用户类名令牌（仅作用于 MathJax 渲染字符串，不动源码），彻底杜绝与内部测量哨兵碰撞（`VM-11`）。
   - **薄消费者瘦身**：`renderTexBuilder.ts`、`caretModel.ts`、`selectionOps.ts` 全部改为消费 `VisualSlotPlan`（删除三份重复的文本槽/空槽/分隔符/修饰符分支），**三文件均降至 ≤260 行**。
3. **修复结构容器边界与选区命令（`selectionModel.ts`、`selectionCommands.ts`）**：
   - `findContainerPath` 修正无闭合定界符槽位（`slot.bodyTo === slot.closeTo`，如 `x_\frac{1}{2}`）的包含条件为半开区间 `[slot.bodyFrom, slot.bodyTo)`（或要求严格位于内部），右边界 `relPos === slot.bodyTo` 不再误下钻进角标子槽（`VM-02`）；
   - `selectionCommands.ts` 禁止返回 `isSeparator === true` 的 `&`/`\\` 单元（全空单元格直接返回 `null` 不跨格误选，`VM-07`）；数字串扩选检查数学模式空白间隙 `prev.coreTo < prev.to`（不再跨空格/换行合并 `12 34`，`VM-08`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| 统一 `inspectScriptOrToken` 安全/完整性分类器 | `VM-03` |
| 单一视觉投影层 `VisualSlotPlan`（三层共源） | `VM-01`、`VM-04`、`VM-05`、`VM-06`、`VM-10`、`VM-12` |
| `\class` 渲染期 `mjx-sl-` 哨兵命名空间隔离 | `VM-11` |
| 无定界符槽半开边界 + 分隔符/空白间隙选区约束 | `VM-02`、`VM-07`、`VM-08` |

---

## 二、涉及文件清单

- **新增（如需要保持 ≤300 行）**：`src/visual/visualProjection.ts`（或直接整合进瘦身后的 `visualTreeModel.ts`）
- **核心重构（含拆瘦 ≤300 行）**：
  - [src/visual/visualTreeModel.ts](../src/visual/visualTreeModel.ts)
  - [src/visual/bracelessNormalizer.ts](../src/visual/bracelessNormalizer.ts)
  - [src/visual/renderTexBuilder.ts](../src/visual/renderTexBuilder.ts)（目标 384 → ≤260 行）
  - [src/visual/caretModel.ts](../src/visual/caretModel.ts)（目标 313 → ≤250 行）
  - [src/visual/selectionOps.ts](../src/visual/selectionOps.ts)（目标 330 → ≤250 行）
  - [src/visual/selectionModel.ts](../src/visual/selectionModel.ts)
  - [src/visual/selectionCommands.ts](../src/visual/selectionCommands.ts)
- **测试目录**：`tests/visual/`、`tests/helpers/fuzzGenerator.ts`

---

## 三、涵盖缺陷全量明细（11 项）

### VM-01｜High｜Confirmed｜`\text{...}` 内已转义 LaTeX 控制符号被二次转义，渲染出多余反斜杠
- **位置**：[src/visual/renderTexBuilder.ts:190-207](../src/visual/renderTexBuilder.ts#L190-L207)
- **复现输入**：`\text{50\%}`、`\text{\$5}`、`\text{a \& b}`、`\text{foo\_bar}`、`\text{\#1}`、`\text{a\ b}`、`\text{a\,b}`、`\text{a \\ b}`。
- **根因**：`renderTextSlotBody` 对所有非 `bracket` 子节点无区分调用 `escapeLatexLiteralText`，把已转义 `WordObject` 二次转义。
- **影响**：文本槽内日常转义符号全部多出字面反斜杠。

### VM-02｜Medium（原 High）｜Confirmed（REAL_EDGE）｜`findContainerPath` 在无花括号命令角标右边界误判光标仍在槽位内部
- **位置**：[src/visual/selectionModel.ts:160-188](../src/visual/selectionModel.ts#L160-L188)
- **复现输入**：`x_\frac{1}{2}+y` 在 `relPos = 13` 处扩选/全选/双击。
- **根因**：无花括号命令角标 `slot.bodyTo === slot.closeTo === bracket.coreTo`，闭区间判断把外侧右边界误吸进子槽。
- **影响**：在规范化前或直调模型时选区扩选/方向选区/全选严重错乱。

### VM-03｜Medium｜Confirmed｜无花括号角标绕过 `UNSAFE_BLOCK_COMMANDS` 与 `isIncompleteCommandWord` 校验（另漏裸 `\not`）
- **位置**：[src/visual/renderTexBuilder.ts:124-150,278-290,313-324](../src/visual/renderTexBuilder.ts#L124-L150)、[src/visual/bracelessNormalizer.ts:30-67](../src/visual/bracelessNormalizer.ts#L30-L67)
- **复现输入**：`x_\over`、`x_\def`、`x_\choose`、`x_\middle|`、`x_\not`、`f'^\over`、`a + \not`。
- **根因**：未拆解角标前缀 `WordObject.text`，且 `INCOMPLETE_PREFIX_COMMANDS` 漏收 `\middle|` 与 `\not`、未排除不安全宏。
- **影响**：绕过安全宏拦截并生成非法角标破坏 MathJax 渲染。

### VM-04｜Medium｜Confirmed｜`\text{...}` 内的 `\color{red}` 被 `\class{...}{...}` 隔离导致着色失效，且三层 marker 不一致
- **位置**：[src/visual/renderTexBuilder.ts:199-200](../src/visual/renderTexBuilder.ts#L199-L200)、[src/visual/caretModel.ts:105-108](../src/visual/caretModel.ts#L105-L108)、[src/visual/selectionOps.ts:102](../src/visual/selectionOps.ts#L102)
- **复现输入**：`\text{\color{red}hi}`。
- **根因**：渲染层把 `\color{red}` 关进独立组，光标层造零宽幽灵停靠点，选区层则直接跳过，三层互不自洽。
- **影响**：着色失效且光标与选区模型自相矛盾。

### VM-05｜Medium｜Confirmed｜非分隔符路径下仅含不可见修饰符的槽位/公式不渲染占位符，光标退化到公式中心
- **位置**：[src/visual/renderTexBuilder.ts:358-375](../src/visual/renderTexBuilder.ts#L358-L375)、[src/visual/caretModel.ts:178-221](../src/visual/caretModel.ts#L178-L221)
- **复现输入**：`\frac{\color{red}}{b}`、`\frac{\displaystyle}{b}`、`x_{\color{red}}`、`\color{red}`、`\begin{aligned}\hline\end{aligned}`。
- **根因**：无 `&`/`\\` 路径只判 `objects.length === 0`，未检查是否全为不可见修饰符。
- **影响**：槽位坍缩不可见且光标落回整个结构中心。

### VM-06｜Medium｜Confirmed｜`\middle|` 在 `\left...\right` 外透传导致报错回退；在 `\right` 前产生无 marker 光标停靠点
- **位置**：[src/visual/renderTexBuilder.ts:305-307](../src/visual/renderTexBuilder.ts#L305-L307)、[src/visual/caretModel.ts:223-232](../src/visual/caretModel.ts#L223-L232)
- **复现输入**：`a \middle| b`、`\left( a \middle| \right)`、`\left( a \middle| \middle| b \right)`。
- **根因**：未校验是否处于 `\left...\right` 内即无条件透传；停靠点在紧邻 `\right` 时无左右 marker。
- **影响**：孤立 `\middle|` 触发回退源码；末尾 `\middle|` 光标跳回公式正中。

### VM-07｜Medium｜Confirmed｜双击/长按全空矩阵单元格直接选中结构分隔符 `&` / `\\`
- **位置**：[src/visual/selectionCommands.ts:213-218](../src/visual/selectionCommands.ts#L213-L218)
- **复现输入**：`\begin{bmatrix} & \\ \end{bmatrix}` 或 `\begin{bmatrix} a &  & b \end{bmatrix}` 双击空单元格。
- **根因**：空单元格相邻均为分隔符时直接返回 `&`/`\\` 或跨格误选。
- **影响**：后续删除/覆盖直接删掉 `&` 或 `\\`，破坏矩阵结构。

### VM-08｜Medium｜Confirmed｜数学模式双击/长按数字串未检查空白间隙，跨空格/换行合并选中
- **位置**：[src/visual/selectionCommands.ts:65-68,225-228](../src/visual/selectionCommands.ts#L65-L68)
- **复现输入**：`12 34`、`1\n2`。
- **根因**：`isDigitUnit` 忽略前对象已吸收的尾随空白（`coreTo < to`）。
- **影响**：双击 `1` 跨空格选中整段 `12 34`。

### VM-10｜Low｜Likely｜`\text{...}` 内的 Unicode 数学定界符及数学命令直接输出到文本模式
- **位置**：[src/visual/renderTexBuilder.ts:116-122,199-200](../src/visual/renderTexBuilder.ts#L116-L122)
- **复现输入**：`\text{⟨a⟩}`、`\text{⌊a⌋}`、`\text{\frac{1}{2}}`、`\text{\left(a\right)}`、`\text{\begin{cases}a & b\end{cases}}`。
- **根因**：文本槽内仍把 Unicode 定界符与数学结构原样按数学模式输出。
- **影响**：触发 MathJax 错误节点回退源码或渲染异常。

### VM-11｜Low｜Confirmed｜`raw` 槽位（如 `\class{mjx-sl-id-N}{...}`）未隔离内部哨兵 CSS 类名
- **位置**：[src/visual/renderTexBuilder.ts:259-262](../src/visual/renderTexBuilder.ts#L259-L262)、[src/editor/visual/geometryMap.ts:68-77,126-161](../src/editor/visual/geometryMap.ts#L68-L77)
- **复现输入**：`\class{mjx-sl-o mjx-sl-id-3}{a} + b`。
- **根因**：用户 `\class` 原始槽与内部测量哨兵共用 `mjx-sl-*` 命名空间。
- **影响**：bounding box 错误合并导致光标与选区框错位。

### VM-12｜Low｜Confirmed｜`collectTextSlotSegments` 将 `\text{...}` 内的 `\r\n` 拆为两个独立空格片段
- **位置**：[src/visual/visualTreeModel.ts:172-194](../src/visual/visualTreeModel.ts#L172-L194)
- **复现输入**：`\text{a\r\nb}`。
- **根因**：`pushSpaces` 按单 code unit 步进，拆分 `\r\n`。
- **影响**：直调纯模型产生双空格与 `\r`/`\n` 中间停靠点。

---

## 四、不变量与验收清单

1. **升级 Fuzz 结构不变量门禁（`tests/helpers/fuzzGenerator.ts` + `tests/visual/visualFuzzInvariants.test.ts`）**：
   - 将本批全部 11 类边缘语法纳入模糊生成器；
   - 新增**硬性三层一致性不变量**：对任意渲染 `ok: true` 的随机公式，`collectCaretStops` 引用的每一个 `leftMarkers` / `hostMarker` / `rightMarker` / `placeholderMarker`，以及 `collectSelectedVisualRuns` 引用的每一个 marker，**必须真实存在于 `buildAnnotatedRenderTex` 输出字符串中**；
   - 新增选区命令不变量：`resolveObjectSelectionAtOffset` / `stepStructuralSelection` / `resolveShiftHomeEnd` / `resolveVisualSelectAll` 永不选中 `&`/`\\` 分隔符、永不越界。
2. **文件规模核查**：`renderTexBuilder.ts`、`caretModel.ts`、`selectionOps.ts` 全部瘦身至 ≤300 行。
3. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 可视化模式实测 `$\text{50\% 与 \$5}$`、`$\text{\color{red}hi}$`、`$\frac{\color{red}}{b}$`、`$\left(a\middle|\right)$` 与双击矩阵空格/`12 34`。
