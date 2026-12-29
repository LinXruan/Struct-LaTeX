# PLAN 105 — 修复初次点进数学公式块时光标在块最左端闪烁一次（光标就绪门禁与待定点击解耦）

日期：2026-12-30

## 1. 需求与根因

打开文档后初次点击一个数学公式块（`$$...$$`），可见光标先在公式块的最左端闪烁一次，随后才跳到真实点击位置；再次点击同一公式块时不再复现。

经全链路排查，根因由三处耦合叠加造成：

1. **焦点态与光标就绪态耦合（核心根因）**：
   - 块级公式容器 `.sl-visual-math.sl-visual-block` 宽 `100%` 且公式居中显示，而 `.sl-visual-caret` 在未写入 `--sl-caret-x` / `--sl-caret-y` 前默认停在 `translate3d(0px, 0px, 0)`（即整个公式块的最左端左上角），且只要 `.sl-visual-math.is-focused` 生效就立即 `opacity: 1`（`styles.css`）。
   - `mousedown` 进入公式时，`enterVisualRegionAtBoundary` 先以 `stops[0]`（`caretStopIdx = 0`）占位挂载 Widget 并同步 `focusActiveProxy` 挂上 `.is-focused`；但 `VisualWidgetSession` 构造发生在 CM6 `toDOM()` 内，此时 `root.isConnected === false`，`VisualRenderController.render` 跳过同步测量，导致 `--sl-caret-x/y` 仍未初始化。
2. **初次进入走异步 `flushFinishRenderMath()` 跨帧空窗**：
   - 初次点进该公式块时，带标记的 `annotatedTex` 首次进入插件 `mathJaxCache`，`entry.flushed === false` 导致 `res.cached === false`（刚启动/重载时还可能叠加 `isMathJaxLoaded() === false`），`VisualRenderController.render` 须等待异步 `flushFinishRenderMath()` 后再由 `.finally(scheduleFrame)` 注册后续帧 `rAF`。
   - 首帧绘制时 `.sl-visual-caret` 已是 `opacity: 1` 却未定位，直接在块最左端 `(0, 0)` 闪现一帧；二次点击同一公式因 `res.cached === true` 同步注册首帧 `rAF`，在 Paint 前即完成定位与点击消费，故不闪烁。
3. **`ResizeObserver` 抢跑与回调顺序倒置（次级叠加）**：
   - `VisualRenderController` 构造即监听 `ResizeObserver`，可能在首次 `flushFinishRenderMath()` 完成前抢先触发 `scheduleRelayout("full")` → `onGeometryUpdated(false)`（且在 `isMathJaxLoaded() === false` 时块级空 `.sl-visual-content` 因宽非零可绕过 `isHiddenZeroLayout`）；
   - `VisualWidgetSession.onGeometryUpdated` 先无条件执行 `positionCaretAndProxy()`（按占位 `caretStopIdx = 0` 写入 DOM 并启动 `.sl-caret-blink`）再调用 `consumePendingClickIfAny()`，导致未消费点击前误显占位光标并产生冗余回流。

---

## 2. 目标语义与方案

遵循「正交解耦、单一真相源、最小改动、单文件 ≤300 行」原则，拒绝打补丁式 `setTimeout` 或过度抽象，仅做三处正交收敛，并顺势把散落在两个超长文件中的「待定点击」逻辑抽离为独立小模块：

### 2.1 CSS 三态正交门禁（`styles.css`，净减约 4 行）
- 将**焦点态（`.is-focused`）**、**选区态（`.has-selection`）**与**光标定位就绪态（`.is-positioned`）**完全正交解耦：
  - `.sl-visual-caret` 默认 `opacity: 0`；
  - 仅在 `.sl-visual-math.is-focused:not(.has-selection) .sl-visual-caret.is-positioned` 下显示为 `opacity: 1`，闪烁动画同步收紧为 `.sl-visual-math.is-focused:not(.has-selection) .sl-visual-caret.is-positioned.sl-caret-blink`（直接取代原先 3 条冗余 `.has-selection` 覆写规则）。
- 仅在 `positionCaretAndProxy()` 算出有效 `rect` 并写入 `--sl-caret-x/y/h/w` 之后，才为 `caretEl` 添加 `.is-positioned`。

### 2.2 抽离独立小模块 `src/editor/visual/visualPendingClick.ts`（约 95 行，零 Obsidian 运行时依赖）
- 将原本散落在超长文件 `selectionGeometry.ts`（467 行）末尾的 `PendingClickDisposition` / `resolvePendingClickDisposition` 与 `visualBoundaryEntry.ts`（351 行）末尾的 `consumePendingVisualClick` 合并抽离至单一职责模块 `src/editor/visual/visualPendingClick.ts`（同时让 `visualBoundaryEntry.ts` 回落至 ≤300 行）：
  - 复用 `resolvePendingClickDisposition` 提供唯一真相源谓词 `isPendingClickActiveForRegion(pending, now, regionBlockFrom)`，自动排除过期或异块点击，杜绝误阻塞光标；
  - `consumePendingVisualClick(host)` 返回明确结果 `"resolved" | "deferred" | "fallback"`，并接受 `positionCaret: () => void` 回调：
    - 命中 `idx !== host.caretStopIdx` 时先清 `pendingClick` 再 `view.dispatch`（由 CM6 同步触发 `session.update()` → `positionCaretAndProxy()` 一步到位，随后再执行移动端水滴拖柄或鼠标拖拽续接）；
    - 命中 `idx === host.caretStopIdx` 时先清 `pendingClick` 并调用 `host.positionCaret()` 落定坐标与 `lastCaretRect`，再执行水滴拖柄或拖拽续接；
    - 无点击、被 `discard` 或命中失败时返回 `"fallback"`，交回调用方执行正常定位（保证永不死隐）；
    - 几何尚未就绪时返回 `"deferred"`。

### 2.3 渲染首帧收敛与会话有序回调（`visualRenderController.ts` & `visualWidgetSession.ts`）
- **`src/editor/visual/visualRenderController.ts`**（仅增 1 个布尔位 + 1 条 DOM 事实守卫，约 +6 行）：
  - `measureGeometryNow()` 校验 `const mjxEl = this.host.contentEl.querySelector("mjx-container"); if (!mjxEl || ...) return this.geom;`，防止 `ensureMathJax()` 未就绪时测量空块级 `contentEl` 产出伪几何；
  - 新增唯一状态位 `private hasSettledOnce = false`：首次 `render()` 进入异步路径时，在首次 `scheduleFrame` 的 `rAF` 执行前置 `this.hasSettledOnce = true` 并调用 `finalizeMeasure(true)`（`flushFinishRenderMath()` 异常 reject 时仍由 `.catch(() => {}).finally(scheduleFrame)` 保证必走收尾，绝不死隐）；
  - `scheduleRelayout()` 在 `!this.hasSettledOnce` 时直接跳过，彻底杜绝首次 flush 前 `ResizeObserver` 抢跑做半成品测量；首次 settle 之后的 `scheduleRelayout()` 本身运行于异步 `rAF`（绝不重入 CM6 `TileUpdate`），统一回调 `onGeometryUpdated(true)`，顺带修复后台 `display: none` 标签页切回前台时残留未超时 `pendingClick` 无人消费的边界隐患；
  - 保留 `.finally(scheduleFrame)` 帧节拍契约，兼容 `PLAN_036` 禁止同步重入与 `PLAN_092` 异常兜底语义，同时避免已定位后的连续打字编辑（`isConnected === true` 走同步 `finalizeMeasure(false)`）出现任何光标闪烁。
- **`src/editor/visual/visualWidgetSession.ts`**（保持 ≤300 行）：
  - `onGeometryUpdated(allowConsumeClick)` 改为「先消费点击，再落定光标」：
    - `allowConsumeClick === true` 时先调用 `consumePendingClickIfAny()`，仅在返回 `"fallback"` 时回落调用 `positionCaretAndProxy()`；
    - `allowConsumeClick === false` 时若 `isPendingClickActiveForRegion(...)` 为真则跳过，不提前点亮占位 `stops[0]`，否则照常同步更新光标（保证打字流畅）；
  - `update()` 在 `hasSameRender === true` 分支同步检查 `!hasPendingClickForRegion()`，防止点击尚未消费前被无关选区事务提前点亮占位光标。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_105.md`：本计划文档。
- `src/editor/visual/visualPendingClick.ts`：待定点击生命周期唯一真相源模块（迁入 `resolvePendingClickDisposition`、`consumePendingVisualClick`，新增 `isPendingClickActiveForRegion`）。

### 修改
- `styles.css`：为 `.sl-visual-caret` 增加 `.is-positioned` 就绪门禁并收简 `.has-selection` 规则。
- `src/editor/visual/visualRenderController.ts`：增加 `!mjxEl` 守卫、`hasSettledOnce` 防首次 `ResizeObserver` 抢跑与 `scheduleRelayout` 异步消费对齐。
- `src/editor/visual/visualWidgetSession.ts`：接入 `visualPendingClick.ts`、反转 `onGeometryUpdated` 消费与定位顺序、在 `positionCaretAndProxy()` 写入坐标后标记 `.is-positioned`（控制文件 ≤300 行）。
- `src/editor/visual/visualBoundaryEntry.ts`：删除迁出的 `consumePendingVisualClick` 及相关类型/导入（无兼容壳，瘦身回 ≤300 行）。
- `src/editor/visual/selectionGeometry.ts`：删除迁出的 `PendingClickDisposition` / `resolvePendingClickDisposition` 及相关常量/导入（无兼容壳）。
- `tests/visual/geometryMap.test.ts`：更新 `resolvePendingClickDisposition` 导入路径至 `visualPendingClick.ts`。
- `tests/editor/bug7VisualLifecycle.test.ts`：补充首次未缓存渲染门禁、空块未加载 MathJax 守卫、`ResizeObserver` 不抢跑、点击落点/同停靠点/过期点击/打字连续性与后台切回前台恢复等自动化单测。
- `src/settings/settingAboutAndSpecial.ts`：正式实现并提交前按最新 `git log` 流水号递增 `BUILD_TAG`。

### 删除
- `src/editor/visual/visualBoundaryEntry.ts` 中的 `PendingClickConsumerHost` 与 `consumePendingVisualClick`（迁入 `visualPendingClick.ts`）。
- `src/editor/visual/selectionGeometry.ts` 中的 `PendingClickDisposition` 与 `resolvePendingClickDisposition`（迁入 `visualPendingClick.ts`）。
- `styles.css` 中被 `:not(.has-selection)` 取代的 3 条冗余选区隐藏光标选择器。

---

## 4. 验证方式

1. **文件规模与残留核查**：
   - 确认 `visualPendingClick.ts`、`visualRenderController.ts`、`visualWidgetSession.ts`、`visualBoundaryEntry.ts` 均 ≤300 行；全仓检索确认无残留旧路径导入或兼容壳。
2. **自动化单测与静态门禁**：
   - 在 `tests/editor/bug7VisualLifecycle.test.ts` 与 `tests/visual/geometryMap.test.ts` 覆盖：
     - `toDOM` 刚聚焦未测量前无 `.is-positioned`；
     - `cached: false` 等待 `flushFinishRenderMath()` 期间 `ResizeObserver` 不抢跑；
     - `isMathJaxLoaded() === false` 时空块不产出伪几何；
     - `flushFinishRenderMath()` 正常 resolve 与 reject（`VE-06`）均能解锁并点亮光标（绝不死隐）；
     - `pendingClick` 命中异停靠点（一步到位零冗余定位）、命中 `stops[0]`（同步定位并支撑移动端水滴拖柄）、过期/异块点击（正常回落不阻塞）；
     - 已定位后连续打字更新保持 `.is-positioned` 持续可见不熄灭；
     - 后台 `display: none` 切回前台恢复定位并消费未超时点击。
   - 执行 `node tools/gemini-console/call.mjs verify deploy=true`，确保 `typecheck`、`test`、`lint`（维持 2E/1W 基线零新增）、`build` 与部署全绿。
3. **真机 CDP 逐帧验证（`TestObsidian`）**：
   - 重载插件清空 `mathJaxCache` 后新开含居中 `$$\n...\n$$` 块级公式的文档，在点击公式块中部/右侧时挂载逐帧 `requestAnimationFrame` 采样 `.sl-visual-caret` 的计算样式 `opacity` 与 `getBoundingClientRect().left`，验证：
     - 任意帧只要 `opacity !== "0"`，其水平坐标必等于真实点击目标位置，绝不曾出现在 `root.left`（块最左端）或非点击处的 `stops[0]`；
   - 额外验证键盘方向键首次进入块公式、公式内连续输入及 `smoke` / `editing-core` / `extreme-containers` / `visual-math` 全套回归剧本零报错，最后清理测试沙盒。

---

## 5. 回退方案

所有改动仅限前端视图层与样式，不涉及任何持久化配置格式变更；如需回退，删除 `src/editor/visual/visualPendingClick.ts` 与 `PLAN_105.md`，还原 `styles.css`、上述 4 个视觉模块与对应单测文件即可无损恢复至前一基线。
