# PLAN 118 — 控制词词法边界防粘连统一与多跳点会话语义收敛（`pl_107` + `pl_110` 审计修复）

日期：2027-01-01

## 1. 需求与根因

- 审计基线 `d8373c0` 对 `pl_107`（控制词-字母词法边界防粘连）与 `pl_110`（智能输入多光标跳转点与瞬时会话层）复核出 **21 项缺陷**（`pl_107` 9 项：`BUG-16`～`19`、`BUG-38`～`39`、`BUG-66`～`67`、`BUG-87`；`pl_110` 12 项：`BUG-08`、`BUG-29`～`31`、`BUG-52`～`54`、`BUG-75`～`76`、`BUG-96`～`98`）。
- **核心根因**：
  1. **词法接缝与非数学槽位逻辑四处分裂**：`deleteResolver`、`bracelessNormalizer`、`contextBuilder`、`visualEditSession` 各自维护一套非数学槽位或边界补空判断，导致：左接缝误复用 `isExcludedInCommand` 漏补 `scope: "any"` 规则空格（`BUG-16`）、可视化非粘贴多字符提交漏保护（`BUG-17`）、未闭合 `\text{`/`\href{` 在 3 条路径漏检（`BUG-18`）、可视化 `deleteBackwardFallback` 与空串替换短路产生 `\sumx`（`BUG-19`、`BUG-87`）、触发器删除漏切 `resolveStructuralDeleteEdit` 且 `insert.length > 0` 跳过防粘连（`BUG-38`、`BUG-66`）、多行公式 `%` 注释被误补空格（`BUG-39`）、多字符 IME/短语提交绕过 `js-cmd-space` 或错位插空（`BUG-67`）。
  2. **多跳点会话边界与合并语义存在漏网**：
     - 嵌套合并未按事务前光标裁剪已越过的前向站、篡改 `outerTail` 的 `expectForward` 且遗留重复站点（`BUG-08`）；
     - 包围盒盲用 `-1/+1` 扩张映射吞并边界外新模板，且逆序模板到达 `scopeTo` 未清会话（`BUG-29`、`BUG-97`）；单事务整体覆写 `[scopeFrom, scopeTo]` 时边界站逃逸 `TrackDel`（`BUG-75`）；
     - `tryDispatchTriggerJump` 与 `tryConsumeTabstop` 过早独立派发清理事务或产生双 `dispatch`（`BUG-30`、`BUG-98`）；
     - VisualMath 对 `\textcolor`/`\href`/`\label` 等 `raw` 槽位跳点做最近邻吸附导致跳过或错位（`BUG-31`）；
     - 未拦截 `select.undo`/`select.redo` 及点击被动可视化组件/`</>` 按钮（`BUG-52`、`BUG-76`）；另有右接缝后置跳点偏移（`BUG-53`）、`dialectConverter` 早退去重（`BUG-54`）及空 `trigger` 正则预览偏差（`BUG-96`）。

## 2. 目标语义与方案

### 2.1 统一词法接缝与非数学作用域原语（新增纯解析模块 `src/parser/lexicalSeam.ts`，零 DOM 依赖）
- 收敛 4 处重复实现为单一纯模块：
  - `getEnclosingSlotMode`、`isPosInClosedNonMathSlot`、`isPosInRawSlot`、`isPosInNonMathScope`（闭合非数学槽 **或** `isInsideUnclosedNonMathScope`，一次修复 `BUG-18` 全部 3 路径及 `BUG-31` 的 raw 槽识别）；
  - `isEndingInMathComment`（无 `%` 时 O(1) 短路，有 `%` 时走 `tokenizeMath` 精准识别注释尾并豁免 `\%` 与 `\text{100%}`，`BUG-39`）；
  - `extractTrailingControlWord`（抽至 `tokenizer.ts`）、`extractLeadingAsciiLetters`、`applyControlWordSeamSpacing`（无 `insert.length === 0` 短路，`BUG-87`、`BUG-66`；右接缝补空同步偏移处于 `endBeforeSpace` 的 `nextCursorOffsets`，`BUG-53`）。
- 接入各调用点：
  - `ruleEngine.ts`：左接缝改为 `rule.guards?.excludeInCommand !== false && !slicesBackslashToken(ctx.before, matchStart)`（强制项，避免破坏 `rx-chain-leftrightarrow` 类规则，`BUG-16`）；
  - `triggerEngine.ts` 与 `smartBackspace.ts`：切换 `resolveStructuralDeleteEdit` 并对 `unmatchedPrefix > 0` 接入 `applyControlWordSeamSpacing`（同步 `anchor`，`BUG-38`、`BUG-66`）；
  - `smartInput.ts`：仅在 `extraBefore.length > 0`（多码点 IME/短语提交）时校验原始 `before` 末尾已知控制词与首字母前缀，前置空格并同步偏移（单字符键入零影响，`BUG-67`）；
  - `visualEditSession.ts`：删除私有 `applyMathBoundarySpacing`，统一复用 `applyControlWordSeamSpacing`（非粘贴仅对多字符或含 `\` 启用，绝不对单字母盲补，`BUG-17`、`BUG-87`）；`deleteBackwardFallback` 接入 `resolveDeleteBoundarySeparator`（空格删退升级结构化删除或阻断，非空格单字符替换为 `" "`，`BUG-19`）。

### 2.2 多跳点会话模型拆解与单事务收口（新增 `src/editor/tabstopModel.ts`，与 `tabstopField.ts` 均 ≤180 行）
1. **严格包围盒与全覆写清理（`BUG-29`、`BUG-75`、`BUG-97`）**：
   - `TabstopSession` 记录 `allowLeftEdge`/`allowRightEdge`；单条变更覆盖 `[scopeFrom, scopeTo]` 时直接清空会话（`BUG-75`）；
   - `mapSessionThroughChanges` 仅对跨越边界的替换/删除（如 `autoDelim`）或显式允许边界扩张，纯边界外插入绝不吞并新模板（`BUG-29`）；光标落至不允许的边界（如 `bfr` 用 `Shift+Tab` 到 `scopeTo`）即时清除会话（`BUG-97`）。
2. **嵌套合并前向裁剪与去重（`BUG-08`）**：合并前按事务前光标 `tr.startState.selection.main.head` 裁剪已越过的前向站，原样保留 `outerTail` 的 `expectForward` 并去除拼接处连续重复 `pos`。
3. **VisualMath `raw` 槽位切源码移交（`BUG-31`）**：将 `VisualSourceRange` 与 `enterVisualSourceModeEffect` 上移至零内部依赖的 `src/editor/editorRefresh.ts`（原路径 re-export，零循环依赖）；`alignVisualTabstopTarget` 遇 `isPosInRawSlot` 或非精确停靠点时直接返回精确偏移 + `enterSourceRange`，切入临时源码态同时保留后续跳点；`VisualKeyboardController` 同步归还焦点。
4. **单事务收口、撤销/点击清理与小修（`BUG-30`、`BUG-52`、`BUG-54`、`BUG-76`、`BUG-96`、`BUG-98`）**：
   - 以纯函数 `planTabstopConsume` 替代会提前 `dispatch` 的 `tryConsumeTabstop`，在 `executeSmartJump` 与 `tryDispatchTriggerJump` 中将 `clearTabstopsEffect` 合入确认成功的单步跳转事务（无双 `dispatch`，回退失败零副作用）；
   - `tabstopModel` 拦截 `select.undo`/`select.redo`（`BUG-52`）；点击被动数学组件、待定点击消费与 `enterSourceMode` 补 `clearTabstopsEffect`（键盘箭头进入保持不变，`BUG-76`）；
   - `dialectConverter` 早退分支复用 `dedupeMappedOffsets`（`BUG-54`）；`previewEvaluator` 对 `rule.trigger.length === 0` 走 `expandTemplate` 与运行时对齐（`BUG-96`）。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_118.md`
- `src/parser/lexicalSeam.ts`
- `src/editor/tabstopModel.ts`

### 修改
- 解析与输入：`src/parser/tokenizer.ts`、`src/parser/deleteResolver.ts`、`src/input/contextBuilder.ts`、`src/input/ruleEngine.ts`、`src/input/triggerEngine.ts`、`src/input/dialectConverter.ts`、`src/input/previewEvaluator.ts`、`src/visual/bracelessNormalizer.ts`
- 编辑器与可视化：`src/editor/editorRefresh.ts`、`src/editor/tabstopField.ts`、`src/editor/smartJump.ts`、`src/editor/smartInput.ts`、`src/editor/smartBackspace.ts`、`src/editor/visual/visualEditSession.ts`、`src/editor/visual/visualKeyboardController.ts`、`src/editor/visual/visualBoundaryEntry.ts`、`src/editor/visual/visualMathInteractions.ts`、`src/editor/visual/visualPendingClick.ts`、`src/editor/visual/visualMathRuntime.ts`、`src/editor/visual/visualRegionLocator.ts`、`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `202` → `203`）
- 单测：`tests/parser/tokenizerAndCommands.test.ts`、`tests/parser/structuralDelete.test.ts`、`tests/input/ruleEngine.test.ts`、`tests/input/triggerEngine.test.ts`、`tests/editor/smartInputPipeline.test.ts`、`tests/editor/visualEditSession.test.ts`、`tests/editor/tabstopSession.test.ts`、`tests/visual/caretModel.test.ts`

### 删除
- 删除 `deleteResolver.ts`、`bracelessNormalizer.ts`、`visualEditSession.ts` 中 3 套重复的私有非数学槽位/边界补空实现，统一收归 `src/parser/lexicalSeam.ts`；移除 `tabstopField.ts` 中会产生副作用双 `dispatch` 的 `tryConsumeTabstop` 与最近邻错误吸附 `alignPosToVisualCaretStops`。

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 基线）、`npm run build` 全绿。
2. 覆盖全部 21 项缺陷的新增/更新自动化单测全通过。
3. 完成后统一部署至 `TestObsidian` 并执行全套真机 CDP 回归剧本与专项实测验证。

## 5. 回退方案

不改变持久化格式；如需回退，直接 `git revert` 本次提交即可还原至 `202_pl_117`。
