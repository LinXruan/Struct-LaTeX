# PLAN 96 — 设置页大重构：共享指针拖拽原语、事务化草稿存储与移动端布局（BUG 10）

日期：2026-12-25

## 1. 需求与根因

对应 `BUG/BUG_10.md` 全部 12 项缺陷（High 3 / Medium 5 / Low 4：`S-03`、`S-04`、`S-05`、`S-06`、`S-07`、`S-08`、`S-09`、`S-10`、`S-16`、`S-17`、`S-18`、`S-19`），根因集中于 4 处共享原语与生命周期契约缺失：

1. **重复且缺清理的单指拖拽监听**（`S-04`、`S-09`、`S-17`）：`ruleDragSort.ts` 与 `inlineColorPicker.ts` 各自手写全局/节点 `pointer*` 监听，均未锁定 `pointerId` 导致多指介入跳位或提前终止；`ruleDragSort.ts` 未导出外部取消钩子，销毁列表或切筛选时残留 `body.struct-latex-is-dragging` 锁死、幽灵节点、rAF 与窗口监听器。
2. **乐观清草稿与缺失并发/防重入/防碰撞保护**（`S-05`、`S-10`、`S-16`、`S-18`）：`ListDraftCoordinator.upsertAndSave` 在 `await` 写盘前即同步清除 `pendingDraft`，且行内失焦回调未 `.catch`，写盘失败回滚时草稿丢失并产生未捕获拒绝；规则/触发器编辑器保存按钮未复用 `createAsyncActionRunner` 防重入；草稿 ID 仅用毫秒时间戳易碰撞；重复点「+ 新增」直接覆盖未保存草稿。
3. **异步预览、录制器与定时器缺统一生命周期契约**（`S-06`、`S-07`、`S-08`、`S-19`）：`renderMathPreviewNow` 与 `buildPreviewPanel` 缺按元素代次令牌导致快输旧结果覆写新结果；`LazyMathPreviewManager` 对离屏缓存行永久 `unobserve` 且重挂载不再观察导致永久空白；按键录制器缺少模块级互斥协调；`ToolbarHandle` 缺 `destroy()` 清理 `searchTimer`。
4. **移动端规则行 CSS Grid 自动放置错位**（`S-03`）：`≤640px` 下 4 子元素落入 `16px 1fr auto` 网格且 `.struct-latex-rule-preview` 跨 `2 / 4`，将 `.struct-latex-rule-actions` 挤至第 3 行 16px 第 1 列。

## 2. 目标语义与方案

1. **共享单指拖拽原语 `src/settings/pointerDrag.ts`（≤80 行）**：
   - 导出 `bindSinglePointerDrag(win, startEvent, callbacks, captureTarget?) => SinglePointerDragHandle`：锁定 `startEvent.pointerId`，忽略其他指针事件；统一监听 `pointermove`/`pointerup`/`pointercancel`/`blur`；提供幂等 `cancel()` 清理监听并释放 pointer capture。
   - `ruleDragSort.ts` 改为复用 `bindSinglePointerDrag`，导出 `cancelActiveDragSort()`，并在 `RuleListController` / `TriggerListController` 的 `render()`、`destroy()` 与 `StructLatexSettingTab.resetTransientState()` 中调用；拖拽期间忽略额外指针触发新拖拽。
   - `inlineColorPicker.ts` 改为复用 `bindSinglePointerDrag`，活跃拖拽期间忽略第二指 `pointerdown`。
2. **事务化草稿存储、单调 ID 与表单防重入**：
   - `storeUtils.ts`：
     - `ListDraftCoordinator.upsertAndSave` 严格等待 `await this.hooks.mutate(...)` 返回 `true` 后再清除 `pendingDraft`，写盘失败时完整保留草稿供重试；
     - 新增 `createUniqueDraftId(prefix)`（毫秒时间戳 + 单调自增序号）供 `ruleFilter.ts` 与 `triggerRowRenderer.ts` 共享；
     - 新增 `ListDraftCoordinator.ensureDraft(factory)`，已有未保存草稿时保留原草稿不覆盖；列表控制器点击「+ 新增」复用并聚焦已有草稿输入框。
   - `ruleRowRenderer.ts` / `triggerRowRenderer.ts`：行内失焦提交与开关持久化统一 `.catch` 提示错误并保留草稿状态，杜绝未捕获 Promise 拒绝。
   - `ruleEditorView.ts` / `triggerEditorView.ts`：复用 `ruleActionModals.ts` 已有的 `createAsyncActionRunner` 为保存按钮提供防重入锁与禁用态。
3. **预览代次守卫、缓存行幂等重观察、录制器互斥与 Toolbar 销毁**：
   - `mathPreview.ts`：新增 `WeakMap<HTMLElement, number>` 代次令牌与 `invalidateMathPreview(el)`，`renderMathPreviewNow` 异步回调发现代次变化即丢弃；`LazyMathPreviewManager` 使用 `WeakSet<HTMLElement>` 记录已完成渲染节点，离屏仅暂停观察不标记已渲染，`settingRuleList.ts` 命中 `rowCache` 时幂等调用 `previewManager.observe(previewEl, getPreview)` 恢复未渲染节点观察。
   - `ruleInlinePanels.ts`：`buildPreviewPanel` 错误分支调用 `invalidateMathPreview(mathEl)`；`attachKeyRecorder` 引入模块级 `activeRecorderStop` 单例互斥并监听窗口 `blur` 自动取消，导出 `cancelActiveKeyRecorder()`。
   - `settingToolbar.ts`：`ToolbarHandle` 增加 `destroy()` 清理 `searchTimer`，由 `SmartInputPageController` 与 `TriggerListController` 在销毁/重挂载时统一调用。
4. **声明式移动端 Grid 布局（`styles.css`）**：
   - `@media (max-width: 640px)` 下将 `.struct-latex-rule-row` 改为 `grid-template-columns: 16px minmax(0, 1fr) auto` 与显式 `grid-template-areas: "handle left actions" ". preview preview"`，并为 4 个子元素显式绑定 `grid-area` 与 `min-width: 0`。

## 3. 文件清单

- **新增**：
  - `src/settings/pointerDrag.ts`
  - `PLAN/PLAN_001~100/PLAN_091~100/PLAN_096.md`
- **修改**：
  - `src/settings/ruleDragSort.ts`
  - `src/settings/inlineColorPicker.ts`
  - `src/settings/storeUtils.ts`
  - `src/settings/ruleFilter.ts`
  - `src/settings/ruleRowRenderer.ts`
  - `src/settings/triggerRowRenderer.ts`
  - `src/settings/settingRuleList.ts`
  - `src/settings/settingTriggerList.ts`
  - `src/settings/settingInputPage.ts`
  - `src/settings/ruleEditorView.ts`
  - `src/settings/triggerEditorView.ts`
  - `src/settings/mathPreview.ts`
  - `src/settings/ruleInlinePanels.ts`
  - `src/settings/settingToolbar.ts`
  - `src/settings/settingTab.ts`
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` 递增至 `181`）
  - `styles.css`
  - `tests/settings/settingsNormalizerAndDrafts.test.ts`
  - `tests/settings/settingsUiAndPreview.test.ts`
- **删除**：无（清理原两处重复手写 pointer 监听代码）

## 4. 验证方式

1. 补充并运行 `tests/settings/` 自动化单测，覆盖全部 12 项不变量：
   - `ListDraftCoordinator` 写盘失败回滚保留 `pendingDraft`、二次重试成功清空、失焦提交零未捕获异常、`ensureDraft` 不覆盖已有草稿；
   - `bindSinglePointerDrag` 忽略无关 `pointerId`、`cancel()` 幂等清零监听器；`cancelActiveDragSort()` 清除 `body.struct-latex-is-dragging`、幽灵节点与监听器；
   - `renderMathPreviewNow` / `buildPreviewPanel` 乱序 resolve 被代次拦截；缓存行离屏再挂载可恢复预览；
   - 两个按键录制器连续点击仅后者生效；同毫秒创建 10 个草稿 ID 零碰撞；规则与触发器编辑器保存按钮重入拦截；`ToolbarHandle.destroy()` 清理防抖定时器。
2. 执行 `node tools/gemini-console/call.mjs verify deploy=true` 确保 typecheck / test / lint / build / deploy 全绿。
3. 在 `TestObsidian` 通过 CDP 实测设置页：验证 `≤640px` 窄视口下规则行布局对齐无溢出（`S-03`），实测拖拽中途按 Escape / 关闭设置页后无 `struct-latex-is-dragging` 与幽灵节点残留（`S-04`），控制台零报错。

## 5. 回退方案

如出现回归，可直接 `git revert <commit>` 回退本次重构提交（不涉及持久化数据格式或用户配置 Schema 变更，无迁移兼容风险）。
