# BUG 1 — 基建门禁、原子锁与 CDP 探针重构

- **所属阶段**：Phase 1 — 验证与调试基础设施（最高执行优先级）
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：8.5 项（**High 2** / **Medium 4** / **Low 2.5**：`S-01`、`S-02`、`S-12`、`S-13`、`S-14`、`S-15`、`S-20`、`S-21`、`S-22a`）
- **前置依赖**：无
- **解除阻塞**：让 `verify` / `lint` / `npm test` / `call.mjs` / `deploy_pc.bat` 与 `obs-debug` 真机 CDP 探针绝对可靠，为后续 `BUG_2` ~ `BUG_10` 的大规模重构提供可信的自动化护栏。
- **改动影响域**：纯 `tools/` 与 `scripts/` 层（不修改插件产物 `main.js`，不递增 `BUILD_TAG`）。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么拒绝逐项打补丁
原工具链的 9 处问题本质上只有 4 个结构短板：
1. **文本正则解析 ESLint 输出**（`S-01`）：用脆弱正则抓行尾 `ruleId`，导致解析错误漏报、计数失真、Windows 盘符大小写失效；
2. **文件锁缺乏原子语义与存活进程优先契约**（`S-02`、`S-22a`）：`bridge.mjs` 与 `call.mjs` 各自手写 `existsSync` + 写文件 + 超时删锁，既存在 TOCTOU 竞争，又把固定 180s 当死锁强抢 300s 存活进程；
3. **无 Schema 的参数猜测与无分隔符的 Flag 剥离**（`S-15`、`S-21`）：`call.mjs` 盲目把所有 `"true"`/`"1234"` 强转类型却漏拆 `files`；`obs-debug/cli.mjs` 粗暴丢弃所有 `--` 开头参数，误吞 `---` frontmatter；
4. **CDP 探针缺少统一守卫入口与结构化 DOM 配对断言**（`S-12`、`S-13`、`S-21`）：每个探针手写 `buildVaultGuardSnippet()` 导致 `probeInspect` 漏加，且 `doubleRenderDetected` 用全局计数代替同块配对。

### 核心重构设计
1. **结构化 ESLint 门禁（取代文本正则）**：
   - `bridge.mjs` 直接以 `eslint --format json`（或严格解析全部诊断对象）运行 Lint，对每个 `(normalizedRelPath, ruleId ?? "<parse>", severity)` 建立**精确计数基线表**（路径统一 `.toLowerCase()` + `/` 归一），凡多出 1 条或出现未知诊断一律 FAIL。直接删除脆弱的文本行正则与 `Set` 判定。
2. **共享原子文件锁原语（收口 `bridge.lock` 与 `call.lock`）**：
   - 在 `tools/gemini-console/` 抽出极简 `acquireLockFile(path, ownerMeta, maxStaleMs)`：统一使用 `openSync(path, "wx")` 原子建锁；冲突时先读锁内 `pid`，**仅当 `pid` 确认死亡或锁文件损坏且超时**才清理重试，绝不抢占存活进程（且 `maxStaleMs` 大于等于最大请求超时）。
3. **声明式参数 Schema（取代盲目 `coerceValue` 与 `stripFlags`）**：
   - `call.mjs` 为各命令参数声明显式类型表（`string` / `boolean` / `number` / `string[]`，如 `files` 为 `string[]`、`message`/`expr` 恒为 `string`），删除无差别类型猜测；
   - `obs-debug/cli.mjs` 按已知选项集合解析 Flag 并支持 `--` 停止符，不再吞掉 `---` 正文。
4. **CDP 探针统一安全包装层与精确断言**：
   - 在 `tools/obs-debug/probes.mjs` 用单一包装函数 `withVaultGuard(body)` 强制包覆所有读/写探针（使漏加守卫不可能再发生）；
   - `doubleRenderDetected` 改为检查每个可见 `.sl-visual-block` 相邻/对应位置的原生 `.math-block` 是否同时可见；
   - `sandbox set --mode reading` 不等 CM6，`probeCleanSandbox` 先快照数组再 `detach()`；`cdp.mjs` 收紧非 Windows 进程匹配；`run-tests.mjs` 拦截空 `testEntries`；`deploy_pc.bat` 补 `-Encoding UTF8`、`deploy_mobile.bat` 隔离远端 stderr 并转义单引号。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| ESLint JSON 结构化精确基线比对 | `S-01` |
| 原子 `wx` 文件锁 + 存活 PID 不可抢占契约 | `S-02`、`S-22a`（锁部分） |
| 声明式参数 Schema / 显式选项解析 | `S-15`、`S-21`（CLI 项） |
| `withVaultGuard` 统一包装 + 配对式双渲染断言 | `S-12`、`S-13`、`S-21`（探针/进程项） |
| 脚本边界加固（UTF-8 / 空测拦截 / stderr 隔离） | `S-14`、`S-20`、`S-22a`（部署脚本） |

---

## 二、涉及文件清单

- **新增（可选极简共享模块）**：`tools/gemini-console/lock.mjs`（≤60 行，供 `bridge.mjs` 与 `call.mjs` 共用原子锁）
- **重构**：
  - [tools/gemini-console/bridge.mjs](../tools/gemini-console/bridge.mjs)
  - [tools/gemini-console/call.mjs](../tools/gemini-console/call.mjs)
  - [tools/obs-debug/probes.mjs](../tools/obs-debug/probes.mjs)
  - [tools/obs-debug/cli.mjs](../tools/obs-debug/cli.mjs)
  - [tools/obs-debug/cdp.mjs](../tools/obs-debug/cdp.mjs)
  - [tools/obs-debug/obs-debug.test.mjs](../tools/obs-debug/obs-debug.test.mjs)
  - [scripts/run-tests.mjs](../scripts/run-tests.mjs)
  - [tools/deploy_pc.bat](../tools/deploy_pc.bat)
  - [tools/deploy_mobile.bat](../tools/deploy_mobile.bat)（本机工作区文件，按实际 Git 跟踪态处理）

---

## 三、涵盖缺陷全量明细（8.5 项）

### S-01｜High｜Confirmed｜`evaluateLintResult` 存在假绿（漏报无规则 ID 错误与同规则增减）及 Windows 盘符大小写误判
- **位置**：[tools/gemini-console/bridge.mjs:720-763](../tools/gemini-console/bridge.mjs#L720-L763)
- **复现输入**：
  1. 在任一文件引入语法/解析错误（如 `Parsing error: Unexpected token`，末尾无双空格+ruleId），同时保留 3 条既有基线诊断并运行 `verify`/`lint`。
  2. 或在 `src/input/validation.ts` 新增一条 `@typescript-eslint/no-implied-eval` 报错并消除另一处基线警告（总数仍 ≤3）。
  3. 或 Windows 下 ESLint 输出的盘符大小写与 `ROOT_DIR` 不一致。
- **根因**：正则忽略无 ruleId 诊断；`LINT_BASELINE_RULES` 用 `Set` 不计条数与行号；`trimmed.startsWith(ROOT_DIR)` 区分大小写。
- **影响**：核心门禁 `verify` / `lint` 在真实报错下返回假绿，或因盘符大小写误报 FAIL。

### S-02｜High｜Confirmed｜`call.lock` 超时阈值小于最大请求超时，可抢占存活进程锁
- **位置**：[tools/gemini-console/call.mjs:11,34-47,214](../tools/gemini-console/call.mjs#L11)
- **复现输入**：进程 A 发起合法 `timeout_sec = 300` 的请求，第 181s 时进程 B 调用 `call.mjs`。
- **根因**：`STALE_LOCK_MS = 180_000`，而 `if (expired || deadOwner) unlinkSync(CALL_LOCK_PATH)` 在 `expired` 为真时无视 `raw.pid` 仍存活强制删锁。
- **影响**：并发调用破坏互斥并覆盖正在执行的 `request.json`，造成状态/响应串台。

### S-12｜Medium｜Confirmed｜`probeInspect` 缺少测试库路径守卫，可能读取个人生产库正文
- **位置**：[tools/obs-debug/probes.mjs:238-245](../tools/obs-debug/probes.mjs#L238-L245)
- **复现输入**：CDP 9222 端口的 Obsidian 当前打开非 `TestObsidian` 仓库时，运行 `inspect` 或 `obs_inspect`。
- **根因**：其余探针均调用了 `buildVaultGuardSnippet()`，唯独 `probeInspect` 遗漏。
- **影响**：会返回非测试库的完整正文 (`doc.text`)、路径与插件设置。

### S-13｜Medium｜Confirmed｜`doubleRenderDetected` 在多块级公式文档下必定误报
- **位置**：[tools/obs-debug/probes.mjs:333-343](../tools/obs-debug/probes.mjs#L333-L343)
- **复现输入**：笔记含 `$$a$$` 与 `$$b$$`，光标进入 `$$a$$` 运行 `inspect`。
- **根因**：未判断可见 `.math-block` 是否与 `.sl-visual-block` 相邻配对，而是全局计数判断 `hasVisibleVisualBlock && visibleNativeBlocks.length > 0`。
- **影响**：只要笔记含其他未编辑块级公式，断言即假阳性失败。

### S-14｜Medium｜Confirmed｜`deploy_pc.bat` 用 PS 5.1 读取 `obsidian.json` 未指定 `-Encoding UTF8`，中文路径乱码跳过部署
- **位置**：[tools/deploy_pc.bat:82](../tools/deploy_pc.bat#L82)
- **复现输入**：仓库路径含中文/非 ASCII 字符，不传 `--vault` 运行 `tools\deploy_pc.bat`。
- **根因**：PS 5.1 的 `Get-Content $cfg -Raw` 默认按系统 ANSI（GBK）解码无 BOM UTF-8。
- **影响**：静默跳过所有含中文路径的本机仓库。

### S-15｜Medium｜Confirmed｜`call.mjs` 的 `coerceValue` 未拆分 `files` 且无差别强转数字/布尔字符串
- **位置**：[tools/gemini-console/call.mjs:118-126](../tools/gemini-console/call.mjs#L118-L126)
- **复现输入**：`git_commit files=a.ts,b.ts message=fix`；或 `obs_eval expr=true` / `git_commit message=1234`。
- **根因**：仅对 `skip`/`only`/`args` 按逗号拆数组，同时无差别将 `"true"`/`"1234"` 强转为布尔/数字。
- **影响**：`git_commit files=...` 不会 `git add` 指定文件；合法字符串参数被拒绝。

### S-20｜Low｜Confirmed｜`run-tests.mjs` 在 `testEntries` 为空时退化执行无参 `node --test`
- **位置**：[scripts/run-tests.mjs:179-200](../scripts/run-tests.mjs#L179-L200)
- **复现输入**：`testsRoot` 无匹配 `*.test.ts` 或传 `entries: []` 调用 `runTests()`。
- **根因**：未拦截 `testEntries.length === 0`。
- **影响**：退化为 Node 默认全局测试发现或返回假绿。

### S-21｜Low｜Confirmed｜`obs-debug` 若干命令行与沙盒边界缺陷
- **位置**：[tools/obs-debug/cli.mjs:54-65,119,218](../tools/obs-debug/cli.mjs#L54-L65)、[tools/obs-debug/probes.mjs:175-184,222-227](../tools/obs-debug/probes.mjs#L175-L184)、[tools/obs-debug/cdp.mjs:86-92](../tools/obs-debug/cdp.mjs#L86-L92)
- **根因与影响**：
  1. `stripFlags` 丢弃一切 `--` 开头参数，导致 `---` 或 YAML frontmatter 静默丢失；
  2. `sandbox set --mode reading` 无 CM6 实例仍空等 4000ms；
  3. `probeCleanSandbox` 在遍历中直接 `leaf.detach()` 可能漏关多沙盒标签；
  4. 非 Windows `pkill -f Obsidian` 可能误杀无关进程。

### S-22a｜Low｜Confirmed（REAL_EDGE）｜`bridge.mjs` 实例锁 TOCTOU 与 `deploy_mobile.bat` 远端 stderr 混流
- **位置**：[tools/gemini-console/bridge.mjs:162-179](../tools/gemini-console/bridge.mjs#L162-L179)、[tools/deploy_mobile.bat:127,148](../tools/deploy_mobile.bat#L127)
- **根因与影响**：`acquireInstanceLock()` 先 `existsSync` 后写入存在竞争；`deploy_mobile.bat` 未隔离远端 stderr 且未转义路径单引号 `'`。

---

## 四、不变量与验收清单

1. **自动化工具单测**：
   - `node --test tools/obs-debug/obs-debug.test.mjs` 全绿，覆盖 `probeInspect` 强制守卫、`stripFlags` 保留 `---`、多沙盒标签快照关闭。
   - 新增/补充门禁与锁单测：无 `ruleId` 语法报错判 FAIL、同规则超额判 FAIL、盘符大小写无关、存活 PID 超 180s 锁拒绝抢占、`files=a,b` / `expr=true` / `message=1234` 解析正确、`runTests({ entries: [] })` 显式报错。
2. **真机 CDP 验证**（仅限 `TestObsidian`）：
   - 含 `$$a$$` 与 `$$b$$` 的沙盒笔记聚焦 `$$a$$` 运行 `inspect`，确认 `doubleRenderDetected === false`；
   - `sandbox set "---\ntitle: a\n---\n$x$"` 写入完整，`sandbox clean` 零残留。
3. **全仓门禁**：`node tools/gemini-console/call.mjs verify deploy=true` 通过。
