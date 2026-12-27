# PLAN 85 — 将核心参考文档与调试/部署工具纳入版本控制并动态化守则版本

日期：2026-12-23

## 1. 需求与根因

- 外部克隆反馈仓库与 `GEMINI.md` 守则存在两处不一致：
  1. `GEMINI.md` 中的版本号仍停留在 `1.2.2` / `BUILD_TAG 157`，而实际仓库已更新至 `1.2.4` / `171`。
  2. `GEMINI.md` 与已跟踪的 `tools/gemini-console/bridge.mjs` 引用的 `sources/REQUIREMENT.md`、`sources/OBSIDIAN_API.md`、`tools/obs-debug/`、`tools/deploy_pc.bat` 均被 `.gitignore` 排除，导致克隆仓库后缺少规范文档、桌面部署脚本与真机 CDP 测试套件。
- 同时 `tools/obs-debug/config.mjs`、`tools/obs-debug/start_debug_obsidian.bat` 与 `GEMINI.md` 写死了作者本机路径（`D:\Install\Obsidian\Obsidian.exe` 与 `C:\Users\Administrator\Desktop\TestObsidian`），跨机器复用性不足。

## 2. 目标语义与方案

1. **精准放行 `.gitignore`**：
   - 将 `sources/` 改为 `sources/*` 并放行 `!sources/REQUIREMENT.md`、`!sources/OBSIDIAN_API.md`；其余截图、GIF、视频与草稿继续忽略。
   - 在 `tools/*` 下放行 `!tools/deploy_pc.bat` 与 `!tools/obs-debug/`，同时继续忽略 `tools/obs-debug/.tmp/`。
   - 不放行 `tools/deploy_mobile.bat`、`tools/wifi_adb.bat`、`sources/data_input.md` 与 `promo/`。
2. **去本机硬编码路径**：
   - `tools/obs-debug/config.mjs` 与 `tools/obs-debug/start_debug_obsidian.bat` 优先读取 `OBSIDIAN_EXE`，未设置时按平台自动探测常见 Obsidian 安装路径；缺失时提示设置 `OBSIDIAN_EXE`。
   - `tools/obs-debug/cdp.mjs` 报错提示同步引导设置 `OBSIDIAN_EXE`。
   - `tools/obs-debug/obs-debug.test.mjs` 中的测试示例路径去掉个人用户名 `Administrator`，改用通用示例路径。
3. **动态化 `GEMINI.md`**：
   - 第 2 节本地调试环境改为环境变量与通用默认值说明（`OBSIDIAN_EXE`、`OBS_TEST_VAULT`、`OBS_DEBUG_PORT`）。
   - 第 5 节双轨版本管理移除写死的版本号与 `BUILD_TAG` 数字，统一改为以 `manifest.json` 和 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG`（及 `git log` 最新流水号）为准。

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_081~090/PLAN_085.md`：本计划文档。
- 纳入版本控制（原本地已存在、被 `.gitignore` 排除）：
  - `sources/REQUIREMENT.md`
  - `sources/OBSIDIAN_API.md`
  - `tools/deploy_pc.bat`
  - `tools/obs-debug/*`（不含 `.tmp/`）

### 修改
- `.gitignore`：放行上述核心文档与工具，继续忽略临时截图/素材与 `tools/obs-debug/.tmp/`。
- `GEMINI.md`：通用化调试环境说明，版本与 `BUILD_TAG` 改为动态引用。
- `tools/obs-debug/config.mjs`：新增常见路径自动探测 `resolveDefaultObsidianExe()`。
- `tools/obs-debug/start_debug_obsidian.bat`：未设置 `OBSIDIAN_EXE` 时自动探测常见安装路径并给出明确提示。
- `tools/obs-debug/cdp.mjs`：找不到可执行文件时提示通过 `OBSIDIAN_EXE` 指定。
- `tools/obs-debug/obs-debug.test.mjs`：将示例路径中的个人用户名替换为通用占位用户名。

### 删除
- 无。

## 4. 验证方式

1. 运行 `node --test tools/obs-debug/obs-debug.test.mjs`，确认调试守卫、路径归一化与剧本列表单测全绿。
2. 运行 `node --check` 校验 `tools/obs-debug/*.mjs` 语法。
3. 使用 `git status --short` 与 `git check-ignore -v` 核验放行范围准确：`sources/REQUIREMENT.md`、`sources/OBSIDIAN_API.md`、`tools/deploy_pc.bat`、`tools/obs-debug/` 可被跟踪；`sources/` 下其他素材、`tools/obs-debug/.tmp/`、`tools/deploy_mobile.bat`、`tools/wifi_adb.bat`、`promo/` 仍被忽略。
4. 核对 `GEMINI.md` 中无写死的旧版本号与本机用户名路径。

## 5. 回退方案

- 若需撤回，可恢复 `.gitignore` 与 `GEMINI.md` 并对 `tools/obs-debug/`、`tools/deploy_pc.bat`、`sources/REQUIREMENT.md`、`sources/OBSIDIAN_API.md` 执行 `git rm --cached`（保留本地文件）。
