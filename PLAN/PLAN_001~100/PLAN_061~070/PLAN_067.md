# PLAN 67 — 修复真实 Obsidian HyperMD 容器节点导致的 Callout/引用块多行公式全链路失效与架构精简

日期：2026-12-20

## 1. 需求与根因

- **需求**：对近期 Callout / 引用块兼容方向进行真机实测、排障与架构优化，遵循「极简、少补丁、少特例」原则修复全链路实测发现的缺陷并消除重复逻辑；按双轨版本规范递增内部版本号 `BUILD_TAG`（`"153"` → `"154"`，保持发布版本 `1.2.1` 不变）。
- **根因（通过真实 Obsidian CDP 探测 Lezer `syntaxTree` 定位）**：
  1. **真实 HyperMD 行级容器节点导致多行引用块/Callout 公式全链路失效（核心真机 Bug）**：
     - 在真实 Obsidian 中，HyperMD 会为每行引用块/Callout 生成非叶容器节点 `HyperMD-quote_HyperMD-quote-N_HyperMD-quote-lazy`（`firstChild !== null`，覆盖整行），内部才是真正的叶级 token（`math`、`math_tag`、`bracket_math`、`formatting_formatting-math-end` 等）；顶层多行公式与列表项同样存在 `HyperMD-math`、`HyperMD-callout_*`、`HyperMD-list-line_*` 容器节点。
     - `src/editor/mathRegionScan.ts` 的 `findTreeMathRegion` 与 `collectVisibleMathRegions` 仅跳过了 `node.name === "Document"`，未跳过其余非叶容器节点，导致扫描一碰到续行 `HyperMD-quote_*` 容器就重置 `beginFrom = -1` 或触发 `abortedAfterPos = true`：
       - `> [!note] Title\n> $$\n> \frac{a}{b}\n> $$` 在真实 Obsidian 中 `collectVisibleMathRegions` 直接截断，彩虹括号（`rainbowCount = 0`）与奇数竖线完全失效；
       - 行尾 `> \frac{a}{b}|` 按 `Backspace` 无法触发结构整体删除（仅删除单个 `}`）；
       - 闭合行 `> |$$` 按 `Tab` 无法跳出数学块（插入原生 4 空格）；
       - 空多行引用公式 `> $$\n> |\n> $$` 按 `Backspace` 无法触发空块整块清理。
     - 原单测 `tests/editor/calloutCompat.test.ts` 的 `FakeHyperMdParser` 仅构造扁平叶节点，未能复现真实 Obsidian 的嵌套容器树结构。
  2. **Callout/引用块懒延续行未压平多行智能输入**：
     - `src/editor/smartInput.ts` 的 `dispatchInputAction` 仅在当前行存在显式 `> ` 前缀（`quotePrefixLen > 0`）时调用 `flattenMultilineInsertForBlockquote`，在 CommonMark 懒延续行（`isPosInBlockquote` 为 `true` 但 `quotePrefixLen === 0`）键入 `$$` 或矩阵规则时会插入 `\n\n`，将 Callout 拦腰截断。
  3. **重复扫描与空对判定逻辑**：
     - `src/editor/mathRegion.ts` 中 `findEmptyMathBlockDeleteSpan` Case 1 与 `findEmptyInlinePairRegion` 存在完全重复的 `$|$` 判定代码；
     - `src/editor/mathRegionScan.ts` 中 `findTreeMathRegion`（前后两段）与 `collectVisibleMathRegions` 三处重复编写了「非数学 token 且非引用前缀」中断判定。

---

## 2. 目标语义与方案

1. **统一叶级 Token 扫描规则并精简 `src/editor/mathRegionScan.ts`**：
   - 将 `findTreeMathRegion` 与 `collectVisibleMathRegions` 中的 `if (node.name === "Document") return;` 统一升级为 **`if (node.node.firstChild !== null) return;`**——纯结构规则，跳过所有非叶容器节点（`Document`、`HyperMD-quote_*`、`HyperMD-callout_*`、`HyperMD-math`、`HyperMD-list-line_*` 等），只对真实叶级 token 做状态流转，零节点名白名单补丁。
   - 抽出纯辅助函数 `isNonMathBreakNode(doc, from, to, name, beginQuoteDepth)` 统一三处重复的非数学/引用前缀中断判定，使模块更紧凑清晰。
2. **修复懒延续行多行输入压平（`src/editor/smartInput.ts`）**：
   - `dispatchInputAction` 判定 `inBlockquoteContent = (quotePrefixLen > 0 && from >= fromLine.from + quotePrefixLen) || (quotePrefixLen === 0 && isPosInBlockquote(view.state, from))`，使显式引用行与懒延续行均自动压平多行规则输出，同时保留在 `|> ` 前缀左侧编辑的原生行为。
3. **消除 `src/editor/mathRegion.ts` 空行内对重复判定**：
   - `findEmptyMathBlockDeleteSpan` Case 1 直接复用 `findEmptyInlinePairRegion(state, pos)`，保持单一真相源。
4. **升级测试桩与真机回归覆盖**：
   - 升级 `tests/editor/calloutCompat.test.ts` 的 `FakeHyperMdParser`，为引用块/Callout 行构造与真实 Obsidian 一致的嵌套 `HyperMD-quote_*` / `HyperMD-callout_*` 容器节点（同时保留对叶级 `formatting-quote` 流的兼容测试），新增多行 Callout 彩虹括号/可见区、结构删除、空块清理、`Tab` 跳出及懒延续行 `smartInput` 压平用例。
   - 同步递增 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 至 `"154"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_067.md`：本计划文档。

### 修改
- `src/editor/mathRegionScan.ts`：扫描循环统一跳过非叶容器节点（`node.node.firstChild !== null`），抽出 `isNonMathBreakNode` 消除三处重复逻辑。
- `src/editor/mathRegion.ts`：`findEmptyMathBlockDeleteSpan` Case 1 复用 `findEmptyInlinePairRegion`。
- `src/editor/smartInput.ts`：`dispatchInputAction` 覆盖引用块/Callout 懒延续行的多行输入压平。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 从 `"153"` 递增至 `"154"`。
- `tests/editor/calloutCompat.test.ts`：升级 HyperMD 嵌套容器节点测试桩并补充多行 Callout 全链路与懒延续行单测。

### 删除
- 无。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、改动 `.ts` 文件 `npx eslint`、`npm run build` 全部通过，且确认 `main.js` 未内联外部依赖。
2. 通过 `tools/gemini-console` 部署热重载至 `TestObsidian`，在真实 Obsidian Live Preview 中执行：
   - `tools/obs-debug/scenarios/smoke.json` 全绿；
   - 多行 Callout 专项实测：`> [!note] Title\n> $$\n> \frac{a}{b}\n> $$` 彩虹括号（`rainbowCount === 4`）、`Tab` 逐段跳转并跳出至新引用行 `\n> `、`Backspace` 整体删除 `\frac{a}{b}`、空块 `> $$\n> |\n> $$` `Backspace` 整块清理、懒延续行键入 `$$` 自动压平，确认控制台零报错。
3. 执行 `obs_clean` 清理测试库沙盒与临时截图，确认仓库无临时文件残留。

---

## 5. 回退方案

- 本次修改不涉及持久化配置格式或外部接口变更；如需回退，直接 `git checkout` 上述修改文件、删除 `PLAN/PLAN_001~100/PLAN_061~070/PLAN_067.md` 并重新执行 `npm run build` 即可无损恢复至 `6985a6c`（`BUILD_TAG = "153"`）。
