# PLAN 37 — 所见即所得无花括号上下标标准化、复用单实体跳转、环境空单元格占位框与层级光标缩放

日期：2026-12-13

## 1. 需求与根因

1. **左方向键在无花括号上下标（如 `x_1`、`^T`）处卡死**：
   - 所见即所得的默认左右方向键此前没有复用 `src/parser/jumpResolver.ts` 的智能光标跳转，而是另行维护了 `CaretStop[]` + `stepCaretStop`；
   - 为了支持进入无花括号上下标（`x_1`），`caretModel.ts` 为其生成了同偏移量停靠点 `(3, assoc: -1)` 与 `(3, assoc: 1)`；
   - 派发光标时误将 `EditorSelection.cursor(pos, assoc)`（返回 `SelectionRange` 而非 `EditorSelection` 实例）直接传给 `view.dispatch({ selection })`，导致 `@codemirror/state` 静默降级为 `EditorSelection.single(anchor, head)` 并丢弃 `assoc: -1`（重置为 `0`），按下 `ArrowLeft` 时不断在 `(3, 1) -> (3, -1)` 原地死循环。
2. **架构收敛需求（`133_pl_37` 已落地）**：
   - 去掉专门迁就无花括号上下标的虚拟槽、`assoc` 状态与输入时升级补丁；
   - 在所见即所得模式下直接将无花括号单 Token 上下标标准化为带花括号的标准结构，默认 `ArrowLeft` / `ArrowRight` 完全复用 `resolveStructuralJump(..., "leftSingle" / "rightSingle")`。
3. **`cases` / 矩阵等环境空单元格缺少待输入虚线方块（`134_pl_37` 补齐）**：
   - `renderSlotBody` 此前仅在整槽 `children.length === 0` 时渲染占位框；一旦环境内存在 `&` 或 `\\` 分隔符（如 `mb22` 空矩阵、对角矩阵模板、`cases` 按 `Enter` 换行后的空行），各空单元格没有占位框，且 `caretModel` 缺少锚点导致光标退化回公式中心。
4. **角标、行内分式等缩放区域光标未随层级缩小（`134_pl_37` 优化）**：
   - MathJax 4 CHTML 已通过 `[size="s"]`（70.7%）/`[size="ss"]`（50%）在 DOM 中给出各层级真实缩放字号，但 `geometryMap.ts` 的 `ensureReadableHeight` 使用最外层全局 `baseFontPx * 1.0` 作为硬下限，强行把所有角标、行内分式和嵌套小标的光标拉回主行高度。

---

## 2. 目标语义与方案

1. **无花括号上下标纯标准化规划（`src/visual/caretModel.ts`）**：
   - 新增 `planBracelessScriptNormalization(tree, relPos)`：按先序递归遍历 `tree` 的非文本槽、非原始参数槽（跳过 `\text{...}` 与 `\textcolor` 等首槽），收集所有安全的无花括号单 Token 上下标 `WordObject`（排除裸 `\`、危险裸字符及缺参前缀命令，避免 `x_\` 误写成 `x_{\}`），生成非重叠替换编辑列表与精确映射后的光标偏移 `mappedRelPos`（边界前留在外、内部落进 `{...}` 内、边界后落在 `}` 外）。
   - 删除 `VirtualScriptInfo`、`BracelessUpgradeEdit`、`CaretStop.assoc`、`CaretStop.virtualScript`、`stepCaretStop` 与 `planBracelessScriptUpgrade`；简化 `findCaretStopIndex(stops, relPos)`。
   - 保留 `parseBracelessScript` 与共享安全判定 `isSafeSingleScriptBody` 供标准化规划与 `renderTexBuilder.ts` 安全兜底渲染（如被动预览校验或刚执行 `undo` 后的瞬态渲染）复用。
2. **默认 `←`/`→` 完全复用智能光标单实体跳转（`src/editor/visual/visualInputBridge.ts`）**：
   - `ArrowLeft` / `ArrowRight` 直接调用 `analyzeMathRegion`（缓存）+ `resolveStructuralJump(tree, relPos, jumpSegments, "leftSingle" / "rightSingle")`；
   - 返回目标偏移时纯移动光标，返回 `null` 时调用 `exitMathHorizontally` 纯移出公式（不补空格/换行）；
   - 删除 `handleVisualTextInput` 中的两处虚拟槽升级分支与 `handleVisualKeydown` 中的 `assoc === -1` Tab 逃逸特判；
   - 粘贴文本进入非文本/非原始槽时，内联标准化粘贴文本中的无花括号上下标，保证一次原子粘贴事务可被 `Ctrl+Z` 完整撤销且无残留。
3. **所见即所得自动标准化触发时机（`src/editor/visual/visualMathField.ts`）**：
   - **进入公式时同步标准化**：在 `enterRegionAtBoundary`（公式边缘 `←`/`→` 进入、点击已渲染公式进入）中若检测到无花括号上下标，在同一进入事务内完成标准化替换并带 `Transaction.addToHistory.of(false)`（不污染撤销栈）；
   - **其余路径兜底标准化**：在 `ViewPlugin.update`（及初始挂载）中，当视觉模式激活、非 `readOnly`、非 IME 合成态且非 `undo`/`redo` 事务时，若检测到无花括号上下标，通过微任务合并派发标准化；纯选区进入（`!update.docChanged`）使用 `Transaction.addToHistory.of(false)`，文档编辑引入（`update.docChanged`）走常规 `input.type` 与本次编辑合并入栈，保证 `Ctrl+Z` 不冲突、无残留。
4. **清理无用 `assoc` 派发与递增内部版本**：
   - `visualMathWidget.ts`、`visualMathField.ts`、`visualInputBridge.ts` 全部改为标准 `{ anchor }` 选区派发；
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 在 `133` 基础上继续迭代至 `"134"`。
5. **环境空单元格虚线占位框（`src/visual/caretModel.ts`、`src/visual/renderTexBuilder.ts`）**：
   - 新增共享纯函数 `splitEnvCells(objects, slotBodyFrom)`，按 `isEnvSeparator`（`&`、`\\`、`\\ =&`）将环境槽内子节点划分为逻辑单元格，识别空单元格并排除仅含 `\hline`/`\hdashline` 的尾行；
   - `renderTexBuilder.ts` 为每个空单元格注入 `\class{mjx-sl-ph mjx-sl-ph-<slotKey>-c<i>}{\phantom{x}}`；`caretModel.ts` 为每个空单元格生成对应 `placeholderMarker` 停靠点，并赋予独立单元格 `slotKey`（`${slotKey}-c${i}`）支持 `Home`/`End` 格内跳转，与 `resolveStructuralJump`、`↑`/`↓` 几何换行及点击命中无缝对齐。
6. **基于 MathJax 真实局部字号的光标层级缩放（`src/editor/visual/geometryMap.ts`、`visualMathWidget.ts`、`styles.css`）**：
   - `measureVisualGeometry` 读取每个标注 DOM 元素的真实 `getComputedStyle(el).fontSize` 存入 `RelativeRect.fontPx`（并以 `mjx-container` 计算字号为 `baseFontPx`）；
   - `ensureReadableHeight` 改以锚点自身 `localFontPx` 计算保底高度 `Math.max(6, localFontPx)` 与邻近高度采纳上限 `localFontPx * 1.6`，保留高大结构自动拉高，同时让一级角标/行内分式自动缩至 ~70.7%、二级嵌套缩至 ~50%、空占位框光标严格贴合虚线框；
   - 同步输出 `--sl-caret-w`（小字号层级微缩至 `1.2px`，主行 `1.5px`）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_037.md`：本计划文档。
- `src/visual/bracelessNormalizer.ts`：无花括号上下标识别、安全校验、纯标准化规划与文本槽判定（拆分出独立模块控制单文件规模 ≤300 行）。
- `tests/visual/geometryMap.test.ts`：角标、行内/嵌套分式、空占位框与高大结构的光标高度/宽度层级缩放单测。

### 修改
- `src/visual/caretModel.ts`：移除虚拟槽/`assoc`/`stepCaretStop`/`planBracelessScriptUpgrade`，复用 `bracelessNormalizer.ts`；新增共享 `splitEnvCells` 为环境空单元格生成占位停靠点。
- `src/visual/renderTexBuilder.ts`：复用 `bracelessNormalizer.ts` 安全判定；环境槽按 `splitEnvCells` 为空单元格注入虚线占位框。
- `src/editor/visual/geometryMap.ts`：按标注元素真实 `localFontPx` 计算光标高度与宽度，实现角标/分式多级自动伸缩。
- `src/editor/visual/visualInputBridge.ts`：默认 `←`/`→` 完全复用 `resolveStructuralJump`（`leftSingle` / `rightSingle`），移除虚拟槽升级/Tab 特判，粘贴内联标准化。
- `src/editor/visual/visualMathField.ts`：进入公式同步标准化 + `ViewPlugin` 非历史导航兜底标准化，清理 `assoc`。
- `src/editor/visual/visualMathWidget.ts`：清理派发光标时的 `assoc` 参数；同步设置 `--sl-caret-w`。
- `styles.css`：`.sl-visual-caret` 宽度接入 `--sl-caret-w`（默认 `1.5px`）。
- `tests/visual/caretModel.test.ts`、`tests/visual/renderTexBuilder.test.ts`：补充标准化、空单元格占位框、`\hline` 保护等单测。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"134"`。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、变更文件 `eslint`、`npm run build` 全部通过，确认产物 `main.js` 未内联外部依赖，全库搜索无 `virtualScript` / `stepCaretStop` / `planBracelessScriptUpgrade` 残留。
2. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex` 并在真实 Obsidian 中实测：
   - 控制台零报错；
   - 进入含 `$x_1$`、`$[x_1^{(k)}, x_2^{(k)}, x_3^{(k)}]^T$`、`$x_\alpha$` 的公式后自动标准化为 `x_{1}`、`^{T}`、`x_{\alpha}`，且不污染撤销栈；
   - 按 `←`/`→` 穿过任意上下标、分式、括号及空槽均流畅进出，绝不卡死；
   - 粘贴 `x_1 + y^2` 后按 `Ctrl+Z` 一步完整撤销无残留，连续 `Ctrl+Z` 不被自动标准化打断；
   - `\text{a_b}` 内下划线与未写完的 `x_\` 不会被误改写。

---

## 5. 回退方案

- 本次仅重构所见即所得视觉层光标移动与无花括号上下标标准化逻辑，不改动 `src/parser/*` 核心解析与持久化设置格式；如需回退，直接 `git checkout` 涉及文件并重新构建即可。
