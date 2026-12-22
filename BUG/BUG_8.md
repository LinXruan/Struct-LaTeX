# BUG 批次 8 — 可视化编辑器输入、粘贴与生命周期（6 项）

- 依赖：建议在批次 5–7 之后执行（涉及高危 `[5.1]`；`[4.7]` 中 `visualEditSession.ts:364` 已在批次 6 同步处理，改动时留意保持一致）
- 涉及文件：`src/editor/visual/visualEditSession.ts`、`src/editor/visual/visualProxyAdapter.ts`、`src/editor/visual/proxyInputProtocol.ts`、`src/editor/visual/visualWidgetSession.ts`、`src/editor/visual/visualMathInteractions.ts`、`src/editor/visual/visualKeyboardController.ts`、`src/editor/visual/visualEditorFocusBridge.ts`
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`，补充 `tests/editor/visualEditSession.test.ts` 与 `tests/visual/visualInputAndKeyboard.test.ts` + `verify deploy=true` + `TestObsidian` 真机验证行内粘贴、IME、热重载光标可见性
- 注意：先落盘 `PLAN/PLAN_<n>.md`；修复 `[5.11]` 前需在 PLAN 中明确需要保留冒泡的全局快捷键白名单，避免误拦 Obsidian 常用命令

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 5.1 | 高 | 多行粘贴把裸换行写入行内公式，破坏 `$...$` 定界符 |
| 5.8 | 中 | `input` 事件路径把粘贴/拖放文本当作键盘输入（`isPaste=false`） |
| 5.2 | 中 | IME 合成态在 blur 后不会复位，后续输入被永久忽略 |
| 5.3 | 中 | 粘贴回调在 await 后未校验焦点/活动面板，可能写入后台公式并抢回焦点 |
| 5.5 | 中 | ViewPlugin 销毁未清除编辑器上的视觉模式 class，禁用/卸载插件后光标不可见 |
| 5.11 | 低 | 未消费的修饰键组合冒泡至 Obsidian/CM 热键，可能作用于隐藏公式选区 |

---

### [5.1] [高] 多行粘贴把裸换行写入行内公式，破坏 `$...$` 定界符
- 位置：`src/editor/visual/visualEditSession.ts:178-206,341-398`（入口：`visualProxyAdapter.ts:224-233`、`visualWidgetSession.ts:372-380`）
- 触发场景：在行内可视化公式 `$x|$` 中粘贴含换行的文本（`a\nb` / `a\r\nb`），或在选区上粘贴多行文本。
- 问题分析：`commitTextInput(text, true)` / `replaceSelection(text, true)` 未将行内公式的换行规范化为空格（对比键盘 `Enter` 走 `insertEnter()`）。
- 验证结论：**已复现（CM6）**。折叠光标得 `"$xa\nb$"`；选区替换得 `"$a\nb$"`。

### [5.8] [中] `input` 事件路径把粘贴/拖放文本当作键盘输入（`isPaste=false`）
- 位置：`src/editor/visual/visualProxyAdapter.ts:181-204`、`src/editor/visual/proxyInputProtocol.ts:76-103`
- 触发场景：移动端软键盘/WebView 通过 `beforeinput`/`input`（`inputType` 为 `insertFromPaste` / `insertFromDrop`）粘贴或拖入。
- 问题分析：`classifyProxyInput()` 丢弃来源信息，适配器固定调用 `commitTextInput(decision.text, false)`，短文本粘贴会误触发跳出公式（`$`）或输入/跳转/删除规则。
- 验证结论：**已复现（Node）**。`classifyProxyInput("\u200B$", "insertFromPaste", false, null)` 返回 `{ kind: "text", text: "$" }`，`insertFromDrop` 同理。

### [5.2] [中] IME 合成态在 blur 后不会复位，后续输入被永久忽略
- 位置：`src/editor/visual/visualProxyAdapter.ts:107,110-121,142-156`
- 触发场景：代理 textarea 开始 IME 合成后触发 `blur` 而浏览器未先派发 `compositionend`（部分移动端 WebView 常见）。
- 问题分析：`blur` 未复位 `this.composing`，重新 `focus` 时 `if (!this.composing) resetProxyTextarea(el)` 被跳过，后续输入全部按合成态忽略直到迟到 `compositionend`。
- 验证结论：**代码确认**。

### [5.3] [中] 粘贴回调在 await 后未校验焦点/活动面板，可能写入后台公式并抢回焦点
- 位置：`src/editor/visual/visualWidgetSession.ts:372-380`
- 触发场景：操作胶囊/右键触发粘贴，`readClipboardText()` 等待期间用户切换分栏/侧栏或弹窗。
- 问题分析：回调只检查 `this.destroyed` 与 `this.root.isConnected`，未校验活跃叶子或焦点意图，resolve 后仍写旧公式并 `this.proxy.focus()`。
- 验证结论：**代码确认**。

### [5.5] [中] ViewPlugin 销毁未清除编辑器上的视觉模式 class，禁用/卸载插件后光标不可见
- 位置：`src/editor/visual/visualMathInteractions.ts:182-188,300-304`（对应样式 `styles.css:1301-1311`）
- 触发场景：光标位于可视化公式内时卸载/禁用扩展或插件热重载。
- 问题分析：`destroy()` 未移除 `view.dom` 上的 `sl-visual-active` / `sl-visual-block-active`，导致 `caret-color: transparent` 与隐藏块规则残留。
- 验证结论：**代码确认**。

### [5.11] [低] 未消费的修饰键组合冒泡至 Obsidian/CM 热键，可能作用于隐藏公式选区
- 位置：`src/editor/visual/visualKeyboardController.ts:41-57,144`、`src/editor/visual/visualProxyAdapter.ts:123-140`、`src/editor/visual/visualEditorFocusBridge.ts:138-143`
- 触发场景：可视化公式获焦时按 `Mod+B`、`Mod+I`、`Mod+Backspace`、`Mod+ArrowLeft/Right` 等未消费组合键。
- 问题分析：焦点桥接将 `editor.hasFocus()` 包装为 `true`，未拦截的编辑类快捷键会直接作用于隐藏的公式源码选区。修复时需权衡白名单，避免误拦必要全局快捷键。
- 验证结论：**代码确认（需权衡拦截白名单）**。
