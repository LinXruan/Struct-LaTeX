# PLAN 121 — 规则区导入/导出/重置改为三枚紧凑正方形自绘图标按钮

日期：2027-01-02

## 1. 需求与根因

- **用户反馈与痛点**：
  - 当前设置页的规则区顶部（由 `src/settings/settingToolbar.ts` 统一渲染，同时服务于「智能输入」`rules.json` 与「结构删除 / 光标跳转」`trigger.json`）将「导入 / 导出 / 重置（清空）」折叠在一个透明无边框的 `⋮`（`more-vertical`）菜单按钮内，视觉存在感弱、不易发现；
  - 原菜单用 `download` 表示导出、`upload` 表示导入，容易与用户对「导入进软件 / 从软件导出」的方向直觉冲突。
- **目标与约束**：
  - 取消 `⋮` 折叠菜单，将「导入 / 导出 / 重置（清空）」直接外露为 **3 枚紧凑纯图标正方形按钮**（不加按钮内文字说明，也不新增多余副标题）；
  - 保留 **`+ 新增`** 在规则区头部原位，通过细竖线与右侧三枚正方形按钮分隔，且将破坏性红色重置按钮置于最右端防止误触；
  - 使用自绘 24×24 几何 SVG 图标（经 Obsidian 原生 `createSvg` 构建，零外链、零 `DOMParser`/`innerHTML`），重置按钮常驻红色警示样式；
  - 全量基于 Obsidian 语义 CSS 变量，自动适配亮/暗及第三方社区主题，同时兼顾桌面端（`30×30px`）与移动端（`32×32px` 及窄屏自动右对齐换行）。

---

## 2. 目标语义与方案

### 2.1 规则区头部重组（`src/settings/settingToolbar.ts`）
- 移除 `moreBtn`（`more-vertical`）及其 `openActionMenu` 折叠菜单，保留 `addBtn`（`+ 新增`）原位与原有点击菜单逻辑不变。
- 在 `headerActions` 中依次放置：
  1. `+ 新增` 按钮（`.struct-latex-add-menu-btn`）；
  2. 细垂直分隔线（`.struct-latex-rule-actions-sep`，`aria-hidden="true"`）；
  3. 三枚纯图标正方形按钮容器（`.struct-latex-ruleset-actions`），自左向右依次为：
     - **导入（`.struct-latex-ruleset-btn.is-import`）**：调用 `options.onImport`，`aria-label`/`title` 沿用 `labels?.importText ?? t("toolbar.import")`；
     - **导出（`.struct-latex-ruleset-btn.is-export`）**：调用 `options.onExport`，`aria-label`/`title` 沿用 `labels?.exportText ?? t("toolbar.export")`；
     - **重置 / 清空（`.struct-latex-ruleset-btn.is-reset`）**：调用 `options.onReset`，`aria-label`/`title` 沿用 `labels?.resetText ?? t("toolbar.reset")`。
- **自定义 SVG 图标（`renderRulesetActionIcon`，`24×24` 网格、`stroke-width="2"` 圆头描边、`currentColor`）**：
  - **导入**：右上开口圆角规则卡片 + 右上指向框内的对角箭头（`↙`）；
  - **导出**：同款圆角规则卡片 + 框内指向右上的对角箭头（`↗`）；
  - **重置**：约 `300°` 逆时针闭合圆弧箭头 + 中心实心原点锚点（区别于普通撤销/刷新，明确回原点/恢复默认语义）。

### 2.2 样式与响应式设计（`styles.css`）
- 删除已废弃的 `.struct-latex-more-btn`。
- `.struct-latex-rule-section-header` 启用 `flex-wrap: wrap`，`.struct-latex-rule-section-actions` 增加 `margin-left: auto`，确保桌面端与常规中文移动端保持单行，超窄屏长英文标题下操作组整体右对齐平滑换行不挤压。
- 按钮样式采用高特异性选择器 `.struct-latex-ruleset-actions > button.struct-latex-ruleset-btn`（安全覆盖桌面与移动端 Obsidian 原生 `button:not(.clickable-icon)` 样式）：
  - **尺寸**：桌面端 `30×30px`（图标 `16×16px`），与 `.struct-latex-add-menu-btn`（`height: 30px`）齐平；移动端 `@media (max-width: 640px)` 调整为 `32×32px`（图标 `17×17px`），`+ 新增` 同步为 `32px` 高度；
  - **中性按钮（导入 / 导出）**：`--background-secondary` 底色 + `1px` `--background-modifier-border` 清晰边框 + `var(--radius-s, 6px)` 圆角 + 轻微阴影 + 高对比 `--text-normal` 图标色；Hover 切至 `--interactive-accent` 边框/图标与 `10%` 主题色微染底色，Active 缩放 `0.94`；
  - **红色重置按钮（`.is-reset`）**：默认态即采用 `color-mix(in srgb, var(--text-error) 12%, var(--background-secondary))` 浅红底、`52%` `--text-error` 描边与 `--text-error` 图标色；Hover 加深至 `22%` 浅红底与实红描边；`focus-visible` 外框同步使用 `--text-error`。

### 2.3 清理废弃文案（`src/i18n/`）
- 遵循删除优先原则，移除不再使用的 `"toolbar.moreActions"` 键（`types.ts`、`zh.ts`、`en.ts`）；原有 `toolbar.import` / `toolbar.export` / `toolbar.reset` 与 `trigger.toolbar.*` 文案继续作为按钮 `aria-label` 与悬停 `title`，零新增多余文案。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_121~130/PLAN_121.md`：本计划文档。

### 修改
- `src/settings/settingToolbar.ts`：移除 `⋮` 更多菜单，新增自定义 SVG 绘制与导入/导出/重置三枚正方形图标按钮。
- `src/settings/settingAboutAndSpecial.ts`：递增内部版本号 `BUILD_TAG`（`"205"` → `"206"`）。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：删除已废弃的 `toolbar.moreActions` 键。
- `styles.css`：移除 `.struct-latex-more-btn`，新增三枚正方形按钮、分隔线、柔和红色重置态及移动端响应式样式。
- `tests/settings/bug10SettingsRefactor.test.ts`：为 `MockEl` 补充 `createSvg` 支持，新增三枚正方形按钮渲染、图标结构、无障碍标签、红色样式类与点击回调单元测试。

### 删除
- 无新增删除文件（仅清理 `moreBtn`、`.struct-latex-more-btn` 与 `toolbar.moreActions`）。

---

## 4. 验证方式

1. **静态与自动化单测门禁**：
   - `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 基线零新增）、`npm run build`（产物零外部依赖内联）全绿；
   - 确认全库无残留 `more-btn` / `moreActions` / `more-vertical` 引用。
2. **本机部署与 Obsidian 真机验证**：
   - 同步部署到 `TestObsidian`（并发安全：不干扰、不强停其他正在运行的调试分身，按需使用独立端口启动调试分身），打开设置页的「智能输入」「结构删除」「光标跳转 → 向右单对象跳转」核验三枚正方形按钮（含自绘 SVG、柔和红色重置态、悬停提示、点击弹出对应导入/导出/重置确认弹窗、窄屏自适应），并截图确认视觉效果与控制台零报错。

---

## 5. 回退方案

本次改动仅涉及设置工具栏 UI、样式、已废弃 i18n 键清理与对应单元测试，未改动任何规则/触发器存储格式或编辑器核心逻辑；如需回退，还原上述修改文件并删除本计划文档即可恢复原状。
