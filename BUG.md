# Struct-LaTeX 潜在 Bug 审计汇总

- **审计日期**：2026-12-23
- **审计基线**：`ce1b1ea`（`171_pl_85`，发布版本 `1.2.4` / `BUILD_TAG 171`）
- **审计方式**：6 个只读审计子智能体全仓分区静态通读 + 关键链路 `esbuild`/Node 内存态复现验证 + 主代理去重与关键源码抽样复核
- **对抗复核（2026-12-23）**：6 路独立只读对抗审查 + Node/esbuild 动态实跑复核 + 本机文件补充核验；全部 82 项均属实（**67 项 `REAL` / 15 项 `REAL_EDGE`，0 项误报、0 项已修复**），下调 6 项严重度（`P-01`、`P-02`、`VM-02` High→Medium；`P-04`、`I-08`、`E-02` Medium→Low）并勘误 7 处细节/行号描述。
- **范围声明**：**仅汇总，未修改任何源码、配置、样式或测试文件**。不含代码风格建议与纯重构意见。

---

## 一、总体统计（去重后共 82 项）

> 原始报告共 84 项；合并 2 组跨层同源缺陷（`VM-09` 并入 `P-08` 并升为 Medium；`VE-17` 并入 `E-03`），拆分厘清 `S-11` 与 `I-14` 边界，无重复条目。未发现 `Critical` 级缺陷，以下按 `High` / `Medium` / `Low` 分级。

| 模块 / 审计范围 | High | Medium | Low | 合计 | `REAL` / `REAL_EDGE` |
| --- | ---: | ---: | ---: | ---: | ---: |
| 解析层 `src/parser/`（含跨层 `P-08`） | 1 | 6 | 2 | 9 | 7 / 2 |
| 输入与触发引擎 `src/input/` + 3 个集成文件 | 3 | 5 | 6 | 14 | 11 / 3 |
| 主入口与编辑器核心 `src/main.ts` + `src/editor/*.ts`（含跨层 `E-03`） | 0 | 3 | 5 | 8 | 6 / 2 |
| 可视化纯模型 `src/visual/` | 1 | 7 | 3 | 11 | 9 / 2 |
| 可视化 CM6 集成 `src/editor/visual/` | 2 | 11 | 5 | 18 | 15 / 3 |
| 设置、样式、测试脚本与调试工具 `src/settings/` + `styles.css` + `scripts/` + `tools/` | 5 | 10 | 7 | 22 | 19 / 3 |
| **合计** | **12** | **42** | **28** | **82** | **67 / 15** |

### 跨层去重与关联索引

- **`P-08` ← 合并原 `VM-09`**：`\operatorname*{argmax}` / `\hspace*{1em}` / `\vspace*{1em}` 的根因在解析层命令签名未兼容 `*` 修饰符，同时在可视化层导致被渲染为 `mjx-sl-raw` 源码盒；已合并为单一 Medium 条目。
- **`E-03` ← 合并原 `VE-17`**：弹出窗口切换焦点时 `syncVisualKeymapScope` 误弹出另一窗口的快捷键 `Scope`，已合并为单一 Medium 条目。
- **`S-11` 与 `I-14` 边界拆分**：`S-11` 聚焦导入 JSON 缺失 `guards`/基础字段类型校验导致编辑器切换守卫抛 `TypeError`；`I-14` 聚焦正则 ReDoS 与自定义 JS 规则无超时保护。
- **同模式跨层关联**：`E-01` ↔ `VE-07`（后台 `syntaxTree` 解析完成未触发刷新）；`VE-02` ↔ `I-13`（WebKit/IME `keyCode === 229` 未拦截）。

---

## 二、High 优先级速查表（12 项）

> 复核调整：原 High 中的 `P-01`（极端深层嵌套）、`P-02`（反斜杠后紧跟非 BMP 代理对）、`VM-02`（正常可写编辑已有自动归一化缓解）已下调至 Medium。

| ID | 模块 | 问题摘要 | 主要位置 | 置信度 |
| --- | --- | --- | --- | --- |
| P-03 | Parser | 分词器完全缺失 LaTeX `%` 行注释处理 | `src/parser/tokenizer.ts:363-405` | Confirmed |
| I-01 | Input | `js-cmd-space` 因内置命令表缺失 30 个常用 AMS/MathJax 命令而将命令拆断 | `src/input/defaultJsRules.ts:105-111` | Confirmed |
| I-02 | Input | `isInTextModeSlot` 忽略 `slot.raw`，`\href`/`\label`/`\textcolor` 内误触发数学规则 | `src/input/contextBuilder.ts:81-117` | Confirmed |
| I-03 | Input | 双键 Chord 前缀拦截未校验作用域/守卫，`scope: "math"` 劫持全文 `Mod+K` | `src/editor/smartInput.ts:325-368` | Confirmed |
| VM-01 | Visual Model | `\text{...}` 内已转义控制符号（`\%`/`\$`/`\_`/`\&` 等）被二次转义 | `src/visual/renderTexBuilder.ts:190-207` | Confirmed |
| VE-01 | Visual Editor | Widget 替换销毁时焦点反弹回即将移除的旧 proxy，导致焦点坠落至 `body`（`pl_83` 关联） | `src/editor/visual/visualWidgetSession.ts:160-178` | Confirmed |
| VE-02 | Visual Editor | `VisualProxyAdapter` 未传递 `this.composing` 且未拦截 `keyCode === 229` | `src/editor/visual/visualProxyAdapter.ts:132-149` | Confirmed |
| S-01 | Tooling | `evaluateLintResult` 存在假绿（漏报无 ruleId 错误/同规则增减）及 Windows 盘符大小写误判 | `tools/gemini-console/bridge.mjs:720-763` | Confirmed |
| S-02 | Tooling | `call.lock` 过期阈值（180s）小于最大请求超时（300s），可抢占存活进程锁 | `tools/gemini-console/call.mjs:11,34-47,214` | Confirmed |
| S-03 | CSS | 移动端（≤640px）输入规则行 Grid 自动放置错位，`actions` 被挤进 16px 窄列 | `styles.css:1287-1293` | Confirmed |
| S-04 | Settings | `ruleDragSort` 无外部取消清理钩子，销毁/关闭弹窗时残留全局锁死与监听器 | `src/settings/ruleDragSort.ts:29,240-283` | Confirmed |
| S-05 | Settings | 写盘失败时 `pendingDraft` 被提前清除且失焦提交产生未捕获拒绝 | `src/settings/storeUtils.ts:168-174` | Confirmed |

---

## 三、分模块详细清单

### 1. 解析层（`src/parser/`，9 项：High 1 / Medium 6 / Low 2）

#### P-01｜Medium（原 High）｜Confirmed（REAL_EDGE）｜深层嵌套括号在熔断上限内即触发递归栈溢出
- **位置**：[src/parser/builder.ts:80-98](src/parser/builder.ts#L80-L98)、[src/parser/bracketBuilders.ts:128-151](src/parser/bracketBuilders.ts#L128-L151)（同源无界递归：[src/parser/matcher.ts:46-99](src/parser/matcher.ts#L46-L99)、[src/parser/jumpResolver.ts:25-65](src/parser/jumpResolver.ts#L25-L65)、[src/parser/rainbowResolver.ts:44-72](src/parser/rainbowResolver.ts#L44-L72)）
- **复现输入**：`"(".repeat(2000) + ")".repeat(2000)`（4,000 字符，不足 `MAX_MATH_BLOCK_CHARS = 10_000` 一半），调用 `buildMathTree(src)` 或在编辑器中渲染/编辑该公式块。
- **根因**：`buildRange` 与 `buildPairedBracket` 互相递归，嵌套每深 1 层消耗 2 帧 JS 调用栈；`collectBracketSegments` → `collectSlotSegments` → `collectListSegments` 每层 3 帧，均无深度上限或迭代化保护。Node 24（V8）实测 `n = 2000` 即抛出 `RangeError: Maximum call stack size exceeded`（`n = 4999` / 9,998 字符稳定溢出）。
- **影响**：合法尺寸（≤10,000 字符）的深层嵌套公式会导致 `rainbowBrackets` / `oddBarHighlight` / `autoDelim` / 跳转与删除链路直接抛错崩溃。
- **复核注记**：实测 `n = 1000` / `1500` 正常通过，`n = 2000` 才栈溢出，日常手写极少触及（主要影响异常粘贴/Fuzz），下调为 Medium。

#### P-02｜Medium（原 High）｜Confirmed｜`readControlSequence` 未处理 UTF-16 代理对（且拆分 CRLF）
- **位置**：[src/parser/tokenizer.ts:106-115](src/parser/tokenizer.ts#L106-L115)（调用点 `:226`、`:350`）
- **复现输入**：`"\𝔸"`（`"\\\uD835\uDD38"`）、`"\not\𝔸"`（光标在 `relPos = 0` 执行 `rightSingle` 或 `relPos = 6` / `7` 执行 Backspace；原记 `relPos = 2` 实测返回 `null`）；或直接传入原始 CRLF `"\\\r\n"`。
- **根因**：同文件 `tryReadNotCompound`（`:250-255`）与 `tokenizeMath`（`:398-400`）均计算了 `code > 0xffff ? 2 : 1`，唯独 `readControlSequence` 硬编码步长为 1：
  ```ts
  return { end: next + 1, text: src.slice(start, next + 1) };
  ```
  实测 `tokenizeMath("\\\uD835\uDD38")` 产出 `command "\\\ud835"` 与 `atom "\udd38"`，`collectJumpSegments` 把停靠点切在代理对正中央；`tokenizeMath("\\\r\n")` 拆出 `command "\\\r"` 与 `whitespace "\n"`（CM6 文档内部会归一化换行，故 CRLF 仅影响直调解析器，UTF-16 代理对线上可直接触发）。
- **影响**：产生孤立代理项，结构跳转落入字符中间，结构删除截断半个 Unicode 字符并残留损坏的 `\udd38`。
- **复核注记**：缺陷属实，但反斜杠后紧跟非 BMP 代理对在日常公式中极少出现，且 CRLF 已被 CM6 文档归一化阻断（仅直调解析器可达），下调为 Medium。

#### P-03｜High｜Confirmed｜分词器完全缺失 LaTeX `%` 行注释处理
- **位置**：[src/parser/tokenizer.ts:363-405](src/parser/tokenizer.ts#L363-L405)
- **复现输入**：
  1. `"a % |\n+ |b|"`（开启 `parseAmbiguousBars`）
  2. `"\\begin{aligned}\na &= b % \\end{aligned}\n\\\\ c &= d\n\\end{aligned}"`
  3. `"\\left( x % \\right)\n+ y \\right)"`
- **根因**：`tokenizeMath` 没有任何 `%` 注释分支（`\%` 已由 `readControlSequence` 单独读取，不会冲突），`%` 及同行后续内容均按普通 math token 解析。实测：例 1 的 `oddBarSpans` 误报 `[4,5)` / `[8,9)` / `[10,11)`；例 2 注释内 `\end{aligned}` 提前闭合环境；例 3 注释内 `\right)` 提前闭合 `\left(`。
- **影响**：含 `%` 注释的块级公式一旦在注释中出现 `|`、括号、`\left`/`\right` 或 `\begin`/`\end`，会出现错配、误标红、错删与彩虹括号错乱。

#### P-04｜Low（原 Medium）｜Confirmed（REAL_EDGE）｜`matcher.ts` 失配定界符回溯导致 $O(N^2)$ 退化
- **位置**：[src/parser/matcher.ts:123-153](src/parser/matcher.ts#L123-L153)（文件注释 `:105` 声明为 `O(N)`）
- **复现输入**：弱定界符 `"(".repeat(5000) + "⟩".repeat(5000)`（10,000 字符）；强定界符 `"{".repeat(1200) + "\\right)".repeat(1200)`（9,600 字符）。
- **根因**：`closeStrong` 与 `closeWeak` 在栈中未找到匹配开界时不退栈，每次失配闭界都从栈顶线性扫到栈底。实测 `n = 2000` 耗时 `13ms`，`n = 5000`（约 `2.5×10^7` 次循环）耗时 `51ms`；强定界符 `n = 1200` 耗时 `6ms`。（附注：`deleteResolver.ts:44-53` 的 `findTriggeredObject` 重复调用 `getDepth` 也有 `O(N * depth)` 开销，量级较低。）
- **影响**：大块含失配括号的公式在每次按键时触发 `rainbowBrackets` / `oddBarHighlight` / `autoDelim` 可造成数十毫秒卡顿。
- **复核注记**：即使打满 `MAX_MATH_BLOCK_CHARS = 10,000` 上限，弱定界符 `n = 5000` 实测仅约 44ms，常规公式无感，下调为 Low。

#### P-05｜Medium｜Confirmed｜`\text{...}` 内的命令槽位丢失父级 `textMode`
- **位置**：[src/parser/bracketBuilders.ts:153-212](src/parser/bracketBuilders.ts#L153-L212)（及 `buildEnvBracket` `:118, :124`）、[src/parser/builder.ts:155](src/parser/builder.ts#L155)、[src/parser/deleteResolver.ts:158-176](src/parser/deleteResolver.ts#L158-L176)
- **复现输入**：`"\text{\textcolor{red}{a b}}"`（同理适用于 `\emph`、`\underline`、`\overline`、`\boxed`、`\fbox`），在 `b` 前（`relPos = 24`）执行退格或在空格前（`relPos = 23`）执行前删。
- **根因**：`tryBuildCommandBracket` 未继承外层 `textMode`，直接使用 `draft.textMode`（`bracketBuilders.ts:212`）；`resolveForwardInList` 递归进入子槽位也直接覆写而非叠加 `textMode`（`deleteResolver.ts:175`）。实测 `{a b}` 的 `slot.textMode` 为 `false`，`relPos = 24` 退格吞删 `"a "`，`relPos = 23` 前删返回 `{kind: "block"}` 而非回退原生删除。
- **影响**：文本模式内嵌套颜色/下划线/强调等命令时，空格被并入前字、`_`/`'`/`\limits` 被当作数学后缀挂载，删除行为违背文本模式契约。

#### P-06｜Medium｜Confirmed｜`autoDelimResolver` 对无花括号高命令与 `\big|`/`\Bigm|` 等高定界符错误自动收缩
- **位置**：[src/parser/autoDelimResolver.ts:39-53,86-89,136-155](src/parser/autoDelimResolver.ts#L39-L53)
- **复现输入**：`"\left(\frac12\right)"`、`"\left(\frac\alpha\beta\right)"`、`"\left(\binom nk\right)"`、`"\left(\overset ab\right)"`、`"\left(\frac{1}2\right)"` 或 `"\left( a \Bigm| b \right)"`（含 `\big|`、`\Big|`、`\Bigg/`、`\bigm|`、`\Bigm\|`），触发删除（`direction = "shrink"` / `"both"`）。
- **根因**：`hasTallOrNestedContent` 仅在 `child.subtype === "cmd"` 时查 `TALL_CMD_BRACKETS`，`isTallLeaf` 既不包含 `\frac`/`\binom`/`\overset` 等无花括号高命令名，也不包含尺寸定界符 `WordObject`（`\big|`、`\Bigm|`、`\Bigg/`）。实测上述全部样例在 `shrink` 方向均剥离 `\left`/`\right`，且 `"(\frac12)"` 在 `expand` 方向返回 `[]`。
- **影响**：手动包裹 `\left(...\right)` 的 `\frac12` 或 `\Bigm|` 公式内退格时，外层定界符会被误缩回普通 `()`。

#### P-07｜Medium｜Confirmed｜`ENV_OPTIONAL_HEADER_ARGS` 误包含 `matrix` 族与 `cases`，吞掉首单元格 `[t]`/`[b]`/`[c]`
- **位置**：[src/parser/commandTable.ts:195-206](src/parser/commandTable.ts#L195-L206)、[src/parser/objectFactory.ts:109-126](src/parser/objectFactory.ts#L109-L126)
- **复现输入**：`"\begin{bmatrix}[t] & 1 \\ 2 & 3 \end{bmatrix}"` 光标位于 `[t]` 后（`relPos = 18`）按 Backspace；`"\begin{cases}[c] & x \end{cases}"`（同样影响 `matrix`、`pmatrix`、`Bmatrix`、`vmatrix`、`Vmatrix`）。
- **根因**：`ENV_OPTIONAL_HEADER_ARGS` 误列入不支持可选 `[t]`/`[b]`/`[c]` 位置参数的 `matrix` 族与 `cases`（同时漏掉了实际支持的 `alignedat`）。实测 `openCoreTo` 被推进至 `"\begin{bmatrix}[t]"`，`relPos = 18` 退格返回 `{from: 0, to: 45}`。
- **影响**：首单元格恰好为 `[t]` / `[b]` / `[c]` 时，该表达式从子节点与彩虹括号中消失、无法跳转进入，其后退格直接删除整个矩阵/环境。

#### P-08｜Medium｜Confirmed｜带星号变体命令 `\operatorname*{...}` / `\hspace*{...}` / `\vspace*{...}` 无法匹配命令签名（合并 `VM-09`）
- **位置**：[src/parser/commandTable.ts:80,103-105](src/parser/commandTable.ts#L80)、[src/parser/bracketBuilders.ts:163-185](src/parser/bracketBuilders.ts#L163-L185)、[src/parser/objectFactory.ts:46-79](src/parser/objectFactory.ts#L46-L79)、[src/visual/renderTexBuilder.ts:320-322](src/visual/renderTexBuilder.ts#L320-L322)、[src/visual/bracelessNormalizer.ts:53-57](src/visual/bracelessNormalizer.ts#L53-L57)
- **复现输入**：`"\operatorname*{argmax}"`（末尾 `relPos = 22` 按 Backspace 或在可视化数学模式渲染）、`"\hspace*{1em}"` / `"\vspace*{1em}"`。
- **根因**：`*` 被分词为独立 `atom`，插在命令名与 `{` 之间；`matchCommandSignatureSlots` 紧接命令名期待 `{` 导致匹配失败返回 `null`。命令退化为独立 `WordObject`，`raw` 保护失效；可视化层 `renderTexBuilder.ts:320-322` 经 `isIncompleteCommandWord` 命中 `sig.mandatory > 0`，强制输出 `mjx-sl-raw` 等宽字面量。
- **影响**：末尾退格仅删 `{argmax}` 残留 `\operatorname*`；`raw` 槽位内 `|`/括号按数学模式处理；可视化模式下标准常用语法 `\operatorname*{argmax}` 显示为 `\operatorname * argmax` 源码盒。

#### P-09｜Low｜Confirmed｜`ENV_MANDATORY_HEADER_ARGS` 遗漏 `subarray`，列格式内 `|` 误标红
- **位置**：[src/parser/commandTable.ts:187-192](src/parser/commandTable.ts#L187-L192)
- **复现输入**：`"\begin{subarray}{c|c} a \\ b \end{subarray}"`（开启 `parseAmbiguousBars`）。
- **根因**：`ENV_MANDATORY_HEADER_ARGS` 仅含 `array`、`alignat`、`alignat*`、`alignedat`，遗漏同样接收强制 `{...}` 列对齐头的 `subarray`，导致 Pass-2 未跳过 `{c|c}`。实测 `oddBarSpans` 误报 `[18, 19)`。
- **影响**：列对齐头里的 `|` 被误标红为奇数竖线，且可被拆散编辑。

---

### 2. 输入引擎与触发集成层（`src/input/*` + `smartInput` / `mathTriggerRunner` / `keybindHijack`，14 项：High 3 / Medium 5 / Low 6）

#### I-01｜High｜Confirmed｜`js-cmd-space` 因内置命令表缺失常用 AMS/MathJax 命令而将手输命令从中间拆断
- **位置**：[src/input/defaultJsRules.ts:105-111](src/input/defaultJsRules.ts#L105-L111)、[src/input/commandCatalog.ts:12-56](src/input/commandCatalog.ts#L12-L56)
- **复现输入**：在数学模式逐字符手输以下 30 个合法 LaTeX/MathJax 命令（复核 30/30 全数复现）：
  - `\cancelto` → `\cancel to`、`\circlearrowleft` → `\circ learrowleft`、`\circlearrowright` → `\circ learrowright`
  - `\circeq` → `\circ eq`、`\circledast` → `\circ ledast`、`\circledcirc` → `\circ ledcirc`
  - `\bigtriangleup` / `\bigtriangledown` → `\big triangle...`
  - `\leftarrowtail` / `\rightarrowtail` → `\leftarrow tail` / `\rightarrow tail`
  - `\rightsquigarrow` → `\right \sqrt{}uigarrow`（实测复核修正；额外触发 `root-2` 破坏公式）
  - `\rightrightarrows` / `\leftleftarrows` / `\leftrightarrows` → 被拆分
  - `\trianglelefteq` / `\trianglerighteq` → 被拆分
  - `\subseteqq` / `\supseteqq` / `\subsetneqq` / `\supsetneqq` → 末尾拆出空格 ` q`
  - `\approxeq` → `\approx eq`、`\doteqdot` → `\doteq dot`
  - `\divideontimes` → `\div \mathrm{id}ontimes`（额外触发 `fn-id`）
  - `\precsim` / `\succsim` / `\preccurlyeq` / `\succcurlyeq` / `\precapprox` / `\succapprox` → `\prec` / `\succ` 后插空格
  - `\operatornamewithlimits` → `\operatorname withlimits`
- **根因**：`CMD_AUTO_SPACE_CODE` 对任意 `isKnownCommand(cmd) && !isCommandPrefix(cmd + ctx.key)` 的输入直接插空格，而上述较长命令未收录进 `STANDARD_MATH_COMMAND_GROUPS` / `COMMAND_SIGNATURES`。
- **影响**：无法正常手输这些常见数学命令，且部分命令（如 `\rightsquigarrow`、`\divideontimes`）连带误触发结构规则破坏公式。

#### I-02｜High｜Confirmed｜`isInTextModeSlot` 忽略 `slot.raw`，`\href`/`\label`/`\textcolor` 等原始参数槽内误触发数学规则
- **位置**：[src/input/contextBuilder.ts:81-117](src/input/contextBuilder.ts#L81-L117)
- **复现输入**：
  1. `$\href{https:}{y}$` 首槽位（`pos=12`）输入 `/` → 展开为 `\frac{}{}`
  2. `$\label{sec:a}$` 内（`pos=12`）输入 `_` / `/` → 展开为 `_{}` / `\frac{}{}`
  3. 未闭合态 `\href{https:` 输入 `/`、`\label{sec:a` 输入 `_`、`\textcolor{a` 输入 `/` 同理误触发。
- **根因**：`bracketBuilders.ts:40` 仅对 `mode === "text"` 设 `slot.textMode = true`，对 `mode === "raw"` 标记 `slot.raw = true`；但 `isInTextModeSlot` 只判断了 `slot.textMode` 与 `isTextModeCommand(tok.text)`（对比 `autoDelimResolver.ts:152` 已同时跳过 `slot.textMode || slot.raw`）。
- **影响**：URL、引用标签、颜色名、CSS 样式、长度参数等原始槽内输入 `/`、`_`、`^`、`oo` 或函数名会被替换为 LaTeX 数学结构。

#### I-03｜High｜Confirmed｜双键 Chord 前缀拦截未校验规则作用域/守卫，劫持全文原生快捷键
- **位置**：[src/editor/smartInput.ts:325-368](src/editor/smartInput.ts#L325-L368)
- **复现输入**：添加 `scope: "math"`、`triggerMode: "hotkey"`、`hotkey: "Mod+K M"` 规则，然后在普通 Markdown 正文或代码块内（`inMath === false`）按 `Mod+K`（Obsidian“插入链接”）。
- **根因**：`tryExecuteSmartInputKeydown` 只要 `comboVariants.some((c) => compiled.chordPrefixes.has(c))` 就直接 `preventDefault()` + `stopPropagation()`，未检查该前缀下是否存在任何满足当前上下文守卫的规则。
- **影响**：任意数学专用双键规则都会在非数学正文、代码块、`\text{}` 等无可用规则处吞掉前缀键，阻断 Obsidian 或其他插件的原生快捷键。

#### I-04｜Medium｜Confirmed｜链式箭头正则 `rx-chain-*` 未校验反斜杠奇偶性且关闭 `excludeInCommand`
- **位置**：[src/input/defaultRules.ts:56-84](src/input/defaultRules.ts#L56-L84)
- **复现输入**：数学模式（如 `align`）换行 `\\` 后紧跟普通文本：`\\le=` → `\Leftarrow`、`\\le>` → `\Leftrightarrow`、`\\leftarrow>` → `\leftrightarrow`（`unicode` 模式下 `\\le=` → `⇐`）。
- **根因**：三条规则设置 `guards: { excludeInCommand: false }` 绕过 `slicesBackslashToken`，且正则未校验前导反斜杠个数为偶数（对比 `UNESCAPED_CMD_TAIL_RE` 均检查 `(?:^|[^\\])(?:\\\\)*`）。
- **影响**：`\\` 换行符被误吞并替换成箭头命令，破坏多行公式结构。

#### I-05｜Medium｜Confirmed｜`formatTexForMathJax` 空花括号正则漏掉相邻第二组 `{}`
- **位置**：[src/input/previewEvaluator.ts:15](src/input/previewEvaluator.ts#L15)
- **复现输入**：`evaluateRulePreview(fracSlashRule, "latex")`（`replacement: "\\frac{$0}{}"`）→ 返回 `{ tex: "\\frac{\\square}{}" }`；`"{}{}"` → `"{\\square}{}"`；`"x{}{}{}"` → `"x{\\square}{}{\\square}"`。
- **根因**：
  ```ts
  tex = tex.replace(/(^|[^\\])((?:\\\\)*)\{\}/g, "$1$2{\\square}");
  ```
  `[^\\]` 在第一轮消费了前置字符，下一轮从紧邻的第二个 `{` 开始时既不匹配 `^` 又吃掉了第二个 `{` 本身。
- **影响**：设置面板中 `frac-slash` 及其他相邻多槽命令预览缺少分母/后续槽位的 `\square` 占位符。

#### I-06｜Medium｜Confirmed｜非 macOS 下 `keyboardEventToCombo` 忽略 `ev.metaKey`
- **位置**：[src/input/keybindUtils.ts:175-189](src/input/keybindUtils.ts#L175-L189)、[src/editor/keybindHijack.ts:16-28](src/editor/keybindHijack.ts#L16-L28)
- **复现输入**：Windows/Linux（`isMac = false`）下 `keyboardEventToCombo({ key: "Backspace", metaKey: true }, false)` → `"Backspace"`；同理 `Win+Tab` / `Win+Space` / `Win+E` 返回无修饰单键。
- **根因**：非 macOS 分支既未把 `ev.metaKey` 加入 `mods`，也未返回 `null`；`keybindHijack.ts` 也未额外过滤 `event.metaKey`。
- **影响**：未被 OS 拦截的 `Win/Super + 键` 会误触发 `smartBackspace`、`smartJump` 或自定义单键/确认键规则。

#### I-07｜Medium｜Confirmed｜`keydown` 与 `inputHandler` 对 `Shift+字母`/`Shift+Space` 确认键语义不一致
- **位置**：[src/editor/smartInput.ts:203-221](src/editor/smartInput.ts#L203-L221)、[src/input/keybindUtils.ts:150-156,185-189](src/input/keybindUtils.ts#L150-L156)
- **复现输入**：配置 `triggerMode: "confirm"`、`confirmKey: "A"`（或 `"Space"`）、`trigger: "x"`，光标在 `$x$|` 按 `Shift+A`（或 `Shift+Space`）。
- **根因**：`keyboardEventToCombo` 返回 `"Shift+A"` / `"Shift+Space"` 不匹配而放行；紧接着 `inputHandler` 的 `textCharToConfirmKey` 仅收到字符 `"A"` / `" "`，返回 `"A"` / `"Space"` 并误命中。
- **影响**：按下 `Shift+A` / `Shift+Space` 会绕过修饰键约束误触发无 `Shift` 的确认规则并吞掉输入字符。

#### I-08｜Low（原 Medium）｜Confirmed｜`js-math-delim` 在转义 `\$` 紧邻空行内公式 `$|$` 时拒绝升级为块级公式
- **位置**：[src/input/defaultJsRules.ts:12-23](src/input/defaultJsRules.ts#L12-L23)
- **复现输入**：文档 `a \$$$`，光标第 5 位（`ctx.before = "a \\$$"`, `ctx.after = "$"`, `ctx.inMath = true`, `ctx.tree.source = ""`），输入 `$` 或 `￥`，规则返回 `null`。
- **根因**：`isSingleBefore` 仅判 `ctx.before.endsWith("$") && !ctx.before.endsWith("$$")`，未检查倒数第二个 `$` 是否被奇数个反斜杠转义（且 `ctx.inMath === false` 时会错误进入 `needSpace` 分支插入 `" $$"`）。
- **影响**：在字面 `\$` 紧邻处新建并双击 `$` 无法升级为 `$$\n\n$$`。
- **复核注记**：触发前提较窄（需字面量 `\$` 紧邻空 `$|$`），常规升级不受影响，下调为 Low。

#### I-09｜Medium｜Likely｜IME 兜底通道 `extractComposeCommit` 丢弃带 preedit 替换的 `compositionend` 提交
- **位置**：[src/editor/mathTriggerRunner.ts:86-114](src/editor/mathTriggerRunner.ts#L86-L114)、[src/editor/smartInput.ts:376-403](src/editor/smartInput.ts#L376-L403)
- **复现输入**：通过拼音/日文/韩文 IME 先产生 preedit，再选候选词替换提交（`userEvent: "input.type.compose"` 且 `fromA < toA`）。
- **根因**：`extractComposeCommit` 仅在 `fromA === toA` 时记录 `insertFrom`/`inserted`，否则保持 `-1` 并返回 `null`。
- **影响**：此类 IME 提交路径下，`￥` 数学定界符入口及智能输入/跳转/删除触发器会静默失效。

#### I-10｜Low｜Confirmed｜`evaluateRulePreview` 正则预览跳过守卫校验，与实际执行不一致
- **位置**：[src/input/previewEvaluator.ts:132-146](src/input/previewEvaluator.ts#L132-L146)
- **复现输入**：`rx-bf` 设 `exampleInput: "xbfy"` 预览返回 `\mathbf{y}` 而实际返回 `null`；`rx-fast-sup` 设 `"\pw2"` 预览返回 `x^{2}` 而实际不触发。
- **根因**：regex 预览直接 `re.exec(rule.exampleInput)`，未复用 `wordBoundary`、`inTextMode`、`inCommandTyping`、`inEnvName`、`slicesBackslashToken` 等守卫。
- **影响**：规则编辑器可能展示“匹配成功”但编辑器内实际不会触发的误导预览。

#### I-11｜Low｜Confirmed｜自定义 `rule.preview` 含 Unicode 时在 `latex` 方言下未归一为 LaTeX
- **位置**：[src/input/previewEvaluator.ts:117-120](src/input/previewEvaluator.ts#L117-L120)
- **复现输入**：`scope: "math"`、`preview: "α + β"` 在 `dialect: "latex"` 下返回 `{ tex: "α + β", rawOutput: "\\alpha + \\beta" }`。
- **根因**：直接把 `rule.preview` 原样作为 `tex` 返回，未像其他分支一样经 `toCanonicalLatex` 转换。
- **影响**：若 `preview` 含 MathJax 不直接支持的 Unicode 符号（如 `∥`），预览渲染与实际输出表现不一致。

#### I-12｜Low｜Confirmed｜`collectRuleHelpers` 混入 `scope: "text"` 规则且不校验反斜杠奇偶性；触发器上下文未注入该结果
- **位置**：[src/input/ruleCompiler.ts:62-75](src/input/ruleCompiler.ts#L62-L75)、[src/input/commandCatalog.ts:58](src/input/commandCatalog.ts#L58)、[src/editor/mathTriggerRunner.ts:67-76](src/editor/mathTriggerRunner.ts#L67-L76)
- **复现输入**：添加 `scope: "text"` 规则 `replacement: "\\myCustomTextWord"` 后 `isKnownCommand("\\myCustomTextWord")` 为 `true`；`\\\\foo` 中会误提取 `\foo`；JS 触发器调用 `ctx.helpers.isKnownCommand` 看不到自定义命令。
- **根因**：`collectRuleHelpers` 未过滤 `scope === "text"` 且 `LATEX_CMD_RE` 未排除偶数反斜杠前缀；`mathTriggerRunner.ts` 未传入 `RuleStore` 的 `helpers`。
- **影响**：文本规则污染数学区 `js-cmd-space` 分词；JS 触发器与输入规则命令表不一致。

#### I-13｜Low｜Confirmed｜`smartInput` 与 `keybindHijack` 的 `keydown` 守卫未检查 `event.keyCode === 229`
- **位置**：[src/editor/smartInput.ts:271-279](src/editor/smartInput.ts#L271-L279)、[src/editor/keybindHijack.ts:19-21](src/editor/keybindHijack.ts#L19-L21)（跨层关联 `VE-02`）
- **复现输入**：部分 IME / Android WebView / Safari WebKit 组合输入中出现 `event.isComposing === false`、`view.composing === false` 但 `event.keyCode === 229` 的按键事件。
- **根因**：两处仅检查 `view.composing || event.isComposing`。
- **影响**：特定时序下可能抢先触发并 `preventDefault()` 干扰组合按键。

#### I-14｜Low｜Confirmed｜用户自定义正则无 ReDoS 防护、JS 回调无执行超时保护
- **位置**：[src/input/validation.ts:154](src/input/validation.ts#L154)、[src/input/triggerEngine.ts:62](src/input/triggerEngine.ts#L62)（字段类型校验缺失见 `S-11`）
- **复现输入**：用户导入或编写回溯型正则（如 `(a+)+b`）或含死循环的自定义 JS 规则/触发器。
- **根因**：正则与 `new Function` 编译时无复杂度或运行超时保护，每次按键与预览均在主线程同步执行。
- **影响**：误写或恶意规则会导致编辑器主线程卡顿或假死。

---

### 3. 主入口与编辑器核心（`src/main.ts` + `src/editor/*.ts`，8 项：High 0 / Medium 3 / Low 5）

#### E-01｜Medium｜Confirmed｜后台 `syntaxTree` 解析完成时，`oddBarHighlight`、`rainbowBrackets`、`inlineMathPreview` 不刷新
- **位置**：[src/editor/oddBarHighlight.ts:53-64](src/editor/oddBarHighlight.ts#L53-L64)、[src/editor/rainbowBrackets.ts:85-108](src/editor/rainbowBrackets.ts#L85-L108)、[src/editor/inlineMathPreview.ts:189-216](src/editor/inlineMathPreview.ts#L189-L216)、[src/editor/inlineMathPreviewState.ts:39-58](src/editor/inlineMathPreviewState.ts#L39-L58)（跨层关联 `VE-07`）
- **复现输入**：打开超长 Markdown 文档并跳转至尚未解析的后部区域；后台解析派发 `Language.setState`（`docChanged === false`、`viewportChanged === false`、`selection === undefined`，仅 `syntaxTree` 更新）。
- **根因**：上述视图插件与 `classifyInlinePreviewTransition` 均未检查 `syntaxTree(update.startState) !== syntaxTree(update.state)`。
- **影响**：长文档异步解析完成后，彩虹括号、奇数竖线高亮与行内公式预览浮窗漏渲染，须等下次编辑/滚动/移动光标才出现。

#### E-02｜Low（原 Medium）｜Confirmed（REAL_EDGE）｜`onload()` 缺少卸载守卫，异步加载期间卸载插件仍继续初始化与注册
- **位置**：[src/main.ts:103-119](src/main.ts#L103-L119)（对比 `onunload()` `:286-290`）
- **复现输入**：慢盘或移动端启动/热重载过程中，在 `await this.loadSettings()` 或 `await Promise.all([ruleStore.load, triggerStore.load])` 尚未 resolve 时禁用/卸载插件。
- **根因**：`onload()` 在 `await` 之后无卸载标志检查，`onunload()` 亦未置位该标志。
- **影响**：`onunload()` 清理后恢复执行的 `onload()` 仍会修改全局 locale、弹出 `Notice`、向 `editorExtensions` 推入扩展，并在已卸载实例上调用 `setupEditorExtensions()`、`registerCommands()`、`addSettingTab()`。
- **复核注记**：Obsidian 的 `Component.register()` 对已卸载实例会立即执行清理回调，无持久化资源泄漏；残留主要为全局 locale、`Notice` 与重复初始化开销，下调为 Low。

#### E-03｜Medium｜Confirmed｜多窗口（Popout）切换焦点时，`syncVisualKeymapScope` 误弹出另一窗口的快捷键 `Scope`（合并 `VE-17`）
- **位置**：[src/main.ts:255-284](src/main.ts#L255-L284)（调用点 [src/editor/visual/visualWidgetSession.ts:107,168-170](src/editor/visual/visualWidgetSession.ts#L168-L170)）
- **复现输入**：主窗口 `win1` 与弹出窗口 `win2` 均打开含公式笔记；先聚焦 `win1` proxy，再直接点击聚焦 `win2` proxy，随后 `win1` 触发 `blur` 或 Widget `destroy()`。
- **根因**：失焦分支仅判断 `ownerDoc?.activeElement?.classList?.contains(VISUAL_PROXY_CLASS)`，未校验 `ownerDoc?.defaultView === this.visualKeymapScopeWin`。
- **影响**：误弹出 `win2` 正在依赖的 `visualKeymapScope`，Obsidian 根 `Scope` 重新抢占当前公式编辑快捷键。

#### E-04｜Medium｜Confirmed｜`mathJaxCacheCore.ts` 将 `<mjx-merror>` 渲染错误永久写入 LRU 缓存且无失效机制
- **位置**：[src/editor/mathJaxCacheCore.ts:143-179](src/editor/mathJaxCacheCore.ts#L143-L179)（调用方 `visualMathField.ts:212`、`visualMathInteractions.ts:39`）
- **复现输入**：打开含自定义宏（如 `$\myvec{x}$`）的笔记，在其 `\newcommand` 或按需 TeX 扩展尚未被 MathJax 加载前触发 `canRenderMathJaxTex`；随后宏已注册且原生可正常渲染。
- **根因**：`getOrRenderTexEntry` 将 `hasError: true` 的条目与正常条目同等长期缓存在 512 容量的 `texDomCache` 中，无 TTL 或运行时失效接口（仅 `onunload()` 清空）。
- **影响**：被逐出缓存或重载插件前，`canRenderMathJaxTex` 持续返回 `false` 永久阻止可视化与被动渲染，行内/设置预览持续展示旧 `<mjx-merror>`。

#### E-05｜Low｜Likely｜`onSpecialSettingsChanged` 仅遍历 `MarkdownView`，不刷新 Canvas 等非 `MarkdownView` 编辑器
- **位置**：[src/main.ts:234-241](src/main.ts#L234-L241)
- **复现输入**：在 Canvas 卡片内编辑公式时修改 `parseAmbiguousBars`、`rainbowBracketsEnabled`、`rainbowBracketColors`、`inlineMathPreview` 或 `visualMathEnabled`。
- **根因**：`iterateAllLeaves` 中过滤了 `!(leaf.view instanceof MarkdownView)`，而 `registerEditorExtension` 同样作用于 Canvas 嵌入式 CM6。
- **影响**：非 `MarkdownView` 编辑器在设置变更后保持旧状态直到下次文档/选区/视口变更。

#### E-06｜Low｜Confirmed｜超限（>200 行或 >10,000 字符）已闭合 `$$...$$` 块在开界 `$$|` 退格会整对删除 `$$`
- **位置**：[src/editor/mathRegion.ts:91-109](src/editor/mathRegion.ts#L91-L109)（联动 `mathRegionScan.ts:144-151`）
- **复现输入**：编写已闭合但超 200 行或 10,000 字符的 `$$...$$` 块，光标置于首行开界后（`$$|`）按 Backspace。
- **根因**：`finalizeMathRegion` 触发熔断返回 `null`，`findEmptyMathBlockDeleteSpan` Case 2 未区分“未闭合”与“超限熔断返回 `null`”，直接返回 `{ from: pos - 2, to: pos }`。
- **影响**：预期删除一个 `$`，实际一次性删除开界 `$$` 留下大段裸公式与孤立闭合 `$$`。

#### E-07｜Low｜Confirmed｜空数学对回退检测（`$|$`/`$$|$$`）未排除 Obsidian 注释 `%%...%%`，且在未解析区误判代码块/Frontmatter
- **位置**：[src/editor/mathRegion.ts:191-246](src/editor/mathRegion.ts#L191-L246)、[src/editor/mathRegionScan.ts:41-59](src/editor/mathRegionScan.ts#L41-L59)
- **复现输入**：`%% $$ %%`（光标 `$|$`）或 `%% $$$$ %%`（光标 `$$|$$`）；或长文档未解析边界外（`pos > syntaxTree(state).length`）的代码块/Frontmatter 中的 `$$` / `$$$$`。
- **根因**：`isInCodeOrFrontmatter` 仅检查 `"code"` 与 `"frontmatter"`（漏 `"comment"`）；且未解析区域返回 `Document` 使守卫返回 `false`，进而落入纯文本空对回退。
- **影响**：注释或未解析代码块中的 `$|$`/`$$|$$` 被误识别为空数学区并触发智能输入或整对退格删除。

#### E-08｜Low｜Confirmed｜`smart-backspace` 命令在可视化选区删除路径缺 IME 守卫；切语言后命令面板名称不更新
- **位置**：[src/main.ts:90-92,193-228](src/main.ts#L193-L228)、[src/editor/visual/visualEditSession.ts:156-167](src/editor/visual/visualEditSession.ts#L156-L167)
- **复现输入**：可视化数学模式存在选区且 `view.composing === true` 时触发 `smart-backspace` 命令；或在设置页动态切换语言。
- **根因**：`executeVisualDeleteSelectionIfInsideMath` 缺少 `view.composing` 守卫（`visualEditSession.ts:161`）；`registerCommands()` 仅在 `onload()` 静态求值一次 `t(...)`。
- **影响**：IME 合成态下调用该命令可能中断合成直接删选区；切语言后命令面板名称滞留旧语言直至重载插件。
- **复核注记**：可视化模式下 IME 合成实际发生在隐藏的 `.sl-visual-proxy` `<textarea>` 中（由 `VisualProxyAdapter.composing` 跟踪），而非外层 CM6 `view.contentDOM`，修复时需一并检查代理输入态。

---

### 4. 可视化纯模型层（`src/visual/`，11 项：High 1 / Medium 7 / Low 3）

#### VM-01｜High｜Confirmed｜`\text{...}` 内已转义 LaTeX 控制符号被二次转义，渲染出多余反斜杠
- **位置**：[src/visual/renderTexBuilder.ts:190-207](src/visual/renderTexBuilder.ts#L190-L207)（核心行 `:201-204`）
- **复现输入**：`\text{50\%}`、`\text{\$5}`、`\text{a \& b}`、`\text{foo\_bar}`、`\text{\#1}`、`\text{a\ b}`、`\text{a\,b}`、`\text{a \\ b}`。
- **根因**：`renderTextSlotBody` 对所有非 `bracket` 子节点无区分调用 `escapeLatexLiteralText(raw)`，而词法器将 `\%`/`\$`/`\&`/`\_`/`\#` 等读作 `WordObject`，导致 `\%` 被二次转义为 `\textbackslash{}\%`（裸 `AtomObject` 如 `\text{foo_1}` 的 `_` 仍应保持转义）。
- **影响**：日常文本槽中的百分号、美元符、下划线、与号、井号、控制空格等均错误渲染出字面量反斜杠。

#### VM-02｜Medium（原 High）｜Confirmed（REAL_EDGE）｜`findContainerPath` 在无花括号命令角标右边界误判光标仍在槽位内部
- **位置**：[src/visual/selectionModel.ts:160-188](src/visual/selectionModel.ts#L160-L188)（核心行 `:174`）
- **复现输入**：`src = "x_\\frac{1}{2}+y"`，光标/探测偏移 `relPos = 13`（紧接 `x_\frac{1}{2}` 后、`+` 前）；同理适用于 `a_\mathbb{R}+b`（`relPos = 11`）、`\frac{x_\frac{1}{2}}{y}` 及末尾无空格公式。
- **根因**：无花括号命令角标的 `slot.bodyTo === slot.closeTo === bracket.coreTo`，`findContainerPath` 用闭区间 `relPos >= slot.bodyFrom && relPos <= slot.bodyTo` 判断，导致 `relPos === 13` 错误下钻进槽 `"2:0"`。
- **影响**：在 `relPos = 13` 处 `Shift+Right` 向左选中 `x_\frac{1}{2}`、`Shift+Left` 选 `\frac{1}{2}` 丢失 `x_`、`SelectAll` 仅选 `\frac{1}{2}`、`resolveObjectSelectionAtOffset(13)` 选 `\frac{1}{2}` 而非 `+`、`resolveStructuralSelection(13, 14)` 扩选为 `x_\frac{1}{2}+`。主要影响直调纯模型 API 或异步规范化尚未落盘/存在非空选区的窗口期。
- **复核注记**：正常可写编辑时，`visualMathInteractions.ts:58-74,359-402` 会自动归一化为 `x_{\frac{1}{2}}+y`，仅只读/IME/非空选区/微任务前窗口或直调模型可达，下调为 Medium。

#### VM-03｜Medium｜Confirmed｜无花括号角标绕过 `UNSAFE_BLOCK_COMMANDS` 与 `isIncompleteCommandWord` 校验（另漏裸 `\not`）
- **位置**：[src/visual/renderTexBuilder.ts:124-150,278-290,313-324](src/visual/renderTexBuilder.ts#L124-L150)、[src/visual/bracelessNormalizer.ts:30-67](src/visual/bracelessNormalizer.ts#L30-L67)
- **复现输入**：`x_\over`、`x_\def`、`x_\choose`、`x_\let`、`x_\newcommand`、`x_\middle|`、`x_\not`、`f'^\over`、`f'^\middle|`、`f'^\not`、`a + \not`。
- **根因**：`tryBuildScript` 产出带前缀的 `WordObject.text`（如 `"_\\over"`、`"^\\middle|"`），`findUnsafeInList` 直接查 `UNSAFE_BLOCK_COMMANDS.has(obj.text)` 无法匹配；`INCOMPLETE_PREFIX_COMMANDS` 漏收 `"\\middle|"` 与 `"\\not"`，也不排除 `UNSAFE_BLOCK_COMMANDS`。
- **影响**：规范化器会将其包成 `x_{\over}` / `x_{\middle|}` / `x_{\not}`，渲染器返回 `{ ok: true }` 并原样放进 `\class{mjx-sl-sc ...}{...}`，绕过安全宏拦截并破坏 MathJax 渲染。

#### VM-04｜Medium｜Confirmed｜`\text{...}` 内的 `\color{red}` 被 `\class{...}{...}` 隔离导致着色失效，且三层 marker 不一致
- **位置**：[src/visual/renderTexBuilder.ts:199-200](src/visual/renderTexBuilder.ts#L199-L200)、[src/visual/caretModel.ts:105-108](src/visual/caretModel.ts#L105-L108)、[src/visual/selectionOps.ts:102](src/visual/selectionOps.ts#L102)
- **复现输入**：`\text{\color{red}hi}`。
- **根因**：`renderTextSlotBody` 未判断 `isInvisibleModifier`，把 `\color{red}` 关进独立 `\class{mjx-sl-o mjx-sl-id-2}{\color{red}}` 组内；`caretModel` 又回退生成零宽幽灵停靠点 `mjx-sl-id-2`；`selectionOps` 则直接跳过 `isInvisibleModifier`。
- **影响**：`\text{\color{red}hi}` 着色失效，且光标停靠点与选区 marker 模型自相矛盾。

#### VM-05｜Medium｜Confirmed｜非分隔符路径下仅含不可见修饰符的槽位/公式不渲染占位符，光标退化到公式中心
- **位置**：[src/visual/renderTexBuilder.ts:358-375](src/visual/renderTexBuilder.ts#L358-L375)、[src/visual/caretModel.ts:178-221](src/visual/caretModel.ts#L178-L221)
- **复现输入**：`\frac{\color{red}}{b}`、`\frac{\displaystyle}{b}`、`x_{\color{red}}`、`\color{red}`、`\displaystyle`、`\begin{aligned}\hline\end{aligned}`。
- **根因**：无 `&`/`\\` 分隔符分支中，`renderObjectList` 与 `collectList` 仅检查 `objects.length === 0`，未像 `splitSeparatedCells` 那样检查“仅含不可见修饰符”。
- **影响**：槽位无 `\phantom{x}` 占位符而坍缩不可见；光标停靠点无 marker，`geometryMap` 回退到整个 `\frac` 的 `contentRect` 中心。

#### VM-06｜Medium｜Confirmed｜`\middle|` 在 `\left...\right` 外透传导致报错回退；在 `\right` 前产生无 marker 光标停靠点
- **位置**：[src/visual/renderTexBuilder.ts:305-307](src/visual/renderTexBuilder.ts#L305-L307)、[src/visual/caretModel.ts:223-232](src/visual/caretModel.ts#L223-L232)
- **复现输入**：未配对 `a \middle| b`；或末尾无可见兄弟 `\left( a \middle| \right)`、`\left( a \middle| \middle| b \right)`。
- **根因**：`renderObject` 在 `isIncompleteCommandWord` 前命中 `isMiddleDelimWord` 并无条件输出 `\middle| `；`collectList` 对其推送 `leftMarkers: []` 停靠点，紧邻 `\right)` 时 `rightMarker` 亦为 `undefined`。
- **影响**：孤立 `\middle|` 触发 MathJax 报错并迫使整块回退源码；`\left( a \middle| \right)` 光标跳至公式正中。

#### VM-07｜Medium｜Confirmed｜双击/长按全空矩阵单元格直接选中结构分隔符 `&` / `\\`
- **位置**：[src/visual/selectionCommands.ts:213-218](src/visual/selectionCommands.ts#L213-L218)
- **复现输入**：`\begin{bmatrix} & \\ \end{bmatrix}` 双击/长按空单元格，或 `\begin{bmatrix} a &  & b \end{bmatrix}` 中间空单元格。
- **根因**：相邻单元均为分隔符时，`idx` 仍停在 `&` / `\\` 上并直接返回；`a &  & b` 实测因先左后右逻辑越过空单元格向左跳选 `a `（`[16, 18)`，原记误写为 `b`）。
- **影响**：对返回选区执行删除/剪切/覆盖会直接删除 `&` 或 `\\`，破坏矩阵行列结构。

#### VM-08｜Medium｜Confirmed｜数学模式双击/长按数字串未检查空白间隙，跨空格/换行合并选中
- **位置**：[src/visual/selectionCommands.ts:65-68,225-228](src/visual/selectionCommands.ts#L65-L68)
- **复现输入**：`12 34`、`1\n2`（以及 `12_{3}` 双击 `_{3}` 会拆开 `12` 返回 `2_{3}`）。
- **根因**：`isDigitUnit` 仅检查首对象是否为 `[0-9]` 原子，忽略数学模式被前实体吸收的空白（`coreTo < to`）。
- **影响**：双击 `12 34` 中的 `1` 会跨空格错误选中 `12 34`（或 `1\n2`）。

#### VM-10｜Low｜Likely｜`\text{...}` 内的 Unicode 数学定界符及数学命令直接输出到文本模式
- **位置**：[src/visual/renderTexBuilder.ts:116-122,199-200](src/visual/renderTexBuilder.ts#L116-L122)
- **复现输入**：`\text{⟨a⟩}`、`\text{⌊a⌋}`、`\text{⌈a⌉}`、`\text{\frac{1}{2}}`、`\text{\left(a\right)}`、`\text{\begin{cases}a & b\end{cases}}`。
- **根因**：`renderDelimText` 在 `slot.textMode === true` 时仍将 `⟨`/`⟩`/`⌊`/`⌋`/`⌈`/`⌉` 转为 `\langle` 等数学命令；`renderTextSlotBody` 也把文本槽内解析出的数学命令原样交给 `renderBracket`。
- **影响**：视 MathJax 4 `textmacros` 严格程度可能产生错误节点并回退源码，或渲染不一致。

#### VM-11｜Low｜Confirmed｜`raw` 槽位（如 `\class{mjx-sl-id-N}{...}`）未隔离内部哨兵 CSS 类名
- **位置**：[src/visual/renderTexBuilder.ts:259-262](src/visual/renderTexBuilder.ts#L259-L262)、[src/editor/visual/geometryMap.ts:68-77,126-161](src/editor/visual/geometryMap.ts#L68-L77)（原记误标为 `visualTreeModel.ts:24-45`）
- **复现输入**：`\class{mjx-sl-o mjx-sl-id-3}{a} + b`（实测 `mjx-sl-id-3` 实际碰撞对象为 `+`，原记误写为 `b`）。
- **根因**：`slot.raw` 原样透传，而 `measureVisualGeometry` 按 `.mjx-sl-o, .mjx-sl-sc, .mjx-sl-ph` 和 `mjx-sl-(id|do|dc|sc|ph|sp)-*` 类名合并矩形。
- **影响**：极少数含 `mjx-sl-*` 类名的公式发生 bounding box 错误合并，导致光标与选区框错位。

#### VM-12｜Low｜Confirmed｜`collectTextSlotSegments` 将 `\text{...}` 内的 `\r\n` 拆为两个独立空格片段
- **位置**：[src/visual/visualTreeModel.ts:172-194](src/visual/visualTreeModel.ts#L172-L194)
- **复现输入**：`\text{a\r\nb}`。
- **根因**：`pushSpaces` 按单 UTF-16 code unit 遍历 `[from, to)`，未将 `\r\n` 视为单个换行空白。
- **影响**：渲染两个 `\ ` 并在 `\r` 与 `\n` 之间产生停靠点（CM6 通常已归一化换行，主要影响直调纯层 API）。

---

### 5. 可视化 CM6 集成层（`src/editor/visual/`，18 项：High 2 / Medium 11 / Low 5）

#### VE-01｜High｜Confirmed｜Widget 替换销毁时焦点反弹回即将移除的旧 proxy，导致焦点坠落至 `document.body`（`pl_83` 关联）
- **位置**：[src/editor/visual/visualWidgetSession.ts:160-178](src/editor/visual/visualWidgetSession.ts#L160-L178)、[src/editor/visual/visualEditorFocusBridge.ts:89-95,124-129](src/editor/visual/visualEditorFocusBridge.ts#L89-L95)、[src/editor/visual/visualMathInteractions.ts:176-178,349-357](src/editor/visual/visualMathInteractions.ts#L349-L357)
- **复现输入**：可视公式 `.sl-visual-proxy` 持焦时发生 Widget 替换（如 `blockFrom` 前方被撤销/外部编辑改写致 `canReuseFor` 返回 `false`、inline/block 切换或 `refreshVisualMathEffect`），且 `isVisualActive()` 仍为 `true`。
- **根因**：`destroy()` 先调用 `this.proxy.destroy()`（仅设 `destroyed = true`，未移除 `.sl-visual-proxy` 类名或 DOM）；随后 `handoffVisualFocusOnDestroy()` 无抑制地调用 `focusContentDomSync(view)`；同步触发 `onContentFocus` → `syncProxyFocus(view)`，`querySelector(".sl-visual-proxy")` 命中**正在销毁的旧 proxy** 并重新聚焦它。旧 proxy 的监听器因 `destroyed === true` 忽略事件。
- **影响**：抵消了在 `contentDOM` 停靠焦点的保护意图；CM6 摘除旧 proxy 时焦点坠落到 `document.body`，移动端 WebView（Android / iOS WKWebView）下会收起软键盘。

#### VE-02｜High｜Confirmed｜`VisualProxyAdapter` 未向键盘控制器传递 `this.composing`，且未拦截 `keyCode === 229`
- **位置**：[src/editor/visual/visualProxyAdapter.ts:132-149](src/editor/visual/visualProxyAdapter.ts#L132-L149)、[src/editor/visual/visualKeyboardController.ts:148-150](src/editor/visual/visualKeyboardController.ts#L148-L150)（跨层关联 `I-13`）
- **复现输入**：Safari / iOS WKWebView 或部分桌面 IME 组合输入确认/退格/方向键时出现 `event.isComposing === false`、`event.keyCode === 229` 且内部 `this.composing === true`。
- **根因**：`visualProxyAdapter.ts:132-148` 未检查 `this.composing` 或 `event.keyCode === 229`；`visualKeyboardController.ts:149` 仅检查 `event.isComposing || event.key === "Process"`。
- **影响**：组合输入期间误拦截 `Enter` / `Backspace` / 方向键并 `preventDefault()`，导致误插 `\\`、误删公式结构或移走光标。

#### VE-03｜Medium｜Confirmed｜`VisualProxyAdapter.focus()` 未校验实际获得焦点即触发 `onFocusChanged(true)`
- **位置**：[src/editor/visual/visualProxyAdapter.ts:72-81](src/editor/visual/visualProxyAdapter.ts#L72-L81)、[src/editor/visual/visualWidgetSession.ts:268-274](src/editor/visual/visualWidgetSession.ts#L268-L274)
- **复现输入**：窗口失焦、后台分屏或 iOS WKWebView 拒绝非手势微任务 `.focus()` 时执行 `focusProxyIfWanted()`。
- **根因**：调用 `this.element.focus({ preventScroll: true })` 后未校验 `this.isActiveElement()` 即无条件调用 `this.host.onFocusChanged(true)`（成功聚焦时亦会重复触发两次）。
- **影响**：浏览器拒绝聚焦时仍显示 `.is-focused` 假光标/选区手柄，并推入无对应 `blur` 弹出的 `visualKeymapScope`。
- **复核注记**：`src/main.ts:279` 已有 `visualKeymapScopePushed` 防重，成功聚焦时不会重复 `pushScope`；问题仅在 `.focus()` 被拒时产生假 `.is-focused` 与无对应 `blur` 弹出的 scope。

#### VE-04｜Medium｜Confirmed｜`blur` 与 `interceptMathPointer` 配合漏洞可残留 `wantsFocus = true` 并抢回焦点
- **位置**：[src/editor/visual/visualProxyAdapter.ts:112-130](src/editor/visual/visualProxyAdapter.ts#L112-L130)、[src/editor/visual/visualMathInteractions.ts:229-270,349-357](src/editor/visual/visualMathInteractions.ts#L229-L270)
- **复现输入**：可视公式编辑态下按住修饰键点击 `contentDOM` 内链接/复选框/折叠按钮，或点击代码块/Callout 的 `.edit-block-button`（或按住后拖出取消）。
- **根因**：`interceptMathPointer` 在 `mousedown` 捕获阶段先调 `focusContentDomSilently()` 触发 proxy `blur`（`relatedTarget === contentDOM`）；`visualProxyAdapter.ts:127` 直接 `return` 不清 `wantsFocus`；随后 `interceptMathPointer` 在修饰键或 `.edit-block-button` 提前返回未调 `resetPointerIntent(false)`；`syncProxyFocus` 见 `val?.active && activeElement === contentDOM` 即拉回焦点。
- **影响**：选区留在公式内时 `wantsFocus` 残留为 `true`，下一次任意 `ViewUpdate` 会把焦点抢回隐藏 proxy。

#### VE-05｜Medium｜Confirmed｜`renderMath()` 失败回退源码的微任务未校验 `renderSeq`
- **位置**：[src/editor/visual/visualWidgetSession.ts:354-365](src/editor/visual/visualWidgetSession.ts#L354-L365)
- **复现输入**：同一 Widget `updateDOM` 复用期间，先触发一次失败的 `annotatedTex` 渲染并排队错误回退微任务，在微任务执行前同步更新为合法公式。
- **根因**：`queueMicrotask` 仅判 `if (!this.destroyed)`，未像 `:396` 那样校验 `seq === this.renderSeq`。
- **影响**：公式已恢复合法并成功渲染后，陈旧微任务仍将用户踢回源码模式。

#### VE-06｜Medium｜Confirmed｜`flushFinishRenderMath()` 异常被静默吞掉导致几何与点击永远挂起
- **位置**：[src/editor/visual/visualWidgetSession.ts:371-388](src/editor/visual/visualWidgetSession.ts#L371-L388)
- **复现输入**：进入尚未缓存的公式（`res.cached === false`，`toDOM()` 阶段 `root.isConnected === false`），且 `finishRenderMath()` 抛错/reject。
- **根因**：`.then(scheduleFrame).catch(() => {})` 吞掉错误，导致 `finalizeMeasure(true)` 永不执行。
- **影响**：`this.geom` 持续为 `null`（光标/选区/行内框均不显示），`pendingClick` 既不消费也不清理。

#### VE-07｜Medium｜Confirmed｜`visualField.update()` 短路漏检 `syntaxTree` 与 `readOnly` 变化
- **位置**：[src/editor/visual/visualMathField.ts:336-342](src/editor/visual/visualMathField.ts#L336-L342)（跨层关联 `E-01`）
- **复现输入**：长文档快速跳到末尾待后台增量解析完成；或动态切换 `readOnly` facet（无 `docChanged`/`selection`/`editorLivePreviewField` 变更）。
- **根因**：提前短路条件未检查 `syntaxTree(tr.startState) !== syntaxTree(tr.state)` 与 `tr.startState.readOnly !== tr.state.readOnly`。
- **影响**：后台解析完成后不自动进入可视化态或缺失被动渲染；`readOnly` 切换时可视化编辑 Widget 滞留。

#### VE-08｜Medium｜Confirmed｜关闭 `smartBackspace` 后无法在可视模式退格删除空公式 `$|$` / `$$|$$`
- **位置**：[src/editor/visual/visualEditSession.ts:310-323,363-375](src/editor/visual/visualEditSession.ts#L310-L323)
- **复现输入**：设置中关闭「智能退格」，进入空公式 `$|$` 或 `$$|$$` 按 `Backspace` 或 `Delete`。
- **根因**：跳过 `executeSmartBackspace` 后进入 `deleteBackwardFallback()` / `deleteForwardFallback()`，空公式中 `head === contentFrom === contentTo`，两处边界守卫直接返回。
- **影响**：按 `Backspace` 与 `Delete` 均无响应，无法退出或删除空公式。

#### VE-09｜Medium｜Confirmed｜`proxyInputProtocol` 对空值 `input` 泛判为退格、漏防未成对合成输入，且 `blur` 丢弃未上屏文本
- **位置**：[src/editor/visual/proxyInputProtocol.ts:156-182](src/editor/visual/proxyInputProtocol.ts#L156-L182)、[src/editor/visual/visualProxyAdapter.ts:112-117,190-200](src/editor/visual/visualProxyAdapter.ts#L112-L117)
- **复现输入**：1) `deleteContentForward` / `deleteByCut` / 撤销清空哨兵 `\u200B`（`rawValue === ""`）；2) Android/Samsung 未先派发 `compositionstart` 即发 `insertCompositionText`；3) Gboard 预测词带下划线处于 `composing === true` 时点击公式外失焦。
- **根因**：`classifyProxyInput:165` 将任意非粘贴的 `rawValue.length === 0` 视作退格；`visualProxyAdapter:194-199` 未传 `event.isComposing` 亦未过滤 `insertCompositionText`；`blur:114-117` 在 `composing` 时直接 `resetProxyTextarea(el)` 清空。
- **影响**：非退格清空误删左侧公式对象；无配对合成输入重复上屏；Gboard 未上屏预测词失焦时静默丢失。

#### VE-10｜Medium｜Confirmed｜CSS 缩放（如 Obsidian Canvas）下混用缩放后与未缩放像素坐标
- **位置**：[src/editor/visual/geometryMap.ts:36-50](src/editor/visual/geometryMap.ts#L36-L50)、[src/editor/visual/selectionGeometry.ts:357-362](src/editor/visual/selectionGeometry.ts#L357-L362)、[src/editor/visual/visualSelectionRenderer.ts:186-200](src/editor/visual/visualSelectionRenderer.ts#L186-L200)
- **复现输入**：在 Obsidian Canvas 节点（`transform: scale(s)`, `s !== 1`）中编辑可视数学公式。
- **根因**：`getBoundingClientRect()` 返回缩放后视口像素，而 `translate3d(...)`、`getComputedStyle().fontSize`、`clientLeft`/`scrollLeft` 为未缩放本地 CSS 像素，代码直接混算。
- **影响**：非 `1x` 缩放视图下光标位置、光标高度、选区高亮矩形与拖拽手柄全部错位。

#### VE-11｜Medium｜Confirmed｜`Mod+X`（剪切）在未确认剪贴板写入成功前同步删除选区并吞错
- **位置**：[src/editor/visual/visualKeyboardController.ts:211-224](src/editor/visual/visualKeyboardController.ts#L211-L224)、[src/editor/visual/proxyInputProtocol.ts:91-101](src/editor/visual/proxyInputProtocol.ts#L91-L101)
- **复现输入**：选中公式片段按 `Mod+X`（在剪贴板写入受限/拒绝环境中，或紧接按 `Mod+V`）。
- **根因**：`preventDefault()` 阻断同步原生 `cut` 后，同步 `cutSelection()` 删文档，再异步 `void writeClipboardText(copied)` 并静默吞错（`Mod+C` 同理静默失败）。
- **影响**：剪贴板写入失败时造成无提示数据丢失；快速 `Mod+X` → `Mod+V` 竞态可能粘贴旧内容。

#### VE-12｜Medium｜Confirmed｜`VisualActionPill` 定位未考虑 `visualViewport`（移动端软键盘遮挡）
- **位置**：[src/editor/visual/visualActionPill.ts:100-109](src/editor/visual/visualActionPill.ts#L100-L109)
- **复现输入**：iOS WKWebView 或 Android 弹出软键盘后，在靠近顶部/底部可视边缘的公式打开操作胶囊（尤其翻转 `"below"` 时）。
- **根因**：`reposition()` 仅传入 `win.innerWidth` / `win.innerHeight`，未读取 `window.visualViewport` 的尺寸与偏移。
- **影响**：操作胶囊可能被钳位到软键盘或移动端工具栏后方，不可见或不可点。

#### VE-13｜Medium｜Likely｜`scheduleActiveNormalization()` 微任务未检查销毁态且锁定旧 `fromDocChange` 闭包
- **位置**：[src/editor/visual/visualMathInteractions.ts:184-193,359-402](src/editor/visual/visualMathInteractions.ts#L184-L193)
- **复现输入**：光标移动排入微任务（`fromDocChange = false`）后同一轮微任务排空前发生文档编辑或 `undo`/`redo`；或插件卸载/reconfigure 但 `view.dom.isConnected` 仍为 `true`。
- **根因**：微任务未检查 `this.runtime.isViewDestroyed(view)`，`undo`/`redo` 不作废旧微任务，且闭包锁定首次的 `fromDocChange`。
- **影响**：可能提前改写正在输入的未知命令、破坏撤销历史，或在 `undo`/`redo` 后补派规范化事务。

#### VE-14｜Low｜Confirmed｜单光标手柄被取消（`touchcancel`/`blur`）时误切换操作胶囊
- **位置**：[src/editor/visual/visualHandleController.ts:184-189](src/editor/visual/visualHandleController.ts#L184-L189)
- **复现输入**：按住单光标手柄未超过 5px 阈值前被系统手势/来电触发 `touchcancel` 或窗口 `blur`。
- **根因**：`onEnd: (didMove) => { ... if (!didMove) this.host.onToggleCaretPill(); }` 忽略了第二个参数 `cancelled`。
- **影响**：被取消的手势被误判为轻触，意外打开或关闭操作胶囊。

#### VE-15｜Low｜Confirmed｜移动端双击已选中的对象无法重开胶囊且残留 `pendingPillOnSync`
- **位置**：[src/editor/visual/visualSelectionOverlay.ts:311-328](src/editor/visual/visualSelectionOverlay.ts#L311-L328)、[src/editor/visual/visualMathWidget.ts:69-80](src/editor/visual/visualMathWidget.ts#L69-L80)
- **复现输入**：移动端双击选中对象 → 关闭胶囊（保留选区）→ 再次双击同一对象。
- **根因**：`pendingPillOnSync = true` 后派发相同选区，`VisualMathWidget.eq()` 返回 `true`，CM6 跳过 `updateDOM()`/`syncVisual()`。
- **影响**：本次双击不弹胶囊，且 `pendingPillOnSync` 滞留至下次无关光标/选区更新时意外弹出。

#### VE-16｜Low｜Confirmed｜后台标签页 `display: none` 时 `ResizeObserver` 将 `this.geom` 清空
- **位置**：[src/editor/visual/visualWidgetSession.ts:209-219,251-260,402-411](src/editor/visual/visualWidgetSession.ts#L209-L219)
- **复现输入**：非激活标签页保留在 DOM 中设为 `display: none`，切换标签页或调整分屏触发 `ResizeObserver`。
- **根因**：`root.isConnected` 仍为 `true`，`measureGeometryNow()` 测得全零 `DOMRect` 覆写 `this.geom`，`ensureGeometry()` 未识别无效空几何。
- **影响**：切回标签页且下一轮 `ResizeObserver` 执行前立即点击/读取几何会出现命中与光标错位。

#### VE-18｜Low｜Likely｜`resolveNonOverlappingRowRects()` 未判断水平重叠即按 `top` 纵向裁切
- **位置**：[src/editor/visual/selectionGeometry.ts:209-230](src/editor/visual/selectionGeometry.ts#L209-L230)
- **复现输入**：同一水平行存在两个独立 `VisualSelectionRun`（如某些未换行的裸 `\\` 两侧片段）。
- **根因**：仅按 `top` 排序并在 `curBottom + gap > next.top` 时沿中线纵向裁切，未判 `[left, right]` 水平相交。
- **影响**：同行左右两个选区可能被错切成上下半截并颠倒 `startAnchor`/`endAnchor`。

#### VE-19｜Low｜Likely｜`domSelectionGuard` 可能拦截外部发起的非 DOMObserver `select` 跳转事务
- **位置**：[src/editor/visual/visualMathField.ts:354-367](src/editor/visual/visualMathField.ts#L354-L367)
- **复现输入**：`.sl-visual-proxy` 持焦时，命令或其他插件调用 `view.dispatch({ selection, scrollIntoView: true, userEvent: "select" | "select.pointer" })`（无 `docChanged`、无 `effects`）。
- **根因**：过滤器未区分 CM6 `DOMObserver` 的边界选区回读与显式外部导航跳转。
- **影响**：代理文本框持焦时的部分外部选区跳转会被静默丢弃。

> **轻微附注**：`src/editor/visual/dragSession.ts:84-98` 的 `touch` 模式未像 `mouse` 模式那样监听 `blur`，移动端系统中断若未派发 `touchcancel` 会暂留拖拽态至下次触摸；`src/editor/visual/visualMathInteractions.ts:326-328` 的 `pendingDragCleanup` 消费后未提前解绑，延迟至 `mouseup` 清理。

---

### 6. 设置、样式、测试脚本与调试工具（`src/settings/` + `styles.css` + `scripts/` + `tools/`，22 项：High 5 / Medium 10 / Low 7）

#### S-01｜High｜Confirmed｜`evaluateLintResult` 存在假绿（漏报无规则 ID 错误与同规则增减）及 Windows 盘符大小写误判
- **位置**：[tools/gemini-console/bridge.mjs:720-763](tools/gemini-console/bridge.mjs#L720-L763)
- **复现输入**：
  1. 在任一文件引入语法/解析错误（如 `Parsing error: Unexpected token`，末尾无双空格+ruleId），同时保留 3 条既有基线诊断并运行 `verify`/`lint`。
  2. 或在 `src/input/validation.ts` 新增一条 `@typescript-eslint/no-implied-eval` 报错并消除另一处基线警告（总数仍 ≤3）。
  3. 或 Windows 下 ESLint 输出的盘符大小写与 `ROOT_DIR` 不一致。
- **根因**：正则 `^\d+:\d+\s+(error|warning)\s+.+?\s{2,}(\S+)$` 忽略无 ruleId 的诊断；`LINT_BASELINE_RULES` 用 `Set` 不计条数与行号；`trimmed.startsWith(ROOT_DIR)` 区分大小写使 `currentRel` 恒空。
- **影响**：核心门禁 `verify` / `lint` 可能在真实语法或 Lint 报错下返回假绿，或因盘符大小写误报 FAIL。

#### S-02｜High｜Confirmed｜`call.lock` 超时阈值小于最大请求超时，可抢占存活进程锁
- **位置**：[tools/gemini-console/call.mjs:11,34-47,214](tools/gemini-console/call.mjs#L11)
- **复现输入**：进程 A 发起合法 `timeout_sec = 300` 的请求，第 181s 时进程 B 调用 `call.mjs`。
- **根因**：`STALE_LOCK_MS = 180_000`，而 `if (expired || deadOwner) unlinkSync(CALL_LOCK_PATH)` 在 `expired` 为真时无视 `raw.pid` 仍存活强制删锁。
- **影响**：并发调用破坏互斥并覆盖正在执行的 `request.json`，造成状态/响应串台。

#### S-03｜High｜Confirmed｜移动端（≤640px）输入规则行 CSS Grid 自动布局错位，`actions` 被挤进 16px 窄列
- **位置**：[styles.css:1287-1293](styles.css#L1287-L1293)
- **复现输入**：在手机端或窄屏（`max-width: 640px`）打开「智能输入」规则列表（每行 4 个子元素：`handle`、`left`、`previewEl`、`actions`）。
- **根因**：`grid-template-columns: 16px 1fr auto` 且 `.struct-latex-rule-preview { grid-column: 2 / 4 }`，自动放置使 `previewEl` 换行至第 2 行，第 4 个元素 `actions` 掉到**第 3 行第 1 列（仅 16px 宽）**横向溢出；且第 2 列缺 `minmax(0, 1fr)`。
- **影响**：窄屏/移动端所有输入规则行的开关、编辑、删除按钮严重错位与溢出（触发规则行仅 3 个子元素不受影响）。

#### S-04｜High｜Confirmed｜拖拽排序无外部取消清理钩子，销毁/失焦时残留全局锁死与监听器
- **位置**：[src/settings/ruleDragSort.ts:29,240-283](src/settings/ruleDragSort.ts#L29)
- **复现输入**：按住规则行拖拽手柄拖动期间，触发 Escape 返回、关闭设置弹窗、切换筛选或销毁列表（未触发 `pointerup`/`pointercancel`/`blur`）。
- **根因**：`cancelActiveDrag` 仅在模块内下次 `pointerdown` 调用，未导出供 `RuleListController.destroy()` / `TriggerListController.destroy()` 调用。
- **影响**：`.struct-latex-drag-ghost` 残留于 `body`；`body.struct-latex-is-dragging` 锁死全 Obsidian 的 `cursor: grabbing` 与 `user-select: none`；`scrollRaf` 持续空转；`win` 上 4 个监听器泄漏。

#### S-05｜High｜Confirmed｜写入失败时 `pendingDraft` 被提前清除且失焦提交产生未捕获拒绝
- **位置**：[src/settings/storeUtils.ts:168-174](src/settings/storeUtils.ts#L168-L174)、[src/settings/ruleRowRenderer.ts:120-121](src/settings/ruleRowRenderer.ts#L120-L121)、[src/settings/triggerRowRenderer.ts:122](src/settings/triggerRowRenderer.ts#L122)
- **复现输入**：新建纯替换/纯匹配行内草稿填入合法内容后失焦或按 Enter，此时 `rules.json` / `trigger.json` 写盘失败（权限/磁盘满/只读同步盘）。
- **根因**：store 乐观更新内存数组，同步检查 `getItems().some(...)` 在 `await pending` 前恒为 `true`，导致 `pendingDraft` 提前清空；写盘失败回滚后 `isPendingDraft` 已为 `false`，且失焦回调未 `.catch`。
- **影响**：产生未捕获 Promise 拒绝；重绘后草稿静默消失；点「编辑」保存因 `isNew=false` 导致 `upsertItemInList` 返回 `null` 静默丢弃修改。

#### S-06｜Medium｜Confirmed｜`renderMathPreviewNow` 缺并发代次守卫，快输时旧预览覆盖新结果
- **位置**：[src/settings/mathPreview.ts:56-68](src/settings/mathPreview.ts#L56-L68)
- **复现输入**：规则编辑器快输，先传合法未缓存 TeX `A`（进 `ensureMathJax().then` 微任务），紧接着传错误或已缓存 TeX `B`（同步渲染）。
- **根因**：未为 `el` 维护递增请求令牌，微任务 `.then()` 会用旧 `previewA` 覆盖最新错误状态或 `previewB`。
- **影响**：实时预览显示陈旧公式或覆盖掉语法错误提示。

#### S-07｜Medium｜Confirmed｜缓存行在筛选脱离 DOM 后被永久取消观察，预览框永久空白
- **位置**：[src/settings/mathPreview.ts:92-95,155-158](src/settings/mathPreview.ts#L92-L95)、[src/settings/settingRuleList.ts:165-169](src/settings/settingRuleList.ts#L165-L169)
- **复现输入**：快速滚动令底部规则 #40 入队预览，下一帧前输入搜索将其移出 DOM（仍在 `rowCache`），再清空搜索重新挂载。
- **根因**：`!target.isConnected` 时永久 `releaseTarget` 并 `unobserve`；命中 `rowCache` 重新挂载时不再调 `previewManager.observe(...)`。
- **影响**：规则 #40 回到列表后 MathJax 预览区本次会话内永久空白。

#### S-08｜Medium｜Confirmed｜多个按键录制器无互斥协调，连续点击两个按钮会同时捕获同一次按键
- **位置**：[src/settings/ruleInlinePanels.ts:60-93](src/settings/ruleInlinePanels.ts#L60-L93)
- **复现输入**：hotkey 模式下先后点击「录制单键」与「录制连按」，再按任意键；或点击空白/失焦后仍持续劫持键盘。
- **根因**：每次点击独立注册 `win.addEventListener("keydown", onKey, true)`，无模块级活跃录制器取消机制。
- **影响**：同一次按键同时写入两个录制器的 `onCaptured`，错误覆盖输入框。

#### S-09｜Medium｜Confirmed｜拖拽排序未校验 `pointerId`，多指触控抢占坐标或提前结束拖拽
- **位置**：[src/settings/ruleDragSort.ts:225-282](src/settings/ruleDragSort.ts#L225-L282)
- **复现输入**：触屏拖动规则行时另一手指触碰/滑动/抬起屏幕。
- **根因**：`onMove`/`onUp`/`onCancel` 未检查 `ev.pointerId === downEv.pointerId`。
- **影响**：幽灵卡片跳位、排序错乱或提前提交/取消拖拽。

#### S-10｜Medium｜Confirmed｜规则与触发器编辑器保存按钮无防重入/禁用态
- **位置**：[src/settings/ruleEditorView.ts:216-229](src/settings/ruleEditorView.ts#L216-L229)、[src/settings/triggerEditorView.ts:138-153](src/settings/triggerEditorView.ts#L138-L153)
- **复现输入**：在第一次 `await options.onSave(draft)` 完成前双击「保存」。
- **根因**：未设置 `busy` 标志或禁用按钮。
- **影响**：可能触发两次并发 `onSave`（重复写盘或重复关闭回调）。

#### S-11｜Medium｜Confirmed｜导入 JSON 的 `guards` 等字段缺少类型校验，切换守卫开关抛 `TypeError`
- **位置**：[src/settings/ruleEditorFields.ts:98-107,159-167](src/settings/ruleEditorFields.ts#L98-L107)、[src/input/validation.ts:81-177](src/input/validation.ts#L81-L177)、[src/input/triggerEngine.ts:39-83](src/input/triggerEngine.ts#L39-L83)
- **复现输入**：导入含 `"guards": "invalid"`、`"guards": 42`、`"enabled": "false"`、`"name": 123`、`"group": null` 的 JSON，并在编辑器中切换任意守卫开关。
- **根因**：`validateRule`/`validateTriggerRule` 未校验 `guards` 为纯对象及 `enabled`/`name`/`group` 基础类型；`if (!draft.guards) draft.guards = {}` 不替换 truthy 原始值，随后赋值 `guards.wordBoundary = v` 抛 `TypeError`。
- **影响**：畸形导入字段绕过校验，编辑页崩溃，且 `"enabled": "false"` 被视为 `true` 启用。

#### S-12｜Medium｜Confirmed｜`probeInspect` 缺少测试库路径守卫，可能读取个人生产库正文
- **位置**：[tools/obs-debug/probes.mjs:238-245](tools/obs-debug/probes.mjs#L238-L245)
- **复现输入**：CDP 9222 端口的 Obsidian 当前打开非 `TestObsidian` 仓库时，运行 `node tools/obs-debug/cli.mjs inspect` 或 `obs_inspect`。
- **根因**：其余探针均调用了 `buildVaultGuardSnippet()`，唯独 `probeInspect` 遗漏（与 `obs-debug.test.mjs:136` 预期保护语义不符）。
- **影响**：`inspect` 会返回非测试库的完整正文 (`doc.text`)、路径与插件设置。

#### S-13｜Medium｜Confirmed｜`doubleRenderDetected` 在多块级公式文档下必定误报
- **位置**：[tools/obs-debug/probes.mjs:333-343](tools/obs-debug/probes.mjs#L333-L343)
- **复现输入**：笔记含 `$$a$$` 与 `$$b$$`，光标进入 `$$a$$`（仅 `$$a$$` 原生块隐藏，`$$b$$` 正常可见）运行 `inspect`。
- **根因**：未判断可见 `.math-block` 是否与 `.sl-visual-block` 相邻配对，而是全局计数判断 `hasVisibleVisualBlock && visibleNativeBlocks.length > 0`。
- **影响**：只要笔记含其他未编辑块级公式，断言即假阳性失败。

#### S-14｜Medium｜Confirmed｜`deploy_pc.bat` 用 PS 5.1 读取 `obsidian.json` 未指定 `-Encoding UTF8`，中文路径乱码跳过部署
- **位置**：[tools/deploy_pc.bat:82](tools/deploy_pc.bat#L82)
- **复现输入**：仓库路径含中文/非 ASCII 字符（如 `D:\笔记\TestObsidian`），不传 `--vault` 运行 `tools\deploy_pc.bat`。
- **根因**：PS 5.1 的 `Get-Content $cfg -Raw` 默认按系统 ANSI（GBK）解码无 BOM UTF-8 的 `obsidian.json`，导致路径乱码、`Test-Path` 返回 `false`。
- **影响**：静默跳过所有含中文路径的本机仓库。

#### S-15｜Medium｜Confirmed｜`call.mjs` 的 `coerceValue` 未拆分 `files` 且无差别强转数字/布尔字符串
- **位置**：[tools/gemini-console/call.mjs:118-126](tools/gemini-console/call.mjs#L118-L126)
- **复现输入**：`git_commit files=a.ts,b.ts message=fix`；或 `obs_eval expr=true` / `git_commit message=1234`。
- **根因**：仅对 `skip`/`only`/`args` 按逗号拆数组，导致 `files` 为字符串被 `bridge.mjs` 的 `Array.isArray(params.files)` 静默忽略；同时将 `"true"`/`"1234"` 强转为布尔/数字。
- **影响**：`git_commit files=...` 不会 `git add` 指定文件；合法字符串参数被拒绝。

#### S-16｜Low｜Confirmed｜草稿规则 ID 仅用毫秒时间戳，同毫秒创建会碰撞
- **位置**：[src/settings/ruleFilter.ts:24-25](src/settings/ruleFilter.ts#L24-L25)、[src/settings/triggerRowRenderer.ts:19-20](src/settings/triggerRowRenderer.ts#L19-L20)
- **复现输入**：同毫秒内连续两次调用 `createDraftRule("text")` 或 `createDraftTriggerRule("text", cat)`。
- **根因**：仅用 `Date.now().toString(36)`，无自增序号或随机后缀。
- **影响**：重复 ID 导致覆盖上一条或报重复 ID 校验错误。

#### S-17｜Low｜Confirmed｜取色盘 `bindPointerDrag` 未校验 `pointerId`
- **位置**：[src/settings/inlineColorPicker.ts:26-48](src/settings/inlineColorPicker.ts#L26-L48)
- **复现输入**：触屏拖动色板/色相条时第二指触摸或抬起。
- **根因**：仅用布尔 `dragging`，未记录并比对 `ev.pointerId`。
- **影响**：第二指可跳转色标或提前结束拖拽。

#### S-18｜Low｜Confirmed｜已有未保存行内草稿时再点「+ 新增」会静默覆盖丢失草稿
- **位置**：[src/settings/settingRuleList.ts:90-93](src/settings/settingRuleList.ts#L90-L93)、[src/settings/settingTriggerList.ts:66-68](src/settings/settingTriggerList.ts#L66-L68)
- **复现输入**：点击「+ 新增 → 纯替换/纯匹配」输入部分未保存内容后再次点击「+ 新增」。
- **根因**：`this.drafts.startDraft(...)` 直接覆写唯一 `pendingDraft` 字段，无提示或复用。
- **影响**：未保存草稿内容无警告丢失。

#### S-19｜Low｜Confirmed｜搜索防抖定时器 `searchTimer` 在页面销毁时未清理
- **位置**：[src/settings/settingToolbar.ts:131-140](src/settings/settingToolbar.ts#L131-L140)
- **复现输入**：搜索框输入后 120ms 内关闭设置页/弹窗。
- **根因**：`ToolbarHandle` 无 `dispose` 方法（虽因引用置空未崩，但定时器与闭包仍存活至触发）。
- **影响**：轻微资源泄漏与销毁后回调执行。

#### S-20｜Low｜Confirmed｜`run-tests.mjs` 在 `testEntries` 为空时退化执行无参 `node --test`
- **位置**：[scripts/run-tests.mjs:179-200](scripts/run-tests.mjs#L179-L200)
- **复现输入**：`testsRoot` 无匹配 `*.test.ts` 或传 `entries: []` 调用 `runTests()`。
- **根因**：未拦截 `testEntries.length === 0`。
- **影响**：退化为 Node 默认全局测试发现（可能误跑 `tools/obs-debug/obs-debug.test.mjs`）或返回假绿。

#### S-21｜Low｜Confirmed｜`obs-debug` 若干命令行与沙盒边界缺陷
- **位置**：[tools/obs-debug/cli.mjs:54-65,119,218](tools/obs-debug/cli.mjs#L54-L65)、[tools/obs-debug/probes.mjs:175-184,222-227](tools/obs-debug/probes.mjs#L175-L184)、[tools/obs-debug/cdp.mjs:86-92](tools/obs-debug/cdp.mjs#L86-L92)
- **根因与影响**：
  1. `cli.mjs:54-65`：`stripFlags` 丢弃一切 `--` 开头参数，导致 `act type "---"` 或 `sandbox set "---\ntitle: a\n---"` 静默丢失内容。
  2. `probes.mjs:175-184`：`sandbox set --mode reading` 无 CM6 实例，仍空等满 `4000ms`。
  3. `probes.mjs:222-227`：`probeCleanSandbox` 在 `iterateAllLeaves` 遍历中直接 `leaf.detach()`，同组多沙盒标签可能漏关。
  4. `cdp.mjs:91`：非 Windows `pkill -f Obsidian` 可能误杀命令行含 `Obsidian` 的无关进程。

#### S-22｜Low｜Confirmed（REAL_EDGE）｜`bridge.mjs` 实例锁 TOCTOU、`deploy_mobile.bat` 远端 stderr 混流与浮层 `z-index` 遮挡
- **位置**：[tools/gemini-console/bridge.mjs:162-179](tools/gemini-console/bridge.mjs#L162-L179)、[tools/deploy_mobile.bat:127,148](tools/deploy_mobile.bat#L127)、[styles.css:1516,1600](styles.css#L1516)
- **根因与影响**：
  1. `bridge.mjs:162-179`（Confirmed）：`acquireInstanceLock()` 先 `existsSync` 后 `atomicWrite`，并发双启存在 TOCTOU 竞争。
  2. `deploy_mobile.bat:127,148`（本机工作区文件，未纳入远端 Git）：`2^>nul` 只屏蔽 Windows 端 stderr；旧版 adb/pty 合并 stderr 到 stdout 时错误文本会被当路径传给 `mkdir -p`，且路径含单引号 `'` 未转义。
  3. `styles.css:1516,1600`：`.sl-visual-action-pill` 的 `z-index: var(--layer-popover, 60)` 在 Obsidian 解析 `--layer-popover` 为 `30`（回退值 `60` 不生效），低于 `.sl-visual-handle-layer` 的 `210`，重叠时触控手柄遮挡浮动操作胶囊。

---

## 四、测试覆盖盲区提示

- **`tests/helpers/fuzzGenerator.ts` / `tests/visual/visualFuzzInvariants.test.ts`**：未覆盖 `\text{...}` 内转义控制符号（`\%`/`\$`/`\_`/`\&`）及 `\text{\color{red}hi}`、`x_\over`/`x_\middle|`/`x_\not`、`x_\frac{1}{2}+y`、`\operatorname*{argmax}`、纯不可见修饰符槽位、末尾 `\middle|` 及 `\class{mjx-sl-id-N}{...}`；未对 `stepStructuralSelection` / `resolveShiftHomeEnd` / `resolveVisualSelectAll` / `resolveObjectSelectionAtOffset` / `CaretStop` marker 实际存在性做模糊不变量断言。
- **`tests/parser/`**：未覆盖 2,000+ 层嵌套括号栈溢出、UTF-16 代理对控制序列、`%` 行注释、10,000 字符失配定界符性能、`\text{\textcolor{...}{a b}}`、矩阵 `[t]` 首单元格与 `\operatorname*{argmax}`。
- **`tests/editor/`**：未覆盖后台 `Language.setState` 仅更新 `syntaxTree` 的场景、多窗口 Popout 焦点切换、Widget 替换重建时的焦点桥接回流。

---

## 五、已核查无确认缺陷的专项（供后续修复排查参考）

- **合规与违禁 API**：`src/settings/` 与 `src/editor/visual/` 均未发现 `DOMParser`、`importNode`、`document.createElement`、`innerHTML`、`outerHTML`、`getConfig`、`setConfig`、`mobileToolbarCommands`。
- **i18n 完整性**：`src/i18n/{types,en,zh}.ts` 均为 277 个键，无缺失/重复/空值/占位符不一致。
- **构建与版本元数据**：`manifest.json`、`package.json`、`package-lock.json`（根及 `packages[""]`）、`versions.json` 均为 `1.2.4`（`minAppVersion: "1.4.0"`），外部依赖均未内联至 `main.js`，`getLanguage` 已做运行时兼容回退。
- **纯逻辑与常规模块核查无误**：`src/input/ruleHash.ts`（SHA-256 常量与填充）、`defaultRuleLabels.ts`、`ruleEngine.ts`（`expandRegexReplacement` 及无 `g`/`y`/`m` flags）、`dialectConverter.ts`、`defaultMatrixRules.ts`（默认正则均为线性时间）、`src/editor/blockquoteContext.ts`、`editorRefresh.ts`、`smartBackspace.ts`、`smartJump.ts`、`autoDelim.ts`、`rainbowBrackets.ts`、`oddBarHighlight.ts`（`RangeSetBuilder` 排序不重叠）、`src/settings/{colorMath,settingsNormalizer,desktopSettingsNavigator,mobileTransition,settingPageModal,ruleActionModals,settingVisualMathPage}.ts`。
