# PLAN 88 — 编辑器核心底座重构：公共护栏、带熔断态数学区与去负缓存 MathJax（BUG 3）

日期：2026-12-23

## 一、需求与根因

依据 [BUG/BUG_3.md](../../../BUG/BUG_3.md)，集中解决编辑器核心基础设施层（`src/editor/` 公共层、`src/editor/visual/visualMathField.ts`、`src/main.ts`）的 7 项已确认缺陷（`E-01`、`VE-07`、`E-04`、`E-06`、`E-07`、`E-02`、`E-05`）。根因收敛为 4 处公共契约缺失：

1. **CM6 刷新失效判定分散且遗漏状态源（`E-01`、`VE-07`）**：`oddBarHighlight`、`rainbowBrackets`、`inlineMathPreview`/`inlineMathPreviewState`、`visualMathField` 各自拼装刷新条件，集体漏检 `syntaxTree(startState) !== syntaxTree(state)`（超长文档后台增量解析完成时不刷新）；`visualMathField` 同时漏检 `readOnly` facet 动态变化（切只读时可视化 Widget 滞留）。
2. **有损返回类型混淆超限熔断与未闭合，且非数学排除守卫不完整（`E-06`、`E-07`）**：
   - `findTreeMathRegion` / `finalizeMathRegion` 在超限熔断（>200 行或 >10,000 字符）与未闭合/非数学区时均返回 `null`，且扫描窗口 `windowTo` 截断超长块时误判为 `isClosed: false`，导致已闭合超限 `$$...$$` 块在 `$$|` 退格被整对删除 `$$`；
   - `isInCodeOrFrontmatter` 未排除 Obsidian 注释 `%%...%%`（`"comment"`），且当 `pos > syntaxTree(state).length`（未解析尾部）时回退为 `Document` 导致空美元对误判。
3. **MathJax LRU 负缓存锁死（`E-04`）**：`mathJaxCacheCore.ts` 将 `<mjx-merror>` 错误节点同等写入 512 容量 LRU 缓存且无失效机制，自定义宏或按需 TeX 扩展加载后永久停留在旧错误态。
4. **插件异步生命周期缺卸载守卫 + 视图刷新过滤狭隘（`E-02`、`E-05`）**：`onload()` 在 `await` 后缺少卸载标志检查；`onSpecialSettingsChanged` 仅遍历 `instanceof MarkdownView`，遗漏 Canvas 等非 `MarkdownView` 嵌入式 CM6 视图。

## 二、目标语义与方案

1. **沉淀编辑器公共护栏与活视图注册表（`src/editor/editorRefresh.ts`）**：
   - 新增 `didSyntaxTreeChange(startState, state): boolean` 统一判断 `syntaxTree(startState) !== syntaxTree(state)`；
   - 预埋 `isImeComposingEvent(event, view?, proxyComposing?): boolean` 作为全仓唯一 IME 合成态判定真源（供 `BUG_5` / `BUG_8` 直接复用）；
   - 新增 `createLiveEditorViewRegistry()`：通过轻量 `ViewPlugin` 维护存活的 CM6 `EditorView` 集合（自然涵盖 `MarkdownView`、Canvas 卡片、弹窗等所有视图），提供 `dispatchEffects(effects)`（自动剔除脱离 DOM 的视图）与 `clear()`；
   - `oddBarHighlight`、`rainbowBrackets`、`inlineMathPreview` / `inlineMathPreviewState`、`visualMathField` 全部接入 `didSyntaxTreeChange`，`visualMathField` 同步校验 `tr.startState.readOnly !== tr.state.readOnly`。
2. **判别联合扫描态 + 统一非数学区排除守卫（`src/editor/mathRegionScan.ts`、`src/editor/mathRegion.ts`）**：
   - 新增 `MathRegionScanResult = { status: "found", region } | { status: "fuse-exceeded" } | { status: "none" }` 与 `scanTreeMathRegion(state, pos)`，精确识别显式超限与扫描窗口截断（`!sawEndAfterPos && !abortedAfterPos && windowTo < doc.length` 或向前回扫被 `windowFrom > 0` 截断）；`findTreeMathRegion` 作为薄包装保留；
   - `findEmptyMathBlockDeleteSpan` 在 `$$|` 分支改用 `scanTreeMathRegion`，遇 `"fuse-exceeded"` 明确返回 `null` 放行原生单字符退格；
   - 删除旧 `isInCodeOrFrontmatter`，替换为 `isExcludedMarkdownRegion(state, pos)`（覆盖 `"code"`、`"frontmatter"`、`"comment"` 及 `pos > syntaxTree(state).length` 未解析区），全仓消费方同步切换无残留。
3. **MathJax 缓存零负缓存原则（`src/editor/mathJaxCacheCore.ts`）**：
   - `getOrRenderTexEntry` 检测到 `entry.hasError === true` 时直接返回瞬态渲染结果，**不写入 `texDomCache` LRU、不加入 `pendingFlushEntries`**，避免污染缓存与驱逐有效条目。
4. **异步卸载守卫 + 活视图广播（`src/main.ts`）**：
   - `StructLatexPlugin` 维护 `private unloaded = false`，`onunload()` 置位并清空 `liveViews`，`onload()` 在每个 `await` 后及 `onLanguageUpdated()` 入口校验 `if (this.unloaded) return`；
   - `setupEditorExtensions()` 注册 `this.liveViews.extension`，`onSpecialSettingsChanged()` 直接调用 `this.liveViews.dispatchEffects(effects)`，移除 `MarkdownView` 过滤。

## 三、文件清单

- **新增**：
  - `PLAN/PLAN_001~100/PLAN_081~090/PLAN_088.md`
  - `tests/editor/editorCoreGuards.test.ts`（覆盖 `E-01`、`VE-07`、`E-02`、`E-04`、`E-05`、`E-06`、`E-07` 与 `isImeComposingEvent`）
- **修改（核心实现）**：
  - `src/editor/editorRefresh.ts`
  - `src/editor/mathRegionScan.ts`
  - `src/editor/mathRegion.ts`
  - `src/editor/mathJaxCacheCore.ts`
  - `src/editor/oddBarHighlight.ts`
  - `src/editor/rainbowBrackets.ts`
  - `src/editor/inlineMathPreview.ts`
  - `src/editor/inlineMathPreviewState.ts`
  - `src/editor/visual/visualMathField.ts`
  - `src/main.ts`
- **修改（`isExcludedMarkdownRegion` 消费方机械同步与版本递增）**：
  - `src/editor/autoDelim.ts`
  - `src/editor/mathTriggerRunner.ts`
  - `src/editor/smartInput.ts`
  - `src/editor/visual/visualRegionLocator.ts`
  - `src/settings/settingAboutAndSpecial.ts`（`BUILD_TAG` `172` → `173`）
- **修改（测试）**：
  - `tests/editor/mathJaxCacheAndPreview.test.ts`（同步 `syntaxTreeChanged` 必选字段与零负缓存 LRU 测试语义）

## 四、验证方式

1. **静态核查**：全仓搜索 `isInCodeOrFrontmatter` 确认零残留。
2. **自动化单测**：
   - 模拟仅更新 `syntaxTree` 的事务（`docChanged === false`），验证 `didSyntaxTreeChange`、`inlineMathPreviewState` 与 `visualMathField` 触发刷新；验证 `readOnly` 动态切换退出可视化态；
   - 验证 `mathJaxCacheCore` 首次产出 `<mjx-merror>` 不污染 LRU，二次正常渲染立即成功并命中缓存；
   - 验证超限（>200 行或 >10,000 字符）已闭合 `$$...$$` 在 `$$|` 退格返回 `null`；验证 `%% $$ %%`、`%% $$$$ %%` 与 `pos > syntaxTree(state).length` 未解析区不触发空数学对回退；
   - 验证 `createLiveEditorViewRegistry` 广播多视图与剔除断开视图，以及异步 `onload()` 在 `onunload()` 后提前中止；
   - 验证 `isImeComposingEvent` 覆盖全部 5 路信号。
3. **全链路门禁**：`node tools/gemini-console/call.mjs verify deploy=true` 确保 `typecheck` / `test` / `lint`（零新增告警）/ `build` / `deploy_pc` 全绿。
4. **真机 CDP 验证**：通过 `obs_reload`、`obs_run`、`obs_cmd` / `obs_eval` 在 `TestObsidian` 实测超长文档跳转末尾自动刷新、`%% $$ %%` 不误触发数学输入与退格，确认控制台零报错并执行 `obs_clean`。

## 五、回退方案

本次重构局限于本地编辑器层源码与单测，无外部依赖或数据迁移；若验证阶段发现异常，可直接 `git revert <commit>`（或未提交前 `git checkout -- src/ tests/`）无损回退至 `75066c1`。
