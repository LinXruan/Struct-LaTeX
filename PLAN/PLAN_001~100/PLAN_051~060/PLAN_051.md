# PLAN 51 — 更新 README、补写 1.1.0 发布说明并发布 1.2.0 版本

日期：2026-12-15

## 1. 需求与背景

- **需求**：将插件发布版本升级至 `1.2.0`、内部版本号 `BUILD_TAG` 由 `"147"` 递增至 `"148"`，同步更新中英文 README，清理 `versions.json` 中未发布的 `"1.1.2"` 条目，构建并同步产物至本地测试库，推送 `main` 与无前缀 tag `1.2.0` 触发 GitHub Actions 自动发版至 Obsidian 社区插件库，同时顺手补全已发布 tag `1.1.0` 缺失的 GitHub Release 更新说明。
- **自 `1.1.0` 以来的主要变更（`128_pl_33` ~ `147_pl_50`）**：
  - **移动端设置性能与动画修复（`pl_33`）**：重构为单 `Modal` 内部页面栈与常驻 GPU 合成层横向滑动过渡，消除移动端设置页闪屏与二级页面入场掉帧。
  - **所见即所得公式编辑（`pl_34` ~ `pl_50`）**：在实时预览模式下隐藏原始 TeX 源码并保持原地 MathJax 渲染编辑，支持类 MathType 光标导航、结构化删除、四向智能跳转、无花括号上下标标准化、环境空单元格占位框、层级光标缩放、鼠标/长按选区与双水滴手柄、单光标水滴拖拽、浮动操作胶囊与桌面端右键菜单、「临时源码模式」（含 PC 端块级公式右上角 `</>` 源码按钮接入）、几何驱动逐行自适应行内编辑框，以及设置页核心一级入口与「方向键步入公式」「禁用智能光标跳转触发」开关。
  - **架构重构与质量提升（`pl_43` ~ `pl_45` 等）**：重构纯视觉模型层、所见即所得编辑器层、编辑器触发管道、数学区缓存与设置导航架构，并持续扩充自动化单元测试与修复边界缺陷。

---

## 2. 目标语义与方案

1. **版本升级与双轨流水号递增**：
   - `manifest.json`、`package.json`、`package-lock.json` 的 `"version"` 升级至 `"1.2.0"`；
   - `versions.json` 移除未曾发版的 `"1.1.2": "1.4.0"` 并添加 `"1.2.0": "1.4.0"`，确保与实际发布 tag 一致；
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"147"` 递增至 `"148"`。
2. **中英文 README 同步更新**：
   - 在 `README.md` 与 `README.zh.md` 的功能列表中补充「所见即所得公式编辑」核心特性，并在亮点「双端适配 / Desktop & Mobile Ready」中同步体现设置界面与所见即所得公式编辑的双端支持。
3. **本地校验、同步与自动发版**：
   - 运行 `npm run typecheck`、`npm test`、`npm run build`、`npm run lint` 确认全绿且无新增 lint 报错/警告、`main.js` 未内联外部依赖；
   - 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\`；
   - 提交并推送 `main` 与无前缀 tag `1.2.0`，触发 `.github/workflows/release.yml` 自动构建与创建 GitHub Release。
4. **Release 更新说明补全与发布**：
   - 按 `RELEASE.md` 规范使用 `gh release edit` 分别补写 `1.1.0` 与完善 `1.2.0` 的中文更新说明（`### 新增：` / `### 修复：` / `### 优化：`）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_051~060/PLAN_051.md`：本计划文档。

### 修改
- `manifest.json`、`versions.json`、`package.json`、`package-lock.json`
- `src/settings/settingAboutAndSpecial.ts`
- `README.md`、`README.zh.md`

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run build` 全部通过（单测 205/205 通过），且 `main.js` 未内联 `obsidian`、`electron`、`@codemirror/*`、`@lezer/*`；`npm run lint` 零新增报错与警告。
2. 校验 `manifest.json`、`versions.json`、`package.json`、`package-lock.json` 版本字段均为 `1.2.0`、`versions["1.2.0"] === manifest.minAppVersion`，且文件均无 UTF-8 BOM。
3. 同步产物至 `TestObsidian` 供真机核验，确认工作区与测试库均无临时文件残留。
4. GitHub Actions `Release Obsidian Plugin` 工作流对 tag `1.2.0` 运行成功，且 `gh release view 1.1.0` 与 `gh release view 1.2.0` 均包含 `main.js`、`manifest.json`、`styles.css` 附件与规范中文更新说明。

---

## 5. 回退方案

- 若需撤回 `1.2.0` 发版，删除远端与本地 `1.2.0` tag 及对应 GitHub Release，回退 `148_pl_51_1.2.0` 提交并重新构建同步即可恢复至发布前状态；`1.1.0` Release 说明可随时通过 `gh release edit 1.1.0` 独立修正。
