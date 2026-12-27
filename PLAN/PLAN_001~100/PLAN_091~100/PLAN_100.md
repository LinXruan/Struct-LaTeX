# PLAN 100 — 统一块级公式容器行边界契约、空行内定界符意图状态与自动规范化协同

日期：2026-12-27

## 1. 需求与根因

结合用户真机截图复现与实机 Obsidian 1.16.2 CDP `syntaxTree` 探测，定位出同一条定界符创建 → 数学区扫描 → 自动规范化 → 所见即所得链路上的 **4 个底层根因**：

1. **真实 HyperMD 零宽 `HyperMD-empty-line` 叶节点截断非独占空多行块扫描（截图 2 真机触发直接导火索）**：
   - 在真实 Obsidian 中，顶层独占空块 `$$\n\n$$` 的中间空行节点为 `HyperMD-empty-line_HyperMD-math`（含 `math`），但同行非独占空块 `设 $y_2=-w_2$ ， $$\n\n$$` 的中间空行节点仅为零宽叶节点 **`HyperMD-empty-line`**（`from === to`，不含 `math`）。
   - `src/editor/mathRegionScan.ts` 的 `isNonMathBreakNode` 将该零宽节点误判为非数学中断符，导致 `scanTreeMathRegion` 直接截断：
     - 光标位于空行第 2 行时 `findMathRegion` 返回 `null`（整块退格、跳转、输入、规范化全部失效）；
     - 光标位于第 1 行开界 `$$` 中间时，`isBlockMathDelimAt` 认为该 `$$` 未闭合而返回 `false`，回落至 `findEmptyInlinePairRegion` 把块级开界 `$$` 误判为空行内 `$|$`，挂出空内联视觉框 `[□|]` 并遗留孤立 `\n\n$$`（截图 2）。
2. **输入层容器行边界契约只做了一半（截图 1 根因）**：
   - `src/editor/smartInput.ts` 仅有单行容器压平（`mustStaySingleLine`，且未覆盖列表项），缺少顶层多行块级公式 `$$...$$` 的“外侧独占行”对称契约。
   - 在正文同行（`设 $y_2=-w_2$ ， $|$`）、行尾有后文（`$|$ 后文`）或首尾带多余空格时输入第二个 `$`，`js-math-delim` 直接产出非独占 `设 ... ， $$\n|\n$$`（截图 1），触发 `isStandaloneBlockMath === false` 导致所见即所得直接降级源码；且若仅修改 `defaultJsRules.ts`，改过 `rules.json` 的用户无法自动继承修复。
3. **Markdown 中 `$$` 存在本质二义性，纯无状态 `syntaxTree` 无法同时避免误报与漏报**：
   - **误报**：光标移入未闭合 `$$\nx+1`（真机已复现弹出 `[□|]`）、超熔断大块（`isBlockMathDelimAt` 调 `findTreeMathRegion` 吞掉了 `fuse-exceeded`）或断裂块级 `$$` 中间时，误挂空行内 `[□|]`；
   - **漏报**：在任意已有 `$$...$$` 块**上方**输入 `$`（`设 |\n$$\nx+1\n$$` → `设 $|$\n$$\nx+1\n$$`）或把行内 `$x|$` 退格删空成 `$|$` 时，HyperMD 立刻将新 `$$` 与下方 `$$` 配成“已闭合块”，导致 `isBlockMathDelimAt` 拒绝识别 `$|$`，所见即所得打不开/闪退、`smartInput` 失效（`/` 不再展开 `\frac`）、`smartBackspace` 删不掉 `$|$`。
4. **「公式自动规范化」与所见即所得在非独占顶层块级公式上存在语义缺口与鸡生蛋死锁**：
   - `PLAN_99` 的 `blockMathNewlines` 仅整理 `$$` 内侧换行，但先用 `isStandaloneBlockMath` 挡掉了 `设 $y_2=-w_2$ ， $$x+1$$`、`设 ... ， $$\nx+1\n$$` 和带尾随空格的 `$$\nx+1\n$$ `；
   - 默认 `scope: "visual"` 下，所见即所得等公式先独占行才挂载，规范化等所见即所得先激活才触发，形成死锁；
   - `inlineMathOuterSpaces` 未校验 `content.trim().length > 0`，会在空 `$|$` 上提前改写外侧空格。

---

## 2. 目标语义与方案

遵循「纯粹对象与零特例」「分层解耦」「单一真相源」「单文件 ≤300 行」原则，构建 **1 套共享容器判定 + 4 个正交模块改进**：

### 2.1 共享顶层块级容器判定与输入边界适配（新增 `src/editor/blockMathContainer.ts`，零 Obsidian/DOM 依赖）
- 统一识别受限行容器：引用块/Callout（`isPosInBlockquote`）、Markdown 表格（`isPosInMarkdownTable`）、Markdown 列表项（`- ` / `* ` / `+ ` / `1. ` / `1) ` / `- [ ] `）、ATX 标题（`^#{1,6}(?:[ \t]|$)`）、缩进续行/代码块（`^(?:\t| {2,})`）。
- `isBlockMathNormalizableTopLevel(state, blockFrom, blockTo)`：仅当起始行处于顶层非受限普通行（且跨行块结束行不落入引用块/表格）时返回 `true`。
- `adaptTopLevelBlockMathInsert(...)`：供 `src/editor/smartInput.ts` 在顶层普通行插入多行 `$$...$$`（如 `$|$` → `$$\n\n$$` 或自定义多行块级规则）时自动适配外侧边界——吞掉紧邻水平空白，同行前后有正文则外侧补 `\n`，仅有首尾多余空格则直接清理至行首/行尾；同时 `mustStaySingleLine` 纳入列表项行，使 `- $|$` 升级安全压平为 `- $$|$$`。全链路零改动 `rules.json`，兼容自定义规则用户，单步原子事务可一键 `Ctrl+Z` 撤销。

### 2.2 修复 `HyperMD-empty-line` 扫描中断（`src/editor/mathRegionScan.ts`）
- `isNonMathBreakNode` 在保持 `isShallowerQuoteLine` 优先的前提下，放行零宽空行节点（`from === to && name.includes("HyperMD-empty-line")`），使非独占空多行 `text $$\n\n$$` 与所有含空行的块级公式均能被准确扫描闭合。

### 2.3 引入在途空行内公式状态场（新增 `src/editor/emptyInlineMathField.ts` + 接入 `mathRegion.ts` / `main.ts` / `visualRegionLocator.ts`）
- `emptyInlinePairField: StateField<number | null>` 追踪当前活跃的在途空行内 `$|$` 光标偏移 `pos`（要求单空光标、孤立未转义 `$$`、非排除 Markdown 区域）：
  - **证明 1（成对插入）**：`tr.docChanged` 中存在单段无换行短插入（长度 ≤4，兼容 `$$` / ` $$` / ` $$ ` 与 `Ctrl+Z` 从 `$$\n\n$$` 回退）完整覆盖 `[pos - 1, pos + 1]`（自动同时兼容 `js-math-delim` 与 Obsidian 原生 `$` 自动补全；单插一个 `$` 或粘贴 `$$` 光标落尾均不误命中）；
  - **证明 2（行内删空/撤销至空）**：变更前光标位于闭合**行内**公式内，且该公式 `[blockFrom, blockTo]` 经 `tr.changes` 映射后恰好收缩为 `[pos - 1, pos + 1]`；
  - `!tr.docChanged` 时仅当光标仍停留在 `pos` 且 `$$` 完好时保留，移走或变非空立即清空为 `null`。
- `findMathRegion` 与 `findEmptyInlinePairRegion` 优先采信 `isActiveEmptyInlinePair(state, pos)`，根治已有 `$$` 块上方输入 `$` 或删空 `$x$` 的全面失灵；同时 `isBlockMathDelimAt` 改用 `scanTreeMathRegion` 拦截 `fuse-exceeded` 与独立行未闭合 `$$`。
- `visualRegionLocator.ts` 的唯一门控 `isVisualEligibleRegion` 增加不变式：当编辑器已安装 `emptyInlinePairField` 时，空行内公式仅在 `emptyInlinePairField === region.contentFrom` 时允许挂载视觉组件，彻底杜绝点击/方向键移入任何已有 `$$` 误弹 `[□|]`。

### 2.4 扩展「块级公式 `$$` 独立换行」自动规范化并打破鸡生蛋死锁
- **纯规划层（`src/visual/mathNormalizer.ts`，零 Obsidian/DOM 依赖）**：
  - `MathNormalizationInput` 新增可选 `canNormalizeBlockOuterLines`、`lineBeforeBlock`、`lineAfterBlock`；
  - `blockMathNewlines` 在顶层非受限块级公式上统一规划**外侧独占行**（吞掉紧邻水平空白并按需补 `\n`、清理尾随空白，支持非空块与已有空多行 `text $$\n\n$$`）+ **内侧独立换行**（非空块首尾补 `\n`），单笔原子合并并精确映射 `mappedAnchor` / `mappedHead` / `nextBlockFrom` / `nextBlockTo`；
  - `inlineMathOuterSpaces` 增加 `input.content.trim().length > 0` 守卫，不再对空 `$|$` 补外侧空格。
- **CM6 集成与视觉晋升（`src/editor/mathNormalization.ts`、`visualRegionLocator.ts`、`visualBoundaryEntry.ts`、`visualMathInteractions.ts`）**：
  - 严格保持 `isStandaloneBlockMath` 红线不变（零双渲染风险）；
  - 新增共享判定 `canPromoteBlockMathToVisual(state, region, config, isVisualEnabled)`：仅当开启 `visualMathEnabled`、处于 Live Preview、属于顶层非受限闭合非独占块且 `blockMathNewlines` 开启时返回 `true`；
  - 点击 `.math-block`、方向键步入（`findEntryRegionForArrow` → `enterVisualRegionAtBoundary`）与上下键/光标移入（`MathNormalizationPlugin`）均可先执行单步原子规范化将其变为严格独占块，随后无缝挂载块级 `VisualMathWidget`；若 `outerLeft` 插入了换行导致垂直位移，清除过期 `PendingClickCoords` 避免高公式错行；关闭 `normalizeBlockMathNewlines` 或 `scope === "off"` 时不晋升，继续降级源码。
- **文案与内部版本号**：
  - 同步更新中英文 `settings.special.normalization.blockNewlines.desc`；
  - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 从 `"184"` 递增至 `"185"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_091~100/PLAN_100.md`：本计划文档。
- `src/editor/blockMathContainer.ts`：顶层块级公式容器分类与创建期外侧行边界适配纯模块。
- `src/editor/emptyInlineMathField.ts`：在途空行内 `$|$` CM6 `StateField` 纯模块。
- `tests/editor/blockContainerAndEmptyInline.test.ts`：`HyperMD-empty-line` 穿透扫描与 `emptyInlinePairField` 专项单测。

### 修改
- `src/editor/mathRegionScan.ts`：`isNonMathBreakNode` 放行零宽 `HyperMD-empty-line`。
- `src/editor/mathRegion.ts`：接入 `emptyInlinePairField` 优先识别，修复 `isBlockMathDelimAt` 的 `fuse-exceeded` 与独立行未闭合 `$$` 护栏。
- `src/editor/smartInput.ts`：`mustStaySingleLine` 纳入列表项行，`computeSmartInputEdit` 接入 `adaptTopLevelBlockMathInsert`。
- `src/visual/mathNormalizer.ts`：`blockMathNewlines` 支持顶层外侧独立行 + 内侧换行联合规划，`inlineMathOuterSpaces` 增加非空守卫。
- `src/editor/mathNormalization.ts`：接入 `isBlockMathNormalizableTopLevel` 与 `canPromoteBlockMathToVisual`，打破 `scope: "visual"` 死锁。
- `src/editor/visual/visualRegionLocator.ts`：`isVisualEligibleRegion` 增加空行内意图门控，入口查询支持可选可晋升顶层块级公式。
- `src/editor/visual/visualBoundaryEntry.ts`：`enterVisualRegionAtBoundary` 守卫非独占晋升并处理外侧换行后的 `PendingClickCoords`，方向键步入支持可晋升块。
- `src/editor/visual/visualMathInteractions.ts`：点击 `.math-block` 支持可晋升顶层块级公式。
- `src/main.ts`：注册 `emptyInlinePairField`，向 `createMathNormalizationExtension` 传递 `isVisualEnabled`。
- `src/i18n/zh.ts`、`src/i18n/en.ts`：更新 `blockNewlines.desc` 文案。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"185"`。
- 单测扩充：`tests/visual/mathNormalizer.test.ts`、`tests/editor/mathNormalization.test.ts`、`tests/editor/smartInputPipeline.test.ts`。

### 删除
- 无。

---

## 4. 验证方式

1. **规模与架构检查**：所有新增及核心改造源码文件保持紧凑清晰（新增文件 ≤150 行），`src/visual/mathNormalizer.ts` 零 Obsidian/DOM 依赖，无循环导入。
2. **自动化单测覆盖**：
   - `HyperMD-empty-line` 零宽叶节点穿透扫描（`设 $y_2=-w_2$ ， $$\n\n$$` 的行 2 识别与行 1 开界 `$$` 拒绝误判）；
   - `smartInput` 同行正文前/后/首尾空格升级 `$$` 自动外侧断行、列表项 `- $|$` 压平为 `- $$|$$`、自定义规则兼容与一键 `Ctrl+Z` 撤销；
   - `emptyInlinePairField`：在已有 `$$...$$` 上方键入 `$` / 删空 `$x$` / `Ctrl+Z` 保持活跃 `$|$`（`findMathRegion`、`smartInput`、退格、升级均正常），点击/方向键移入已有 `$$` / 未闭合 `$$\nx+1` / 超熔断大块均拒绝挂载 `[□|]`；
   - `mathNormalizer` & `mathNormalization`：顶层同行 `前文 $$x_1$$ 后文`、`前文 $$\nx_1\n$$`、`$$\nx_1\n$$  `、`前文 $$\n\n$$` 外侧+内侧单步原子规范化，列表/引用/Callout/表格/标题/缩进块严格跳过，`scope: "visual"` 下点击/方向键无死锁无缝晋升 WYSIWYG，关闭开关后安静降级源码，空 `$|$` 不触发 `inlineMathOuterSpaces`。
3. **全量门禁与部署**：运行 `node tools/gemini-console/call.mjs verify deploy=true`（`typecheck`、`test`、`lint` 零新增告警、`build`、同步部署至 `TestObsidian`）。
4. **真机 CDP 回归验证**：热重载插件后跑完 `smoke.json`、`visual-math.json`、`editing-core.json`、`extreme-containers.json` 全套剧本，并专项真机实测：
   - 截图 1 复现场景：`设 $y_2=-w_2$ ，` 后连续键入 `$$` → 直接生成独占 `设 $y_2=-w_2$ ，\n$$\n|\n$$` 并激活块级 WYSIWYG；
   - 截图 2 复现场景：手动构造 `设 $y_2=-w_2$ ， $$\n\n$$`（关闭规范化）并将光标移入第 1 行 `$$` 中间 → 零 `[□|]` 误弹；开启规范化进入 → 自动断行晋升块级 WYSIWYG；
   - 已有 `$$...$$` 上方键入 `$`、输 `/`、删空 `$x$` → WYSIWYG 与下方块级公式均零炸裂；
   - 列表项 `- $|$` 键入 `$` → `- $$|$$`；未闭合 `$$\nx+1` 光标移入 `pos=1` → 零 `[□|]` 误弹；
   - 清理测试沙盒与临时产物，确认控制台零报错。

---

## 5. 回退方案

所有改动集中于容器判定、空行内状态场与规范化规划器，不变更 `data.json` / `rules.json` 持久化结构；若需回退，可直接撤回上述修改并删除 `src/editor/blockMathContainer.ts`、`src/editor/emptyInlineMathField.ts` 与 `PLAN_100.md`，恢复至 `184_pl_99`。
