# PLAN 124 — 预审通过并发布 1.3.0 版本

日期：2027-01-03

## 1. 需求与根因

- **需求**：将 `1.2.7` 之后完成的 `PLAN_107`～`PLAN_123` 共 17 项插件功能、重构与修复打包发布为 `1.3.0` 版本（含控制词-字母词法边界统一、真机测试双层隔离、行内预览五层布局重构、一次性多光标跳转点、源码态所见即所得光标与鼠标点选/拖拽、Markdown 表格嵌套宿主全面兼容 Issue #7、双层隔离写锁加固、Markdown 容器/单行策略/换行清理统一重构、特殊设置页与规则区按钮重组、规则编写文档/AI 一键复制/增量合并导入，以及消除 `styles.css` 中 `:has(.math-block)` 性能警告）。
- **预发布安全扫描结论（`community.obsidian.md` Preview Scan on `main` @ `0256d3f`）**：
  - `DEPENDENCIES`：**Pass**（`No vulnerable dependencies found.`）
  - `SOURCE CODE`：**3 条 Warning**（与 `1.2.7` 完全一致：`src/input/validation.ts:28` 两处已知 `new Function` 告警 + `src/settings/settingTab.ts:70` 声明式设置提示，行号由 `51` 移至 `70`，无新增）
  - `CSS LINT`：**1 条 Warning**（与 `1.2.7` 完全一致：`styles.css:1613` 的 `text-decoration` 兼容性提示，行号由 `1032` 移至 `1613`；`7d9c7c3` 曾新增的 4 处 `:has(.math-block)` 告警已在 `PLAN_123` 中彻底清除）
  - 合计 Warning：**4 条**，与 `1.2.7`（4 条）完全一致，零新增告警，满足发布门槛。
- **双轨版本与防掉索引要求**：
  - 发布版本 `1.2.7` → `1.3.0`（保持 `minAppVersion: "1.4.0"`），内部构建号 `BUILD_TAG` `"208"` → `"209"`；
  - 所有 JSON 配置文件以无 BOM UTF-8 写入；
  - 必须使用 `git push --atomic origin main 1.3.0` 原子推送提交与无前缀标签 `1.3.0`；
  - 待 `.github/workflows/release.yml` 构建签章完成后，按 `RELEASE.md` 与 `1.2.7` 风格补全 `1.3.0` Release 说明，随后在 `community.obsidian.md` 触发 `Check for new releases` 复核。

## 2. 目标语义与方案

1. **升级发布版本至 `1.3.0` 并递增 `BUILD_TAG` 至 `209`**：
   - `manifest.json`：`version` `"1.2.7"` → `"1.3.0"`；
   - `package.json`：`version` `"1.2.7"` → `"1.3.0"`；
   - `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.7"` → `"1.3.0"`；
   - `versions.json`：新增 `"1.3.0": "1.4.0"`；
   - `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"208"` → `"209"`（关于页显示 `v1.3.0 (209)`）。
2. **本地全链路门禁校验**：
   - 校验所有 JSON 无 BOM UTF-8 且版本与 `1.3.0` 一致；
   - 执行 `npm run typecheck`、`npm test`、工具链单测、`npm run lint`（2E/1W 基线零新增）与 `npm run build`（确认 `main.js` 未内联外部依赖）。
3. **原子推送与 Release 发布**：
   - 提交信息：`209_pl_124_1.3.0：预审通过并发布 1.3.0 版本`，创建无前缀轻量 tag `1.3.0`；
   - 使用 `git push --atomic origin main 1.3.0` 原子推送；
   - 等待 GitHub Actions `release.yml` 构建、Build Provenance 签章并创建 Release `1.3.0`；
   - 按 `RELEASE.md` 的 `### 新增：` / `### 修复：` / `### 优化：` 结构与 `1.2.7` 风格通过浏览器补全 Release 说明。
4. **社区市场正式扫描复核**：
   - 通过 `browsermcp` 在 `https://community.obsidian.md/account/plugins/struct-latex/check-release` 触发 `Check for new releases`，等待扫描完成，确认 `Current release` 更新为 `1.3.0`、`RELEASES` / `DEPENDENCIES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 维持 4 条。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_121~130/PLAN_124.md`：本发布计划文档。

### 修改
- `manifest.json`：`version` `"1.2.7"` → `"1.3.0"`
- `package.json`：`version` `"1.2.7"` → `"1.3.0"`
- `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.7"` → `"1.3.0"`
- `versions.json`：新增 `"1.3.0": "1.4.0"`
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"208"` → `"209"`

### 删除
- 无。

## 4. 验证方式

1. JSON 无 BOM UTF-8 与版本一致性校验通过（`manifest.json` / `package.json` / `package-lock.json` / `versions.json` / tag `1.3.0`）。
2. `npm run typecheck`、`npm test`、`tools/gemini-console/console.test.mjs`、`tools/obs-debug/obs-debug.test.mjs`、`npm run lint`（2E/1W 基线零新增）、`npm run build`（未内联外部依赖）全部通过。
3. GitHub Actions `release.yml` 成功，Release `1.3.0` 含 `main.js`、`manifest.json`、`styles.css` 三附件与 Build Provenance 签章，说明符合 `RELEASE.md`。
4. `community.obsidian.md` 正式扫描 `1.3.0` 完成，`Current release` 为 `1.3.0`，`RELEASES` / `DEPENDENCIES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 为 4 条（零新增）。

## 5. 回退方案

- 若发布后发现严重回归，可基于 `main` 发布热修复版本 `1.3.1`，或在确认未入索引前撤销远端/本地 `1.3.0` tag 与 Release 并回退 `209_pl_124_1.3.0` 提交。
