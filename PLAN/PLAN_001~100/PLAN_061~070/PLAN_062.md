# PLAN 62 — 零功能影响安全与静态扫描告警精简

日期：2026-12-16

## 1. 需求与根因

- **需求**：在不影响任何现有功能与兼容性（含 Obsidian `1.4.0+`、用户自定义 JS 规则/触发器、移动端粘贴与本地 JSON 配置结构）的前提下，消除所有可无损清理的 Obsidian 安全扫描/静态分析警告，并按规范递增内部版本号 `BUILD_TAG`（`"149"` → `"150"`）。
- **现状排查与可无损清理项**：
  1. `src/settings/settingAboutAndSpecial.ts` 使用 `new DOMParser().parseFromString(LOGO_SVG, "image/svg+xml")` 与 `importNode` 解析静态 SVG 字符串，同时引入了 `DOMParser`、`importNode` 与 `http://www.w3.org/2000/svg` 字面量（易触发 HTML/XML 解析类安全扫描告警）。
  2. `new Function("ctx", ...)` 在 `src/input/previewEvaluator.ts`、`src/input/ruleCompiler.ts`、`src/input/triggerEngine.ts`（2 处）与 `src/input/validation.ts` 中共重复出现 **5 处**，导致 `npm run lint` 产生 **10 条** `no-implied-eval` / `[no-new-func]` 报错及 `main.js` 中 5 处 `Function(` 调用点。
- **暂不动项（按用户确认保留）**：
  - 彻底移除仅剩的 1 处 `new Function`（需取消自定义 JS 规则或实现 AST 子集解释器，改动较大或影响功能）；
  - `navigator.clipboard.readText/writeText`（移除会影响移动端剪贴板粘贴/复制体验）；
  - `app.vault.adapter`（迁入 `data.json` 会改变现有 `rules.json` / `trigger.json` 文件工作流）；
  - `mobileToolbarSync.ts`（影响移动端工具栏同步开关与首启注册）；
  - `settingTab.ts` 的 `getSettingDefinitions()` 警告（需放弃 `1.4~1.12` 并重写交互界面）。

---

## 2. 目标语义与方案

1. **SVG Logo 改用 Obsidian 原生 `createSvg`（`src/settings/settingAboutAndSpecial.ts`）**：
   - 移除 `LOGO_SVG` XML 字符串、`new DOMParser().parseFromString(...)` 与 `importNode`；
   - 定义纯数据数组 `LOGO_PATHS`，通过 `logoWrap.createSvg("svg", { attr: { viewBox: "0 0 343 94", fill: "none", "aria-label": "Struct LaTeX" } })` 与循环 `svg.createSvg("path", { cls, attr: { d } })` 构建完全等价的 SVG DOM 树。
2. **集中封装并复用单点 JS 编译辅助函数（`src/input/`）**：
   - 在 `src/input/validation.ts` 导出统一辅助函数 `compileJsCallback<T extends (ctx: InputRuleContext) => unknown>(code: string): T`；
   - `validation.ts`、`ruleCompiler.ts`、`previewEvaluator.ts`、`triggerEngine.ts`（语法校验与运行编译两处）统一复用 `compileJsCallback`，保持入参、返回值与 `SyntaxError` 报错语义 100% 不变；
   - 使 `npm run lint` 中 `new Function` 相关报错由 **10 条降至 2 条**，`main.js` 中 `Function(` / `new Function` 由 **5 处降至 1 处**。
3. **测试补充与版本号递增**：
   - 在 `tests/settings/toolbarAndI18n.test.ts` 补充 `compileJsCallback` 合法编译与语法异常抛出单测；
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 从 `"149"` 递增为 `"150"`（发布语义版本保持 `1.2.1`）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_062.md`：本计划文档。

### 修改
- `src/settings/settingAboutAndSpecial.ts`
- `src/input/validation.ts`
- `src/input/ruleCompiler.ts`
- `src/input/previewEvaluator.ts`
- `src/input/triggerEngine.ts`
- `tests/settings/toolbarAndI18n.test.ts`

---

## 4. 验证方式

1. 运行 `npm run typecheck`、`npm test`、`npm run build` 全部通过。
2. 运行 `npm run lint`，确认 `new Function` 报错由 10 条降至 2 条（其余仅有已知保留项 `settingTab.ts` 1 条 warning）。
3. 扫描 `src/` 与 `main.js`，确认 `DOMParser`、`importNode`、`http://` 均为 **0 处**，`new Function` / `Function(` 仅余 **1 处**，且 `main.js` 未内联 `obsidian`、`electron`、`@codemirror/*`、`@lezer/*`。
4. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex` 供真机核验「关于」页 Logo、规则编译、预览与触发器。

---

## 5. 回退方案

- 通过 Git 回退上述修改文件并重新执行 `npm run build` 即可完整还原。
