# PLAN 81 — 修复已确认 Bug 批次 5–8（可视化模型/i18n、编辑器链路、MathJax 缓存与可视化输入生命周期）

日期：2026-12-22

## 1. 需求与根因

依据 [BUG.md](../../../BUG.md) 总索引，一次性完成第 5–8 批共 **25 项**已复现确认的缺陷修复，收口可视化纯模型与 i18n（7/7）、CM6 编辑器集成层（12/12）以及可视化编辑器输入/粘贴/生命周期（6/6），以极简、少特例、体系化抽象原则由 4 个独立子代理按依赖分两波实施：

- **批次 5（`BUG/BUG_5.md`，7 项：`3.3, 3.4, 3.7, 3.5, 3.6, 3.10, 3.9`）**：可视化模型与国际化纯层。
  - `[3.3]` `caretModel.ts` 的 `getHostEndMarker` 未校验宿主是否输出 DOM marker，导致附着于 `&`、`\\`、`\middle|`、`\color{...}`、`\displaystyle` 上的上下标引用不存在的 `mjx-sl-id-*`；
  - `[3.4]` `renderSingleScriptBody` 复制检查逻辑却漏掉 `&`，导致 `a_&b` / `\begin{cases} a_&c \end{cases}` 输出裸 `&` 触发 MathJax `Misplaced &`；
  - `[3.7]` `findUnsafeVisualCommand` 平铺扫描 `tree.allObjects`，将 `\text{\def}` / `\label{\def}` 内部字面量误判为不安全宏；
  - `[3.5]` 无花括号命令上下标带尾随空格（`x_\frac{1}{2} + y`）时，`collectBracketSegments` 丢弃零宽闭界与尾随空白区间，`caretModel` 仅按 `obj.to` 弹栈导致残留内层停靠点 `13` 与外层 `14`，左右跳转不对称；
  - `[3.6]` `buildMathUnits` 在 `units.length === 0` 时直接丢弃 `isInvisibleModifier`，导致 `\color{blue} x+y` / `\displaystyle x+y` 选区遗漏前导命令，纯修饰符 `\color{red}` 返回 `span: null`；
  - `[3.10]` `extractSelectionLatex` 仅裁剪 `[ \t]+$`，违背统一空白模型，在多行矩阵中复制残留 `\r`/`\n`；
  - `[3.9]` `t()` 逐键 `new RegExp` + 字符串替换解析 `$&`/`$'` 并允许跨变量二次插值。
- **批次 6（`BUG/BUG_6.md`，7 项：`4.1, 4.2, 4.9, 4.5, 4.3, 4.4, 4.7`）**：编辑器数学区扫描、上下文与输入链路。
  - `[4.1]` `collectVisibleMathRegions` 在 `range.from` 落入未闭合数学区时直接 `continue` 放弃该可视范围的后续扫描；
  - `[4.2]` `findEmptyInlinePairRegion` / `findEmptyBlockPairRegion` 未统一校验 `syntaxTree` 内嵌数学区与相邻 `formatting-math-end`/`formatting-math-begin`，`$a$$b$` 边界或 `math` 内容内 `$$` 被误判为空对；
  - `[4.9]` 空 `$|$` / `$$|$$` 仅判断单个前导 `\`，未按反斜杠奇偶判定转义；
  - `[4.5]` `isPosInMarkdownTable` 受 `MAX_TABLE_SCAN_LINES = 50` 限制，超过 50 行的 GFM 表格无法回溯至第 2 行分隔行；
  - `[4.3]` `buildContextPair` 在多字符/IME 提交带 `extraBefore` 时未重建上下文树且 `relPos` 未加偏移，导致 `inTextMode`/`currentSlot`/`prevObject` 错位；
  - `[4.4]` `sharedPendingChords` 在早退、失焦、文档或光标变化后未被清理，旧 chord 误触发于新位置；
  - `[4.7]` `runMathInputTriggers` 拒绝 `text.length > 2`，且 `input.type.compose` 回退仅运行智能输入，遗漏跳转与删除触发器。
- **批次 7（`BUG/BUG_7.md`，5 项：`4.6, 4.10, 4.12, 4.8, 4.11`）**：MathJax 缓存、行内预览与主入口生命周期。
  - `[4.6]` `renderTexToElement` 在 `finishRenderMath()` 完成前即置 `entry.flushed = true`，且 `inlineMathPreview` 缓存命中分支跳过重排定位；
  - `[4.10]` `ensureMathJax()` 在 `.catch()` 吞错返回 fulfilled Promise；
  - `[4.12]` `onunload` 未清理 `mathJaxCache` 定时器与模块级缓存；
  - `[4.8]` `previewTooltipField.update` 快路径未检测 `readOnly` 变化，切只读后 tooltip 残留；
  - `[4.11]` `onSpecialSettingsChanged` 无差别向所有编辑器派发全部四类刷新效果，且 `saveSettings()` 并发写盘未串行。
- **批次 8（`BUG/BUG_8.md`，6 项：`5.1, 5.8, 5.2, 5.3, 5.5, 5.11` + `[4.7]` 视觉侧去限 + `[4.10]` 视觉侧拒错兜底）**：可视化编辑器输入、粘贴与生命周期。
  - `[5.1]`（高）`VisualEditSession` 粘贴/替换未规范化行内 `$...$` 中的换行符，写入裸 `\n` 破坏定界符；
  - `[5.8]` `classifyProxyInput` 丢失 `insertFromPaste` / `insertFromDrop` 来源，适配器一律按 `isPaste=false` 提交；
  - `[5.2]` `VisualProxyAdapter` 在 `blur` 时未复位 `composing`，缺失 `compositionend` 时永久忽略后续输入；
  - `[5.3]` `VisualWidgetSession.onPaste` 在 `await readClipboardText()` 后未校验活跃面板、文档/选区一致性与焦点意图；
  - `[5.5]` `VisualMathInteractionPlugin.destroy()` 未清理 `view.dom` 上的 `sl-visual-active` / `sl-visual-block-active`，热重载或禁用后光标透明；
  - `[5.11]` 未消费修饰键组合冒泡至 Obsidian/CM 热键，因焦点桥接使 `editor.hasFocus()` 为 `true` 而误改隐藏公式源码。

## 2. 目标语义与方案

### 2.1 批次 5 — 可视化模型与国际化纯层
1. **`[3.3]` 统一渲染 Marker 判定**：在 `src/visual/visualTreeModel.ts`（或 `caretModel.ts`）提炼唯一真源 `getRenderedEdgeMarker(obj, source, edge, inEnv?)`（默认 `inEnv = obj.parent?.subtype === "env"`），对 `isInvisibleModifier` / `isEnvSeparator` / `isMiddleDelimWord` 一律返回 `undefined`。删除 `caretModel.ts` 中独立的 `getHostEndMarker`，并将 3 处重复的宿主簇更新逻辑收束为单一辅助方法：宿主无 marker 时 `hostMarker` 置为 `undefined`、`leftMarkers` 不写入伪造 `mjx-sl-id-*`，但同一无 marker 宿主的连续上下标仍共享簇合并。
2. **`[3.4]` 单一安全脚本谓词**：`renderTexBuilder.ts` 的 `renderSingleScriptBody` 直接复用 `bracelessNormalizer.ts` 导出的 `!isSafeSingleScriptBody(bodyText)`（消除重复判定），使 `a_&b` / `\begin{cases} a_&c \end{cases}` 均走 `wrapRawLiteral` 转义为 `\&`。
3. **`[3.7]` 按树跳过非数学槽**：`findUnsafeVisualCommand(tree)` 改为递归遍历 `tree.roots`，跳过 `slot.textMode || slot.raw` 槽位，避免字面文本或 raw 参数内的 `\def` / `\over` 触发误回退。
4. **`[3.5]` 零宽闭界尾随空白继承与停靠点对齐**：
   - `src/parser/jumpResolver.ts`：`collectBracketSegments` 在 `node.coreTo === lastSlot.bodyTo && node.to > node.coreTo`（无花括号命令上下标带尾随空白）时，将 `node.to` 归并至前一个已发射段的 `to`（并同步 `solidRunTo`）；
   - `src/visual/caretModel.ts`：括号出栈去重条件扩展为 `last.offset === obj.to || last.offset === obj.coreTo`，消除 `x_\frac{1}{2} + y` 的冗余内层停靠点 `13`，确保源码跳转与可视化跳转在正/反方向严格互逆且与 `stops` 一一对应。
5. **`[3.6]` 保留前导不可见修饰符**：`selectionModel.ts` 的 `buildMathUnits` 在 `units.length === 0` 或前一项为单元格分隔符（`prev.isSeparator`）时，为 `isInvisibleModifier` 创建独立前导单元（后续连续修饰符自动并入该单元），不丢弃 `\color{blue}` / `\displaystyle` 且纯修饰符公式 `\color{red}` 具备合法可选区间。
6. **`[3.10]` 统一裁剪尾随空白**：`selectionOps.ts` 的 `extractSelectionLatex` 在非 `textMode` 下将 `raw.replace(/[ \t]+$/, "")` 改为 `raw.replace(/\s+$/, "")`，对齐统一空白模型。
7. **`[3.9]` 单遍安全插值**：`src/i18n/index.ts` 的 `t()` 改为单次 `text.replace(/\{([^{}]+)\}/g, (m, k) => Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m)`，杜绝 `$` 替换模式与二次插值。

### 2.2 批次 6 — 编辑器数学区扫描、上下文与输入链路
1. **`[4.1]` 未闭合数学区后续续扫**：`mathRegionScan.ts` 的 `collectVisibleMathRegions` 移除 `if (!enclosingStart.isClosed) continue;`，直接以 `scanFrom = Math.max(scanFrom, enclosingStart.blockTo)` 继续扫描至 `range.to`，并在 `tree.iterate` 内跳过 `node.to <= enclosingStart.blockTo` 的残留前置节点防止重复打开。
2. **`[4.2]` & `[4.9]` 统一空对判定与反斜杠奇偶检查**：在 `mathRegion.ts` 抽出 `isEscapedByBackslash(doc, pos)` 与 `hasBlockingMathTokenAtEmptyPair(state, pos, delimWidth)`：
   - 以反斜杠奇偶判断 `$`/`$$` 是否转义（修复 `\\$$` 与 `\\$$$$`）；
   - 统一校验非 code/frontmatter、不位于非空 `findTreeMathRegion` 内部、不紧邻 `formatting-math-end`（左）或 `formatting-math-begin`（右，`from >= pos`）、且无非定界 `math` 内容 token 覆盖 `pos`，修复 `$a$$b$` 与内嵌 `$$` 误判。
3. **`[4.5]` 长表格无上限回溯与按文档缓存**：`blockquoteContext.ts` 的 `isPosInMarkdownTable` 向下仅检查紧邻下一行（GFM 表头唯一可能存在分隔行的位置），向上沿连续同引号深度含 `|` 非空行回溯（安全熔断提高至 `10_000` 行，并以 `WeakMap<Text, Map<number, boolean>>` 按不可变文档缓存整块表格判定结果）。
4. **`[4.3]` 多字符提交上下文重建**：`smartInput.ts` 复用 `splitLastCodePoint` 替换局部 `isSurrogatePair`；在 `buildContextPair` 中当 `extraBefore.length > 0` 时，基于 `mathBefore + mathAfter` 重建临时 `MathTree` 并将 `relPos` 设为 `mathBefore.length`（即 `baseRelPos + extraBefore.length`），保证 `inTextMode`/`currentSlot`/`prevObject` 严格一致。
5. **`[4.4]` 组合键待处理态全生命周期清理**：`PendingChord` 记录 `{ prefix, expiresAt, doc, head }`；在 `smartInput.ts` 导出 `clearPendingChord(view)`；所有状态早退（禁用/只读/合成态/多选区/非空选区，不清理纯修饰键按下以保留 `Mod+K Mod+F` 类组合键）与超时/文档变化/选区变化/DOM `blur` 均清理旧 chord，且匹配前二次校验 `pending.doc === state.doc && pending.head === sel.head`。
6. **`[4.7]` 多字符触发器与 IME 合成提交统一管线**：
   - `mathTriggerRunner.ts`：移除 `text.length > 2` 限制；使用 `splitLastCodePoint(text)` 构造精确上下文（含 `extraBefore` 临时建树）；在 `TriggerDispatchContext` 增加 `unmatchedPrefix` 供 `smartJump` / `smartBackspace` 保留未消费前缀；抽取 `extractComposeCommit(update)` 与 `runPostCommitMathTriggers` 供三类扩展共享。
   - `smartJump.ts` / `smartBackspace.ts` / `smartInput.ts`：复用 `extractComposeCommit(update)`，在 `updateListener` 中按既有扩展注册优先级（`smartJump → smartBackspace → smartInput`）于微任务中比对 `view.state === expectedState`（覆盖纯光标移动与文档修改）执行唯一命中的触发器或输入规则。

### 2.3 批次 7 — MathJax 缓存、行内预览与主入口生命周期
1. **`[4.6]` 真正确认排版完成后标记 `flushed`**：`mathJaxCache.ts` 维护 `pendingFlushEntries: Set<TexCacheEntry>` 与 `cacheGeneration` 计数器，仅在 `finishRenderMath()` 成功 resolve 后将本批次快照条目置为 `flushed = true`（若 reject 则保留未完成态）；`renderTexToElement` 不再提前置 `flushed = true`；命中缓存同步刷新 Map LRU 顺序；`inlineMathPreview.ts` 在缓存命中路径亦经 `requestAnimationFrame` 触发 `repositionTooltips(view)`。
2. **`[4.10]` `ensureMathJax()` 透传失败**：加载失败时清空 `mathJaxReadyPromise = null` 并继续 `throw err`，使调用方感知失败而非以未加载态继续渲染；同步在 `inlineMathPreview.ts` 与 `src/settings/mathPreview.ts` 补齐拒绝兜底防止未处理 Promise rejection。
3. **`[4.12]` 卸载清理**：`mathJaxCache.ts` 导出 `clearMathJaxCache()`（取消 `flushTimer`、递增 `cacheGeneration`、清空 `texDomCache`/`pendingFlushEntries`、重置 `mathJaxReadyPromise` 与 `mathJaxLoaded`），并在 `src/main.ts` 的 `onunload()` 中调用。
4. **`[4.8]` 行内预览响应 `readOnly` 变化**：`inlineMathPreview.ts` 的 `previewTooltipField.update` 快路径比对 `tr.startState.readOnly !== tr.state.readOnly`，只读时立即返回 `null` 销毁残留 tooltip。
5. **`[4.11]` 按作用域精细刷新与串行保存**：
   - 定义 `EditorRefreshScope = "oddBars" | "rainbowBrackets" | "inlineMathPreview" | "visualMath"`，将 `onSpecialSettingsChanged(scopes?)` 升级为仅派发受影响的 `StateEffect`：
     - `parseAmbiguousBars` → `["oddBars", "rainbowBrackets", "visualMath"]`
     - `inlineMathPreview` → `["inlineMathPreview"]`
     - `rainbowBracketsEnabled` / `rainbowBracketColors` → `["rainbowBrackets"]`
     - `visualMathEnabled` → `["visualMath", "inlineMathPreview"]`
   - `StructLatexPlugin.saveSettings()` 通过内部 Promise 队列串行化 `saveData(this.settings)`，消除高频色码输入时的并发写盘竞态。

### 2.4 批次 8 — 可视化编辑器输入、粘贴与生命周期
1. **`[5.1]` & `[4.7]` 视觉文本入库统一预处理**：在 `VisualEditSession` 抽出单一 `prepareCommittedText(text, relPos, normalizeScripts, tree?)` 方法，收拢 `replaceSelection` / `commitTextInput` 全部三处重复分支：
   - 非块级公式（`!region.isBlock`）统一规范化 `\r\n` / `\r` / `\n`（保留内部换行折叠为单空格，去除外缘纯换行以免生成破坏行内定界符的尾随空格，纯换行不写入破坏符）；块级公式统一规范 `\r\n`/`\r` 为 `\n`；
   - 移除 `commitTextInput` 中的 `if (text.length <= 2)` 限制，与批次 6 触发器策略保持一致。
2. **`[5.8]` 保留 `input` 事件粘贴/拖放来源**：`ProxyInputDecision` 的 `text` 分支新增 `isPaste: boolean`；`classifyProxyInput` 识别 `insertFromPaste` / `insertFromPasteAsQuotation` / `insertFromDrop` / `insertFromYank` 为 `isPaste: true`（且粘贴单一换行不再误判为键盘 `Enter` 插入 `\\`）；`VisualProxyAdapter` 透传 `decision.isPaste`。
3. **`[5.2]` `blur` / `destroy` 复位合成态**：`VisualProxyAdapter` 在 `blur` 开头立即复位 `this.composing = false` 并重置代理 textarea（消除缺失 `compositionend` 导致的永久静音），并同步调用 `clearPendingChord(this.host.getView())`、`suppressNextInputKind = null`。
4. **`[5.3]` 异步粘贴安全守卫**：抽出纯判定函数 `canCommitAsyncVisualPaste(...)`：在 `onPaste` 发起时快照 `doc`、`selection` 并标记焦点意图；`readClipboardText()` 返回后依次校验未销毁、DOM 在线、非只读、文档与选区未变化、仍处于可视化模式、`ownerDocument.hasFocus()`、所属 `.workspace-leaf`（若存在）仍具 `.mod-active`、且当前焦点仍在编辑器/代理内或处于中性节点且仍具焦点意图；任一不满足则静默放弃，既不写入后台公式也不抢焦点。
5. **`[5.5]` 销毁清理视觉模式 class**：`VisualMathInteractionPlugin.destroy()` 移除 `this.view.dom` 上的 `sl-visual-active` 与 `sl-visual-block-active`。
6. **`[4.10]` 视觉侧 `ensureMathJax()` 拒绝兜底**：`visualWidgetSession.ts` 加载失败时安全回退至源码模式；`visualMathInteractions.ts` 与 `passiveMathWidget.ts` 添加 `.catch(() => {})` 避免未处理 rejection。
7. **`[5.11]` 未消费修饰键组合白名单策略**：在 `VisualKeyboardController` 抽出纯函数 `classifyUnhandledModifierKey(event, isMac): "allow" | "paste" | "block"`，在自定义 SmartInput/Jump/Backspace/全局热键未命中后兜底执行：
   - **保留冒泡（`"allow"`）**：
     - 纯修饰键按下（`Shift` / `Control` / `Meta` / `Alt`）与功能键（`F1`–`F12`）；
     - 国际键盘字符组合：`AltGr`（`ctrlKey && altKey && !metaKey` 单字符）与 macOS `Option+字符`（`isMac && altKey && !ctrlKey && !metaKey` 单字符），保障德/法/西等布局输入 `\`、`{`、`}`、`[`、`]`；
     - Obsidian / 应用级全局快捷键：
       - 命令与检索：`Mod+P`、`Mod+O`、`Mod+F`、`Mod+H`、`Mod+Shift+F`、`Mod+G`
       - 标签页/窗口/视图：`Mod+N`、`Mod+T`、`Mod+W`、`Mod+Shift+T`、`Mod+S`、`Mod+,`、`Mod+Q`、`Mod+E`、`Mod+Tab`、`Mod+Shift+Tab`、`Ctrl+Tab`、`Ctrl+Shift+Tab`、`Mod+1`–`Mod+9`、`Mod+Alt+ArrowLeft`、`Mod+Alt+ArrowRight`
       - 缩放与调试：`Mod+=`、`Mod++`、`Mod+-`、`Mod+0`、`Mod+Shift+I`、`Mod+Alt+I`
   - **原生粘贴放行（`"paste"`）**：`Mod+V` / `Mod+Shift+V`（不调用 `preventDefault()` 以便代理 `<textarea>` 触发原生 `paste` 事件，仅 `stopPropagation()` 防止外层编辑器重复消费）。
   - **拦截（`"block"`）**：其余所有带 `Ctrl`/`Meta`/`Alt` 修饰的未消费组合键（如 `Mod+B`、`Mod+I`、`Mod+K`、`Mod+/`、`Mod+D`、`Mod+X` 空选区、`Mod+Backspace`、`Mod+Delete`、`Mod+Arrow*`、`Alt+Backspace`、`Alt+Arrow*`、macOS `Ctrl+K/D/A/E` 等），调用 `preventDefault()` + `stopPropagation()` 防止作用到隐藏 LaTeX 源码；并同步在 `src/main.ts` 配合官方 `Scope(app.scope)` 与 `shouldBypassObsidianRootScope` 在代理聚焦期间绕过 Obsidian 捕获阶段的编辑类热键（如 `editor:toggle-bold`），确保事件完整送达 `VisualKeyboardController` 而不被提前改写。

### 2.5 版本递增
- `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"167"` 递增至 `"168"`（4 个子代理全部完成后由主控统一更新）。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_081~090/PLAN_081.md`：本计划文档。
- `src/editor/mathJaxCacheCore.ts`：纯运行时无关的 MathJax 缓存与异步 flush 状态机（零 Obsidian 依赖，供 `mathJaxCache.ts` 绑定及 Node 单测直接验证）。
- `src/editor/editorRefresh.ts`：纯作用域刷新效果映射与异步串行保存队列（零 Obsidian 依赖）。
- `tests/editor/mathJaxCacheAndPreview.test.ts`：批次 7 MathJax 缓存、生命周期、只读切换与精细刷新单测。

### 修改
- **批次 5**：`src/parser/jumpResolver.ts`、`src/visual/visualTreeModel.ts`、`src/visual/renderTexBuilder.ts`、`src/visual/caretModel.ts`、`src/visual/selectionModel.ts`、`src/visual/selectionOps.ts`、`src/i18n/index.ts`、`tests/visual/renderTexBuilder.test.ts`、`tests/visual/caretModel.test.ts`、`tests/visual/selectionModel.test.ts`、`tests/parser/structuralJump.test.ts`、`tests/settings/toolbarAndI18n.test.ts`
- **批次 6**：`src/editor/mathRegionScan.ts`、`src/editor/mathRegion.ts`、`src/editor/blockquoteContext.ts`、`src/editor/smartInput.ts`、`src/editor/mathTriggerRunner.ts`、`src/editor/smartJump.ts`、`src/editor/smartBackspace.ts`、`tests/editor/editorExtremeContexts.test.ts`、`tests/editor/smartInputPipeline.test.ts`、`tests/editor/editorStateUndoInvariants.test.ts`、`tests/editor/calloutCompat.test.ts`
- **批次 7**：`src/editor/mathJaxCache.ts`、`src/editor/inlineMathPreviewState.ts`、`src/editor/inlineMathPreview.ts`、`src/main.ts`、`src/settings/mathPreview.ts`、`src/settings/settingGeneralSection.ts`、`src/settings/settingTab.ts`、`src/settings/settingAboutAndSpecial.ts`、`src/settings/rainbowColorSection.ts`、`src/settings/settingVisualMathPage.ts`
- **批次 8**：`src/editor/visual/visualEditSession.ts`、`src/editor/visual/visualProxyAdapter.ts`、`src/editor/visual/proxyInputProtocol.ts`、`src/editor/visual/visualWidgetSession.ts`、`src/editor/visual/visualMathInteractions.ts`、`src/editor/visual/visualKeyboardController.ts`、`src/editor/visual/passiveMathWidget.ts`、`tests/editor/visualEditSession.test.ts`、`tests/visual/visualInputAndKeyboard.test.ts`、`tests/visual/visualFocusBridge.test.ts`
- **收尾**：`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `"167"` → `"168"`）

### 删除
- 删除 `caretModel.ts` 中冗余的 `getHostEndMarker`；
- 删除 `smartInput.ts` 中局部重复的 `isSurrogatePair`（复用 `contextBuilder.ts` 的 `splitLastCodePoint`）；
- 删除 `visualEditSession.ts` 中三处重复的 `inTextOrRaw` + `normalizeBracelessScriptsInText` 逻辑块，统一收拢为单一文本预处理路径。

## 4. 验证方式

1. Wave 1（批次 5、6、7 并行）交付后运行全量 `npm run typecheck` 与 `npm test`，确认 0 回归与新单测全绿。
2. Wave 2（批次 8）交付后执行全量 `node tools/gemini-console/call.mjs verify deploy=true`，确认 `typecheck` / `test` / `lint`（基线零新增） / `build` / 部署至 `TestObsidian` 全绿。
3. 通过 `tools/obs-debug/cli.mjs` 在 `TestObsidian` 真机 CDP 验证：
   - MathJax 4 下 `a_&b` 与 `\begin{cases} a_&c \end{cases}` 渲染无 `Misplaced &`；
   - 行内可视化公式粘贴多行文本自动折叠为单行且不破坏 `$...$`；
   - 可视化公式获焦时 `Ctrl+B` 不改写隐藏公式，插件热重载后光标正常可见；
   - 运行 `node tools/obs-debug/cli.mjs run --all` 确认全部真机回归剧本全绿且控制台零报错，完成后执行 `clean`。

## 5. 回退方案

- 所有改动严格保持外部持久化配置与插件公共 API 兼容；若出现异常回归，可直接 `git revert` 本次提交完整回退。
