# PLAN 68 — 修复可视化数学焦点竞态漏字、Windows/Linux `Ctrl+` 快捷键失灵与行内 `$` 闭合破坏

日期：2026-12-20

## 1. 需求与根因

- **需求**：围绕智能输入、快捷键绑定与可视化数学编辑（WYSIWYG）进行仓库自检与真实 Obsidian CDP 实测，定位并按「极简、少特例、少补丁」原则根治发现的输入链路缺陷；按双轨版本规范递增内部版本号 `BUILD_TAG`（`"154"` → `"155"`，保持发布版本 `1.2.1` 不变）。
- **根因（经代码审计与真实 Obsidian CDP 复现确认）**：
  1. **可视化数学激活态下 `contentDOM` 焦点竞态导致首字符倒序漏出公式外（严重真机 Bug）**：
     - 真机 CDP 复现：`$(<|>)$` 连续键入 `/a` 后产出 `$()b$a/`；`$<|>$` 连续键入 `;;a+...` 后产出 `$+...$a;;`（前序按键以倒序插入闭合 `$` 之外）。
     - 根因：`VisualWidgetSession.focusProxyIfWanted()` 仅在 Widget 构造/更新时通过 `queueMicrotask` 异步聚焦 `.sl-visual-proxy`，且 `VisualMathInteractionPlugin` 未监听 `view.contentDOM` 的 `focus` 事件。当 `visualField.active === true` 而 `view.contentDOM` 仍持有或重新获得焦点（如快打刚输入 `$` 进入 `$|$`、关闭命令面板、切换标签页或外部调用 `view.focus()`）时，按键直接落入 `contenteditable="false"` 的 Widget 边界右侧，被 CM6 倒序写入闭合 `$` 之后。
  2. **Windows/Linux 平台 `Ctrl+` 快捷键与 `+` 主键全面失灵**：
     - `normalizeKeyCombo("Ctrl+E")` 输出 `"Ctrl+E"`，但 `keyboardEventToCombo(ev, false)` 在非 macOS 平台将 `ev.ctrlKey` 统一映射为 `"Mod"`（输出 `"Mod+E"`），导致所有配置为 `Ctrl+...` 的智能输入热键、确认键、二段和弦、智能跳转与结构删除快捷键在 Windows/Linux 上永不命中。
     - `normalizeKeyCombo` 直接按 `+` 切分字符串，导致 `"+"` 与 `"Ctrl++"` / `"Mod++"` 被错误判定为非法组合键（返回 `null`）。
  3. **可视化行内数学末尾键入 `$` 破坏公式定界符**：
     - 真机 CDP 复现：在可视化模式 `$x<|>$` 末尾按习惯键入 `$` 闭合公式时，`js-math-delim` 在 `ctx.inMath === true` 且非空时返回 `null`，`VisualEditSession.commitTextInput` 随后回退为纯文本插入 `$`，直接将公式破坏为 `$x$<|>$`。

---

## 2. 目标语义与方案

1. **建立单一焦点不变量（`src/editor/visual/visualMathInteractions.ts`）**：
   - 在 `VisualMathInteractionPlugin` 中新增同步焦点收敛方法 `syncProxyFocus(view)`：当 `visualField.active` 为真、非只读且 `document.activeElement === view.contentDOM` 时，立即置 `wantsFocus = true` 并同步聚焦 `.sl-visual-proxy`。
   - 同时在 `view.contentDOM` 上挂载 `focus` 监听器（于 `destroy()` 卸载）并在 `update()` 中同步调用 `syncProxyFocus(view)`，从源头消除焦点滞留与异步窗口期。
2. **统一跨平台 `Ctrl`/`Mod` 语义与 `+` 主键解析（`src/input/keybindUtils.ts`、`src/input/ruleEngine.ts`、`src/editor/smartInput.ts`）**：
   - 修正 `normalizeKeyCombo` 尾随 `+` 解析（支持 `"+"`、`"Ctrl++"`、`"Mod++"`、`"Alt++"` 等）。
   - 在 `keybindUtils.ts` 新增纯函数 `expandPlatformComboVariants(combo, isMac)` 与 `normalizeComboForPlatform(combo, isMac)`：在非 macOS 平台（`!isMac`）下将 `Ctrl` 与 `Mod` 视为等价物理主键，保持 macOS 下 `Mod`（Cmd）与 `Ctrl` 严格区分。
   - `matchesKeyEventCombo` 与 `tryExecuteSmartInputKeydown`（含单热键、确认键、二段和弦前缀与完整和弦）统一复用上述纯函数，规则编译层保持平台无关。
3. **可视化行内数学末尾 `$` 顺滑跳出（`src/editor/visual/visualEditSession.ts`）**：
   - 在 `VisualEditSession.commitTextInput` 中，当非粘贴且输入为单字符 `"$"`、处于已闭合的非空行内数学块末尾（`!region.isBlock && region.isClosed && sel.head === region.contentTo`）、非转义 `\$` 且不在 `\text{}` 文本槽内时，将光标原子移至 `region.blockTo`（自然退出可视化模式并由销毁焦点交接回归编辑器），保留 `\$` 转义输入与空对 `$|$` 升级为 `$$` 的既有语义。
4. **递增内部版本号**：
   - 将 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 从 `"154"` 更新为 `"155"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_068.md`：本计划文档。

### 修改
- `src/editor/visual/visualMathInteractions.ts`：新增 `contentDOM` `focus` 监听与 `update()` 同步 `.sl-visual-proxy` 焦点收敛。
- `src/input/keybindUtils.ts`：修复 `+` 主键解析，新增 `normalizeComboForPlatform` 与 `expandPlatformComboVariants`，并在 `matchesKeyEventCombo` 中统一复用。
- `src/editor/smartInput.ts`：热键、确认键与二段和弦查找统一通过 `expandPlatformComboVariants` 兼容非 macOS 平台 `Ctrl+` 配置。
- `src/editor/visual/visualEditSession.ts`：行内可视化数学末尾键入未转义 `$` 时平滑跳出闭合 `$`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 从 `"154"` 递增至 `"155"`。
- `tests/`：补充快捷键跨平台/`+` 主键、智能输入 `Ctrl+` 热键/和弦以及可视化数学 `$` 闭合跳出与焦点收敛自动化单测。

### 删除
- 无。

---

## 4. 验证方式

1. 通过 `tools/gemini-console` 执行全量 `verify`（`typecheck`、`test`、`lint`、`build`）全部通过，且产物 `main.js` 未内联外部依赖。
2. 通过 `tools/gemini-console` 部署热重载至 `TestObsidian`，运行既有 `tools/obs-debug/scenarios/smoke.json` 与新增真机输入回归剧本（覆盖 `$(<|>)$` 连续 `/a`、`$<|>$` 连续 `;;a+...`、`$x<|>$` 键入 `$` 顺滑跳出、以及 `contentDOM` 重获焦点后立即键入不漏字），确认零报错且执行 `obs_clean` 无残留。

---

## 5. 回退方案

- 本次改动仅涉及输入快捷键解析、可视化焦点同步与行内 `$` 退出，均无持久化格式变更；若需回退，直接 `git revert` 对应提交即可完整恢复至 `154_pl_67`。
