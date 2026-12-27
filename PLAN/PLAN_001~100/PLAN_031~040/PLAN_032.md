# PLAN 32 — 更新 README 并发布 1.1.0 版本

日期：2026-12-08

## 1. 需求与背景

- **需求**：将插件发布版本由 `1.0.3` 升级至 `1.1.0`、内部版本号 `BUILD_TAG` 由 `"126"` 递增至 `"127"`，同步更新中英文 README 补充近期核心特性，构建产物同步至本地测试库，并推送 `main` 与无前缀 tag `1.1.0` 触发 GitHub Actions 自动发版至 Obsidian 插件库。
- **自 `1.0.3` 以来的主要变更**：
  - `125_pl_30`：PC 与移动端设置界面交互与分层导航全面重构（圆角分组卡片、整行可点击导航、原生 `Menu`、独立导入/导出/重置弹窗、移动端单行 AppBar 全屏子页与原生返回手势栈、PC 端面包屑与 `Esc` 返回）。
  - `126_pl_31`：新增基于嵌套解析树的彩虹括号着色、彩色 Hex 词输入框、动态等数量嵌套括号实时预览与内联拖拽式 HSV 取色盘。
- **社区核查结论**：
  - 插件 `struct-latex` 已上架 Obsidian 社区插件库，元数据（`id`/`name`/`author`/`description`/`minAppVersion`）保持不变，推送合规 GitHub Release（tag `1.1.0`，含 `main.js`、`manifest.json`、`styles.css` 与构建溯源证明）即可供社区自动更新，无需再次向 `obsidian-releases` 提交 PR。
  - `1.0.3..HEAD` 新增代码通过 `npm run typecheck`、`npm test`、`npm run build` 与 `eslint-plugin-obsidianmd` 校验（0 新增报错/警告），新增 Obsidian API（`Menu`、`setWarning`、`showAtPosition`、`Modal` 等）均兼容 `minAppVersion: "1.4.0"`。

---

## 2. 目标语义与方案

1. **版本升级与双轨流水号递增**：
   - `manifest.json`、`package.json`、`package-lock.json` 的 `"version"` 升级至 `"1.1.0"`；
   - `versions.json` 新增 `"1.1.0": "1.4.0"`；
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"126"` 递增至 `"127"`。
2. **中英文 README 同步更新**：
   - 更新 `README.md` 与 `README.zh.md` 的功能与亮点列表，补充彩虹括号、左右双向单/多对象光标跳转、括号自适应（含绝对值）以及桌面/移动端设置界面支持，保持双语结构对齐且仅保留面向用户的简洁介绍。
3. **验证、同步与自动发版**：
   - 运行 `npm run typecheck`、`npm test`、`npm run build`、`npm run lint` 验证全部通过且 `main.js` 未内联外部依赖；
   - 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex`；
   - 提交并推送 `main` 与 tag `1.1.0` 至 `origin`，触发 `.github/workflows/release.yml` 自动构建与发布 GitHub Release。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_032.md`：本计划文档。

### 修改
- `manifest.json`、`versions.json`、`package.json`、`package-lock.json`
- `src/settings/settingAboutAndSpecial.ts`
- `README.md`、`README.zh.md`

---

## 4. 验证方式

- 运行 `npm run typecheck`、`npm test`、`npm run build`、`npm run lint`：类型检查与全部单测全绿、`main.js` 未内联 `obsidian` / `@codemirror/*`、ESLint 零新增报错。
- 校验 `manifest.json`、`versions.json`、`package.json`、`package-lock.json` 版本字段一致且无 BOM。
- 同步产物至 `TestObsidian` 供真机核验关于页显示 `v1.1.0 (127)`，并推送 `1.1.0` tag 触发 GitHub Actions 自动发版。

---

## 5. 回退方案

- 若需撤回，删除远端与本地 `1.1.0` tag 及对应 GitHub Release，回退本提交并重新构建同步即可恢复至 `1.0.3` 状态。
