# PLAN 110 — 智能输入一次性多光标跳转点（Tabstop）运行时覆盖层

日期：2026-12-31

## 1. 需求与根因

- **痛点与需求**：
  1. 当前智能输入规则仅支持单个落光标标记 `$0`（展开后定位光标一次），后续移动完全依赖基于 `MathTree` 的结构化跳转（`smartJump`）。
  2. 虽然多数常规多槽位模板（如 `\frac{$0}{}`、`^{$0}`、`\sqrt[$0]{}`）已可由结构跳转自然覆盖，但在需要**一步跳过中间固定骨架/常量段**的场景（例如 `\left.$0\right|_{0}^{1}${1}`、`\sum_{$0=${1}}^{${2}}${3}`、`\lim\limits_{$0 \to ${1}}${2}`、带捕获组的正则模板 `\left\Vert $0 \right\Vert_{$1}${1}` 等）中，纯结构跳转需要连续按多次 `Tab`。
  3. 现有正则规则已将 `$1` / `$2` 绑定为标准正则捕获组，不能直接复写为跳转点；同时所见即所得可视化模式（`VisualMath`）严格依赖单光标与结构化选区，不能引入 `obsidian-latex-suite` 的镜像多光标与自动选区占位符。
- **架构约束**：
  - 多步跳转点属于「单次模板展开后残留的瞬时编辑会话意图」，而非 LaTeX 语法结构，必须做成**零侵入 `src/parser/`、零文档文本残留的 CM6 `StateField` 运行时覆盖层**，消费完毕或离开有效范围即自动销毁，无缝回落至原有 `smartJump`。

---

## 2. 目标语义与方案

### 2.1 全规则统一跳转点语法（零破坏兼容）
- **语法约定**（纯替换、正则、JS 规则 `ctx.helpers.expandTemplate` 三类完全统一）：
  - **初始落光标**：`$0` 或 `${0}`（未转义，即前面为偶数个 `\`）；
  - **后续跳转点**：`${1}`、`${2}`、`${3}` …（未转义 `${N}`，`N` 为非负整数；非数字如 `${foo}` 原样保留）；
  - **转义保护**：`\$0`、`\${1}` 等奇数反斜杠前缀原样保留为字面文本；`\\${1}`（如换行 `\\` 紧接 `${1}`）为偶数反斜杠，正常识别为跳转点；
  - **与正则捕获组零冲突**：正则规则中 `$1` / `$2` 继续作为捕获组按原样追加（含 `\$1` → `\det`），捕获文本永不二次扫描 `$0` / `${N}`；`${1}` / `${2}` 则解析为后续跳转点；
  - **排序与去重**：按数值索引升序排列（`0 < 1 < 2 < ...`），最小索引作为初始 `cursorOffset`，其余按序存入可选字段 `nextCursorOffsets?: number[]`（若仅单点或无跳转点则省略 `nextCursorOffsets`，保持现有返回对象结构 100% 兼容）；同索引多次出现时仅保留首次偏移并剥除其余标记，且跳过与前一站重合的无意义零位移跳点。
- **JS 规则支持**：`RuleAction` / `ResolvedRuleAction` 新增可选 `nextCursorOffsets?: readonly number[]`；`sanitizeJsRuleAction` 校验并钳制到 `[0, insert.length]`，`ctx.helpers.expandTemplate` 直接透传多跳点。

### 2.2 插入前全管线偏移重映射（纯函数，零 DOM 依赖）
- `src/input/dialectConverter.ts`：抽离 `mapOffsetThroughChunks`，提供 `convertOutputDialectWithOffsets`（原 `convertOutputDialect` 保持签名不变），在 `latex` ↔ `unicode` 方言转换（含代理对长度变化）时同步重映射 `cursorOffset` 与全部 `nextCursorOffsets`。
- `src/input/ruleEngine.ts`：`finalizeDialect` 与 `applyControlWordBoundarySpacing` 同步平移 `nextCursorOffsets`（左接缝补空格时全部 `+1`，右接缝补空格时保持原位）。
- `src/editor/blockquoteContext.ts`（`flattenMultilineInsert`）与 `src/editor/blockMathContainer.ts`（`adaptTopLevelBlockMathInsert`）：支持可选 `extraOffsets` 参数，多行压平、外侧 `$$...$$` 空白裁剪及顶层块级公式补换行时同步重映射全部后续跳点。
- `src/input/previewEvaluator.ts`：复用同一展开逻辑，规则预览自动剥除 `${1}` / `${2}`，渲染纯净 LaTeX。

### 2.3 CM6 瞬时会话覆盖层（`src/editor/tabstopField.ts`，新建）
- **数据结构**：`TabstopSession = { scopeFrom: number; scopeTo: number; stops: readonly TabstopEntry[] } | null`，其中每条 `TabstopEntry = { pos: number; expectForward: boolean }`（`expectForward` 记录展开时该站是否严格位于前一站右侧，用以精准区分「用户已用方向键手动越过前向跳点」与「模板显式指定的逆序回跳」）。
- **坐标随编辑自动漂移**：
  - `scopeFrom` 经 `tr.changes.mapPos(scopeFrom, -1)` 映射，`scopeTo` 经 `tr.changes.mapPos(scopeTo, 1)` 映射，确保在盒内起止处输入仍被包含在包围盒中；
  - 每个 `stop.pos` 经 `tr.changes.mapPos(stop.pos, 1, MapMode.TrackDel)` 映射：普通打字、方言/无后续跳点的普通智能输入（如 `;a` → `\alpha`）、`autoDelim` 自动伸缩括号、以及 `mathNormalization` 改写均自动同步坐标；若删除操作严格跨越某跳点则自动剔除该站；若整个模板被删空（`scopeFrom >= scopeTo`）则整会话清空。
- **盒内嵌套前置拼接（策略 2）**：
  - 仅当新规则**自身携带后续跳点**时通过 `setTabstopsEffect` 更新会话：若新展开区间落在当前有效包围盒 `[scopeFrom, scopeTo]` 内，将新跳点前置拼接到旧队列之前并保留外层包围盒（附带上限护栏防病态深嵌套）；否则替换为新会话；
  - 不带后续跳点的普通输入规则绝不清空当前会话。
- **严格自动销毁护栏（杜绝幽灵跳转）**：
  - 消费完最后一个跳点 → 清空；
  - 光标移出 `[scopeFrom, scopeTo]`、鼠标点击选位（`select.pointer`）、选区变为非空或多光标、执行 `undo` / `redo`、只读模式、进入 Vim 非插入态 → 立即清空；
  - 按 `Escape` 时清空会话（源码模式不拦截 `Escape` 冒泡以免影响 Vim/弹窗；可视化模式非 Vim 态按 `Escape` 消费并清空）。

### 2.4 与 `smartJump` 及 `VisualMath` 协同集成
- **消费入口统一**：仅在正向单步跳转（`mode === "rightSingle"`，默认 `Tab`）时优先尝试消费队头跳点，其余方向/粒度（`rightMulti` / `leftSingle` / `leftMulti`）保持原结构跳转语义：
  - `executeSmartJump`（`src/editor/smartJump.ts`）：同时覆盖源码快捷键、可视化模式键盘控制器（`VisualKeyboardController`）与 Obsidian 命令面板/移动端工具栏按钮；
  - `tryDispatchTriggerJump`（`src/editor/smartJump.ts`）：当用户配置了 `rightSingle` 字符触发器时，先经删除触发词的 `ChangeSet` 映射剩余跳点再单步原子跳转；
  - **过期跳过与无空跳**：若 `entry.pos === head`，或 `entry.expectForward && entry.pos <= head`，自动跳过已越过的站点；若剩余站点均已过期则清空会话并无缝回落到原有 `resolveStructuralJump` / `resolveVisualJumpTarget`；
  - **VisualMath 对齐**：在 `visualMode === true` 且落点位于当前数学区域内时，将目标偏移对齐至 `collectCaretStops` / `findCaretStopIndex` 对应的规范 `CaretStop`，避免未对齐落点导致闪烁或退回源码；若落点迁出当前数学区域，`VisualKeyboardController` 自动交还编辑器焦点；
  - **撤销栈纯净**：纯光标跳转使用 `userEvent: "select.struct-latex"`，不污染撤销历史。
- **界面文案同步**：更新 `src/i18n/{zh,en}.ts` 中纯替换规则与正则规则的替换框说明文案，明确标注 `$0` 与 `${1}` / `${2}` 用法。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_110.md`：本计划文档。
- `src/editor/tabstopField.ts`：CM6 瞬时跳转点 `StateField`、嵌套合并/销毁逻辑与消费辅助函数。
- `tests/editor/tabstopSession.test.ts`：覆盖源码模式、嵌套拼接、普通规则保活、自动销毁护栏、`autoDelim`、撤销/重做、触发器跳转与 VisualMath 协同的端到端单测。

### 修改
- `src/input/types.ts`：`RuleAction`、`ResolvedRuleAction`、`InputRuleHelpers` 新增可选 `nextCursorOffsets` 与 `ExpandedTemplate` 类型。
- `src/input/contextBuilder.ts`：新增统一的未转义 `$0` / `${N}` 解析原语，升级 `expandTemplate` 支持多跳点排序、去重与转义保护。
- `src/input/ruleEngine.ts`：`expandRegexReplacement` 接入统一 `${N}` 解析（保持 `$1..$n` 捕获组与 `\$1` 零回归），`finalizeDialect` 与 `applyControlWordBoundarySpacing` 同步重映射 `nextCursorOffsets`。
- `src/input/dialectConverter.ts`：抽离 `mapOffsetThroughChunks` 并导出 `convertOutputDialectWithOffsets`。
- `src/input/validation.ts`：`sanitizeJsRuleAction` 校验与钳制可选 `nextCursorOffsets`。
- `src/editor/blockquoteContext.ts`：`flattenMultilineInsert` 支持可选 `extraOffsets` 同步映射。
- `src/editor/blockMathContainer.ts`：`adaptTopLevelBlockMathInsert` 支持可选 `extraOffsets` 同步映射。
- `src/editor/smartInput.ts`：`SmartInputEdit`、`computeSmartInputEdit`、`dispatchSmartInputEdit` 透传并随原子事务派发 `setTabstopsEffect`。
- `src/editor/smartJump.ts`：`executeSmartJump` 与 `tryDispatchTriggerJump` 在 `rightSingle` 模式下优先消费活跃跳点，并在无有效跳点时无缝回落结构跳转。
- `src/editor/visual/visualKeyboardController.ts`：折叠态非 Vim `Escape` 清除活跃跳点会话。
- `src/editor/visual/visualSelectionOverlay.ts`：可视化公式内指针点击重定位时清除活跃跳点会话（与源码模式 `select.pointer` 对齐）。
- `src/main.ts`：注册 `createTabstopExtension()`。
- `src/settings/settingAboutAndSpecial.ts`：递增 `BUILD_TAG` 至 `"195"`。
- `src/i18n/zh.ts`、`src/i18n/en.ts`：更新纯替换与正则规则的占位符提示文案。
- `tests/input/ruleEngine.test.ts`、`tests/input/inputFuzzInvariants.test.ts`：补充多跳点模板展开、正则捕获组混用、方言转换、控制词防粘连、JS 规则与预览剥离测试。

### 删除
- 无（`src/parser/` 零改动）。

---

## 4. 验证方式

1. **静态与自动化门禁**：
   - `npm run typecheck`、`npm test`（含新增多跳点解析与会话测试）、`npm run lint`（维持 2E/1W 基线零新增）、`npm run build`（验证 `main.js` 未内联外部依赖）全部通过。
2. **本机部署与真机 CDP 验证**：
   - 通过 `tools/deploy_pc.bat --no-pause --skip-build` 部署至 `TestObsidian`；
   - 使用 `node tools/obs-debug/cli.mjs` 拉起独立调试分身，执行全量官方回归剧本（`run --all`）确认既有功能零回归；
   - 通过纯内存覆盖层注入含 `${1}` / `${2}` / `${3}` 的纯替换与正则测试规则，在源码模式与所见即所得（VisualMath）模式下真机实测：多步顺序跳转、在 `$0` 中输入普通规则（`;a`）不破坏外层队列、盒内嵌套多跳点前置拼接、方向键越过自动跳过、点出/按 `Esc`/`Ctrl+Z` 立即失效回落 `smartJump`，并确认控制台零报错、测试库零残留。

---

## 5. 回退方案

本次改动不改变 `data.json` / `rules.json` / `trigger.json` 持久化格式，亦不触碰 `src/parser/`；如需回退，移除 `src/editor/tabstopField.ts` 与 `tests/editor/tabstopSession.test.ts` 并还原上述修改文件即可恢复至 `194_pl_109`。
