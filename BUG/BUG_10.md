# BUG 批次 10 — 设置归一化、持久化竞态与草稿状态（6 项）

- 依赖：独立于编辑器核心层，可随时执行（包含高危 `[6.1]`，若想优先消除启动崩溃也可提前做）
- 涉及文件：`src/settings/settingsNormalizer.ts`、`src/settings/ruleStore.ts`、`src/settings/triggerStore.ts`、`src/settings/ruleRowRenderer.ts`、`src/settings/triggerRowRenderer.ts`、`src/settings/settingRuleList.ts`、`src/settings/settingTriggerList.ts`、`src/settings/settingTab.ts`、`src/settings/settingInputPage.ts`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，补充 `tests/settings/ruleStoreSync.test.ts` 与 `settingsNormalizer` 单测 + `verify deploy=true` + `TestObsidian` 验证设置页草稿/并发切换/重置/导入
- 注意：先落盘 `PLAN/PLAN_<n>.md`；`settingInputPage.ts:82-89` 的规则列表 `import` 漏清草稿为验证时额外附注，**不计入 68 项**，是否顺带修复请先向用户确认或保持严格范围

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 6.1 | 高 | `settingsNormalizer` 对非字符串键位字段不设防，脏数据会让插件加载直接失败 |
| 6.5 | 中 | `settingsNormalizer` 未校验 `language` 与 `outputDialect`，脏值经 `...src` 原样透传 |
| 6.2 | 中 | `RuleStore`/`TriggerStore` 读-改-写与延迟 `applyRules` 在异步写入期间会丢失并发修改 |
| 6.3 | 中 | 新建内联草稿行 blur 自动保存与删除按钮竞态，已删除草稿会被写回 |
| 6.6 | 中 | 触发器分类 Reset/Import 后未清空 pending 草稿，草稿行残留且可继续写入 |
| 6.8 | 低 | 移动端退出「智能输入」页不清空未提交草稿，重进后草稿行残留 |

---

### [6.1] [高] `settingsNormalizer` 对非字符串键位字段不设防，脏数据会让插件加载直接失败
- 位置：`src/settings/settingsNormalizer.ts:101-127`（关联 `src/input/keybindUtils.ts:70,97`）
- 触发场景：`data.json` 中任一键位字段为非字符串真值（如 `123`、`true`、`{}`、`[]`）。
- 问题分析：5 个键位字段直接传给 `resolveFeatureKeybind`，`normalizeKeyCombo` 首行调用 `raw.trim()` 抛 `TypeError`，在 `onload()` 阶段中断整个插件启动。
- 验证结论：**已复现（Node）**。5 个字段传入 `123`/`true`/`{}`/`[]`/`42` 均抛 `TypeError: raw.trim is not a function`。

### [6.5] [中] `settingsNormalizer` 未校验 `language` 与 `outputDialect`，脏值经 `...src` 原样透传
- 位置：`src/settings/settingsNormalizer.ts:91-98,96-147`
- 触发场景：`data.json` 含 `{"outputDialect": "unicodee"}`、`{"outputDialect": null}` 或 `{"language": 123}`。
- 问题分析：展开 `...src` 后未覆盖校验 `language` 与 `outputDialect`，脏值留在 `PluginSettings` 中并在下次保存时写回磁盘。
- 验证结论：**已复现（Node）**。实测均原样透传。

### [6.2] [中] `RuleStore`/`TriggerStore` 读-改-写与延迟 `applyRules` 在异步写入期间会丢失并发修改
- 位置：`src/settings/ruleStore.ts:212-224`、`src/settings/triggerStore.ts:131-145`（调用方 `settingRuleList.ts:118-127`、`ruleRowRenderer.ts:92-102,160-166`）
- 触发场景：两次保存间隔小于 `adapter.write` 耗时（如 blur 编辑同时点开关，或连续切换两行开关）。
- 问题分析：两次操作均基于未更新的旧快照构 payload，等 `await write` 完成后才 `applyRules`/`applyData`，造成修改互相覆盖丢失。
- 验证结论：**已复现（Node）**。`r1` 写入在途时关闭 `r2`，最终内存与磁盘均为 `r1: true, r2: false`。

### [6.3] [中] 新建内联草稿行 blur 自动保存与删除按钮竞态，已删除草稿会被写回
- 位置：`src/settings/ruleRowRenderer.ts:92-102,118-119,182`、`src/settings/triggerRowRenderer.ts:107-113,122,171`、`src/settings/settingRuleList.ts:129-134`
- 触发场景：新建文本草稿行输入合法内容后直接点击该行垃圾桶按钮。
- 问题分析：blur 先触发异步 `onCommitRule(localDraft, true)`，随后 click 闭包中 `isNewDraft` 仍为 `true`，只清 `pendingNewTextDraft` 并重渲染，不取消/等待在途保存，写入完成后规则复活。触发器草稿行存在同样路径。
- 验证结论：**代码确认**。

### [6.6] [中] 触发器分类 Reset/Import 后未清空 pending 草稿，草稿行残留且可继续写入
- 位置：`src/settings/settingTriggerList.ts:59-76,125-130,162-167`
- 触发场景：触发器列表存在未提交 `pendingNewTextDraft` 时执行 Reset 确认或 Import JSON。
- 问题分析：`refreshAll()` 未将 `pendingNewTextDraft` 置空（对比 `settingInputPage.ts:100` reset 时显式清空），草稿行残留并可继续提交写进刚重置/导入的分类。
- 验证结论：**代码确认**。（额外附注，不计入 68 项：`settingInputPage.ts:82-89` 的规则列表 `import` 回调也未清空 `pendingNewTextDraft`。）

### [6.8] [低] 移动端退出「智能输入」页不清空未提交草稿，重进后草稿行残留
- 位置：`src/settings/settingTab.ts:170-199,212-215`、`src/settings/settingInputPage.ts:53-56`、`src/settings/settingRuleList.ts:64-68`
- 触发场景：移动端打开 设置 → 智能输入 → 新增文本草稿 → 返回 → 重进。
- 问题分析：桌面端 `backToHome()` 调 `clearPendingDraft()`，移动端关闭仅执行 `ruleList.destroy()`，未清理 `pendingNewTextDraft`。
- 验证结论：**代码确认**。
