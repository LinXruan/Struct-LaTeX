# BUG 2 — 解析层大重构：统一 `SlotMode`、词法语法与线性迭代引擎

- **所属阶段**：Phase 2 — 纯解析层地基（零 Obsidian/DOM 依赖）
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：9 项（**High 1** / **Medium 6** / **Low 2**：`P-01`、`P-02`、`P-03`、`P-04`、`P-05`、`P-06`、`P-07`、`P-08`〔合并原 `VM-09`〕、`P-09`）
- **前置依赖**：[BUG_1.md](BUG_1.md)
- **解除阻塞**：一次性定型全仓唯一的 `MathTree` / `Slot.mode` 语义契约与无栈溢出线性引擎，直接消除上游根因，为 [BUG_3.md](BUG_3.md)（编辑器核心）、[BUG_4.md](BUG_4.md)（输入引擎 `I-02`）与 [BUG_6.md](BUG_6.md)（可视化投影层）铺平地基。
- **改动影响域**：`src/parser/*` 及全部 `Slot` 消费方的机械迁移（删 `slot.textMode`/`slot.raw` → 统一 `slot.mode`）；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么拒绝逐项打补丁
解析层的 9 个 Bug 暴露出 4 处本应合一的设计分裂：
1. **双可选布尔破坏 `SlotMode` 单一真源**（`P-05` 并波及 `I-02`）：`types.ts` 明明已定义 `SlotMode = "math" | "text" | "raw"`，`Slot` 接口却存了 `textMode?: boolean` 与 `raw?: boolean` 两个可选字段；构建期又没有把父级 `"text"` 向下传递，导致消费层处处漏判 `raw` 或丢掉继承的 `textMode`。
2. **词法与命令表未声明完整 LaTeX 元数据**（`P-02`、`P-03`、`P-07`、`P-08`、`P-09`）：缺少 `%` 行注释词法模型、命令签名缺 `*` 变体声明、环境头表错位、`readControlSequence` 未共用统一码点步进 helper。
3. **无界互相递归 + 线性回扫失配栈**（`P-01`、`P-04`）：`matcher` / `builder` / `bracketBuilders` / `jumpResolver` / `rainbowResolver` 均为互相递归，2000 层即爆 V8 栈；`matcher` 遇到失配闭界从栈顶扫到底退化为 `O(N^2)`。
4. **高结构判定重复分叉**（`P-06`）：`autoDelimResolver` 只在 `BracketObject(subtype="cmd")` 上查 `TALL_CMD_BRACKETS`，忽略无花括号高命令 `WordObject` 与尺寸定界符。

### 核心极简重构设计
1. **将 `Slot` 彻底收敛为单字段 `mode: SlotMode`（删除 `textMode?` 与 `raw?`）**：
   - `Slot` 改为必选 `mode: SlotMode`（`"math" | "text" | "raw"`），提供极简谓词 `isMathSlot(slot)` / `isTextSlot(slot)` / `isRawSlot(slot)`；
   - `resolveChildSlotMode(parentMode, declaredMode)`: 若 `declaredMode === "raw"` 返回 `"raw"`；否则若 `parentMode === "text"` 或 `declaredMode === "text"` 返回 `"text"`；否则 `"math"`。
   - **全仓机械清理**：同步删除 `slot.textMode` / `slot.raw` 所有引用（`deleteResolver`、`autoDelimResolver`、`contextBuilder`、`src/visual/*`），不留兼容属性！此举直接从类型系统消灭 `P-05` 并为 `I-02` 提供唯一入口。
2. **统一词法模型（码点步进 + `%` 注释 trivia）**：
   - 在 `tokenizer.ts` 统一使用码点步进 helper（涵盖 `readControlSequence` 与 CRLF 合并，彻底根除 `P-02`）；
   - 新增 `%` 行注释处理（未转义 `%` 到行尾 `\n` 之前作为 `comment` trivia token）：在数学模式吸收为类似空白的不可配对 trivia（绝不参与括号/`|`/`\left`/`\end` 匹配），`\text{}` 内仍按文本字符处理，`\%` 继续由控制序列读取。同步验证 `deleteResolver` / `jumpResolver` 与可视化层对 `comment` trivia 的安全边界（`P-03`）。
3. **声明式命令/环境元数据表**：
   - `CommandSignature` 新增 `allowStar?: boolean`（如 `\operatorname`、`\hspace`、`\vspace` 等），`matchCommandSignatureSlots` 统一吸收紧随命令名的 `*` 并推进 `headTo`，让 `\operatorname*{argmax}` 生成标准 `BracketObject(subtype="cmd")`（一次性解决 `P-08` 与原 `VM-09`）；
   - 校准 `ENV_OPTIONAL_HEADER_ARGS`（移除 `matrix` 族与 `cases`，补 `alignedat`）与 `ENV_MANDATORY_HEADER_ARGS`（补 `subarray`）（`P-07`、`P-09`）。
4. **真 `O(N)` 匹配栈 + 全解析层显式工作栈迭代**：
   - `matcher.ts`：为强/弱开界维护按“期望闭界键”索引的下标栈（或计数哈希表），失配闭界 `O(1)` 判定无匹配直接跳过，彻底消灭 `O(N^2)`（`P-04`），并将匹配过程改为显式栈；
   - `builder.ts` / `bracketBuilders.ts` / `jumpResolver.ts` / `rainbowResolver.ts`：用显式帧栈（iterative frame stack）替代互相递归，保证 `n = 4999`（9,998 字符）深层嵌套零栈溢出（`P-01`）；顺手消除 `deleteResolver.ts` 中 `getDepth` 的重复计算。
5. **统一高元素判定（`autoDelimResolver.ts`）**：
   - 合并 `BracketObject(subtype="cmd")` 与 `WordObject` 的命令头高元素判定，直接复用 `commandTable.ts` 中的 `SIZED_DELIM_PREFIXES` 与高命令集合，无花括号 `\frac12`/`\binom nk` 及 `\big|`/`\Bigm|` 统一视为高元素（`P-06`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| `Slot.mode: SlotMode` 唯一字段 + 继承规则（删 `textMode?`/`raw?`） | `P-05`（并为 `I-02` 奠基） |
| 统一码点步进 + `%` 行注释 trivia token | `P-02`、`P-03` |
| `CommandSignature.allowStar` + 校准环境头参数表 | `P-07`、`P-08`(含`VM-09`)、`P-09` |
| `O(1)` 闭界索引匹配栈 + 全解析层显式帧栈迭代 | `P-01`、`P-04` |
| 统一 `BracketObject`/`WordObject` 高元素判定 | `P-06` |

---

## 二、涉及文件清单

- **核心重构**：
  - [src/parser/types.ts](../src/parser/types.ts)（`Slot.mode: SlotMode`，删 `textMode?`/`raw?`）
  - [src/parser/tokenizer.ts](../src/parser/tokenizer.ts)
  - [src/parser/commandTable.ts](../src/parser/commandTable.ts)
  - [src/parser/objectFactory.ts](../src/parser/objectFactory.ts)
  - [src/parser/matcher.ts](../src/parser/matcher.ts)
  - [src/parser/bracketBuilders.ts](../src/parser/bracketBuilders.ts)
  - [src/parser/builder.ts](../src/parser/builder.ts)
  - [src/parser/deleteResolver.ts](../src/parser/deleteResolver.ts)
  - [src/parser/jumpResolver.ts](../src/parser/jumpResolver.ts)
  - [src/parser/rainbowResolver.ts](../src/parser/rainbowResolver.ts)
  - [src/parser/autoDelimResolver.ts](../src/parser/autoDelimResolver.ts)
- **消费方 `Slot.mode` 机械同步**：
  - [src/input/contextBuilder.ts](../src/input/contextBuilder.ts)
  - [src/visual/renderTexBuilder.ts](../src/visual/renderTexBuilder.ts)、[src/visual/bracelessNormalizer.ts](../src/visual/bracelessNormalizer.ts)、[src/visual/caretModel.ts](../src/visual/caretModel.ts)、[src/visual/selectionModel.ts](../src/visual/selectionModel.ts)、[src/visual/selectionOps.ts](../src/visual/selectionOps.ts)
- **测试目录**：`tests/parser/`、`tests/visual/`

---

## 三、涵盖缺陷全量明细（9 项）

### P-03｜High｜Confirmed｜分词器完全缺失 LaTeX `%` 行注释处理
- **位置**：[src/parser/tokenizer.ts:363-405](../src/parser/tokenizer.ts#L363-L405)
- **复现输入**：`"a % |\n+ |b|"`、`"\\begin{aligned}\na &= b % \\end{aligned}\n\\\\ c &= d\n\\end{aligned}"`、`"\\left( x % \\right)\n+ y \\right)"`。
- **根因**：`tokenizeMath` 无 `%` 行注释分支，`%` 后内容按普通 math token 解析。
- **影响**：注释内出现 `|`、括号、`\right` 或 `\end` 时导致错配、误标红、错删与彩虹括号错乱。

### P-01｜Medium（原 High）｜Confirmed（REAL_EDGE）｜深层嵌套括号在熔断上限内即触发递归栈溢出
- **位置**：[src/parser/builder.ts:80-98](../src/parser/builder.ts#L80-L98)、[src/parser/bracketBuilders.ts:128-151](../src/parser/bracketBuilders.ts#L128-L151)、[src/parser/matcher.ts:46-99](../src/parser/matcher.ts#L46-L99)、[src/parser/jumpResolver.ts:25-65](../src/parser/jumpResolver.ts#L25-L65)、[src/parser/rainbowResolver.ts:44-72](../src/parser/rainbowResolver.ts#L44-L72)
- **复现输入**：`"(".repeat(2000) + ")".repeat(2000)`（4,000 字符，远低于 `MAX_MATH_BLOCK_CHARS = 10_000`）。
- **根因**：构建与遍历均采用无界互相递归，V8 下 `n = 2000` 即抛 `RangeError: Maximum call stack size exceeded`。
- **影响**：合法尺寸的深层嵌套公式导致高亮/跳转/删除链路直接抛错。

### P-02｜Medium（原 High）｜Confirmed｜`readControlSequence` 未处理 UTF-16 代理对（且拆分 CRLF）
- **位置**：[src/parser/tokenizer.ts:106-115](../src/parser/tokenizer.ts#L106-L115)
- **复现输入**：`"\𝔸"`（`"\\\uD835\uDD38"`）、`"\not\𝔸"`、`"\\\r\n"`。
- **根因**：`readControlSequence` 硬编码步长为 1，未按码点判断 `> 0xffff ? 2 : 1` 与 CRLF。
- **影响**：产生孤立代理项，结构跳转落入字符中间，结构删除截断半个 Unicode 字符。

### P-05｜Medium｜Confirmed｜`\text{...}` 内的命令槽位丢失父级 `textMode`
- **位置**：[src/parser/bracketBuilders.ts:153-212](../src/parser/bracketBuilders.ts#L153-L212)、[src/parser/builder.ts:155](../src/parser/builder.ts#L155)、[src/parser/deleteResolver.ts:158-176](../src/parser/deleteResolver.ts#L158-L176)
- **复现输入**：`"\text{\textcolor{red}{a b}}"`（同理 `\emph`、`\underline`、`\overline`、`\boxed`、`\fbox`）退格或前删。
- **根因**：子命令槽位与删除递归直接覆写而非继承外层 `textMode`。
- **影响**：文本模式内嵌套样式命令时空格被吞并、`_`/`'` 当数学后缀挂载，删除违背文本模式契约。

### P-06｜Medium｜Confirmed｜`autoDelimResolver` 对无花括号高命令与 `\big|`/`\Bigm|` 等高定界符错误自动收缩
- **位置**：[src/parser/autoDelimResolver.ts:39-53,86-89,136-155](../src/parser/autoDelimResolver.ts#L39-L53)
- **复现输入**：`"\left(\frac12\right)"`、`"\left(\binom nk\right)"`、`"\left(\overset ab\right)"`、`"\left( a \Bigm| b \right)"` 触发收缩，或 `"(\frac12)"` 触发展开。
- **根因**：高内容判定仅在 `child.subtype === "cmd"` 查表，遗漏无花括号高命令与尺寸定界符 `WordObject`。
- **影响**：自动定界符误剥离 `\left`/`\right` 且漏展开。

### P-07｜Medium｜Confirmed｜`ENV_OPTIONAL_HEADER_ARGS` 误包含 `matrix` 族与 `cases`，吞掉首单元格 `[t]`/`[b]`/`[c]`
- **位置**：[src/parser/commandTable.ts:195-206](../src/parser/commandTable.ts#L195-L206)、[src/parser/objectFactory.ts:109-126](../src/parser/objectFactory.ts#L109-L126)
- **复现输入**：`"\begin{bmatrix}[t] & 1 \\ 2 & 3 \end{bmatrix}"`、`"\begin{cases}[c] & x \end{cases}"`。
- **根因**：`ENV_OPTIONAL_HEADER_ARGS` 误收不支持可选对齐头的 `matrix` 族与 `cases`，同时漏收 `alignedat`。
- **影响**：首单元格为 `[t]`/`[b]`/`[c]` 时被吞入环境头，无法跳转进入且退格整块误删。

### P-08｜Medium｜Confirmed｜带星号变体命令 `\operatorname*{...}` / `\hspace*{...}` / `\vspace*{...}` 无法匹配命令签名（合并原 `VM-09`）
- **位置**：[src/parser/commandTable.ts:80,103-105](../src/parser/commandTable.ts#L80)、[src/parser/bracketBuilders.ts:163-185](../src/parser/bracketBuilders.ts#L163-L185)、[src/parser/objectFactory.ts:46-79](../src/parser/objectFactory.ts#L46-L79)、[src/visual/renderTexBuilder.ts:320-322](../src/visual/renderTexBuilder.ts#L320-L322)、[src/visual/bracelessNormalizer.ts:53-57](../src/visual/bracelessNormalizer.ts#L53-L57)
- **复现输入**：`"\operatorname*{argmax}"`、`"\hspace*{1em}"`、`"\vspace*{1em}"`。
- **根因**：`*` 分词为独立 `atom` 阻断签名匹配，命令退化为裸 `WordObject`，可视化层强制降级为 `mjx-sl-raw`。
- **影响**：末尾退格拆残命令、`raw` 保护失效、可视化模式显示为等宽源码盒。

### P-04｜Low（原 Medium）｜Confirmed（REAL_EDGE）｜`matcher.ts` 失配定界符回溯导致 `O(N^2)` 退化
- **位置**：[src/parser/matcher.ts:123-153](../src/parser/matcher.ts#L123-L153)
- **复现输入**：`"(".repeat(5000) + "⟩".repeat(5000)`、`"{".repeat(1200) + "\\right)".repeat(1200)`。
- **根因**：未找到匹配开界时不退栈，每次失配闭界从栈顶线性扫至栈底。
- **影响**：大块失配公式按键时可达数十毫秒卡顿。

### P-09｜Low｜Confirmed｜`ENV_MANDATORY_HEADER_ARGS` 遗漏 `subarray`，列格式内 `|` 误标红
- **位置**：[src/parser/commandTable.ts:187-192](../src/parser/commandTable.ts#L187-L192)
- **复现输入**：`"\begin{subarray}{c|c} a \\ b \end{subarray}"`（开启 `parseAmbiguousBars`）。
- **根因**：`ENV_MANDATORY_HEADER_ARGS` 遗漏 `subarray`。
- **影响**：列对齐头里的 `|` 被误标红且可拆散编辑。

---

## 四、不变量与验收清单

1. **全库静态核查**：全仓搜索 `\.textMode\b` 与 `\.raw\b`（`Slot` 上）确认零残留，所有消费方统一使用 `slot.mode`。
2. **解析层单测与压力不变量**：
   - 覆盖 `P-02`（代理对/CRLF）、`P-03`（含 `|`/`\right)`/`\end{aligned}` 的 `%` 注释 + `\%` 对比）、`P-05`（嵌套文本样式命令退格/前删）、`P-06`（`\left(\frac12\right)` 与 `\Bigm|` 双向伸缩）、`P-07`/`P-09`（`bmatrix[t]`/`cases[c]`/`alignedat[t]`/`subarray{c|c}`）、`P-08`（`\operatorname*{argmax}`/`\hspace*{1em}` 解析与可视化渲染）；
   - 压测 `n = 4999` 深层嵌套零栈溢出、`n = 5000` 失配定界符线性耗时。
3. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 实测 `% \end{aligned}` 块级公式、`\operatorname*{argmax}` 可视化渲染与 `\begin{bmatrix}[t] & 1 \end{bmatrix}` 首格编辑。
