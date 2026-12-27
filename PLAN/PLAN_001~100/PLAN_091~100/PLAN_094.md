# PLAN 94 — 可视化 CM6 大重构（二）：代理输入白名单协议、统一 IME 与事务剪贴板（BUG 8）

日期：2026-12-25

## 1. 需求与根因

解决 `BUG/BUG_8.md` 中的全部 5 项缺陷（`VE-02`、`VE-08`、`VE-09`、`VE-11`、`E-08`），以统一原语替代局部特判补丁，彻底收口可视化隐藏代理 `<textarea>` 协议与编辑器命令层边界：

1. **代理层 IME 合成态与公共守卫断链（`VE-02`、`E-08`）**：`VisualProxyAdapter` 内部维护 `this.composing` 却未传递给 `VisualKeyboardController`，也未统一改调公共 `isImeComposingEvent`（漏防 `keyCode === 229`）；`executeVisualDeleteSelectionIfInsideMath` 与 `smart-backspace` 命令在可视选区删除路径缺 `view.composing` 与 proxy 合成态校验。
2. **`proxyInputProtocol` 反面猜测退格 + 无配对合成漏洞 + `blur` 丢弃未上屏预测词（`VE-09`）**：`classifyProxyInput` 以 `rawValue.length === 0 && !isPaste` 泛判退格，把 `deleteContentForward` / `deleteByCut` / `historyUndo` 清空哨兵误当退格；未屏蔽无前置 `compositionstart` 的 `insertCompositionText` / `deleteCompositionText` 或 `event.isComposing`；`blur` 时粗暴重置清空尚未上屏的 Gboard 组合文本。
3. **非事务剪切：先删文档、再异步写剪贴板且静默吞错（`VE-11`）**：`VisualKeyboardController`（`Mod+X`）与 `visualActionMenu`（右键菜单/浮动胶囊）在未确认 `writeClipboardText` 成功前即同步删文档并静默吞错，造成剪贴板拒绝时无提示数据丢失与 `Mod+X` → `Mod+V` 竞态。
4. **空公式删除契约受 `smartBackspace` 开关误伤 + 命令名静态注册（`VE-08`、`E-08`）**：关闭「智能退格」后 `deleteBackwardFallback` / `deleteForwardFallback` 遇空公式 `$|$` / `$$|$$` 直接返回形成死锁；`main.ts` 中命令面板名称仅在 `onload()` 静态求值，切换中英文后不刷新。

## 2. 目标语义与重构方案

### 2.1 全链路接入公共 `isImeComposingEvent` + `isVisualProxyComposing`（消解 `VE-02`、`E-08` IME 部分）
- `VisualProxyAdapter` 暴露只读 `isComposing()`；`VisualActiveSessionHandle` 新增 `isProxyComposing()` 并由 `VisualWidgetSession` 实现；`VisualMathRuntime` 暴露 `isActiveProxyComposing(view)`，同时通过模块级 `WeakMap<EditorView, VisualMathRuntime>` 导出零耦合查询函数 `isVisualProxyComposing(view)`（随 `attachView` / `detachView` 维护）。
- `VisualProxyAdapter.keydown` 与 `VisualKeyboardController.handleKeydown(event, proxyComposing)`、`shouldBypassObsidianRootScope(event, isMac)` 全部统一改调 `isImeComposingEvent(...)`，删除各处手写 `event.isComposing || event.key === "Process"`，补齐 `keyCode === 229` 与 `this.composing` 放行。
- `executeVisualDeleteSelectionIfInsideMath` 与 `main.ts` 的 `smart-backspace` 命令同步校验 `view.composing || isVisualProxyComposing(view)`。

### 2.2 严格白名单 `proxyInputProtocol` + `blur` 合成提交（消解 `VE-09`）
- 在 `proxyInputProtocol.ts` 删除 `rawValue.length === 0 && !isPaste` 泛判退格逻辑：
  - 仅在 `inputType === "deleteContentBackward"` 或（`inputType === "" && rawValue.length === 0` 兼容老旧无 `inputType` 宿主）时返回 `backspace`；
  - 显式忽略 `deleteContentForward` / `deleteByCut` / `deleteByDrag` / `historyUndo` / `historyRedo`；
  - `classifyProxyInput` 新增可选参数 `isEventComposing = false`，并屏蔽 `insertCompositionText` / `deleteCompositionText`（导出 `isProxyCompositionInput` 供 `VisualProxyAdapter` 在 `ignore` 分支保留进行中的组合缓冲区而不重置哨兵）；`beforeinput` 同步传入 `this.composing || Boolean(event.isComposing)`。
- `VisualProxyAdapter.blur` 期间若 `this.composing === true`：先复位 `this.composing = false`，提取 `stripProxySentinel(el.value)` 并 `resetProxyTextarea(el)`，若非空则通过 `createEditSession().commitTextInput(pending, false)` 以单步事务提交未上屏预测词，避免后续 `compositionend` 重复提交或文本丢失。

### 2.3 写后删事务化剪切与失败提示（消解 `VE-11`）
- 在 `proxyInputProtocol.ts` 新增纯守卫 `canCommitAsyncVisualCut`（与 `canCommitAsyncVisualPaste` 对称，校验 `destroyed`、`readOnly`、`viewDestroyed`、`doc` 与 `selection` 一致性）。
- 在 `VisualEditSession` 新增统一的 `copyOrCutSelectionAsync(mode, options)`，先 `getCopyText()` 并快照 `expectedDoc` / `expectedSelection`，等待 `writeClipboardText` 返回 `true` 且通过 `canCommitAsyncVisualCut` 后再执行 `deleteSelection()`；写入失败时保留选区并弹出简短 `Notice`（新增 i18n 键 `notice.clipboardCopyFailed` / `notice.clipboardCutFailed`）。
- 删除不安全的同步 `VisualEditSession.cutSelection()`：`VisualKeyboardController`（`Mod+C` / `Mod+X`）与 `visualActionMenu`（`onCopy` / `onCut`）统一改调 `copyOrCutSelectionAsync`；`VisualProxyAdapter` 原生 `cut` 事件改为先确认 `event.clipboardData` 写入成功后再 `deleteSelection()`。

### 2.4 空公式删除基元独立化 + 语言切换同步刷新命令名（消解 `VE-08`、`E-08` i18n 部分）
- `VisualEditSession` 新增私有基元 `deleteEmptyRegionIfApplicable()`：当 `region.isClosed` 且为空公式（`contentFrom === contentTo` 或 `findEmptyMathBlockDeleteSpan` 命中空白块级公式）时原子移除 `[from, to]`，由 `deleteBackwardFallback()` 与 `deleteForwardFallback()` 共同调用，使可视模式空公式删除不再依赖 `smartBackspace` 开关。
- `src/main.ts` 记录 `addCommand(...)` 返回的 `Command` 引用与对应 `I18nKey`（`onunload()` 清空），导出纯辅助 `refreshRegisteredCommandNames` 并在 `onLanguageUpdated()` 时实时同步刷新所有已注册命令的展示名称（兼容 `minAppVersion: 1.4.0` 且保留用户自定义热键）。

## 3. 文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_091~100/PLAN_094.md`
  - `tests/editor/bug8VisualProxyAndClipboard.test.ts`
- **修改**：
  - `src/editor/visual/proxyInputProtocol.ts`（白名单 `classifyProxyInput`、`isProxyCompositionInput`、`canCommitAsyncVisualCut`）
  - `src/editor/visual/visualProxyAdapter.ts`（暴露 `isComposing()`、统一 `isImeComposingEvent`、`blur` 提交预测词、原生 `cut` 写后删）
  - `src/editor/visual/visualKeyboardController.ts`（统一 `isImeComposingEvent`、传递 `proxyComposing`、事务化 `Mod+C`/`Mod+X`）
  - `src/editor/visual/visualEditSession.ts`（IME 守卫、`deleteEmptyRegionIfApplicable()`、`copyOrCutSelectionAsync()`、移除旧 `cutSelection()`）
  - `src/editor/visual/visualActionMenu.ts`（`onCut`/`onCopy` 复用 `copyOrCutSelectionAsync`）
  - `src/editor/visual/visualMathWidget.ts`（`VisualActiveSessionHandle` 新增 `isProxyComposing()`）
  - `src/editor/visual/visualWidgetSession.ts`（实现 `isProxyComposing()`）
  - `src/editor/visual/visualMathRuntime.ts`（暴露 `isActiveProxyComposing(view)` 与 `isVisualProxyComposing(view)`）
  - `src/editor/visual/visualMathField.ts`（重导出 `isVisualProxyComposing`）
  - `src/main.ts`（`smart-backspace` 接入 `isVisualProxyComposing`、语言切换同步刷新命令名）
  - `src/i18n/types.ts`、`src/i18n/en.ts`、`src/i18n/zh.ts`（新增剪贴板复制/剪切失败提示文案）
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` 递增至 `"179"`）

## 4. 验证方式

1. **自动化单测（`tests/editor/bug8VisualProxyAndClipboard.test.ts`）**：
   - `proxyInputProtocol` 白名单：`deleteContentForward` / `deleteByCut` / `historyUndo` / `historyRedo` 清空或还原值均返回 `ignore`，无配对 `insertCompositionText` / `deleteCompositionText` / `isEventComposing: true` 返回 `ignore` 且不重置代理输入框，空 `inputType` 空值仍兼容老旧宿主返回 `backspace`。
   - IME 守卫：`VisualProxyAdapter` / `VisualKeyboardController` 在 `this.composing === true` 或 `keyCode === 229` 下放行按键，`blur` 时提交未上屏组合词且后续 `compositionend` 不重复提交；`executeVisualDeleteSelectionIfInsideMath` 在 `view.composing` 或 `isVisualProxyComposing` 为真时拒绝删除。
   - 事务剪切与失败提示：模拟 `writeClipboardText` 返回 `false` 时文档选区保持原样并弹出 `Notice`；返回 `true` 且文档/选区未变时精准删除；返回 `true` 但期间文档或选区已变化/会话销毁时放弃删除。
   - 空公式删除独立于 `smartBackspace`：关闭 `smartBackspace` 时可视空公式 `$|$`、`$$|$$`、`$$\n|\n$$` 按 `Backspace` / `Delete` 均正常清除。
   - 语言切换命令名刷新：切中英文后已注册命令名称实时更新且保留插件名前缀。
2. **门禁与部署**：执行 `verify deploy=true` 确认 `typecheck`、`test`、`lint`（零新增告警）、`build`、`deploy_pc` 全绿。
3. **真机 CDP 验证**：在 `TestObsidian` 运行 `smoke.json` 与 `visual-math.json`，并实测关闭智能退格删除空公式 `$|$` / `$$|$$`、可视模式剪切/复制/粘贴、中文 IME 组合输入无误拦、语言切换后命令面板名称同步刷新，确认零控制台报错后执行 `obs_clean`。

## 5. 回退方案

若出现回归，可直接回滚本次变更涉及的 `src/editor/visual/`、`src/main.ts`、`src/i18n/`、`src/settings/settingAboutAndSpecial.ts` 与新增单测文件至提交 `40c8e7c`（`178_pl_93`），不影响纯解析层、纯输入层与纯视觉模型层。
