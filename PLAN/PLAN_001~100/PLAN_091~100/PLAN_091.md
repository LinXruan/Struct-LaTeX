# PLAN 91：重构纯视觉模型层 —— 统一视觉投影 IR 与结构选区边界（BUG 6）

> **目标**：一次性彻底解决 `BUG/BUG_6.md` 中的全部 11 个问题（`VM-01` ~ `VM-08`、`VM-10` ~ `VM-12`），消除 `renderTexBuilder`、`caretModel`、`selectionOps` 三个消费端的重复投影逻辑，并将 3 个超限文件瘦身至 300 行以内。

---

## 1. 核心架构重构设计

### 1.1 单一语义分类源（`src/visual/bracelessNormalizer.ts`）
- 收拢 `UNSAFE_BLOCK_COMMANDS` 至 `bracelessNormalizer.ts`，删除 `renderTexBuilder.ts` 中的重复定义。
- 将 `"\\not"` 加入 `INCOMPLETE_PREFIX_COMMANDS`（合法的 `\not=`、`\not\in`、`\not∈` 在 tokenizer 中已被合并，裸 `\not` 才会独立出现）。
- `isSafeSingleScriptBody(body)` 增加对 `UNSAFE_BLOCK_COMMANDS` 与 `\\middle` 前缀的拦截。
- 新增统一检查函数 `inspectScriptOrToken(obj, source)`，在检查前剥离无花括号脚本的 `_`/`^` 前缀，统一识别 `x_\over`、`x_\def`、`x_\middle|`、`x_\not`、`f'^\over`、`a + \not`（**修复 VM-03**）。

### 1.2 单一视觉投影层 IR（新增 `src/visual/visualProjection.ts` + 精简 `src/visual/visualTreeModel.ts`）
- **CRLF 合并（VM-12）**：`collectTextSlotSegments(slot, source?)` 将 `\r\n` 合并为单个 `{ kind: "space", offset, endOffset: offset + 2 }` 段，同步更新 `selectionModel.ts` 与 `caretModel.ts`。
- **文本模式兼容边界（VM-04、VM-10）**：
  - `isTextModeCompatibleBracket(node, source)` 仅允许 `group`、无缩放修饰的普通 `delim`（`isPlainSplitDelim && !/^\\[bB]ig/.test(openRaw)`）及白名单文本模式命令 `TEXT_MODE_COMPATIBLE_COMMANDS`。
  - `planVisualTextSlot(slot, slotKey, source)` 输出 `VisualTextSlotPlan`，区分 `space`、`invisible`（如 `\color{red}`，直接透传不包 `\class`、不产生幽灵光标/选区）、`bracket`（仅兼容结构）与 `atom_or_word`（不兼容的数学结构标记 `isRawBracket: true`，作为字面量包 `objectMarker`，三端均不下钻）。
  - 文本槽若无任何可见项（空或仅含不可见修饰符），统一标记 `isVisuallyEmpty: true` 并分配 `placeholderMarker`。
- **数学槽与单元格统一投影（VM-05、VM-06）**：
  - 引入 `VisualSlotContext = { inEnv: boolean; inLeftRight: boolean }`。
  - `planVisualMathList(...)` 将含分隔符与无分隔符路径统一为 `cells: VisualCellPlan[]`。
  - `splitSeparatedCells` 仅在 `index > 0 && separatorAfter === undefined && objects.every(isTableRuleModifier)` 时标记 `isTrailingTableRule = true`，修复 `\begin{aligned}\hline\end{aligned}` 缺占位符问题。
  - 非尾部表格线的单元格若没有任何 `kind === "visible"` 项，统一标记 `isVisuallyEmpty: true` 并分配 `placeholderMarker`（修复 `\frac{\color{red}}{b}`、`\frac{\displaystyle}{b}`、`x_{\color{red}}`、`\color{red}`、`\left(\middle|\right)`）。
  - `\middle*` 在 `ctx.inLeftRight === true` 时投影为 `kind: "middle"`（渲染层直接透传；光标层仅在 `rightMarker !== undefined` 时发右停靠点，彻底消除 `\left(a\middle|\right)` 与 `\left(a\middle|\middle|b\right)` 的零标记悬空停靠点）；在 `ctx.inLeftRight === false` 时投影为 `kind: "visible"` 且 `isRawLiteral: true`，避免 MathJax 编译崩溃。

### 1.3 三个薄消费端瘦身（均 ≤ 300 行）
- **`src/visual/renderTexBuilder.ts`（目标 ≤ 260 行）**：
  - 消费 `VisualMathSlotPlan` / `VisualTextSlotPlan`。
  - **VM-01**：文本槽内 `WordObject` 命中 `SAFE_TEXT_ESCAPED_WORDS`（`\%`、`\$`、`\&`、`\_`、`\#`、`\{`、`\}`、`\ `、`\,`、`\;`、`\\`、`\quad` 等）时原样输出，避免二次转义；裸 `AtomObject` 与非白名单命令继续转义。
  - **VM-10**：文本模式下普通 `delim` 直接按字面输出开闭分隔符，不调用数学专用的 `convertTokenForMathJaxRender`。
  - **VM-11**：`\class` 第 0 个 raw 槽中以 `mjx-sl-` 开头的 token 渲染时改写为 `mjx-user-<tok>`，隔离 `geometryMap.ts` 哨兵类且不污染源码。
- **`src/visual/caretModel.ts`（目标 ≤ 250 行）**：直接遍历投影计划生成 `CaretStop[]`，彻底消除空槽/不可见修饰符/悬空 `\middle` 停靠点漂移。
- **`src/visual/selectionOps.ts`（目标 ≤ 250 行）**：直接基于投影计划收集 `marker` 与分组，确保三端（渲染 / 光标 / 选区）标记 100% 一致。

### 1.4 结构选区边界与命令修复（`selectionModel.ts` & `selectionCommands.ts`）
- **VM-02（`selectionModel.ts`）**：无闭分隔符槽（`slot.bodyTo === slot.closeTo`）在 `findContainerPath` 中采用半开区间 `relPos >= slot.bodyFrom && relPos < slot.bodyTo`，修复 `x_\frac{1}{2}+y` 紧邻无括号下标右侧的错归属。
- **VM-07（`selectionCommands.ts`）**：
  - `resolveObjectSelectionAtOffset` 在含分隔符容器中先锁定 `relPos` 所在逻辑单元格；空单元格直接返回 `null`，绝不选中 `&`/`\\` 或跨格选中邻居。
  - `stepStructuralSelection`、`resolveShiftHomeEnd`、`resolveVisualSelectAll` 绝不返回仅由分隔符构成的选区。
- **VM-08（`selectionCommands.ts`）**：数字串合并检查相邻数字单元无尾部间隙（`coreTo === to`），确保 `12 34` 与 `1\n2` 不跨空白合并。

---

## 2. 涉及文件与版本
- 新增：`PLAN/PLAN_001~100/PLAN_091~100/PLAN_091.md`、`src/visual/visualProjection.ts`
- 重构：`src/visual/bracelessNormalizer.ts`、`src/visual/visualTreeModel.ts`、`src/visual/renderTexBuilder.ts`、`src/visual/caretModel.ts`、`src/visual/selectionOps.ts`、`src/visual/selectionModel.ts`、`src/visual/selectionCommands.ts`
- 版本：`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG`: `"175"` → `"176"`）
- 测试：`tests/helpers/fuzzGenerator.ts`、`tests/visual/visualFuzzInvariants.test.ts`、`tests/visual/renderTexBuilder.test.ts`、`tests/visual/caretModel.test.ts`、`tests/visual/selectionModel.test.ts`

---

## 3. 验证清单
1. `renderTexBuilder.ts`、`caretModel.ts`、`selectionOps.ts` 行数均 ≤ 300。
2. 补齐 11 项回归单测与三端标记一致性模糊不变量。
3. 运行 `node tools/gemini-console/call.mjs verify deploy=true` 全绿且 ESLint 零新增警告。
4. 在 `TestObsidian` 实测 `$\text{50\% 与 \$5}$`、`$\text{\color{red}hi}$`、`$\frac{\color{red}}{b}$`、`$\left(a\middle|\right)$`、双击空矩阵单元格与 `12 34`、烟雾回归，零控制台报错并执行 `obs_clean`。
