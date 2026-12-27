# PLAN 97 — 预审通过并发布 1.2.5 版本

日期：2026-12-25

## 1. 需求与根因

- **需求**：将 `1.2.4` 之后完成的 10 批极简架构重构（82 项已确认缺陷全量收口）与公式外按压露出源码专项修复打包发布为 `1.2.5` 版本，涵盖：
  - `PLAN_86`（`pl_86`，BUG 1）：基建门禁、共享原子锁与 CDP 探针重构（8.5 项：`S-01`、`S-02`、`S-12`~`S-15`、`S-20`、`S-21`、`S-22a`）；
  - `PLAN_87`（`172_pl_87`，BUG 2）：纯解析层重构——统一 `Slot.mode: SlotMode`、`%` 行注释 trivia、命令 `*` 变体签名、真 `O(N)` 匹配栈与显式栈迭代引擎（9 项：`P-01`~`P-09`）；
  - `PLAN_88`（`173_pl_88`，BUG 3）：编辑器核心底座重构——公共 `didSyntaxTreeChange` / `isImeComposingEvent` 护栏、活视图注册表、判别联合熔断态数学区扫描与去负缓存 MathJax LRU（7 项：`E-01`、`VE-07`、`E-02`、`E-04`、`E-05`、`E-06`、`E-07`）；
  - `PLAN_89`（`174_pl_89`，BUG 4）：智能输入纯引擎重构——补全 30+ AMS 命令词典、反斜杠奇偶统一、共享入口 Schema 校验、静态 ReDoS / JS 慢执行熔断与预览复用 `ruleEngine`（10 项：`I-01`、`I-02`、`I-04`、`I-05`、`S-11`、`I-08`、`I-10`、`I-11`、`I-12`、`I-14`）；
  - `PLAN_90`（`175_pl_90`，BUG 5）：CM6 键盘、修饰键、上下文感知 Chord 预检与 IME preedit 替换路由重构（5 项：`I-03`、`I-06`、`I-07`、`I-09`、`I-13`）；
  - `PLAN_91`（`176_pl_91`，BUG 6）：纯视觉模型层重构——单一视觉投影 IR（`visualProjection.ts`）、单点安全分类与结构选区边界收口（11 项：`VM-01`~`VM-08`、`VM-10`~`VM-12`）；
  - `PLAN_92`（`177_pl_92`，BUG 7）：可视化 CM6 单源焦点状态机、per-Window `Keymap.Scope` 所有权、异步代次守卫与精准 `domSelectionGuard`（9 项：`VE-01`、`E-03`〔含 `VE-17`〕、`VE-03`~`VE-06`、`VE-13`、`VE-16`、`VE-19`）；
  - `PLAN_93`（`178_pl_93`）：统一所见即所得被动护盾连续性模型（`passiveHoldRange`），修复公式外左键按压及跨公式点击露出源码问题；
  - `PLAN_94`（`179_pl_94`，BUG 8）：可视化代理输入白名单协议、统一 IME 守卫、写后删事务剪切、独立空公式删除与语言切换实时刷新命令名（5 项：`VE-02`、`VE-08`、`VE-09`、`VE-11`、`E-08`）；
  - `PLAN_95`（`180_pl_95`，BUG 9）：可视化单点归一化缩放坐标系、二维水平相交行裁切、`visualViewport` 胶囊定位与触控取消守卫（5.5 项：`VE-10`、`VE-12`、`VE-14`、`VE-15`、`VE-18`、`S-22b`）；
  - `PLAN_96`（`181_pl_96`，BUG 10）：设置页共享单指拖拽原语、事务化草稿存储、预览代次守卫、录制器互斥与移动端 Grid 布局修复（12 项：`S-03`~`S-10`、`S-16`~`S-19`）。
- **预发布安全扫描结论（`community.obsidian.md` Preview Scan on `main` @ `f203b6d`）**：
  - `DEPENDENCIES`：**Pass**（`No vulnerable dependencies found.`）
  - `SOURCE CODE`：**3 条 Warning**（与 `1.2.4` 完全一致：`src/input/validation.ts:28` 两处已知 `new Function` 告警 + `src/settings/settingTab.ts:50` 声明式设置提示；行号较 `1.2.4` 的 `18` / `48` 微移）
  - `CSS LINT`：**1 条 Warning**（与 `1.2.4` 完全一致：`styles.css:1032` 的 `text-decoration` 兼容性提示）
  - 合计 Warning：**4 条**，与 `1.2.4`（4 条）完全相同，满足发布门槛。
- **双轨版本与防掉索引要求**：
  - 发布版本 `1.2.4` → `1.2.5`（保持 `minAppVersion: "1.4.0"`），内部构建号 `BUILD_TAG` `"181"` → `"182"`；
  - 所有 JSON 文件以无 BOM UTF-8 写入；
  - 使用 `git push --atomic` 原子推送提交与无前缀标签 `1.2.5`；
  - 待 `.github/workflows/release.yml` 构建签章完成后，按 `RELEASE.md` 与 `1.2.4` 的格式补全 `1.2.5` Release 更新说明，随后在 `community.obsidian.md` 触发 `Check for new releases` 复核。

## 2. 目标语义与方案

1. **升级发布版本至 `1.2.5` 并递增 `BUILD_TAG` 至 `182`**：
   - `manifest.json`：`version` `"1.2.4"` → `"1.2.5"`；
   - `package.json`：`version` `"1.2.4"` → `"1.2.5"`；
   - `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.4"` → `"1.2.5"`；
   - `versions.json`：新增 `"1.2.5": "1.4.0"`；
   - `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"181"` → `"182"`（关于页显示 `v1.2.5 (182)`）。
2. **本地全链路门禁校验**：
   - 校验所有 JSON 无 BOM 且版本与 `1.2.5` 一致；
   - 执行 `typecheck`、`npm test`、`tools/obs-debug/obs-debug.test.mjs`、`tools/gemini-console/console.test.mjs`、`npm run lint`（基线零新增）、`npm run build`（确认 `main.js` 未内联外部依赖）。
3. **原子推送与 Release 发布**：
   - 以 `182_pl_97_1.2.5：预审通过并发布 1.2.5 版本` 提交，无前缀 tag `1.2.5`；
   - 清理先前错号推送 `63742e4` 触发的旧 Release 与旧 tag（未触发社区索引前），原子推送新版 `main` 与 `1.2.5`；
   - 等待 GitHub Actions `release.yml` 构建、Build Provenance 签章并创建 Release `1.2.5`；
   - 按 `RELEASE.md` 的 `### 新增：` / `### 修复：` / `### 优化：` 结构与 `1.2.4` note 风格更新 `1.2.5` Release 说明。
4. **社区市场正式扫描复核**：
   - 在 `https://community.obsidian.md/account/plugins/struct-latex/check-release` 触发 `Check for new releases`，确认 `Current release` 更新为 `1.2.5`、`RELEASES` / `DEPENDENCIES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 维持 4 条。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_091~100/PLAN_097.md`：本发布计划文档。

### 修改
- `manifest.json`：`version` `"1.2.4"` → `"1.2.5"`
- `package.json`：`version` `"1.2.4"` → `"1.2.5"`
- `package-lock.json`：根 `version` 与 `packages[""].version` `"1.2.4"` → `"1.2.5"`
- `versions.json`：新增 `"1.2.5": "1.4.0"`
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"181"` → `"182"`

### 删除
- 无。

## 4. 验证方式

1. JSON 无 BOM UTF-8 与版本一致性校验通过（`manifest.json` / `package.json` / `package-lock.json` / `versions.json` / tag `1.2.5`）。
2. `typecheck`、`npm test`、`tools/obs-debug/obs-debug.test.mjs`、`tools/gemini-console/console.test.mjs`、`npm run lint`（2E/1W 基线零新增）、`npm run build`（未内联外部依赖）全部通过。
3. GitHub Actions `release.yml` 成功，Release `1.2.5` 含 `main.js`、`manifest.json`、`styles.css` 三附件与 Build Provenance 签章，说明符合 `RELEASE.md` 与 `1.2.4` 风格。
4. `community.obsidian.md` 正式扫描 `1.2.5` 完成，`Current release` 为 `1.2.5`，`RELEASES` / `DEPENDENCIES` / `BUILD VERIFICATION` 全 `Pass`，总 Warning 为 4 条（零新增）。

## 5. 回退方案

- 若发布后发现严重回归，可删除远端/本地 `1.2.5` tag 与 Release 并回退 `182_pl_97_1.2.5` 提交，或直接基于 `main` 发布热修复版本 `1.2.6`。
