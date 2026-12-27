# PLAN 92 — 可视化 CM6 大重构（一）：单源焦点状态机、多窗口 Scope 与异步代次（BUG 7）

日期：2026-12-24

## 1. 需求与根因

解决 `BUG/BUG_7.md` 中的全部 9 项缺陷（`VE-01`、`E-03`〔合并原 `VE-17`〕、`VE-03`、`VE-04`、`VE-05`、`VE-06`、`VE-13`、`VE-16`、`VE-19`），同时将超长的 `visualWidgetSession.ts`（498 行）与 `visualMathInteractions.ts`（417 行）按职责拆瘦至 ≤300 行。

4 个核心架构裂缝：
1. **DOM 反查代替会话注册表 + 非静默同步焦点交接（`VE-01`、`VE-03`、`VE-04`）**：`syncProxyFocus` 与 `enterVisualRegionAtBoundary` 通过 `querySelector(".sl-visual-proxy")` 反查 DOM；`destroy()` 未先摘除旧 proxy 类名且直接调用非静默 `focusContentDomSync`，触发同步 `onContentFocus` 重入将焦点弹回垂死旧 proxy，最终坠落至 `document.body`；`proxy.focus()` 未校验 `isActiveElement()` 即报聚焦成功；`interceptMathPointer` 在修饰键或 `.edit-block-button` 早退前漏清 `wantsFocus`。
2. **多窗口 Popout 共享无主全局 `Keymap.Scope`（`E-03`）**：`main.ts` 的 `syncVisualKeymapScope` 失焦分支未核对 `sourceWin === visualKeymapScopeWin`，导致非当前持权窗口失焦/销毁时误弹出另一窗口的快捷键 Scope。
3. **异步渲染、微任务规范化与离屏 `ResizeObserver` 缺统一代次守卫（`VE-05`、`VE-06`、`VE-13`、`VE-16`）**：渲染失败回退微任务漏验 `renderSeq`；`flushFinishRenderMath()` 吞错导致 `geom` 与 `pendingClick` 永久挂起；规范化微任务未受 `undo`/`redo` 与销毁态作废且锁定旧 `fromDocChange` 闭包；后台标签页 `display: none` 的全零 `DOMRect` 覆写有效几何。
4. **选区拦截器过度兜底（`VE-19`）**：`domSelectionGuard` 一刀切拦截所有无 `docChanged`/无 `effects` 的 `select` 事务，误杀外部命令/插件的显式跳转。

## 2. 目标语义与重构方案

### 2.1 单源焦点状态机（消解 `VE-01`、`VE-03`、`VE-04`）
- `VisualMathRuntime` 按 `EditorView` 维护 `activeSessions` 直连注册表（`registerSession` / `unregisterSession` / `focusActiveProxy`），彻底删除所有 `querySelector(".sl-visual-proxy")` 反查。
- `VisualWidgetSession` 构造时注册、`destroy()` 首行立即注销；`VisualProxyAdapter.destroy()` 首行即移除 `VISUAL_PROXY_CLASS`；`handoffVisualFocusOnDestroy` 统一通过 `runtime.focusContentDom(view)`（静默停靠 `contentDOM`，禁止同步重入 `syncProxyFocus`）交接焦点。
- `VisualProxyAdapter.focus(): boolean` 仅在 `this.isActiveElement()` 为真时才重置哨兵并触发 `onFocusChanged(true)`。
- `interceptMathPointer` 对非 `.sl-visual-math` / 非 `.sl-visual-handle-layer` 的左键 `mousedown`，在任何修饰键或 `.edit-block-button` 早退前统一静默停靠 `contentDOM` 并归零 `wantsFocus` / `pendingClick` / `pendingDrag`。

### 2.2 按 `Window` 归属管理 `Keymap.Scope`（消解 `E-03`）
- 在 `visualEditorFocusBridge.ts` 抽离轻量的 `VisualKeymapScopeManager`，追踪 `ownerWin`：
  - 聚焦时创建或复用 `Scope` 并移交 `ownerWin` 所有权；
  - 失焦/销毁时仅当事件来自当前 `ownerWin` 且该窗口 `activeElement` 不再是存活 proxy 时才 `popScope`。
- `src/main.ts` 委托给 `VisualKeymapScopeManager`。

### 2.3 统一异步代次与生命周期取消 + 超长文件拆瘦（消解 `VE-05`、`VE-06`、`VE-13`、`VE-16`）
- **新增 `src/editor/visual/visualRenderController.ts`（≤220 行）**：承接 MathJax 渲染、单调 `renderSeq` 校验、滚动/全量 `requestAnimationFrame` 合并与 `ResizeObserver` 测量，使 `visualWidgetSession.ts` 瘦身至 ≤280 行。
  - 所有异步回调统一校验 `!this.destroyed && seq === this.renderSeq`（`VE-05`）。
  - `flushFinishRenderMath()` 改为 `.catch(() => {}).finally(scheduleFrame)` 必走测量与点击消费收尾（`VE-06`）。
  - `measureGeometryNow()` 检测到 `contentEl` 或 `mjx-container` 处于隐藏布局（`getClientRects().length === 0` 且宽高全零）时保留现有 `geom` 不覆写（`VE-16`）。
- **新增 `src/editor/visual/visualBoundaryEntry.ts`（≤220 行）**：承接 `resolveVisualRenderTex`、`enterVisualRegionAtBoundary`、`createBoundaryArrowExtension` 与 `VisualNormalizationScheduler`，使 `visualMathInteractions.ts` 瘦身至 ≤280 行。
  - `VisualNormalizationScheduler` 维护单调递增 `normalizeSeq` 与合并态 `pendingFromDocChange`：`undo`/`redo` 与 `destroy()` 立即递增作废旧微任务，同轮多次调度按 `pendingFromDocChange ||= fromDocChange` 合并，微任务执行前复核 `destroyed`、`seq === normalizeSeq` 与 `runtime.isViewDestroyed(view)`（`VE-13`）。

### 2.4 精准化 `domSelectionGuard`（消解 `VE-19`）
- 在 `visualMathField.ts` 导出纯函数 `shouldDropStaleDomSelection(tr, activeRegion, proxyFocused)`：仅当 `activeRegion` 存在、proxy 持焦、无 `docChanged`/无 `effects`/无 `scrollIntoView`、`userEvent` 精确为 `"select"` 或 `"select.pointer"`、且选区为单光标折叠在 `activeRegion.blockFrom` 或 `activeRegion.blockTo` 边界时拦截；放行所有外部显式跳转、范围选区与带 `scrollIntoView` 或其他 `select.*` 子事件的事务。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_091~100/PLAN_092.md`
  - `src/editor/visual/visualRenderController.ts`
  - `src/editor/visual/visualBoundaryEntry.ts`
  - `tests/editor/bug7VisualLifecycle.test.ts`
- **修改**：
  - `src/editor/visual/visualMathWidget.ts`（`VisualWidgetRuntime` 新增会话注册接口）
  - `src/editor/visual/visualWidgetSession.ts`（拆瘦至 ≤300 行，接入 `VisualRenderController`、操作回调与会话注册表）
  - `src/editor/visual/visualActionMenu.ts`（收拢右键菜单与浮动胶囊共享的剪贴板/选区操作回调工厂）
  - `src/editor/visual/visualEditorFocusBridge.ts`（静默交接回调 + `VisualKeymapScopeManager`）
  - `src/editor/visual/visualProxyAdapter.ts`（`destroy()` 摘类、`focus()` 实焦校验）
  - `src/editor/visual/visualMathInteractions.ts`（拆瘦至 ≤280 行，接入 `VisualBoundaryEntry`、`VisualNormalizationScheduler`、指针早退归零、删除 `querySelector` 反查）
  - `src/editor/visual/visualMathField.ts`（`activeSessions` 注册表、精准 `shouldDropStaleDomSelection`）
  - `src/main.ts`（接入 `VisualKeymapScopeManager`）
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` 递增至 `"177"`）
  - `tests/visual/visualFocusBridge.test.ts`（同步更新已有焦点桥接测试断言）

## 4. 验证方式

1. **文件规模核查**：确认 `visualWidgetSession.ts`、`visualMathInteractions.ts`、`visualRenderController.ts`、`visualBoundaryEntry.ts`、`visualEditorFocusBridge.ts`、`main.ts` 均 ≤300 行。
2. **自动化单测**：在 `tests/editor/bug7VisualLifecycle.test.ts` 覆盖全部 9 项缺陷（Widget 替换销毁不反弹/不坠落、双窗口 Popout Scope 所有权、`.focus()` 被拒、修饰键/编辑按钮点击归零 `wantsFocus`、陈旧失败渲染微任务被新渲染覆盖、`flushFinishRenderMath` reject 必走收尾、`undo`/销毁作废规范化微任务与 `fromDocChange` 合并、离屏全零几何不覆写有效 `geom`、外部显式 `select` 放行）。
3. **门禁与部署**：执行 `node tools/gemini-console/call.mjs verify deploy=true` 确认 `typecheck`、`test`、`lint`（零新增告警）、`build`、`deploy_pc` 全绿。
4. **真机 CDP 验证**：在 `TestObsidian` 运行 `smoke.json` 与 `visual-math.json`，并实测公式前插入导致 Widget 重建后焦点保持在存活 proxy 且不坠落 `document.body`，零控制台报错后执行 `obs_clean`。

## 5. 回退方案

若发现回归，可直接回滚本次变更涉及的 `src/editor/visual/`、`src/main.ts` 与新增单测文件至上一提交基线，不影响纯解析层（`src/parser/`）、纯输入层（`src/input/`）与纯视觉模型层（`src/visual/`）。
