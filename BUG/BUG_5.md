# BUG 5 — CM6 键盘、修饰键、Chord 与 IME 统一输入路由

- **所属阶段**：Phase 4 — 智能输入编辑器集成
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：5 项（**High 1** / **Medium 3** / **Low 1**：`I-03`、`I-06`、`I-07`、`I-09`、`I-13`）
- **前置依赖**：[BUG_3.md](BUG_3.md)（`isImeComposingEvent` 公共守卫）、[BUG_4.md](BUG_4.md)（统一 `contextBuilder` 与规则编译结果）
- **解除阻塞**：彻底理顺普通 CM6 编辑态下的键盘事件、修饰键归一化、双键 Chord 作用域守卫与 IME `compositionend` 路由，为 [BUG_8.md](BUG_8.md) 的可视化代理输入层树立一致的输入契约。
- **改动影响域**：`src/input/keybindUtils.ts`、`src/editor/{smartInput,keybindHijack,mathTriggerRunner}.ts`；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么拒绝逐项打补丁
这 5 项缺陷全部卡在同一条 CM6 输入路由链上，本质是**事件管线断层**：
1. **双通道键码失配**（`I-06`、`I-07`）：`keydown` 通道用 `keyboardEventToCombo`（在非 macOS 下竟丢弃 `metaKey`），`inputHandler` 通道又独立用 `textCharToConfirmKey` 只看落字字符串，导致 `Shift+A` / `Shift+Space` 在 `keydown` 放行后被 `inputHandler` 误认成无 `Shift` 的确认键吞掉。
2. **Chord 前缀只看静态索引、不看动态上下文**（`I-03`）：`compiled.chordPrefixes.has(c)` 盲目拦截并 `preventDefault()`，把 `scope: "math"` 的 `Mod+K M` 变成了全 Obsidian 的 `Mod+K` 黑洞。
3. **IME 守卫与组合提交假设过于狭窄**（`I-09`、`I-13`）：多处手写 `view.composing || event.isComposing` 漏判 `keyCode === 229`；`extractComposeCommit` 假设 `compositionend` 必是纯插入（`fromA === toA`），丢弃了所有带 preedit 替换（`fromA < toA`）的拼音/日韩文提交。

### 核心极简重构设计
1. **严格修饰键模型（`keybindUtils.ts`）**：
   - 非 macOS 下遇到 `ev.metaKey` 明确携带 `Meta+`（或拒绝匹配无 `Meta` 的单键），彻底禁止 `Win+Backspace`/`Win+Tab` 伪装成无修饰键（`I-06`）；
   - 统一区分“按键确认（confirm）”与“字符落字（auto）”：`keydown` 通道在发现本次按键携带 `Shift` 等修饰符且未命中任何规则时，为紧随其后的同一事件循环 `inputHandler` 标记抑制确认键回落（或将带修饰键的字符确认统一收口到 `keydown` 判定，使 `inputHandler` 仅对无修饰键/移动端无 `keydown` 场景执行字符确认），彻底消除 `Shift+A` / `Shift+Space` 双通道语义漂移（`I-07`）。
2. **上下文感知的 Chord 前缀预检（`ruleCompiler.ts` + `smartInput.ts`）**：
   - `compiled.chordPrefixes` 由 `Set<string>` 升级为 `Map<string, readonly CompiledRule[]>`（映射到该前缀下的候选规则集）；
   - 收到前缀键时，复用 `ruleEngine` 统一的 `passesScopeAndGuards(rule, ctxPair)` 检查是否至少存在一条规则满足当前 `scope`（`math`/`text`/`any`）与上下文守卫；无可用候选则立即放行，绝不劫持原生快捷键（`I-03`）。
3. **接入公共 IME 守卫 + 通用化 `extractComposeCommit`**：
   - `smartInput.ts` 与 `keybindHijack.ts` 全部替换为 `BUG_3` 沉淀的 `isImeComposingEvent(event, view)`（删除所有手写 `view.composing || event.isComposing`）（`I-13`）；
   - 重构 `extractComposeCommit(update)` 支持任意单段 `input.type.compose` 变更（含 `fromA <= toA` 的 preedit 替换提交）：记录替换区间 `[fromA, toA]` 与提交文本 `inserted`，基于提交后的锚点上下文准确匹配规则与触发器，同时保持原子撤销与防重复触发（`I-09`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| 严格 `Meta` 修饰键归一化 + 统一 `keydown`/`inputHandler` 确认语义 | `I-06`、`I-07` |
| `chordPrefixes: Map<string, CompiledRule[]>` + 上下文守卫预检 | `I-03` |
| 接入公共 `isImeComposingEvent` 守卫 | `I-13` |
| 通用化 `extractComposeCommit` 支持 `fromA <= toA` preedit 替换 | `I-09` |

---

## 二、涉及文件清单

- **重构**：
  - [src/input/keybindUtils.ts](../src/input/keybindUtils.ts)
  - [src/input/ruleCompiler.ts](../src/input/ruleCompiler.ts)（`chordPrefixes` 升级为前缀→候选规则映射）
  - [src/editor/smartInput.ts](../src/editor/smartInput.ts)
  - [src/editor/keybindHijack.ts](../src/editor/keybindHijack.ts)
  - [src/editor/mathTriggerRunner.ts](../src/editor/mathTriggerRunner.ts)
- **测试目录**：`tests/input/`、`tests/editor/`

---

## 三、涵盖缺陷全量明细（5 项）

### I-03｜High｜Confirmed｜双键 Chord 前缀拦截未校验规则作用域/守卫，劫持全文原生快捷键
- **位置**：[src/editor/smartInput.ts:325-368](../src/editor/smartInput.ts#L325-L368)
- **复现输入**：配置 `scope: "math"`、`hotkey: "Mod+K M"` 后在正文或代码块按 `Mod+K`。
- **根因**：仅检查 `compiled.chordPrefixes.has(c)` 即 `preventDefault()`，未校验该前缀下是否存在通过当前作用域与守卫的规则。
- **影响**：数学专用双键规则全局劫持 Obsidian 原生快捷键。

### I-06｜Medium｜Confirmed｜非 macOS 下 `keyboardEventToCombo` 忽略 `ev.metaKey`
- **位置**：[src/input/keybindUtils.ts:175-189](../src/input/keybindUtils.ts#L175-L189)、[src/editor/keybindHijack.ts:16-28](../src/editor/keybindHijack.ts#L16-L28)
- **复现输入**：Windows/Linux 下按 `Win+Backspace` / `Win+Tab` / `Win+Space`。
- **根因**：非 macOS 分支忽略 `ev.metaKey`，产出无修饰单键。
- **影响**：误触发 `smartBackspace`、`smartJump` 或无修饰快捷键规则。

### I-07｜Medium｜Confirmed｜`keydown` 与 `inputHandler` 对 `Shift+字母`/`Shift+Space` 确认键语义不一致
- **位置**：[src/editor/smartInput.ts:203-221](../src/editor/smartInput.ts#L203-L221)、[src/input/keybindUtils.ts:150-156,185-189](../src/input/keybindUtils.ts#L150-L156)
- **复现输入**：配置 `confirmKey: "A"` 或 `"Space"`，按 `Shift+A` 或 `Shift+Space`。
- **根因**：`keydown` 判不匹配放行后，`inputHandler` 仅凭字符 `"A"`/`" "` 误命中确认规则。
- **影响**：绕过修饰键约束误触发确认规则并吞字。

### I-09｜Medium｜Likely｜IME 兜底通道 `extractComposeCommit` 丢弃带 preedit 替换的 `compositionend` 提交
- **位置**：[src/editor/mathTriggerRunner.ts:86-114](../src/editor/mathTriggerRunner.ts#L86-L114)、[src/editor/smartInput.ts:376-403](../src/editor/smartInput.ts#L376-L403)
- **复现输入**：拼音/日韩文 IME 产生 preedit 后选词替换提交（`fromA < toA`）。
- **根因**：`extractComposeCommit` 仅接受 `fromA === toA`。
- **影响**：`￥` 入口及智能输入/触发器在带 preedit 的 IME 提交路径下静默失效。

### I-13｜Low｜Confirmed｜`smartInput` 与 `keybindHijack` 的 `keydown` 守卫未检查 `event.keyCode === 229`
- **位置**：[src/editor/smartInput.ts:271-279](../src/editor/smartInput.ts#L271-L279)、[src/editor/keybindHijack.ts:19-21](../src/editor/keybindHijack.ts#L19-L21)
- **复现输入**：Android WebView / Safari WebKit 组合态发出 `isComposing === false` 但 `keyCode === 229` 的按键事件。
- **根因**：手写守卫遗漏 `event.keyCode === 229`。
- **影响**：抢先拦截组合按键并破坏 IME 合成。

---

## 四、不变量与验收清单

1. **自动化单测（`tests/input/`、`tests/editor/`）**：
   - `scope: "math"` 的 `Mod+K M` 在正文/代码块/`\text{}` 按 `Mod+K` 返回放行，仅在数学区进入等待态；
   - 非 macOS `metaKey: true` 永不匹配无 `Meta` 组合；
   - `Shift+Space` / `Shift+A` 不绕过 `keydown` 触发无 `Shift` 确认规则，同时移动端无 `keydown` 直接落字确认仍正常；
   - `fromA < toA` 的 `input.type.compose` 替换提交正确触发 `￥` 入口与智能输入；
   - `keyCode === 229` 时 `smartInput` 与 `keybindHijack` 一律放行。
2. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 跑通核心编辑/撤销/缩进回归剧本，确认正文 `Ctrl/Cmd+K` 等原生快捷键零干扰。
