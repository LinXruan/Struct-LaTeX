# BUG 10 — 设置页大重构：共享指针拖拽原语、事务化草稿存储与移动端布局

- **所属阶段**：Phase 7 — 设置交互、持久化与响应式样式
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：12 项（**High 3** / **Medium 5** / **Low 4**：`S-03`、`S-04`、`S-05`、`S-06`、`S-07`、`S-08`、`S-09`、`S-10`、`S-16`、`S-17`、`S-18`、`S-19`）
- **前置依赖**：[BUG_3.md](BUG_3.md)（去负缓存 MathJax）、[BUG_4.md](BUG_4.md)（Schema 与预览引擎）；*若紧急修复 3 项 High（`S-03`/`S-04`/`S-05`），可在 `BUG_1` + `BUG_3` 后提前独立交付*。
- **解除阻塞**：一次性清空剩余全部 3 项 High 缺陷与设置页全部异步/拖拽/缓存/销毁泄漏隐患，实现 82 项全量收官。
- **改动影响域**：`src/settings/*`、`styles.css`；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么拒绝逐项打补丁
设置页的 12 项问题横跨 11 个文件，本质归于 4 处可复用原语缺失：
1. **重复且缺清理的手写 Pointer 拖拽**（`S-04`、`S-09`、`S-17`）：`ruleDragSort.ts` 与 `inlineColorPicker.ts` 各自手写全局 `pointermove`/`pointerup` 监听，都不校验 `pointerId`（多指错乱），且 `ruleDragSort` 没提供销毁取消接口，关弹窗或切筛选直接把全 Obsidian 的 `cursor: grabbing` / `user-select: none` 锁死。
2. **乐观清草稿 + 无并发/重入保护的表单提交**（`S-05`、`S-10`、`S-16`、`S-18`）：`ListDraftCoordinator.upsertAndSave` 在 `await` 写盘前就同步清空了 `pendingDraft`，一旦写盘失败回滚，草稿直接蒸发且失焦回调产生未捕获拒绝；保存按钮无防重入锁；草稿 ID 仅靠毫秒时间戳会碰撞；重复点「+ 新增」直接静默覆盖未保存草稿。
3. **异步预览与组件销毁缺统一生命周期契约**（`S-06`、`S-07`、`S-08`、`S-19`）：`renderMathPreviewNow` 缺代次令牌（快输覆盖）；`LazyMathPreviewManager` 把筛选离屏的缓存行永久 `unobserve` 导致重新挂载后永久空白；多个快捷键录制器彼此不互斥；搜索防抖定时器销毁未清理。
4. **移动端 CSS Grid 隐式自动放置错位**（`S-03`）：≤640px 下规则行 4 个子元素落入 3 列 Grid 且 `previewEl` 跨 `2/4`，把 `actions` 挤进第 3 行仅 16px 宽的第 1 列。

### 核心极简重构设计
1. **抽象共享单指指针拖拽原语 `bindSinglePointerDrag`（删除两处重复监听样板）**：
   - 在精简工具模块（如 `src/settings/pointerDrag.ts`，≤80 行）封装 `bindSinglePointerDrag(win, startEvent, callbacks) => { cancel() }`：
     - 自动锁定 `startEvent.pointerId`，忽略其他手指事件（一次性根除 `S-09`、`S-17`）；
     - 监听 `pointermove` / `pointerup` / `pointercancel` / `blur`，并向外返回幂等 `cancel()` 句柄；
   - `ruleDragSort.ts` 维护并导出可由 `RuleListController.destroy()` / `TriggerListController.destroy()` 与筛选切换调用的 `cancelActiveDrag()`，彻底消灭全局样式锁死与幽灵节点残留（`S-04`）。
2. **事务化草稿存储与表单防重入（`storeUtils.ts` + 编辑器/行渲染器）**：
   - `ListDraftCoordinator.upsertAndSave` 改为**严格等待 `await this.hooks.mutate(...)` 成功返回 `true` 后**再清除 `pendingDraft`；失焦提交统一 `.catch` 提示并保留草稿供重试（`S-05`）；
   - 草稿 ID 改用 `${prefix}-${Date.now().toString(36)}-${++seq}` 单调防碰撞（`S-16`）；点击「+ 新增」若已存在未保存草稿，聚焦复用或明确确认而非静默覆盖（`S-18`）；
   - `ruleEditorView.ts` 与 `triggerEditorView.ts` 的保存操作增加统一 `saving` 防重入锁并禁用按钮直至 `finally` 恢复（`S-10`）。
3. **预览代次令牌、重观察复用与全局录制器互斥（`mathPreview.ts`、`ruleInlinePanels.ts`、`settingToolbar.ts`）**：
   - `renderMathPreviewNow` 用 `WeakMap<HTMLElement, number>` 为每个预览节点维护递增代次，微任务回调发现代次过期立即丢弃（`S-06`）；
   - `LazyMathPreviewManager` 用 `WeakSet<HTMLElement>` 记录已完成渲染的节点；`settingRuleList.ts` 命中 `rowCache` 重新挂载时幂等调用 `previewManager.observe(previewEl, getter)`（已渲染则 O(1) 跳过，未完成渲染则重新纳入观察，彻底消灭 `S-07`）；
   - `ruleInlinePanels.ts` 引入模块级 `activeRecorderCleanup` 单例互斥，启动新录制或失焦/页面销毁时自动终止前一个录制器（`S-08`）；
   - `ToolbarHandle` 增加 `destroy()` 清理 `searchTimer`，由列表控制器 `destroy()` 统一调用（`S-19`）。
4. **声明式移动端 Grid 布局（`styles.css`）**：
   - 将 `@media (max-width: 640px)` 下规则行重构为显式 `grid-template-areas`（或显式行列坐标 + `minmax(0, 1fr)`）：第 1 行 `[handle, left, actions]`、第 2 行 `[., preview, preview]`，保证 `actions` 永不被挤入 16px 窄列，长文本零横向溢出（`S-03`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| 共享 `bindSinglePointerDrag`（`pointerId` 锁 + 外部 `cancel()`） | `S-04`、`S-09`、`S-17` |
| `ListDraftCoordinator` 写后清草稿 + 防重入 + 防碰撞 + 复用保护 | `S-05`、`S-10`、`S-16`、`S-18` |
| 预览代次令牌 + 缓存行幂等重观察 + 录制器单例互斥 + Toolbar `destroy` | `S-06`、`S-07`、`S-08`、`S-19` |
| 移动端规则行显式 Grid 区域 + `minmax(0, 1fr)` | `S-03` |

---

## 二、涉及文件清单

- **新增**：`src/settings/pointerDrag.ts`（≤80 行，共享单指拖拽与取消原语）
- **核心重构**：
  - [src/settings/ruleDragSort.ts](../src/settings/ruleDragSort.ts)
  - [src/settings/inlineColorPicker.ts](../src/settings/inlineColorPicker.ts)
  - [src/settings/storeUtils.ts](../src/settings/storeUtils.ts)
  - [src/settings/ruleRowRenderer.ts](../src/settings/ruleRowRenderer.ts)
  - [src/settings/triggerRowRenderer.ts](../src/settings/triggerRowRenderer.ts)
  - [src/settings/settingRuleList.ts](../src/settings/settingRuleList.ts)
  - [src/settings/settingTriggerList.ts](../src/settings/settingTriggerList.ts)
  - [src/settings/ruleEditorView.ts](../src/settings/ruleEditorView.ts)
  - [src/settings/triggerEditorView.ts](../src/settings/triggerEditorView.ts)
  - [src/settings/ruleFilter.ts](../src/settings/ruleFilter.ts)
  - [src/settings/mathPreview.ts](../src/settings/mathPreview.ts)
  - [src/settings/ruleInlinePanels.ts](../src/settings/ruleInlinePanels.ts)
  - [src/settings/settingToolbar.ts](../src/settings/settingToolbar.ts)
  - [styles.css](../styles.css)（≤640px 规则行 Grid 布局）
- **测试目录**：`tests/settings/`

---

## 三、涵盖缺陷全量明细（12 项）

### S-03｜High｜Confirmed｜移动端（≤640px）输入规则行 CSS Grid 自动布局错位，`actions` 被挤进 16px 窄列
- **位置**：[styles.css:1287-1293](../styles.css#L1287-L1293)
- **复现输入**：窄屏或移动端打开「智能输入」规则列表。
- **根因**：4 个子元素在 `16px 1fr auto` 网格中因 `previewEl` 跨 `2 / 4` 自动换行，把 `actions` 挤到第 3 行 16px 第 1 列，且缺 `minmax(0, 1fr)`。
- **影响**：所有规则行开关/编辑/删除按钮严重错位与横向溢出。

### S-04｜High｜Confirmed｜拖拽排序无外部取消清理钩子，销毁/失焦时残留全局锁死与监听器
- **位置**：[src/settings/ruleDragSort.ts:29,240-283](../src/settings/ruleDragSort.ts#L29)
- **复现输入**：拖拽规则行期间按 Escape、关闭设置弹窗或切换筛选销毁列表。
- **根因**：`cancelActiveDrag` 未导出供控制器 `destroy()` 调用。
- **影响**：残留幽灵卡片与 `body.struct-latex-is-dragging` 全局样式锁死，`scrollRaf` 空转，泄漏 4 个窗口监听器。

### S-05｜High｜Confirmed｜写入失败时 `pendingDraft` 被提前清除且失焦提交产生未捕获拒绝
- **位置**：[src/settings/storeUtils.ts:168-174](../src/settings/storeUtils.ts#L168-L174)、[src/settings/ruleRowRenderer.ts:120-121](../src/settings/ruleRowRenderer.ts#L120-L121)、[src/settings/triggerRowRenderer.ts:122](../src/settings/triggerRowRenderer.ts#L122)
- **复现输入**：行内新建草稿提交时写盘失败（权限/磁盘满/只读盘）。
- **根因**：`await` 前即同步清空 `pendingDraft`，且失焦回调未 `.catch`。
- **影响**：产生未捕获 Promise 拒绝，回滚后草稿丢失，后续编辑保存静默失败。

### S-06｜Medium｜Confirmed｜`renderMathPreviewNow` 缺并发代次守卫，快输时旧预览覆盖新结果
- **位置**：[src/settings/mathPreview.ts:56-68](../src/settings/mathPreview.ts#L56-L68)
- **复现输入**：规则编辑器快输，先入队未缓存 TeX `A` 再同步渲染错误或已缓存 TeX `B`。
- **根因**：无按元素递增请求令牌。
- **影响**：陈旧异步预览覆盖最新结果或语法错误提示。

### S-07｜Medium｜Confirmed｜缓存行在筛选脱离 DOM 后被永久取消观察，预览框永久空白
- **位置**：[src/settings/mathPreview.ts:92-95,155-158](../src/settings/mathPreview.ts#L92-L95)、[src/settings/settingRuleList.ts:165-169](../src/settings/settingRuleList.ts#L165-L169)
- **复现输入**：底部规则刚入队预览即被搜索移出 DOM，清空搜索后命中 `rowCache` 重新挂载。
- **根因**：脱离 DOM 即永久 `unobserve` 且重挂载不再 `observe`。
- **影响**：预览区当次会话永久空白。

### S-08｜Medium｜Confirmed｜多个按键录制器无互斥协调，连续点击两个按钮会同时捕获同一次按键
- **位置**：[src/settings/ruleInlinePanels.ts:60-93](../src/settings/ruleInlinePanels.ts#L60-L93)
- **复现输入**：先后点击「录制单键」与「录制连按」再按键。
- **根因**：独立注册全局 `keydown` 捕获监听器，无互斥取消机制。
- **影响**：同一次按键同时覆写两个录制目标。

### S-09｜Medium｜Confirmed｜拖拽排序未校验 `pointerId`，多指触控抢占坐标或提前结束拖拽
- **位置**：[src/settings/ruleDragSort.ts:225-282](../src/settings/ruleDragSort.ts#L225-L282)
- **复现输入**：触屏拖动规则行时第二指触碰或抬起。
- **根因**：未校验 `ev.pointerId === downEv.pointerId`。
- **影响**：幽灵卡片跳位或提前结束排序。

### S-10｜Medium｜Confirmed｜规则与触发器编辑器保存按钮无防重入/禁用态
- **位置**：[src/settings/ruleEditorView.ts:216-229](../src/settings/ruleEditorView.ts#L216-L229)、[src/settings/triggerEditorView.ts:138-153](../src/settings/triggerEditorView.ts#L138-L153)
- **复现输入**：首次保存尚未 resolve 时双击「保存」。
- **根因**：缺少 `busy` 标志与按钮禁用态。
- **影响**：触发并发重复写盘或重复关闭回调。

### S-16｜Low｜Confirmed｜草稿规则 ID 仅用毫秒时间戳，同毫秒创建会碰撞
- **位置**：[src/settings/ruleFilter.ts:24-25](../src/settings/ruleFilter.ts#L24-L25)、[src/settings/triggerRowRenderer.ts:19-20](../src/settings/triggerRowRenderer.ts#L19-L20)
- **复现输入**：同毫秒连续两次创建草稿。
- **根因**：无自增序号或随机后缀。
- **影响**：重复 ID 导致覆盖或校验报错。

### S-17｜Low｜Confirmed｜取色盘 `bindPointerDrag` 未校验 `pointerId`
- **位置**：[src/settings/inlineColorPicker.ts:26-48](../src/settings/inlineColorPicker.ts#L26-L48)
- **复现输入**：触屏拖动色板/色相条时第二指介入。
- **根因**：未比对 `ev.pointerId`。
- **影响**：色标跳位或提前终止拖拽。

### S-18｜Low｜Confirmed｜已有未保存行内草稿时再点「+ 新增」会静默覆盖丢失草稿
- **位置**：[src/settings/settingRuleList.ts:90-93](../src/settings/settingRuleList.ts#L90-L93)、[src/settings/settingTriggerList.ts:66-68](../src/settings/settingTriggerList.ts#L66-L68)
- **复现输入**：已有未保存草稿时再次点击「+ 新增」。
- **根因**：直接覆写唯一 `pendingDraft`。
- **影响**：未保存内容无警告丢失。

### S-19｜Low｜Confirmed｜搜索防抖定时器 `searchTimer` 在页面销毁时未清理
- **位置**：[src/settings/settingToolbar.ts:131-140](../src/settings/settingToolbar.ts#L131-L140)
- **复现输入**：搜索框输入后 120ms 内关闭设置页。
- **根因**：`ToolbarHandle` 无 `destroy()` 清理定时器。
- **影响**：轻微定时器与闭包泄漏。

---

## 四、不变量与验收清单

1. **自动化单测（`tests/settings/`）**：
   - `ListDraftCoordinator` 写盘失败回滚时 `isPendingDraft` 保持 `true`、无未捕获异常；二次重试成功落盘后清空；
   - `bindSinglePointerDrag` 忽略无关 `pointerId` 且 `cancel()` 幂等清零监听器；
   - `renderMathPreviewNow` 乱序 resolve 时旧结果被代次拦截；缓存行离屏再挂载可正确恢复预览；
   - 两个按键录制器连续点击仅保留后者生效；同毫秒创建 10 个草稿 ID 零碰撞；保存按钮重入拦截。
2. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 打开设置页（含 ≤640px 窄视口验证 `S-03` 规则行按钮对齐无溢出），实测拖拽排序中途按 Escape 关闭设置页后 `body` 无 `struct-latex-is-dragging` 残留、无幽灵节点残留。
