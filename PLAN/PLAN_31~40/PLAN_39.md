# PLAN 39 — 所见即所得公式选区功能与移动端系统默认光标候选项

日期：2026-12-13

## 1. 需求与根因

1. **当前所见即所得不支持选区**：
   - `src/editor/visual/visualMathField.ts` 遇到 `!sel.empty` 即返回 `EMPTY_FIELD_VALUE`，任何公式内选区都会立刻卸载 `VisualMathWidget` 并暴露 LaTeX 源码；
   - `src/editor/visual/visualInputBridge.ts` 在 `!sel.empty` 时早退（导致选区态下 `Backspace`/`Delete`/输入/粘贴乃至 `Ctrl+Z` 均失效），`visualMathWidget.ts` 亦未绑定 `copy`/`cut` 事件。
2. **移动端光标长按无法呼出系统默认候选项（粘贴/全选/复制/剪切/剪贴板）**：
   - `.sl-visual-math` 为 `contenteditable="false"` + `user-select: none`，而唯一可编辑节点 `<textarea class="sl-visual-proxy">` 为 `width: 1px; opacity: 0; pointer-events: none;`，移动端长按无法命中真实可编辑 DOM，Android WebView / iOS WKWebView 不会弹出系统原生编辑菜单。
3. **需求边界（已与用户确认）**：
   - **宿主与上下标（如 `x_{1}^{2}`）**：采用纯兄弟独立可选粒度（可单选 `x` 原地替换为 `y_{1}^{2}`，再步进选 `x_{1}`；删除/剪切严格按视觉选区删除并沿用悬空分隔空白吞并）；
   - **选区包裹（Wrap）**：本期不考虑，有选区时输入/粘贴/回车统一执行单步原子替换；
   - **公式边界与全选上限**：`Shift + ←/→` 及公式内拖拽到达公式首尾时**留在公式内**不误爆源码；`Ctrl/Cmd + A` 三级递进（当前单元格/槽位 → 整个公式 → 交还 Obsidian 全选整篇文档）；
   - **跨端适配**：支持桌面端与移动端（Android 真机实测 + 兼顾 iOS WKWebView 适配），移动端光标/选区候选项菜单调用**系统默认**而非自绘工具条。

---

## 2. 目标语义与方案

### 2.1 纯逻辑层：`src/visual/selectionModel.ts`（零 Obsidian / DOM 依赖）

1. **容器与原子单元划分**：
   - 将 `MathTree` 递归映射为统一槽位容器（`root`、各 `BracketObject` 的非原始参数 `Slot`、`\text{...}` 文本槽）；
   - 非文本槽按兄弟对象切分 `SelectableUnit`（不可见修饰词 `\limits` 等随前驱实体合并，与 `CaretStop` 严格同边界），文本槽按字符/单空格切分。
2. **LCA 结构化选区规整（`resolveStructuralSelection`）**：
   - 同槽选区对齐到覆盖 `[min(a,b), max(a,b)]` 的最紧连续完整对象区间；
   - 跨槽选区（如 `\frac` 分子→分母、子槽→外层）沿父链求最近公共祖先（LCA），自动将跨槽端提升为完整父 `BracketObject`，确保选区对应的 LaTeX 语法始终完整闭合。
3. **结构化键盘扩选、分级全选与语义点选**：
   - `stepStructuralSelection`：`Shift + ←/→` 同槽按兄弟对象整块跨选（不钻入括号内部），触达槽边界时向父槽提升一整级选中父括号，触达根级边界时停在公式内；
   - `resolveVisualSelectAll`：单元格/槽位 → 整个公式 → 返回 `{ kind: "document" }` 交还 Obsidian 全选整篇文档；
   - `resolveObjectSelectionAtOffset`：供桌面双击与移动端长按字符使用（`\text{}` 选词、数学态合并连续数字或选中单个符号/词/括号）。
4. **选区删除跨度、剪贴板净化与视觉高亮行切分**：
   - `resolveSelectionDeleteSpan`：删除范围达容器末尾时自动吞并紧邻前驱尾随空格，避免 `$a + $` 渲染破损；
   - `extractSelectionLatex`：文本槽原样输出，数学槽去除末端无意义分隔空格；
   - `collectSelectedVisualRuns`：按 `\\` 拆分为逐视觉行 marker 列表（递归包含括号子孙 marker），供几何层无重渲染绘制。

### 2.2 几何与交互层：`selectionGeometry.ts`、`visualSelectionOverlay.ts`

1. **选区几何测量（`src/editor/visual/selectionGeometry.ts`）**：
   - 复用 `MeasuredGeometry.rects` 计算逐行紧致高亮矩形（保证最小局部字号高度，并为无独立 DOM marker 的 `'` 等提供停靠点区间兜底）、总包围框及起止视觉端点 `startCaret` / `endCaret`。
2. **视觉选区层、移动端拖拽手柄与系统菜单代理（`src/editor/visual/visualSelectionOverlay.ts`）**：
   - **零 MathJax 重渲染**：选区变化仅更新 `.sl-visual-selection-layer` 的矩形 DOM 与手柄位置，有选区时隐藏闪烁光标；
   - **桌面端指针**：支持左键拖拽选区（含在未激活公式上直接按下拖拽）、`Shift+点击` 扩选、双击选对象、三击全选槽/公式、单击折叠，右键不拦截交由 `proxyEl` 弹出默认菜单；
   - **移动端触控与系统默认候选项（Android + iOS）**：
     - **空光标态**：将 `proxyEl` 锚定于视觉光标正中（触控态提供 `28px × max(30px, caretH)` 隐形热区，`opacity: 1` + 透明文字/透明背景/透明原生光标、`pointer-events: auto`、`user-select: text`、`-webkit-touch-callout: default`），不阻止 `touchstart`/`contextmenu`，长按光标处直接唤起系统默认「粘贴 / 全选 / 剪贴板」菜单，且菜单精准悬停于视觉光标上方；短点热区外则正常移动视觉光标；
     - **有选区态**：支持通过系统「全选」、长按非光标字符（~420ms 无位移）或双击进入选区；在起止端点显示精准贴合二维排版的自定义触控拖拽手柄（`touch-action: none`），拖动期间暂折 `proxyEl` 避免系统原生水滴叠影；选区稳定后 `proxyEl` 覆盖高亮区并镜像同步选中文本（非全选时外包 `\u200B` 哨兵），长按/点击选区即呼出系统默认「剪切 / 复制 / 粘贴 / 全选」菜单；
     - 通过 `proxyEl` 的 `selectionchange` / `select`（配程序同步防重入标记）响应系统菜单的「全选」，通过原生 `copy` / `cut` / `paste` 事件完成全端统一剪贴板桥接；
     - 过滤触控后 700ms 内浏览器合成的 `mousedown`，兼容 iOS WKWebView 聚焦与点击回落。

### 2.3 CM6 状态场、输入桥接、命令与样式

- `src/editor/visual/visualMathField.ts`：单选区完全落在同一闭合公式 `[contentFrom, contentTo]` 内时保持 `VisualMathWidget` 激活并透传选区区间，跨公式边界时自动交还 CM6 原生选区；捕获阶段支持非活动公式按下即衔接拖拽；
- `src/editor/visual/visualMathWidget.ts`：扩展 `VisualMathWidgetData`、`eq` 与 `updateDOM`，接入选区层、手柄、`copy`/`cut`/`selectionchange` 及系统菜单代理定位；
- `src/editor/visual/visualInputBridge.ts`：解除 `!sel.empty` 阻断，补齐选区态 `Undo`/`Redo`、`Shift+方向键/Home/End`、`Ctrl/Cmd+A`（含 3 级交还文档全选）、无 Shift 方向键/`Esc` 折叠、`Backspace`/`Delete`/`Enter`/输入/粘贴原子替换、`copy`/`cut` 辅助函数，及 `classifyProxyInput` 对选区镜像退格的精确分类；
- `src/main.ts`：移动端工具栏结构删除命令在视觉选区激活时同步执行视觉选区删除；
- `styles.css`：新增选区高亮层（`var(--text-selection)`）、移动端左右水滴手柄、透明可交互 `proxyEl` 与 `::selection` 隐藏规则；
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 由 `"135"` 递增至 `"136"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_31~40/PLAN_39.md`：本计划文档。
- `src/visual/selectionModel.ts`：纯结构化选区规整、步进、分级全选与语义点选。
- `src/visual/selectionOps.ts`：选区删除/替换跨度、剪贴板净化与视觉高亮行收集。
- `src/editor/visual/selectionGeometry.ts`：选区视觉高亮矩形与起止手柄坐标计算。
- `src/editor/visual/visualSelectionOverlay.ts`：选区高亮 DOM、移动端双水滴手柄、桌面/触控指针手势控制器与 `proxyEl` 系统默认菜单镜像同步。
- `tests/visual/selectionModel.test.ts`：结构化选区全套纯逻辑单测。

### 修改
- `src/editor/visual/visualMathField.ts`：允许公式内非空单选区保持视觉激活并传递选区，衔接未激活公式直接拖拽。
- `src/editor/visual/visualMathWidget.ts`：集成选区层、原生 `copy`/`cut`/`selectionchange` 桥接与零重渲染更新。
- `src/editor/visual/visualInputBridge.ts`：支持选区态键盘导航、三级全选、撤销重做、删除/替换/剪贴板与代理选区镜像输入分类。
- `src/main.ts`：结构删除命令兼容视觉选区激活态。
- `styles.css`：选区高亮、移动端拖拽手柄及 `proxyEl` 透明系统菜单热区样式。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"136"`。
- `tests/visual/geometryMap.test.ts`：补充 `computeSelectionOverlay` 几何单测。
- `tests/visual/mobileVisualBridge.test.ts`：补充代理选区镜像退格/替换与系统全选检测单测。

---

## 4. 验证方式

1. **自动化校验**：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build` 全部通过，且产物 `main.js` 未内联 `obsidian` / `@codemirror/*` / `@lezer/*`。
2. **同步测试仓库供真机验收**：将 `manifest.json`、`main.js`、`styles.css` 同步至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\`：
   - 桌面端：公式内鼠标拖拽（含从未激活公式直接拖选）、`Shift+点击`、双击/三击、`Shift+方向键/Home/End`（跨分式/上下标 LCA 自动提升、公式边界内停靠）、三级 `Ctrl+A`（槽内→公式→整篇笔记）、`Ctrl+C/X/V`、`Backspace`/`Delete`/输入替换、右键系统菜单、`Ctrl+Z` 一步撤销均正常且零重渲染闪烁；
   - 移动端（Android 真机 + iOS 规则兼容）：长按光标弹出系统默认「粘贴 / 全选 / 剪贴板」菜单且定位贴合光标；点「全选」或长按公式符号进入选区并显示精准双拖拽手柄；拖动双柄平滑调整二维公式选区不触发页面滚动；点击/长按高亮区弹出系统默认「剪切 / 复制 / 粘贴 / 全选」菜单；软键盘退格/输入/快捷栏按钮正常且不破坏页面滚动。

---

## 5. 回退方案

- 本次仅新增 `src/visual/selectionModel.ts`、`src/editor/visual/selectionGeometry.ts`、`src/editor/visual/visualSelectionOverlay.ts` 并增量扩展 `src/editor/visual/*`、`src/main.ts` 与 `styles.css`，不改变现有解析树、数据格式或配置结构；如需回退，删除新增文件并 `git checkout` 修改文件后重新构建即可恢复至 `135_pl_38`。
