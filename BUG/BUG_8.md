# BUG 8 — 可视化 CM6 大重构（二）：代理输入白名单协议、统一 IME 与事务剪贴板

- **所属阶段**：Phase 6 — 可视化 CM6 集成层重构
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：5 项（**High 1** / **Medium 3** / **Low 1**：`VE-02`、`VE-08`、`VE-09`、`VE-11`、`E-08`）
- **前置依赖**：[BUG_5.md](BUG_5.md)（统一 IME 与键盘路由约定）、[BUG_7.md](BUG_7.md)（`runtime.activeSession` 与稳定会话生命周期）
- **解除阻塞**：彻底根除移动端/桌面端 IME 合成态误拦截、非退格清空误删公式、Gboard 预测词失焦丢失、剪切失败丢数据，以及关闭智能退格后空公式死锁问题。
- **改动影响域**：`src/editor/visual/{proxyInputProtocol,visualProxyAdapter,visualKeyboardController,visualEditSession}.ts`、`src/main.ts`；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么拒绝逐项打补丁
这 5 项缺陷全部落在“隐藏代理 `<textarea>` 模拟原生编辑协议”的边界上，根因高度集中：
1. **代理层的 IME 合成态与公共守卫断链**（`VE-02`、`E-08`）：`VisualProxyAdapter` 自己维护 `this.composing` 却既没传给 `VisualKeyboardController`，也没接入 `isImeComposingEvent`（漏 `keyCode === 229`）；`VisualEditSession` 的选区删除命令入口也漏查 `view.composing` 与 proxy 合成态。
2. **`proxyInputProtocol` 用反面猜测替代显式白名单**（`VE-09`）：只要 `rawValue.length === 0 && !isPaste` 就一律当成 `backspace`，把 `deleteContentForward` / `deleteByCut` / 撤销清空哨兵误当退格删左侧公式；未防无配对 `insertCompositionText`；`blur` 时粗暴清空尚未上屏的 Gboard 组合文本。
3. **非事务剪切：先删文档、再异步写剪贴板且吞错**（`VE-11`）：`VisualKeyboardController` 在 `Mod+X` 时拦截原生 `cut`、同步删选区、再异步 `void writeClipboardText(copied)` 并静默忽略失败，造成无提示数据丢失与 `Mod+X` → `Mod+V` 竞态。
4. **结构契约被功能开关误伤 + 静态 i18n 注册**（`VE-08`、`E-08`）：关掉「智能退格」后 `deleteBackwardFallback` / `deleteForwardFallback` 遇空公式 `$|$`/`$$|$$` 直接 return 导致死锁；命令面板名称在 `onload()` 静态求值，切语言不刷新。

### 核心极简重构设计
1. **全链路接入公共 `isImeComposingEvent` + `runtime.isActiveProxyComposing(view)`**：
   - `VisualProxyAdapter` 暴露只读 `isComposing()`，经 `VisualMathRuntime` 供外部命令（如 `smart-backspace`）零耦合查询；
   - `VisualProxyAdapter.keydown` 与 `VisualKeyboardController.handleKeydown` 统一改调 `isImeComposingEvent(event, view, this.composing)`（删掉各处手写 `event.isComposing || event.key === "Process"`），`executeVisualDeleteSelectionIfInsideMath` 同步校验 `view.composing || runtime.isActiveProxyComposing(view)`（`VE-02`、`E-08` 一次清净）。
2. **严格白名单 `proxyInputProtocol` + `blur` 合成提交**：
   - **删除** `rawValue.length === 0 && !isPaste` 泛判退格逻辑：仅在 `inputType === "deleteContentBackward"` 或（`inputType === ""` 兼容老旧无 `inputType` 宿主且原哨兵被删空）时判定 `backspace`，显式忽略 `deleteContentForward` / `deleteByCut` / `historyUndo` / `historyRedo`；
   - `classifyProxyInput` 新增 `isEventComposing` 与 `inputType === "insertCompositionText"` / `"deleteCompositionText"` 守卫，彻底屏蔽未先发 `compositionstart` 的三星/Android 无配对合成事件；
   - `blur` 期间若 `this.composing === true` 且 `stripProxySentinel(el.value)` 非空，优先将未上屏预测词以单步事务提交（而非静默丢弃），再重置哨兵（`VE-09`）。
3. **写后删事务化剪切（复用 `canCommitAsyncVisualPaste` 同款状态比对思想）**：
   - `Mod+X` 先调用 `getCopyText()` 获取 LaTeX，等待 `writeClipboardText(copied)` 返回 `true` 且校验 `doc` / `selection` 未变化、会话未销毁后，才执行 `deleteSelection()`；剪贴板写入失败时保留选区并给出简短 `Notice` 提示（`Mod+C` 失败同理给出提示而非静默吞错），彻底消灭丢数据风险（`VE-11`）。
4. **空公式删除收归可视编辑基元 + 动态语言命令名**：
   - `VisualEditSession` 中，空公式（`contentFrom === contentTo`）的 `Backspace` / `Delete` 退出与整对清除收归为基础会话不变量，不再依赖 `smartBackspace.isEnabled()` 开关（`VE-08`）；
   - `main.ts` 在语言切换回调时刷新已注册命令的展示名称（`E-08`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| 接入公共 `isImeComposingEvent` + `runtime.isActiveProxyComposing` | `VE-02`、`E-08`（IME 部分） |
| 严格 `inputType` 白名单 + 无配对合成拦截 + `blur` 提交预测词 | `VE-09` |
| 写后删事务化剪切 + 失败提示 | `VE-11` |
| 空公式删除基元独立于 `smartBackspace` 开关 + 语言切换同步命令名 | `VE-08`、`E-08`（i18n 部分） |

---

## 二、涉及文件清单

- **重构**：
  - [src/editor/visual/proxyInputProtocol.ts](../src/editor/visual/proxyInputProtocol.ts)
  - [src/editor/visual/visualProxyAdapter.ts](../src/editor/visual/visualProxyAdapter.ts)
  - [src/editor/visual/visualKeyboardController.ts](../src/editor/visual/visualKeyboardController.ts)
  - [src/editor/visual/visualEditSession.ts](../src/editor/visual/visualEditSession.ts)
  - [src/editor/visual/visualMathField.ts](../src/editor/visual/visualMathField.ts)（暴露 `isActiveProxyComposing`）
  - [src/main.ts](../src/main.ts)（语言切换刷新命令名称）
- **测试目录**：`tests/editor/`

---

## 三、涵盖缺陷全量明细（5 项）

### VE-02｜High｜Confirmed｜`VisualProxyAdapter` 未向键盘控制器传递 `this.composing`，且未拦截 `keyCode === 229`
- **位置**：[src/editor/visual/visualProxyAdapter.ts:132-149](../src/editor/visual/visualProxyAdapter.ts#L132-L149)、[src/editor/visual/visualKeyboardController.ts:148-150](../src/editor/visual/visualKeyboardController.ts#L148-L150)
- **复现输入**：Safari / iOS WKWebView 或部分桌面 IME 组合态下 `event.isComposing === false`、`keyCode === 229` 且 `this.composing === true`。
- **根因**：未传递 `this.composing`，也未检查 `keyCode === 229`。
- **影响**：组合输入期间误拦 `Enter` / `Backspace` / 方向键破坏公式。

### VE-08｜Medium｜Confirmed｜关闭 `smartBackspace` 后无法在可视模式退格删除空公式 `$|$` / `$$|$$`
- **位置**：[src/editor/visual/visualEditSession.ts:310-323,363-375](../src/editor/visual/visualEditSession.ts#L310-L323)
- **复现输入**：关闭「智能退格」，进入 `$|$` 或 `$$|$$` 按 `Backspace` / `Delete`。
- **根因**：回落函数遇 `head === contentFrom === contentTo` 直接返回。
- **影响**：无法通过退格或前删移除空公式。

### VE-09｜Medium｜Confirmed｜`proxyInputProtocol` 对空值 `input` 泛判为退格、漏防未成对合成输入，且 `blur` 丢弃未上屏文本
- **位置**：[src/editor/visual/proxyInputProtocol.ts:156-182](../src/editor/visual/proxyInputProtocol.ts#L156-L182)、[src/editor/visual/visualProxyAdapter.ts:112-117,190-200](../src/editor/visual/visualProxyAdapter.ts#L112-L117)
- **复现输入**：1) `deleteContentForward` / `deleteByCut` 清空哨兵；2) 无 `compositionstart` 直接发 `insertCompositionText`；3) Gboard 组合预测词态失焦。
- **根因**：空值泛判退格、未拦截 `insertCompositionText`、`blur` 直接重置清空。
- **影响**：误删左侧对象、重复上屏、预测词静默丢失。

### VE-11｜Medium｜Confirmed｜`Mod+X`（剪切）在未确认剪贴板写入成功前同步删除选区并吞错
- **位置**：[src/editor/visual/visualKeyboardController.ts:211-224](../src/editor/visual/visualKeyboardController.ts#L211-L224)、[src/editor/visual/proxyInputProtocol.ts:91-101](../src/editor/visual/proxyInputProtocol.ts#L91-L101)
- **复现输入**：剪贴板写入受限/拒绝时按 `Mod+X`，或紧接 `Mod+V`。
- **根因**：先同步删文档再异步写剪贴板并吞错。
- **影响**：无提示数据丢失或粘贴旧内容竞态。

### E-08｜Low｜Confirmed｜`smart-backspace` 命令在可视化选区删除路径缺 IME 守卫；切语言后命令面板名称不更新
- **位置**：[src/main.ts:90-92,193-228](../src/main.ts#L193-L228)、[src/editor/visual/visualEditSession.ts:156-167](../src/editor/visual/visualEditSession.ts#L156-L167)
- **复现输入**：可视选区 IME 合成态触发 `smart-backspace`；或设置页切换中英文。
- **根因**：选区删除命令漏查 `view.composing` / proxy 合成态；命令名称仅在 `onload()` 静态求值。
- **影响**：合成态误删选区；命令面板语言滞后。

---

## 四、不变量与验收清单

1. **自动化单测（`tests/editor/`）**：
   - `proxyInputProtocol` 白名单测试：`deleteContentForward` / `deleteByCut` / `historyUndo` 清空哨兵返回 `ignore`，`insertCompositionText` 无配对返回 `ignore`；
   - `VisualProxyAdapter` / `VisualKeyboardController` 测试：`this.composing === true` 或 `keyCode === 229` 放行按键，`blur` 时提交未上屏合成词；
   - 事务剪切测试：模拟 `writeClipboardText` 返回 `false` 时文档选区保持原样不丢失，返回 `true` 且文档未变时精准删除；
   - 关闭 `smartBackspace` 时可视空公式 `$|$` / `$$|$$` 按 `Backspace`/`Delete` 正常清除；语言切换后命令名同步更新。
2. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 实测可视模式剪切/复制/粘贴、关闭智能退格删除空公式及中文 IME 组合输入无误拦。
