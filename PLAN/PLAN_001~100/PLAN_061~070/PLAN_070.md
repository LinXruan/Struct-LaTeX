# PLAN 70 — 发布 1.2.2 版本至 Obsidian 社区市场

日期：2026-12-20

## 1. 需求与根因

- **需求**：将 `1.2.1` 之后积累的安全告警精简（`PLAN_62`）、私有移动端工具栏 API 移除（`PLAN_63`）、Callout/引用块与非独占块级公式兼容重构（`PLAN_64`/`PLAN_65`/`PLAN_67`）、可视化焦点竞态与跨平台 `Ctrl+` 快捷键修复（`PLAN_68`）及水平越界退出逻辑统一（`PLAN_69`）打包发布为 `1.2.2` 版本，并按双轨版本规范将 `BUILD_TAG` 从 `"156"` 递增至 `"157"`。
- **预发布安全扫描结论（`community.obsidian.md` Preview Scan on `main` @ `61f53c4`）**：
  - `DEPENDENCIES`：**Pass**（`No vulnerable dependencies found.`）
  - `SOURCE CODE` / `CSS LINT`：总 Warning 从 `1.2.1` 的 **12 条**降至 **4 条**（仅余 `src/input/validation.ts:18` 的 2 条 `new Function` 警告、`src/settings/settingTab.ts:47` 的 1 条声明式设置警告，以及 `styles.css:1032` 的 1 条 `text-decoration` 兼容性警告）；零新增告警、零私有 API 调用。
- **防误操作要求**：汲取此前提前推送 `manifest.json` 但缺少对应 Release 导致掉出索引的教训，本次发布必须使用 `git push --atomic origin main 1.2.2` 将提交与无前缀 tag `1.2.2` 原子推送，并在 GitHub Actions 构建签章完成后再于 `community.obsidian.md` 触发 `Check for new releases`。

## 2. 目标语义与方案

1. **同步升级发布版本号至 `1.2.2` 并保持 `minAppVersion: "1.4.0"`**：
   - 更新 `manifest.json`、`package.json`、`package-lock.json`（根与 `packages[""]`）为 `"1.2.2"`；
   - 在 `versions.json` 新增 `"1.2.2": "1.4.0"`；
   - 将 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 更新为 `"157"`（关于页显示 `v1.2.2 (157)`）。
2. **本地验证与原子发布**：
   - 通过 `npm run typecheck`、`npm test`、`npm run lint` 与 `npm run build` 校验产物与依赖；
   - 以 `157_pl_70_1.2.2：安全预审通过并发布 1.2.2 版本` 提交，打无前缀 tag `1.2.2`，通过 `git push --atomic origin main 1.2.2` 原子推送；
   - 等待 `.github/workflows/release.yml` 完成构建、Build Provenance 签章与 Release 创建，按 `RELEASE.md` 规范更新 `1.2.2` Release 说明。
3. **社区市场扫描复核**：
   - 在 `https://community.obsidian.md/account/plugins/struct-latex/check-release` 触发 `Check for new releases`，等待 `1.2.2` 正式扫描完成并确认公开页面版本更新且 Scorecard 保持 `Satisfactory` 或以上。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_070.md`：本发布计划文档。

### 修改
- `manifest.json`：`version` `1.2.1` → `1.2.2`
- `package.json`：`version` `1.2.1` → `1.2.2`
- `package-lock.json`：根 `version` 与 `packages[""].version` `1.2.1` → `1.2.2`
- `versions.json`：新增 `"1.2.2": "1.4.0"`
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"156"` → `"157"`

### 删除
- 无。

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run build` 全部通过，`npm run lint` 维持已知 2 errors + 1 warning 且零新增。
2. 确认 JSON 文件均为无 BOM UTF-8 且 `manifest.json` / `package.json` / `package-lock.json` / `versions.json` / tag `1.2.2` 严格一致。
3. GitHub Actions `release.yml` 运行成功，Release `1.2.2` 包含 `main.js`、`manifest.json`、`styles.css` 三个附件及签章。
4. `community.obsidian.md` 正式扫描 `1.2.2` 完成，公开页显示 `Current version: 1.2.2`，`Review` 保持 `Satisfactory` 且 Warning 降至 4 条。

## 5. 回退方案

- 若发布后发现严重问题，可删除远端/本地 `1.2.2` tag 与 Release 并回退 `157_pl_70_1.2.2` 提交，或直接基于 `main` 发布热修复版本 `1.2.3`。
