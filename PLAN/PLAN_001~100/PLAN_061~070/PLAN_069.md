# PLAN 69 — 统一所见即所得左右方向键越界退出与智能跳转出口逻辑

日期：2026-12-20

## 1. 需求与根因

- **需求**：所见即所得（WYSIWYG）模式下，光标位于行内公式边界按左右方向键退出公式时（如 `$\sum|$` 按 `ArrowRight`），未能像 `Tab` 智能跳转一样自动补齐分隔空格（实际落点 `$\sum$|`，预期 `$\sum$ |`）。遵循「极简、少补丁、少特例」原则，将所见即所得左右方向键的水平越界出口与智能跳转出口统一为单一真相源，并将内部版本号 `BUILD_TAG` 从 `"155"` 递增至 `"156"`（发布版本 `1.2.1` 保持不变）。
- **根因**：
  - `PLAN_47` 为修复 `\text{hello world}` 空格跳过问题，将 `VisualNavigator.moveHorizontal` 改为按 `this.active.stops` 单调步进，与 `Tab` 内部跳转解耦；
  - 越界后调用的 `VisualNavigator.exitHorizontally`（`src/editor/visual/visualNavigation.ts:123-143`）单独维护了一套纯光标移动逻辑，对非独占块级与所有行内公式仅执行 `dispatchCursor(blockFrom / blockTo)`，既未复用 `src/editor/smartJump.ts` 中已有的 `resolveMathBlockLeftExit` / `resolveMathBlockExit`（行内补空格/越过已有空格、块级首尾行自动换行与 Callout/引用块续行前缀），也造成了同一行为两套实现。

## 2. 目标语义与方案

1. **导出并复用统一跳转分发函数（`src/editor/smartJump.ts`）**：
   - 将 `JumpAction` 类型与 `dispatchJumpAction(view, action)` 设为 `export`，供可视化导航层直接复用，避免复制事务派发与撤销隔离逻辑。
2. **统一水平越界出口（`src/editor/visual/visualNavigation.ts`）**：
   - 保持 `VisualNavigator.moveHorizontal` 在公式内部继续沿 `this.active.stops` 单调步进（不破坏 `\text{...}` 逐字移动）。
   - 将 `VisualNavigator.exitHorizontally(dir)` 精简为直接调用 `resolveMathBlockLeftExit(state, region)`（`dir === -1`）或 `resolveMathBlockExit(state, region)`（`dir === 1`）；返回有效 `JumpAction` 时通过 `dispatchJumpAction(this.view, exitAction)` 提交，否则兜底 `this.dispatchCursor(dir === -1 ? region.blockFrom : region.blockTo)`，最后调用 `this.returnFocus()`。
   - 效果：行内右出 `$\sum|$` → `$\sum$ |`（右侧已有空格则直接越过）；行内左出 `foo$|\sum$` → `foo| $\sum$`（行首不插前导空格）；块级公式上下已有行时纯跳转、位于文档首尾行或 Callout/引用块时与 `Tab` 一致地自动换行/续行退出。
3. **递增内部版本号（`src/settings/settingAboutAndSpecial.ts`）**：
   - 将 `BUILD_TAG` 从 `"155"` 更新为 `"156"`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_069.md`：本计划文档。

### 修改
- `src/editor/smartJump.ts`：导出 `JumpAction` 与 `dispatchJumpAction`。
- `src/editor/visual/visualNavigation.ts`：`VisualNavigator.exitHorizontally` 改为直接复用 `resolveMathBlockLeftExit` / `resolveMathBlockExit` 与 `dispatchJumpAction`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 从 `"155"` 递增至 `"156"`。
- `tests/visual/visualInputAndKeyboard.test.ts`：补充所见即所得左右方向键越界退出自动化单测（行内右出补空格/跳过已有空格、行内左出补空格/行首不补空格、块级公式末行换行与已有邻行纯跳、Callout 引用块续行退出）。

### 删除
- 无（删除 `visualNavigation.ts` 中 `exitHorizontally` 的重复块级/行内分支实现）。

## 4. 验证方式

1. 通过 `tools/gemini-console` 执行全量 `verify`（`typecheck`、`test`、`lint`、`build`），确认零报错且产物 `main.js` 未内联外部依赖。
2. 通过 `tools/gemini-console` 部署热重载至 `TestObsidian`，运行既有 `tools/obs-debug/scenarios/smoke.json` 并执行真机 CDP 回归剧本验证 `$\sum|$` 按 `ArrowRight` 产出 `$\sum$ |`、行内左出补空格、块级末行右出换行，最后执行 `obs_clean` 确保无临时残留。

## 5. 回退方案

- 若需回退，只需将 `src/editor/visual/visualNavigation.ts` 中的 `exitHorizontally` 恢复为原 `isStandaloneBlockMath` + `dispatchCursor` 实现，取消 `src/editor/smartJump.ts` 的 `dispatchJumpAction` 导出，并将 `BUILD_TAG` 与新增单测回滚即可，无任何数据结构或持久化配置迁移风险。
