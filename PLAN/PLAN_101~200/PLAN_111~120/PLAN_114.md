# PLAN 114 — 隔离安全、持久化写锁与调试工具链全面加固（`pl_108` 审计修复）

日期：2027-01-01

## 1. 需求与根因

- 审计基线 `d8373c0` 对 `pl_108`（双层测试隔离与调试工具链）复核出 **28 项缺陷**（`BUG-01`～`04`、`BUG-20`～`24`、`BUG-40`～`46`、`BUG-68`～`71`、`BUG-88`～`95`），外加 `PLAN_108.md` 文档字段计数偏差（25 → 30）。
- **核心根因**：
  1. **写锁与覆盖数据耦合**：`RuleStore`/`TriggerStore` 仅靠 `ephemeral !== null` 判写锁，导致 `base: "current"` 既不锁盘还会清除既有写锁（`BUG-03`）；`saveSettings()` 异步队列直接序列化被原地覆写的活引用且缺乏队列内二次校验（`BUG-01`）；队列拦截后未回滚乐观内存写（`BUG-20`）；`onunload()` 未静默清覆盖层（`BUG-21`）；`mutate`/`exportJson` 语义不对称（`BUG-22`）；先 clone 后校验抛出裸 `TypeError`（`BUG-88`）；`official-en` 未同步 `settings.language` 与界面语言（`BUG-43`）；设置页行开关/删除/拖拽缺少错误捕获与状态/DOM 回滚（`BUG-70`）。
  2. **调试进程/窗口与路径越界边界不够严格**：`connectObsidianCdp()` 单窗跳过/多窗回退目标，`stop`/`launch` 缺少 `--user-data-dir` 进程身份校验（`BUG-02`、`BUG-69`）；Windows 窗口置底失败退化为全员压底（`BUG-04`）；单文件 `cdp.mjs`（717 行）职责过载且端口/状态未按端口隔离（`BUG-23`）；`bridge.mjs` 的 `obs_cmd` 与 `scenarios.mjs` 存在路径/符号链接逃逸风险（`BUG-68`）；`probeHealth` 仅比字节大小产生等长假阳性（`BUG-71`）；另有 BOM、超时清理、`deploy_pc.bat` `!` 路径展开、CLI 参数校验等健壮性缺口（`BUG-24`、`40`～`46`、`89`～`95`）。

## 2. 目标语义与方案

### 2.1 插件侧：统一写锁与持久化边界双检
1. **写锁解耦（`RuleStore` & `TriggerStore`）**：新增 `writeLocked` 状态、`isWriteLocked()`（`writeLocked || ephemeral !== null`）与 `setWriteLocked(boolean)`。所有写入口及 `enqueue` 异步写盘前（含 `await` 之后）均做二次校验；写盘失败/被锁抛出后由现有 `saveEpoch` 回滚乐观内存写。统一两套 Store 契约：`mutate`/`mutateCategory` 锁态统一抛错，`exportJson()` 统一导出持久化数据，`RuleStore` 先校验再 clone。
2. **控制器与生命周期（`EphemeralProfileController` & `StructLatexPlugin`）**：
   - `saveSettings()` 入队前快照 `{ ...this.settings }`，入队前与回调执行前双检 `this.unloaded || this.ephemeralProfile?.isActive()`；
   - `apply({ base: "current" })` 清空覆盖规则但保持两 Store `writeLocked = true`；`apply({ base: "official", locale })` 自动补齐 `language` 并在 `onProfileChanged` 中仅刷新界面语言与命令名（不调用写盘的 `syncRulesForLocale()`）；
   - `patchSettings()` 始终补齐 `persistedSettingsBackup` 与写锁；`clear({ silent })` 供 `onunload()` 静默还原。
3. **设置页 UI 错误捕获与回滚**：`InlineDraftRowGuard` / `ListDraftCoordinator` / `ruleRowRenderer` / `triggerRowRenderer` / `ruleDragSort` 统一捕获异步写失败，弹 `Notice` 并回滚开关值、`discarded` 标志、草稿缓存与行 DOM 顺序；未落盘草稿删除不触发写锁报错。

### 2.2 工具链侧：严格守卫、模块化拆分与路径封闭
1. **拆分 `tools/obs-debug/cdp.mjs`（717 行 → 3 模块，均 ≤260 行）**：
   - `tools/obs-debug/cdpClient.mjs`：`CdpClient`（`ws.send` 同步异常清理 `pending`/定时器）与严格仅返回 `app://obsidian.md` 的目标筛选；
   - `tools/obs-debug/isolatedInstance.mjs`：按端口分槽隔离路径（9222 保持原路径，非 9222 追加 `-<port>`）、BOM 安全读 JSON、`.asar` 保留 `mtime` 与占用容错、fail-closed 命令行 `--user-data-dir` 身份核验 `isTrackedIsolatedProcess`、基于子进程树 PID 精确置底 `lowerProcessTreeWindowsWin32`；
   - `tools/obs-debug/cdp.mjs`：零回退仓库路径校验、`VAULT_GUARD_BLOCKED` 立即中止、信任弹窗文本精准匹配、`pluginLoaded === false` 显式报错、精准验证后停机。
2. **路径封闭与探针/剧本/CLI 加固**：
   - `config.mjs` 提供 `stripUtf8Bom`、`readJsonFile`、`resolveIsolatedPaths`、`resolveRealPathInside`（`realpathSync` 防符号链接逃逸）；
   - `probes.mjs` 改用 SHA-256 校验 `artifact.inSync`，删除危险 `restoreSnapshot` 与裸 `Object.assign` 回落；
   - `scenarios.mjs` 修复超时泄漏与 `restoreError` 透传、`vault-current` 显式 `clear`、`file:` 环路检测与类型校验、保留 `shot` 元数据及只读 `settings` 标志；
   - `suite.mjs` 单剧本 `try/catch` 隔离损坏 JSON；
   - `cli.mjs` 改用纯 Node `deployToVault`（规避 `cmd.exe`/`!` 问题）、严格解析数值/多组 `--set`/`profile use` 相对路径、活跃实例下拒执行 `clean --all-tmp`；
   - `bridge.mjs` 为 `obs_cmd` 增加按子命令参数白名单 + `realpathSync` 校验并下发 `OBS_DEBUG_CONFINED_DIR`；
   - `start_debug_obsidian.bat` 转为 CRLF；`deploy_pc.bat` 移除 `enabledelayedexpansion` 避免吞 `!`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_111~120/PLAN_114.md`
- `tools/obs-debug/cdpClient.mjs`
- `tools/obs-debug/isolatedInstance.mjs`

### 修改
- 插件：`src/main.ts`、`src/settings/ephemeralProfile.ts`、`src/settings/ruleStore.ts`、`src/settings/triggerStore.ts`、`src/settings/storeUtils.ts`、`src/settings/ruleRowRenderer.ts`、`src/settings/triggerRowRenderer.ts`、`src/settings/ruleDragSort.ts`、`src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `198` → `199`）
- 工具：`tools/obs-debug/config.mjs`、`tools/obs-debug/cdp.mjs`、`tools/obs-debug/probes.mjs`、`tools/obs-debug/scenarios.mjs`、`tools/obs-debug/suite.mjs`、`tools/obs-debug/cli.mjs`、`tools/obs-debug/start_debug_obsidian.bat`、`tools/deploy_pc.bat`、`tools/gemini-console/bridge.mjs`
- 文档与测试：`PLAN/PLAN_101~200/PLAN_101~110/PLAN_108.md`、`scripts/run-tests.mjs`、`tests/settings/ephemeralProfile.test.ts`、`tests/settings/bug10SettingsRefactor.test.ts`、`tools/obs-debug/obs-debug.test.mjs`、`tools/gemini-console/console.test.mjs`

### 删除
- 移除 `probes.mjs` 中废弃的 `restoreSnapshot` 与裸 `Object.assign` 回退分支，移除 `cdp.mjs` 中 `captureObsidianWindowHandlesWin32` / `restoreForegroundWindowWin32` 与单/多窗无守卫回退。

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`node --test tools/gemini-console/console.test.mjs tools/obs-debug/obs-debug.test.mjs`、`npm run lint`（维持 2E/1W 基线）、`npm run build` 全绿。
2. 覆盖全部 28 项缺陷的新增/更新自动化单测全部通过。
3. 所有批次完成后统一部署至 `TestObsidian` 并执行真机 CDP 回归验证。

## 5. 回退方案

不涉及任何持久化配置格式变更；如需回退，直接 `git revert` 本次提交即可完整还原至 `198_pl_113`。
