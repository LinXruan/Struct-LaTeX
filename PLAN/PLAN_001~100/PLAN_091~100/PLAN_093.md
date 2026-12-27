# PLAN 93 — 统一所见即所得被动护盾连续性模型（修复公式外左键按压露出源码）

日期：2026-12-25

## 1. 需求与根因

- **现象**：鼠标点进所见即所得数学块（块级 `$$...$$` 或行内 `$...$`）后，再将鼠标移到公式外**左键按压不抬起**，或直接点击另一公式时，原公式的原始 LaTeX 源码会在整个按压期间（以及抬起后约 `50ms` 内）持续露出（块级公式同时露出源码行与下方 Obsidian 预览块）。
- **真机二分与根因**（覆盖 `155` → `177` 共 9 个历史提交，精准定位至 `170_pl_83` / `83565a7`）：
  1. `170_pl_83` 为修复 Issue #4（`IMSwitch` 冲突与单源焦点真相），让聚焦 `.sl-visual-proxy` 期间 `view.hasFocus === true`。
  2. 因此在光标位于公式内时，Obsidian Live Preview 正确识别“编辑器已聚焦且光标在公式内”，将底层切换为**编辑预览态**（源码行 + 紧随其后的兄弟 `.math-block`，平时被本插件的 `VisualMathWidget` 与 `.sl-visual-block + .math-block { display: none }` 遮盖）。
  3. 左键在编辑器内按压时，Obsidian 的 `scrollDOM` 捕获监听器将内部 `mousedown` 冻结标志置为 `true`，使 Obsidian Live Preview 在整个按压期间（及 `mouseup` 后约 `50ms` 延迟重建前）**跳过重算**；而 CM6 在 `mousedown` 阶段已同步派发 `select.pointer` 把选区移出公式，导致本插件的 `visualField` 立即撤下 `VisualMathWidget` 与 `.sl-visual-block-active`，把 Obsidian 尚未折叠的底层源码行与兄弟 `.math-block` 暴露出来。
  4. 本质上，这与既有“光标贴近公式 1 字符外边界时 Obsidian 提前展开源码”属于**同一个架构不变量缺口**：Obsidian Live Preview 尚未把公式折叠回原生渲染态时，插件需要通过统一被动护盾（`PassiveMathWidget`）无缝衔接过渡期。

## 2. 目标语义与重构方案

遵循「极简、少特例、少补丁、允许重构」原则，不回退 `170_pl_83` 的单源 `view.hasFocus` 模型，也不触碰任何 Obsidian 私有内部状态，而是在插件自身的 `StateField` 与指针生命周期层建立**统一的被动护盾连续性模型（Unified Passive Shield Continuity Model）**，并顺手将超长（423 行）的 `visualMathField.ts` 按职责拆分为 ≤300 行模块：

### 2.1 拆瘦 `VisualMathRuntime`
- 新增 `src/editor/visual/visualMathRuntime.ts`（≤180 行），承接 `VisualMathExtensionOptions`、`AttachedViewHooks` 与 `VisualMathRuntime`（同时由 `visualMathField.ts` 重新导出以保持外部与测试导入零破坏）。
- `AttachedViewHooks` 新增可选查询 `isPointerExitHeld?: () => boolean`，`VisualMathRuntime` 提供 `isPointerExitHeldForState(state)`，与既有 `isProxyFocusedForState(state)` 完全对称。

### 2.2 统一被动护盾状态机（`visualMathField.ts` + `visualRegionLocator.ts`）
- `VisualFieldValue` 新增不可变区间字段 `passiveHoldRange: VisualSourceRange | null`（与 `sourceRange` 同构，支持跨文档变更 `mapVisualSourceRange` 映射），并导出 `releasePassiveHoldEffect = StateEffect.define<null>()`。
- 在 `visualRegionLocator.ts` 新增 2 个纯函数：`doesSelectionOverlapRange(selection, range)`（严格内交判定 `r.from < range.to && r.to > range.from`）与 `findVisualRegionAtRange(state, range)`（校验区间仍对应精确闭合且符合视觉渲染条件的 `MathRegion`）。
- 在 `visualMathField.ts` 抽离纯函数 `resolveNextPassiveHoldRange(...)` 与统一被动渲染收集器 `collectPassiveShieldRegions(...)`：
  - **触发**：仅当 `pointerExitHeld` 为真、上一状态 `prev.active && prev.region` 存在且当前选区离开该区域（含点击公式外普通文本、点击直接切入另一公式 $R_2$）且未进入 `sourceRange` 时，将原区域置入 `passiveHoldRange`。
  - **自动退让与清空**：
    - 收到 `releasePassiveHoldEffect`、`refreshVisualMathEffect` 或 `enterVisualSourceModeEffect` 时清空；
    - `!pointerExitHeld` 且发生选区/文档变更时自动清空（防任何异常路径滞留）；
    - 用户按住鼠标拖选回跨入原公式严格内部（`doesSelectionOverlapRange` 为真）或 `Shift+Click` 跨公式扩选时自动清空，自然呈现原生选区；
    - 切只读、退 Live Preview、关闭可视化或原公式被改坏时自动清空。
  - **统一装配**：`computeVisualFieldValue` 将当前激活公式（`VisualMathWidget`）与所有被动护盾公式（边界贴合 + `passiveHoldRange`，按 `blockFrom` 去重排序）统一装配到同一 `DecorationSet`，`hasBlockWidget` 涵盖全部块级主动/被动 Widget，复用既有 `.sl-visual-block-active .sl-passive-block + .math-block { display: none }` 零新增 CSS 特判。

### 2.3 零开销指针按压退出周期（`visualMathInteractions.ts`）
- 仅在 `visualField.active === true` 且主按钮（`button === 0`）按压在可视化区域（`.sl-visual-math` / `.sl-visual-handle-layer` / `.sl-visual-action-pill`）与滚动条之外的 `scrollDOM`（测试降级为 `contentDOM`）时，置 `pointerExitHeld = true` 并在 `ownerDocument` 捕获阶段注册一次性 `mouseup`（`button === 0`）、`drag`、`pointercancel` 释放监听；非视觉激活态零监听、零事务开销。
- 释放事件触发后立即清理监听并置 `pointerExitHeld = false`，在 `queueMicrotask`（保证 Obsidian `doc` 捕获 `mouseup` 已解除冻结且 CM6 `MouseSelection.up` 已收尾、但在浏览器下一帧绘制前）检查若 `passiveHoldRange` 仍存在，则派发不入撤销栈的 `releasePassiveHoldEffect`：同一原子事务内由 Obsidian 重建原生折叠渲染并由本插件撤下 `PassiveMathWidget`，实现按压与抬起全程 **0ms 露出源码、0ms 闪烁、0 双渲染**。
- `destroy()` 时完整清理所有监听器与挂起状态，严格使用 `ownerDocument` 保障多窗口 Popout 隔离。

### 2.4 内部版本号
- 按双轨版本规范将 `src/settings/settingAboutAndSpecial.ts` 中的 `BUILD_TAG` 从 `"177"` 递增至 `"178"`。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_091~100/PLAN_093.md`
  - `src/editor/visual/visualMathRuntime.ts`（拆出 `VisualMathRuntime`、`AttachedViewHooks` 与 `PointerExitHoldTracker`，≤270 行）
  - `tests/editor/visualPassiveShield.test.ts`（专项单测）
- **修改**：
  - `src/editor/visual/passiveMathWidget.ts`（收拢纯被动护盾转换规则 `resolveNextPassiveHoldRange` 与统一收集器 `collectPassiveShieldDecorations`，≤230 行）
  - `src/editor/visual/visualRegionLocator.ts`（新增 `doesSelectionOverlapRange`、`findVisualRegionAtRange`，≤250 行）
  - `src/editor/visual/visualMathField.ts`（接入 `visualMathRuntime.ts` 与 `passiveMathWidget.ts` 统一装配主动与被动护盾装饰，瘦身至 ≤280 行）
  - `src/editor/visual/visualMathInteractions.ts`（接入 `PointerExitHoldTracker` 托管 `scrollDOM` 按压退出周期与微任务原子交接，≤280 行）
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` 更新至 `"178"`）
- **删除**：无（`visualMathField.ts` 删除重复的 `buildPassiveBoundaryFieldValue` 与内联 `VisualMathRuntime` 实现，统一收口）。

## 4. 验证方式

1. **文件规模检查**：确认所有新增与修改的源码文件均 ≤300 行、单函数 ≤120 行。
2. **自动化单测**：在 `tests/editor/visualPassiveShield.test.ts` 覆盖：
   - 块级与行内公式左键按压离开时自动挂起 `PassiveMathWidget`、`hasBlockWidget` 同步保持、`active` 归零；
   - 公式 $R_1$ 直接按压切入另一公式 $R_2$ 时，同时挂载 `R_1` 被动护盾与 `R_2` 主动编辑 Widget；
   - 外部拖选（不重叠）保持护盾、拖选回跨入公式内部 / `Shift+Click` 跨公式扩选立即撤盾；
   - 临时源码模式（`enterVisualSourceModeEffect`）与 `readOnly` / 离开 Live Preview 不误挂护盾；
   - 按压期间外部文档变更正确映射护盾区间；
   - `VisualMathInteractionPlugin` 在 `scrollDOM` 捕获 `mousedown`、`mouseup`/`drag` 微任务原子派发 `releasePassiveHoldEffect`（且不入撤销栈）、点击公式内部与非视觉态零开销、`destroy()` 无泄漏。
3. **全量门禁与部署**：运行 `node tools/gemini-console/call.mjs verify deploy=true`，确认 `typecheck`、`test`、`lint`（零新增告警）、`build` 与 `deploy_pc` 全绿。
4. **真机 CDP 实测**：在 `TestObsidian` 热重载并运行 `smoke.json`、`visual-math.json`、`editing-core.json` 回归剧本，同时专项真机验证：
   - 块级公式 `$$...$$` 外左键按压不抬起（含按住拖选外部文本、拖选回公式内、抬起恢复）；
   - 行内公式 `$1.$` 外左键按压不抬起与抬起恢复；
   - 块级公式 $R_1$ 直接按压另一块级公式 $R_2$ 不抬起与抬起恢复；
   - 确认全程零源码露出、零双渲染、零控制台报错，且不破坏撤销栈、原生输入与 `view.hasFocus === true` 语义。

## 5. 回退方案

本次仅调整 `src/editor/visual/` 内部模块化拆分与被动护盾状态机，不涉及配置/数据持久化结构与纯解析/输入/视觉模型层；若出现问题，回退上述 6 个文件并删除新增 2 个文件即可完整还原至 `177_pl_92`。
