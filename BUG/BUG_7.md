# BUG 7 — 可视化 CM6 大重构（一）：单源焦点状态机、多窗口 Scope 与异步代次

- **所属阶段**：Phase 6 — 可视化 CM6 集成层重构
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：9 项（**High 1** / **Medium 6** / **Low 2**：`VE-01`、`E-03`〔合并原 `VE-17`〕、`VE-03`、`VE-04`、`VE-05`、`VE-06`、`VE-13`、`VE-16`、`VE-19`）
- **前置依赖**：[BUG_3.md](BUG_3.md)（`VE-07` 与 `E-04`）、[BUG_6.md](BUG_6.md)（纯模型投影层定型）
- **解除阻塞**：彻底终结 Widget 销毁焦点坠落、Popout 多窗口 Scope 串台、残余 `wantsFocus` 抢焦与异步微任务竞态，并把两个超过 400 行的核心类拆瘦至 ≤300 行，为 [BUG_8.md](BUG_8.md)（代理协议）与 [BUG_9.md](BUG_9.md)（几何触控）提供清晰稳固的会话宿主。
- **改动影响域**：`src/editor/visual/` 会话/焦点/交互层、`src/main.ts`；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么这里必须重构而不是打补丁
这 9 项缺陷全部纠缠在 [visualWidgetSession.ts](../src/editor/visual/visualWidgetSession.ts)（**498 行**）与 [visualMathInteractions.ts](../src/editor/visual/visualMathInteractions.ts)（**417 行**）这两个超长协调器里，本质是 4 个架构裂缝：
1. **用 DOM 反查代替会话注册表 + 未静默的同步焦点交接**（`VE-01`、`VE-03`、`VE-04`）：`syncProxyFocus` 靠 `querySelector(".sl-visual-proxy")` 捞 DOM；`destroy()` 既不摘掉旧 proxy 的类名，又用非静默的 `focusContentDomSync` 触发同步 `onContentFocus` 重入，把焦点弹回正在销毁的旧 proxy，随后 DOM 摘除导致焦点坠落至 `body`；`proxy.focus()` 不验证 `isActiveElement()` 就报聚焦成功；`interceptMathPointer` 提前返回漏清 `wantsFocus`。
2. **多窗口 Popout 共享无主全局 `Keymap.Scope`**（`E-03`）：`main.ts` 仅凭 `ownerDoc?.activeElement` 决定是否弹出 Scope，未校对归属 `Window`。
3. **异步渲染、微任务规范化与离屏 `ResizeObserver` 缺统一代次守卫**（`VE-05`、`VE-06`、`VE-13`、`VE-16`）：渲染失败回退微任务漏验 `renderSeq`；`flushFinishRenderMath()` 吞错导致 `geom` 永远卡死在 `null`；规范化微任务未受 `undo`/`redo` 与销毁态作废；隐藏标签页 `display: none` 的全零 `DOMRect` 覆写有效几何。
4. **选区拦截器过度兜底**（`VE-19`）：`domSelectionGuard` 一刀切拦掉所有无 `docChanged`/无 `effects` 的 `select` 事务，误杀外部插件/命令跳转。

### 核心极简重构设计
1. **建立单源焦点状态机（彻底删除 `querySelector(".sl-visual-proxy")` 反查）**：
   - `VisualMathRuntime` 按 `EditorView` 直接持有当前存活的 `activeSession` 引用（构造注册、**`destroy()` 首行即注销**）；
   - `VisualProxyAdapter.destroy()` 首行即摘除 `VISUAL_PROXY_CLASS`（确保垂死节点绝不再被任何守卫识别为存活 proxy）；
   - `handoffVisualFocusOnDestroy` 统一调用 `runtime.focusContentDomSilently(view)`（静默停靠 `contentDOM`，禁止同步重入 `syncProxyFocus`）（**从构造上消灭 `VE-01`**）；
   - `VisualProxyAdapter.focus()` 仅在 `this.isActiveElement()` 为真时才触发 `onFocusChanged(true)`（`VE-03`）；
   - `interceptMathPointer` 凡点中非 `.sl-visual-math` / 非手柄区域，**在任何修饰键或 `.edit-block-button` 早退之前**统一归零 `wantsFocus`（`VE-04`）。
2. **按 `Window` 归属管理 `Keymap.Scope`（`main.ts`）**：
   - 仅当失焦事件来自 `this.visualKeymapScopeWin` 且该窗口当前不再聚焦于存活 proxy（同时全局无其他窗口接管）时才 `popScope`；窗口切换先移交 `visualKeymapScopeWin` 所有权（`E-03` 合并原 `VE-17`）。
3. **统一异步代次与生命周期取消（同时拆瘦两个 400+ 行文件至 ≤300 行）**：
   - 从 `visualWidgetSession.ts` 拆出精简渲染/测量控制器（如 `visualRenderController.ts`，≤220 行），统一所有微任务与 Promise 回调校验 `seq === this.renderSeq && !this.destroyed`（`VE-05`）；`flushFinishRenderMath` 改为 `.finally(...)` 必走收尾，绝不吞错卡死 `geom` 与 `pendingClick`（`VE-06`）；
   - `measureGeometryNow()` 遇隐藏标签页（`contentEl` / `mjxEl` 宽高全零且 `getClientRects().length === 0`）跳过覆写 `this.geom`（`VE-16`）；
   - 从 `visualMathInteractions.ts` 拆出独立边界导航或规范化调度器（两文件均 ≤280 行），为 `scheduleActiveNormalization` 引入单调递增 `normalizeSeq`：每次 `undo`/`redo`/销毁递增作废旧微任务，并以最新 `fromDocChange` 合并标志而非锁定旧闭包（`VE-13`）。
4. **精准化 `domSelectionGuard`（`visualMathField.ts`）**：
   - 仅过滤 CM6 `DOMObserver` 产生的原生 DOM 选区回读（如 `select.pointer` 落在当前可视 Widget 边界回弹且无显式意图），对外部命令/插件发起的明确 `select` 导航放行并同步退出/迁焦（`VE-19`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| `activeSession` 直连注册表 + `proxy.destroy()` 摘类 + 静默焦点交接 | `VE-01`、`VE-03`、`VE-04` |
| `Window` 归属感知的 `Keymap.Scope` 管理 | `E-03`（含原 `VE-17`） |
| 渲染/规范化单调代次令牌 + `.finally` 收尾 + 离屏零几何保护 | `VE-05`、`VE-06`、`VE-13`、`VE-16` |
| 精准区分 `DOMObserver` 回读与外部显式导航 | `VE-19` |

---

## 二、涉及文件清单

- **新增（拆瘦超长文件至 ≤300 行）**：
  - `src/editor/visual/visualRenderController.ts`（承接渲染队列、代次校验、MathJax flush 与 `ResizeObserver` 测量，把 `visualWidgetSession.ts` 从 498 行瘦身至 ≤280 行）
- **核心重构**：
  - [src/editor/visual/visualWidgetSession.ts](../src/editor/visual/visualWidgetSession.ts)
  - [src/editor/visual/visualEditorFocusBridge.ts](../src/editor/visual/visualEditorFocusBridge.ts)
  - [src/editor/visual/visualProxyAdapter.ts](../src/editor/visual/visualProxyAdapter.ts)（聚焦验证、摘类退场）
  - [src/editor/visual/visualMathInteractions.ts](../src/editor/visual/visualMathInteractions.ts)（拆瘦至 ≤280 行，补齐规范化代次与指针早退归零）
  - [src/editor/visual/visualMathField.ts](../src/editor/visual/visualMathField.ts)（`runtime.activeSession` 注册与 `domSelectionGuard` 收紧）
  - [src/main.ts](../src/main.ts)（per-Window `syncVisualKeymapScope`）
- **测试目录**：`tests/editor/`

---

## 三、涵盖缺陷全量明细（9 项）

### VE-01｜High｜Confirmed｜Widget 替换销毁时焦点反弹回即将移除的旧 proxy，导致焦点坠落至 `document.body`（`pl_83` 关联）
- **位置**：[src/editor/visual/visualWidgetSession.ts:160-178](../src/editor/visual/visualWidgetSession.ts#L160-L178)、[src/editor/visual/visualEditorFocusBridge.ts:89-95,124-129](../src/editor/visual/visualEditorFocusBridge.ts#L89-L95)、[src/editor/visual/visualMathInteractions.ts:176-178,349-357](../src/editor/visual/visualMathInteractions.ts#L349-L357)
- **复现输入**：可视公式持焦时发生 Widget 替换（`canReuseFor === false`、inline/block 切换或设置刷新）且仍处可视态。
- **根因**：`destroy()` 未摘除旧 `.sl-visual-proxy` 类名即同步调用 `focusContentDomSync`，触发 `onContentFocus` → `querySelector(".sl-visual-proxy")` 反弹聚焦旧 proxy。
- **影响**：CM6 移除旧 DOM 时焦点坠落 `body`，移动端 WebView 收起软键盘。

### E-03｜Medium｜Confirmed｜多窗口（Popout）切换焦点时，`syncVisualKeymapScope` 误弹出另一窗口的快捷键 `Scope`（合并原 `VE-17`）
- **位置**：[src/main.ts:255-284](../src/main.ts#L255-L284)、[src/editor/visual/visualWidgetSession.ts:107,168-170](../src/editor/visual/visualWidgetSession.ts#L168-L170)
- **复现输入**：主窗口 `win1` 与弹出窗口 `win2` 先后聚焦各自公式 proxy，随后 `win1` 失焦或销毁 Widget。
- **根因**：失焦分支未校验 `ownerDoc?.defaultView === this.visualKeymapScopeWin`。
- **影响**：误弹出 `win2` 依赖的 `visualKeymapScope`，Obsidian 根 Scope 重新抢占快捷键。

### VE-03｜Medium｜Confirmed｜`VisualProxyAdapter.focus()` 未校验实际获得焦点即触发 `onFocusChanged(true)`
- **位置**：[src/editor/visual/visualProxyAdapter.ts:72-81](../src/editor/visual/visualProxyAdapter.ts#L72-L81)、[src/editor/visual/visualWidgetSession.ts:268-274](../src/editor/visual/visualWidgetSession.ts#L268-L274)
- **复现输入**：后台分屏或 iOS WKWebView 拒绝非手势微任务 `.focus()` 时执行 `focusProxyIfWanted()`。
- **根因**：未验证 `this.isActiveElement()` 即无条件回调 `onFocusChanged(true)`。
- **影响**：产生假 `.is-focused` 光标与无对应 `blur` 弹出的 Scope。

### VE-04｜Medium｜Confirmed｜`blur` 与 `interceptMathPointer` 配合漏洞可残留 `wantsFocus = true` 并抢回焦点
- **位置**：[src/editor/visual/visualProxyAdapter.ts:112-130](../src/editor/visual/visualProxyAdapter.ts#L112-L130)、[src/editor/visual/visualMathInteractions.ts:229-270,349-357](../src/editor/visual/visualMathInteractions.ts#L229-L270)
- **复现输入**：可视公式编辑态按修饰键点击 `contentDOM` 内链接/复选框，或点击 `.edit-block-button`。
- **根因**：先静默聚焦 `contentDOM` 令 `blur` 放行 `wantsFocus`，随后提前返回未清 `wantsFocus`。
- **影响**：下次任意 `ViewUpdate` 把焦点抢回隐藏 proxy。

### VE-05｜Medium｜Confirmed｜`renderMath()` 失败回退源码的微任务未校验 `renderSeq`
- **位置**：[src/editor/visual/visualWidgetSession.ts:354-365](../src/editor/visual/visualWidgetSession.ts#L354-L365)
- **复现输入**：复用 Widget 内先排队失败回退微任务，微任务执行前同步更新为合法公式。
- **根因**：`queueMicrotask` 仅判 `!this.destroyed`，未校验 `seq === this.renderSeq`。
- **影响**：已恢复合法的公式被陈旧微任务踢回源码模式。

### VE-06｜Medium｜Confirmed｜`flushFinishRenderMath()` 异常被静默吞掉导致几何与点击永远挂起
- **位置**：[src/editor/visual/visualWidgetSession.ts:371-388](../src/editor/visual/visualWidgetSession.ts#L371-L388)
- **复现输入**：进入未缓存公式且 `finishRenderMath()` reject。
- **根因**：`.then(scheduleFrame).catch(() => {})` 吞错，`finalizeMeasure` 永不执行。
- **影响**：`this.geom` 持续为 `null`，光标/选区缺失且 `pendingClick` 永远挂起。

### VE-13｜Medium｜Likely｜`scheduleActiveNormalization()` 微任务未检查销毁态且锁定旧 `fromDocChange` 闭包
- **位置**：[src/editor/visual/visualMathInteractions.ts:184-193,359-402](../src/editor/visual/visualMathInteractions.ts#L184-L193)
- **复现输入**：排入规范化微任务后同轮发生文档编辑、`undo`/`redo` 或插件卸载。
- **根因**：未检查 `isViewDestroyed`，`undo`/`redo` 不作废旧微任务，闭包锁定首次 `fromDocChange`。
- **影响**：可能提前改写未输完的未知命令或污染撤销栈。

### VE-16｜Low｜Confirmed｜后台标签页 `display: none` 时 `ResizeObserver` 将 `this.geom` 清空
- **位置**：[src/editor/visual/visualWidgetSession.ts:209-219,251-260,402-411](../src/editor/visual/visualWidgetSession.ts#L209-L219)
- **复现输入**：非激活标签页保持在 DOM 中被设为 `display: none` 时触发 `ResizeObserver`。
- **根因**：全零 `DOMRect` 覆写了有效 `this.geom`。
- **影响**：切回标签页瞬间点击或光标命中错位。

### VE-19｜Low｜Likely｜`domSelectionGuard` 可能拦截外部发起的非 DOMObserver `select` 跳转事务
- **位置**：[src/editor/visual/visualMathField.ts:354-367](../src/editor/visual/visualMathField.ts#L354-L367)
- **复现输入**：proxy 持焦时外部命令/插件派发 `select` 选区跳转事务。
- **根因**：未区分 CM6 `DOMObserver` 边界回读与外部显式导航。
- **影响**：外部选区跳转被静默丢弃。

---

## 四、不变量与验收清单

1. **自动化单测（`tests/editor/`）**：
   - 模拟 Widget 替换 `destroy()` 时 `isVisualActive() === true`，断言旧 proxy 摘除类名、焦点停靠 `contentDOM` 不反弹回旧 proxy；
   - 模拟双窗口 Popout 焦点切换，`win1` 失焦绝不弹出 `win2` 的 `Keymap.Scope`；
   - 模拟 `.focus()` 被拒、修饰键点击外部元素、失败渲染微任务被新渲染覆盖、`flushFinishRenderMath` reject、`undo` 作废旧规范化微任务、离屏全零几何不覆写有效 `geom`、外部显式 `select` 放行。
2. **文件规模核查**：`visualWidgetSession.ts` 与 `visualMathInteractions.ts` 均拆瘦至 ≤300 行。
3. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 跑通 `visual-math` 与 `smoke` 剧本，实测公式前插入导致 Widget 重建后焦点持续保持且不坠落 `body`。
