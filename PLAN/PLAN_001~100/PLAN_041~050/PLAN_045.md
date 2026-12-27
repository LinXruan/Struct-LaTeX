# PLAN 45 — 编辑器触发管道、数学区缓存、插件入口与设置导航架构重构及缺陷修复

日期：2026-12-14

## 1. 需求与根因

完成视觉模型与所见即所得层拆分后，全库剩余的大文件与结构重复集中在编辑器基础层、插件入口及设置面板层：

1. **编辑器触发管道重复与缓存抖动**：
   - `smartJump.ts`（333 行）与 `smartBackspace.ts`（199 行）重复实现约 55 行数学区输入触发预检、`buildRuleContext` 与 `evaluateTriggerRules` 调度样板；
   - `mathRegion.ts`（360 行）的 `docCache` 在同一不可变 `Text` 上仅保存单一 `parseAmbiguousBars` 标志，若两处调用方传入不同配置会互相清空整份文档缓存。
2. **插件入口耦合设置归一化样板**：
   - `src/main.ts`（378 行）内联 75 行逐字段类型兜底代码与四向跳转配置声明，既不易单测又拉长插件生命周期主类。
3. **设置页大文件、导航职责混杂与小缺陷**：
   - `settingTab.ts`（453 行）混杂桌面端 `Escape` 快捷键 `Scope`、滚动位记忆、三层视图切换与页面路由；其中 `openTriggerEditor` 依据 `this.activeJumpMode` 而非实际 `category` 推导父级标题，在移动端或跨类别调用时会显示错误的父级标签；
   - `settingPageModal.ts`（370 行）在 `MobilePageHostModal` 内内联了 4 套 CSS 滑入/滑出类名状态机，而项目已有专责过渡动画的 `mobileTransition.ts`；
   - `triggerRowAndEditor.ts`（298 行）将列表行渲染与全页编辑器揉在一起，与输入规则侧的 `ruleRowRenderer.ts` / `ruleEditorView.ts` / `RuleListController` 不对称；`settingTriggerList.ts` 仍以 199 行闭包实现，渲染时向活 DOM `listEl.createDiv()` 插入临时节点，且与 `RuleListController` 重复 12 行按 ID 重排数组逻辑。

---

## 2. 目标语义与方案

1. **抽离编辑器数学区触发执行器 `src/editor/mathTriggerRunner.ts`**：
   - 统一封装守卫检查、数学区解析、上下文构建与触发规则迭代，供 `smartJump.ts` 与 `smartBackspace.ts` 共享，消除重复逻辑并将 `smartJump.ts` 降至 ~260 行。
2. **修复 `src/editor/mathRegion.ts` 缓存抖动并提炼扫描边界辅助**：
   - 将 `docCache` 改为 `WeakMap<Text, Map<string, AnalyzedMathBlock>>`，按 `${parseAmbiguousBars ? 1 : 0}:${contentFrom}:${contentTo}` 独立索引，杜绝同文档跨配置互相驱逐；提炼 `computeMathScanBounds` 共享窗口熔断计算。
3. **抽离纯设置归一化器 `src/settings/settingsNormalizer.ts` 并精简 `src/main.ts`**：
   - 抽离零 Obsidian 依赖的 `normalizePluginSettings(loaded)` 与四向跳转命令/扩展元数据，使 `src/main.ts` 聚焦插件生命周期装配（~220 行）。
4. **抽离桌面导航壳 `desktopSettingsNavigator.ts` 与智能输入子页控制器 `settingInputPage.ts`，修复面包屑标签缺陷**：
   - 以面向对象 `DesktopSettingsNavigator` 封装桌面端 `Scope` 管理、滚动容器保存/恢复、首页/子页/编辑器三层视图显隐与面包屑挂载；
   - 抽离 `SmartInputPageController`（`settingInputPage.ts`）管理智能输入子页的工具栏、规则列表缓存与导入/导出/重置动作，使 5 大二级设置页路由结构完全对称；
   - 在 `settingJumpSection.ts` 新增 `getJumpModeSpecByCategory(category)`，`settingTab.ts` 改为直接按 `category` 推导触发规则编辑器父级标题。
5. **归位移动端滑动过渡状态机至 `src/settings/mobileTransition.ts`**：
   - 将 `playModalEnterTransition`、`playModalExitTransition`、`playPagePushTransition`、`playPagePopTransition` 迁入 `mobileTransition.ts`，`settingPageModal.ts` 收敛为纯粹的页面栈生命周期管理器（~260 行）。
6. **拆分 `triggerRowAndEditor.ts` 并面向对象化 `TriggerListController`**：
   - 删除 `triggerRowAndEditor.ts`，拆分为 `triggerRowRenderer.ts` 与 `triggerEditorView.ts`；
   - `settingTriggerList.ts` 重构为 `TriggerListController` 类（与 `RuleListController` 对称），改用离屏 `createDiv()` 消除活 DOM 临时插删；
   - 在 `ruleDragSort.ts` 中抽离共享纯函数 `reorderItemsById`，供 `RuleListController` 与 `TriggerListController` 复用。
7. **补充单测与版本号迭代**：
   - 补充 `normalizePluginSettings`、`reorderItemsById`、`analyzeMathRegion` 多选项缓存隔离与 `getJumpModeSpecByCategory` 单测；
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增至 `"142"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_045.md`：本计划文档。
- `src/editor/mathTriggerRunner.ts`：数学区输入触发规则共享评估执行器。
- `src/settings/settingsNormalizer.ts`：纯设置反序列化归一化器。
- `src/settings/desktopSettingsNavigator.ts`：桌面设置页三层视图、滚动位与 `Escape` 导航控制器。
- `src/settings/settingInputPage.ts`：智能输入子页控制器（工具栏、规则列表与导入导出面板）。
- `src/settings/triggerRowRenderer.ts`：触发规则草稿、筛选与列表行渲染器。
- `src/settings/triggerEditorView.ts`：触发规则全页编辑器视图。

### 修改
- `src/editor/mathRegion.ts`：修复 `docCache` 选项隔离并提炼窗口边界计算。
- `src/editor/smartJump.ts`、`src/editor/smartBackspace.ts`：复用 `mathTriggerRunner.ts`。
- `src/main.ts`：复用 `normalizePluginSettings` 并精简扩展与命令装配。
- `src/settings/settingJumpSection.ts`：新增 `getJumpModeSpecByCategory`。
- `src/settings/settingTab.ts`：组合 `DesktopSettingsNavigator`，修复触发规则编辑器父级标题。
- `src/settings/mobileTransition.ts`、`src/settings/settingPageModal.ts`：归位页面滑动过渡类名状态机。
- `src/settings/ruleDragSort.ts`、`src/settings/settingRuleList.ts`、`src/settings/settingTriggerList.ts`：抽离共享 `reorderItemsById`，重构 `TriggerListController` 类。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 更新为 `"142"`。
- `tests/settings/toolbarAndI18n.test.ts`、`tests/editor/smartJumpExit.test.ts`：补充设置归一化、数组重排、类别映射与 `mathRegion` 缓存隔离单测。

### 删除（被取代旧文件）
- `src/settings/triggerRowAndEditor.ts`

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run build` 全部通过，`eslint` 对所有改动文件无新增报错/警告，全库无 `triggerRowAndEditor` 残留引用；
2. 审视 `src/` 全局文件行数分布，确认所有非词典业务文件均保持精简清晰的单一功能结构；
3. 随后同步至 `TestObsidian` 进行真实 PC 端 Obsidian 全功能验收。

---

## 5. 回退方案

- 本次仅涉及内部模块拆分、缓存键修复与设置项归一化提炼，向后完全兼容旧版 `data.json`、`rules.json` 与 `trigger.json`；如需回退，直接 `git checkout` 至 `141_pl_44` 并重新构建即可。
