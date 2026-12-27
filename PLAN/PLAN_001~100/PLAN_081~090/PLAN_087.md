# PLAN 87 — 解析层大重构：统一 `SlotMode`、词法语法与线性迭代引擎（BUG 2）

日期：2026-12-23

## 一、需求与根因

依据 [BUG/BUG_2.md](../../../BUG/BUG_2.md)，集中解决纯解析层（`src/parser/*`，零 Obsidian/DOM 依赖）的 9 项已确认缺陷（`P-01` ~ `P-09`，含原 `VM-09`）。逐项打补丁会加剧逻辑分裂，根因收敛为 4 处结构问题：

1. **双可选布尔破坏 `SlotMode` 单一真源（`P-05` 并波及 `I-02`）**：`Slot` 并存 `textMode?: boolean` 与 `raw?: boolean`，且构建期未向子命令槽位继承父级 `"text"`，导致 `\text{\textcolor{red}{a b}}` 等嵌套文本样式命令丢失文本模式语义，各消费层各自判断易遗漏。
2. **词法与命令/环境元数据不完整（`P-02`、`P-03`、`P-07`、`P-08`/`VM-09`、`P-09`）**：
   - `readControlSequence` 固定步长 1，截断 UTF-16 代理对（`\𝔸`、`\not\𝔸`）并拆分 `\\\r\n`；
   - `tokenizeMath` 缺失 `%` 行注释词法分支，注释内 `|`/`\right)`/`\end{aligned}` 参与括号匹配并破坏可视化渲染；
   - `CommandSignature` 缺少星号变体声明，导致 `\operatorname*{argmax}` / `\hspace*{1em}` / `\vspace*{1em}` 退化为裸 `WordObject` 并在可视化层降级为 `mjx-sl-raw`；
   - `ENV_OPTIONAL_HEADER_ARGS` 误收 `matrix` 族与 `cases`、漏收 `alignedat`，`ENV_MANDATORY_HEADER_ARGS` 漏收 `subarray`。
3. **无界互相递归 + 失配回扫 `O(N^2)`（`P-01`、`P-04`）**：`matcher`、`builder`、`bracketBuilders`、`jumpResolver`、`rainbowResolver`、`autoDelimResolver`、`deleteResolver` 存在无界递归，`n = 2000` 层嵌套即触发 V8 栈溢出；`matcher` 遇到无匹配开界的闭界每次全栈线性回扫退化为 `O(N^2)`。
4. **高元素判定分叉（`P-06`）**：`autoDelimResolver` 仅在 `BracketObject(subtype="cmd")` 上查 `TALL_CMD_BRACKETS`，忽略无花括号高命令 `WordObject`（`\frac12`、`\binom nk`、`\overset ab`）及尺寸定界符（`\big|`、`\Bigm|`）。

## 二、目标语义与方案

1. **统一 `Slot.mode: SlotMode` 单一真源（删除 `textMode?` 与 `raw?`）**：
   - `src/parser/types.ts`：`Slot` 收敛为必选字段 `mode: SlotMode`（`"math" | "text" | "raw"`），提供极简谓词 `isMathSlot` / `isTextSlot` / `isRawSlot` 与继承规则 `resolveChildSlotMode(parentMode, declaredMode)`（`raw` 优先保留；否则父级或声明为 `text` 时为 `text`；其余为 `math`）。
   - 全仓机械清理 `slot.textMode` / `slot.raw` 引用（`src/parser/*`、`src/input/contextBuilder.ts`、`src/visual/*` 与单测），不留任何兼容字段。
2. **统一词法模型（码点步进 + `%` 行注释 trivia）**：
   - `src/parser/tokenizer.ts`：引入统一 `codePointStep` helper；`readControlSequence` 合并 `\\\r\n` 并按码点步进读取非 ASCII 字母控制符号；
   - `TokenKind` 新增 `"comment"`；在数学模式遇到未转义 `%` 时读取至 `\r`/`\n` 前作为 `comment` trivia token（`\%` 仍走控制序列）；由 `COMMAND_SIGNATURES` 驱动轻量非数学花括号深度栈，确保 `\text{...}` 与 `\href{...}`/`\style{...}` 等 `text`/`raw` 槽位内的 `%` 仍按普通 `atom` 处理不吞闭括号；
   - `matcher.ts` 忽略 `comment`（绝不参与括号/环境/竖线配对）；`builder.ts` 跳过 `comment` 且禁止前驱对象跨 `comment` 吸收后续空白（保证 `obj.to <= comment.from`，且不向可视化渲染注入会注释整行的 `%`）。
3. **声明式命令/环境元数据表**：
   - `src/parser/commandTable.ts`：`CommandSignature` 新增 `allowStar?: boolean`，为 `\operatorname`、`\hspace`、`\vspace` 启用 `allowStar: true`；校准 `ENV_OPTIONAL_HEADER_ARGS`（仅保留 `aligned`、`gathered`、`alignedat`、`array`）与 `ENV_MANDATORY_HEADER_ARGS`（补齐 `subarray`）。
   - `src/parser/objectFactory.ts` & `src/parser/bracketBuilders.ts`：`matchCommandSignatureSlots` 统一吸收紧随命令名的 `*` 并返回 `headTo` 与 `starred`，生成标准 `BracketObject(subtype="cmd", name="\\cmd*", headTo)`，原生打通结构化删除、raw 保护与可视化渲染。
4. **真 `O(N)` 匹配栈 + 全解析层显式栈迭代**：
   - `src/parser/matcher.ts`：强/弱栈各维护按期望匹配键索引的计数表 `Map<string, number>`，失配闭界 `O(1)` 判定无匹配直接跳过；`resolvePass2AmbiguousBars` 改为显式栈迭代；
   - `src/parser/builder.ts` & `src/parser/bracketBuilders.ts`：将树构建拆分为「无递归壳构造 + 显式 `BuildFrame` 工作栈」，严格保持前序遍历与 `id`/`allObjects` 顺序；
   - `src/parser/jumpResolver.ts`、`src/parser/rainbowResolver.ts`、`src/parser/autoDelimResolver.ts`、`src/parser/deleteResolver.ts`（含 `getDepth` 局部缓存与前删循环化）、`src/input/contextBuilder.ts`（`findDeepestSlot` 循环化）：全面消除递归，保证 `n = 4999` 深层嵌套零栈溢出。
5. **统一高元素判定**：
   - `src/parser/autoDelimResolver.ts`：在 `isTallLeaf` 中合并 `TALL_CMD_BRACKETS`（覆盖无花括号 `\frac12`/`\binom nk`/`\overset ab`）与基于 `SIZED_DELIM_PREFIXES` 的尺寸定界符判定（覆盖 `\big|`/`\Bigm|` 等），双向伸缩一致生效。

## 三、文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_081~090/PLAN_087.md`
- **修改（解析层核心）**：
  - `src/parser/types.ts`
  - `src/parser/tokenizer.ts`
  - `src/parser/commandTable.ts`
  - `src/parser/objectFactory.ts`
  - `src/parser/matcher.ts`
  - `src/parser/bracketBuilders.ts`
  - `src/parser/builder.ts`
  - `src/parser/deleteResolver.ts`
  - `src/parser/jumpResolver.ts`
  - `src/parser/rainbowResolver.ts`
  - `src/parser/autoDelimResolver.ts`
- **修改（消费方 `Slot.mode` 机械同步与版本递增）**：
  - `src/input/contextBuilder.ts`
  - `src/visual/bracelessNormalizer.ts`
  - `src/visual/caretModel.ts`
  - `src/visual/renderTexBuilder.ts`
  - `src/visual/selectionModel.ts`
  - `src/visual/selectionOps.ts`
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `171` → `172`）
- **修改（测试）**：
  - `tests/parser/tokenizerAndCommands.test.ts`
  - `tests/parser/structuralDelete.test.ts`
  - `tests/parser/structuralJump.test.ts`
  - `tests/parser/autoDelimResolver.test.ts`
  - `tests/parser/rainbowResolver.test.ts`
  - `tests/parser/parserFuzzInvariants.test.ts`
  - `tests/visual/renderTexBuilder.test.ts`

## 四、验证方式

1. **静态核查**：全仓正则搜索 `\.textMode\b` 与 `\.raw\b` 确认 `Slot` 上零残留。
2. **自动化单测与压测**：补全 `P-01` ~ `P-09` 回归测试（含 `n = 4999` 深层嵌套零栈溢出、`n = 5000` 失配定界符线性耗时、`\operatorname*{argmax}` 可视化渲染）。
3. **全链路门禁**：`node tools/gemini-console/call.mjs verify deploy=true` 确保 `typecheck` / `test` / `lint`（零新增告警）/ `build` / `deploy_pc` 全绿。
4. **真机 CDP 实测**：通过 `obs_reload`、`obs_run`、`obs_eval` / `obs_cmd` 在 `TestObsidian` 实测 `% \end{aligned}` 块级公式、`\operatorname*{argmax}` 可视化渲染与 `\begin{bmatrix}[t] & 1 \end{bmatrix}` 首格编辑，确认控制台零报错并执行 `obs_clean`。

## 五、回退方案

本次重构全部局限于本地源码与单测，未引入外部依赖或数据迁移；若任一阶段验证发现不可预期回归，可直接 `git revert <commit>`（或未提交前 `git checkout -- src/ tests/`）无损回退至 `91c5a7d`。
