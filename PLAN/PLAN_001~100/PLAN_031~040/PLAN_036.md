# PLAN 36 — 修复跨公式点击残影克隆与所见即所得排版对齐

日期：2026-12-13

## 1. 根因分析（基于 `sources/130` 截图与 `@codemirror/view` 源码核查）

1. **点击当前行内公式后面的另一个行内公式时，前一个公式被克隆成后一个公式并残留不可编辑紫框**：
   - CodeMirror 6 的 `TileUpdate` 按文档从左到右扫描并维护 `TileCache`：当焦点从公式 1 切到其**右侧**的公式 2 时，公式 1 卸载的 `VisualMathWidget` DOM 先进入 `TileCache.buckets[0]`，随后扫描到公式 2 时被 `TileCache.findWidget` 命中并调用 `VisualMathWidget_2.updateDOM(DOM_1, view, VisualMathWidget_1)`。
   - 两个叠加缺陷引发克隆与 DOM 孤儿：
     1. `VisualMathWidget.updateDOM` 未校验 `from.data.region.blockFrom === this.data.region.blockFrom`，错误地把公式 1 的 DOM 复用到公式 2 上；
     2. 在 `updateDOM` 同步执行期间，`renderWidgetMath` 命中 `root.isConnected === true` 并同步触发了 `consumePendingClickIfAny` → `view.dispatch(...)`，在 CM6 `TileUpdate` 中途发起**重入事务**，打断了 DOM 移位，使已覆写成公式 2 内容与点击事件的 `DOM_1` 滞留在公式 1 原位，而新事务又在公式 2 创建了 `DOM_2`。
2. **渲染排版与 Obsidian 原生存在细微差异**：
   - **普通成对定界符（`(...)`、`[...]`、`\{...\}`、`|...|` 等）**：之前把整个括号及内部内容包在同一个 `\class{...}{[...]}` 里，强制 MathJax 生成外层 `<mjx-mrow>`，导致 `[x_1^{(k)}, x_2^{(k)}, x_3^{(k)}]^T` 的 `^T` 挂到了含 `(k)` 高度的整块 `mrow` 上而非单个 `]` 上，`^T` 被顶高且整行行高拉大。
   - **块级 `$$...$$` 行距与伸缩**：Obsidian 原生 `.markdown-source-view.mod-cm6 .math-block > mjx-container` 使用 `margin: 0; padding: 1em 0; overflow-x: auto;`（覆盖了 MathJax 4 自带样式 `mjx-container[display] { margin: .7em 0; padding: .3em 2px; }`），外层 `.cm-embed-block` 为 `padding: 0; margin: 0; white-space: normal;`。此前我们把 `padding: 1em 0` 放在外层 `.sl-visual-block` 上却未覆写内部 `mjx-container[display]` 自带的 `padding: .3em 2px`，且内层 `<span class="sl-visual-content">` 为 `display: inline` 包裹块级 `mjx-container` 产生行盒撑高，导致进出块级公式时叠加了额外 `0.6em` 垂直伸缩。
   - **行内公式水平边距与巨型光标**：`.sl-visual-inline` 原有 `padding: 0 3px` 无负外边距导致进出时邻字微移；`geometryMap.ensureReadableHeight` 对 `=` 等矮符号兜底采用了相邻巨型矩阵的高度，导致 `b = |(...)` 处光标被拉成整个 3 行矩阵的高度。

---

## 2. 目标语义与方案

1. **根治跨公式克隆与重入调度（`src/editor/visual/visualMathWidget.ts`）**：
   - `updateDOM(dom, view, from)` 严格要求 `from.data.region.blockFrom === this.data.region.blockFrom`（仅允许同一公式块原地复用 DOM）；切到另一公式时直接返回 `false`，交由 CM6 干净销毁旧 DOM、新建新 DOM。
   - `renderWidgetMath` 中同步阶段仅做测量与定位，绝不调用 `view.dispatch`；`consumePendingClickIfAny` 严格延迟到下一帧 `window.requestAnimationFrame` 执行，杜绝任何重入 `dispatch`。
2. **普通成对定界符按开闭界独立标注（`src/visual/renderTexBuilder.ts`）**：
   - `\left...\right` 保持整体包裹（TeX 原生即为单个 `mrow`）；
   - 普通定界符 `(...)`、`[...]`、`\{...\}`、`|...|`、`\langle...\rangle` 等改为仅在开界与闭界分别打上同一 `mjx-sl-id-<id>` 标注（如 `\class{mjx-sl-o mjx-sl-id-8}{[}<body>\class{mjx-sl-o mjx-sl-id-8}{]}`），不额外套外层 `mrow`，`^T` 精确附着在 `]` 上且 `measureVisualGeometry` 自动求开闭界并集保持左右边界准确。
3. **对齐 Obsidian 原生行距、边距与光标高度（`styles.css`、`src/editor/visual/geometryMap.ts`）**：
   - `.sl-visual-block` / `.sl-passive-block` 外层归零为 `margin: 0; padding: 0; white-space: normal;`，`.sl-visual-block > .sl-visual-content` 设为 `display: block;`，由高优先级选择器直接在内部 `mjx-container[display]` 上施加 `margin: 0; padding: 1em 0; overflow-x: auto;` 完整覆盖 MathJax 自带 `0.3em` 内边距，实现与 Obsidian 原生块级公式 0px 高度差；
   - `.sl-visual-inline` 使用 `padding: 0 2px; margin: 0 -2px; line-height: normal;`，`.sl-passive-inline` 使用 `display: inline;` 与 Obsidian 原生 `span.math` 一致，进出零位移；
   - `ensureReadableHeight` 限制采用相邻对象高度的上限（`<= baseFontPx * 1.6`），防止 `=` 紧邻多行矩阵/大分式时把光标异常拉高。
4. **内部版本号递增**：`BUILD_TAG` 递增至 `"132"`（131 修复主项，132 微调块级公式零伸缩盒模型）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_036.md`：本计划文档。

### 修改
- `src/editor/visual/visualMathWidget.ts`：`updateDOM` 校验 `from.data.region.blockFrom`，`consumePendingClickIfAny` 仅在 `rAF` 异步派发。
- `src/visual/renderTexBuilder.ts`：普通非 `\left...\right` 定界符按开闭界分别标注，保留原生 TeX 上下标高度与间距。
- `src/editor/visual/geometryMap.ts`：限制矮符号兜底采用相邻对象高度的上限，避免紧邻多行矩阵时拉爆光标高度。
- `styles.css`：对齐块级 `padding: 1em 0; margin: 0`、行内零位移负边距与被动行内 `display: inline`。
- `tests/visual/renderTexBuilder.test.ts`：补充普通定界符开闭界独立标注与 `\left...\right` 整体标注单测。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"132"`。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、变更文件 `eslint`、`npm run build` 全部通过。
2. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex` 供用户真机验收：
   - 点击同一行内前一个公式后再直接点击后一个公式，前一个公式正常恢复原样，无克隆残影与多余紫框；
   - 行内 `$x^{(k)} = [x_1^{(k)}, x_2^{(k)}, x_3^{(k)}]^T$` 进入编辑前后 `^T` 高度、字号、行高与前后文字位置基本无跳动；
   - 块级 `$$...$$` 进入编辑前后行距与 Obsidian 原生预览完全一致；
   - `b = \begin{pmatrix} 1 \\ 2 \\ 3 \end{pmatrix}` 中 `=` 后光标保持正常字符高度。

---

## 5. 回退方案

- 本次仅微调视觉编辑渲染与复用逻辑，不涉及持久化格式；如需回退，直接 `git checkout` 涉及文件并重新构建即可。
