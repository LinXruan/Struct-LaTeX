# Obsidian-Struct-Latex 项目守则

## 0. Agent 守则

- 动手前先读本文件，按任务需要查阅相关 `PLAN/` 与 `node_modules/obsidian/obsidian.d.ts`。
- 非平凡改动前必须先落盘 `PLAN/PLAN_<百位区间>/PLAN_<十位区间>/PLAN_<nnn>.md`，再开始编码。
- 阻塞、需求模糊或语义不确定时停下来问用户，不要猜测。
- 完成标准是**类型检查/单测/Lint/构建全绿，并默认部署到本机测试库且完成测试验证**（CLI 环境直接执行 npm 命令、`tools/deploy_pc.bat` 与 `node tools/obs-debug/cli.mjs`，原生支持后台异步；仅具备文件读写权限的 Desktop 间接模式通过 `tools/gemini-console` 执行，详见 [GEMINI-DESKTOP.md](GEMINI-DESKTOP.md)）。

## 1. PLAN 管理机制

- **何时建 Plan**：新功能、重构、架构调整、多文件修改或行为变更均属非平凡改动，改动前先在 `PLAN/` 对应两级分桶目录新建 `PLAN/PLAN_<百位区间>/PLAN_<十位区间>/PLAN_<nnn>.md`；仅极小修补（如笔误、单行注释）可免。
- **目录分桶与编号**：
  - 两级目录：`PLAN/PLAN_001~100/PLAN_001~010/PLAN_001.md` … `PLAN/PLAN_001~100/PLAN_091~100/PLAN_100.md`；满 100 后自动建百位桶（`PLAN/PLAN_101~200/PLAN_101~110/PLAN_101.md` … `PLAN_200.md`，`201~300` 以此类推）。百位桶范围 `x01~y00`、十位桶每 10 号一桶，按需创建，不预建空目录。
  - `<nnn>` 统一 3 位补零（`001~999`，超 999 后扩展为 4 位），沿 `PLAN/` 已有文件与 `git log` 中 `pl_<nnn>`（含历史未补零 `pl_<n>`）记录递增，不复用旧号（注：`001~100` 中 `040` 未建档；历史 `PLAN` 正文标题与旧提交保留原貌）。
  - 新建 PLAN 首行：`# PLAN <nnn> — <标题>`，附 `日期：YYYY-MM-DD`。
- **必备内容**：每份 PLAN 须简明涵盖五项——**需求/根因、目标语义与方案、文件清单（增/改/删）、验证方式、回退方案**。
- **同步维护**：实现与原计划有偏差、或对外行为变化时，同步更新对应 `PLAN_<nnn>.md` 与相关项目文档；`README.md` 只保留用户介绍。

## 2. 项目概况与环境

- **定位**：Obsidian 智能结构化 LaTeX 编辑插件（`struct-latex`，兼容桌面端与移动端，`minAppVersion: 1.4.0`），基于「词法分词 + 作用域配对栈 + 对象关系树」而非正则引擎，实现 CodeMirror 6 实时可视化数学编辑（所见即所得）、结构化整体删除、双向智能光标跳转、智能输入与触发器、彩虹括号与定界符自动配对。
- **技术栈**：TypeScript + esbuild + ESLint（`eslint-plugin-obsidianmd` + `typescript-eslint`）+ Obsidian API + CodeMirror 6；`obsidian`、`electron`、`@codemirror/*`、`@lezer/*` 及 Node 内置模块仅作 `external` 依赖，禁止打包进产物。
- **本地调试环境**：
  - Obsidian 可执行文件：自动探测常见安装路径，或通过环境变量 `OBSIDIAN_EXE` 指定
  - 测试仓库：默认 `~/Desktop/TestObsidian`，或通过环境变量 `OBS_TEST_VAULT` 指定（真机验证时注意停用 `easy-typing-obsidian` 以免按键冲突；写配置文件务必使用无 BOM UTF-8）
  - CDP 调试端口：默认 `9222`，或通过环境变量 `OBS_DEBUG_PORT` 指定（`tools/obs-debug/cli.mjs launch` 默认以独立 `--user-data-dir` 调试分身拉起，可与用户正在使用的普通 Obsidian 并行互不干扰，`stop` 仅精准退出该分身；所有回归剧本通过插件纯内存覆盖层按需切至官方默认模板，绝不改动测试库磁盘 `data.json`/`rules.json`/`trigger.json`）
- **源码结构与常用命令**：
  - `src/parser/`：纯解析层（`types` / `commandTable` / `tokenizer` / `matcher` / `objectFactory` / `bracketBuilders` / `builder` / `deleteResolver` / `jumpResolver` / `autoDelimResolver` / `rainbowResolver`），零 Obsidian/DOM 依赖。
  - `src/input/`：纯输入与触发引擎（`types` / `keybindUtils` / `validation` / `commandCatalog` / `dialectConverter` / `contextBuilder` / `ruleCompiler` / `ruleEngine` / `ruleHash` / `previewEvaluator` / `triggerTypes` / `triggerEngine` / `defaultJsRules` / `defaultMatrixRules` / `defaultSymbolRules` / `defaultRuleLabels` / `defaultRules`），零 Obsidian/DOM 依赖。
  - `src/visual/`：纯可视化数学模型（`visualTreeModel` / `bracelessNormalizer` / `visualProjection` / `renderTexBuilder` / `mathNormalizer` / `caretModel` / `selectionModel` / `selectionOps` / `selectionCommands`），零 Obsidian/DOM 依赖。
  - `src/i18n/`：中英双语国际化（`types` / `en` / `zh` / `index`），零 Obsidian/DOM 依赖。
  - `src/editor/`：CM6 集成层（`textLineSanitizer` / `blockquoteContext` / `editorHostContext` / `editorHostScroll` / `markdownTable` / `markdownContainer` / `mathLinePolicy` / `mathBlockExit` / `mathRegion` / `mathRegionScan` / `emptyInlineMathField` / `editorRefresh` / `vimMode` / `tabstopModel` / `tabstopField` / `smartBackspace` / `smartJumpTrigger` / `smartJump` / `smartInputPlanner` / `smartInput` / `autoDelim` / `keybindHijack` / `mathTriggerRunner` / `mathNormalization` / `inlineMathPreview*` / `blockMathPreview*` / `blockMathNativeSuppressor` / `mathPreviewStage` / `mathPreviewOverlay` / `mathPreviewPointer` / `mathJaxCache*` / `rainbowBrackets` / `oddBarHighlight`）；子目录 `src/editor/visual/` 负责所见即所得数学编辑（Widget、选区/删除与编辑会话、被动护盾、代理输入协议、焦点桥接、几何映射、选区叠加与手柄、触控手势、浮动操作胶囊与菜单等；引用块/Callout 与非独占块级公式经 `visualRegionLocator` 降级源码或按自动规范化开关晋升，Vim 非插入态自动让权源码并在插入态桥接 `Esc`/`Ctrl+[`/`Ctrl+C` 退回普通态）。
  - `src/settings/`：设置持久化与面板 UI（桌面端导航/移动端单 Modal 滑屏栈与 `mobileTransition`、通用/跳转/输入/可视化数学/行内预览/源码预览光标/规范化与规范解析/括号行为与外观/关于等分页、规则与触发器存储/列表/编辑/筛选/`pointerDrag` 拖拽排序/预览、彩虹色与行内取色器、`ephemeralProfile` 纯内存覆盖层、`settingsNormalizer` / `storeUtils` / `colorMath` / `mathPreview` 等）。
  - `src/main.ts` 为插件入口、`styles.css` 为样式表。
  - `tests/` & `scripts/run-tests.mjs`：自动化单测（递归执行 `tests/{editor,input,parser,settings,visual}/**/*.test.ts`，辅助夹具位于 `tests/helpers/`，当前共 53 个单测文件）。
  - `tools/`：受控调试与部署工具链——`deploy_pc.bat`、`gemini-console/`（桥接控制台 v2.9）、`obs-debug/`（本地 CDP 独立分身启动/停机、三件套内存 `profile` 隔离、`scenarios/` 下 4 份回归剧本：`smoke` / `editing-core` / `extreme-containers` / `visual-math`，以及 `.gitignore` 忽略的 `local/scenarios/` 私有习惯剧本槽位）；修改工具链时另跑 `node --test tools/gemini-console/console.test.mjs tools/obs-debug/obs-debug.test.mjs`。
  - 常用命令：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build`、`npm run dev`。

## 3. 核心架构与工程约束

- **纯粹对象与零特例原则**：一切构建在统一对象模型（`BracketObject` / `WordObject` / `AtomObject`）、统一空白模型（空格与换行同归 `whitespace` 并跟随前实体/括号开界，`\text{}` 文本槽除外）与单向星形并联依赖之上；优先精简抽象，拒绝局部特判补丁。
- **分层解耦**：数学区域判定、词法分词、结构栈/树、查询解析与 CM6 交互按职责分层，纯解析逻辑不耦合 Obsidian/DOM，按不可变 `state.doc` 缓存（`WeakMap<Text, ...>`）。
- **数学区与编辑器安全**：复用 CM6 `syntaxTree(state)` 判定数学模式，禁止全局奇偶 `$$` 扫描；`readOnly`、IME 合成态（`view.composing` / `isComposing`）、Vim 非插入态（Normal / Visual / Replace / `<C-o>`）、多光标或非空选区一律放行返回 `false`；文档修改以单步原子事务提交（`isolateHistory.of("full")` + 专属 `userEvent`），纯光标移动不污染撤销栈。
- **删除优先**：重构必须删除被取代的文件、字段与分支，不保留 `_old` / `_v2` / 兼容壳，删除后全库搜索确认无残留。
- **规模控制**：单文件目标 ≤300 行、单函数目标 ≤120 行，超长逻辑优先按职责拆分模块。
- **语言约定**：代码与注释用英文，用户可见文案与项目文档用中文。

## 4. 修改后检查

1. `npm run typecheck`、`npm test` 与 `npm run build` 全部通过，且产物 `main.js` 未内联外部依赖；**每次代码改动默认同步部署到本机测试库**（CLI 环境直接执行上述命令及 `tools/deploy_pc.bat --no-pause --skip-build --vault <TestObsidian>`，无需启动控制台窗口；Desktop 间接模式执行 `node tools/gemini-console/call.mjs verify deploy=true`）。
2. `npm run lint`（`eslint-plugin-obsidianmd`）不得新增告警；已知 ESLint 基线为 2E/1W——`src/input/validation.ts:28` 的单点 `compileJsCallback`（2 条 `new Function` 报错：`@typescript-eslint/no-implied-eval` 与 `obsidianmd/rule-custom-message`，供自定义 JS 规则/触发器使用）与 `src/settings/settingTab.ts:51` 的 1 条声明式设置警告（兼容 `minAppVersion: 1.4.0`）；另 `styles.css:1032` 保留 1 条 CSS `text-decoration` 兼容性提示（非 ESLint 检查项）。禁止重新引入 `DOMParser`、`importNode`、原生 `createElement` 或未公开 Obsidian 配置 API（如 `getConfig` / `setConfig` / `mobileToolbarCommands`）。
3. **默认真机测试**：代码改动部署后，默认使用 `tools/obs-debug/cli.mjs`（CLI 直接执行 `launch` / `run --all` / `stop`，自动以独立调试分身 + 纯内存 `official-default` 覆盖层隔离执行且零写盘；Desktop 间接模式经 `gemini-console` 的 `obs_launch` / `obs_reload` / `obs_run` / `obs_eval` / `obs_shot` / `obs_cmd` 调用，本地 CDP、不抢鼠标、仅限 `TestObsidian`）完成插件热重载与对应功能的真机实测（编辑器改动须跑冒烟/回归剧本并确认不破坏原生输入、缩进、撤销栈与 IME），确认控制台零报错。
4. 仓库与测试仓库均不残留临时笔记、日志、截图或备份文件；行为变化已同步更新 `PLAN/` 与相关文档。

## 5. 版本管理与提交规范

- **双轨版本管理（类 Android `versionName` + `versionCode`）**：
  - **发布版本（`version`）**：`manifest.json`、`package.json`、`package-lock.json`（根与 `packages[""]`）与 `versions.json` 中的语义化版本（当前值以 `manifest.json` 为准），**绝不自动更新**，仅在明确要求发版时手动/显式升级并按 [RELEASE.md](RELEASE.md) 发布无前缀 Tag。
  - **内部版本号（`BUILD_TAG`）**：位于 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG`（显示于「设置 → 关于 → 当前版本」旁括号内，当前值以源码常量与 `git log` 最新流水号为准），**仅在涉及插件改动时于提交前自动 +1 迭代**（沿 `git log` 最新流水号递增）；仅修改计划、文档或 `tools/`、`scripts/` 等非插件内容时不递增。
- **发版安全流程（防掉索引）**：
  1. 发版前先在 `community.obsidian.md` 开发者后台对 `main` 执行 `Review branch` 预发布扫描，确认依赖检查 `Pass` 且无新增告警。
  2. 所有 JSON 配置文件以无 BOM UTF-8 写入，校验 `manifest.json` / `package.json` / `package-lock.json` / `versions.json` 与 Tag 严格一致。
  3. 必须使用 `git push --atomic origin main <version>` 原子推送提交与标签，严禁提前推送升级后的 `manifest.json` 而缺少对应 Release（避免重复 `1.1.2` / `1.2.0` 掉出索引问题）。
  4. 等待 `.github/workflows/release.yml` 构建签章完成（注：目前 Actions 标注 Node.js 20 弃用提示，后续可单独升级 Action 版本），按 [RELEASE.md](RELEASE.md) 补全说明后，在 `community.obsidian.md` 触发 `Check for new releases`，确认 Scorecard `BUILD VERIFICATION: Pass`、`DEPENDENCIES: Pass` 且 `Review` 保持 `Satisfactory` 以上。
- **提交信息**（按改动范围四选一；`m` 为递增后的 `BUILD_TAG`，`n` 为对应 `PLAN_<nnn>.md` 的 3 位补零编号，如 `101`，`q` 为发布版本 `version`；合并多项可写 `n1,n2`；历史提交使用未补零 `pl_<n>`）：
  - 不涉及插件改动 / 仅写了计划：`pl_n：<一句话变更>`（不递增 `BUILD_TAG`）
  - 涉及插件改动：`m_pl_n：<一句话变更>`
  - 涉及插件改动 + 发布更新：`m_pl_n_q：<一句话变更>`
  - 无 PLAN：`chore：<一句话变更>`
- 不提交 `node_modules/`、临时调试日志/截图或本地环境配置。
