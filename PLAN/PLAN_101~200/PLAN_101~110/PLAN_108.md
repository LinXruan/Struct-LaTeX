# PLAN 108 — 真机测试双层隔离（独立 Obsidian 调试分身 + 插件三件套纯内存官方覆盖层）

日期：2026-12-31

## 1. 需求与根因

- **需求**：实现真机自动化测试与用户日常使用及个人输入习惯的**双层彻底隔离**——
  1. **配置隔离（硬盘零触碰）**：即使 `TestObsidian` 磁盘中保存的是用户个人习惯配置（自定义 `data.json`、`rules.json`、`trigger.json`），自动化测试也能在纯内存中瞬时切换至官方默认模板（或指定配置快照）执行并在结束后无损复原，绝不修改磁盘上的个人配置，即使进程异常中断也不损坏或覆盖用户配置；
  2. **进程与窗口隔离（并行不干扰）**：即使用户当前正在使用普通 Obsidian 写笔记（未开启 9222 端口），也能通过独立用户数据目录启动独立的 Obsidian 调试分身实例专职运行 9222 CDP 测试，且绝不杀死或压低用户正在使用的 Obsidian 窗口；同时兼容单进程双窗口模式（当 9222 端口下存在多个仓库窗口时自动精准锁定 `TestObsidian` 目标页）。
- **现状根因**：
  1. **插件配置隔离不完整**：`tools/obs-debug/probes.mjs` 仅有 `probeSettings` 覆盖内存中的 `plugin.settings`，完全未隔离 `RuleStore`（`rules.json`）与 `TriggerStore`（`trigger.json`）；`smoke.json` 未锁定任何设置，其余 3 份剧本也仅 patch 了部分字段（遗漏 `mathNormalizationScope` 等，导致 `TestObsidian` 磁盘设置已静默泄漏进回归测试），且测试期间缺乏阻止写盘覆盖 `data.json`/`rules.json`/`trigger.json` 的硬防线；
  2. **进程与窗口隔离缺失**：`tools/obs-debug/cdp.mjs` 启动 Obsidian 时复用默认 `%APPDATA%\obsidian` 锁目录，在用户已开启普通 Obsidian 时无法并行拉起调试端口；`launch --restart` 使用 `taskkill /IM Obsidian.exe` 会误杀用户进程；`restoreForegroundWindowWin32` 会将全部 Obsidian 窗口置底；`findObsidianTarget` 盲选第一个页面而非校验 `TestObsidian` 路径；
  3. **私有回归扩展位缺失**：`tools/obs-debug/` 缺少 `.gitignore` 隔离的本地私有配置/剧本目录及运行开关，后续用户整理好个人习惯规则后难以自动双轨回归。

---

## 2. 目标语义与方案

### 2.1 第一层：插件三件套纯内存覆盖层（零磁盘写入保证）

所有 CM6 编辑器扩展均已通过懒 getter 动态读取 `plugin.settings`、`ruleStore.getCompiled()` 与 `triggerStore.getCompiled()`，天然支持纯内存热切换：

1. **`RuleStore`（`src/settings/ruleStore.ts`）**：
   - 新增私有内存覆盖槽 `ephemeral: { rules: InputRule[]; compiled: CompiledRuleSet } | null = null`；
   - `getRules()`、`getCompiled()` 优先读取 `ephemeral`，为 `null` 时返回持久化状态；
   - 新增 `hasEphemeralOverride()`、`getOfficialDefaultRules(locale = "zh")`（直接由 `createDefaultRulesFile(locale)` 生成，零磁盘依赖、永远与当前构建同步）与 `setEphemeralRules(nextRules | null)`（校验并编译到内存覆盖槽，零磁盘 IO、不修改 `this.rules` 与 `lastPersistedRules`）；
   - 当 `ephemeral !== null` 时，`save()` / `resetToDefaults()` 拒绝写盘，防止测试态误覆写磁盘 `rules.json`。
2. **`TriggerStore`（`src/settings/triggerStore.ts`）**：
   - 对称新增私有内存覆盖槽 `ephemeral`、`hasEphemeralOverride()`、`getOfficialDefaultData()` 与 `setEphemeralData(data | null)`；
   - 当 `ephemeral !== null` 时，`commitPayload()` 拒绝写盘，防止测试态误覆写磁盘 `trigger.json`。
3. **`EphemeralProfileController`（新增 `src/settings/ephemeralProfile.ts`）**：
   - 集中编排三件套覆盖生命周期，避免膨胀 `src/main.ts`：
     - `apply(request)`：首次进入时深拷贝当前 `settings` 到 `persistedSettingsBackup`（**崩溃幂等**：已处于覆盖态时再次 `apply` 绝不覆盖原始备份）；根据 `base: "official" | "current"`（默认 `"official"`）与 `locale`（默认 `"zh"`）经 `normalizePluginSettings` 生成完整 30 字段 `settings` 并叠加 `settingsPatch`，同步设置 `ruleStore` / `triggerStore` 覆盖槽，最后回调 `onProfileChanged()` 广播全量 CM6 视图刷新；
     - `patchSettings(patch)`：在保留当前覆盖层（或首次基于 `"current"` 建备份）的前提下原地更新 `settings` 并刷新视图，支持剧本中途单步切换开关且仍受零写盘保护；
     - `clear()`：还原 `settings` 为 `persistedSettingsBackup`、清空备份与两个 store 的 `ephemeral` 槽，再次广播视图刷新；
     - `isActive()` / `getStatus()`：查询当前覆盖状态与生效规则计数。
4. **`StructLatexPlugin`（`src/main.ts`）**：
   - 在 `onload()` 初始化 `EphemeralProfileController`，对外暴露 `applyEphemeralProfile`、`patchEphemeralSettings`、`clearEphemeralProfile`、`getEphemeralProfileStatus`；
   - `saveSettings()` 在 `ephemeralProfile?.isActive()` 时直接安全跳过写盘，确保磁盘 `data.json` 零改动；`onunload()` 清空控制器引用。

### 2.2 第二层：独立 Obsidian 调试分身进程与多窗口目标锁定

1. **配置与路径（`tools/obs-debug/config.mjs` & `.gitignore`）**：
   - 新增隔离目录常量（位于已忽略的 `tools/obs-debug/.tmp/` 下）：
     - `ISOLATED_PROFILE_DIR = tools/obs-debug/.tmp/obsidian-profile`（持久化分身 `--user-data-dir`，保留仓库信任态，二次启动零弹窗）；
     - `ISOLATED_STATE_FILE = tools/obs-debug/.tmp/isolated-instance.json`（记录分身 PID、端口与启动时间）；
     - `LOCAL_DIR = tools/obs-debug/local` 与 `LOCAL_SCENARIOS_DIR = tools/obs-debug/local/scenarios`（加入 `.gitignore`，预留本地私有配置与习惯剧本槽位）。
2. **分身引导、精准停机与多窗口匹配（`tools/obs-debug/cdp.mjs`）**：
   - `prepareIsolatedProfileDir({ profileDir, vaultPath, systemAppDataDir })`：
     - 写入无 BOM UTF-8 `obsidian.json`，仅登记受控 `TestObsidian` 仓库（固定 ID `sltest0000000001`，`open: true`）；
     - 增量同步系统 `%APPDATA%/obsidian`（及 macOS/Linux 对应目录）下最新的 `obsidian-*.asar`（按文件名与大小/mtime 校验并清理过旧副本），确保分身版本与本机 Obsidian 完全一致。
   - **首次信任自动引导**：分身启动检测到 `TestObsidian`（严格通过完整路径守卫）尚未启用社区插件时，自动点击信任确认按钮（或调用 `app.plugins.setEnable(true)`）并等待 `struct-latex` 加载就绪；由于 `ISOLATED_PROFILE_DIR` 持久保留，后续启动直接免弹窗自动加载。
   - **零误杀进程管理**：
     - `launchObsidianDebug` 默认以独立分身模式启动（`--user-data-dir=... --remote-debugging-port=<port>`），**即使本机已有普通 Obsidian 进程运行也可直接并行启动**，绝不报错要求关闭用户 Obsidian；
     - `stopIsolatedObsidian`（及 `launch --restart`）仅通过 CDP 优雅关闭（使信任态落盘）或按 `isolated-instance.json` 记录的**精准 PID** 终止分身进程，彻底废除 `taskkill /IM Obsidian.exe`；
     - Windows 前景还原仅针对**本次新启动分身产生的窗口句柄**置底并还原用户原前景窗口，绝不压低用户正在使用的 Obsidian 窗口。
   - **多窗口精准路由（`connectObsidianCdp`）**：当 9222 端口存在多个 `app://obsidian.md` 窗口（如单进程双窗口）时，逐一读取 `app.vault.adapter.basePath` 并精准连接命中 `isAllowedVaultPath(..., DEFAULT_VAULT_PATH)` 的窗口。
3. **探针、剧本、套件与 CLI 升级（`probes.mjs` / `scenarios.mjs` / `suite.mjs` / `cli.mjs` / `start_debug_obsidian.bat` / `bridge.mjs`）**：
   - `probes.mjs` 新增 `probeProfile(cdp, { profile, clear })`；`probeSettings` 优先走 `plugin.patchEphemeralSettings`，且 `probeHealth` 返回 `ephemeralProfileActive` 字段；
   - `scenarios.mjs` 支持顶层声明式 `profile`（`"official-default"` / `"official-en"` / `"vault-current"` / `"file:<path>"` / 内联对象）与 `settingsPatch`，默认对官方剧本应用 `"official-default"`，并在 `finally` 中无条件调用 `probeProfile(cdp, { clear: true })`；
   - 更新全部 4 份官方剧本（`smoke.json`、`editing-core.json`、`visual-math.json`、`extreme-containers.json`），统一显式声明 `"profile": "official-default"`（补齐 `smoke.json` 隔离并消除其余 3 份剧本的冗长部分 `settings` patch）；
   - `suite.mjs` 支持 `includeLocal` / `onlyLocal` 参数，按需串联官方剧本与本地私有 `local/scenarios/*.json`；
   - `cli.mjs` 新增 `stop` 与 `profile [status|use <spec>|clear]` 命令，`run --all` 支持 `--with-local` / `--only-local`，`clean` 仅清理截图与临时 inline 剧本（保留 `obsidian-profile/` 与 `isolated-instance.json`，新增 `--all-tmp` 可全清）；
   - `start_debug_obsidian.bat` 改为调用 `node "%~dp0cli.mjs" launch` 单一真源；
   - `tools/gemini-console/bridge.mjs` 的 `OBS_DEBUG_ALLOWED_SUBCOMMANDS` 放行 `"stop"` 与 `"profile"`。
4. **文档与内部版本号**：
   - `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"192"` → `"193"`；
   - `GEMINI.md`：简要同步隔离调试启动与 `obs-debug` 用法说明。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_108.md`：本计划文档。
- `src/settings/ephemeralProfile.ts`：三件套纯内存覆盖控制器（`EphemeralProfileController`）。
- `tests/settings/ephemeralProfile.test.ts`：内存覆盖层、崩溃幂等、零写盘防线与全量还原单测。

### 修改
- `src/settings/ruleStore.ts`：新增纯内存 `ephemeral` 覆盖层、`getOfficialDefaultRules` 与覆盖态写盘保护。
- `src/settings/triggerStore.ts`：新增纯内存 `ephemeral` 覆盖层、`getOfficialDefaultData` 与覆盖态写盘保护。
- `src/main.ts`：接入 `EphemeralProfileController`，暴露内存覆盖方法并在覆盖态跳过 `saveSettings` 写盘。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` `"192"` → `"193"`。
- `tools/obs-debug/config.mjs`：新增隔离分身目录、PID 状态文件、截图子清理辅助与本地私有剧本路径常量。
- `tools/obs-debug/cdp.mjs`：独立 `--user-data-dir` 分身引导、`.asar` 增量同步、首次信任引导、精准 PID 停机、窗口置底隔离与多窗口目标锁定。
- `tools/obs-debug/probes.mjs`：新增 `probeProfile`，`probeSettings` 对接 `patchEphemeralSettings`，`probeHealth` 汇报覆盖态。
- `tools/obs-debug/scenarios.mjs`：支持剧本顶层 `profile` / `settingsPatch` 与 `finally` 无条件还原。
- `tools/obs-debug/suite.mjs`：支持官方套件与本地私有套件（`includeLocal` / `onlyLocal`）。
- `tools/obs-debug/cli.mjs`：新增 `stop` / `profile` 命令、`run --with-local` / `--only-local`、`launch --shared` 与安全 `clean`。
- `tools/obs-debug/start_debug_obsidian.bat`：收敛至调用 `cli.mjs launch`。
- `tools/obs-debug/scenarios/smoke.json`、`editing-core.json`、`visual-math.json`、`extreme-containers.json`：统一声明 `"profile": "official-default"` 与最小 `settingsPatch`。
- `tools/obs-debug/obs-debug.test.mjs`：补充隔离配置准备、目标筛选、profile 协议、安全清理与回归单测。
- `tools/gemini-console/bridge.mjs`：`OBS_DEBUG_ALLOWED_SUBCOMMANDS` 新增 `"stop"` 与 `"profile"`。
- `.gitignore`：忽略 `tools/obs-debug/local/`。
- `GEMINI.md` 与 `GEMINI-DESKTOP.md`：更新本地调试、CLI/Desktop 双模式分工与双层隔离说明。

### 删除
- 移除 `tools/obs-debug/cdp.mjs` 中无差别杀死全局进程的 `taskkill /IM Obsidian.exe` 逻辑。

---

## 4. 验证方式

1. **静态与全量单测门禁**：
   - `npm run typecheck`、`npm test`（含新增 `tests/settings/ephemeralProfile.test.ts`）、`node --test tools/gemini-console/console.test.mjs tools/obs-debug/obs-debug.test.mjs`、`npm run lint`（维持 2E/1W 基线零新增）、`npm run build`（未内联外部依赖）全部通过，并通过 `node tools/gemini-console/call.mjs verify deploy=true` 部署至 `TestObsidian`。
2. **真机双层隔离实测（本机普通 Obsidian 持续运行状态下）**：
   - 保持用户当前普通 Obsidian 进程运行，记录其 PID 与 `TestObsidian` 磁盘上 `data.json` / `rules.json` / `trigger.json` 的精确内容哈希与 mtime；
   - 执行 `node tools/obs-debug/cli.mjs launch`，验证独立调试分身成功拉起在 9222 端口、自动加载 `struct-latex`、且用户原 Obsidian 进程完全存活不受影响；
   - 执行 `node tools/obs-debug/cli.mjs run --all`，验证 4 份官方回归剧本全部在纯内存 `official-default` 下一次性通过且零控制台报错；
   - 实测结束后核验：
     1. `TestObsidian` 磁盘上 `data.json`（含 `outputDialect: "unicode"`、`mathNormalizationScope: "all"` 等用户自定义项）、`rules.json`、`trigger.json` 的字节内容与哈希**零改动**；
     2. 内存中 `plugin.settings` 已自动还原为 `outputDialect: "unicode"` 等原配置且 `ephemeralProfile.active === false`；
     3. 执行 `node tools/obs-debug/cli.mjs stop`，验证仅关闭调试分身，用户原 Obsidian 进程保持完好；
     4. 清理沙盒与临时截图，确认仓库与测试库零残留。

---

## 5. 回退方案

本次改动不改变任何持久化配置 Schema（`data.json` / `rules.json` / `trigger.json` 零变更）。如需回退，删除新增文件（`PLAN_108.md`、`src/settings/ephemeralProfile.ts`、`tests/settings/ephemeralProfile.test.ts`）并还原上述修改文件，重新构建部署即可无损回退至 `192_pl_107`。
