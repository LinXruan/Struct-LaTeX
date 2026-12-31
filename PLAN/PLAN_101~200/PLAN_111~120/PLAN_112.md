# PLAN 112 — 嵌套编辑器宿主上下文与实时预览表格全链路兼容（Issue #7）

日期：2027-01-01

## 1. 需求与根因

- **用户问题（GitHub Issue #7 `在表格中无效`）**：在 Obsidian 实时预览（Live Preview）Markdown 表格中，通过方向键将光标移入单元格内的公式后，所见即所得公式短暂激活（约 90ms），随后光标立即跳回表格第一格开头，无法顺利编辑公式。
- **底层根因（单层扁平编辑器假设失效）**：
  - Obsidian 实时预览表格（`.cm-table-widget`）采用「大编辑器套小编辑器」结构：每个编辑中的单元格都是挂载在外层 Markdown `EditorView.dom` 内部的子 CM6 `EditorView`（包裹于 `.table-cell-wrapper` 中，其 `state.doc` 仅包含当前单元格文本）。
  - **直接触发链路（已通过隔离调试分身真机 CDP 复现验证）**：
    1. `isVisualProxyFocusedInEditor(containerEl)`（`src/editor/visual/visualEditorFocusBridge.ts`）仅判断 `containerEl.contains(active)`，未核对直接宿主 `.cm-editor`。当单元格内的 `<textarea class="sl-visual-proxy">` 获得焦点时，外层 `outerView.dom.contains(active)` 亦返回 `true`，导致外层 `outerView.hasFocus` 与 `VisualMathRuntime.isProxyFocusedForState(outerState)` 误判为 `true`。
    2. 外层 CM6 `DOMObserver`（`MutationObserver`）见外层 `hasFocus === true`，读取外层选区并派发 `outer.dispatch({ selection: 0 })`；同时 `inlineMathPreview` / `blockMathPreview` 的 `focusSyncPlugin` 也因外层 `hasFocus` 变化派发焦点同步事务。
    3. Obsidian `TableWidget.receiveSelection` 放行外层事务并将光标先后踢至末行首格与第一格开头。
- **同源架构盲点（实机探针一并证实）**：
  1. **实时预览表格内源码换行破坏**：`isPosInMarkdownTable(state, pos)` 仅扫描文档文本中的 `|` 与 `| --- |` 分隔行，对只含单格文本的嵌套单元格 `EditorView` 恒返回 `false`，导致实时预览单元格内进入 `$$y^2$$`（自动规范化）或键入 `$$` / 多行矩阵规则（`mb22`）时插入真实 `\n`，被 Obsidian 回写为 `$$<br>y^{2}<br>$$` / `$$<br><br>$$`。
  2. **捕获期指针事件串台**：`VisualMathInteractionPlugin.interceptMathPointer` 在外层 `view.contentDOM` 捕获 `mousedown` / `click`，未隔离嵌套 `.cm-editor` 与子 `.cm-table-widget` 静态公式节点。
  3. **移动端水滴手柄被裁切**：表格单元格的 `cellView.scrollDOM` 为 `overflow: auto hidden` 且高度仅约一行，挂载其内的 `.sl-visual-handle-layer` 被垂直裁切不可见。
  4. **命令回调目标偏差**：`src/main.ts` 的 `editorCallback` 读取 `editor.cm`（恒为外层视图）而非 `editor.activeCM`（当前活跃表格单元格视图），导致命令面板与移动端工具栏按钮在表格内失效。

---

## 2. 目标语义与方案

遵循「零特例原则」与「分层解耦」（`src/parser/`、`src/input/`、`src/visual/` 保持零 DOM 依赖），新增薄基础设施模块 `src/editor/editorHostContext.ts`，从底层统一「嵌套编辑器所有权」与「表格单元格宿主身份」两项抽象：

### 2.1 新建 `src/editor/editorHostContext.ts`（嵌套宿主与表格单元格上下文）
- **DOM 直接所有权原语**：
  - `isNodeOwnedByEditorDom(node, editorDom)`：检查 `editorDom.contains(node)` 且节点最近祖先 `.cm-editor` 为 `editorDom`（兼容无 `.cm-editor` 类的纯 JS 单测 mock）。
  - `isNestedEditorDom(editorDom)`：判断 `editorDom.parentElement?.closest?.(".cm-editor")` 是否存在。
  - `isTargetInChildTableWidget(target, editorDom)`：判断 `target.closest(".cm-table-widget")` 存在且与 `editorDom.closest(".cm-table-widget")` 不同（外层视图过滤表格静态节点，单元格视图自身放行）。
  - `resolveVisualHandleScrollContainer(view)`：顶层视图返回 `view.scrollDOM`；嵌套视图向上解析最外层祖先 `.cm-scroller`（对齐 Obsidian 单元格 `HM.scrollEl`，找不到则回退 `view.scrollDOM`）。
  - `resolveActiveEditorView(editor)`：优先返回 Obsidian `editor.activeCM`，回退 `editor.cm`。
- **表格单元格宿主状态同步（同构 `vimMode.ts`）**：
  - `isTableCellEditorDom(dom)`：检查 `dom?.closest?.(".table-cell-wrapper, .cm-table-widget")`（覆盖 Obsidian `editTableCell` 构造 `HM` 时 `.table-cell-wrapper` 尚未 append 至 `.cm-table-widget` 的初始瞬间）。
  - 定义 `setTableCellEditorEffect`、`tableCellEditorField`（`StateField<boolean>`）、`tableCellStateCache`（`WeakMap<EditorState, boolean>`）及 `createEditorHostContextExtension()`：
    - `ViewPlugin` 构造与更新时探测 `isTableCellEditorDom(view.dom)`，命中即刻写入 `WeakMap` 并在首次事务通过 `transactionFilter` 同步搭车写入 `setTableCellEditorEffect.of(true)`（辅以微任务兜底，零撤销栈污染）。
  - 导出 `isTableCellEditorState(state)` 供纯状态层直接查询。

### 2.2 焦点桥、事件与手柄全链路接入
- **`src/editor/visual/visualEditorFocusBridge.ts`**：`isVisualProxyFocusedInEditor(containerEl)` 改用 `isNodeOwnedByEditorDom(active, containerEl)`，一处截断外层 `hasFocus`、`isProxyFocusedForState`、`inlineMathPreview` 与 `blockMathPreview` 的全部外泄链路。
- **`src/editor/visual/visualMathInteractions.ts` & `src/editor/visual/visualRegionLocator.ts`**：
  - `interceptMathPointer` 中对非本视图拥有的嵌套 `.cm-editor` 目标仅安静清理外层自身 `pendingClick/wantsFocus` 后立即放行；对 `isTargetInChildTableWidget(target, this.view.dom)` 直接放行给 Obsidian 打开单元格。
  - `resolveRegionFromClickedMathEl` 同步增加 `isNodeOwnedByEditorDom` 与 `isTargetInChildTableWidget` 守卫。
- **`src/editor/visual/visualWidgetSession.ts`**：
  - `getScrollContainer` 改用 `resolveVisualHandleScrollContainer(this.view)`，解决移动端/触控手柄在单元格内被 `overflow-y: hidden` 裁切的问题。
  - 当挂载于 `.cm-table-widget` 内时绑定 `passive` 横向滚动监听，滚动表格时隐藏瞬时浮动胶囊并调度 `renderer.scheduleRelayout("scroll")` 防止手柄漂移，销毁时解绑。

### 2.3 表格单元格单行保护与所见即所得完整支持
- **`src/editor/blockquoteContext.ts`**：`isPosInMarkdownTable(state, pos)` 首行接入 `if (isTableCellEditorState(state)) return true;`，单点驱动以下全部模块自动识别实时预览表格：
  - `smartInput.ts`（`mustStaySingleLine`）：单元格内键入 `$$`、展开多行矩阵 `mb22` 及带 `${1}/${2}` 多跳点的多行模板自动单行压平，杜绝 `<br>`；
  - `blockMathContainer.ts` / `mathNormalization.ts`：跳过表格单元格的块级公式换行规范化与顶层晋升（`$$y^2$$` 保持单行，且实测 Obsidian 原生表格中 `$$y^2$$` 与 `.sl-visual-block` 渲染高度均为 `66px`、零跳动）；
  - `blockMathPreviewState.ts`：自动跳过表格单元格的重复外显块预览。
- **`src/editor/visual/visualEditSession.ts`**：在 `prepareCommittedText`（粘贴/长文本提交）与 `insertEnter` 中，使用 `const allowNewlines = region.isBlock && !isPosInMarkdownTable(state, region.blockFrom)`，确保表格内独占 `$$...$$` 所见即所得编辑时，按 `Enter` 插入 `\\` 而非 `\\\n`、粘贴压平换行，绝不写入 `<br>`。
- **`src/main.ts`**：在 `editorExtensions` 首部注册 `createEditorHostContextExtension()`，命令 `editorCallback` 统一改用 `resolveActiveEditorView(editor)`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_112.md`：本计划文档。
- `src/editor/editorHostContext.ts`：嵌套编辑器直接所有权判定、表格单元格宿主上下文同步与滚动容器/活跃视图解析。
- `tests/editor/nestedTableEditor.test.ts`：针对嵌套视图焦点隔离、点击归属、表格单元格状态同步、单行压平/规范化防 `<br>`、可视化 `Enter`/粘贴单行保护、外层滚动容器回溯与 `activeCM` 解析的自动化单测。

### 修改
- `src/editor/blockquoteContext.ts`：`isPosInMarkdownTable` 接入 `isTableCellEditorState(state)`。
- `src/editor/visual/visualEditorFocusBridge.ts`：`isVisualProxyFocusedInEditor` 改用 `isNodeOwnedByEditorDom`。
- `src/editor/visual/visualMathInteractions.ts`：`interceptMathPointer` 隔离嵌套 `.cm-editor` 与子 `.cm-table-widget`。
- `src/editor/visual/visualRegionLocator.ts`：`resolveRegionFromClickedMathEl` 增加嵌套视图与子表格守卫。
- `src/editor/visual/visualWidgetSession.ts`：手柄挂载改用 `resolveVisualHandleScrollContainer`，并监听宿主 `.cm-table-widget` 横滚重定位。
- `src/editor/visual/visualEditSession.ts`：`prepareCommittedText` 与 `insertEnter` 在表格单元格内强制单行安全，禁止写入 `\n`。
- `src/main.ts`：注册 `createEditorHostContextExtension()`，命令回调使用 `resolveActiveEditorView(editor)`。
- `tools/obs-debug/scenarios/extreme-containers.json`：补充实时预览（`mode: "live"`）表格公式方向键步入、输入/撤销、单元格 `$$`/`mb22`/`$$y^2$$` 防 `<br>` 与点击进入的真机回归用例。

### 删除
- 无（`src/parser/`、`src/input/`、`src/visual/`、`src/i18n/` 零改动）。

---

## 4. 验证方式

1. **静态与自动化单测门禁**：
   - 执行 `npm run typecheck`、`npm test`（含新增 `tests/editor/nestedTableEditor.test.ts`）、`npm run lint`（维持基线 2E/1W 零新增告警）、`npm run build`（校验 `main.js` 未内联外部依赖）。
2. **本机部署与真机 CDP 回归**：
   - 通过 `tools/deploy_pc.bat --no-pause --skip-build` 部署至 `TestObsidian`；
   - 使用 `node tools/obs-debug/cli.mjs` 拉起独立调试分身（纯内存 `official-default` 覆盖层），运行 `run --all`（含新增实时预览表格回归步骤）并专项实测：
     - Issue #7 原表按 `ArrowLeft`/`ArrowRight` 进入 `$...$` 不再跳回第一格，编辑、Tab 跳出、`Ctrl+Z` 撤销与方向键切格均正常；
     - 单元格内点击已激活公式、`$$y^2$$` 进出所见即所得（零 `<br>`、零高度跳动）、空单元格键入 `$$` 与 `mb22` 单行压平（零 `<br>`）；
     - 移动端模式下单元格公式选区水滴手柄挂载至外层 `.cm-scroller` 且完整可见；
     - 控制台零报错、测试库零残留文件。

---

## 5. 回退方案

本次改动不涉及持久化配置格式变更，亦不触碰 `src/parser/`、`src/input/`、`src/visual/`；如需回退，删除 `src/editor/editorHostContext.ts`、`tests/editor/nestedTableEditor.test.ts` 与本计划文档，并还原上述修改文件即可完整回到 `196_pl_111`。
