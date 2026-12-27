# PLAN 84 — 预审通过并发布 1.2.4 版本

日期：2026-12-23

## 1. 需求与根因

- **需求**：将 `1.2.3` 之后积累的全部架构统一与缺陷修复打包发布为 `1.2.4` 版本，涵盖：
  - `PLAN_79`（`166_pl_79`）：统一声明式 `SlotMode` / `Slot.raw` 模型与所见即所得同步 MathJax 预检回退架构（修复 GitHub Issue #3：含 `\hspace{2em}` 等命令的公式块光标被挤出 `$$`）；
  - `PLAN_80`（`167_pl_80`）：修复已确认 Bug 批次 1–4 共 **25 项**缺陷（纯解析层 11/11 + 纯输入层 14/14）；
  - `PLAN_81`（`168_pl_81`）：修复已确认 Bug 批次 5–8 共 **25 项**缺陷（可视化纯模型与 i18n 7/7 + CM6 编辑器集成层 12/12 + 可视化输入/粘贴/生命周期 6/6）；
  - `PLAN_82`（`169_pl_82`）：修复已确认 Bug 批次 9–11 共 **18 项**缺陷（可视化几何/触控 6/6 + 设置归一化/持久化竞态/草稿 6/6 + 设置 UI/调试守卫/测试脚本 6/6），至此 68 项已确认 Bug 全部收口；
  - `PLAN_83`（`170_pl_83`）：统一所见即所得单源视图焦点模型（移除 Obsidian `Editor.prototype` 猴补丁，下沉为实例级 `EditorView.hasFocus` 托管 + 对称 10ms `scheduleFocusSync` + `transactionFilter` 保护），并统一加固 `input.type.compose` 微任务状态守卫（修复 GitHub Issue #4：与 `IMSwitch in Math Block` 冲突）。
- **预发布安全扫描结论（`community.obsidian.md` Preview Scan on `main` @ `83565a7`）**：
  - `DEPENDENCIES`：**Pass**（`No vulnerable dependencies found.`）
  - `SOURCE CODE`：**3 条 Warning**（与 `1.2.3` 完全一致：`src/input/validation.ts:18` 两处已知 `new Function` 告警 + `src/settings/settingTab.ts:48` 声明式设置提示，行号由 `47` 移至 `48`）
  - `CSS LINT`：**1 条 Warning**（与 `1.2.3` 完全一致：`styles.css:1032` 的 `text-decoration` 兼容性提示）
  - 合计 Warning：**4 条**，与 `1.2.3`（4 条）完全相同，满足发布门槛。
- **双轨版本与防掉索引要求**：
  - 发布版本 `1.2.3` → `1.2.4`（保持 `minAppVersion: "1.4.0"`），内部构建号 `BUILD_TAG` `"170"` → `"171"`；
  - 所有 JSON 文件以无 BOM UTF-8 写入；
  - 使用 `git push --atomic origin main 1.2.4` 原子推送提交与无前缀标签 `1.2.4`；
  - 待 `.github/workflows/release.yml` 构建签章完成后，通过浏览器按 `RELEASE.md` 格式更新详尽的 `1.2.4` Release 更新说明（完整覆盖全部架构改动与 68 项 Bug 修复清单），随后在 `community.obsidian.md` 触发 `Check for new releases` 复核。

## 2. 目标语义与方案

1. **升级发布版本至 `1.2.4` 并递增 `BUILD_TAG` 至 `171`**：
   - `manifest.json`：`version` `"1.2.3"` → `"1.2.4"`；
   - `package.json`：`version` `"1.2.3"` → `"1.2.4"`；
   - `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.3"` → `"1.2.4"`；
   - `versions.json`：新增 `"1.2.4": "1.4.0"`；
   - `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"170"` → `"171"`（关于页显示 `v1.2.4 (171)`）。
2. **本地全链路门禁校验与部署**：
   - 校验所有 JSON 无 BOM 且版本与 `1.2.4` 一致；
   - 执行 `typecheck`、`test`、`obs-debug.test.mjs`、`lint`（基线零新增）、`build`（确认 `main.js` 未内联外部依赖）并同步部署至 `TestObsidian`（优先走 `tools/gemini-console` 或等价本地脚本，并确认热重载零报错）。
3. **原子推送与 Release 发布**：
   - 以 `171_pl_84_1.2.4：预审通过并发布 1.2.4 版本` 提交，创建无前缀 tag `1.2.4`；
   - 执行 `git push --atomic origin main 1.2.4`；
   - 等待 GitHub Actions `release.yml` 构建、Build Provenance 签章并创建 Release `1.2.4`；
   - 使用 `browser` MCP 编辑 Release `1.2.4` 说明，按 `RELEASE.md` 的 `### 新增：` / `### 修复：` / `### 优化：` 结构详尽记录全部特性、Issue #3 / #4、68 项 Bug 修复及架构优化。
4. **社区市场正式扫描复核**：
   - 在 `https://community.obsidian.md/account/plugins/struct-latex/check-release` 触发 `Check for new releases`，确认 `Current release` 更新为 `1.2.4`、`RELEASES` 签章、`DEPENDENCIES` 与 `BUILD VERIFICATION` 均为 `Pass`，总 Warning 维持 4 条。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_081~090/PLAN_084.md`：本发布计划文档。

### 修改
- `manifest.json`：`version` `"1.2.3"` → `"1.2.4"`
- `package.json`：`version` `"1.2.3"` → `"1.2.4"`
- `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.3"` → `"1.2.4"`
- `versions.json`：新增 `"1.2.4": "1.4.0"`
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"170"` → `"171"`

### 删除
- 无。

## 4. 验证方式

1. JSON 无 BOM UTF-8 与版本一致性校验通过（`manifest.json` / `package.json` / `package-lock.json` / `versions.json` / tag `1.2.4`）。
2. `typecheck`、`npm test`、`tools/obs-debug/obs-debug.test.mjs`、`npm run lint`（2E/1W 基线零新增）、`npm run build`（未内联外部依赖）与本地测试库部署全部通过。
3. GitHub Actions `release.yml` 成功，Release `1.2.4` 含 `main.js`、`manifest.json`、`styles.css` 三附件与 Build Provenance 签章，说明符合 `RELEASE.md`。
4. `community.obsidian.md` 正式扫描 `1.2.4` 完成，`Current release` 为 `1.2.4`，`DEPENDENCIES` / `RELEASES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 为 4 条（零新增）。

## 5. 回退方案

- 若发布后发现严重回归，可删除远端/本地 `1.2.4` tag 与 Release 并回退 `171_pl_84_1.2.4` 提交，或直接基于 `main` 发布热修复版本 `1.2.5`。
