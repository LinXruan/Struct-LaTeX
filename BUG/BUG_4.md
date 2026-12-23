# BUG 4 — 智能输入纯引擎重构：唯一命令真源、Schema 边界与预览复用

- **所属阶段**：Phase 4 — 智能输入与触发引擎（纯逻辑为主，零 DOM 依赖）
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：10 项（**High 2** / **Medium 3** / **Low 5**：`I-01`、`I-02`、`I-04`、`I-05`、`S-11`、`I-08`、`I-10`、`I-11`、`I-12`、`I-14`）
- **前置依赖**：[BUG_2.md](BUG_2.md)（`Slot.mode: SlotMode` 与 `*` 命令签名）、[BUG_3.md](BUG_3.md)（数学区排除边界）
- **解除阻塞**：确立输入规则与触发器的唯一命令词典、统一入口 Schema/安全校验，以及与真实执行引擎完全一致的预览管线，直接服务 [BUG_5.md](BUG_5.md)（CM6 按键路由）与 [BUG_10.md](BUG_10.md)（设置页规则编辑与预览）。
- **改动影响域**：`src/input/*` 核心模块、联动 `src/editor/mathTriggerRunner.ts` 与 `src/settings/ruleEditorFields.ts`；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么拒绝逐项打补丁
输入纯层的 10 个 Bug 暴露出 4 处本可一步收口的重复实现与边界缺口：
1. **预览器与执行引擎双份实现**（`I-05`、`I-10`、`I-11`）：`previewEvaluator.ts` 自己 `new RegExp(...)` 绕过 `ruleEngine.ts` 的全部守卫，又对自定义 `rule.preview` 漏跑 `toCanonicalLatex`，空花括号替换正则还吞掉相邻第二组 `{}`。
2. **非数学槽位判定落后于解析层模型**（`I-02`）：`contextBuilder.ts` 手写 `isInTextModeSlot` 只看 `textMode` 和硬编码命令列表，完全漏掉 `Slot.mode === "raw"`（`\href` / `\label` / `\textcolor` 等）。
3. **命令词典与规则提取缺少单一真源与转义不变量**（`I-01`、`I-04`、`I-08`、`I-12`）：内置 AMS 命令表缺失 30 个长命令导致 `js-cmd-space` 拆断手输；`collectRuleHelpers` 混入 `scope: "text"` 且不校验偶数反斜杠；`mathTriggerRunner` 忘了注入 `helpers`；默认规则 `rx-chain-*` 与 `js-math-delim` 各自手写反斜杠边界并漏判奇偶性。
4. **导入/编译信任边界缺少完整 Schema 与正则安全守卫**（`S-11`、`I-14`）：`validateRule` / `validateTriggerRule` 未校验 `guards` 为纯对象及基础字段类型，导致 UI 编辑页崩溃；用户正则缺少静态 ReDoS 嵌套量词检测，JS 回调缺少执行保护与错误隔离。

### 核心极简重构设计
1. **基于 `Slot.mode` 的统一非数学槽守卫（`contextBuilder.ts`）**：
   - 将 `isInTextModeSlot` 重构为基于 `BUG_2` 新模型的 `isInNonMathSlot(tree, relPos)`：已闭合槽直接检查 `slot.mode !== "math"`；未闭合态直接查 `COMMAND_SIGNATURES`（判断该命令当前槽位模式是否为 `"text"` 或 `"raw"`），**彻底删除手写文本命令白名单**（`I-02` 根除）。
2. **唯一命令真源 + 统一反斜杠奇偶工具（`commandCatalog.ts`、`ruleCompiler.ts`、`defaultRules.ts`、`defaultJsRules.ts`、`mathTriggerRunner.ts`）**：
   - 补全标准 MathJax 4 / AMS 命令词典（覆盖全部 30 个缺失长命令及常见后缀变体家族），并在单测中以完整 MathJax 常用命令表做无拆断回归校验（`I-01`）；
   - `extractLatexCommands` 校验前导反斜杠为奇数才提取（`\\\\foo` 不再误提 `\foo`）；`collectRuleHelpers` 仅扫描 `scope !== "text"` 的启用规则；`mathTriggerRunner.ts` 复用 `RuleStore` 编译出的同一份 `helpers`（`I-12`）；
   - 默认规则 `rx-chain-*` 与 `js-math-delim` 统一遵循偶数反斜杠前导约束（`I-04`、`I-08`）。
3. **重构 `previewEvaluator.ts` — 直接复用 `ruleEngine.ts` 管线**：
   - **删除** `previewEvaluator.ts` 内独立的正则 `re.exec(...)` 分支，改由 `compileRules([rule])` + `buildRuleContext` + `evaluateInputRule` 走与真实编辑器 100% 一致的守卫判定（`wordBoundary`、`excludeInTextMode`、`excludeInCommand`、`excludeInEnvName`、`slicesBackslashToken`）（`I-10` 根除）；
   - 自定义 `rule.preview` 统一走 `toCanonicalLatex` + `formatTexForMathJax` 管线（`I-11`）；
   - `formatTexForMathJax` 的空 `{}` 占位符填充改为非重叠循环扫描或零宽正向断言（`(?<!\\)(?:\\\\)*\{\}` / 扫描器），保证相邻 `{}{}{}` 全量填充 `\square`（`I-05`）。
4. **入口边界统一 Schema 校验与安全守卫（`validation.ts`、`triggerEngine.ts`、`ruleEditorFields.ts`）**：
   - 抽出共享 `isPlainRecord` / 基础字段类型校验器，在 `validateRule` 与 `validateTriggerRule` 严格拦截非对象 `guards`、非布尔 `enabled`、非字符串 `name`/`group`；并在反序列化规范化层确保进入内存的 `guards` 必为纯对象或 `undefined`（`S-11`）；
   - 在 `validation.ts` 引入极简静态正则复杂度/嵌套量词 ReDoS 守卫（拒绝 `(a+)+`、`(.*)*` 等灾难回溯模式）及对自定义 JS 规则/触发器的输入长度截断与连续慢执行熔断告警（`I-14`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| `isInNonMathSlot` 消费 `Slot.mode !== "math"` + `COMMAND_SIGNATURES` | `I-02` |
| 完整 AMS 命令表 + 反斜杠奇偶统一 + `helpers` 单一真源贯通 | `I-01`、`I-04`、`I-08`、`I-12` |
| `previewEvaluator` 删除独立正则实现，直接复用 `ruleEngine` 与 canonical 管线 | `I-05`、`I-10`、`I-11` |
| 入口统一 Schema 类型校验 + 静态 ReDoS / JS 慢执行熔断 | `S-11`、`I-14` |

---

## 二、涉及文件清单

- **重构**：
  - [src/input/commandCatalog.ts](../src/input/commandCatalog.ts)
  - [src/input/contextBuilder.ts](../src/input/contextBuilder.ts)
  - [src/input/ruleCompiler.ts](../src/input/ruleCompiler.ts)
  - [src/input/defaultRules.ts](../src/input/defaultRules.ts)
  - [src/input/defaultJsRules.ts](../src/input/defaultJsRules.ts)
  - [src/input/previewEvaluator.ts](../src/input/previewEvaluator.ts)
  - [src/input/validation.ts](../src/input/validation.ts)
  - [src/input/triggerEngine.ts](../src/input/triggerEngine.ts)
  - [src/editor/mathTriggerRunner.ts](../src/editor/mathTriggerRunner.ts)
  - [src/settings/ruleEditorFields.ts](../src/settings/ruleEditorFields.ts)（清理多余防御，依赖规范化 Schema）
- **测试目录**：`tests/input/`、`tests/settings/`

---

## 三、涵盖缺陷全量明细（10 项）

### I-01｜High｜Confirmed｜`js-cmd-space` 因内置命令表缺失常用 AMS/MathJax 命令而将手输命令从中间拆断
- **位置**：[src/input/defaultJsRules.ts:105-111](../src/input/defaultJsRules.ts#L105-L111)、[src/input/commandCatalog.ts:12-56](../src/input/commandCatalog.ts#L12-L56)
- **复现输入**：数学模式逐字符手输 30 个合法命令：`\cancelto`、`\circlearrowleft`、`\circlearrowright`、`\circeq`、`\circledast`、`\circledcirc`、`\bigtriangleup`、`\bigtriangledown`、`\leftarrowtail`、`\rightarrowtail`、`\rightsquigarrow`（连带误触发 `root-2`）、`\rightrightarrows`、`\leftleftarrows`、`\leftrightarrows`、`\trianglelefteq`、`\trianglerighteq`、`\subseteqq`、`\supseteqq`、`\subsetneqq`、`\supsetneqq`、`\approxeq`、`\doteqdot`、`\divideontimes`（连带误触发 `fn-id`）、`\precsim`、`\succsim`、`\preccurlyeq`、`\succcurlyeq`、`\precapprox`、`\succapprox`、`\operatornamewithlimits`。
- **根因**：`CMD_AUTO_SPACE_CODE` 对未知更长前缀直接插空格，上述命令未收录进内置词典。
- **影响**：无法正常手输常见数学命令，且部分命令连带误触其他规则破坏公式。

### I-02｜High｜Confirmed｜`isInTextModeSlot` 忽略 `slot.raw`，`\href`/`\label`/`\textcolor` 等原始参数槽内误触发数学规则
- **位置**：[src/input/contextBuilder.ts:81-117](../src/input/contextBuilder.ts#L81-L117)
- **复现输入**：`$\href{https:}{y}$`、`$\label{sec:a}$` 及未闭合态 `\href{https:` / `\label{sec:a` / `\textcolor{a` 内输入 `/` 或 `_`。
- **根因**：仅检查 `slot.textMode` 与硬编码文本命令表，忽略 `slot.raw`。
- **影响**：URL、标签、颜色名等原始参数内误展开 LaTeX 数学结构。

### I-04｜Medium｜Confirmed｜链式箭头正则 `rx-chain-*` 未校验反斜杠奇偶性且关闭 `excludeInCommand`
- **位置**：[src/input/defaultRules.ts:56-84](../src/input/defaultRules.ts#L56-L84)
- **复现输入**：`align` 换行后输入 `\\le=`、`\\le>`、`\\leftarrow>`。
- **根因**：关闭 `excludeInCommand` 且正则未校验前导反斜杠为偶数。
- **影响**：`\\` 换行符被误吞并替换为箭头命令。

### I-05｜Medium｜Confirmed｜`formatTexForMathJax` 空花括号正则漏掉相邻第二组 `{}`
- **位置**：[src/input/previewEvaluator.ts:15](../src/input/previewEvaluator.ts#L15)
- **复现输入**：`\frac{$0}{}`、`{}{}`、`x{}{}{}` 预览求值。
- **根因**：`[^\\]` 消费了前置字符，导致紧邻第二个 `{}` 匹配失败。
- **影响**：相邻多槽命令预览缺少后续 `\square` 占位符。

### S-11｜Medium｜Confirmed｜导入 JSON 的 `guards` 等字段缺少类型校验，切换守卫开关抛 `TypeError`
- **位置**：[src/settings/ruleEditorFields.ts:98-107,159-167](../src/settings/ruleEditorFields.ts#L98-L107)、[src/input/validation.ts:81-177](../src/input/validation.ts#L81-L177)、[src/input/triggerEngine.ts:39-83](../src/input/triggerEngine.ts#L39-L83)
- **复现输入**：导入 `"guards": "invalid"`、`"guards": 42`、`"enabled": "false"`、`"name": 123`、`"group": null` 的 JSON 并编辑。
- **根因**：校验器未验证 `guards` 为纯对象及基础字段类型。
- **影响**：编辑页切换守卫抛 `TypeError`，`"enabled": "false"` 被当成启用。

### I-08｜Low（原 Medium）｜Confirmed｜`js-math-delim` 在转义 `\$` 紧邻空行内公式 `$|$` 时拒绝升级为块级公式
- **位置**：[src/input/defaultJsRules.ts:12-23](../src/input/defaultJsRules.ts#L12-L23)
- **复现输入**：`a \$$$` 光标位于空 `$|$` 内输入 `$` 或 `￥`。
- **根因**：`isSingleBefore` 未检查倒数第二个 `$` 前反斜杠奇偶性。
- **影响**：无法升级为块级公式 `$$\n\n$$`。

### I-10｜Low｜Confirmed｜`evaluateRulePreview` 正则预览跳过守卫校验，与实际执行不一致
- **位置**：[src/input/previewEvaluator.ts:132-146](../src/input/previewEvaluator.ts#L132-L146)
- **复现输入**：`rx-bf` 设 `exampleInput: "xbfy"`、`rx-fast-sup` 设 `"\pw2"`。
- **根因**：预览直接 `re.exec(...)`，跳过 `ruleEngine` 守卫。
- **影响**：预览显示匹配成功而实际编辑器内不触发。

### I-11｜Low｜Confirmed｜自定义 `rule.preview` 含 Unicode 时在 `latex` 方言下未归一为 LaTeX
- **位置**：[src/input/previewEvaluator.ts:117-120](../src/input/previewEvaluator.ts#L117-L120)
- **复现输入**：`scope: "math"`、`preview: "α + β"` 在 `dialect: "latex"` 下求值。
- **根因**：未经过 `toCanonicalLatex` 转换直接原样返回 `tex`。
- **影响**：预览渲染与实际方言输出不一致。

### I-12｜Low｜Confirmed｜`collectRuleHelpers` 混入 `scope: "text"` 规则且不校验反斜杠奇偶性；触发器上下文未注入该结果
- **位置**：[src/input/ruleCompiler.ts:62-75](../src/input/ruleCompiler.ts#L62-L75)、[src/input/commandCatalog.ts:58](../src/input/commandCatalog.ts#L58)、[src/editor/mathTriggerRunner.ts:67-76](../src/editor/mathTriggerRunner.ts#L67-L76)
- **复现输入**：`scope: "text"` 规则含 `\myCustomTextWord`、`\\\\foo`、JS 触发器查自定义命令。
- **根因**：未过滤 `scope === "text"`、未判反斜杠奇偶、触发器未传入 `helpers`。
- **影响**：文本规则污染数学命令表；触发器与输入规则命令表不一致。

### I-14｜Low｜Confirmed｜用户自定义正则无 ReDoS 防护、JS 回调无执行超时保护
- **位置**：[src/input/validation.ts:154](../src/input/validation.ts#L154)、[src/input/triggerEngine.ts:62](../src/input/triggerEngine.ts#L62)
- **复现输入**：导入或输入 `(a+)+b` 回溯正则或死循环/超慢 JS 规则。
- **根因**：编译与执行缺乏复杂度守卫与慢执行保护。
- **影响**：可导致主线程卡顿或假死。

---

## 四、不变量与验收清单

1. **自动化单测（`tests/input/`）**：
   - 30 个缺失 AMS 命令逐字符输入全量回归（零拆分、零误触）；
   - `\href` / `\label` / `\textcolor` 闭合与未闭合态输入 `/` / `_` 零误触；
   - `\\le=` / `\\le>` / `\\leftarrow>` 与 `a \$$$` 升级回归；
   - **预览-执行一致性不变量测试**：对全量内置正则规则及 `xbfy` / `\pw2`、`{}{}{}`、Unicode `rule.preview` 验证预览结果与 `ruleEngine` 真实执行语义一致；
   - 畸形导入 JSON（非对象 `guards`、非布尔 `enabled`）与 ReDoS 正则 `(a+)+b` 拦截测试；`collectRuleHelpers` 与 `mathTriggerRunner` 注入断言。
2. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 实测逐字符键入 `\rightsquigarrow`、`\divideontimes`、`\href{https://a.b}{x}` 均完整无损。
