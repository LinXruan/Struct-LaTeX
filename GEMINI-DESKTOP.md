# Gemini Desktop 工作模式与间接控制台说明 (v2.9)

当 Gemini 运行在仅具备本地文件读写权限的桌面模式时，通过本地桥接器 `tools/gemini-console/` 间接执行预设验证指令与 PowerShell 命令。

> **适用范围说明**：本文件仅面向无法直接执行 Shell 命令的 Desktop 间接模式；若运行在具备原生终端与异步后台任务能力的 CLI 环境，直接执行 npm 命令、`tools/deploy_pc.bat` 与 `node tools/obs-debug/cli.mjs` 即可，无需启动 `gemini-console` 控制台窗口（也不受其同步轮询限制）。

## 1. 用户启动方式

略

## 2. Gemini 省 Token 调用协议

1. **首选一键调用（1 条命令完成发包 + 轮询 + 回读）**：
   - 简单参数（免 PowerShell 引号转义）：`node tools/gemini-console/call.mjs <action> [key=value ...] [timeout_sec]`（如 `call.mjs verify deploy=true`、`call.mjs history limit=5`、`call.mjs obs_reload skip_build=true`）；`skip` / `only` / `args` / `files` 键会自动按逗号拆分为数组，`timeout_sec` 默认 `90`（范围 `5~300`）。
   - 含中文/非 ASCII 的复杂 JSON（**防 PowerShell 5.1 管道默认 ASCII 破坏中文为 `????`**）：优先使用 `--file <utf8.json> --delete` 或 `--b64 <base64_utf8_json>`（亦可使用 `git_commit` 的 `message_b64`）；纯 ASCII 复杂 JSON / `batch` / `ps` 可直接 `@' ... '@ | node tools/gemini-console/call.mjs --stdin`（`call.mjs` 内置连续 `????` 乱码主动熔断）。
   - 自动通过 `call.lock` 排他排队（防并发覆盖，过期或死进程自动解锁）、生成唯一 `id`、原子写入 `request.json`、每 `120ms` 轮询 `status.json`，一到终态即刻输出 `status.json`（仅在 `need_read_response: true` 时附带输出 `response.md`）。
2. **拆步调用（备选）**：
   - 手动写入 `tools/gemini-console/request.json`（含唯一 `id`），再用 `node tools/gemini-console/wait.mjs <request_id> [timeout_sec]` 等待终态，或直接读取 `status.json` / `response.md`（完整长日志在 `last_full.log`）。
   - 凡 `need_read_response: false`（成功态的 `ping` / `restart` / `typecheck` / `test` / `lint` / `build` / `verify` / `deploy_pc` / `obs_reload` / `obs_clean`、健康的 `obs_status` / `obs_launch` / `obs_shot`、传 `brief: true` 的 `obs_inspect`、结果 JSON ≤140 字符的 `obs_eval`、全绿 `obs_run`），直接采信 `status.json` 的 `summary`，**无需读 `response.md`**。

### 请求格式示例

```json
{
  "id": "20261220-002",
  "action": "verify",
  "params": { "skip": ["lint"] },
  "timeout_sec": 90
}
```

## 3. 支持的指令 (`action`)

### 预设快捷指令（90% 日常场景，自动压缩摘要）
| `action` | 执行内容 | 说明 |
| :--- | :--- | :--- |
| `ping` | 连通性自检 | 返回桥接器版本、`bridge_pid`、Node/PowerShell 路径与 `main.js` 信息（成功时免读 `response.md`） |
| `restart` | 语法预检 + 原地重启控制台 | 先执行 `node --check bridge.mjs`（语法有误直接拒绝并保活旧实例），通过后以退出码 `75` 由 `start_console.bat` 原地拉起新版，启动完成自动将 `status.json` 置为 `success` |
| `batch` | 顺序串联 1~20 个非交互动作 | `params: { "steps": [{ "action": "obs_reload", "params": { "skip_build": true } }, { "action": "obs_run", "params": { "file": "tools/obs-debug/scenarios/smoke.json" } }], "stop_on_error": true }`；全步静默成功时免读 `response.md`；禁止嵌套 `batch`/`restart`/`custom`/`verify` 或高危 `ps` |
| `history` | 查询最近审计记录 | `params: { "limit": 10 }`（1~50），从 `history.jsonl` 返回最近执行记录 |
| `typecheck` | `npm run typecheck` | TypeScript 类型检查（成功时极简回传） |
| `test` | `npm test` | 全量自动化单测（自动汇总通过/失败数） |
| `lint` | `npm run lint` | ESLint 检查（按规则计数比对 `bridge.mjs` 的 2E/1W 基线：`validation.ts` 2E、`settingTab.ts` 1W，零新增即静默通过；精确行号见 `GEMINI.md` 第 4 节） |
| `build` | `npm run build` | 生产构建并汇报 `main.js` 大小与时间 |
| `verify` | `typecheck` → `test` → `lint` → `build`（可选 `deploy_pc`） | 支持 `params: { "deploy": true, "skip": [...], "only": [...], "continue_on_error": true }`，基线零新增时全链路静默通过 |
| `git_info` | `git status --short` + `git log -n 15 --oneline` | 查看改动与最新 `BUILD_TAG` / `PLAN_<nnn>`（含历史 `pl_<n>`）流水号 |
| `git_diff` | `git diff --stat` 或单文件 diff | 可传 `"params": { "file": "src/main.ts", "staged": true }` |
| `git_commit` | 无 BOM UTF-8 安全提交（`shell: false` + `-F`） | 支持 `"params": { "message" / "message_b64", "all": true, "files": [...], "amend": false }`，彻底免疫 Windows 终端编码乱码并内置 `????` 熔断 |
| `deploy_pc` | `tools\deploy_pc.bat --no-pause` | 部署到本机 Obsidian 测试库；可传 `"params": { "skip_build": true }` |

### Obsidian 真机自动化调试指令（`tools/obs-debug/cli.mjs`，100% 本地 CDP，不抢鼠标）
| `action` | 参数示例 | 说明 |
| :--- | :--- | :--- |
| `obs_status` | `{}` | 检查测试库、插件、冲突与产物同步；健康或 9222 未连上（自动区分 `running_without_9222` / `obsidian_not_running`）时均压缩进 `summary` 并免读 `response.md` |
| `obs_launch` | `{ "restart": false }` | 默认以独立 `--user-data-dir` 调试分身启动带本地 CDP 端口 `9222` 的 Obsidian（不干扰用户正在使用的普通 Obsidian；`restart: true` 仅重启受管分身，绝不强杀外部进程；成功时免读 `response.md`） |
| `obs_reload` | `{ "skip_build": true }` | 部署并热重载 `struct-latex`（成功时免读 `response.md`） |
| `obs_inspect` | `{ "no_syntax": false, "brief": false }` | 获取光标/选区、焦点、双渲染与拉长光标诊断 JSON；传 `brief: true` 时仅看 `summary` 免读 `response.md` |
| `obs_shot` | `{ "selector": "...", "full": false, "freeze_caret": true }` | 局部裁切截图至 `tools/obs-debug/.tmp/`（成功时在 `summary` 返回路径/尺寸/字节数并免读 `response.md`） |
| `obs_eval` | `{ "expr": "app.workspace..." }` | 在 Obsidian 渲染进程执行诊断 JS 表达式（经 Base64 传给 `cli.mjs eval --b64`，免引号转义）；返回 JSON ≤140 字符时压缩至 `summary` 并免读 `response.md` |
| `obs_run` | `{ "file": "tools/obs-debug/scenarios/smoke.json" }` 或 `{ "scenario": { ... } }` | 运行声明式真机回归剧本（`scenarios/` 现有 `smoke` / `editing-core` / `extreme-containers` / `visual-math` 4 份剧本，均声明 `"profile": "official-default"`，运行期间通过插件纯内存覆盖层切至官方默认模板并锁死写盘，结束自动还原，零改动磁盘 `data.json`/`rules.json`/`trigger.json`；全绿零报错时免读 `response.md`） |
| `obs_cmd` | `{ "args": ["run", "--all"] }` / `{ "args": ["profile", "use", "official-default"] }` / `{ "args": ["stop"] }` | 安全透传 `cli.mjs` 白名单子命令（`shell: false`）：`health` / `status` / `launch`（`--restart` / `--shared`）/ `stop` / `reload` / `profile`（`status` \| `use <official-default\|official-en\|vault-current\|filePath>` \| `clear`）/ `sandbox`（支持 `--b64` / `--mode live\|source\|reading` / `--no-markers`）/ `inspect` / `act`（`type` 支持 `--b64` / `--key-by-key`）/ `shot` / `settings` / `mobile` / `eval`（支持 `--b64`）/ `run`（支持 `--all [--with-local \| --only-local] [--stop-on-fail]`）/ `clean`（`--all-tmp`）/ `help` |
| `obs_clean` | `{}` | 关闭并硬删沙盒笔记 `_sl_debug_sandbox.md`，清理 `.tmp/` 下临时截图与 inline 剧本，默认保留持久化隔离分身目录 `obsidian-profile/` 与 `isolated-instance.json`（全清可经 `obs_cmd` 传 `["clean", "--all-tmp"]`；成功时免读 `response.md`） |

### 通用通道（10% 灵活场景）
| `action` | 参数示例 | 安全机制 |
| :--- | :--- | :--- |
| `ps` | `"params": { "script": "Get-ChildItem src", "cwd": "可选目录" }` | 自动优先调用 `pwsh`（PowerShell 7.x，未安装时回退 5.1 并透传 `$LASTEXITCODE`），指定的 `cwd` 不存在时直接拒绝；常规命令自动放行，命中高危黑名单（删系统目录/项目根目录、`git push --force`、`git reset --hard`、`git clean -f`、格式化/关机等）时响铃并转为终端 `Y/N` 人工确认（120 秒超时自动拒绝） |
| `custom` | `"params": { "command": "..." }` | 强制响铃并等待用户在终端输入 `y` 回车确认后执行（120 秒超时自动拒绝） |

## 4. PLAN 规范、发版与安全检查要点

- **PLAN 目录与提交规范**：统一遵循 `GEMINI.md` 第 1、5 节——新建计划落盘于两级分桶目录 `PLAN/PLAN_<百位区间>/PLAN_<十位区间>/PLAN_<nnn>.md`（如当前区间 `PLAN/PLAN_101~200/PLAN_101~110/PLAN_108.md`）；`git_commit` 提交信息按改动范围四选一（非插件改动不递增 `BUILD_TAG`）。
- **工具链自测**：修改 `tools/gemini-console/` 或 `tools/obs-debug/` 后，通过 `node --test tools/gemini-console/console.test.mjs tools/obs-debug/obs-debug.test.mjs` 单独验证（不在 `npm test` 范围内）。
- **发版安全检查**：涉及插件发版时，统一遵循 `GEMINI.md` 第 4、5 节：先通过 `community.obsidian.md` 的 `Review branch` 预发布扫描与本地 `npm run lint` 基线核验，再使用 `git push --atomic origin main <version>` 原子推送提交与无前缀标签，并在 GitHub Actions 构建签章完成后触发 `Check for new releases` 复核 Scorecard。
