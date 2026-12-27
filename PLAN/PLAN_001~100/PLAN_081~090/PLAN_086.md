# PLAN 86 — 基建门禁、原子锁与 CDP 探针重构（BUG 1）

日期：2026-12-23

## 1. 需求与根因

- 对应 [BUG/BUG_1.md](../../../BUG/BUG_1.md)（Phase 1，共 8.5 项：`S-01`、`S-02`、`S-12`、`S-13`、`S-14`、`S-15`、`S-20`、`S-21`、`S-22a`）。
- 原工具链存在 4 个结构短板：
  1. **ESLint 文本正则门禁脆弱（`S-01`）**：`bridge.mjs` 通过正则匹配行尾 `ruleId` 与 `Set` 判定基线，导致无 `ruleId` 的解析报错被漏报、同规则超额增减失真、Windows 盘符大小写不一致误判。
  2. **文件锁缺乏原子语义与存活进程不可抢占契约（`S-02`、`S-22a`）**：`bridge.mjs` 实例锁先 `existsSync` 后写入存在 TOCTOU 竞争；`call.mjs` 将 `STALE_LOCK_MS` 设为 180s（小于最大请求超时 300s）并在超时后无视存活 PID 强行删锁。
  3. **无 Schema 参数猜测与无边界 Flag 剥离（`S-15`、`S-21`）**：`call.mjs` 无差别将 `"true"`/`"1234"` 强转类型却漏拆 `files`；`obs-debug/cli.mjs` 的 `stripFlags` 丢弃所有 `--` 开头参数，误吞 `---` YAML frontmatter。
  4. **CDP 探针缺少统一守卫包装与配对式双渲染断言（`S-12`、`S-13`、`S-21`）**：手写 `buildVaultGuardSnippet()` 导致 `probeInspect` 漏加守卫；`doubleRenderDetected` 采用全局计数导致多块级公式文档必然误报；另存在 `reading` 模式空等 CM6 4000ms、遍历中直接 `detach()`、非 Windows `pkill -f` 过宽、`run-tests.mjs` 未拦截空测试集、部署脚本编码/stderr 边界缺陷（`S-14`、`S-20`、`S-22a`）。

## 2. 目标语义与方案

1. **结构化 ESLint JSON 门禁（`S-01`）**：
   - `bridge.mjs` 以 `eslint . --format json` 执行 Lint，直接解析全部诊断对象；
   - 建立精确计数基线表 `LINT_BASELINE_COUNTS`（键为 `normalizedRelPath.toLowerCase()|severity|(ruleId ?? "<parse>")`，值映射精确允许条数），无论退出码是否为 0 均全量核对；凡多出 1 条、出现未知规则或解析错误（`ruleId === null`）一律 FAIL；路径归一不区分 Windows 盘符大小写与斜杠方向。
2. **共享原子文件锁模块 `tools/gemini-console/lock.mjs`（`S-02`、`S-22a`）**：
   - 提供 `isPidAlive`、`acquireLockFile`、`releaseLockFile`、`tryClearStaleLock`，统一使用 `openSync(path, "wx")` 原子建锁；
   - 冲突时先读取锁内 `pid`：**仅当 `pid` 确认死亡，或锁文件损坏且超过 `maxStaleMs`（默认 `360_000` ≥ 最大请求超时 300s）时才清理重试，绝不抢占存活进程**；
   - `bridge.mjs` 与 `call.mjs` 统一复用该模块，彻底消除 TOCTOU 与活锁误抢。
3. **声明式参数 Schema 与显式选项解析（`S-15`、`S-21`）**：
   - `call.mjs` 引入按 `action` 分组的声明式参数类型表（`string` / `boolean` / `number` / `string[]`），将 `git_commit.files` 声明为 `string[]`、`obs_eval.expr` 与 `git_commit.message` 声明为 `string`，删除无差别类型猜测；
   - `obs-debug/cli.mjs` 以 `parseCliArgs(args, { valueFlags, boolFlags })` 替代 `stripFlags`，仅消费已知选项并支持 `--` 停止符，完整保留 `---` frontmatter 等位置参数。
4. **CDP 探针统一守卫包装与精确断言（`S-12`、`S-13`、`S-21`）**：
   - `probes.mjs` 抽出 `withVaultGuard(body, opts)` 统一包装所有读/写探针（含 `probeInspect`），消除漏加守卫风险；
   - `doubleRenderDetected` 改为按每个可见 `.sl-visual-block`（或含 display MathJax 的 `.sl-visual-inline`）检查对应/同位原生 `.math-block` 是否同时可见（结合同 `.cm-line`、CM6 `posAtDOM` 同位校验与直接相邻容器配对），不再因文档中其他未编辑块级公式误报；
   - `probeSetSandbox` 在 `mode === "reading"` 时跳过 CM6 4000ms 等待；`probeCleanSandbox` 先快照匹配 leaf 数组再逐一 `detach()`；`cdp.mjs` 非 Windows 改用 `pkill -x` 精确匹配进程名。
5. **脚本边界加固（`S-14`、`S-20`、`S-22a`）**：
   - `scripts/run-tests.mjs` 在 `testEntries.length === 0` 时显式抛错，杜绝退化执行无参 `node --test`；
   - `tools/deploy_pc.bat` 为 `Get-Content $cfg -Raw` 补全 `-Encoding UTF8`；
   - `tools/deploy_mobile.bat`（本机工作区未跟踪文件）将 `2>/dev/null` 移入远端 `adb shell` 隔离 stderr，并对远端路径中的单引号 `'` 转义为 `'\''`。
6. **范围声明**：纯 `tools/` 与 `scripts/` 层改动，不修改 `src/` 或插件产物 `main.js`，不递增 `BUILD_TAG`。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_081~090/PLAN_086.md`：本计划文档。
- `tools/gemini-console/lock.mjs`：共享原子文件锁原语（≤60 行）。
- `tools/gemini-console/console.test.mjs`：覆盖 ESLint JSON 门禁、原子锁存活 PID 保护、声明式参数 Schema 与 `runTests` 空入口拦截的自动化单测。

### 修改
- `tools/gemini-console/bridge.mjs`：改用 `lock.mjs` 原子实例锁，重构 `lint` 为 ESLint JSON 结构化精确基线比对，增加 `isDirectRun` 守卫以支持单测导入。
- `tools/gemini-console/call.mjs`：改用 `lock.mjs` 原子调用锁（`STALE_LOCK_MS = 360_000`），以声明式参数 Schema 取代 `coerceValue`，增加 `isDirectRun` 守卫。
- `tools/obs-debug/probes.mjs`：抽出 `withVaultGuard` 统一包装全部读/写探针（补齐 `probeInspect`），重构 `doubleRenderDetected` 为同块配对断言，修复 `reading` 模式空等与 `probeCleanSandbox` 遍历中 `detach()`。
- `tools/obs-debug/cli.mjs`：以 `parseCliArgs` 取代 `stripFlags`，支持 `--` 停止符并保留 `---` 文本参数，增加 `isDirectRun` 守卫。
- `tools/obs-debug/cdp.mjs`：收紧非 Windows `pkill -x` / `pgrep -x` 精确进程名匹配。
- `tools/obs-debug/obs-debug.test.mjs`：补充 `probeInspect` 强制守卫、配对式 `doubleRenderDetected`、`parseCliArgs` 保留 `---`、`reading` 模式与多沙盒标签快照关闭单测。
- `scripts/run-tests.mjs`：拦截空 `testEntries` 并显式报错。
- `tools/deploy_pc.bat`：读取 `obsidian.json` 时显式指定 `-Encoding UTF8`。
- `tools/deploy_mobile.bat`（本地未跟踪）：隔离远端 `2>/dev/null` 并转义路径单引号。

### 删除
- 无（原地删除 `bridge.mjs` 文本行正则解析、`call.mjs` 的 `coerceValue` 与手写锁逻辑、`cli.mjs` 的 `stripFlags`）。

## 4. 验证方式

1. 运行 `node --test tools/obs-debug/obs-debug.test.mjs` 与 `node --test tools/gemini-console/console.test.mjs`，确认全部工具单测通过。
2. 通过 `node tools/gemini-console/call.mjs restart` 重启本地控制台以加载新版 `bridge.mjs`，再运行 `node tools/gemini-console/call.mjs verify deploy=true` 确认全仓门禁通过。
3. 真机 CDP 验证（仅限 `TestObsidian`）：
   - 含 `$$a$$` 与 `$$b$$` 的沙盒笔记聚焦 `$$a$$` 运行 `inspect`，确认 `doubleRenderDetected === false`；
   - `sandbox set "---\ntitle: a\n---\n$x$"` 写入完整，`sandbox clean` 零残留；
   - 运行 `obs_run file=tools/obs-debug/scenarios/smoke.json` 确认回归通过。

## 5. 回退方案

- 本次仅涉及 `tools/` 与 `scripts/`，若需回退直接 `git checkout -- tools/ scripts/` 并删除新增的 `tools/gemini-console/lock.mjs`、`tools/gemini-console/console.test.mjs` 与 `PLAN/PLAN_001~100/PLAN_081~090/PLAN_086.md`，随后执行 `call.mjs restart` 即可恢复原控制台与调试脚本。
