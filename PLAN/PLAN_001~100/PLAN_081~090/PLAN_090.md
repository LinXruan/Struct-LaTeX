# PLAN 90 — CM6 键盘、修饰键、Chord 与 IME 统一输入路由（BUG 5）

日期：2026-12-23

## 1. 需求与根因

对应 `BUG/BUG_5.md`（Phase 4，共 5 项缺陷：`I-03`、`I-06`、`I-07`、`I-09`、`I-13`），均源于普通 CM6 编辑态下输入路由链的 3 处结构断层：

1. **修饰键与双通道确认语义失配（`I-06`、`I-07`）**：
   - `keyboardEventToCombo` 在非 macOS 平台忽略 `ev.metaKey`，使 `Win+Backspace`/`Win+Tab`/`Win+Space` 退化为无修饰单键并误触发规则或劫持键；
   - `keydown` 与 `inputHandler` 对确认键各自为政：`Shift+A` / `Shift+Space` 在 `keydown` 判定不匹配并放行后，`inputHandler` 仅凭落字 `"A"` / `" "` 调用 `textCharToConfirmKey` 误命中无 `Shift` 的确认规则并吞字。
2. **Chord 前缀静态拦截（`I-03`）**：
   - `CompiledRuleSet.chordPrefixes` 仅为 `Set<string>`，`smartInput` 仅凭 `chordPrefixes.has(c)` 即调用 `preventDefault()`，导致 `scope: "math"` 的 `Mod+K M` 在正文、代码块或 `\text{}` 中全局劫持原生 `Mod+K`。
3. **IME 守卫不统一与组合替换提交丢失（`I-09`、`I-13`）**：
   - `smartInput.ts` 与 `keybindHijack.ts` 仍手写 `view.composing || event.isComposing`，遗漏 Android WebView / Safari WebKit 的 `keyCode === 229`；
   - `extractComposeCommit` 仅接受纯插入（`fromA === toA`），丢弃拼音/日韩文 IME 带 preedit 替换（`fromA < toA`）的 `input.type.compose` 提交。

## 2. 目标语义与极简重构方案

1. **严格修饰键模型与双通道确认对齐（`src/input/keybindUtils.ts`、`src/editor/smartInput.ts`）**：
   - `MODIFIER_ORDER` 与 `MODIFIER_ALIASES` 显式纳入 `Meta`；非 macOS 下 `ev.metaKey` 产出 `Meta+...`（永不伪装为无修饰键），`normalizeComboForPlatform` 保持非 macOS `Ctrl -> Mod` 且 `Meta` 独立、macOS `Meta -> Mod` 且 `Ctrl` 独立；新增 `hasModifierInCombo(combo)`；
   - `textCharToConfirmKey` 将大写 ASCII `[A-Z]` 映射为 `Shift+<CH>`，与 `keyboardEventToCombo` 语义 1:1 对齐；
   - `tryExecuteSmartInputKeydown` 在解析到带修饰键组合（如 `Shift+Space`、`Shift+A`）且未命中任何规则时，为该 `EditorView` 记录一次性同事件循环的确认键抑制令牌（基于 `(doc, head)` 校验，消费即删并经微任务自动过期），使紧随其后的 `inputHandler` 跳过确认键匹配而保留自动触发（`auto`）与移动端无 `keydown` 场景的落字确认。
2. **上下文感知的 Chord 前缀预检（`src/input/ruleCompiler.ts`、`src/input/ruleEngine.ts`、`src/editor/smartInput.ts`）**：
   - `CompiledRuleSet.chordPrefixes` 由 `Set<string>` 升级为 `Map<string, CompiledRule[]>`；
   - 在 `ruleEngine.ts` 导出 `hasEligibleChordPrefix(compiledSet, input, prefix)`，直接复用 `pickContext` 与 `passesContextGuards`；
   - `smartInput.ts` 仅当至少存在一条候选规则通过当前作用域与上下文守卫时才进入 Chord 等待态并 `preventDefault()`，否则立即放行。
3. **统一 IME 守卫与通用化 `extractComposeCommit`（`src/editor/smartInput.ts`、`src/editor/keybindHijack.ts`、`src/editor/mathTriggerRunner.ts`、`src/editor/smartBackspace.ts`、`src/editor/smartJump.ts`）**：
   - `smartInput.ts` 与 `keybindHijack.ts` 全部改用 `editorRefresh.ts` 的 `isImeComposingEvent(event, view)`，删除手写 `isComposing` 判据；
   - `extractComposeCommit(update)` 放开单段 `fromA <= toA` 的 `input.type.compose` 变更，产出 `ComposeCommitInfo { insertFrom, replaceTo, inserted, preCommitState }`：当 `replaceTo > insertFrom` 时基于 `update.startState` 剥离 preedit 区间构造干净的 `preCommitState`，`smartInput`、`smartBackspace`、`smartJump` 统一使用 `commit.preCommitState` 进行规则/触发器评估与原子替换计算。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_081~090/PLAN_090.md`
  - `tests/editor/bug5InputRouting.test.ts`
- **修改**：
  - `src/input/keybindUtils.ts`
  - `src/input/ruleCompiler.ts`
  - `src/input/ruleEngine.ts`
  - `src/editor/smartInput.ts`
  - `src/editor/keybindHijack.ts`
  - `src/editor/mathTriggerRunner.ts`
  - `src/editor/smartBackspace.ts`
  - `src/editor/smartJump.ts`
  - `src/settings/settingAboutAndSpecial.ts`（递增 `BUILD_TAG` 至 `175`）

## 4. 验证方式

1. 新增并运行覆盖 `I-03`、`I-06`、`I-07`、`I-09`、`I-13` 及回归边界的自动化单测 `tests/editor/bug5InputRouting.test.ts`。
2. 执行 `node tools/gemini-console/call.mjs verify deploy=true`，确认 `typecheck`、`test`、`lint`（零新增告警）、`build` 与本机测试库部署全绿。
3. 通过 `tools/gemini-console` 对 `TestObsidian` 执行 `obs_reload` 与真机回归剧本验证（含正文 `Mod+K` 放行、基础输入/撤销/缩进回归与控制台零报错），测试完成后 `obs_clean` 清理沙盒。

## 5. 回退方案

若引入回归，可直接 `git revert` 本次提交恢复原有 `keybindUtils`、`ruleCompiler`、`ruleEngine`、`smartInput`、`keybindHijack` 与 `mathTriggerRunner` 实现，无持久化数据格式变更。
