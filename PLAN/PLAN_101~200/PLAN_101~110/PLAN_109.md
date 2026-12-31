# PLAN 109 — 行内公式实时渲染弹窗重构（水平居中/换行贴左、视觉行占据、选区持续显示与二级设置页）

日期：2026-12-31

## 1. 需求与根因

- **痛点与需求**：
  1. **水平排列生硬且上下不对称**：当前行内公式实时渲染弹窗默认左对齐到源码开界符 `blockFrom`；且跨多视觉行（软折行/硬换行）时仅 `below` 模式贴左，`above` 模式仍锚在首行开界符，容易偏右。需要新增水平对齐配置，默认为**单行源码居中排列、跨行/折行统一紧贴最左侧**，同时保留「左对齐」选项。
  2. **悬浮弹窗遮挡相邻正文**：纯悬浮浮窗会直接覆盖上下行文字。需要提供**行占据（防遮挡）**能力（默认开启、可开关），在不破坏长段落软折行、引用块、Callout、列表与表格的前提下，原地撑开对应高度的空隙承载预览。
  3. **选中源码导致弹窗消失**：当前 `resolveInlineMathPreviewTarget` 在 `!selection.main.empty` 时直接隐藏弹窗，既妨碍框选核对，也阻塞后续「渲染框显示光标 + 源码选区同步高亮渲染区」开发。需彻底移除选中隐藏机制，并改造弹窗 DOM 复用与分层结构为后续光标/选区叠加层打好地基。
  4. **设置项需升级为二级界面**：参考「特殊设置 → 公式自动规范化」，将「行内公式实时渲染弹窗」重构为带状态点与动态摘要的导航入口行及独立二级设置页（桌面端面包屑 + 移动端滑屏栈）。
- **现状根因**：
  1. CM6 `showTooltip` 仅使用 `getCoords().left` 作为浮窗左边缘且忽略 `right`，必须主动测量弹窗实宽并计算居中坐标与边界钳制；
  2. `createPreviewTooltip` 每次 `tex` 变更都构造新 `create` 闭包，导致每次击键重建 DOM，既产生闪动，也不利于后续光标/选区叠加层复用；
  3. `src/settings/settingTab.ts` 的 `Special` 次级页路由此前仅硬编码 `"normalization"`，需泛化为 `SpecialSubPage`。

---

## 2. 目标语义与方案

### 2.1 配置项与持久化（向后兼容）
- `src/input/types.ts` 与 `src/settings/settingsNormalizer.ts`：
  - 保留 `inlineMathPreview: "above" | "below" | "off"`（默认 `"below"`）；
  - 新增 `inlineMathPreviewOccupyLine: boolean`（默认 `true`）；
  - 新增 `inlineMathPreviewAlign: "center" | "left"`（默认 `"center"`）；
  - 新增组合接口 `InlineMathPreviewConfig`，缺省与非法值严格回退默认值。

### 2.2 选区持续显示与纯几何计算层（`src/editor/inlineMathPreviewState.ts`，零 Obsidian/DOM 依赖）
- **彻底删除选中隐藏限制**：
  - 仅保留只读模式与多光标（`selection.ranges.length !== 1`）放行；
  - 单光标或单选区时：优先命中 `main.head` 所在行内公式；若 `main.head` 恰好压在定界符外缘（如全选 `$x^2$` 或 `\(x^2\)`），探测选区内侧并校验 `main.from >= region.blockFrom && main.to <= region.blockTo`，确保公式内任意选区（含全选定界符）均持续展示，同时大范围正文全选（`Ctrl+A`）不会误弹。
- **统一水平对齐模型（`computeInlineMathPreviewAnchorRect`）**：
  - 单视觉行（`!multiLine`）：
    - `align === "center"`：按 `(start.left + end.right - tooltipWidth) / 2` 居中，优先钳制在当前行内容区 `[lineLeft, lineRight]` 内（弹窗宽度超出当前行如窄表格单元时回退至视口可见区 `[visible.left, visible.right]`）；
    - `align === "left"`：按 `start.left` 左对齐并防右溢。
  - 多视觉行（`multiLine`，含软折行与硬换行）：`above` 对齐首视觉行起点 `firstLineStartCoords.left`，`below` 对齐末视觉行起点 `lastLineStartCoords.left`，上下模式统一贴左。
- **纯行占据辅助函数**：
  - `resolveInlinePreviewStrutRange(doc, target)`：计算外侧定界符单字符范围（`below` 取末字符、`above` 取首字符，安全兼容 UTF-16 代理对）；
  - `computeInlinePreviewReservePx(tooltipHeight, gapY, trailingMargin)`：配合 `1em` 撑高基线计算精确外边距像素；
  - `computeAboveScrollCompensation(...)`：基于实测行位移计算 `above` + 行占据模式下的安全 `scrollTop` 补偿值（既精准锁定当前公式行屏幕纵坐标，又保证文档顶部空间不足时不把预览区推出视口上方）。

### 2.3 视觉行内联撑高 + 可复用 Tooltip（`src/editor/inlineMathPreview.ts` & `styles.css`）
- **单 `StateField` 原子同步 Tooltip 与撑高装饰**：
  - 同一个 `StateField` 同时提供 `showTooltip` 与 `EditorView.decorations`（`Decoration.mark` 挂在外侧定界符单字符上，`inclusive: false`，不触碰公式正文、不改写断行规则、不截断引用块/Callout 背景与竖线，且精准作用于折行段落中公式所在的视觉行）。
- **DOM 复用与未来扩展分层**：
  - 按 `(position, occupyLine)` 组合复用稳定 `create` 工厂函数：在同一公式内打字、移动光标或拖动选区时复用同一个 `TooltipView` DOM，且 `tex` 未变时零 MathJax 重渲染；切换上下位置或行占据开关时干净重建以同步 CM6 内部 `above`/`strictSide` 状态；
  - DOM 分层为 `.struct-latex-inline-preview-tooltip`（`position: relative`）→ `.struct-latex-inline-preview-content`（MathJax 容器），直接为后续渲染光标层与同步选区高亮层预留挂载根与独立局部坐标系。
- **零布局抖动测量管线**：
  - 所有 DOM 读取集中在 `getCoords()`（CM6 `readMeasure` 阶段），所有 CSS 变量写入（`--struct-latex-inline-preview-reserve` 挂在各 `view.dom` 互不串扰，撑高伪元素本体采用自适应字号的 `1em`）与基于真实行位移的 `above` 滚动补偿集中在 `positioned()`（CM6 `writeMeasure` 阶段）；
  - 行占据开启时锁定 `strictSide: true`、`resize: false`，防止翻到未撑高侧或被截断；`above` 首次撑高收敛前短暂 `opacity: 0` 消除 1 帧位跳，销毁/关闭时彻底清理 CSS 变量并仅在用户未手动滚离时温和回收滚动补偿。

### 2.4 设置 UI 二级界面与国际化
- 新增 `src/settings/inlineMathPreviewSection.ts`（对标 `src/settings/mathNormalizationSection.ts`）：
  - `formatInlineMathPreviewSummary`：生成「上方/下方 · 占行/悬浮」或「已关闭」实时摘要；
  - `renderInlineMathPreviewNavRow`：在「特殊设置」导航卡片中渲染带状态点与摘要的入口行；
  - `renderInlineMathPreviewPage`：主控卡片（显示位置下拉，选「不显示」时自动隐藏下方卡片）+「显示与布局」卡片（「行占据（防遮挡）」开关 +「水平对齐方式」下拉）。
- `src/settings/settingAboutAndSpecial.ts`、`src/settings/mathNormalizationSection.ts`、`src/settings/settingTab.ts`：
  - 将「行内公式实时渲染弹窗」与「公式自动规范化」收纳于同一分组导航卡片；
  - 泛化 `SpecialSubPage = "inlineMathPreview" | "normalization"`，桌面端支持面包屑、`Escape` 返回与滚动位置恢复，移动端支持 `MobileModalStack` 滑入与返回自动刷新摘要；
  - 递增 `BUILD_TAG`：`"193"` → `"194"`。
- `src/i18n/{types,zh,en}.ts`：补全中英双语文案。
- `tools/obs-debug/probes.mjs`：`probeHealth` 快照补充 `inlineMathPreviewOccupyLine` 与 `inlineMathPreviewAlign`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_109.md`：本计划文档。
- `src/editor/inlineMathPreviewView.ts`：可复用 `InlinePreviewTooltipController`（DOM 分层管理、实测对齐/撑高变量同步与 `above` 滚动补偿）。
- `src/settings/inlineMathPreviewSection.ts`：行内公式实时渲染弹窗导航行、摘要格式化与二级设置页。

### 修改
- `src/input/types.ts`：新增 `InlineMathPreviewAlign`、`InlineMathPreviewConfig` 及 `PluginSettings` / `DEFAULT_PLUGIN_SETTINGS` 字段。
- `src/settings/settingsNormalizer.ts`：校验并规范化新字段。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：新增二级设置页与摘要中英双语文案。
- `src/editor/inlineMathPreviewState.ts`：删除选中隐藏限制，实现单行居中/左对齐/多行贴左几何计算、撑高范围、撑高像素及 `above` 滚动补偿纯函数。
- `src/editor/inlineMathPreview.ts`：重构为单 `StateField` 协同 Tooltip 与视觉行撑高装饰、DOM 复用与分层容器、`readMeasure`/`writeMeasure` 零抖动收敛及滚动补偿。
- `src/main.ts`：向 `createInlineMathPreviewExtension` 传入完整 `getConfig`。
- `styles.css`：新增 `.struct-latex-inline-preview-content`、`.is-measuring` 与 `.struct-latex-inline-preview-strut-{above,below}` 样式。
- `src/settings/mathNormalizationSection.ts`：支持直接挂载进共享导航卡片。
- `src/settings/settingAboutAndSpecial.ts`：将行内公式预览移入导航卡片并递增 `BUILD_TAG` 至 `"194"`。
- `src/settings/settingTab.ts`：泛化 `SpecialSubPage` 支持双二级页路由（桌面端与移动端）。
- `tools/obs-debug/probes.mjs`：健康探针补充新配置字段。
- `tests/editor/inlineMathPreviewState.test.ts`、`tests/editor/editorCoreGuards.test.ts`、`tests/editor/mathJaxCacheAndPreview.test.ts`、`tests/editor/calloutCompat.test.ts`、`tests/settings/settingsNormalizerAndDrafts.test.ts`、`tests/settings/toolbarAndI18n.test.ts`：同步接口并补充完整自动化单测。

### 删除
- 删除 `src/editor/inlineMathPreviewState.ts` 中非空选区隐藏弹窗分支与对应过时断言。

---

## 4. 验证方式

1. **规模与门禁**：核心源码单文件 ≤300 行、单函数 ≤120 行；`src/editor/inlineMathPreviewState.ts` 保持零 Obsidian/DOM 依赖；`npm run typecheck`、`npm test`、`npm run lint`（零新增告警）、`npm run build` 全部通过且 `main.js` 无内联外部依赖。
2. **自动化单测覆盖**：
   - 选区持续显示（公式内部分选中、全选 `$x^2$` / `\(x^2\)`、跨边界拖入、多光标与正文全选放行）；
   - 水平定位（单行居中、边缘钳制、窄容器回退视口、单行左对齐、多行 `above`/`below` 统一贴左）；
   - 撑高字符范围（含 UTF-16 代理对）、撑高像素、`above` 滚动补偿正反向边界；
   - 设置规范化默认值、异常值回退、摘要格式化与中英双语文案完整性。
3. **本机部署与真机 CDP 实测**：
   - 部署至 `TestObsidian` 后，用 `tools/obs-debug/cli.mjs` 拉起独立调试分身，先跑全量官方回归剧本（`run --all`），再针对单行居中、长公式软折行上下贴左、长段落折行内原地行占据、引用块/Callout 无缝行占据、框选不消失、输入分式动态增高、`above` 滚动补偿以及「特殊设置 → 行内公式实时渲染弹窗」二级设置页完成真机实测与控制台零报错验收。

---

## 5. 回退方案

- 新配置字段全部具备向后兼容默认值；如遇行占据异常可在二级设置页关闭「行占据（防遮挡）」立即回退至纯悬浮模式，或通过 Git 回退上述文件恢复至 `193_pl_108`。
