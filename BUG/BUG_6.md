# BUG 批次 6 — 编辑器数学区扫描、上下文与输入链路（7 项）

- 依赖：建议在批次 1–4 之后执行（依赖纯解析与纯输入层语义一致）
- 涉及文件：`src/editor/mathRegionScan.ts`、`src/editor/mathRegion.ts`、`src/editor/blockquoteContext.ts`、`src/editor/smartInput.ts`、`src/editor/mathTriggerRunner.ts`、`src/editor/visual/visualEditSession.ts`（仅 `[4.7]` 同步放宽 `text.length <= 2` 守卫）
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，补充 `tests/editor/` 单测 + `verify deploy=true` + `TestObsidian` 编辑器冒烟（含原生输入、缩进、撤销栈、IME 与表格/chord 回归）
- 注意：先落盘 `PLAN/PLAN_<n>.md`

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 4.1 | 中 | `collectVisibleMathRegions` 在视口起点位于未闭合数学区内部时跳过后续所有数学区 |
| 4.2 | 中 | 空公式快速判定未校验是否位于已有数学区内，相邻/内嵌 `$$` 会被误判为空对 |
| 4.9 | 低 | 空 `$|$` / `$$|$$` 检测只判断单个前导反斜杠，未处理反斜杠逃逸奇偶 |
| 4.5 | 中 | 长表格超过 50 行时 `isPosInMarkdownTable` 无法识别表格行，单行展平失效 |
| 4.3 | 中 | IME 整词提交/多字符输入时 `buildContextPair` 的 `relPos` 未加上 `extraBefore` 偏移 |
| 4.4 | 中 | 组合键前缀待处理状态不会随失焦、选区/光标变化或早退路径清理 |
| 4.7 | 中 | IME 合成提交回退路径不执行 jump/delete 触发器，且触发器对长度 >2 的批量输入直接拒绝 |

---

### [4.1] [中] `collectVisibleMathRegions` 在视口起点位于未闭合数学区内部时跳过后续所有数学区
- 位置：`src/editor/mathRegionScan.ts:275-282`
- 触发场景：文档为 `$$\nx + 1\n```\ncode\n```\n$y$`，视口起点 `visibleRanges[0].from` 落在未闭合公式内部（如 `4`）。
- 问题分析：`if (!enclosingStart.isClosed) continue;` 跳过当前可视范围后续全部区域扫描，导致 `$y$` 等公式丢失彩虹括号与奇数竖线高亮。
- 验证结论：**已复现（CM6 Mock）**。`range.from=4` 仅返回未闭合 `$$`；`range.from=0` 返回两个区域。

### [4.2] [中] 空公式快速判定未校验是否位于已有数学区内，相邻/内嵌 `$$` 会被误判为空对
- 位置：`src/editor/mathRegion.ts:48-68,84-88,129-178`
- 触发场景：`$a$$b$` 光标停在 `$$|` 边界（`pos=3`）按 Backspace；或单个 `math` 内容 token 内含 `$$` 时停在其间。
- 问题分析：`findEmptyMathBlockDeleteSpan` 直接调 `findEmptyInlinePairRegion`，而 `isBlockMathDelimAt` 不匹配相邻单字符 `$` 边界或内容 token 内的 `$`，返回合成空 `$|$` 并误删两个 `$`。
- 验证结论：**已复现（CM6 Mock）**。相邻 token 与单 `math` token 两种树结构下 `pos=3` 均返回 `{ from: 2, to: 4 }`。

### [4.9] [低] 空 `$|$` / `$$|$$` 检测只判断单个前导反斜杠，未处理反斜杠逃逸奇偶
- 位置：`src/editor/mathRegion.ts:133-137,159-161`
- 触发场景：`\\$$`（`pos=3`）或 `\\$$$$`（`pos=4`）处按 Backspace / 查找空公式区。
- 问题分析：只检查单个前导反斜杠 `=== "\\"`，偶数反斜杠后实际未转义的美元符被误判为转义而返回 `null`。
- 验证结论：**已复现（CM6 Mock）**。`findEmptyInlinePairRegion("\\\\$$", 3)` 与 `findEmptyBlockPairRegion("\\\\$$$$", 4)` 均返回 `null`。

### [4.5] [中] 长表格超过 50 行时 `isPosInMarkdownTable` 无法识别表格行，单行展平失效
- 位置：`src/editor/blockquoteContext.ts:186-217`（配合 `src/editor/smartInput.ts:103-128`）
- 触发场景：分隔行在第 2 行的 65 行表格中，光标在第 60 行输入多行插入规则（如 `mb2`、`cases`）。
- 问题分析：`MAX_TABLE_SCAN_LINES = 50` 导致第 60 行扫描不到分隔行，`mustStaySingleLine` 返回 `false`，多行环境会拆裂表格行。
- 验证结论：**已复现（CM6）**。65 行表格中第 10 行返回 `true`，第 60 行返回 `false`。

### [4.3] [中] IME 整词提交/多字符输入时 `buildContextPair` 的 `relPos` 未加上 `extraBefore` 偏移
- 位置：`src/editor/smartInput.ts:57-95`
- 触发场景：`$\text{hi}$` 光标在 `}` 前（`pos=9`）一次性提交 `"} x"`（或类似多字符提交跨出/进入槽位）。
- 问题分析：`mathCtx.before` 拼接了 `extraBefore`，但 `relPos` 仍为 `pos - analyzed.region.contentFrom`（未加 `extraBefore.length`），导致 `inTextMode`/`currentSlot`/`prevObject` 错位。
- 验证结论：**已复现（CM6 Mock）**。探针实测返回 `{ relPos: 8, before: "\\text{hi} ", inTextMode: true, prev: "i" }`。

### [4.4] [中] 组合键前缀待处理状态不会随失焦、选区/光标变化或早退路径清理
- 位置：`src/editor/smartInput.ts:264-269,279-312,351`
- 触发场景：按 chord 第一段 `Ctrl+K` 后，在 1200ms 内切换光标/选区/失焦/切只读/进入 composing，再按第二段 `F`。
- 问题分析：所有早退都发生在 `sharedPendingChords.delete(view)` 之前，且无 blur/selection/docChanged 清理监听，第二段会按新位置执行旧 chord。
- 验证结论：**代码确认**。

### [4.7] [中] IME 合成提交回退路径不执行 jump/delete 触发器，且触发器对长度 >2 的批量输入直接拒绝
- 位置：`src/editor/smartInput.ts:360-401`、`src/editor/mathTriggerRunner.ts:47`、`src/editor/visual/visualEditSession.ts:364`
- 触发场景：移动端 IME 以 `input.type.compose` 一次提交 `jk`/`dd` 或 3 字符以上触发串。
- 问题分析：`handleComposeCommitUpdate` 仅调 `resolveSmartInputText`，完全不走 `runMathInputTriggers`；且 `mathTriggerRunner.ts:47` 与 `visualEditSession.ts:364` 均限制 `text.length <= 2`。
- 验证结论：**代码确认**。
