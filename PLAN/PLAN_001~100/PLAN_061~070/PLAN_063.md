# PLAN 63 — 移除移动端工具栏未公开 API 同步

日期：2026-12-16

## 1. 需求与根因

- **需求**：彻底消除对 Obsidian 未公开内部配置 API（`app.vault.getConfig("mobileToolbarCommands")`、`app.vault.setConfig("mobileToolbarCommands", ...)`、`app.mobileToolbar?.update?.()`）的调用，以及插件首次启动时自动修改用户全局移动端工具栏的行为，降低社区插件人工审核与兼容性风险，并按规范递增 `BUILD_TAG`（`"150"` → `"151"`）。
- **根因**：
  1. `src/settings/mobileToolbarSync.ts` 封装了对未公开 `mobileToolbarCommands` 与 `app.mobileToolbar` 的读写，并定义 `MobileToolbarVaultLike` / `MobileToolbarAppLike` 绕过类型约束；
  2. `src/main.ts` 在 `onLayoutReady()` 首启时自动将 `struct-latex:smart-jump` 插入用户全局移动端工具栏首位，并在 `data.json` 持久化 `mobileToolbarInitialized` 标记；
  3. `src/settings/settingGeneralSection.ts` 在各按键触发功能设置页渲染「移动端工具栏」开关，直接读写全局工具栏配置；
  4. 事实上插件已通过标准 `this.addCommand(...)` 注册全部跳转与智能退格命令，用户可直接在 Obsidian 原生「设置 → 移动端 → 管理工具栏选项」中自由配置。

---

## 2. 目标语义与方案（方案 A：彻底清除私有 API）

1. **删除私有同步模块并归并命令 ID 常量**：
   - 删除 `src/settings/mobileToolbarSync.ts`；
   - 将 `SMART_JUMP_COMMAND_ID`、`SMART_JUMP_RIGHT_MULTI_COMMAND_ID`、`SMART_JUMP_LEFT_SINGLE_COMMAND_ID`、`SMART_JUMP_LEFT_MULTI_COMMAND_ID` 与 `SMART_BACKSPACE_COMMAND_ID` 归并至 `src/settings/settingsNormalizer.ts` 统一导出，供 `JUMP_FEATURE_CONFIGS` 与 `src/main.ts` 复用；
   - 保留 `src/main.ts` 中全部标准命令注册（`this.addCommand(...)`），命令行为与命令 ID 100% 不变。
2. **移除首启自动注入与设置持久化遗留字段**：
   - 移除 `src/main.ts` 中 `onLayoutReady()` 内的 `addCommandToMobileToolbar` 首启写入逻辑；
   - 从 `src/input/types.ts`（`PluginSettings`、`DEFAULT_PLUGIN_SETTINGS`）移除 `mobileToolbarInitialized`；
   - 在 `src/settings/settingsNormalizer.ts` 的 `normalizePluginSettings()` 中显式剔除旧版 `data.json` 可能残留的 `mobileToolbarInitialized` 键，确保后续保存自然清理且不破坏历史配置加载。
3. **移除设置页开关、无用 i18n 与对应单测，并同步文档与版本号**：
   - 从 `src/settings/settingGeneralSection.ts` 移除 `renderMobileToolbarSection` 及多余 `Notice` 导入；
   - 清理 `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts` 中的 4 条 `trigger.mobileToolbar.*` 词条；
   - 清理 `tests/input/triggerEngine.test.ts` 中对 `mobileToolbarSync.ts` 的单测，更新 `tests/settings/toolbarAndI18n.test.ts`（移除废弃词条断言，新增旧字段 `mobileToolbarInitialized` 剔除验证）；
   - 将 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 从 `"150"` 递增至 `"151"`，并同步更新 `HANDOVER.md`。

---

## 3. 文件清单

### 删除
- `src/settings/mobileToolbarSync.ts`

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_063.md`

### 修改
- `src/settings/settingsNormalizer.ts`
- `src/input/types.ts`
- `src/main.ts`
- `src/settings/settingGeneralSection.ts`
- `src/i18n/types.ts`
- `src/i18n/zh.ts`
- `src/i18n/en.ts`
- `src/settings/settingAboutAndSpecial.ts`
- `tests/input/triggerEngine.test.ts`
- `tests/settings/toolbarAndI18n.test.ts`
- `HANDOVER.md`

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run build` 全部通过。
2. `npm run lint` 不新增任何错误或警告。
3. 全库搜索确认 `mobileToolbarCommands`、`getConfig`、`setConfig`、`app.mobileToolbar`、`mobileToolbarSync` 均为 **0 残留**（`src/settings/settingsNormalizer.ts` 仅在反序列化阶段显式剔除历史 `mobileToolbarInitialized` 字段），且 `main.js` 未内联 `obsidian`、`electron`、`@codemirror/*`、`@lezer/*`。
4. 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex`。

---

## 5. 回退方案

- 通过 Git 恢复被删除的 `src/settings/mobileToolbarSync.ts` 及相关修改文件并重新执行 `npm run build` 即可完整还原。
