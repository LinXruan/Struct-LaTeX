# PLAN 39 — 所见即所得公式选区功能、双层高亮修复与自研光标交互体系

日期：2026-12-13

## 1. 需求与根因

1. **所见即所得公式选区功能（`136_pl_39` 基础落地）**：
   - 放开 `visualMathField.ts` / `visualInputBridge.ts` 对公式内非空单选区的限制，实现基于 `MathTree` 的 LCA 结构化选区规整、键盘/鼠标/触控选区、三级 `Ctrl+A`、`Backspace`/`Delete`/输入/粘贴原子替换（不做选区包裹）及剪贴板读写。
2. **真机实测暴露的两大问题（`137_pl_39` 专项重构）**：
   - **顶部 16px 双层深紫条纹（截图复现）**：`136_pl_39` 为尝试唤起移动端系统默认菜单，将 `textarea.sl-visual-proxy` 设为 `opacity: 1; pointer-events: auto;` 并铺满选区、内部镜像选中文本，导致 Obsidian 暗色主题 / Chromium 原生 `<textarea>` 在首行 16px 绘制了半透明紫色 `::selection`，与底层 `.sl-visual-sel-rect` 产生双层透明度叠加；此外多行选区相邻视觉行若上下标贴近也可能产生轻微重叠缝。
   - **安卓端引入系统光标的各类兼容性 Bug（用户已实证）**：让触控直接命中 `<textarea>` 会触发 Android WebView 原生光标、错位原生蓝水滴与原生选词引擎，与 MathJax 二维排版及自定义光标/手柄冲突。
3. **重构目标（用户确认）**：
   - 彻底撤回系统光标方案，`textarea.sl-visual-proxy` 回归 `1px; opacity: 0; pointer-events: none;` 纯隐形输入代理；
   - 基于自研视觉光标认真设计完整的移动端与桌面端交互体系（自研单光标水滴拖柄、双选区水滴手柄、移动端浮动操作胶囊、桌面端 Obsidian 原生右键 `Menu`），并完成桌面端真实 Obsidian 验收。

---

## 2. 目标语义与方案

### 2.1 纯逻辑层：`src/visual/selectionModel.ts`、`src/visual/selectionOps.ts`（零 Obsidian / DOM 依赖）

1. **LCA 结构化选区规整（方案 A：宿主与上下标独立可选）**：
   - 同槽选区对齐到最紧连续完整对象区间；跨槽选区（如 `\frac` 分子→分母、子槽→外层）沿父链求最近公共祖先（LCA）向上提升为完整父 `BracketObject`；
   - `Shift + ←/→/Home/End` 在公式外边界停留在公式内；`Ctrl/Cmd + A` 三级递进（单元格/槽位 → 整个公式 → 交还 Obsidian 全选整篇文档）；
   - 删除选区沿用悬空分隔空白吞并防 `$a + $` 破损；替换选区保留末端分隔空白防 `\sin x` 改 `\cos` 粘连成 `\cosx`；按 `\\` 拆分为逐视觉行高亮 marker 列表。

### 2.2 几何无重叠高亮：`src/editor/visual/selectionGeometry.ts`

- 复用 `MeasuredGeometry.rects` 计算逐行高亮矩形、起止端点与总包围盒；
- 新增 `resolveNonOverlappingRowRects`：按垂直位置排序后对相邻行轻微重叠（`prevBottom > nextTop`）以中线夹紧，彻底消除多行跨选时的双层深色接缝。

### 2.3 纯隐形输入代理与全端自研光标/菜单交互

1. **恢复纯隐形 `<textarea class="sl-visual-proxy">`（删除优先）**：
   - `styles.css` 恢复 `width: 1px; height: var(--sl-caret-h, 16px); opacity: 0; pointer-events: none; user-select: none;`，永不被鼠标/手指命中、永不泄漏原生 `::selection` 或原生蓝色水滴；
   - 删除 `ProxyMirrorPlan`、`buildProxyMirrorPlan`、`isProxySystemSelectAll`、代理 `selectionchange`/`select` 监听及 `classifyProxyInput` 中的选区镜像特判；代理永远维持单哨兵 `\u200B`（保障 Android 软键盘退格）；
   - 桌面端 `Ctrl/Cmd+C` 与 `Ctrl/Cmd+X` 直接在 `handleVisualKeydown` 中通过统一剪贴板工具写入干净 LaTeX 源码（`navigator.clipboard.writeText`），`Ctrl/Cmd+V` 继续走原生 `paste` 事件。
2. **新增 `src/editor/visual/visualActionMenu.ts`（移动端浮动操作胶囊 + 桌面端原生右键菜单）**：
   - **纯定位算法 `computeActionPillPosition`**：优先置于光标/选区正上方，上方空间不足时自动翻转至下方（避让水滴手柄），水平自动夹紧于视口安全边距内；
   - **移动端浮动操作胶囊（`VisualActionPill`）**：挂载于 `document.body`（`position: fixed`，不被公式 `overflow-x: auto` 裁切），采用 Obsidian 主题变量（`--background-primary` / `--background-modifier-border` / `--shadow-s`），按钮 `touchstart`/`mousedown` 阻止失焦以保持软键盘与移动端工具栏常驻：
     - 空光标态：`粘贴` | `全选`
     - 有选区态：`剪切` | `复制` | `粘贴` | `全选`
   - **桌面端右键菜单（`showVisualContextMenu`）**：复用 Obsidian 原生 `Menu`（配 Lucide 图标与主题样式），空光标态展示 `粘贴` / `全选`，有选区态展示 `剪切` / `复制` / `粘贴` / `全选`。
3. **自研光标交互体系（`src/editor/visual/visualSelectionOverlay.ts`）**：
   - **移动端空光标态**：
     - 轻点公式定位光标后，在视觉光标下方显示自研**单光标水滴拖柄**（`.sl-visual-caret-handle`，尖端朝上、36px 触控热区、`touch-action: none`），开始打字/滚动/失焦时自动隐藏，不遮挡视野；
     - **拖动光标水滴**：带 20px 上移手指避让偏移，在分式、上下标、矩阵等二维公式中精准滑移光标；
     - **轻点光标水滴**或**在光标附近（≤22px）长按（400ms）**：在光标正上方弹出空光标操作胶囊（`粘贴 | 全选`）。
   - **移动端选区态**：
     - **长按非光标符号（400ms 无位移）**或**双击符号**或点击胶囊「全选」：选中对象/槽位/公式，显示**左右双水滴拖拽手柄**并立即弹出选区操作胶囊（`剪切 | 复制 | 粘贴 | 全选`）；
     - 拖动左右手柄期间自动隐藏胶囊防遮挡，松手后在最新选区位置自动重弹胶囊；轻点已选区域可切换胶囊显隐，轻点选区外自动折叠并切回单光标水滴。
   - **桌面端交互**：
     - 左键单击/拖拽（含未激活公式直接拖选）、`Shift+点击`、双击选对象、三击全选、右键弹出 Obsidian 原生 `Menu`；不显示移动端水滴手柄与浮动胶囊。
4. **国际化与版本号**：
   - `src/i18n/types.ts`、`zh.ts`、`en.ts` 新增 `visual.action.cut` / `copy` / `paste` / `selectAll`；
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增至 `"137"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_039.md`：本计划文档。
- `src/visual/selectionModel.ts`：纯结构化选区规整、步进、分级全选与语义点选。
- `src/visual/selectionOps.ts`：选区删除/替换跨度、剪贴板净化与视觉高亮行收集。
- `src/editor/visual/selectionGeometry.ts`：选区无重叠逐行高亮矩形与起止手柄锚点计算。
- `src/editor/visual/visualActionMenu.ts`：剪贴板封装、纯定位算法、移动端浮动操作胶囊与桌面端 Obsidian 原生右键菜单。
- `src/editor/visual/visualSelectionOverlay.ts`：选区高亮层、自研单光标/双选区水滴手柄与桌面/触控交互控制器。
- `tests/visual/selectionModel.test.ts`：结构化选区全套纯逻辑单测。

### 修改
- `src/editor/visual/visualMathField.ts`：允许公式内非空单选区保持视觉激活并透传选区，衔接未激活公式直接拖拽。
- `src/editor/visual/visualMathWidget.ts`：集成选区层、输入时自动隐藏触控手柄与胶囊、零重渲染更新与 `copy`/`cut`/`paste` 桥接。
- `src/editor/visual/visualInputBridge.ts`：支持选区态键盘导航、三级全选、撤销重做、删除/替换、`Ctrl/Cmd+C/X` 剪贴板处理，清理废弃的代理选区镜像代码。
- `src/main.ts`：透传 `isMobile` 并令结构删除命令兼容视觉选区激活态。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：新增中英文选区菜单文案。
- `styles.css`：恢复纯隐形 1px `sl-visual-proxy`，新增选区高亮层、自研单光标/双选区水滴手柄与移动端浮动操作胶囊样式。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"137"`。
- `tests/visual/geometryMap.test.ts`：补充多行无重叠夹紧与选区几何单测。
- `tests/visual/mobileVisualBridge.test.ts`：更新为浮动胶囊定位、选区覆层初始化与移动输入去重单测。

---

## 4. 验证方式

1. **自动化校验**：`npm run typecheck`、`npm test`、`eslint`（变更文件）、`npm run build` 全部通过，确认产物 `main.js` 未内联外部依赖，全库搜索无 `buildProxyMirrorPlan` / `isProxySystemSelectAll` 残留。
2. **桌面端真实 Obsidian 验收**：同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\` 并启动本地 Obsidian 实测：
   - 控制台零报错；
   - 点击任意行内/块级公式顺利进入视觉模式，全选 `cases` / 多行公式时高亮颜色完全均匀、彻底消除顶部 16px 双层深紫条纹；
   - 鼠标拖拽（含未激活公式直接拖选）、`Shift+点击`、双击/三击、`Shift+方向键/Home/End`（LCA 提升与公式内停靠）、三级 `Ctrl+A`（槽/格 → 公式 → 整篇文档）、`Ctrl+C/X/V`、`Backspace`/输入替换、`Ctrl+Z` 撤销及右键原生菜单全部正常。

---

## 5. 回退方案

- 本次仅涉及 `src/visual/`、`src/editor/visual/`、`src/main.ts`、`src/i18n/`、`styles.css`、单测与版本号，不改变解析树与持久化设置结构；如需回退，删除新增文件并 `git checkout` 修改文件后重新构建即可无损恢复至 `135_pl_38`。
