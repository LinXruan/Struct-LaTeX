# PLAN 120 — 特殊设置结构重组：规范化与规范解析、括号行为与外观

日期：2027-01-02

## 1. 需求与根因

- **痛点与需求**：
  1. 当前「特殊设置」主页面既包含顶层平铺的 2 项独立开关/下拉（`双竖线括号解析`、`括号自动伸缩`），又包含中间 3 行次级页面导航卡片（`行内公式实时渲染弹窗`、`源码预览光标与选区`、`公式自动规范化`），底部还直接平铺了占据较大垂直空间的 `彩虹括号` 配置卡片，页面层次不统一、移动端需要频繁滚动。
  2. 语义归属上，`双竖线括号解析` 属于公式规范解析能力，应归入「公式自动规范化」次级页面，并将该页面统一更名为 **「规范化与规范解析」**；`括号自动伸缩` 与 `彩虹括号` 同属括号相关配置，应归入独立的 **「括号行为与外观」** 次级页面。
- **架构约束**：
  - 复用现有桌面端面包屑（`DesktopSettingsNavigator`）与移动端单 Modal 滑屏栈（`MobileModalStack`）导航机制，零重复导航代码；
  - 严格保持 `data.json` 所有既有配置字段名、默认值与校验逻辑 100% 向后兼容，不引入配置迁移成本；
  - 单文件控在 ≤300 行，维持中英双语字典键严格对齐与 `eslint-plugin-obsidianmd` 基线零新增告警。

---

## 2. 目标语义与方案

### 2.1 「特殊设置」主页面收敛为纯 4 项导航 Hub
- `src/settings/settingAboutAndSpecial.ts`：
  - 将 `SpecialSubPage` 扩展为 `"inlineMathPreview" | "sourcePreviewCursor" | "normalization" | "brackets"`；
  - `renderSpecialSettingsPage` 收敛为单一分组导航卡片（与「光标跳转」Hub 风格统一），依次展示 4 项次级页面入口：
    1. `行内公式实时渲染弹窗`（`inlineMathPreview`）
    2. `源码预览光标与选区`（`sourcePreviewCursor`）
    3. `规范化与规范解析`（`normalization`）
    4. `括号行为与外观`（`brackets`）
  - 同步优化首页「特殊设置」导航描述文案（`预览渲染、规范解析与括号外观`），并递增 `BUILD_TAG`（`"204"` → `"205"`）。
- `src/settings/settingTab.ts`：
  - `isSpecialSubPage`、`getSpecialSubPageTitle` 与 `renderSpecialDetailBody` 接入 `"brackets"` 路由，自动支持桌面端面包屑/`Esc` 逐级返回与移动端滑屏推栈/返回刷新摘要。

### 2.2 「规范化与规范解析」次级页面（`src/settings/mathNormalizationSection.ts`）
- **标题与入口**：
  - 标题更新为 `规范化与规范解析`（英文：`Normalization & canonical parsing`），导航描述同步涵盖公式自动整理与双竖线括号解析。
  - 新增 `MathNormalizationPageSummaryConfig`（继承 `MathNormalizationConfig` 并补充 `parseAmbiguousBars`，不污染纯解析/规范化引擎依赖的 `MathNormalizationConfig`）：
    - 状态点：`mathNormalizationScope !== "off" || parseAmbiguousBars` 时亮绿；
    - 摘要文案：自动规范化关闭且双竖线开启时显示 `仅双竖线解析`（英文：`Bars only`），两者全关显示 `已关闭`（英文：`Off`），自动规范化开启时保持 `仅所见即所得 · {count}/3` / `所有模式 · {count}/3`（紧凑不溢出移动端 `44%` 尾栏）。
- **页内分卡片布局与显隐隔离**：
  - 卡片 1（分组标题 `自动规范化`）：`进入公式时自动规范化` 作用域下拉；
  - 折叠区（`mathNormalizationScope === "off"` 时隐藏）内卡片 2（分组标题 `规范化条目`）：3 项自动规范化条目开关；
  - 卡片 3（分组标题 `规范解析`，**始终可见**、不受自动规范化关闭影响）：`双竖线括号解析`（`parseAmbiguousBars`）开关，切换时完整保留原有 5 项编辑器刷新作用域（`["oddBars", "rainbowBrackets", "visualMath", "inlineMathPreview", "blockMathPreview"]`）。

### 2.3 「括号行为与外观」次级页面（新增 `src/settings/bracketSettingsSection.ts`）
- **类型与摘要**：
  - `src/input/types.ts` 新增 `BracketSettingsConfig`（`autoSizeParens` + `rainbowBracketsEnabled`）；
  - `formatBracketSettingsSummary` 按 8 种状态组合输出紧凑摘要：
    - 两者全关：`已关闭` / `Off`
    - 仅彩虹开启：`仅彩虹括号` / `Rainbow only`
    - 仅伸缩开启：`自动伸缩` / `仅自动缩小` / `仅自动放大`（英文复用对应模式文案）
    - 伸缩 + 彩虹同开：`自动伸缩 · 彩虹` / `仅缩小 · 彩虹` / `仅放大 · 彩虹`（英文：`Scale · Rainbow` / `Shrink · Rainbow` / `Expand · Rainbow`）
  - 导航入口使用 Lucide `braces` 图标，状态点按 `autoSizeParens !== "off" || rainbowBracketsEnabled` 控制。
- **页内分卡片布局**：
  - 卡片 1（分组标题 `括号行为`）：`括号自动伸缩`（`autoSizeParens`）下拉；
  - 卡片 2（分组标题 `彩虹括号`）：直接复用 `renderRainbowBracketsSection(parent, host)`；同时将 `src/settings/rainbowColorSection.ts` 中的全局 `createDiv` 替换为 `card.createDiv`，保持 DOM 结构一致且与设置页其余模块风格统一、便于 Node 侧单测。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_120.md`：本计划文档。
- `src/settings/bracketSettingsSection.ts`：「括号行为与外观」导航行、状态摘要与次级页面渲染模块。

### 修改
- `src/input/types.ts`：新增 `BracketSettingsConfig` 与 `MathNormalizationPageSummaryConfig` 接口。
- `src/settings/settingAboutAndSpecial.ts`：扩展 `SpecialSubPage`、收敛「特殊设置」主页面为 4 项导航卡片，并递增 `BUILD_TAG` 至 `"205"`。
- `src/settings/settingTab.ts`：注册 `"brackets"` 次级页面判断、标题解析与详情渲染分支。
- `src/settings/mathNormalizationSection.ts`：迁入「双竖线括号解析」常驻独立卡片，扩展导航状态点与摘要格式化。
- `src/settings/rainbowColorSection.ts`：改用 `card.createDiv` 替代全局 `createDiv`，消除隐式全局 DOM 依赖。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：更新「规范化与规范解析」与「特殊设置」描述文案，新增「括号行为与外观」及各小节/摘要双语文案。
- `tests/settings/settingsNormalizerAndDrafts.test.ts`：更新并扩展 `formatMathNormalizationSummary` 单测，新增 `formatBracketSettingsSummary` 全状态组合双语单测。
- `tests/settings/toolbarAndI18n.test.ts`：补充新次级页面双语标题断言（并继续校验中英字典键完全一致）。
- `tests/settings/settingsUiAndPreview.test.ts`：新增「特殊设置」Hub 路由、`规范化与规范解析`（验证自动规范化关闭时双竖线解析常驻可见及 5 项刷新回调）与 `括号行为与外观` 页面交互单测。
- `GEMINI.md`：同步更新第 2 节 `src/settings/` 描述（如涉及新文件列表说明则保持一致）。

### 删除
- `src/settings/settingAboutAndSpecial.ts` 中原平铺在「特殊设置」顶层的 `parseAmbiguousBars`、`autoSizeParens` 控件与底部 `renderRainbowBracketsSection` 直接调用（已完整迁入对应次级页面，零残留重复入口）。

---

## 4. 验证方式

1. **静态检查与自动化单测**：
   - `npm run typecheck`、`npm test`、`npm run lint`（维持 2E/1W 基线零新增）、`npm run build`（校验 `main.js` 未内联外部依赖）全部通过。
2. **本机部署与真机 CDP 验证**：
   - 通过 `tools/deploy_pc.bat --no-pause --skip-build` 部署至本机 `TestObsidian`；
   - 使用 `node tools/obs-debug/cli.mjs` 拉起独立调试分身，运行 `run --all` 全套回归剧本确认零回归；
   - 真机打开设置面板实测桌面端与移动端视图：
     - 「特殊设置」主页面仅显示 4 项导航卡片且图标、状态点与摘要无截断；
     - 进入「规范化与规范解析」切换自动规范化为「关闭」，验证「规范解析 → 双竖线括号解析」常驻显示且开关实时触发编辑器刷新，返回后摘要与状态点同步刷新（`仅双竖线解析` / `已关闭`）；
     - 进入「括号行为与外观」切换 `括号自动伸缩` 与 `彩虹括号`（含色板预览与取色盘），验证功能与返回后摘要同步刷新（`自动伸缩 · 彩虹` / `仅缩小 · 彩虹` / `仅彩虹括号` / `已关闭`）；
     - 切换中英文界面校验文案完整、控制台零报错且测试库零残留文件。

---

## 5. 回退方案

本次改动仅调整设置页面结构与中英文文案，不改变任何 `data.json` / `rules.json` / `trigger.json` 持久化字段与编辑器核心逻辑；如需回退，删除新增的 `src/settings/bracketSettingsSection.ts` 与本计划文档并还原上述修改文件即可恢复至 `204_pl_119`。
