# BUG 批次 11 — 设置 UI 细节、调试工具守卫与测试脚本（6 项）

- 依赖：收尾批次，无强前置依赖
- 涉及文件：`src/settings/settingGeneralSection.ts`、`src/settings/mathPreview.ts`、`src/settings/ruleEditorView.ts`、`src/settings/ruleActionModals.ts`、`tools/obs-debug/config.mjs`、`tools/obs-debug/probes.mjs`、`tools/obs-debug/actions.mjs`、`tools/obs-debug/cli.mjs`、`scripts/run-tests.mjs`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，同步运行 `tools/obs-debug` 单测并验证非测试库路径被正确拦截 + `verify deploy=true`
- 注意：完成本批即收口全部 68 项已确认 Bug；先落盘 `PLAN/PLAN_<n>.md`

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 6.4 | 中 | 键位输入框逐字符实时提交，导致中间单键被持久化且失焦非法输入不回滚 |
| 6.9 | 低 | `LazyMathPreviewManager` 跳过已断开节点时未清理 `queuedSet`/`observer`，造成泄漏 |
| 6.10 | 低 | JS 规则编辑器 Tab 缩进更新了 `draft.code` 却不刷新预览；文本 trigger 输入同样漏刷新 |
| 6.11 | 低 | 确认重置 Modal 未捕获异步错误且无在途保护 |
| 6.7 | 中 | `obs-debug` 的仓库守卫只校验目录 basename，且 `act`/`shot` 路径未做守卫 |
| 6.12 | 低 | `run-tests.mjs` 以 basename 生成临时产物，不同子目录同名测试会互相覆盖 |

---

### [6.4] [中] 键位输入框逐字符实时提交，导致中间单键被持久化且失焦非法输入不回滚
- 位置：`src/settings/settingGeneralSection.ts:107,121-147`
- 触发场景：手动键入 `Alt+A` 或错误键位 `Shft+Tab`。
- 问题分析：`onChange` 逐字调用 `commitKeybind`，首字符 `"A"`/`"S"` 合法即落盘覆盖 `lastValid`；失焦非法时只 `setError` 不恢复 `lastValid` 也不回滚设置。
- 验证结论：**代码确认**。

### [6.9] [低] `LazyMathPreviewManager` 跳过已断开节点时未清理 `queuedSet`/`observer`，造成泄漏
- 位置：`src/settings/mathPreview.ts:70-72,131-143,163-177`
- 触发场景：元素入队后在 rAF 执行前（或 `ensureMathJax()` 等待期间）从 DOM 移除。
- 问题分析：跳过时未 `this.queuedSet.delete(target)` 与 `this.observer?.unobserve(target)`。精确说明：`pending` 本身是 `WeakMap`，但强引用 `Set` `queuedSet` 与 `observer` 会长期持有已断开节点及其 `WeakMap` 条目/规则闭包，直到 `destroy()`。
- 验证结论：**已复现（Node Mock）**。`queuedSetSize: 1`、`unobservedCount: 0`。

### [6.10] [低] JS 规则编辑器 Tab 缩进更新了 `draft.code` 却不刷新预览；文本 trigger 输入同样漏刷新
- 位置：`src/settings/ruleEditorView.ts:111-119`（相关 `:25-29`）
- 触发场景：JS 规则编辑器中按 Tab 缩进代码后不再输入其他字符。
- 问题分析：Tab 处理更新 `draft.code` 后未调用 `onRefreshPreview()`；文本规则 trigger `onChange` 同理（目前文本预览仅依赖 replacement）。
- 验证结论：**代码确认**。

### [6.11] [低] 确认重置 Modal 未捕获异步错误且无在途保护
- 位置：`src/settings/ruleActionModals.ts:110-117`
- 触发场景：重置写入失败或连续点击确认按钮。
- 问题分析：无 `try/catch`（同文件 `JsonImportModal` 有 catch），也未在等待期间禁用按钮，导致未处理 Promise rejection 且可重复触发。
- 验证结论：**代码确认**。

### [6.7] [中] `obs-debug` 的仓库守卫只校验目录 basename，且 `act`/`shot` 路径未做守卫
- 位置：`tools/obs-debug/config.mjs:32-40`、`tools/obs-debug/probes.mjs:11-27`、`tools/obs-debug/actions.mjs:309-317`、`tools/obs-debug/cli.mjs:76-88,110-166`
- 触发场景：存在其他名为 `TestObsidian` 的目录，或 Obsidian 打开非测试库时执行 `act keys/type/ime/click/drag` 或 `shot`。
- 问题分析：`isAllowedVaultPath` 与 `buildVaultGuardSnippet` 退化为只比对 basename `"testobsidian"`；`actions.mjs` 仅守卫 `runObsidianCommand` 与 `setMobileMode`，其余交互命令和截图均未守卫。
- 验证结论：**已复现（Node）**。`isAllowedVaultPath("D:/Backup/TestObsidian")` 与 `"C:/Evil/testobsidian"` 均返回 `true`。

### [6.12] [低] `run-tests.mjs` 以 basename 生成临时产物，不同子目录同名测试会互相覆盖
- 位置：`scripts/run-tests.mjs:25-37`
- 触发场景：新增与已有测试同名的文件（如 `tests/settings/keybindUtils.test.ts` 与 `tests/input/keybindUtils.test.ts`）。
- 问题分析：输出路径丢失相对目录层级。当前 `tests/` 下 29 个 `.test.ts` 均无重名，属潜伏缺陷，但未来一旦重名将静默覆盖并重复运行同一份 bundle。
- 验证结论：**代码确认（潜伏）**。
