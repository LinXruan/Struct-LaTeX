# PLAN 79 — 统一声明式 Raw Slot 模型与所见即所得同步回退架构（修复 Issue #3）

日期：2026-12-22

## 1. 需求与根因

- **来源**：GitHub Issue #3（`光标会被挤出公式块`）。在包含 `\hspace{2em}` 的 `align` 块级公式中，开启所见即所得（`visualMathEnabled`）后每次输入字符或回车，内容虽被写入公式，但公式块立即收起、光标被甩到 `$$` 后的空行。
- **两层深层根因**（均为抽象割裂而非单点偶发 Bug）：
  1. **缺少统一的声明式 `raw` 槽位语义**：
     - `src/parser/commandTable.ts` 仅支持末尾 `textMode?: boolean`，未表达非数学原始参数（尺寸、颜色名、CSS、类名、ID、URL、标签引用、Unicode 码位等）。
     - `src/visual/visualTreeModel.ts` 用单条特例集合 `RAW_FIRST_SLOT_COMMANDS = new Set(["\\textcolor"])` + `isColorSwitchBracket()` 打补丁，且 `renderTexBuilder` / `caretModel` / `bracelessNormalizer` / `selectionModel` / `selectionOps` 5 处各自重复 `const skipFirst = isRawFirstSlotCommand(obj); if (skipFirst && s === 0) ...`。
     - 真机 MathJax 4 全量探测证实，不仅 `\hspace{2em}` 会抛 `mjx-merror`（`Missing dimension or its units for \hspace`），`\kern`、`\rule`、`\bbox[...]`、`\unicode` 也会报错，`\textcolor` / `\colorbox` / `\fcolorbox` / `\style` / `\href` / `\smash[t]` 更会在无报错的情况下静默丢失样式或损坏属性；同时 `bracelessNormalizer` 仅跳过 `\textcolor` 首槽，可能破坏其它 raw 槽中的 `_` / `^`。
  2. **所见即所得回退机制与临时源码模式双轨割裂（且生命周期倒置）**：
     - `src/editor/visual/visualMathField.ts` 在未知 MathJax 是否可渲染的情况下，同步挂载 `Decoration.replace({ widget, block: true })` 抢走 DOM 与焦点；`VisualWidgetSession.renderMath()` 渲染出 `mjx-merror` 后才在微任务中异步调用 `triggerFallback(blockKey)` 拆 widget 并调 `view.focus()`，导致 CM6 `measure()` / `forceFlush()` 读取到失效 DOM 选区并将光标甩出公式块（如 `\hspace{2e}` 后续键入直接落到 `$$` 外污染笔记）。
     - `failedBlockKey = "${blockFrom}:${blockTo}:${source}"` 将源码正文编入 key，导致每次敲键回退标记立即失效、逐键重挂载 → 再报错 → 再把光标踢出公式块；与已有的 `sourceRange`（临时源码模式）完全重复且行为更差。

## 2. 目标语义与方案

### 2.1 Parser 单一真相来源：声明式 `SlotMode` 与 `Slot.raw`
- `src/parser/commandTable.ts`：
  - 定义 `export type SlotMode = "math" | "text" | "raw";`，将 `CommandSignature` 的 `textMode?: boolean` 升级为 `optionalMode?: SlotMode` 与 `slotModes?: readonly SlotMode[]`。
  - 统一声明标准原始参数命令（均经真实 Obsidian MathJax 4 验证）：
    - 颜色：`\textcolor`、`\colorbox`、`\fcolorbox`、`\color`（均含可选颜色模型 `[...]` 为 `raw`）
    - 尺寸/间距/盒模型：`\hspace`、`\vspace`、`\rule`、`\raisebox`、`\smash`（可选 `[t/b]` 为 `raw`；刻意不收无花括号 TeX 原语 `\kern`，避免 `a \kern 2pt b` 被误判为残缺命令）
    - 样式/HTML/扩展：`\class`、`\style`、`\cssId`、`\bbox`（可选 `[...]` 为 `raw`）、`\href`、`\enclose`、`\unicode`、`\require`
    - 引用/标签：`\label`、`\ref`、`\eqref`
    - 文本槽（由旧 `textMode: true` 迁移）：`\text`、`\textrm`、`\textbf`、`\textit`、`\mbox`
  - 副作用收益：`isIncompleteCommandWord` 自动识别上述命令，未写完的裸 `\hspace` 等直接安全显示为字面量而不触发 MathJax 报错。
- `src/parser/types.ts`：`Slot` 新增可选字段 `raw?: boolean`（保留 `textMode?: boolean` 以维持现有规则引擎与单测契约，仅在 `raw` 为真时写入）。
- `src/parser/bracketBuilders.ts`：按 `sig.optionalMode` / `sig.slotModes` 统一产出 `Slot.textMode` / `Slot.raw`；对 `textMode || raw` 保留槽内前导空白（`preserveLeadingSpace`），使 raw 参数切片严格保持原文。
- `src/parser/matcher.ts`：Pass-2 歧义竖线扫描复用 `COMMAND_SIGNATURES` 的 `optionalMode` / `slotModes`，跳过 `text`/`raw` 槽内的 `|` / `∥` 配对，同时继续扫描其后的 `math` 槽（如 `\textcolor{red}{|x|}` 正常配对、`\href{https://a.com/x|y}{z}` 不误判奇偶竖线）。
- `src/parser/autoDelimResolver.ts`：跳过 `slot.raw` 槽位，避免误伸缩 URL/CSS 内的括号。

### 2.2 Visual 层删除特例，统一消费 `slot.raw`
- `src/visual/visualTreeModel.ts`：删除 `RAW_FIRST_SLOT_COMMANDS` 与 `isRawFirstSlotCommand()`（`isColorSwitchBracket` 仅保留给 `isInvisibleModifier` 以维持 `\color{red}` 不受 `\class` 作用域截断）。
- `src/visual/renderTexBuilder.ts`、`src/visual/caretModel.ts`、`src/visual/bracelessNormalizer.ts`、`src/visual/selectionModel.ts`、`src/visual/selectionOps.ts`：全部删除 `isRawFirstSlotCommand` 与 `bracelessNormalizer` 中的 `isColorSwitchBracket` 特判，统一改为 `if (slot.raw) ...`（`bracelessNormalizer` 统一 `slot.textMode || slot.raw`）。
- 效果：`\hspace{2em}` 在可视化模式下渲染为单一原子对象 `\class{mjx-sl-o mjx-sl-id-N}{\hspace{2em}}`，所有含 raw 参数的命令与 MathJax 原生渲染语义 100% 一致。

### 2.3 Visual 编辑器层：合并 `failedBlockKey` 至 `sourceRange` + 同步 MathJax 预检
- `src/editor/mathJaxCache.ts`：
  - 缓存条目升级为 `{ node: HTMLElement; hasError: boolean; flushed: boolean }`（直接保存新建的游离 `rendered` 节点，仅读取侧按需克隆；检测 `mjx-merror` 一次并复用，保证 `renderMath` 对同一 TeX 只执行一次，避免 `\label` 重复注册问题）。
  - 抽出内部 `getOrRenderTexEntry(tex, display)`，导出 `canRenderMathJaxTex(tex, display)` 供同步预检；`renderTexToElement` 复用同一缓存条目并保留 `cached` / `flushed` 语义确保 `flushFinishRenderMath()` 不被跳过，同时返回 `hasError` 字段。
- `src/editor/visual/visualMathInteractions.ts` & `src/editor/visual/visualMathField.ts`：
  - **彻底删除** `visualMathFallbackEffect`、`failedBlockKey`、`triggerFallback` 与 `blockKey`。
  - 抽取统一守门函数 `resolveVisualRenderTex(tree, display)`（一次校验 `buildAnnotatedRenderTex` 与 `isMathJaxLoaded() && canRenderMathJaxTex`），由 `computeVisualFieldValue`、`enterVisualRegionAtBoundary`、`interceptMathPointer` 三处共用：
    - 不可渲染公式在点击/方向键入口即直接放行给 Obsidian 原生编辑（不劫持 `mousedown`、不产生异常非空选区、不提前执行 `planBracelessScriptNormalization` 改写源码、不泄露 `wantsFocus`）；
    - `computeVisualFieldValue` 同步返回 `{ ...EMPTY_FIELD_VALUE, sourceRange: { from: region.blockFrom, to: region.blockTo } }`——零 widget 挂载、零焦点抢夺、零闪烁、逐键编辑期间 `sourceRange` 随文档映射稳定保持在源码模式，光标永不被挤出；离开公式后自动释放 `sourceRange`，再次进入重新尝试可视化渲染。
  - `buildPassiveBoundaryFieldValue()` 同样用 `canRenderMathJaxTex(tex, region.isBlock)` 守卫，避免把有效公式替换成报错组件。
- `src/editor/visual/visualMathWidget.ts`：移除 `triggerFallback` 与 `blockKey`。
- `src/editor/visual/visualWidgetSession.ts`：仅保留冷启动（`!isMathJaxLoaded()`）异步完成后的统一兜底——命中 `!res.ok || res.hasError || mjx-merror` 时在微任务中先校验 `!this.destroyed`，再调用 `runtime.enterSourceMode(this.view, this.data.region)`（复用同一 `sourceRange` 机制）。

### 2.4 测试、真机回归与版本
- 扩展 `tests/visual/renderTexBuilder.test.ts` 与 `tests/parser/autoDelimResolver.test.ts`（或相关 parser 单测）覆盖 `\hspace` / `\fcolorbox` / `\bbox` / `\href` / `\unicode` / `\smash` / `\rule` / `bracelessNormalizer` 保护 / `matcher` 跳过 raw 槽内竖线与 Issue #3 完整 `align` 公式。
- 在 `tools/obs-debug/scenarios/visual-math.json` 新增 Issue #3 完整 `\begin{align}...\xRightarrow{ \hspace{2em} }...\end{align}` 可视化编辑回归与不可渲染公式（如 `\hspace{2e}` / `\bbox[bad]{x}`）连续输入不挤出光标回归。
- `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增至 `"166"`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_071~080/PLAN_079.md`：本计划文档。

### 修改
- `src/parser/types.ts`：`Slot` 新增 `raw?: boolean`。
- `src/parser/commandTable.ts`：`CommandSignature` 统一为 `optionalMode` / `slotModes` 并补齐标准 raw 参数命令。
- `src/parser/bracketBuilders.ts`：按 `SlotMode` 生成 `textMode` / `raw` 并为 raw 槽保留前导空白。
- `src/parser/matcher.ts`：歧义竖线扫描复用 `CommandSignature` 跳过 `text`/`raw` 槽。
- `src/parser/autoDelimResolver.ts`：跳过 `slot.raw` 槽位。
- `src/visual/visualTreeModel.ts`：删除 `RAW_FIRST_SLOT_COMMANDS` 与 `isRawFirstSlotCommand`。
- `src/visual/renderTexBuilder.ts`、`src/visual/caretModel.ts`、`src/visual/bracelessNormalizer.ts`、`src/visual/selectionModel.ts`、`src/visual/selectionOps.ts`：统一改用 `slot.raw`。
- `src/editor/mathJaxCache.ts`：缓存 `{ node, hasError, flushed }`，导出 `canRenderMathJaxTex`，`renderTexToElement` 返回 `hasError`。
- `src/editor/visual/visualMathField.ts`：删除 `visualMathFallbackEffect` / `failedBlockKey` / `triggerFallback`，接入 `resolveVisualRenderTex` 与统一 `sourceRange` 回退。
- `src/editor/visual/visualMathInteractions.ts`：新增并共用 `resolveVisualRenderTex` 守门函数，点击/方向键入口不再误拦不可渲染公式。
- `src/editor/visual/visualMathWidget.ts`：删除 `triggerFallback` 与 `blockKey`。
- `src/editor/visual/visualWidgetSession.ts`：异步冷启动出错改走 `enterSourceMode`（带 `!this.destroyed` 守卫）。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"165"` → `"166"`。
- `tests/visual/renderTexBuilder.test.ts`、`tests/visual/caretModel.test.ts`、`tests/parser/autoDelimResolver.test.ts`：补充回归单测。
- `tools/obs-debug/scenarios/visual-math.json`：补充 Issue #3 与不可渲染公式回退光标稳定真机剧本。

### 删除
- 无独立文件删除（彻底删除 `RAW_FIRST_SLOT_COMMANDS`、`isRawFirstSlotCommand`、`visualMathFallbackEffect`、`failedBlockKey`、`triggerFallback`、`blockKey` 等旧符号与分支）。

## 4. 验证方式

1. 全库搜索确认 `RAW_FIRST_SLOT_COMMANDS`、`isRawFirstSlotCommand`、`failedBlockKey`、`visualMathFallbackEffect`、`triggerFallback` 零残留。
2. `node tools/gemini-console/call.mjs verify deploy=true` 全绿（`typecheck` / `test` / `lint` 基线零新增 / `build` / 部署至 `TestObsidian`）。
3. 真机 CDP 实测：
   - Issue #3 原始公式在 `visualMathEnabled: true` 下直接可视化编辑、输入 `ab` / `Enter`、点击 `</>` 切源码均零报错且光标不跳出。
   - 主动构造真 MathJax 错误（`\hspace{2e}`、`\bbox[bad]{x}`）验证首次进入与编辑途中均平滑落入 `sourceRange` 且光标绝不跳出 `$$`。
   - 执行 `node tools/obs-debug/cli.mjs run --all` 确认全部真机回归剧本全绿且控制台零报错，完成后执行 `clean`。

## 5. 回退方案

- 本次重构未改变持久化配置格式，全部改动集中于 `src/parser/`、`src/visual/`、`src/editor/visual/`、`src/editor/mathJaxCache.ts` 与测试/剧本文件；若出现异常可直接 `git revert` 本次提交完整回退。
