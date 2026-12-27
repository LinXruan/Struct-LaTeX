# PLAN 71 — 括号自动伸缩（双向放大/缩小）、四态模式设置与范数方言修正

日期：2026-12-22

## 1. 需求与根因

- **需求**：
  1. 现有括号自动伸缩仅支持单向自动放大（`(...)` / `|...|` / `\|...\|` / `∥...∥` → `\left...\right`），删掉内部高符号或嵌套括号后无法自动缩回普通括号。需重构为对称双向自动伸缩模型。
  2. 设置项「括号自动伸缩」从原布尔开关升级为四态下拉切换选项（与「行内公式预览位置」同款原生下拉控件）：**自动伸缩（默认）/ 仅自动缩小 / 仅自动放大 / 关闭功能**。
  3. 修正 Unicode 输出方言映射：Obsidian/MathJax 对 Unicode 字符 `∥`（U+2225）存在渲染异常过矮的问题，方言转换不应再将 `\|`、`\Vert`、`\parallel` 转换为 `∥`。
- **设计约束**：极简、少补丁、少特例，删除旧单向接口与冗余分支，保持纯解析层零 Obsidian/DOM 依赖。

## 2. 目标语义与方案

1. **纯解析层统一双向模型（`src/parser/autoDelimResolver.ts`）**：
   - 使用单一对称表 `AUTO_DELIM_PAIRS` 定义三组双向定界符：`(...) ↔ \left(...\right)`、`|...| ↔ \left|...\right|`、`\|...\| ↔ \left\|...\right\|`（放大仍兼容手工输入的 `∥...∥ → \left\|...\right\|`，缩小统一还原为 `\|...\|`）；
   - 通过 `stripDelimPrefix` 统一解析 `\left` / `\right`（兼容 `\left (` 等含水平空格词法），天然排除非对称定界符（`\left(...\right]`、`\left.\right|`）、手动尺寸（`\bigl...\bigr`）及 `textMode` 槽；
   - 以 `resolveAutoDelimSizing(tree, relPos, direction)`（`direction: "expand" | "shrink" | "both"`）取代旧 `resolveAutoParenUpgrades`：
     - **放大**：保留 `forceSubtree`，在光标所在括号及子括号包含高符号或嵌套定界符时升级；
     - **缩小**：仅检查覆盖光标的祖先括号（`coversCursor` 且光标不在 `\left`/`\right` 命令文本内部），当 `!hasTallOrNestedContent(children)` 时缩回普通定界符；不对 `parseAmbiguousBars = false` 下的 `\left|...\right|` 做特判；
   - `applyAutoDelimEditsToCursor` 补齐光标落在替换区间内部时的钳位保护。
2. **编辑器层按事务分流（`src/editor/autoDelim.ts`）**：
   - `createAutoParenSizeExtension` 接收 `getMode: () => AutoSizeParensMode`；
   - 方案 A 分流：`input` / `struct-latex.input` 事务触发放大，`delete` 类事务（`tr.isUserEvent("delete")`，覆盖退格、Delete、选区删除、剪切与 `delete.struct-latex`）触发缩小；
   - 保持忽略 `undo` / `redo` / `input.type.compose` / `AUTO_DELIM_USER_EVENT`，每次伸缩以独立 `isolateHistory.of("full")` 提交，天然兼容源码与所见即所得模式。
3. **方言修正（`src/input/dialectConverter.ts`）**：
   - 从 `LATEX_CMD_TO_UNICODE` 移除 `["\\|", "∥"]`、`["\\Vert", "∥"]` 与 `["\\parallel", "∥"]`；保留 `UNICODE_TO_LATEX_CMD` 中的 `["∥", "\\|"]` 以兼容已有 `∥` 转 LaTeX。
4. **设置模型、旧配置迁移与 UI（`types.ts`、`settingsNormalizer.ts`、`settingAboutAndSpecial.ts`、`i18n/`、`main.ts`）**：
   - `PluginSettings.autoSizeParens` 升级为 `AutoSizeParensMode = "both" | "shrink" | "expand" | "off"`，默认 `"both"`；
   - `normalizePluginSettings` 将旧布尔值 `true → "both"`、`false → "off"` 无损迁移；
   - 特色功能页改为原生 `.addDropdown(...)`，选项依次为「自动伸缩 / 仅自动缩小 / 仅自动放大 / 关闭功能」，并更新中英文文案与 `BUILD_TAG` 至 `"158"`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_071~080/PLAN_071.md`：本计划文档。

### 修改
- `src/parser/autoDelimResolver.ts`：重构为对称双向 `resolveAutoDelimSizing` 与光标钳位保护。
- `src/editor/autoDelim.ts`：支持四态模式与 `input`/`delete` 事务分流触发放大/缩小。
- `src/input/dialectConverter.ts`：移除 `LATEX_CMD_TO_UNICODE` 中输出 `∥` 的三项映射。
- `src/input/types.ts`：新增 `AutoSizeParensMode` 并将 `autoSizeParens` 默认值改为 `"both"`。
- `src/settings/settingsNormalizer.ts`：归一化 `AutoSizeParensMode` 并兼容迁移旧布尔值。
- `src/settings/settingAboutAndSpecial.ts`：`autoSizeParens` 改为四态下拉框，递增 `BUILD_TAG` 为 `"158"`。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：更新标题/说明与四个选项的中英文文案。
- `src/main.ts`：向 `createAutoParenSizeExtension` 注入 `getMode`。
- `tests/parser/autoDelimResolver.test.ts`：迁移至 `resolveAutoDelimSizing` 并补全自动缩小、嵌套、边界保护与光标映射单测。
- `tests/input/defaultRules.test.ts`：同步 `nvp` 在 Unicode 方言下的预期输出为 `\| ▮ \|_{p}`。
- `tests/settings/toolbarAndI18n.test.ts`：更新 `autoSizeParens` 默认值、旧布尔值迁移与中英文文案断言。

### 删除
- 移除旧单向导出 `resolveAutoParenUpgrades`（由 `resolveAutoDelimSizing` 取代）。

## 4. 验证方式

1. 通过 `node tools/gemini-console/call.mjs verify` 运行 `typecheck`、`test`、`lint`、`build` 全量校验，确保零新增 lint 告警与单测全绿。
2. 通过 `obs_reload` 部署至本机 `TestObsidian` 并运行真机冒烟/交互验证，确认源码模式与所见即所得模式下放大、缩小、撤销栈与设置下拉框均正常。

## 5. 回退方案

- 若发现异常，直接回退 `158_pl_71` 提交即可恢复原单向放大与布尔开关；旧版 `settingsNormalizer` 会将未知值回退为默认布尔值 `true`。
