# PLAN 77 — Obsidian 真机 CDP 回归剧本库（`tools/obs-debug/scenarios/`）

日期：2026-12-22

## 1. 需求与根因

- **背景**：按 `HANDOVER.md` 稳定性与极端输入环境攻坚路线，`PLAN 72`（Parser & Visual 模糊测试）、`PLAN 75`（输入引擎与触发器层模糊测试）与 `PLAN 76`（编辑器 CM6 无头集成层多步状态与撤销栈测试）均已完成。作为收官里程碑，`PLAN 77` 需要在本机真实 `TestObsidian`（真实 HyperMD 语法树、Obsidian Live Preview、MathJax 渲染与 Electron 输入管线）上建立可重复执行、不受前后台窗口焦点影响的分场景声明式 CDP 回归剧本库。
- **当前缺口**：
  1. `tools/obs-debug/scenarios/` 仅有一份 `smoke.json`，未覆盖核心编辑闭环、可视化数学交互（进出/导航/选区/矩阵/分式）及极端容器/Frontmatter/残缺公式降级边界。
  2. Obsidian 窗口位于后台时 `document.hasFocus() === false` 且 `visibilityState === "hidden"`，CM6 `view.hasFocus` 为 `false`，导致 `VisualWidgetSession` 不自动聚焦 `.sl-visual-proxy`（`focusIsProxy: true` 断言偶发失败）。
  3. 缺少串行执行全部回归剧本并输出汇总报告的一键入口，且剧本未固定关键插件设置（如 `TestObsidian` 本地将 `Tab` 绑至 `rightMulti`、`ArrowLeft` 绑至 `leftSingle`），导致跨环境运行行为不一致。

## 2. 目标语义与方案

1. **后台焦点仿真（不抢前台窗口）**：
   - 在 `tools/obs-debug/cdp.mjs` 的 `CdpClient` 新增 `setFocusEmulation(enabled)`，调用 `Emulation.setFocusEmulationEnabled({ enabled })`（不支持时优雅降级返回 `ok: false`）。
   - 在 `tools/obs-debug/scenarios.mjs` 的 `runScenarioObject` 开始时启用（`scenario.emulateFocus !== false`），结束时在 `finally` 中关闭，确保后台运行的 `TestObsidian` 上 `document.hasFocus() === true`、`visibilityState === "visible"` 且不抢占用户桌面焦点。
2. **补充少量高价值断言**：
   - 在 `tools/obs-debug/scenarios.mjs` 的 `evaluateAssertion` 中新增 `hasSelection`、`selectionRectMin`、`activeMode`、`docLineCount`，供 `visual-math.json` 与 `extreme-containers.json` 精准校验。
3. **新增串行回归套件入口**：
   - 新增 `tools/obs-debug/suite.mjs`，自动发现 `tools/obs-debug/scenarios/*.json`（固定 `smoke.json` 优先，其余按字典序执行），串行运行并聚合总通过数、失败数、步数与耗时；支持 `stopOnFail`。
   - 在 `tools/obs-debug/cli.mjs` 扩展 `run --all [--stop-on-fail]`（保留 `run <scenario.json>` 完全兼容，且兼容 `gemini-console` 现有 `obs_cmd` 白名单 `run`）。
4. **新增 3 份分场景声明式回归剧本**（每份剧本开头通过 `settings` 步骤显式固定关键设置，依赖 `scenarios.mjs` 的 `finally` 自动无损恢复内存设置，不写盘污染 `data.json`）：
   - `editing-core.json`：写入 `$` 自动配对、`;(` 自动配对、`/` 自动伸缩 `\left(\frac{}{}\right)`、单步 Undo/Redo 隔离、四向智能跳转（`Tab` / `Shift+Tab` / `Ctrl+Tab` / `Ctrl+Shift+Tab`）、结构删除 + 自动缩回、紧邻行内公式退格/退出插入空格、`$|$` 升级 `$$\n\n$$` 及空块级公式清理。
   - `visual-math.json`：行内/块级所见即所得边缘箭头进出、跨行进入块级公式、无双渲染/无拉长光标校验、分式内上下/Home/End 导航与编辑、`Shift+ArrowRight` 结构选区删除与替换、`.sl-visual-proxy` 内 `Ctrl+Z`/`Ctrl+Y` 撤销重做、以及 `mb22` 矩阵生成与跨格填充。
   - `extreme-containers.json`：Callout 与多层引用块降级 + `autoDelim` 伸缩保留 `> > `、真机嵌套未闭合 `> > $$` 后接 `> outer` 的结构删除不吞外层前缀、列表嵌套引用空块清理、Markdown 表格（`source` 模式）单行展平（`$$$$` / `\left(\frac{}{}\right)` / `mb22`）、YAML Frontmatter 与行内/围栏代码防误删、以及残缺公式（`\frac{1}{`、`\left(x`）优雅降级为源码编辑且零报错。
5. **真机跑通期间捕获并根因修复的真实缺陷**：
   - `src/editor/visual/geometryMap.ts`：`findVerticalCaretStop` 原先对全部候选停靠点统一计算 `minDy`，导致在 Obsidian 真实 MathJax 分式（如 `\frac{a+b}{c+d}`、`y = \frac{a+b}{c+d}`）中，分子内按 `ArrowDown` 时外层分式高框停靠点（`midY` 位于分子与分母之间、`dy ≈ 13.7px`）和同行等号（`=`）压低 `minDy`，使 `dy ≈ 31px` 的分母停靠点被 `minDy + bandTolerance` 过滤丢弃，光标错误跳出分式到 `<|>\frac{...}{...}` 或 `\frac{...}{...}<|>`；现改为先过滤纵向跨越 `curMidY` 的高框包裹/定界符停靠点，并优先选取与当前光标垂直分离的行候选（若不存在分离行候选则回退至非跨中点重叠候选，保留 `x` → `x^2` 上标步进）。
   - 已在 `tests/visual/geometryMap.test.ts` 补齐基于真机 MathJax 几何尺寸的回归单测。
6. **单测、版本与文档同步**：
   - 在 `tools/obs-debug/obs-debug.test.mjs` 补充 `suite.mjs` 剧本排序发现与断言函数单测。
   - 递进 `BUILD_TAG` 至 `"164"` 并更新 `HANDOVER.md`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_071~080/PLAN_077.md`：本计划文档。
- `tools/obs-debug/suite.mjs`：真机回归剧本套件发现与串行汇总执行器。
- `tools/obs-debug/scenarios/editing-core.json`：核心编辑与撤销栈回归剧本。
- `tools/obs-debug/scenarios/visual-math.json`：可视化数学编辑回归剧本。
- `tools/obs-debug/scenarios/extreme-containers.json`：极端容器、Frontmatter/代码隔离与残缺公式降级回归剧本。

### 修改
- `src/editor/visual/geometryMap.ts`：修复 `findVerticalCaretStop` 被外层高框包裹停靠点及同带运算符拦截的问题。
- `tests/visual/geometryMap.test.ts`：新增真机分式几何 `findVerticalCaretStop` 回归单测。
- `tools/obs-debug/cdp.mjs`：新增 `CdpClient.prototype.setFocusEmulation`。
- `tools/obs-debug/scenarios.mjs`：接入后台焦点仿真生命周期与 4 项新断言（并导出 `evaluateAssertion` 供单测覆盖）。
- `tools/obs-debug/cli.mjs`：支持 `run --all [--stop-on-fail]` 并更新帮助文案。
- `tools/obs-debug/obs-debug.test.mjs`：补充套件发现排序与新增断言单测。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"164"`。
- `HANDOVER.md`：记录 `PLAN 77` 完成情况与真机回归入口。

## 4. 验证方式

1. `node --test tools/obs-debug/obs-debug.test.mjs`：6/6 通过。
2. `npm run typecheck`、`npm test`（267/267 通过）、`npm run build` 并部署热重载至本机 `TestObsidian`。
3. `node tools/obs-debug/cli.mjs run --all`（后台焦点仿真 `focusEmulated: true`）：4 套剧本共 143/143 步全绿零报错（`smoke.json` 15/15、`editing-core.json` 43/43、`extreme-containers.json` 37/37、`visual-math.json` 48/48）。
4. `npm run lint`（基线零新增），并执行 `node tools/obs-debug/cli.mjs clean` 清理临时截图与沙盒笔记。

## 5. 回退方案

- 删除 `PLAN/PLAN_001~100/PLAN_071~080/PLAN_077.md`、`tools/obs-debug/suite.mjs` 及 3 份新增剧本 JSON，并撤销对 `src/editor/visual/geometryMap.ts`、`tests/visual/geometryMap.test.ts`、`tools/obs-debug/{cdp,scenarios,cli,obs-debug.test}.mjs`、`src/settings/settingAboutAndSpecial.ts` 与 `HANDOVER.md` 的修改即可完全回退。
