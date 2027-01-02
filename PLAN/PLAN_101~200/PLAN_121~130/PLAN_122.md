# PLAN 122 — 智能输入规则编写文档、AI 提示词一键复制与增量导入闭环

日期：2027-01-02

## 1. 需求与根因

- **用户反馈与核心痛点**：
  1. 新增智能输入规则时不知道 `rules.json` 的语法标准（如正则自动锚定末尾、仅允许 `i/u/s` 标志、ReDoS 校验、`$0`/`${1}` 多跳点与 VSCode `${1:default}` 差异、守卫默认值、JSON 双重反斜杠转义等）；
  2. 编写 JavaScript 规则时找不到完整的 `ctx` 属性与 `ctx.helpers` 调用函数（现有折叠纯文本仅列举部分字段，遗漏了 `ctx.tree`、`ctx.relPos`、`nextCursorOffsets`、`helpers` 参数与返回值签名、`LatexObject`/`Slot` 结构以及「JS 规则不自动检查 `guards.wordBoundary`」等关键引擎行为）；
  3. 缺乏面向 AI 的权威规范文档与一键复制入口，用户难以直接让 AI 生成 100% 符合插件校验标准的规则；
  4. **导入闭环断层**：现有 `RuleStore.importJson` 仅接受完整 `{ version: 1, rules: [...] }` 且整表覆盖；用户把 AI 生成的几条新规则直接导入时，要么因单条/数组/Markdown 代码围栏格式报错，要么误清空全部 194 条原有规则。

---

## 2. 目标语义与方案

### 2.1 单一数据源（SSOT）权威文档与打包引入
- 新建中英双语规范文档：`docs/rules-guide.zh.md` 与 `docs/rules-guide.en.md`，面向 AI 一次写对与人类速查双重优化，涵盖：
  - `rules.json` 顶层结构、唯一 ID 约定（`custom-` 前缀）与优先级顺序；
  - 全部规则字段 Schema、按键/二段连按语法、`guards` 默认值矩阵与高危陷阱（JS 需手写词边界、`excludeInCommand` 对反斜杠词元的切分保护）；
  - `$0` / `${N}` 占位符与多跳点、转义、自动控制词接缝空格与输出方言机制；
  - 完整 JavaScript API（`InputRuleContext`、`ctx.helpers` 三个函数签名与用法、`MathTree`/`LatexObject`/`Slot` 结构、`RuleAction`、熔断与截断约束）；
  - 6 条覆盖全场景的黄金示例（均由自动化单测校验合法性与实时预览）；
  - JSON 反斜杠转义速查表与 10 条 AI 强制自检清单。
- 在文档中以不可见 HTML 注释标记 `<!-- SECTION:JS_API_START -->` / `<!-- SECTION:JS_API_END -->` 标定 JS API 章节，供弹窗「JS 接口速查」页签直接提取，避免两头维护。
- 在 `esbuild.config.mjs` 与 `scripts/run-tests.mjs` 增加 `loader: { ".md": "text" }`，并新增 `src/markdown.d.ts`，实现 **100% 离线零网络依赖内嵌打包**（同时可在 GitHub 直接阅读与外链）。

### 2.2 纯逻辑层（`src/input/ruleGuide.ts`）
- 零 Obsidian/DOM 依赖，导出：
  - `getRuleGuideMarkdown(locale)`、`getJsApiQuickRefMarkdown(locale)`（自动剥离内部注释标记）；
  - `buildAiRulePrompt(locale)`：包裹 AI 角色指令头与末尾需求占位提示；
  - `buildJsRuleAiPrompt(locale, draft?, previewError?)`：JS 规则专项 AI 提示词；当编辑器含非默认代码或预览报错时自动附带当前草稿与错误信息以便 AI 续写或排错；
  - `stripJsonCodeFence(raw)`、`parseRuleImportPayload(raw)`：自动剥离 UTF-8 BOM 与 Markdown 代码围栏，严格复用 `validateRule` 兼容单条规则、规则数组、完整 `rules.json` 三种合法输入，并检测批内重复 ID；
  - `summarizeMergeImport(existing, incoming)`：实现「追加合并」语义——同 `id` 原地更新、新 `id` 置顶插入，并返回新增/更新/保留计数。

### 2.3 文档查看器弹窗与跨平台复制反馈（`src/settings/ruleGuideModal.ts`）
- 新增 `RuleGuideModal`：基于 Obsidian 原生 `MarkdownRenderer.render` + `Component` 生命周期安全渲染，提供三个分段页签：**完整指南** / **JS 接口速查** / **AI 原始文本（只读 textarea）**，底栏固定 **复制纯文档** 与 **一键复制给 AI**（主 CTA）。
- 统一复制工具 `copyTextOrFallbackToGuide` / `copyAiRuleGuide`：优先使用当前窗口 `ownerDocument.defaultView.navigator.clipboard`（兼容 Obsidian 独立设置弹出窗）再回退主窗口剪贴板，成功时按钮短暂显示勾选态并弹 `Notice`；若移动端 WebView 剪贴板不可用，自动打开 `RuleGuideModal` 的原始文本页签并全选内容供手动复制。

### 2.4 四个设置 UI 触点与增量导入闭环
1. **智能输入页顶部卡片**（`settingGeneralSection.ts` / `settingInputPage.ts`）：新增「规则编写指南 & AI 提示词」行，提供 `查看文档` 与 `复制给 AI` 按钮；
2. **`+ 新增` 下拉菜单**（`settingToolbar.ts` / `settingInputPage.ts`）：通过通用可选 `extraAddMenuItems` 在智能输入页菜单分隔线下方追加「复制规范给 AI 写规则」与「查看规则编写文档」（保持 PLAN 121 三枚正方形按钮结构不变）；
3. **规则编辑页**（`ruleEditorView.ts` / `ruleInlinePanels.ts`）：
   - JS 编辑页：代码标签栏升级为带 `查看文档` + `复制给 AI`（支持自动附带当前草稿与报错）的工具头；折叠 `ctx` 速查补全 `tree`/`relPos`/`helpers` 签名/`nextCursorOffsets`/词边界警告，并带一键复制按钮；
   - 纯替换与正则编辑页：增加默认折叠的轻量语法速查区与文档/复制快捷入口；
   - `triggerEditorView.ts`：同步补全 `trigger.modal.jsRefContent` 遗漏的 `ctx.tree`、`ctx.relPos`、`ctx.helpers` 完整签名与手写词边界提示。
4. **智能规则导入弹窗**（`ruleActionModals.ts` / `ruleStore.ts`）：
   - `RuleStore` 新增 `importRules(raw, mode)`（保留 `importJson` 兼容）；
   - 新增 `openRuleImportModal`：顶部提供「不知如何编写 JSON？复制规范给 AI / 查看文档」引导条；提供 **追加合并（默认）** 与 **整表覆盖** 切换（单条/数组自动锁定追加合并防止误清空）；输入时实时展示解析出的规则数量与合并/覆盖影响摘要。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_121~130/PLAN_122.md`：本计划文档。
- `docs/rules-guide.zh.md`、`docs/rules-guide.en.md`：中英双语 `rules.json` 权威编写规范（单一数据源）。
- `src/markdown.d.ts`：`.md` 纯文本模块 TypeScript 声明。
- `src/input/ruleGuide.ts`、`src/input/ruleImportParser.ts`：文档读取、AI Prompt 生成、多形态导入解析与合并计算纯逻辑层。
- `src/settings/ruleGuideModal.ts`、`src/settings/ruleImportModal.ts`：文档查看弹窗、跨平台剪贴板复制反馈与智能合并导入弹窗组件。
- `tests/input/ruleGuide.test.ts`：文档契约单测（示例校验与源码符号覆盖）、Prompt 构建与合并导入单元测试。

### 修改
- `esbuild.config.mjs`、`scripts/run-tests.mjs`：启用 `.md: "text"` loader，并为测试桩补充 `Component`、`MarkdownRenderer` 与 `Menu.addSeparator`。
- `src/settings/ruleStore.ts`：新增 `importRules(raw, mode)` 支持追加合并与整表覆盖。
- `src/settings/ruleActionModals.ts`：导出 `ActionModalBase` 供智能规则导入弹窗复用（保持现有导出/重置与 `trigger.json` 导入弹窗兼容）。
- `src/settings/settingGeneralSection.ts`、`src/settings/settingInputPage.ts`、`src/settings/settingToolbar.ts`、`src/settings/settingTab.ts`、`src/settings/settingAboutAndSpecial.ts`：接入顶部指南卡片、新增菜单引导项、智能规则导入弹窗、编辑器 `app` 透传，并递增 `BUILD_TAG`（`"206"` → `"207"`）。
- `src/settings/ruleEditorView.ts`、`src/settings/ruleInlinePanels.ts`：升级编辑器内语法速查、`ctx` 完整参考与 AI 复制入口（`triggerEditorView.ts` 自动复用更新后的 `trigger.modal.jsRefContent` 双语词条）。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：补全双语文案与完整 `ctx` 速查内容。
- `styles.css`：新增文档弹窗、导入模式切换/预览摘要、编辑器代码栏头与响应式移动端样式。
- `README.zh.md`、`README.md`：在智能输入章节增加 `docs/rules-guide.*.md` 直达链接。

### 删除
- 无。

---

## 4. 验证方式

1. **静态与自动化门禁**：
   - `npm run typecheck`、`npm test`（含 `tests/input/ruleGuide.test.ts` 对双语文档所有示例块、关键 API 覆盖率、增量合并与 UI 行为的断言）、`npm run lint`（维持 2E/1W 既有基线零新增）、`npm run build`（验证 `main.js` 未内联外部依赖且体积可控）全绿。
2. **本机部署与 Obsidian 真机验证**：
   - 执行 `tools/deploy_pc.bat --no-pause --skip-build` 同步到 `TestObsidian`；
   - 通过 `node tools/obs-debug/cli.mjs` 独立分身验证：
     - 打开「智能输入」页核验顶部指南卡片、`+ 新增` 菜单项、文档弹窗（完整指南 / JS 速查 / 原始文本三页签渲染与复制按钮）、JS/正则/纯替换编辑页内指南入口与完整 `ctx` 参考；
     - 在导入弹窗中实测粘贴 AI 生成的带 ```` ```json ```` 代码围栏的新增规则，验证「追加合并」正确置顶新增且保留原有规则；
     - 跑现有回归剧本并确认控制台零报错。

---

## 5. 回退方案

本次改动保持 `rules.json` 磁盘格式（`version: 1`）与现有 `importJson` 行为完全兼容；如需回退，删除新增文档、逻辑、弹窗与单测文件，并还原修改的设置 UI、i18n、样式与构建配置即可完整恢复。
