# PLAN 98 — 统一所见即所得护盾集合连续性模型（彻底修复边界贴合与选区触边公式按压露出源码）

日期：2026-12-26

## 1. 需求与根因

- **现象**：
  1. 光标停在行内公式外边界（如 `我们认为$\sin x=1$|是条件` 或 `我们认为|$\sin x=1$是条件`）、双公式相邻边界（如 `$a$|$b$`）或独立块级公式外边界（`$$...$$|` / `|$$...$$`）时，点击其它位置并**按住鼠标左键不松手**，原公式的原始 LaTeX 源码（及块级公式的兄弟 `.math-block`）会在整个按压期间持续暴露。
  2. 另经真机 CDP 验证发现同源边界缺口：非空选区紧贴公式外边界但未进入公式内部（如选中 `我们认为` `[0, 4]` 或 `是条件` `[14, 17]`）时，Obsidian Live Preview 按闭区间相交规则 `sel.from <= blockTo && sel.to >= blockFrom` 展开该公式，而本插件仅在 `singleSel?.empty` 时挂载边界被动护盾，导致选区外相邻公式同步露出源码。
- **架构根因**：
  `PLAN_93` 将“主动编辑公式（`VisualMathWidget`）”与“边界贴合被动护盾（`PassiveMathWidget`）”割裂为两套状态：
  1. `VisualFieldValue` 仅保留单个 `region`（主动公式）与单个 `passiveHoldRange`（单一暂存区间），不追踪当前实际已挂载的全部护盾公式集合；
  2. `PointerExitHoldTracker` 仅在 `visualField.active === true` 时布防，忽略已挂载 `PassiveMathWidget` 的边界态；
  3. `resolveNextPassiveHoldRange` 仅在 `prevActive && prevRegion` 时晋升暂存区间，既无法承接边界被动护盾退出，也无法同时承接双相邻公式 `$a$|$b$`；
  4. `collectPassiveShieldDecorations` 将边界检测限定在 `!activeRegion && singleSel?.empty`，漏掉了非空选区端点触边（以及多光标端点触边）且未严格侵入公式内部的场景。

## 2. 目标语义与重构方案

遵循「极简、少特例、少补丁、允许重构」与「删除优先」原则，将主动视觉编辑与被动边界/暂存护盾收敛为**单一统一的护盾集合连续性不变量（Unified Shielded-Set Continuity Invariant）**：

> **核心不变量**：`visualField` 在任意状态中用 Widget（`VisualMathWidget` 或 `PassiveMathWidget`）替换的全部闭合公式区间构成有序去重集合 `shieldedRanges`。只要 `shieldedRanges.length > 0`，这些公式在底层 Obsidian Live Preview 中均处于展开态；当主按钮在活动 `.sl-visual-math` 交互面之外按下（`mousedown`）导致 Live Preview 冻结时，上一帧 `shieldedRanges` 中所有未被新选区严格侵入（`!doesSelectionOverlapRange`）且未进入临时源码模式的区间，统一无缝转入 `passiveHoldRanges` 继续挂载 `PassiveMathWidget`，并在 `mouseup`/`drag`/`pointercancel`/`blur` 后的 `queueMicrotask` 中通过单次非撤销栈 `releasePassiveHoldEffect` 原子交还 Obsidian 原生渲染。

### 2.1 统一状态表示（`visualMathField.ts`）
- `VisualFieldValue` 删除单值字段 `passiveHoldRange`，替换为两个只读有序数组字段：
  - `shieldedRanges: readonly VisualSourceRange[]`：当前帧所有被 `VisualMathWidget` 或 `PassiveMathWidget` 覆盖的闭合公式区间；
  - `passiveHoldRanges: readonly VisualSourceRange[]`：当前帧因指针按压冻结而延续挂载的被动护盾区间子集。
- `computeVisualFieldValue` 统一汇总主动区域与被动区域，按 `from` 排序输出 `decorations`、`shieldedRanges` 与 `passiveHoldRanges`。

### 2.2 统一纯状态转移与边界收集（`passiveMathWidget.ts`）
- 删除旧单值函数 `resolveNextPassiveHoldRange`，替换为集合版 `resolveNextPassiveHoldRanges(input)`：
  - `clearHold` 或 `!pointerExitHeld && (tr.selection || tr.docChanged)` 时返回 `[]`；
  - `pointerExitHeld` 为真时以 `prevShieldedRanges` 为唯一候选源（不再区分主动/边界/已暂存三分支），否则保留 `prevPassiveHoldRanges`（应对 `mouseup` 与微任务之间的树更新）；
  - 统一经 `mapVisualSourceRange` 映射文档变更、按 `from` 去重，并剔除被 `sourceRange` 覆盖或被新选区严格内交（`doesSelectionOverlapRange`）的区间。
- 统一 `collectPassiveShieldDecorations`：
  - 边界贴合扫描遍历 `state.selection.ranges` 每个选区范围 `r` 的左外邻 `findAdjacentClosedMathRegion(state, r.from, -1)` 与右外邻 `findAdjacentClosedMathRegion(state, r.to, 1)`，同时要求 `!doesSelectionOverlapRange(state.selection, range)`，自然统一单光标、非空选区触边与多光标触边，零特判；
  - 合并 `passiveHoldRanges` 时对与边界候选重合的区间直接合并标记，保证 `effectiveHoldRanges` 严格只包含实际成功构建 `PassiveMathWidget` 的区间，并同步返回 `shieldedRanges`。

### 2.3 统一指针退出追踪器（`visualMathRuntime.ts` + `visualMathInteractions.ts`）
- `PointerExitHoldHost` 将 `isVisualActive` 替换为 `hasVisualShield`（由 `visualField.shieldedRanges.length > 0` 驱动），`hasPassiveHold` 由 `visualField.passiveHoldRanges.length > 0` 驱动；零护盾态仍保持零监听、零开销。
- `PointerExitHoldTracker.arm()` 补充监听 `ownerDocument.defaultView` 的 `blur` 事件，防止拖出窗口外抬起鼠标导致释放事件遗漏；`destroy()` 完整清理全部监听。

### 2.4 内部版本号
- 按双轨版本规范将 `src/settings/settingAboutAndSpecial.ts` 中的 `BUILD_TAG` 从 `"182"` 递增至 `"183"`。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_091~100/PLAN_098.md`
- **修改**：
  - `src/editor/visual/passiveMathWidget.ts`（`resolveNextPassiveHoldRanges` 与统一 `collectPassiveShieldDecorations`，≤250 行）
  - `src/editor/visual/visualMathField.ts`（`shieldedRanges` + `passiveHoldRanges` 统一装配，≤300 行）
  - `src/editor/visual/visualMathRuntime.ts`（`PointerExitHoldHost.hasVisualShield` + `win.blur` 安全释放，≤295 行）
  - `src/editor/visual/visualMathInteractions.ts`（接入 `shieldedRanges` / `passiveHoldRanges`，≤270 行）
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` 递增至 `"183"`）
  - `tests/editor/visualPassiveShield.test.ts`（重构并扩充边界外按压、双相邻公式、块级外边界、非空选区触边与窗口失焦释放测试）
  - `tests/helpers/mockHyperMdLang.ts`（修正行内单 `$` 闭合扫描以对齐真机 HyperMD 对 `$a$$b$` 的分词语义）
- **删除**：无（直接删除旧单值 `passiveHoldRange` 字段与 `resolveNextPassiveHoldRange`，不保留兼容壳）。

## 4. 验证方式

1. **文件规模与残留检查**：确认所有改动源码文件 ≤300 行、单函数 ≤120 行，全库无旧 `passiveHoldRange` / `resolveNextPassiveHoldRange` 残留。
2. **自动化单测**：在 `tests/editor/visualPassiveShield.test.ts` 覆盖：
   - 主动公式退出、行内/块级外边界贴合被动护盾退出、双相邻公式 `$a$|$b$` 同时退出；
   - 非空选区触边（`我们认为` / `是条件`）自动挂边界护盾、跨入公式内部立即撤盾；
   - 拖选回跨入公式、`Shift+Click`、`enterVisualSourceModeEffect`、文档映射、窗口 `blur` 释放与非撤销栈微任务清理；
   - 零护盾态零监听零事务开销。
3. **全量门禁与部署**：执行 `npm run typecheck`、`npm test`、`npm run lint`（零新增告警）、`npm run build` 并部署到本机 `TestObsidian`。
4. **真机 CDP 实测**：热重载插件后运行 `smoke.json`、`visual-math.json`、`editing-core.json` 回归剧本，并专项实测：
   - `我们认为$\sin x=1$|是条件` 左键点击别处按住不放 & 抬起（含 0ms/10ms/150ms 瞬时采样确认零闪烁）；
   - `我们认为|$\sin x=1$是条件` 左键点击别处按住不放 & 抬起；
   - 非空选中 `我们认为` 与 `是条件` 触边不露源码，再点击别处按住不放也不露源码；
   - `$a$|$b$` 中间点击别处按住不放（双公式同时保盾）；
   - 独立块级 `$$...$$` 外边界点击别处按住不放（零源码露出、零双渲染）；
   - 控制台零报错。

## 5. 回退方案

本次仅重构 `src/editor/visual/` 内部被动护盾集合状态机，不涉及持久化配置、词法解析或纯视觉模型；如遇异常可直接回退上述改动文件恢复至 `182_pl_97_1.2.5`。
