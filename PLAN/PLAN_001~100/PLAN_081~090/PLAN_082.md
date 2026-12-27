# PLAN 82 — 修复已确认 Bug 批次 9–11（可视化几何触控、设置持久化竞态、UI 细节与调试工具守卫）

日期：2026-12-22

## 1. 需求与根因

依据 [BUG.md](../../../BUG.md) 总索引，在前 8 批（50 项）完成后，一次性完成剩余第 9–11 批共 **18 项**已确认缺陷修复（总计 68/68 收口）。全过程坚持**极简、少特例、少补丁、系统化/体系化重构**原则，按零文件重叠的职责边界由 3 个并行子代理分别实施：

- **批次 9（`BUG/BUG_9.md`，6 项：`5.6, 5.10, 5.12, 5.4, 5.7, 5.9`）**：可视化编辑器几何、选区手柄与触控交互（收口 Section 5 12/12）。
  - `[5.6]` `hitTestCaretStop` 在软换行断点处额外按第二行 `rightMarker` 评分，而 `computeCaretRect` 仅用第一行 `leftMarkers` 计算，导致点击第二行行首命中 `stop` 后光标却画在第一行末尾；
  - `[5.10]` `consumePendingClickIfAny` 先 `clearPendingClick` 再以 400ms 固定超时丢弃，冷启动 MathJax > 400ms 或长按拖拽等待首帧测量时丢失落点；
  - `[5.12]` 横向滚动宽公式与 `ResizeObserver` 每次同步清空 `geom` 并全量重跑 `querySelectorAll` + `getComputedStyle` + `getBoundingClientRect`（且块级公式也执行仅行内用的 `collectInlineAtomicBoxes`），造成明显帧性能热点；
  - `[5.4]` `contextmenu` 在已有选区时一律保持旧选区，在选区外右键执行 Cut/Paste 作用于错误内容；
  - `[5.7]` 触控长按进入 `sliding` 后多指按下未取消滑动；`startDragSession` 未按 `touch.identifier` 追踪主触点，且 `touchend` 不检查主触点/剩余触点即终止拖拽；
  - `[5.9]` `hideTransientUi()` 未隐藏移动端起止选区手柄，且 CSS `.sl-visual-handle-layer.has-selection.is-touch-handles` 未要求 `.is-focused`，导致失焦后旧手柄悬浮残留。
- **批次 10（`BUG/BUG_10.md`，6 项：`6.1, 6.5, 6.2, 6.3, 6.6, 6.8`）**：设置归一化、持久化竞态与草稿状态。
  - `[6.1]`（高）`settingsNormalizer` 将 `data.json` 中非字符串键位直接传给 `resolveFeatureKeybind` → `normalizeKeyCombo` 调用 `raw.trim()` 抛 `TypeError`，中断插件加载；
  - `[6.5]` `normalizePluginSettings` 通过 `...src` 透传未校验的 `language` / `outputDialect`（及潜在未知脏键）；
  - `[6.2]` `RuleStore` / `TriggerStore` 采用读旧快照 + 异步写盘后才 `applyRules`/`applyData`，并发写盘期间先发修改被后发旧快照覆盖；
  - `[6.3]` 新建内联草稿行 blur 自动保存与删除按钮 click 竞态，`delBtn` 闭包固化 `isNewDraft = true` 仅清本地草稿不删除已入库/在途保存规则，导致已删草稿复活；
  - `[6.6]` 触发器分类 Reset/Import 后未清空 `pendingNewTextDraft`（且规则列表 Import 同样漏清）；
  - `[6.8]` 移动端退出「智能输入」页仅调 `ruleList.destroy()` 未清空 `pendingNewTextDraft`，重进后草稿行残留。
- **批次 11（`BUG/BUG_11.md`，6 项：`6.4, 6.9, 6.10, 6.11, 6.7, 6.12`）**：设置 UI 细节、调试工具守卫与测试脚本（收口全部 68/68）。
  - `[6.4]` 键位输入框在 `onChange` 中逐字符调用 `commitKeybind`，首字符合法即覆盖 `lastValid` 并落盘，失焦非法时不回滚；
  - `[6.9]` `LazyMathPreviewManager` 在 `drainQueue` 跳过已断开 DOM 节点时未从 `queuedSet` / `pending` / `observer` 移除，造成强引用泄漏；
  - `[6.10]` JS 规则编辑器按 Tab 缩进更新 `draft.code` 与文本规则 trigger `onChange` 均未调用 `onRefreshPreview()`；
  - `[6.11]` `ConfirmResetModal` 缺少 `try/catch` 错误展示与在途防重入保护（且与 `JsonImportModal` 异步提交逻辑重复）；
  - `[6.7]` `obs-debug` 的 `isAllowedVaultPath` 与 `buildVaultGuardSnippet` 退化为只比对 basename `"testobsidian"`，且 `act keys/type/ime/click/drag` 与 `shot` 未校验仓库守卫；
  - `[6.12]` `scripts/run-tests.mjs` 仅按 `basename(entry)` 生成 `.tmp/*.mjs`，不同子目录同名测试会静默互相覆盖。

## 2. 目标语义与方案

### 2.1 批次 9 — 可视化编辑器几何、选区手柄与触控交互
1. **`[5.6]` 单一软换行光标模型（`geometryMap.ts`）**：
   - 提炼统一内部函数 `resolveCaretRects(stop, geom): { primary: CaretRect; secondary?: CaretRect }`，由 `computeCaretRect` 与 `hitTestCaretStop` 共同消费，消除两处计算逻辑分叉：
     - 当 `!stop.placeholderMarker`、`leftRects.length > 0`、`rightRect` 存在、且 `stop.rightMarker` 不是脚本依赖标记（`!stop.rightMarker.startsWith("mjx-sl-sc-")`，避免将 `\sum_{i=1}` 下标误判为换行），并且 `rightRect.top > leftCaret.top + leftCaret.height - 2` 且 `rightRect.left < maxRight - 1` 时，判定该 stop 跨越行内软换行断点；
     - `primary` 取下一行行首矩形（`rightRect.left` 与 `ensureReadableHeight(rightRect, undefined, geom)`），`secondary` 保留上一行行尾矩形；
     - `computeCaretRect` 返回 `primary`（点击第二行行首命中该 stop 时光标精确落在该行行首，且 `ArrowUp`/`ArrowDown` 行判定准确）；`hitTestCaretStop` 同时对 `primary` 与 `secondary` 评分（点击第一行行尾空白处仍命中该断点 stop）。
2. **`[5.10]` 作用域化且冷启动友好的待消费点击（`visualMathWidget.ts`、`visualMathInteractions.ts`、`visualWidgetSession.ts`）**：
   - `PendingClickCoords` 增加 `regionBlockFrom?: number`，将点击绑定至触发区域；
   - 抽出纯函数 `resolvePendingClickDisposition(pending, now, regionBlockFrom, hasGeom)`（置于零 Obsidian 依赖的 `selectionGeometry.ts` 供 `visualWidgetSession.ts` 与单测复用）：
     - `!hasGeom` 时返回 `"defer"`（暂不清除，等待几何测量就绪）；
     - `regionBlockFrom` 不匹配，或 `!pending.pointerDown && now - pending.at > 5000`（冷启动宽裕窗口，且按住鼠标期间永不过期）时返回 `"discard"`；
     - 否则返回 `"consume"` 并清除后执行命中与拖拽接力。
3. **`[5.12]` rAF 合并重排 + 滚动纯坐标平移 + 按需原子盒采集（`geometryMap.ts`、`visualWidgetSession.ts`）**：
   - `measureVisualGeometry` 增加可选参数 `{ includeAtomicBoxes?: boolean }`（默认 `true` 保持兼容，块级 widget 传 `false` 跳过仅行内边框使用的 `collectInlineAtomicBoxes`）；
   - `geometryMap.ts` 导出纯函数 `translateMeasuredGeometry(geom, dx, dy)`，以 O(N) 纯数值平移 `rects`/`contentRect`/`atomicBoxes`，零 DOM 查询、零强制回流；
   - `VisualWidgetSession` 记录测量时的 `measuredScroll = { left, top }`，引入统一 rAF 调度器 `scheduleRelayout(kind: "scroll" | "full")`（`"full"` 覆盖 `"scroll"`，在 `destroy()` 与直接重测时自动 `cancelAnimationFrame`）：
     - `contentEl` 自身滚动时立即 `hideTransientUi()` 并调度 `"scroll"`，每帧仅按 `ΔscrollLeft/ΔscrollTop` 调用 `translateMeasuredGeometry` 平移并更新光标/选区；
     - 嵌套滚动或 `ResizeObserver` 调度 `"full"`，每帧最多全量重测一次。
4. **`[5.4]` 选区内外右键精确判定（`selectionGeometry.ts`、`visualHandleController.ts`）**：
   - `selectionGeometry.ts` 导出纯函数 `isPointInSelectionOverlay(overlay, originRect, clientX, clientY, slopPx = 2)`；
   - `VisualHandleController` 在 `contextmenu` 中：当存在非空选区时，若点击点位于当前选区高亮矩形内（无 overlay 快照时回退校验命中偏移在 `[from, to]` 内）则保留选区并以 `hasSelection = true` 打开菜单；若点击点在选区外，则将光标折叠到命中位置并以 `hasSelection = false` 打开菜单。
5. **`[5.7]` 主触点 `identifier` 追踪与多指取消滑动（`dragSession.ts`、`touchGesture.ts`、`visualHandleController.ts`）**：
   - `DragSessionOptions` 增加 `touchId?: number`，抽出 `findTouchById(list, touchId)` 精确追踪主触点：
     - `onTouchMove` 仅响应主触点坐标，忽略副指移动；
     - `onTouchEnd` / `onTouchCancel` 仅在主触点已不在 `ev.touches` 中（或 `ev.touches.length === 0`）时结束拖拽；
     - `bindHandlePointerStart` 将 `ev.touches[0].identifier` 透传给手柄拖拽会话；
   - `attachTouchGesture` 记录主触点 `primaryTouchId` 并传给 `startDragSession`；`onTouchStart` 在 `event.touches.length !== 1` 时不仅取消 `pending` 定时器，也在 `phase === "sliding"` 时立即 `stopSlide()`、切为 `"cancelled"` 并回调 `opts.onLongPressEnd()`；`finishTouch` 仅在全部手指抬起（`touches.length === 0`）后复位 `"idle"`，避免副指抬起误触发 tap。
6. **`[5.9]` 统一失焦/瞬态 UI 隐藏移动端选区手柄（`visualSelectionRenderer.ts`、`visualSelectionOverlay.ts`、`styles.css`）**：
   - `VisualSelectionRenderer.setTouchHandlesVisible(false)` 立即移除 `handleHostEl` 上的 `is-touch-handles` 类（与 `setCaretHandleVisible` 对称）；
   - `VisualSelectionOverlay.hideTransientUi()` 同步调用 `this.renderer.setTouchHandlesVisible(false)`；
   - `styles.css` 为 `.sl-visual-handle-layer.has-selection.is-touch-handles` 补齐 `.is-focused` 前置条件，与单光标手柄保持严格一致。

### 2.2 批次 10 — 设置归一化、持久化竞态与草稿状态
1. **`[6.1]` & `[6.5]` 显式 Schema 构造 + 键位类型防线（`src/input/keybindUtils.ts`、`src/settings/settingsNormalizer.ts`）**：
   - `normalizeKeyCombo`、`normalizeHotkey`、`resolveFeatureKeybind` 入口统一增加 `typeof raw !== "string"` 守卫，彻底杜绝非字符串键位抛出 `TypeError`；
   - `normalizePluginSettings` 废除 `{ ...d, ...src, ... }` 危险展开，先校验 `loaded` 为非数组普通对象，再对 `PluginSettings` 全部 21 个字段逐一显式归一化（含 `language: "auto" | "zh" | "en"` 与 `outputDialect: "latex" | "unicode" | "raw"` 枚举白名单校验），编译期由返回类型 `PluginSettings` 保证穷尽无遗漏，同时自动剥离 `mobileToolbarInitialized` 等历史/未知脏键。
2. **`[6.2]` 共享串行写盘队列 + 校验后即时提交 + 原子 `mutate` API（`src/settings/storeUtils.ts`、`ruleStore.ts`、`triggerStore.ts`、`settingRuleList.ts`、`settingTriggerList.ts`）**：
   - 新建零外部依赖的 `src/settings/storeUtils.ts`（统一承载 `normalizeVaultPath`、`ensureStorageDir`、`createSerialAsyncQueue`，以及行级/列表级草稿状态抽象 `InlineDraftRowGuard`、`ListDraftCoordinator`，消除规则与触发器两套重复代码）；
   - `RuleStore.save` 与 `TriggerStore.saveCategory` 统一采用「同步校验 → 立即更新内存快照并递增 `writeEpoch` → 经 FIFO 队列串行落盘（失败且未被更新版本覆盖时回滚至最近一次成功落盘快照）」，同时提供原子化 `mutate(updater)` / `mutateCategory(category, updater)`，并在 `load` / `syncRulesForLocale` / `importJson` / `resetToDefaults` / `resetCategory` 共享同一串行队列；
   - `RuleListController` 与 `TriggerListController` 的全部增/改/开关/删除/排序均通过 `mutate` / `mutateCategory` 提交，彻底根除并发修改覆盖丢失。
3. **`[6.3]` 消除内联草稿 blur 自动保存与删除按钮竞态（`ruleRowRenderer.ts`、`triggerRowRenderer.ts`、`settingRuleList.ts`、`settingTriggerList.ts`）**：
   - 统一删除语义：`onDeleteRule(rule)` 不再依赖陈旧闭包布尔值 `isNewDraft`，而是单一幂等删除路径——若匹配 `pendingNewTextDraft.id` 则清空草稿，并统一通过 `store.mutate` / `store.mutateCategory` 删除库中对应 `id`（若不存在则无须写盘），随后刷新视图；
   - 行渲染器层：`delBtn` 监听 `mousedown` 调用 `ev.preventDefault()` 阻止点击删除前误触发输入框 `blur`，同时维护行内 `discarded` 标志阻断任何晚到的 `commitIfValid` 提交。
4. **`[6.6]` & `[6.8]` 统一草稿生命周期不变量（`settingRuleList.ts`、`settingTriggerList.ts`、`settingInputPage.ts`、`settingTab.ts`）**：
   - `RuleListController` 与 `TriggerListController` 均提供 `clearPendingDraft()`，并在各自的 `destroy()`、Reset、Import 路径中统一清空 `pendingNewTextDraft`（含规则列表 `import` 同步补齐，形成零特例统一不变量）；
   - 移动端关闭智能输入 Modal 与桌面端切页/关闭设置均经 `destroy()` 自动清理未提交草稿，移除 `settingTab.ts` 中散落的重复 `clearPendingDraft()` 特判调用。

### 2.3 批次 11 — 设置 UI 细节、调试工具守卫与测试脚本
1. **`[6.4]` 键位输入框「实时校验 + 提交/回滚」状态机（`src/settings/settingGeneralSection.ts`）**：
   - 抽出纯函数 `validateKeybindDraft(raw, allowEmpty)` 与 `resolveKeybindCommit(raw, lastValid, allowEmpty)`：
     - `onChange` 仅做实时校验提示，绝不写入设置也不覆写 `lastValid`；
     - 仅在 `blur`、`Enter`、录制器回调或 Reset 按钮触发提交；
     - 失焦或按 `Escape` 时若输入非法（或非 `allowEmpty` 为空），恢复输入框为 `lastValid` 并清空错误提示，不污染已持久化设置；合法且与 `lastValid` 不同时更新 `lastValid`、回写规范化字符串并持久化。
2. **`[6.9]` `LazyMathPreviewManager` 统一节点释放路径（`src/settings/mathPreview.ts`）**：
   - 提炼私有方法 `releaseTarget(target)` 统一清理 `queuedSet`、`pending` 与 `observer.unobserve(target)`；
   - `drainQueue` 遇到 `!target.isConnected` 或缺失 `getter` 时一律调用 `releaseTarget(target)`；`IntersectionObserver` 回调遇到不在 `pending` 或已断开节点时同样及时释放，`refresh()` 亦复用 `releaseTarget`。
3. **`[6.10]` 编辑器全路径刷新预览（`src/settings/ruleEditorView.ts`）**：
   - 文本规则 `trigger` 的 `onChange` 补齐 `onRefreshPreview()`；
   - JS 规则编辑器抽取统一代码同步逻辑，使 `input` 与 `Tab` 缩进均更新 `draft.code` 并立即调用 `onRefreshPreview()`。
4. **`[6.11]` 统一 Modal 异步提交保护（`src/settings/ruleActionModals.ts`）**：
   - 在 `ActionModalBase` 提炼共享方法 `bindAsyncActionButton(button, errEl, action, successNotice)`，统一提供 `busy` 防重入锁、等待期间按钮禁用、`try/catch` 展示错误信息与 `finally` 复位；
   - `JsonImportModal` 与 `ConfirmResetModal` 均复用该基类方法（`ConfirmResetModal` 补齐错误容器 `errEl`）。
5. **`[6.7]` `obs-debug` 严格完整路径仓库守卫与全动作覆盖（`tools/obs-debug/config.mjs`、`probes.mjs`、`actions.mjs`、`cli.mjs`、`obs-debug.test.mjs`）**：
   - `config.mjs` 导出 `normalizeVaultPath(p)`，`isAllowedVaultPath(vaultPath, allowedPath = DEFAULT_VAULT_PATH)` 严格比对完整规范化路径，移除 basename 回退漏洞；
   - `probes.mjs` 的 `buildVaultGuardSnippet(allowedPath = DEFAULT_VAULT_PATH)` 校验完整规范化 `basePath`，并导出 `assertAllowedVault(cdp)` 复用同一守卫；为 `probeResolveRect` 与 `probeFreezeCaret` 同样补齐守卫；
   - `actions.mjs` 的 `dispatchKeys`、`dispatchType`、`dispatchIme`、`dispatchClick`、`dispatchDrag`、`captureScreenshot` 在执行前一律 `await assertAllowedVault(cdp)`（覆盖 CLI `act`/`shot` 与剧本执行全部入口）。
6. **`[6.12]` 测试脚本保留相对目录层级与隔离临时目录（`scripts/run-tests.mjs`）**：
   - 使用 esbuild `outdir` + `outbase: "tests"` + `outExtension: { ".js": ".mjs" }`（并导出 `resolveTestBundlePath`、`createIsolatedRunDir`、`createObsidianTestStubPlugin`、`runTests`，以 `isDirectRun` 保护模块导入）输出至独立临时目录（`.tmp/run-<pid>-<ts>-<rand>`），彻底消除不同子目录同名 `.test.ts` 互相覆盖与并发测试碰撞，并在 `finally` 中完整清理。

### 2.4 版本递增
- 3 个子代理全部完成后，由主控统一将 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 从 `"168"` 递增至 `"169"`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_081~090/PLAN_082.md`：本计划文档。
- `src/settings/storeUtils.ts`：纯路径规范化、目录确保、FIFO 串行异步队列与统一内联草稿协调器（`InlineDraftRowGuard` / `ListDraftCoordinator`，供规则与触发器列表/存储共享）。
- `tests/settings/settingsNormalizerAndDrafts.test.ts`：批次 10 设置归一化、并发持久化与草稿生命周期单测。
- `tests/settings/settingsUiAndPreview.test.ts`：批次 11 键位输入状态机、懒加载预览释放、编辑器刷新、重置 Modal 保护与测试输出路径映射单测。

### 修改
- **批次 9**：`src/editor/visual/geometryMap.ts`、`src/editor/visual/selectionGeometry.ts`、`src/editor/visual/visualMathWidget.ts`、`src/editor/visual/visualWidgetSession.ts`、`src/editor/visual/visualMathInteractions.ts`、`src/editor/visual/visualHandleController.ts`、`src/editor/visual/touchGesture.ts`、`src/editor/visual/dragSession.ts`、`src/editor/visual/visualSelectionOverlay.ts`、`src/editor/visual/visualSelectionRenderer.ts`、`styles.css`、`tests/visual/geometryMap.test.ts`、`tests/visual/visualOverlayAndTouch.test.ts`
- **批次 10**：`src/input/keybindUtils.ts`、`src/settings/settingsNormalizer.ts`、`src/settings/ruleStore.ts`、`src/settings/triggerStore.ts`、`src/settings/ruleRowRenderer.ts`、`src/settings/triggerRowRenderer.ts`、`src/settings/settingRuleList.ts`、`src/settings/settingTriggerList.ts`、`src/settings/settingInputPage.ts`、`src/settings/settingTab.ts`、`tests/settings/ruleStoreSync.test.ts`
- **批次 11**：`src/settings/settingGeneralSection.ts`、`src/settings/mathPreview.ts`、`src/settings/ruleEditorView.ts`、`src/settings/ruleActionModals.ts`、`tools/obs-debug/config.mjs`、`tools/obs-debug/probes.mjs`、`tools/obs-debug/actions.mjs`、`tools/obs-debug/cli.mjs`、`tools/obs-debug/obs-debug.test.mjs`、`scripts/run-tests.mjs`
- **收尾**：`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `"168"` → `"169"`）

### 删除
- 删除 `ruleStore.ts` 与 `triggerStore.ts` 中重复的局部 `normalizeVaultPath` 与 `ensureDir`（收拢至 `storeUtils.ts`）；
- 删除 `ruleRowRenderer.ts` / `triggerRowRenderer.ts` 的 `onDeleteRule` 冗余 `isNewDraft` 参数；
- 删除 `settingTab.ts` 中多余的手工 `this.inputPage.clearPendingDraft()` 特判调用（由 `destroy()` 生命周期不变量统一保障）；
- 删除 `tools/obs-debug/config.mjs` 中的 basename 回退放行分支。

## 4. 验证方式

1. 静态与单测门禁：`npm run typecheck`、`npm test`、`node --test tools/obs-debug/obs-debug.test.mjs`、`npm run lint`、`npm run build` 全部通过，确认零新增 Lint 告警且 `main.js` 未内联外部依赖。
2. 部署验证：运行 `node tools/gemini-console/call.mjs verify deploy=true` 确认编译/检验并同步部署至 `C:\Users\Administrator\Desktop\TestObsidian`。
3. 真机 CDP 验证：在 `TestObsidian` 上重载插件，执行冒烟与回归剧本套件（`run --all`），并专项验证：
   - 软换行行内公式点击第二行行首光标落点一致、选区外右键移动光标、移动端失焦后选区手柄隐藏；
   - 设置页键位输入不逐字落盘且非法失焦回滚、草稿创建/退出清理、并发切换开关无丢失；
   - `obs-debug` 拒绝非测试库路径与受控动作守卫生效；
   - 控制台零报错且清理所有沙盒笔记与临时文件。

## 5. 回退方案

- 若任一批次引入回归，可按 `git checkout -- <对应批次文件清单>` 独立回退该批次改动，或整批回退本计划提交并恢复 `BUILD_TAG` 为 `"168"`，重新执行 `npm run build` 与部署验证即可恢复至 `d94773e` 状态。
