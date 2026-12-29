# PLAN 103 — Obsidian 原生 Vim 模式模态联动兼容（Issue #6）

日期：2026-12-29

## 1. 需求与根因

针对 GitHub Issue #6（开启 Obsidian 原生 Vim 模式后，LaTeX 输入模式下 Vim 键位失效），经 `TestObsidian` 真机 CDP 探测与全链路静态审查，定位出三层根因：

1. **所见即所得焦点代理与被动护盾未区分 Vim 模态**：
   - Obsidian 原生 Vim 基于 `@replit/codemirror-vim`，在 `EditorView` 上挂载 `view.cm`（`CodeMirrorAdapter`）与 `view.cm.state.vimPlugin`，通过 `view.contentDOM` 监听键盘事件并维护 `vim.insertMode` / `cm.state.overwrite` 等模态状态。
   - 当前 `VisualMathField` 与 `VisualMathInteractionPlugin` 未感知 Vim 非插入态（Normal / Visual / Replace / `<C-o>` 临时普通态）：用户在 Normal 模式下使用 `h/j/k/l`、`w/b` 途经公式时，插件立即挂载 `VisualMathWidget` 并将浏览器焦点转入隐藏代理 `.sl-visual-proxy` `<textarea>`，导致后续 `j/k/h/l` 移动键直接作为普通文本写入公式；同时边界相邻处的 `PassiveMathWidget` 会遮蔽块状光标脚下的 `$` 定界符并干扰单字符退步。
   - 焦点落入 `.sl-visual-proxy` 后，空选区下按 `Escape`、`Ctrl+[`、`Ctrl+C` 无法抵达 `@replit/codemirror-vim`，用户被锁死在公式内无法退回 Vim Normal 模式。
2. **源码层高优先级拦截与自动规范化抢占 Vim 非插入态操作**：
   - `keybindHijack.ts`（驱动 `smartJump` 与 `smartBackspace`）和 `smartInput.ts` 均以 `Prec.highest` 劫持 `keydown` / `inputHandler`；在 Vim Normal / Visual / Replace 模式下按 `Backspace`（Vim 左移一格）、`Tab`（跳转表前进）、自定义热键或单字替换 `r<char>` 时，插件会抢先改写文档；
   - `visualBoundaryEntry.ts` 的外层 `ArrowLeft`/`ArrowRight`、`visualMathInteractions.ts` 的公式鼠标点击以及 `mathNormalization.ts` 的光标进入自动规范化，在 Vim 非插入态纯浏览或框选时同样会越权介入。
3. **从 Vim 普通态原地切入插入态（`i` / `a`）时的偏移对齐边界**：
   - 在常规导航进入所见即所得时，入口逻辑总将光标显式置于 `CaretStop.offset`；但在 Vim 普通态下，用户可先将源码光标停在控制序列内部（如 `\alp|ha`）、原始参数槽内部（如 `\begin{b|matrix}`）或多行块公式首尾 `$$` 定界符行（`$$|\n...\n$$`、`\n|$$`），再按 `i`/`A` 原地切入插入态。此时若直接激活可视化 Widget，视觉光标停靠点与底层 `sel.head` 偏移不一致，继续键入将造成源码插入错位。

---

## 2. 目标语义与方案

遵循「纯粹对象与零特例」「分层解耦」「单一真相源」「单文件 ≤300 行」原则，不新增任何配置字段（保持 `data.json` 零变更），建立**「Vim 非插入态全面让权源码 + Vim 插入态无缝所见即所得 + 标准退出键原子回退普通态」**的模态联动契约：

### 2.1 统一 Vim 三态状态场与零闪烁同步桥（新增 `src/editor/vimMode.ts`）
- **三态定义 `VimModeState = "off" | "insert" | "command"`**：
  - `"off"`：当前 `EditorView` 未启用 Vim（无 `view.cm?.state?.vim` 且 `scrollDOM` 无 `cm-vimMode` 类）；
  - `"insert"`：Vim 已启用且处于真正插入态——严格对齐 `@replit/codemirror-vim` 内部判据 `Boolean(vim.insertMode) && !Boolean(cm.state.overwrite) && vim.mode !== "replace"`；
  - `"command"`：Vim 已启用且处于非插入态（涵盖 Normal、Visual / Visual-Line / Visual-Block、Replace `R`、`<C-o>` 临时普通态及 `:` / `/` 命令栏态）。
- **零未公开配置调用、多窗口安全**：仅读取绑定在当前 `EditorView` 实例上的 `cm` 适配器与 `scrollDOM` 状态，不调用 `app.vault.getConfig`，天然支持主窗口、Popout 独立窗口及运行时动态开关 Vim。
- **双通道原子同步（`vimModeField` + `transactionFilter` + `cm.on("vim-mode-change")`）**：
  - `EditorState.transactionFilter` 通过 `WeakMap<EditorState, EditorView>` 读取关联视图的实时 `VimModeState`；一旦与 `tr.startState` 中的 `vimModeField` 不一致，立即在同一事务上附加 `setVimModeEffect`（不入历史记录），保证 `i`、`a`、`o`、`v`、`R`、`<Esc>` 在单次 CM6 更新周期内零闪烁切换；
  - `ViewPlugin` 订阅 `cm.on("vim-mode-change")`（并在 `view.cm` 热替换时自动解绑/重绑），在首次挂载后与每次 `tr.reconfigured`（动态开关 Vim 设置）及模态变更时以微任务兜底收敛，既覆盖 `<C-o>` 等零事务模态切换，也杜绝新开首行即公式的标签页或运行时开关 Vim 时的插件构造/销毁顺序竞态。

### 2.2 Vim `"command"` 态全面让权与进入规范化联动
- **按键与输入触发全面放行**：
  - `src/editor/keybindHijack.ts`：`isVimCommandModeView(view)` 为真时直接返回 `false`，归还 `Backspace`、`Tab`、`Shift+Tab` 及自定义跳转/删除键；
  - `src/editor/smartInput.ts`、`src/editor/smartBackspace.ts`、`src/editor/smartJump.ts`：`keydown`、`inputHandler` 与 IME `compose` 后置触发器在 `isVimCommandModeView(view)` 为真时清理待定 Chord 并放行，确保 `r<char>`、`R` 覆写与普通态按键绝不误触发规则；
  - `src/editor/visual/visualBoundaryEntry.ts` & `src/editor/visual/visualMathInteractions.ts`：`"command"` 态下放行外层 `ArrowLeft`/`ArrowRight` 与渲染公式点击（保留 `.edit-block-button` `</>` 显式源码按钮），`syncProxyFocus` 绝不抢夺 `contentDOM` 焦点。
- **所见即所得与被动护盾让权（`src/editor/visual/visualMathField.ts`）**：
  - `isVimCommandModeState(state)` 为真时，不挂载活跃 `VisualMathWidget` 与边界 `PassiveMathWidget`，仅在光标仍处于用户显式触发（`enterVisualSourceModeEffect`）的 `sourceRange` 内时保留该显式源码区间标记；
  - 公式在 `"command"` 态下按原生 Live Preview 规则展开源码，与行内悬浮预览 `inlineMathPreview`、彩虹括号及奇偶竖线高亮无缝协同。
- **自动规范化模态衔接（`src/editor/mathNormalization.ts`）**：
  - `"command"` 态下重置 `lastRegionBlockFrom = null` 并使在途序号失效，浏览/框选途经公式绝不改写文档；
  - 当用户在公式内由 `"command"` 切入 `"insert"`（检测 `setVimModeEffect` 或选区变化）时，以首次进入编辑态触发自动规范化（含顶层单行 `$$...$$` 自动换行晋升块级所见即所得）。

### 2.3 Vim `"insert"` 态偏移对齐守卫与退出桥接
- **原地切入插入态的偏移对齐守卫（`src/editor/visual/visualRegionLocator.ts` & `visualMathField.ts`）**：
  - 新增纯函数 `isVisualCaretAlignedForEntry(source, stops, relPos)`：判定 `relPos` 落在某个 `CaretStop` 的等价闭区间 `[rangeFrom, rangeTo]` 内，且不位于多行块公式首尾换行外侧的 `$$` 定界符行上（`!(relPos === 0 && source.startsWith("\n"))` 且 `!(relPos === source.length && source.endsWith("\n"))`）；
  - 当公式由非可视化态新进入候选激活态（`prev.region?.blockFrom !== candidate.blockFrom || !prev.active`）且选区为空但 `!isVisualCaretAlignedForEntry(...)` 时（例如用户在 Vim 普通态停于 `\alp|ha`、`\begin{b|matrix}`、`$$|\n` 或 `\n|$$` 按 `i`/`A`），自动记入非显式临时源码区间 `sourceRange`，让用户安全编辑原始控制序列/定界符；一旦退回 Vim `"command"` 态或移出公式，非显式 `sourceRange` 自动释放。
- **可视化代理退出插入态桥接（`src/editor/vimMode.ts` & `src/editor/visual/visualKeyboardController.ts`）**：
  - 在 `.sl-visual-proxy` 聚焦、Vim 处于 `"insert"` 态、选区为空且无待定 Chord 时，拦截标准退出键 `Escape`、`Ctrl+[` 及空选区 `Ctrl+C`（非空选区时首次 `Escape` / `Ctrl+[` 先收起选区、`Mod+C` 仍为复制）：
    1. 静默将焦点归还 `view.contentDOM` 并清除 `wantsFocus`；
    2. 委托 `view.cm.state.vimPlugin.handleKey(event, view)`（若无 `vimPlugin` 则依次回退 `CodeMirrorAdapter.Vim.handleKey(cm, "<Esc>", "user")` / `exitInsertMode(cm)`），原生完成光标同行左退一格（行首自动钳制）、`.` 重复寄存器与宏录制归档、`--NORMAL--` 状态栏与块状光标刷新；
    3. 依托 `transactionFilter`（及零位移时的同步补充 effect）同帧卸载 `VisualMathWidget`，焦点稳定停留在 `view.contentDOM`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_103.md`：本计划文档。
- `src/editor/vimMode.ts`：Vim 三态状态场、双通道同步扩展与可视化代理退出插入态桥接模块。
- `tests/editor/vimMode.test.ts`：覆盖 Vim 三态识别、普通/可视/替换态全面放行、普通态与插入态双向切换、`\alp|ha` / `$$` 定界符行对齐降级、代理 `Escape` / `Ctrl+[` / `Ctrl+C` 退出桥接与非空选区分级的自动化单测。

### 修改
- `src/main.ts`：在 `setupEditorExtensions` 首部挂载 `createVimModeExtension()`。
- `src/editor/keybindHijack.ts`：在 Vim `"command"` 态放行按键劫持。
- `src/editor/smartInput.ts`：在 Vim `"command"` 态放行 `keydown`、`inputHandler` 与 IME `compose` 触发并清理待定 Chord。
- `src/editor/smartBackspace.ts`：在 Vim `"command"` 态放行文本删除触发器与 IME `compose` 兜底。
- `src/editor/smartJump.ts`：在 Vim `"command"` 态放行文本跳转触发器与 IME `compose` 兜底。
- `src/editor/mathNormalization.ts`：在 Vim `"command"` 态暂停自动规范化并重置进入记忆，在切入 `"insert"` 态时衔接自动规范化。
- `src/editor/visual/visualRegionLocator.ts`：新增 `isVisualCaretAlignedForEntry` 纯函数。
- `src/editor/visual/visualMathField.ts`：集成 `isVimCommandModeState` 让权、显式/非显式 `sourceRange` 生命周期与首次激活偏移对齐守卫。
- `src/editor/visual/visualBoundaryEntry.ts`：在 Vim `"command"` 态放行外层边界方向键。
- `src/editor/visual/visualMathInteractions.ts`：在 Vim `"command"` 态放行渲染公式指针拦截（保留 `</>` 按钮）与 `syncProxyFocus`。
- `src/editor/visual/visualWidgetSession.ts`：`focusProxyIfWanted`（同步与微任务阶段）增加 `isVimCommandModeView` 守卫，杜绝首行公式新开页初始化微任务抢焦点。
- `src/editor/visual/visualKeyboardController.ts`：在空选区触发层接入 `tryExitVimInsertFromVisualProxy`，并在非空选区态下同步支持 `Ctrl+[` 收起选区。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"188"`。
- `GEMINI.md` & `sources/REQUIREMENT.md`：同步更新模块清单、单测文件计数与编辑器 Vim 模态兼容安全契约说明。

### 删除
- 无。

---

## 4. 验证方式

1. **自动化单元测试（`npm test`）**：
   - 新增 `tests/editor/vimMode.test.ts`，覆盖：
     - `readLiveVimMode` 在未开启 Vim、Normal、Insert、Visual、Replace（`overwrite` / `mode: "replace"`）、`<C-o>` 下的精确三态判定；
     - Normal / Visual / Replace 态下 `smartBackspace`、`smartJump`、`smartInput`（热键/确认键/自动展开）、`MathNormalizationPlugin`、`BoundaryArrow` 与 `VisualMathField`（含 `PassiveMathWidget`）全部放行；
     - 在公式内从 Normal 按 `i`/`a` 切入 Insert 态自动激活 `VisualMathWidget`；在 `\alp|ha`、`\begin{b|matrix}`、`$$|\n...\n$$`、`\n|$$` 处按 `i`/`A` 自动降级临时源码态，退出至 Normal 再移至常规停靠点按 `i` 可重新激活可视化；显式 `</>` 源码态跨 Normal/Insert 持久保持直至离开公式；
     - 可视化代理聚焦时按 `Escape`、`Ctrl+[`、空选区 `Ctrl+C` 静默归还 `contentDOM` 焦点、调用 Vim 退出插入态并卸载 Widget；非空选区时首次 `Escape` 先收起选区、`Mod+C` 保持复制。
   - 全量 45 个单测文件及工具链单测（`console.test.mjs`、`obs-debug.test.mjs`）100% 通过。
2. **静态门禁与部署**：
   - 运行 `node tools/gemini-console/call.mjs verify deploy=true`，确认 `typecheck`、`test`、`lint`（维持 2E/1W 基线零新增）、`build`（`main.js` 未内联外部依赖）全部通过并部署至 `TestObsidian`。
3. **真机 CDP 回归与 Vim 专项实测**：
   - 在默认关闭 Vim 下跑完 `smoke`、`editing-core`、`extreme-containers`、`visual-math` 全套 4 份回归剧本，确认非 Vim 用户零回归；
   - 在 `TestObsidian` 开启原生 `vimMode = true` 进行端到端真机实测：
     1. Normal 模式下用 `l/h/j/k/w/b` 自由穿梭行内 `$x + 1$` 与块级 `$$\ny + 2\n$$`，验证零焦点抢占、零误输入，`dd` / `u` / `x` / `r` / `v` 全部原生生效且行内悬浮预览正常显示；
     2. Normal 模式下移动至公式内按 `i`/`a`（及在正文中按 `i` 输入 `$` -> `a/b` -> `Tab`），验证所见即所得、智能输入、智能跳转、结构化删除正常生效；
     3. 在所见即所得代理内按 `Escape` 与 `Ctrl+[`（涵盖行内公式中部、首部、空公式 `$|$`、块级公式行首），验证焦点归还 `cm-content`、`--NORMAL--` 状态栏同步更新、光标精确回退、零死锁零报错；
     4. Normal 模式下停于 `\alp|ha` 按 `i` 验证临时源码编辑不跳位；
   - 恢复 `TestObsidian` `vimMode = false` 并执行 `clean` 清理沙盒，确保仓库与测试库零残留。

---

## 5. 回退方案

所有改动集中在 `src/editor/` 模态协调层，未变更任何持久化配置结构（`data.json` / `rules.json` / `trigger.json`）；如需回退，直接还原本次涉及文件并移除 `src/editor/vimMode.ts`、`tests/editor/vimMode.test.ts` 与 `PLAN_103.md` 即可。
