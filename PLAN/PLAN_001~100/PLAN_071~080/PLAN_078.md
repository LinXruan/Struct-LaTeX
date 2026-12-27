# PLAN 78 — 修复 Obsidian 预审 `unbound-method` 告警并发布 1.2.3 版本

日期：2026-12-22

## 1. 需求与根因

- **需求**：将 `1.2.2` 之后积累的双向括号自动伸缩与范数方言修正（`PLAN_71`）、统一按键/文本输入管线与单行容器展平及双源命令词典（`PLAN_73`）、反馈交流 QQ 群入口（`PLAN_74`）、多轮模糊测试/CM6 集成测试/真机 CDP 回归剧本库及期间修复的全部稳定性缺陷（`PLAN_72` / `PLAN_75` / `PLAN_76` / `PLAN_77`）打包发布为 `1.2.3` 版本，并按双轨版本规范将 `BUILD_TAG` 从 `"164"` 递增至 `"165"`。
- **预发布安全扫描结论（`community.obsidian.md` Preview Scan on `main` @ `0c36a6c`）**：
  - `DEPENDENCIES`：**Pass**（`No vulnerable dependencies found.`）
  - `SOURCE CODE` / `CSS LINT`：总 Warning 从 `1.2.2` 的 **4 条**增至 **5 条**，唯一新增为 `src/input/ruleCompiler.ts:132-133` 的 `@typescript-eslint/unbound-method` 告警。
  - **根因**：`src/input/commandCatalog.ts` 中 `CommandLookup` 使用了方法签名（`isKnownCommand(cmd: string): boolean` / `isCommandPrefix(prefix: string): boolean`）且未声明 `this: void`，在 `ruleCompiler.ts` 作为函数引用传出时触发 `unbound-method` 检查。
- **防误操作要求**：遵循原子推送原则，使用 `git push --atomic origin main 1.2.3` 将提交与无前缀 tag `1.2.3` 原子推送，并在 GitHub Actions 构建签章完成后按 `RELEASE.md` 更新说明，再于 `community.obsidian.md` 触发 `Check for new releases` 复核。

## 2. 目标语义与方案

1. **消除预审新增告警**：
   - 将 `src/input/commandCatalog.ts` 中 `CommandLookup` 的 `isKnownCommand` / `isCommandPrefix` 改为 `readonly` 函数属性签名（`readonly isKnownCommand: (cmd: string) => boolean;` / `readonly isCommandPrefix: (prefix: string) => boolean;`），零运行时行为变更。
2. **同步升级发布版本号至 `1.2.3` 并保持 `minAppVersion: "1.4.0"`**：
   - 更新 `manifest.json`、`package.json`、`package-lock.json`（根与 `packages[""]`）为 `"1.2.3"`；
   - 在 `versions.json` 新增 `"1.2.3": "1.4.0"`；
   - 将 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 更新为 `"165"`（关于页显示 `v1.2.3 (165)`）。
3. **本地验证与原子发布**：
   - 执行 `node tools/gemini-console/call.mjs verify deploy=true` 校验 `typecheck` / `test` / `lint` / `build` 与测试库部署，确认 JSON 均为无 BOM UTF-8 且 `main.js` 未内联外部依赖；
   - 以 `165_pl_78_1.2.3：修复预审 unbound-method 告警并发布 1.2.3 版本` 提交，打无前缀 tag `1.2.3`，通过 `git push --atomic origin main 1.2.3` 原子推送；
   - 等待 `.github/workflows/release.yml` 完成构建、Build Provenance 签章与 Release 创建，按 `RELEASE.md` 格式更新 `1.2.3` Release 说明。
4. **社区市场扫描复核**：
   - 在 `https://community.obsidian.md/account/plugins/struct-latex/check-release` 触发 `Check for new releases`，等待 `1.2.3` 正式扫描完成并确认警告数回落至 4 条、`DEPENDENCIES` 与 `Releases` 签章均 `Pass`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_071~080/PLAN_078.md`：本发布计划文档。

### 修改
- `src/input/commandCatalog.ts`：`CommandLookup` 的 `isKnownCommand` / `isCommandPrefix` 改为 `readonly` 函数属性签名以消除 `unbound-method` 告警。
- `manifest.json`：`version` `1.2.2` → `1.2.3`
- `package.json`：`version` `1.2.2` → `1.2.3`
- `package-lock.json`：根 `version` 与 `packages[""].version` `1.2.2` → `1.2.3`
- `versions.json`：新增 `"1.2.3": "1.4.0"`
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"164"` → `"165"`

### 删除
- 无。

## 4. 验证方式

1. `node tools/gemini-console/call.mjs verify deploy=true` 全绿（`typecheck` / `test` / `lint` 基线零新增 / `build` / `deploy_pc`）。
2. 所有 JSON 文件无 BOM UTF-8，且 `manifest.json` / `package.json` / `package-lock.json` / `versions.json` / tag `1.2.3` 严格一致；`main.js` 保持全部外部依赖 `require(...)`。
3. GitHub Actions `release.yml` 运行成功，Release `1.2.3` 包含 `main.js`、`manifest.json`、`styles.css` 三个附件及 Build Provenance 签章，说明符合 `RELEASE.md`。
4. `community.obsidian.md` 正式扫描 `1.2.3` 完成，确认 `Current release` 更新为 `1.2.3`、`DEPENDENCIES` 与 `Releases` 均 `Pass`，总 Warning 回落至 4 条（零新增）。

## 5. 回退方案

- 若发布后发现严重问题，可删除远端/本地 `1.2.3` tag 与 Release 并回退 `165_pl_78_1.2.3` 提交，或直接基于 `main` 发布热修复版本 `1.2.4`。
