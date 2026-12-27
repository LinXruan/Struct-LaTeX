# PLAN 76 — 编辑器 CM6 集成层（`src/editor/`）多步状态与撤销栈不变量测试

日期：2026-12-22

## 1. 需求与根因

- **背景**：`PLAN 72`（Parser & Visual 层）与 `PLAN 75`（Input & Trigger 层）已完成底层纯逻辑的模糊测试与不变量验证；按 `HANDOVER.md` 路线，本轮推进至 CM6 编辑器集成层（`src/editor/`），在真实 `EditorState` / `history()` / 扩展管线（`smartInput`、`smartJump`、`smartBackspace`、`autoDelim`、`mathRegion`、`mathRegionScan`、`blockquoteContext`、`keybindHijack`、`mathTriggerRunner`）下验证多步编辑状态、撤销栈铁律、极端编辑器态与复杂 Markdown 容器边界。
- **审计发现的真实根因缺陷**：
  1. **Frontmatter 守卫不对称**：`mathRegion.ts` 的 `findEmptyMathBlockDeleteSpan` 与 `mathRegionScan.ts` 的 `isPosInsideMathTree` 仅校验 `isInCodeContext` 而遗漏 `isInFrontmatterContext`，导致 YAML frontmatter 中出现 `$|$` 或独立 `$$|` 时被误当作空数学块删除。
  2. **未闭合数学块扫描越界吞并（含真机 HyperMD 浅层引用穿透）**：`mathRegionScan.ts` 的 `findTreeMathRegion` 在光标后遇到新数学起始或非数学中断节点（`abortedAfterPos = true`）时未记录截断偏移，仍将 `windowTo` 传给 `finalizeMathRegion`，且 `isNonMathBreakNode` 在真机 HyperMD 将嵌套未闭合 `> > $$` 后的浅层 `> outer` 行标为 `math` 时未按引用深度拦截，导致未闭合公式向后吞并外部引用/正文/兄弟公式（甚至结构删除时吃掉 `\n> ` 破坏外层引用）；同时 `collectVisibleMathRegions` 在未闭合块后紧邻新 `isMathBeginName` 时未先落盘旧未闭合块。
  3. **过期 Chord 误吞 Escape**：`smartInput.ts` 的 `tryExecuteSmartInputKeydown` 在 `now <= pending.expiresAt` 校验之前判断 `combo === "Escape"`，导致早已超时的和弦前缀仍拦截下一次 `Escape` 键。
  4. **直接调用入口缺失非空选区护栏**：`tryExecuteSmartInputText` 与 `runMathInputTriggers` 仅依赖外层 `inputHandler` 的 `from !== to`，直接调用时未显式校验 `!state.selection.main.empty`。

## 2. 目标语义与方案

1. **修复上述 4 处 `src/editor/` 真实边界缺陷**：
   - `src/editor/mathRegion.ts` 与 `src/editor/mathRegionScan.ts`：统一改用 `isInCodeOrFrontmatter`；新增 `isShallowerQuoteLine` 与 `computeAbortEnd`，无论 HyperMD 是否将浅层外行标为 `math`，均在引用深度跌落或中断节点前（且不吞并分界换行）截断未闭合数学块，`findTreeMathRegion` 与 `collectVisibleMathRegions` 严格一致。
   - `src/editor/smartInput.ts`：将 `Escape` 取消分支移入 `if (now <= pending.expiresAt)` 内；在 `tryExecuteSmartInputText` 入口增加 `!view.state.selection.main.empty` 守卫。
   - `src/editor/mathTriggerRunner.ts`：在 `runMathInputTriggers` 入口增加 `!state.selection.main.empty` 守卫。
2. **新增无头 CM6 集成测试底座 `tests/helpers/mockHyperMdLang.ts` 与 `tests/helpers/editorHarness.ts`**：
   - `mockHyperMdLang.ts` 实现仿真度接近 Obsidian HyperMD 的 Lezer 解析器（覆盖 YAML Frontmatter、围栏代码块、行内代码、扁平/嵌套 `HyperMD-*` 引用与 Callout、行内/块级与未闭合公式）；`editorHarness.ts` 挂载真实 `@codemirror/commands` `history()` 与与 `src/main.ts` 同序的完整插件扩展栈，统一驱动 `inputHandler`、`ViewPlugin.domEventHandlers.keydown`、`updateListener`、`undo`/`redo` 与 IME 合成提交。
3. **新增两套 CM6 集成不变量单测**（严格控制单文件 ≤300 行且文件名全局唯一）：
   - `tests/editor/editorStateUndoInvariants.test.ts`：验证「写入 → 自动配对 → 自动伸缩 → 四向跳转 → 结构删除 → 自动缩回 → Undo → Redo」完整闭环、撤销栈纯洁性铁律（纯跳转不增 `undoDepth`、插入型退出/触发器跳转删除/自动伸缩均独立隔离且可单步回滚）、IME 合成提交与过期 Chord `Escape` 放行，以及确定性 Mulberry32 多步随机编辑漫步不变量。
   - `tests/editor/editorExtremeContexts.test.ts`：验证 `readOnly`、`view.composing`、`event.isComposing`、多光标、非空选区全链路放行；验证 Frontmatter / 围栏代码 / 行内代码全隔离；验证 Markdown 表格、列表嵌套引用、多层 Callout、未闭合与相邻公式边界及 `findMathRegion` 与 `collectVisibleMathRegions` 一致性模糊扫描。
4. **版本号与文档同步**：
   - 递增 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 至 `"163"`，更新 `HANDOVER.md` 并推进至 `PLAN 77` 交接点。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_071~080/PLAN_076.md`：本计划文档。
- `tests/helpers/mockHyperMdLang.ts`：仿真 Obsidian 扁平与嵌套 HyperMD 语法树的 Lezer 解析器。
- `tests/helpers/editorHarness.ts`：真实 CM6 `EditorState` + `history()` + 扩展管线无头测试模拟器。
- `tests/editor/editorStateUndoInvariants.test.ts`：多步编辑流、撤销栈铁律与随机漫步不变量单测。
- `tests/editor/editorExtremeContexts.test.ts`：极端编辑器态、Frontmatter/代码隔离与复杂 Markdown 容器边界单测。

### 修改
- `src/editor/mathRegion.ts`：`findEmptyMathBlockDeleteSpan` 改用 `isInCodeOrFrontmatter`。
- `src/editor/mathRegionScan.ts`：`isPosInsideMathTree` 改用 `isInCodeOrFrontmatter`；修复 `findTreeMathRegion` 与 `collectVisibleMathRegions` 未闭合数学块截断边界。
- `src/editor/smartInput.ts`：修复过期 Chord 误吞 `Escape`；补充 `tryExecuteSmartInputText` 非空选区护栏。
- `src/editor/mathTriggerRunner.ts`：补充 `runMathInputTriggers` 非空选区护栏。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"163"`。
- `HANDOVER.md`：同步 `PLAN 76` 完成记录、捕获缺陷与 `PLAN 77` 交接说明。

## 4. 验证方式

1. 执行 `node tools/gemini-console/call.mjs verify deploy=true`，确认 `typecheck`、`test`、`lint`（零新增告警）、`build` 与测试库部署全绿。
2. 通过 `gemini-console`（`obs_status` / `obs_reload` / `obs_run` / `obs_eval` + `obs_clean`）在本机 `TestObsidian` 完成真机热重载、冒烟剧本与新增边界回归验证，确认控制台零报错且无临时文件残留。

## 5. 回退方案

- 撤销对 `src/editor/{mathRegion,mathRegionScan,smartInput,mathTriggerRunner}.ts`、`src/settings/settingAboutAndSpecial.ts` 与 `HANDOVER.md` 的改动，并删除本轮新增的 `tests/helpers/mockHyperMdLang.ts`、`tests/helpers/editorHarness.ts`、`tests/editor/editorStateUndoInvariants.test.ts`、`tests/editor/editorExtremeContexts.test.ts` 与 `PLAN/PLAN_001~100/PLAN_071~080/PLAN_076.md` 即可完全回退。
