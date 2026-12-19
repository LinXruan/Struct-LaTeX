# Gemini Desktop 工作模式与间接控制台说明 (v2.2)

当 Gemini 运行在仅具备本地文件读写权限的桌面模式时，通过本地桥接器 `tools/gemini-console/` 间接执行预设验证指令与 PowerShell 命令。

## 1. 用户启动方式

1. 打开 `tools\gemini-console\`，双击 **`start_console.bat`** 保持窗口开启（已内置单实例 PID 锁，防止重复启动竞态）。
2. 不需要时关闭窗口或按 `Ctrl+C`，Gemini 即刻失去本机命令执行通道。
3. `tools/` 已在 `.gitignore` 中忽略，控制台文件、审计日志（`history.jsonl`）与完整日志不会污染 Git 提交。

## 2. Gemini 省 Token 调用协议

1. **写入请求**：修改 `tools/gemini-console/request.json`，每次必须使用**新的唯一 `id`**（如 `"20261219-002"`）。若 JSON 格式非法或缺少 `id`，超过 500ms 后会在 `status.json` 中回传 `status: "rejected"`。
2. **先读轻量状态**：优先读取 **`tools/gemini-console/status.json`**（约 200 字节 / ~60 Token），核对：
   - `request_id` 与刚发出的 `id` 一致；
   - `status` 为终态（`success` / `failed` / `timeout` / `rejected`）。
3. **按需读详单**：
   - 若 `need_read_response` 为 `false`（例如 `ping` / `verify` / `test` / `build` 成功），直接采信 `status.json` 的 `summary`，**无需再读 `response.md`**；
   - 若 `need_read_response` 为 `true`（失败或查询类命令如 `git_info`、`ps`），再读取 **`tools/gemini-console/response.md`**（上限 80 行 / 5,000 字符，已自动按时间序合并 stdout/stderr、去 ANSI 与折叠 `node_modules` 堆栈）；
   - 如需查阅被截断的原始长日志，使用行号切片读取 `tools/gemini-console/last_full.log`。
4. **等待策略**：轻命令（`ping` / `git_info` / `ps` 短脚本）等 1~2 秒再查；重命令（`verify` / `test` / `build`）一次等够 5~6 秒再查（`verify` 会在每步完成时刷新 `status.json` 进度），避免高频轮询消耗上下文 Token。

### 请求格式示例

```json
{
  "id": "20261219-002",
  "action": "verify",
  "params": {},
  "timeout_sec": 90
}
```

## 3. 支持的指令 (`action`)

### 预设快捷指令（90% 日常场景，自动压缩摘要）
| `action` | 执行内容 | 说明 |
| :--- | :--- | :--- |
| `ping` | 连通性自检 | 返回桥接器版本、Node/PowerShell 路径与 `main.js` 信息（成功时免读 `response.md`） |
| `typecheck` | `npm run typecheck` | TypeScript 类型检查（成功时极简回传） |
| `test` | `npm test` | 全量自动化单测（自动汇总通过/失败数） |
| `lint` | `npm run lint` | ESLint 检查 |
| `build` | `npm run build` | 生产构建并汇报 `main.js` 大小与时间 |
| `verify` | `typecheck` → `test` → `lint` → `build` | 修改后一键全检，分步刷新状态，遇错即停并聚焦失败步骤 |
| `git_info` | `git status --short` + `git log -n 15 --oneline` | 查看改动与最新 `BUILD_TAG` / `PLAN_<n>` 流水号 |
| `git_diff` | `git diff --stat` 或单文件 diff | 可传 `"params": { "file": "src/main.ts", "staged": true }` |
| `deploy_pc` | `tools\deploy_pc.bat --no-pause` | 部署到本机 Obsidian 测试库；可传 `"params": { "skip_build": true }` |

### 通用通道（10% 灵活场景）
| `action` | 参数示例 | 安全机制 |
| :--- | :--- | :--- |
| `ps` | `"params": { "script": "Get-ChildItem src", "cwd": "可选目录" }` | 自动优先调用 `pwsh`（PowerShell 7.x，未安装时回退 5.1 并透传 `$LASTEXITCODE`），指定的 `cwd` 不存在时直接拒绝；常规命令自动放行，命中高危黑名单（删系统目录/项目根目录、`git push --force`、`git reset --hard`、`git clean -f`、格式化/关机等）时响铃并转为终端 `Y/N` 人工确认（120 秒超时自动拒绝） |
| `custom` | `"params": { "command": "..." }` | 强制响铃并等待用户在终端输入 `y` 回车确认后执行（120 秒超时自动拒绝） |
