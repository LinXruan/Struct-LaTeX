# PLAN 106 — 预审通过并发布 1.2.7 版本

日期：2026-12-30

## 1. 需求与根因

- **需求**：将 `1.2.6` 之后完成的 3 项功能与修复打包发布为 `1.2.7` 版本（注：`PLAN_105` 已由 `190_pl_105` 占用，按 `GEMINI.md` 递增不复用旧号原则新建 `PLAN_106`），涵盖：
  - `PLAN_103`（`188_pl_103`）：支持 Obsidian 原生 Vim 模式模态联动兼容（GitHub Issue #6），新增统一三态状态场与双通道同步桥（`src/editor/vimMode.ts`），非插入态全面让权源码、插入态原地切入偏移对齐守卫与所见即所得代理 `Escape` / `Ctrl+[` / 空选区 `Ctrl+C` 退出桥接；
  - `PLAN_104`（`189_pl_104`）：支持纯水平空白边距缩进块级公式所见即所得与列表带缩进自动规范化（方案 1B + 2B + 3A），包括顶层/列表缩进块级公式闭界对称清理、缩进围栏与前置多行公式体扫描加固及块级公式回车保留缩进；
  - `PLAN_105`（`190_pl_105`）：修复初次点进数学公式块时光标在块最左端闪烁一次的问题，引入 `.is-positioned` 光标定位就绪门禁、抽离 `visualPendingClick.ts` 并消除 `ResizeObserver` 与异步首次渲染之间的抢跑和回调倒置。
- **预发布安全扫描结论（`community.obsidian.md` Preview Scan on `main` @ `3f00f72`）**：
  - `DEPENDENCIES`：**Pass**（`No vulnerable dependencies found.`）
  - `SOURCE CODE`：**3 条 Warning**（与 `1.2.6` 完全一致：`src/input/validation.ts:28` 两处已知 `new Function` 告警 + `src/settings/settingTab.ts:51` 声明式设置提示，无新增 Vim API 相关告警）
  - `CSS LINT`：**1 条 Warning**（与 `1.2.6` 完全一致：`styles.css:1032` 的 `text-decoration` 兼容性提示）
  - 合计 Warning：**4 条**，与 `1.2.6`（4 条）完全一致，零新增告警，满足发布门槛。
- **双轨版本与防掉索引要求**：
  - 发布版本 `1.2.6` → `1.2.7`（保持 `minAppVersion: "1.4.0"`），内部构建号 `BUILD_TAG` `"190"` → `"191"`；
  - 所有 JSON 配置文件以无 BOM UTF-8 写入；
  - 必须使用 `git push --atomic origin main 1.2.7` 原子推送提交与无前缀标签 `1.2.7`；
  - 待 `.github/workflows/release.yml` 构建签章完成后，按 `RELEASE.md` 与 `1.2.6` 风格补全 `1.2.7` Release 说明，随后在 `community.obsidian.md` 触发 `Check for new releases` 复核。

## 2. 目标语义与方案

1. **升级发布版本至 `1.2.7` 并递增 `BUILD_TAG` 至 `191`**：
   - `manifest.json`：`version` `"1.2.6"` → `"1.2.7"`；
   - `package.json`：`version` `"1.2.6"` → `"1.2.7"`；
   - `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.6"` → `"1.2.7"`；
   - `versions.json`：新增 `"1.2.7": "1.4.0"`；
   - `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"190"` → `"191"`（关于页显示 `v1.2.7 (191)`）。
2. **本地全链路门禁校验**：
   - 校验所有 JSON 无 BOM UTF-8 且版本与 `1.2.7` 一致；
   - 执行 `npm run typecheck`、`npm test`、工具链单测、`npm run lint`（2E/1W 基线零新增）与 `npm run build`（确认 `main.js` 未内联外部依赖）。
3. **原子推送与 Release 发布**：
   - 提交信息：`191_pl_106_1.2.7：预审通过并发布 1.2.7 版本`，创建无前缀 tag `1.2.7`；
   - 使用 `git push --atomic origin main 1.2.7` 原子推送；
   - 等待 GitHub Actions `release.yml` 构建、Build Provenance 签章并创建 Release `1.2.7`；
   - 按 `RELEASE.md` 的 `### 新增：` / `### 修复：` / `### 优化：` 结构与 `1.2.6` 风格补全 Release 说明。
4. **社区市场正式扫描复核**：
   - 通过 `browsermcp` 在 `https://community.obsidian.md/account/plugins/struct-latex/check-release` 触发 `Check for new releases`，等待扫描完成，确认 `Current release` 更新为 `1.2.7`、`RELEASES` / `DEPENDENCIES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 维持 4 条。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_106.md`：本发布计划文档。

### 修改
- `manifest.json`：`version` `"1.2.6"` → `"1.2.7"`
- `package.json`：`version` `"1.2.6"` → `"1.2.7"`
- `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.6"` → `"1.2.7"`
- `versions.json`：新增 `"1.2.7": "1.4.0"`
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"190"` → `"191"`

### 删除
- 无。

## 4. 验证方式

1. JSON 无 BOM UTF-8 与版本一致性校验通过（`manifest.json` / `package.json` / `package-lock.json` / `versions.json` / tag `1.2.7`）。
2. `npm run typecheck`、`npm test`、`tools/gemini-console/console.test.mjs`、`tools/obs-debug/obs-debug.test.mjs`、`npm run lint`（2E/1W 基线零新增）、`npm run build`（未内联外部依赖）全部通过。
3. GitHub Actions `release.yml` 成功，Release `1.2.7` 含 `main.js`、`manifest.json`、`styles.css` 三附件与 Build Provenance 签章，说明符合 `RELEASE.md`。
4. `community.obsidian.md` 正式扫描 `1.2.7` 完成，`Current release` 为 `1.2.7`，`RELEASES` / `DEPENDENCIES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 为 4 条（零新增）。

## 5. 回退方案

- 若发布后发现严重回归，可基于 `main` 发布热修复版本 `1.2.8`，或在确认未入索引前撤销远端/本地 `1.2.7` tag 与 Release 并回退 `191_pl_106_1.2.7` 提交。
