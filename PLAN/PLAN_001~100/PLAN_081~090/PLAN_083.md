# PLAN 83 — 统一所见即所得单源视图焦点模型并修复 IMSwitch 冲突（Issue #4）

日期：2026-12-23

## 1. 需求与根因

- **需求**：解决 [GitHub Issue #4](https://github.com/LinXruan/Struct-LaTeX/issues/4)（与社区插件 `IMSwitch in Math Block` 冲突：按 `￥` 进入公式环境时输入法保持中文，点击公式进入也无法切英文，而退出再方向键重新进入可切换），同时遵循「极简、少补丁、少特例、允许重构」原则，消除此前“上层原型猴补丁 + 底层失焦脑裂”的历史焦点架构；按双轨版本规范递增 `BUILD_TAG`（`"169"` → `"170"`，保持发布版本不变）。
- **根因（经 `IMSwitch in Math Block v1.1.0` 源码审计、CM6 全部 10 处 `.hasFocus` 调用点审计与 `TestObsidian` 挂载真实插件复现确认）**：
  1. **双焦点脑裂导致 `cm.hasFocus === false`**：
     - Obsidian 运行时 `Editor.prototype.hasFocus()` 原生实现为 `return this.editorComponent.activeCM.hasFocus`，本就以 CodeMirror 6 `EditorView.hasFocus` 为唯一真相源；
     - `PLAN_38` 为适配移动端快捷栏，在 `VisualEditorFocusBridge` 中绕过 `EditorView.hasFocus` 直接猴补丁了 Obsidian 私有原型 `Editor.prototype.hasFocus`，导致所见即所得激活且聚焦 `<textarea class="sl-visual-proxy">` 时出现 `editor.hasFocus() === true` 而 `view.hasFocus === false` 的脑裂状态；
     - `IMSwitch in Math Block v1.1.0` 的 `canControl()`、`sync()`（10ms `blur` 后清空 `this.target = null` 并停止光标变色轮询）及串行队列 `requestSwitch()`（二次校验 `canControl() && target.command === request.command`）均强依赖 `view.hasFocus`。一旦前一次切源尚在途（如退出公式后按 `￥`）、经 `input.type.compose` 两段提交（`1.2.3` `pl_73` 引入）触发切换、点击进入公式（`focusSync = true` 同步抢焦）或长文档延迟 `syntaxTree` 更新，`IMSwitch` 均因 `view.hasFocus === false` 丢弃切英文指令。
  2. **IME `compose` 微任务状态守卫过严**：
     - `pl_81` 将 `smartInput.ts` / `smartJump.ts` / `smartBackspace.ts` 的 `input.type.compose` 延迟微任务守卫收紧为引用相等 `update.view.state !== expectedState`。若其他扩展（如 `inlineMathPreview`、`IMSwitch` 或语法树更新）在微任务前派发了不改文档与选区的 `StateEffect`，会误吞 `compose` 提交的 `￥` 或数学触发器。

---

## 2. 目标语义与方案

### 2.1 单一焦点不变量（Single-Source View Focus Model）
> 只要某 `EditorView` 所属的 `.sl-visual-proxy` 持有焦点且 `ownerDocument.hasFocus()` 为真，该 `EditorView` 在语义上即始终处于聚焦态（`view.hasFocus === true`）。`contentDOM` 与 `.sl-visual-proxy` 是同一编辑器的两个输入子面，二者互切属于编辑器内部交接，对外永不失焦。

1. **下沉焦点桥接至 `EditorView` 实例级托管（重构 `src/editor/visual/visualEditorFocusBridge.ts`）**：
   - **彻底删除**针对 Obsidian 私有原型的 `VisualEditorFocusBridge` 类、`src/main.ts` 中的 `registerFocusBridgeEvents()`（`active-leaf-change` / `onLayoutReady` / `iterateAllLeaves`）与 `editorInfoField` 依赖，以及穿透 6 个文件的 `ensureFocusBridge` 回调链。
   - 新增实例级托管函数 `attachVisualViewFocusBridge(view)`（返回 `{ scheduleFocusSync, detach }`）：
     - 仅在挂载了本插件的 `EditorView` 实例自身上通过 `Object.defineProperty(view, "hasFocus", ...)` 定义可配置 getter，**绝不修改**全局 `EditorView.prototype` 或 Obsidian `Editor.prototype`；
     - 原 getter 为真直接返回，否则在未卸载时返回 `isVisualProxyFocusedInEditor(this.dom)`；
     - `detach()` 清理挂起定时器、置失活标记，并在当前描述符仍为本桥接器安装时精确恢复原始自有描述符或 `delete` 恢复原型继承；
     - 提供对称的 `scheduleFocusSync()`（镜像 CM6 `updateForFocusChange` 的 10ms 去抖定时器，执行 `view.update([])`）：在 `contentDOM ↔ proxy` 互切时 `hasFocus` 恒为 `true`、`view.update([])` 为严格空操作；在 `外部 ↔ proxy` 跨区切换（侧栏/命令面板/分栏/OS 切窗）时触发 CM6 原生 `notifiedFocused` 同步、更新 `.cm-focused` 并向所有插件派发 `focusChanged`。
   - 效果：Obsidian `Editor.prototype.hasFocus()`（移动端快捷栏/软键盘滚动/收起键盘）、`IMSwitch v1.1.0`（按 `￥`/连续切换/点击公式/双 `￥`/光标变色轮询）、CM6 滚动锚定及其他所有依赖 `view.hasFocus` 的 CM6 插件统一从单一真相源自动生效，零第三方插件特判。

2. **CM6 10 处 `hasFocus` 调用点全闭环收口**：
   - **`VisualMathInteractionPlugin` 生命周期托管（`src/editor/visual/visualMathInteractions.ts`、`visualMathField.ts`、`visualMathWidget.ts`、`visualWidgetSession.ts`、`visualProxyAdapter.ts`）**：
     - `VisualMathInteractionPlugin` 构造时调用 `attachVisualViewFocusBridge(view)` 并向 `VisualMathRuntime` 注册 `scheduleFocusSync`，`destroy()` 时注销并 `detach()`；
     - `VisualProxyAdapter` 在 `focus` 与真正外迁的 `blur`（非自有目标、非 `.mobile-toolbar`、非 `contentDOM`）上对称调用 `scheduleViewFocusSync()`；
     - `VisualMathInteractionPlugin` 在 `contentDOM` 捕获阶段 `mousedown` 命中 `.sl-visual-math` / `.sl-visual-handle-layer` 之外区域且当前 `.sl-visual-proxy` 持焦（含 `Shift+Click` / `Alt+Click` 等修饰键点击）时，先将 DOM 焦点同步归还 `view.contentDOM`，防止 CM6 `observers.mousedown` 因 `mustFocus = !view.hasFocus` 跳过聚焦而导致焦点滞留。
   - **公式外点击与主动退焦统一静默归还 `contentDOM` 焦点（对应 CM6 `observers.mousedown` `:5007` 与 `returnFocusToEditor`）**：`VisualMathInteractionPlugin` 提供统一 `focusContentDomSilently()`（在聚焦 `contentDOM` 期间临时抑制 `onContentFocus` 反弹回 proxy），供捕获阶段点击公式外（含 `Shift+Click` 等修饰键点击）、`VisualWidgetSession.returnFocusToEditor()`（如二次全选 `Mod+A`）与 `enterSourceMode()` 共享；
   - **阻断 CM6 `DOMObserver` 过期选区覆写（对应 CM6 `applyDOMChange` `:4293`）**：当 `view.hasFocus` 在 `.sl-visual-proxy` 持焦期间保持 `true` 时，MathJax 在 Widget 内部渲染或 Chromium 焦点切换会导致 `MutationObserver` 读回 `contentDOM` 中残留的旧选区（落在 Widget 边界 `blockFrom`）并派发裸 `userEvent: "select"` 事务把光标踢出公式。在 `createVisualMathExtension` 中通过 CM6 官方 `EditorState.transactionFilter` 精准拦截 `.sl-visual-proxy` 持焦期间的无文档改动、无 `effects` 的非 `select.struct-latex` 的 `select` 事务；
   - **视觉激活态隐藏 CM6 假光标与选区层（`styles.css`）**：
     - 在 `.cm-editor.sl-visual-active` 下补充隐藏 `> .cm-scroller > .cm-cursorLayer` 与 `> .cm-scroller > .cm-selectionLayer`（`visibility: hidden`），避免保留 `.cm-focused` 后在 Vim / `drawSelection` 模式下出现残影光标；同时 `.sl-visual-caret` 既有 `var(--caret-color, ...)` 自动继承 IMSwitch 光标变色。

3. **统一加固 `input.type.compose` 微任务状态守卫**：
   - 在 `src/editor/mathTriggerRunner.ts` 新增共享纯函数 `isComposeStateStillValid(current, expected)`（校验 `!current.readOnly && current.doc === expected.doc && current.selection.eq(expected.selection)`），并在 `src/editor/smartInput.ts`、`src/editor/smartJump.ts`、`src/editor/smartBackspace.ts` 三处统一复用，避免无关 `StateEffect` 误吞 `compose` 提交。

4. **递增内部版本号**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 从 `"169"` 递增至 `"170"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_081~090/PLAN_083.md`：本计划文档。

### 修改
- `src/editor/visual/visualEditorFocusBridge.ts`：删除 Obsidian `Editor.prototype` 猴补丁类，重构为实例级 `attachVisualViewFocusBridge(view)`（`hasFocus` 单源托管 + 对称 10ms `scheduleFocusSync` + 无痕卸载还原）。
- `src/main.ts`：删除 `VisualEditorFocusBridge` 字段、`registerFocusBridgeEvents()`、`editorInfoField` 导入与 `ensureFocusBridge` 注入。
- `src/editor/visual/visualMathField.ts`：`VisualMathExtensionOptions` 与 `VisualMathRuntime` 移除 `ensureFocusBridge`，提供 `registerFocusSync` / `unregisterFocusSync` / `scheduleViewFocusSync`。
- `src/editor/visual/visualMathWidget.ts`、`src/editor/visual/visualWidgetSession.ts`、`src/editor/visual/visualProxyAdapter.ts`：移除 `ensureFocusBridge` 透传，接入 `scheduleViewFocusSync`（对称覆盖 `focus` 与外部 `blur`）。
- `src/editor/visual/visualMathInteractions.ts`：构造/销毁挂载卸载 `attachVisualViewFocusBridge`，并在 `mousedown` 捕获阶段为公式外点击归还 `contentDOM` 焦点。
- `styles.css`：`.cm-editor.sl-visual-active` 下隐藏 CM6 `.cm-cursorLayer` 与 `.cm-selectionLayer`。
- `src/editor/mathTriggerRunner.ts`、`src/editor/smartInput.ts`、`src/editor/smartJump.ts`、`src/editor/smartBackspace.ts`：统一复用 `isComposeStateStillValid`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 从 `"169"` 更新为 `"170"`。
- `tests/visual/visualFocusBridge.test.ts`、`tests/editor/smartInputPipeline.test.ts`：更新为实例级视图焦点桥接全场景单测（含跨实例隔离、堆栈包装安全卸载、10ms 失焦/复焦同步、`Shift+Click` 公式外归焦）及无关 `StateEffect` 不阻断 `compose` 提交单测。

### 删除
- 无独立文件删除（彻底删除 `VisualEditorFocusBridge` 类、`ObsidianEditorLike` 接口、`registerFocusBridgeEvents` 与 `ensureFocusBridge` 回调链，全库核查零残留）。

---

## 4. 验证方式

1. 通过 `node tools/gemini-console/call.mjs verify deploy=true` 完成全量 `typecheck`、`test`、`lint`（零新增告警）、`build`（无内联外部依赖）并同步部署至 `TestObsidian`。
2. 在 `TestObsidian` 热重载后执行：
   - 既有真机 CDP 回归剧本，验证原生输入、缩进、撤销栈、IME、所见即所得进出与点击公式外焦点归还、零控制台报错；
   - 临时挂载真实 `IMSwitch in Math Block v1.1.0` 跑全矩阵对照测试（空闲 `￥`、退出后立刻按 `￥`、`input.type.compose` `￥`、双 `￥`、点击进入公式、方向键进出、切出到外部元素后正确失焦清空 `target`、光标变色 CSS 变量透传），验证全部通过并完整清理临时插件与测试笔记，确认零残留。

---

## 5. 回退方案

- 本次重构仅涉及视图层焦点托管、CSS 图层可见性与 `compose` 微任务守卫，未改动持久化数据格式（`data.json` / `rules.json` / `triggers.json`）或纯解析/输入模型；若出现异常，直接 `git revert` 本次提交即可完整回退至 `169_pl_82`。
