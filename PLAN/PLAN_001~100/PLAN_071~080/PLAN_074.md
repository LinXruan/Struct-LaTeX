# PLAN 74 — 添加反馈交流 QQ 群信息

日期：2026-12-22

## 1. 需求与背景

为 Struct LaTeX 插件补充官方反馈交流 QQ 群号（`119852328`），方便用户在插件内和文档页面快速找到交流反馈入口；按用户要求不修改 `RELEASE.md` 与 `promo/`。

## 2. 目标语义与方案

1. **插件内「设置 → 关于」页（`src/settings/settingAboutAndSpecial.ts` + `src/i18n/*`）**：
   - 在「项目地址」下方、「开源证书」上方新增「反馈交流 QQ 群」条目，展示群号 `119852328`。
   - 右侧提供一键复制图标按钮（`copy`），点击后通过 `navigator.clipboard.writeText` 复制群号并通过 `Notice` 提示已复制。
   - 新增中英双语 i18n 键：`settings.about.qqGroup`、`settings.about.copyQqGroupTooltip`、`settings.about.qqGroupCopiedNotice`。
   - 同步递增内部版本号 `BUILD_TAG` 至 `"161"`。
2. **中英文 README（`README.zh.md`、`README.md`）**：
   - `README.zh.md`：底部「反馈与开源协议」小节并列列出反馈交流 QQ 群 `119852328`。
   - `README.md`：底部「Feedback & License」小节附注中文社区 QQ 群 `119852328`。

## 3. 文件清单

- **新增**：`PLAN/PLAN_001~100/PLAN_071~080/PLAN_074.md`
- **修改**：
  - `src/i18n/types.ts`
  - `src/i18n/zh.ts`
  - `src/i18n/en.ts`
  - `src/settings/settingAboutAndSpecial.ts`
  - `README.zh.md`
  - `README.md`

## 4. 验证方式

- 通过 `node tools/gemini-console/call.mjs verify` 执行全量 `typecheck`、`test`、`lint` 与 `build`，确认零报错、零新增告警且 `main.js` 正常构建。

## 5. 回退方案

若需撤销，直接 `git revert` 对应提交或回退上述 6 个修改文件并删除 `PLAN/PLAN_001~100/PLAN_071~080/PLAN_074.md` 即可，无数据结构或持久化配置变更。
