# PLAN 73 — 统一按键/文本输入管线、单行容器展平与双源命令词典重构

日期：2026-12-22

## 1. 需求与根因

针对用户反馈的 3 项真实使用问题（均指向底层抽象割裂而非孤立点位 Bug），做一次极简、零特例的结构化重构：

1. **安卓平板端外接键鼠 / IME 下手动确认键（`Tab` / `Space` 等）无反应**
   - **根因 A（桌面与平板通用）**：`src/main.ts` 中 `smartJump`（默认 `Tab`）注册在 `smartInput` 之前，`src/editor/visual/visualKeyboardController.ts` 同样先走 `smartJumps` 再走 `tryExecuteSmartInputKeydown`。光标在数学区内时，`Tab` 几乎总被智能跳转抢先消费，导致 `confirmKey: "Tab"` 的手动确认规则永远无法命中。
   - **根因 B（安卓 WebView / IME 通道割裂）**：`src/input/keybindUtils.ts` 遇 `event.key === "Unidentified"` 直接返回 `null` 未回退物理 `event.code`；`Space` 及字符类确认键在安卓输入法下常经 `inputHandler` / `compositionend`（`input.type.compose`）提交（甚至以整词带尾随空格形式上屏），而 `smartInput.ts` 与 `visualEditSession.ts` 的文本提交路径只跑 `evaluateAutoInput` 且硬编码 `text.length > 2` 截断，完全不处理字符类确认键与多字符 IME 提交。
2. **行内公式输入矩阵（如 `mb12`）自动插换行，把 `$...$` 扯断**
   - **根因**：`src/editor/smartInput.ts` 的 `dispatchInputAction` 仅对引用块/Callout 调用 `flattenMultilineInsertForBlockquote`，漏掉了同样禁止换行的**行内数学内容区（`$...$`）**与 **Markdown 表格行**。
3. **输入 `\displaystyle` 等命令后再输入 `int` 粘连为 `\displaystyleint`，不自动补空格导致自动替换失效**
   - **根因**：内置防打断规则 `js-cmd-space` 依赖 `src/input/commandCatalog.ts` 中的 `isKnownCommand` / `isCommandPrefix`，但 `EXTRA_MATH_COMMANDS` 为人工零散维护的小白名单，漏收 `\displaystyle` 及同族样式/间距/符号命令，且无法感知用户规则中自定义的宏命令。

## 2. 目标语义与方案

### 2.1 统一按键与文本提交调度管线（源码与可视化模式完全一致）
- **`src/input/keybindUtils.ts`**：
  - `keyboardEventToCombo` 在 `event.key === "Unidentified"` 时统一回退物理控制键 `event.code`（`Tab` / `Space` / `Enter` / `NumpadEnter` / `Escape` / `Backspace` / `Delete` / 方向键），无平台特判。
  - 新增纯函数 `textCharToConfirmKey(ch)`，将单个字符映射为规范确认键名（`" "` → `"Space"`、`"\n"`/`"\r"` → `"Enter"`、`"\t"` → `"Tab"`，其余走 `normalizeKeyCombo`）。
- **统一按键优先级（源码模式 + 可视化模式）**：
  - 优先级固定为：`SmartInput 快捷键/和弦` → `SmartInput 确认键（仅当前上下文真实命中规则时消费）` → `SmartJump` → `SmartBackspace`。
  - `src/editor/smartInput.ts` 拆分出 `createSmartInputKeydownExtension` 与 `createSmartInputTextExtension`（`createSmartInputExtension` 保持组合导出），`src/main.ts` 将 `SmartInput` 的 `keydown` 置于 `smartJump` / `smartBackspace` 之前，同时保留 `smartJump` / `smartBackspace` 的文本触发器在 `SmartInput` 文本提交之前。
  - `src/editor/visual/visualKeyboardController.ts` 的 `handleCollapsedTriggerKey` 调整为先调用 `tryExecuteSmartInputKeydown`，未命中再走 `smartJumps` → `smartBackspace` → 拦截剩余 `Tab`。
- **统一文本提交管线（承接 `auto` + 字符类 `confirm` + IME 整词上屏）**：
  - `src/editor/smartInput.ts` 将 `tryExecuteSmartInputAuto` 升级为 `tryExecuteSmartInputText`（同时提供无副作用求值函数 `resolveSmartInputText`），删除旧 `tryExecuteSmartInputAuto` 命名与 `text.length > 2` 硬截断：
    - 设待提交文本长度 $L$、替换长度 $R$：$R \ge L$ 时从文档前删 $R - L$；$R < L$ 时不删文档并保留未匹配前缀 `text.slice(0, L - R)`，光标平移 $L - R$。
    - 若提交文本末尾字符命中 `compiled.confirmRulesByKey`，先基于 `docBefore + text.slice(0, -1)` 评估 `evaluateConfirmKey`，命中则吞尾字符原子替换；否则再以 `docBefore + text.slice(0, -1)` 与尾字符评估 `evaluateAutoInput`。
  - CM6 侧增加 `EditorView.updateListener` 兜底：当安卓 WebView 绕过 `inputHandler` 直接通过 `input.type.compose` 提交且 `!view.composing` 时，基于 `update.startState` 复用 `resolveSmartInputText` 在微任务中完成原子替换（提交前校验 `view.state.doc === update.state.doc` 防竞态）。
  - 可视化模式 `src/editor/visual/visualEditSession.ts` 的 `commitTextInput` 仅在 `isPaste` 时跳过智能输入；非粘贴的普通输入与 IME `compositionend` 整词提交均统一进入 `tryExecuteSmartInputText`。

### 2.2 统一单行容器约束（行内公式 + 引用块/Callout + Markdown 表格行）
- **`src/editor/blockquoteContext.ts`**：
  - 将 `flattenMultilineInsertForBlockquote` 泛化重命名为 `flattenMultilineInsert`（同步清理旧名无残留）。
  - 新增 `isPosInMarkdownTable(state, pos)`：检查当前行（剥离引用前缀后）含 `|` 且所在连续非空行块内存在 GFM 表格分隔行（如 `| --- |` / `--- | ---`），避免对正文 `$|x|$` 误判。
- **`src/editor/smartInput.ts`**：
  - `dispatchInputAction` 统一经 `mustStaySingleLine(state, from, to, analyzed)` 判定：若编辑区间严格落在行内数学内容区（`analyzed && !analyzed.region.isBlock && from >= contentFrom && to <= contentTo`）、引用块/Callout 内、或 Markdown 表格行内，则统一调用 `flattenMultilineInsert` 压平为单行并精确映射光标。
  - 空 `$|$` 升级 `$$\n\n$$` 的替换区间跨越外层 `$` 定界符（`from < contentFrom`），自然不受行内内容区约束，零特判。

### 2.3 双源命令词典（完整标准词表 + 规则自动反哺）
- **`src/input/commandCatalog.ts`**：
  - 将冗长的 `EXTRA_MATH_COMMANDS` 重构为按语义分组的紧凑空格分隔词表，完整覆盖 MathJax/AMS 标准数学命令（含 `\displaystyle` / `\textstyle` / `\scriptstyle` / `\scriptscriptstyle` 等样式声明、间距、长箭头、微积分/序关系/集合/杂项符号）。
  - 导出 `createCommandLookup(extraCommands?)` 与 `extractLatexCommands(text)`，支持在静态词表基础上叠加额外命令与前缀集合。
- **`src/input/ruleCompiler.ts` & `src/input/ruleEngine.ts`**：
  - `compileRules` 在编译阶段自动从已启用 `text` / `regex` 规则的 `replacement` 中提取所有 `\\[a-zA-Z]+` 命令，合并生成当前规则集的动态 `helpers`（`isKnownCommand` / `isCommandPrefix` / `expandTemplate`）挂在 `CompiledRuleSet` 上。
  - `ruleEngine.ts` 求值时使用 `compiledSet.helpers`（当存在扩展命令时），使 `js-cmd-space` 自动识别所有官方与用户自定义宏命令，无需修改用户本地 `rules.json`。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_071~080/PLAN_073.md`
  - `tests/editor/smartInputPipeline.test.ts`（覆盖 `Tab`/`Space` 确认键与 `smartJump` 优先级、IME 整词带空格提交、行内公式/Markdown 表格/引用块单行展平与 `$|$` 升级豁免）
- **修改**：
  - `src/input/keybindUtils.ts`（`Unidentified` 回退 `event.code`、`textCharToConfirmKey`）
  - `src/input/commandCatalog.ts`（紧凑完整标准词表、`createCommandLookup`、`extractLatexCommands`）
  - `src/input/ruleCompiler.ts`（编译期提取规则命令并构建 `CompiledRuleSet.helpers`）
  - `src/input/ruleEngine.ts`（求值时注入 `compiledSet.helpers`）
  - `src/editor/blockquoteContext.ts`（`flattenMultilineInsert` 重命名 + `isPosInMarkdownTable`）
  - `src/editor/smartInput.ts`（统一文本提交管线、代数切片、IME `input.type.compose` 兜底、单行容器约束、`keydown`/`text` 扩展拆分）
  - `src/editor/visual/visualKeyboardController.ts`（`SmartInput` 优先于 `SmartJump`）
  - `src/editor/visual/visualEditSession.ts`（移除非粘贴 `text.length > 2` 截断、接入 `tryExecuteSmartInputText`）
  - `src/main.ts`（按统一优先级注册 `SmartInput` keydown / `SmartJump` / `SmartBackspace` / `SmartInput` text）
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` 递增至 `160`）
  - `tests/editor/calloutCompat.test.ts`（同步 `flattenMultilineInsert` 命名）
  - `tests/editor/visualEditSession.test.ts`（补充可视化模式 `Tab` 确认键优先于跳转及 IME 整词带空格提交测试）
  - `tests/input/keybindUtils.test.ts`（补充 `Unidentified` + `code` 回退与 `textCharToConfirmKey` 测试）
  - `tests/input/ruleEngine.test.ts` & `tests/input/defaultRules.test.ts`（补充 `\displaystyle` + `int` 链式补空格替换与自定义宏规则反哺测试）
- **删除**：无独立文件删除（清理 `tryExecuteSmartInputAuto` 与 `flattenMultilineInsertForBlockquote` 旧符号）。

## 4. 验证方式

1. 通过 `node tools/gemini-console/call.mjs verify` 完成全量 `typecheck`、`test`、`lint`（零新增告警）与 `build`。
2. 确认新增与既有单元测试全绿，覆盖三大核心场景及边界回归（`$|$` 升级、中文/普通正文 `|` 不误判表格、`\sin` + `h` 不误插空格）。
3. 视 `TestObsidian` 运行状态，通过 `obs_status` / `obs_reload` / `obs_run` 执行真机冒烟验证，确认控制台零报错且不残留临时文件。

## 5. 回退方案

- 所有改动集中于 `src/input/`、`src/editor/`、`src/main.ts` 与对应单测，未改动持久化数据格式（`rules.json` / `data.json`）。若出现回归，可直接 `git revert` 本次提交完整回退，零数据迁移影响。
