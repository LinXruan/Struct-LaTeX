# PLAN 52 — 修复 Obsidian Scorecard 扫描告警并发布 1.2.1 恢复市场检索

日期：2026-12-15

## 1. 需求与根因

- **现象**：插件 `1.1.0` 曾正常收录于 `obsidianmd/obsidian-releases` 的 `community-plugins.json`（截至 `2026-12-13T10:23:12Z` 仍在列，Scorecard 评级为 `Satisfactory`）；随后因 `130_pl_35` 期间提前修改 `manifest.json` 为 `1.1.2` 且无对应 Release 导致掉出索引，而 `1.2.0` 同步扫描后 Scorecard 评级从 `Satisfactory` 降为 `Caution`（34 条 Warning + 2 条 Disclosure），导致同步机器人尚未将其重新纳入 `community-plugins.json` 与网页搜索索引。
- **可消除的 `1.2.0` 新增扫描告警（共 22 条）**：
  1. `src/editor/visual/` 5 个文件中共有 **13 处** `doc.createElement(...)`，触发 `obsidianmd/prefer-create-el`；
  2. `src/editor/visual/visualProxyAdapter.ts:179` 存在 **1 处** `(event as InputEvent)`，触发 `no-unnecessary-type-assertion`；
  3. `styles.css`（1336–1422 行）共有 **6 处** `mjx-container` 未知标签选择器；
  4. `styles.css`（26、39 行）共有 **2 处**与 `overflow: hidden` 冗余的 `scrollbar-width: none`（`css-scrollbar` 兼容性提示）。

---

## 2. 目标语义与方案

1. **统一使用 Obsidian DOM 构造器（`src/editor/visual/`）**：
   - 将 `passiveMathWidget.ts`、`visualActionPill.ts`、`visualProxyAdapter.ts`、`visualSelectionRenderer.ts`、`visualWidgetSession.ts` 中全部 13 处 `doc.createElement(...)` 替换为 Obsidian `createDiv`、`createSpan`、`createEl` 及容器方法 `parent.createSpan`（保持节点层级、类名、属性与顺序 100% 等价）；
   - 将 `visualProxyAdapter.ts:179` 的 `(event as InputEvent).inputType` 改为基于 `"inputType" in event && typeof event.inputType === "string"` 的运行时收窄，消除类型断言。
2. **清理 CSS Lint 告警（`styles.css`）**：
   - 将 1336–1422 行的 `mjx-container` 与 `mjx-container[display]` 替换为高特异性 `.MathJax.MathJax` 与 `.MathJax.MathJax[display]`（与 `styles.css:30` 及 `PLAN_25` 保持一致）；
   - 移除 26、39 行紧邻 `overflow: hidden` 的冗余 `scrollbar-width: none;`。
3. **测试适配与版本升级（`1.2.1` / `BUILD_TAG = "149"`）**：
   - 更新 `tests/visual/visualFocusBridge.test.ts` 与 `tests/visual/visualOverlayAndTouch.test.ts` 的局部 DOM mock，在单测中安全桩化 `createDiv` / `createSpan` / `createEl` 并在用例结束后恢复现场；
   - 将 `manifest.json`、`package.json`、`package-lock.json` 升级至 `1.2.1`，`versions.json` 新增 `"1.2.1": "1.4.0"`，`BUILD_TAG` 递增至 `"149"`；
   - 推送 `main` 与无前缀 tag `1.2.1`，补全 Release 说明并在 Obsidian 开发者后台触发 `Check for new releases`，确认 Scorecard 评级恢复至 `Satisfactory` 或以上。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_052.md`：本计划文档。

### 修改
- `src/editor/visual/passiveMathWidget.ts`
- `src/editor/visual/visualActionPill.ts`
- `src/editor/visual/visualProxyAdapter.ts`
- `src/editor/visual/visualSelectionRenderer.ts`
- `src/editor/visual/visualWidgetSession.ts`
- `styles.css`
- `tests/visual/visualFocusBridge.test.ts`、`tests/visual/visualOverlayAndTouch.test.ts`
- `manifest.json`、`versions.json`、`package.json`、`package-lock.json`、`src/settings/settingAboutAndSpecial.ts`

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run build` 全部通过（单测 205/205 通过），`npm run lint` 无新增报错/警告。
2. 全库搜索确认 `src/` 中零 `createElement`（注释/字符串除外）、`styles.css` 中零 `mjx-container` 与 `scrollbar-width`，`main.js` 未内联外部依赖。
3. 同步产物至 `TestObsidian` 供真机复核；推送 `main` 与 tag `1.2.1` 等待 CI 发版并完善 Release notes。
4. 在 `community.obsidian.md` 触发 `Check for new releases`，确认 `1.2.1` 扫描完成且消除上述 22 条警告、评级脱离 `Caution`。

---

## 5. 回退方案

- 若出现兼容性问题，删除远端与本地 `1.2.1` tag 及 Release，回退 `149_pl_52_1.2.1` 提交并重新构建即可恢复至 `1.2.0` 状态。
