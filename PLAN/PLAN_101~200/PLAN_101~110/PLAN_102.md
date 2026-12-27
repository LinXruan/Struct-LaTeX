# PLAN 102 — 预审通过并发布 1.2.6 版本

日期：2026-12-27

## 1. 需求与根因

- **需求**：将 `1.2.5` 之后完成的 4 项功能与修复（含文档分桶整理）打包发布为 `1.2.6` 版本，涵盖：
  - `PLAN_098`（`183_pl_98`）：统一所见即所得护盾集合连续性模型（`shieldedRanges` + `passiveHoldRanges`），彻底修复边界贴合、双相邻公式与非空选区触边公式按压露出源码，并清理已完结 BUG 文档；
  - `PLAN_099`（`184_pl_99`）：新增进入公式时自动规范化模块（`mathNormalizer.ts` / `mathNormalization.ts`）与「特殊设置 → 公式自动规范化」独立次级设置页，并修复行内公式末尾按回车拼出 `\\$` 导致爆回源码；
  - `PLAN_100`（`185_pl_100`）：统一块级公式容器行边界契约（`blockMathContainer.ts`）、修复零宽 `HyperMD-empty-line` 截断扫描、新增在途空行内 `$|$` 状态场（`emptyInlineMathField.ts`），并支持顶层非独占块级公式自动规范化晋升所见即所得；
  - `d87b403`（`chore`）：将 `PLAN` 重组为百位/十位两级 3 位补零分桶并同步更新 `GEMINI.md`；
  - `PLAN_101`（`186_pl_101`）：统一所有非文本容器多行闭合定界符换行保护（修复 GitHub Issue #5 `\begin{align}` 退格吃换行）与可视化停靠点/选区空白等价区间模型 `[rangeFrom, rangeTo]`（修复 `\begin{cases}` / `mb22` / 选区替换等偏左错位与吞键）。
- **预发布安全扫描结论（`community.obsidian.md` Preview Scan on `main` @ `6f057b1`）**：
  - `DEPENDENCIES`：**Pass**（`No vulnerable dependencies found.`）
  - `SOURCE CODE`：**3 条 Warning**（与 `1.2.5` 完全一致：`src/input/validation.ts:28` 两处已知 `new Function` 告警 + `src/settings/settingTab.ts:51` 声明式设置提示，行号较 `1.2.5` 的 `50` 微移 1 行）
  - `CSS LINT`：**1 条 Warning**（与 `1.2.5` 完全一致：`styles.css:1032` 的 `text-decoration` 兼容性提示）
  - 合计 Warning：**4 条**，与 `1.2.5`（4 条）完全相同，零新增告警，满足发布门槛。
- **双轨版本与防掉索引要求**：
  - 发布版本 `1.2.5` → `1.2.6`（保持 `minAppVersion: "1.4.0"`），内部构建号 `BUILD_TAG` `"186"` → `"187"`；
  - 所有 JSON 配置文件以无 BOM UTF-8 写入；
  - 必须使用 `git push --atomic origin main 1.2.6` 原子推送提交与无前缀标签 `1.2.6`；
  - 待 `.github/workflows/release.yml` 构建签章完成后，按 `RELEASE.md` 与 `1.2.5` 风格补全 `1.2.6` Release 说明，随后在 `community.obsidian.md` 触发 `Check for new releases` 复核。

## 2. 目标语义与方案

1. **升级发布版本至 `1.2.6` 并递增 `BUILD_TAG` 至 `187`**：
   - `manifest.json`：`version` `"1.2.5"` → `"1.2.6"`；
   - `package.json`：`version` `"1.2.5"` → `"1.2.6"`；
   - `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.5"` → `"1.2.6"`；
   - `versions.json`：新增 `"1.2.6": "1.4.0"`；
   - `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"186"` → `"187"`（关于页显示 `v1.2.6 (187)`）。
2. **本地全链路门禁校验**：
   - 校验所有 JSON 无 BOM UTF-8 且版本与 `1.2.6` 一致；
   - 执行 `typecheck`、`npm test`、`npm run lint`（2E/1W 基线零新增）、`npm run build`（确认 `main.js` 未内联外部依赖）与工具链单测。
3. **原子推送与 Release 发布**：
   - 提交信息：`187_pl_102_1.2.6：预审通过并发布 1.2.6 版本`，创建无前缀 tag `1.2.6`；
   - 使用 `git push --atomic origin main 1.2.6` 原子推送；
   - 等待 GitHub Actions `release.yml` 构建、Build Provenance 签章并创建 Release `1.2.6`；
   - 按 `RELEASE.md` 的 `### 新增：` / `### 修复：` / `### 优化：` 结构与 `1.2.5` 风格补全 Release 说明。
4. **社区市场正式扫描复核**：
   - 通过 `browsermcp` 在 `https://community.obsidian.md/account/plugins/struct-latex/check-release` 触发 `Check for new releases`，等待扫描完成，确认 `Current release` 更新为 `1.2.6`、`RELEASES` / `DEPENDENCIES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 维持 4 条。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_102.md`：本发布计划文档。

### 修改
- `manifest.json`：`version` `"1.2.5"` → `"1.2.6"`
- `package.json`：`version` `"1.2.5"` → `"1.2.6"`
- `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.5"` → `"1.2.6"`
- `versions.json`：新增 `"1.2.6": "1.4.0"`
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"186"` → `"187"`

### 删除
- 无。

## 4. 验证方式

1. JSON 无 BOM UTF-8 与版本一致性校验通过（`manifest.json` / `package.json` / `package-lock.json` / `versions.json` / tag `1.2.6`）。
2. `typecheck`、`npm test`、`tools/gemini-console/console.test.mjs`、`tools/obs-debug/obs-debug.test.mjs`、`npm run lint`（2E/1W 基线零新增）、`npm run build`（未内联外部依赖）全部通过。
3. GitHub Actions `release.yml` 成功，Release `1.2.6` 含 `main.js`、`manifest.json`、`styles.css` 三附件与 Build Provenance 签章，说明符合 `RELEASE.md`。
4. `community.obsidian.md` 正式扫描 `1.2.6` 完成，`Current release` 为 `1.2.6`，`RELEASES` / `DEPENDENCIES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 为 4 条（零新增）。

## 5. 回退方案

- 若发布后发现严重回归，可基于 `main` 发布热修复版本 `1.2.7`，或在确认未入索引前撤销远端/本地 `1.2.6` tag 与 Release 并回退 `187_pl_102_1.2.6` 提交。
