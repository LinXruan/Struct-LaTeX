# PLAN 123 — 消除 styles.css 中 :has(.math-block) 性能警告

日期：2027-01-02

## 1. 需求与根因

- **需求**：消除 `community.obsidian.md` 预发布安全检测（`Review branch` on `main` @ `7d9c7c3`）新增的 `CSS LINT` 性能警告，使警告数恢复至与 `1.2.7` 一致的 4 条（3 条 `SOURCE CODE` + 1 条 `CSS LINT`），解除 `1.3.0` 发布阻塞。
- **根因**：提交 `2279fb9`（`201_pl_116`）在 [styles.css](../../../styles.css) 第 1941、1942、1945、1946 行使用 `:has(.math-block)` 过滤 `.sl-visual-block` / `.sl-passive-block` 后紧邻的 `.cm-embed-block` 与 `.cm-preview-code-block`，以避免误隐藏表格、Callout 与普通嵌入块；Obsidian 社区市场 CSS Lint 明确上报：
  `Avoid :has — it can cause significant performance issues due to broad selector invalidation.`

## 2. 目标语义与方案

1. **保留纯 CSS 零延迟隐藏**：保留 `styles.css` 中不带 `:has` 的 4 条选择器（`.sl-visual-block + .math-block`、`.sl-visual-block + .cm-embed-block.cm-math` 及 `.sl-passive-block` 对应两行），并新增 `.cm-editor.sl-visual-block-active .sl-visual-native-hidden.sl-visual-native-hidden { display: none; }`（与源码预览的 `sl-native-block-preview-hidden` 隔离，避免双系统互相覆盖状态）。
2. **移除全部 4 行 `:has(.math-block)` 选择器**：改由独立小模块 `src/editor/visual/visualNativeBlockSuppressor.ts` 在 `hasBlockWidget` 为真时管理 `sl-visual-native-hidden`：
   - 仅遍历 `view.contentDOM.children`（绝不触碰嵌套表格/Callout 编辑器内部 DOM），查找 `.sl-visual-block` / `.sl-passive-block` 的紧邻 `nextElementSibling`；
   - 直接复用 `src/editor/blockMathNativeSuppressor.ts` 的 `isNativeLivePreviewCandidate` 判定候选原生数学块（严格排除 `.cm-table-widget`、`.cm-callout`、`.markdown-embed`、`.internal-embed`、`.cm-html-embed` 及内含这些非数学节点的包装器），对命中元素增删 `sl-visual-native-hidden`；
   - 仅在 `hasBlockWidget` 为真时挂载 `MutationObserver`（`childList: true, subtree: true`），忽略 `.sl-visual-math` / `.sl-passive-math` 内部变化（避免光标/渲染微任务自激），同步捕获异步插入或延迟填充 `.math-block` / 嵌套非数学节点的包装器，在 `hasBlockWidget` 转假或 `destroy()` 时立即断开观察并清理全部标记类。
3. **接线**：在 `src/editor/visual/visualMathInteractions.ts` 的 `constructor`、`update` 与 `destroy` 中调用 `VisualNativeBlockSuppressor.sync(hasBlockWidget)` / `destroy()`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_121~130/PLAN_123.md`：本计划文档。
- `src/editor/visual/visualNativeBlockSuppressor.ts`：可视化/被动块级公式紧邻原生包装容器抑制器（复用 `isNativeLivePreviewCandidate`）。
- `tests/editor/visualNativeBlockSuppressor.test.ts`：覆盖纯包装数学块隐藏、表格/Callout/普通嵌入保护、多块同步更新、延迟子孙填充与非激活/销毁清理。

### 修改
- `styles.css`：移除第 1941、1942、1945、1946 行的 4 条 `:has(.math-block)` 选择器，新增 `.cm-editor.sl-visual-block-active .sl-visual-native-hidden.sl-visual-native-hidden`。
- `src/editor/visual/visualMathInteractions.ts`：接入 `VisualNativeBlockSuppressor`。

### 删除
- 无。

## 4. 验证方式

1. 全库搜索确认 `styles.css` 不再包含 `:has(`。
2. `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 基线零新增）与 `npm run build` 全部通过，产物 `main.js` 未内联外部依赖。
3. 执行 `tools/deploy_pc.bat --no-pause --skip-build` 同步到 `TestObsidian`，运行 `node tools/obs-debug/cli.mjs` 独立分身回归剧本（含 `visual-math` 与 `extreme-containers`）确认无双渲染、无误隐藏表格/Callout、控制台零报错。
4. （提交推送后）在 `community.obsidian.md` 重新触发 `Review branch`，确认 `CSS LINT` 仅剩既有的 `text-decoration` 1 条警告（总 Warning 恢复至 4 条）。

## 5. 回退方案

删除 `src/editor/visual/visualNativeBlockSuppressor.ts` 与对应单测，还原 `src/editor/visual/visualMathInteractions.ts` 与 `styles.css` 的改动即可恢复原状。
