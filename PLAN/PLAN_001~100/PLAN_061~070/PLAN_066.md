# PLAN 66 — 本地自动化 Obsidian 真机调试接口（`tools/obs-debug/`）与 `gemini-console` 集成

日期：2026-12-20

## 1. 需求与根因

- **需求**：将原本「部署后手动打开 Obsidian、切文件、按键复现、截图反馈」的人工调试流程，升级为 Agent 可直接调用的纯本地自动化调试接口，同时同步接入 `tools/gemini-console/`，方便桌面模式与终端模式复用。
- **痛点与约束**：
  1. 手动真机验证链路长、反馈慢，且截图无法可靠感知闪烁光标的精确坐标、高度与内部状态；
  2. 调试工具绝不能侵入 `src/`、`styles.css` 或打包产物 `main.js`（避免安全审核风险与 `onload` 崩溃导致调试通道失联）；
  3. 通信必须 100% 本地（`127.0.0.1`），**不抢占 Windows 物理鼠标指针与键盘**；
  4. 零额外 npm 依赖，直接利用本机 Node v24 原生 `WebSocket` 与 `fetch`；
  5. `eslint.config.mjs` 当前未忽略 `tools/`，会导致 `tools/gemini-console/bridge.mjs` 与新增 `.mjs` 触发 `@typescript-eslint` `projectService` 解析错误。

---

## 2. 目标语义与方案

1. **底层通道（Chrome DevTools Protocol，零侵入）**：
   - 通过 `Obsidian.exe --remote-debugging-port=9222` 启用本机 CDP（默认仅连接 `127.0.0.1:9222`），使用 Node 24 原生 `WebSocket` 建立持久连接。
   - 若端口未就绪且无现有 `Obsidian.exe` 进程，可通过 `launch` 自动拉起；若已有普通 `Obsidian.exe` 运行，默认安全提示而不强杀（仅显式 `--restart` 时重启）。
2. **三层解耦模块（`tools/obs-debug/`，每文件 ≤ 300 行）**：
   - `config.mjs`：常量路径、`TestObsidian` 白名单判定（`isAllowedVaultPath`）及不与 LaTeX 绝对值 `|x|` 冲突的光标/选区标记解析（`<|>` / `<[>...<]>`）；
   - `cdp.mjs`：target 发现、Obsidian 调试实例检测/启动、`CdpClient`（封装 `send` / `evalJs` / `console` & `exception` 实时采集）；
   - `probes.mjs`：向渲染进程注入纯只读/测试用表达式（Vault Guard、健康检查、插件热重载、沙盒笔记写入与模式切换、结构化快照 `inspect` 含双渲染与光标拉长检测、元素矩形定位、内存态 settings 热切换、截图暂停光标闪烁）；
   - `actions.mjs`：通过 CDP `Input.*` / `Page.*` 派发浏览器级 `isTrusted: true` 真实键鼠与 IME 事件（`keys`、`type`、`ime`、`click`、`drag`、`command`、`mobile`）及智能局部裁切截图（`shot`）；
   - `scenarios.mjs`：声明式 JSON 回归剧本执行器，支持 `finally` 自动还原临时设置、关闭移动模式并清理沙盒笔记；
   - `cli.mjs`：统一紧凑 JSON 输出 CLI 入口（支持 `health`/`launch`/`reload`/`sandbox`/`inspect`/`act`/`shot`/`settings`/`mobile`/`run`/`clean`）；
   - `start_debug_obsidian.bat`：一键启动带调试端口的 Obsidian；
   - `scenarios/smoke.json`：覆盖 `PLAN_65` 引用块回归、行内/块级视觉模式与几何检查、真实打字/退格/撤销、IME 合成态与零报错断言；
   - `obs-debug.test.mjs`：针对纯逻辑模块（白名单、标记解析、按键映射）的 Node 内置单测。
3. **安全与零残留护栏**：
   - 所有写、交互与重载操作前强制校验 `app.vault.adapter.basePath` 与 `app.vault.getName()` 命中 `TestObsidian`，否则抛 `VAULT_GUARD_BLOCKED`；
   - 沙盒笔记固定使用 `_sl_debug_sandbox.md`，临时截图放于 `tools/obs-debug/.tmp/`，`clean` 会关闭页签、硬删沙盒笔记（不进回收站）并清空临时目录；
   - 不修改 `src/`、`styles.css` 与 `BUILD_TAG`（保持 `"153"`）。
4. **`tools/gemini-console/bridge.mjs`（v2.3）与文档集成**：
   - 通过 `runProcess(process.execPath, [OBS_DEBUG_CLI, ...argv], { shell: false })` 安全调用 `tools/obs-debug/cli.mjs`（避免 Windows Shell 对 `$` / `\` 转义与注入风险）；
   - 新增 action：`obs_status`、`obs_launch`、`obs_reload`、`obs_inspect`、`obs_shot`、`obs_run`（支持 `params.file` 与内联 `params.scenario`）、`obs_cmd`（子命令白名单透传）、`obs_clean`；
   - 同步更新 `GEMINI-DESKTOP.md`（v2.3）与 `GEMINI.md`；
   - `eslint.config.mjs` 的 `globalIgnores` 增加 `"tools"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_066.md`：本计划文档。
- `tools/obs-debug/config.mjs`：配置常量、Vault 白名单、光标/选区标记解析。
- `tools/obs-debug/cdp.mjs`：CDP 连接、目标发现、调试版 Obsidian 启动与错误采集。
- `tools/obs-debug/probes.mjs`：健康检查、热重载、沙盒控制、结构化快照与几何探测。
- `tools/obs-debug/actions.mjs`：CDP 真实键鼠/IME 事件与局部截图。
- `tools/obs-debug/scenarios.mjs`：声明式 JSON 回归剧本运行器。
- `tools/obs-debug/cli.mjs`：统一命令行入口。
- `tools/obs-debug/start_debug_obsidian.bat`：调试模式启动脚本。
- `tools/obs-debug/scenarios/smoke.json`：真机冒烟与核心回归剧本。
- `tools/obs-debug/obs-debug.test.mjs`：纯逻辑自动化单测。

### 修改
- `eslint.config.mjs`：将 `"tools"` 加入 `globalIgnores`。
- `tools/gemini-console/bridge.mjs`：升级至 v2.3，新增 `obs_*` 系列预设与透传指令。
- `GEMINI-DESKTOP.md`：升级至 v2.3，补充 Obsidian 真机调试指令说明。
- `GEMINI.md`：补充 `tools/obs-debug/cli.mjs` 真机验证指引。

### 删除
- 无。

---

## 4. 验证方式

1. `node --check` 校验 `tools/gemini-console/bridge.mjs` 与 `tools/obs-debug/*.mjs` 语法通过。
2. `node --test tools/obs-debug/obs-debug.test.mjs` 全绿。
3. 主工程 `npm run typecheck`、`npm test`、`npm run build` 全绿，且 `npx eslint eslint.config.mjs` 确认 `tools/` 被正确忽略。
4. 真实 Obsidian（`TestObsidian`）端到端实测：`launch` → `health` → `reload --skip-build` → `run tools/obs-debug/scenarios/smoke.json` → `shot --freeze-caret`（目检截图）→ `clean` 并确认无沙盒残留；如测试前 Obsidian 未运行，结束后关闭测试进程。
5. 核查 `git status` 确认 `src/` 无任何改动、仓库无临时文件残留。

---

## 5. 回退方案

- 删除 `tools/obs-debug/`、`PLAN/PLAN_001~100/PLAN_061~070/PLAN_066.md`，还原 `eslint.config.mjs`、`GEMINI.md`、`GEMINI-DESKTOP.md` 与 `tools/gemini-console/bridge.mjs`（注：`tools/` 处于 `.gitignore`，不影响主插件源码与发布产物）。
