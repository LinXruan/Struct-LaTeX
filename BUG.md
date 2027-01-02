# BUG 清单（`pl_107` ～ `pl_113`，两轮审计汇总）

- 审计基线：`HEAD = d8373c0`（`198_pl_113`），覆盖提交 `d9402b5`（`pl_107`）～ `d8373c0`（`pl_113`）及其跨提交交互
- 审计方法：
  - **第一轮（初审）**：8 路并行只读审查（7 个单提交 + 1 个跨提交集成），产出 `BUG-01`～`BUG-65`
  - **第二轮（对抗复核 + 盲区深挖）**：7 路独立只读对抗审查，逐条复核并尝试证伪 `BUG-01`～`BUG-65`（**0 误报**，修正 12 处根因/触发/修复/行号细节，扩大 `BUG-14`、`BUG-34` 影响面），并新挖出 `BUG-66`～`BUG-102`（**+37 项：21 中 / 16 低**）
- 审计日期：2027-01-01
- 汇总统计：**共 102 项（严重 1 / 高 14 / 中 43 / 低 44）**，除特别标注外，下列条目在 `d8373c0` 均仍存在。

---

## 一、总览表

| 范围 | Commit | 严重 | 高 | 中 | 低 | 小计 |
| --- | --- | :---: | :---: | :---: | :---: | :---: |
| `pl_107` 控制词-字母词法边界防粘连 | `d9402b5` | 0 | 0 | 6 | 3 | 9 |
| `pl_108` 真机测试双层隔离与工具链 | `0dd3a9a` | **1** | 3 | 9 | 15 | 28 |
| `pl_109` 行内公式实时渲染弹窗重构 | `a820431` | 0 | 3 | 7 | 5 | 15 |
| `pl_110` 智能输入多光标跳转点与会话层 | `cf471df` | 0 | 1 | 5 | 6 | 12 |
| `pl_111` 源码预览光标与严格选区提示 | `304956d` | 0 | 1 | 7 | 7 | 15 |
| `pl_112` 嵌套编辑器宿主与表格兼容 | `6c9f146` | 0 | 1 | 3 | 3 | 7 |
| `pl_113` 源码预览鼠标点击与拖拽选区 | `d8373c0` | 0 | 3 | 6 | 5 | 14 |
| 跨提交集成（`pl_112 × 109/111`） | 交叉面 | 0 | 2 | 0 | 0 | 2 |
| **合计（去重）** | — | **1** | **14** | **43** | **44** | **102** |

> 合并说明：`pl_111 × pl_113` 竞态归入 `BUG-09`；`pl_109 × pl_112` 表格行内弹窗适配归入 `BUG-11`；`pl_111 × pl_112` 块预览漏听 effect 与 `querySelector` 越界归入 `BUG-12`；`pl_110 × smartJump` 提前派发清理事务归入 `BUG-30`；`pl_112` 表格横滚监听归入 `BUG-35`；`pl_110 × pl_113` 同位置点击未清 tabstop 归入 `BUG-65`。

---

## 二、第二轮对抗复核变更摘要

- **0 条误报（`FALSE_POSITIVE`）**：第一轮 65 条均存在真实代码依据。
- **影响面扩大（2）**：
  - `BUG-14`：`VisualHandleController` 漏传 `onDragStateChanged`，不仅非拖拽分支锁死，**连普通单击也无法复位 `VisualSelectionOverlay.dragging`**。
  - `BUG-34`（联动新增 `BUG-77`）：末行 `\hline`/`\hdashline` 不仅词内返回 `null`，其边界也返回 `null`，尾随空白/换行/注释会将光标**瞬移至环境起点**并让 `Shift+Click` 静默全选整个环境。
- **核心修正（10）**：
  - `BUG-15`：场景 2 并非「持续 60fps 反向振荡」（`(anchor, head)` 未变会直接 `return`），而是跨入宽对象单次右回弹 + 边缘拖选**同向双倍加速失控滚动（单帧最高 ~38px）**。
  - `BUG-16`：「叠加切入反斜杠命令内部检测」是**强制项**（否则破坏 `rx-chain-leftrightarrow` 类 `scope: "any"` 规则）。
  - `BUG-17`：**禁止**对单字母 `isPaste = false` 盲目补前导空格（会拆坏 `\a`+`l`）。
  - `BUG-18`：原复现 `$\text{\sum|x$` 光标不可达，修正为 `$\text{\sum|+x$`；并发现 `isPosInTextOrRawSlot` 还有另外 2 处同源漏点（`prepareCommittedText`、`tryExitInlineMathOnDollar`）。
  - `BUG-19`：补充高频路径——开启 `smartBackspace` 但改绑快捷键后按普通 `Backspace`。
  - `BUG-20`：队列内二次拦截时须同步回滚 `save()`/`commitPayload()` 的乐观内存写入。
  - `BUG-22`：`RuleStore.mutate()` 仅在 `id` 不在持久化 `this.rules` 时静默吞掉；`id` 重合时会**抛异常**（且导致未捕获 rejection）。
  - `BUG-28`：纠正“从 `$a$` 拖到 `$b$` 反向隐藏”的错误描述（反向仍弹 `$a$`；真正不对称是正文→公式显示 vs 公式→正文隐藏），聚焦 `!region.isClosed` `Ctrl+A` 误弹漏洞。
  - `BUG-43`：`official-en` 未设置 `settings.language = "en"`，只改 `onProfileChanged()` 无效（且绝不能调会写盘的 `syncRulesForLocale()`）。
  - `BUG-53`：**默认配置下不复现**（默认启用 `js-cmd-space` 会拦住 `y`），仅在关闭 `js-cmd-space` 等边界发生。
  - `BUG-55`：切勿按 `regionMoved` 归零 `scrollLeft`（编辑同一公式也会变 `contentTo`），须按 `prev.contentFrom !== next.contentFrom`。
  - `BUG-61`：仅整个 `.table-cell-wrapper` 子树脱离不会降级；仅 `view.dom` 本身脱离表格祖先时才会误降级 `true → false`。

---

## 三、严重（1）

### `BUG-01` [严重] `saveSettings()` 异步队列竞态 + 原地覆写活引用，可将官方覆盖层误落盘真实 `data.json`
- **来源**：`pl_108`（`0dd3a9a`）｜**二轮**：`CONFIRMED`
- **位置**：`src/main.ts:342-345`、`src/settings/ephemeralProfile.ts:145,162,170`
- **触发场景与复现**：因 `enqueueSave` 基于 `tail.then(task)` 恒异步微任务，无需前置慢写盘——同步执行 `saveSettings(); applyEphemeralProfile({ base: "official" });`（或 `patchEphemeralSettings(...)`），队列回调执行时将序列化已被 `Object.assign(this.host.settings, nextSettings)` 原地覆写的活对象。
- **影响**：官方默认模板/测试 patch 被写入用户真实 `data.json`，击穿 `PLAN_108`「硬盘零触碰」不变量。
- **修复方向**：入队前先快照 `{ ...this.settings }`，并在 `enqueueSave` 回调执行前二次校验 `if (this.unloaded || this.ephemeralProfile?.isActive()) return;`。

---

## 四、高危（14）

### `BUG-02` [高] `connectObsidianCdp()` 跳过/回退目标校验，`stop`/`launch --restart` 缺 PID 身份核验
- **来源**：`pl_108`（`0dd3a9a`）｜**二轮**：`CONFIRMED`
- **位置**：`tools/obs-debug/cdp.mjs:264-268,270,289-291,343-388,403,425-432`
- **复现与根因**：仅 1 窗口时跳过 `isAllowedVaultPath`；多窗口未命中回退 `candidates[0]`；`stopObsidianDebug` 直接 `window.close()` 且不带 `buildVaultGuardSnippet`，PID 复用时还会对无关 PID 执行 `taskkill /T /F`。
- **修复方向**：指定 `allowedVaultPath` 时删除 `fallbackTarget` 且单窗口同样校验；新增 `isTrackedIsolatedProcess()` 核验命令行 `--user-data-dir=<profileDir>`。

### `BUG-03` [高] `base: "current"` 未锁 `RuleStore`/`TriggerStore` 写盘防线，且会静默解除既有规则写锁
- **来源**：`pl_108`（`0dd3a9a`）｜**二轮**：`CONFIRMED`
- **位置**：`src/settings/ephemeralProfile.ts:117-130,154-158`、`src/settings/ruleStore.ts:220,246,296`、`src/settings/triggerStore.ts:172`、`tools/obs-debug/probes.mjs:452-454`
- **复现与根因**：`settings --set`、`vault-current`+`settingsPatch` 或从 `official` 切到 `base: "current"` 会传入 `null` 清空两个 store 的 `ephemeral` 锁；此时切换语言或保存设置会直接改写 `rules*.json` / `trigger.json`。
- **修复方向**：拆分「写锁开关」与「替换规则内容」，或在 `base: "current"` 激活态下克隆当前持久化规则作为只读锁定快照。

### `BUG-04` [高] `captureObsidianWindowHandlesWin32()` 失败静默返回 `[]`，误将用户全部 Obsidian 窗口置底
- **来源**：`pl_108`（`0dd3a9a`）｜**二轮**：`CONFIRMED`
- **位置**：`tools/obs-debug/cdp.mjs:54-88,457,500`
- **复现与根因**：PowerShell 超时（3s）或出错返回 `[]` 导致 `$ignore = @()` 压底全部 `Obsidian` 窗口；启动等待期（最长 25s）内用户新开的窗口亦不在快照中且会被 `prevHwnd` 抢回焦点；`MainWindowHandle` 也不涵盖 popout 副窗口。
- **修复方向**：采集失败返回 `null` 并跳过置底；改为按 `child.pid`（及其子进程 PID 集合）过滤窗口句柄。

### `BUG-05` [高] `above`+`occupyLine` 在视口底部进入公式时编辑行被推离视口，`positioned()` 不触发且撑高滞留
- **来源**：`pl_109`（`a820431`）｜**二轮**：`CONFIRMED`（精确 CM6 行号修正）
- **位置**：`src/editor/inlineMathPreviewView.ts:157-286`、`src/editor/inlineMathPreview.ts:116`（CM6：`node_modules/@codemirror/view/dist/index.js:10531-10536,10586-10587`）
- **复现与根因**：写入 `RESERVE_CSS_VAR` 后行首被推离 `visible.bottom`，CM6 `tooltipPlugin.writeMeasure` 直接 `dom.style.top = Outside; continue;` 并跳过 `tView.positioned()`；滚出视口（`OFFSCREEN_RECT`）时亦不清撑高。（注：原本已滚到文档最底端时 CM6 滚动锚会拉回，但仍会触发 `MANUAL_SCROLL_TOLERANCE_PX` 跳过补偿记账；离开公式调 `destroy()` 会清除。）
- **修复方向**：写入撑高变量前/同帧内完成补偿；公式离开视口时同步挂起/清零撑高装饰与 CSS 变量。

### `BUG-06` [高] `switchedFormula` 无条件清零 `above` 补偿状态，导致 `scrollTop` 泄漏与视口跳变
- **来源**：`pl_109`（`a820431`）｜**二轮**：`CONFIRMED`
- **位置**：`src/editor/inlineMathPreviewView.ts:261-315,369-379`、`src/editor/inlineMathPreview.ts:97-102`
- **复现与根因**：复用同一 `TooltipView` 时直接清零 `appliedAboveCompensation`/`lastCompensatedScrollTop`/`pendingAboveShift`，未回收旧补偿也未同步 `appliedReservePx`，且仅凭 `lastBlockFrom !== target.blockFrom` 判切换。高切矮永久泄漏 60px 补偿；等高公式切换后净跳 60px 主要在退出目标公式时发生（若 A 在 B 下方还会先压 B 再退跳）；前部文档编辑误触发重置。
- **修复方向**：以 `view.dom` 上已施加总 strut 状态和相对视口真实位移作为守恒账本，按净差值回收/重算。

### `BUG-07` [高] `above` 滚动补偿记录未经浏览器钳制的 `comp.nextApplied`，文档底部退出/缩小反向过冲
- **来源**：`pl_109`（`a820431`）｜**二轮**：`CONFIRMED`
- **位置**：`src/editor/inlineMathPreviewView.ts:252-254,301-308`
- **复现与根因**：文档底部写入 `scrollTop=540` 被浏览器钳制至 `510`，却存下 `comp.nextApplied=40`；公式内缩小或退出时执行 `510 - 40 = 470`（而非 `500`）向上过冲。
- **修复方向**：写入后读回 `actualDelta = scrollDOM.scrollTop - measured.scrollTop`，按实际增量维护 `appliedAboveCompensation`（`revert` 同理）。

### `BUG-08` [高] 嵌套合并把已越过的前向跳点翻转为逆序回跳，并遗留重复站点
- **来源**：`pl_110`（`cf471df`）｜**二轮**：`CONFIRMED`
- **位置**：`src/editor/tabstopField.ts:79-102`（核心行 `91-94,100`）
- **复现与根因**：`msu`（`\sum_{$0=${1}}^{${2}}${3}`）展开后 `ArrowRight`/`rightMulti` 跳过 `${1}` 进入 `^{|}` 再输 `mfr`，`stops` 变为 `[{19,true},{20,true},{8,false},{20,true},{21,true}]`；第 3 次 `Tab` 倒拽回 `=` 后 `pos 8`。合并前未按事务前光标裁剪已越过的前向站，`i === 0` 篡改 `expectForward: stop.pos > innerLast.pos`，且仅对 `i === 0` 去重留下重复 `20`。
- **修复方向**：合并前按事务前光标剔除已越过的前向站；保留 `outerTail` 原有 `expectForward`，拼接边界连续重复 `pos` 去重。

### `BUG-09` [高] 切换新渲染键/标注失败回退时未同步清除 `annotatedActive`/`geom`/`renderedTex`/`renderedDisplay`
- **来源**：`pl_111`（`304956d`）× `pl_113`（`d8373c0`）｜**二轮**：`CONFIRMED`
- **位置**：`src/editor/mathPreviewStage.ts:178-196`、`src/editor/visual/visualRenderController.ts:90-93,132-145,151,171-173`
- **复现与根因**：聚焦合法公式 A 后切至失败公式 B（如 `\tag{1}`）、`!isMathJaxLoaded()` 或 `!root.isConnected` 分支，`MathPreviewStage.sync()` 发起渲染前未置 `annotatedActive = false` 或清旧覆层（第 186-188 行还会把 `<mjx-merror>` 误计 `this.rendered = true`）；`VisualRenderController.render()` 错误提前 `return` 前未清 `geom`/`renderedTex`/`renderedDisplay`/`hasSettledOnce`（其中未清 `renderedTex` 还影响 `VisualWidgetSession.hasSameRender`）。
- **修复方向**：发起新渲染前立即重置 `annotatedActive = false` 并清覆层（同步成功当场恢复）；`VisualRenderController.render()` 错误 `return` 前同步清零全部状态字段。

### `BUG-10` [高] 表格内 `$$...$$` 左右退出插入真实 `\n`，造成 `<br>` 或撕裂源码/引用块表格行
- **来源**：`pl_112`（`6c9f146`）｜**二轮**：`CONFIRMED`（补充引用块 GFM 表格）
- **位置**：`src/editor/smartJump.ts:50-77,97-131`（调用链：`smartJump.ts:207-210,298-300`、`src/editor/visual/visualNavigation.ts:154-160`）
- **复现与根因**：Live Preview 单元格 `$$y^2$$` / `text $$y^2$$`、GFM 表格行 `| $$y^2$$ |` 及引用块内 GFM 表格 `> | $$y^2$$ |` 左右退出均插入 `"\n"`（或 `"\n> "`），因 `resolveMathBlockLeftExit` / `resolveMathBlockExit` 未接入 `isPosInMarkdownTable`。（对比：`smartInput`、`mathNormalization`、`visualEditSession` 均已安全接入。）
- **修复方向**：命中 `isPosInMarkdownTable` 时禁止插入 `\n`，改为沿行内单行退出语义移动或仅补 `" "`。

### `BUG-11` [高] 行内预览弹窗未适配表格嵌套 CM6 宿主（视口退化、占行失效、横滚漂移与裁切）
- **来源**：`pl_109 × pl_112`｜**二轮**：`CONFIRMED`（补充：单测 `inlineMathPreviewState.test.ts:346` mock 了宽 `fallbackClampBounds` 掩盖了缺陷）
- **位置**：`src/editor/inlineMathPreviewState.ts:325-359`、`src/editor/inlineMathPreviewView.ts:75-100,179-198,218-219,252-254,264,304-306`、`src/editor/inlineMathPreview.ts:103-118`
- **复现与根因**：直接读写单格窄小且 `overflow-y: hidden` 的 `cellView.scrollDOM` 做钳制与 `above` 补偿、无 `.cm-table-widget` 横滚监听；CM6 在 iOS 或含 `transform` 祖先下切 `position: absolute`（`index.js:10350,10384,10474-10525`）挂入 `cellView.dom` 会被单元格裁切。
- **修复方向**：复用 `editorHostContext` 取外层 `.cm-scroller`（表格内降级非占行浮动），绑定 `.cm-table-widget` 横滚重定位；移动端评估配置 `tooltips({ parent })`。

### `BUG-12` [高] `blockPreviewField` 初始早于 `ViewPlugin` 且漏听 `setTableCellEditorEffect`，且 `syncHostState` `querySelector` 缺所有权校验
- **来源**：`pl_111 × pl_112`｜**二轮**：`CONFIRMED`（行号修正：`querySelector` 在 `349` 行）
- **位置**：`src/editor/blockMathPreview.ts:244-286,349-360`、`src/editor/editorHostContext.ts:154-237`
- **复现与根因**：CM6 `new ViewState` 先执行 `StateField.create` 再构造 `ViewPlugin`（`index.js:7950-7955`），初始 `isTableCellEditorState` 必为 `false`；`relevantEffect`（`275-277`）漏掉 `setTableCellEditorEffect`，初始未获焦时单元格持续滞留 `.sl-block-preview`；且 `blockMathPreview.ts:349` 的 `contentDOM.querySelector(".sl-block-preview")` 会先命中前驱表格单元格内的节点导致外层自身双渲染。
- **修复方向**：`relevantEffect` 加入 `e.is(setTableCellEditorEffect)`；`syncHostState` 使用 `isNodeOwnedByEditorDom` 过滤嵌套编辑器 DOM。

### `BUG-13` [高] `MathMouseController` 在 `dispatchCollapsed(hit)` 后缺销毁/代次守卫
- **来源**：`pl_113`（`d8373c0`）｜**二轮**：`CONFIRMED`（补充：同时波及 `VisualHandleController` 可视化挂件）
- **位置**：`src/editor/visual/mathMouseController.ts:72-76,84-140`、`src/editor/mathPreviewPointer.ts:54-58`
- **复现与根因**：`dispatchCollapsed(hit)` 同步触发 `destroy()` 或 `stopDrag()` 后，返回行 75 仍无条件执行 `startMouseDrag()`，在已销毁实例注册 `window` 捕获监听或用过期锚点重启拖拽。
- **修复方向**：新增 `destroyed` 与 `dragGeneration`（`stopDrag()`/`destroy()` 递增），在 `dispatchCollapsed` 后与 `startMouseDrag` 入口校验。

### `BUG-14` [高] `VisualHandleController` 回归：漏传 `onDragStateChanged`，连普通单击也无法复位 `dragging`
- **来源**：`pl_113`（`d8373c0`）｜**二轮**：`INACCURATE`（**影响面比初审更大**）
- **位置**：`src/editor/visual/visualHandleController.ts:49-75,141-144`、`src/editor/visual/dragSession.ts:128-134`、`src/editor/visual/visualSelectionOverlay.ts:102-105,266-267`
- **复现与根因**：对照 `git show d8373c0~1`——重构前普通单击（`hit !== null`）经 `startMouseDrag` 调用 `this.stop()` → `onDragStateChanged(false)` 可正常复位 `dragging`。`d8373c0` 在 `visualHandleController.ts:49-75` 构造 `new MathMouseController({...})` 时**漏传 `onDragStateChanged`**，且 `onMouseDownAccepted` 只调 `this.stopHandleDrag()`（`ActiveDragSession.stop()` 不调 `onEnd`），导致**普通单击、双击选词、Shift+点击、三击及未命中全路径均无法复位 `dragging`**，`syncActionPill()` 持续失效；同时遗留的 `mouseController.activeDrag` 也未被停止。
- **修复方向**：构造 `MathMouseController` 时传入 `onDragStateChanged: (d) => this.host.onDragStateChanged(d)`，并在 `onMouseDownAccepted` 中调用 `this.stop()`。

### `BUG-15` [高] `MathPreviewStage.syncOverlay()` 在指针点击/拖拽期间无条件调用 `scrollXIntoView()`，引发点击横移与同向双倍加速滚动
- **来源**：`pl_113`（`d8373c0`）｜**二轮**：`INACCURATE`（**纠偏场景 2 机制**）
- **位置**：`src/editor/mathPreviewStage.ts:368,406,409-421`、`src/editor/mathPreviewPointer.ts:135-143`、`src/editor/visual/mathMouseController.ts:72-76,174-187`
- **复现与根因**：
  1. **点击即偏移**（成立）：距左右缘 `24px` 内点击时，`dispatchCollapsed` 同步触发 `scrollXIntoView` 立即横移 `scrollLeft`（如 `14px`）。
  2. **纠偏（非持续 60fps 反向振荡）**：因 `mathPreviewPointer.ts:135-137` 在 `(anchor, head)` 未变时直接 `return`，拖入宽对象最多仅在跨入那一帧触发**单次向右回弹**；普通多词元宽公式在边缘 `20px` 区拖拽的真实问题是**同向双倍加速失控滚动**（`tick()` 滚 `3~14px` + `selectToPoint` → `scrollXIntoView` 再同向追加至多 `~24px`，单帧可达 `~38px`，且 `mathMouseController.ts:185` 的 `prevLeft` 比较在 `selectToPoint` 之前完成）。
- **修复方向**：指针点击/拖拽期间（含 `select.pointer` 重入）跳过 `syncOverlay()` 中的 `scrollXIntoView()`。

---

## 五、中危（43）

### `pl_107`（6）
- **`BUG-16` [中] 左接缝误复用 `isExcludedInCommand(rule)`，缺省 `scope: "any"` 规则漏补前导空格**（二轮修正：叠加切入命令内部检测为强制项）
  - **位置**：`src/input/ruleEngine.ts:36-38,209`、`src/input/contextBuilder.ts:188-217`
  - **复现**：用户自定义 `scope: "any"` 快捷键 `Alt+D -> "dx"` 在 `$\sin|$` 输出 `$\sindx$`（与右接缝不对称；内置 `js-math-delim` 已显式 `false`）。
  - **修复**：改为 `rule.guards?.excludeInCommand !== false` **且** `!slicesBackslashToken(ctx.before, ...)`（否则会破坏 `rx-chain-leftrightarrow` 类规则把 `$\sum\leftarrow>|x$` 拆为 `$\su m\leftrightarrow $`）。
- **`BUG-17` [中] 可视化折叠态 `commitTextInput(..., isPaste = false)` 未接入 `applyMathBoundarySpacing`**（二轮提醒：禁止对单字母盲目补空）
  - **位置**：`src/editor/visual/visualEditSession.ts:517-564`、`src/editor/visual/proxyInputProtocol.ts:15-20`
  - **复现**：`insertText`/`insertReplacementText`/`compositionend`/`blur` 提交 `"\\sum"` 或 `"dx"` 直接走 `dispatchPlainInsert` 产生 `$a+\sumx$` / `$\sindx$`。
  - **修复**：仅对非粘贴多字符/含 `\` 提交接入 `applyMathBoundarySpacing`（**绝不能**对单字母盲补，否则会拆坏 `\a`+`l`、`\sin`+`h`）。
- **`BUG-18` [中] `isPosInTextOrRawSlot` 漏检未闭合非数学槽位（`\text{`/`\href{`），波及 3 条路径**（二轮修正复现与同源漏点）
  - **位置**：`src/visual/bracelessNormalizer.ts:293`、`src/editor/visual/visualEditSession.ts:248,294-302,539-542,585`
  - **复现**：`$\text{\sum|+x$`（修正原不可达 `$\text{\sum|x$`）粘贴 `"y"` → `$\text{\sum y+x$`；`$\text{\sum+x$` 选中 `+` 替 `"y"` → `$\text{\sum yx$`；同源还影响 `prepareCommittedText`（`:248`，未闭合 `\text{a|` 粘贴 `x_1` 误规范为 `x_{1}`）与 `tryExitInlineMathOnDollar`（`:585`，误退公式）。
  - **修复**：在 `isPosInTextOrRawSlot` 或调用点补 `|| isInsideUnclosedNonMathScope(tree.source.slice(0, pos))`（注意未闭合 `\text{` 在可视化组件内按数学渲染，跳过补空后会短暂红字直至补 `}`）。
- **`BUG-19` [中] 可视化 `deleteBackwardFallback()` 无边界保护**（二轮补充改绑快捷键高频路径）
  - **位置**：`src/editor/visual/visualEditSession.ts:442-456,498-510`、`src/editor/visual/visualKeyboardController.ts:348,389-393`
  - **复现**：关闭 `smartBackspace` **或**开启但将 `smartBackspace` 快捷键改绑为非 `Backspace` 时，按普通 `Backspace` 直落 `deleteBackwardFallback()`，把 `$\sum |x$` / `$\sum+|x$` / `$$\n\sum\n|x\n$$` 删成 `\sumx`。
  - **修复**：接入 `resolveDeleteBoundarySeparator`；非空白单字符替换为 `" "`，空白本身会粘连时改为整体删或阻断删空。
- **`BUG-66` [中]（二轮新增 `NEW-107-1`）`tryDispatchTriggerDelete` 的 `unmatchedPrefix > 0 && insert.length > 0` 跳过防粘连**
  - **位置**：`src/editor/smartBackspace.ts:151-156`
  - **复现**：删除触发器 `jj` 下，在 `$\sum x$` 提交 `"\\alpha()jj"` → **`$\sum \alphax$`**；在 `$\sum$` 提交 `"a()jj"` → **`$\suma$`**。
  - **修复**：移除 `if (insert.length === 0)` 限制，复用 `applyMathBoundarySpacing` 同款左右接缝保护（前补空格时同步 `anchor += 1`）。
- **`BUG-67` [中]（二轮新增 `NEW-107-2`）`js-cmd-space` 对多字符 IME/听写/短语提交失效，且叠加规则会错位插空**
  - **位置**：`src/input/defaultJsRules.ts:114-120`、`src/editor/smartInput.ts:89-97,166-175,296`、`src/input/ruleEngine.ts:209`
  - **复现**：开启智能输入时，在 `$\sin|$` 一次提交 `"dx"` 或 `"sum"`，`splitLastCodePoint` 把 `ctx.before` 设成 `"\\sind"` 导致 `js-cmd-space` 失效输出 `$\sindx$` / `$\sinsum$`；提交 `"xdd"`（配 `dd -> dy`）错位插空输出 `$\sinx dy$`。
  - **修复**：当 `extraBefore.length > 0` 时校验原始 `before` 末尾控制词与 `extraBefore` 首字母，需要时在 `extraBefore` 前置空格并同步偏移。

### `pl_108`（9）
- **`BUG-20` [中] `RuleStore`/`TriggerStore` 异步队列未复核 `ephemeral` 且须回滚乐观内存写入**（二轮补充）
  - **位置**：`src/settings/ruleStore.ts:175,219,245-272,295`、`src/settings/triggerStore.ts:171-193`
  - **修复**：在队列回调内和写盘前二次复核 `this.ephemeral !== null`；拦截时**同时回滚** `save()`/`commitPayload()` 在入队前已乐观写入的 `this.rules`/`this.rulesByCategory`。
- **`BUG-21` [中] `onunload()` 未清覆盖层且 `saveSettings()` 未判 `this.unloaded`**（二轮补充）
  - **位置**：`src/main.ts:342-345,366-374`
  - **修复**：`onunload()` 调用静默版 `ephemeralProfile.clear()`（或在 `onSpecialSettingsChanged` 判 `if (this.unloaded) return;` 避免无谓派发 `liveViews`），`saveSettings()` 拦 `this.unloaded`。
- **`BUG-22` [中] 覆盖态下 `RuleStore`/`TriggerStore` 的 `mutate*` 与 `exportJson()` 数据源相反**（二轮修正）
  - **位置**：`src/settings/ruleStore.ts:275-284` vs `src/settings/triggerStore.ts:129-141,238-250`
  - **修正**：`RuleStore.mutate()` 仅在覆盖规则 `id` 不存在于持久化 `this.rules` 时返回 `false` 静默吞掉；当 `id` 重合时（如 `frac-slash`）会调用 `this.save(next)` **抛异常**（且调用方缺 catch 产生未捕获 rejection）；导出触发器会丢失用户配置。
  - **修复**：统一约定（建议覆盖态 `exportJson()` 基于 `getRules()` 并标注，或拒绝写操作并统一提示）并配合 `BUG-70`。
- **`BUG-23` [中] `isolated-instance.json` 未按端口区分，异常/强制路径误清状态产生孤儿进程**
  - **位置**：`tools/obs-debug/config.mjs:9-10,35-42`、`tools/obs-debug/cli.mjs:319-321`、`tools/obs-debug/cdp.mjs:101-114,382-388,403,425-432,467-476,520-523`
  - **补充**：`spawn()` 未挂 `'error'` 监听；新端口启动会覆写状态并复用同 `profileDir`。
- **`BUG-24` [中] `runScenarioObject()` 超时泄漏覆盖层、吞掉清理异常且 `vault-current` 未调 `clear`**
  - **位置**：`tools/obs-debug/scenarios.mjs:221-243,300-302,320,375-387`
  - **修复**：`ctx.profileApplied`/`settingsTouched` 提前至 `await` 之前；清理失败置 `restoreError` 与 `ok: false`；`resolved === null` 时显式调用 `clear`。
- **`BUG-68` [中]（二轮新增 `NEW-108-1`）`bridge.mjs` 的 `obs_cmd` 绕过路径白名单，且 `obs_run`/`profile` 可经 `file:` 或符号链接越界读文件**
  - **位置**：`tools/gemini-console/bridge.mjs:599-612,616-624`、`tools/obs-debug/scenarios.mjs:62-72`
  - **复现**：`obs_cmd { args: ["shot", "--out", "C:\\outside\\leak.png"] }` / `["profile", "use", "C:\\outside\\rules.json"]` / `["clean", "--all-tmp"]`，或剧本写 `"profile": "file:C:/outside/p.json"` / 符号链接越界。
  - **修复**：按子命令校验 `obs_cmd` 参数，并对 `obs_run`/`resolveProfileSpec` 补 `realpathSync()` 边界检查。
- **`BUG-69` [中]（二轮新增 `NEW-108-2`）`listObsidianPageTargets()` 回退至非 Obsidian 页面，且 `launch` 不校验既有端口仓库归属**
  - **位置**：`tools/obs-debug/cdp.mjs:218-224,400-420`
  - **复现**：`9222` 端口被非 `TestObsidian` 或 Chrome 调试页占用时，无 `--restart` 的 `launch` 静默返回 `alreadyRunning: true`，叠加 `BUG-02` 时 `stop` 可误关无关页面。
  - **修复**：`listObsidianPageTargets` 仅返 `app://obsidian.md`；`alreadyRunning` 分支同样校验目标仓库。
- **`BUG-70` [中]（二轮新增 `NEW-108-3`）设置页规则/触发器开关、删除、拖拽排序缺异常捕获与回滚**
  - **位置**：`src/settings/ruleRowRenderer.ts:176,196`、`src/settings/triggerRowRenderer.ts:164,181`、`src/settings/ruleDragSort.ts:271-278`
  - **复现**：覆盖态或写盘失败时，开关与删除产生未捕获 rejection；`discardAndDelete` 提前锁死 `discarded = true` 令行留在 DOM 永久失活；`ruleDragSort` 在 `onReorder` 之前已永久移动 DOM。
  - **修复**：统一补 `try/catch` + `Notice` + 状态/DOM 回滚，成功后再置 `discarded = true`。
- **`BUG-71` [中]（二轮新增 `NEW-108-4`）`probeHealth()` 的 `artifact.inSync` 仅比字节大小，等长改动假阳性放行**
  - **位置**：`tools/obs-debug/probes.mjs:97-109`、`tools/gemini-console/bridge.mjs:828-832`
  - **复现**：改动 `BUILD_TAG` `"193"`→`"194"` 或 `"above"`→`"below"` 仅构建未部署，`obs_status`/`health` 误报 `inSync: true`。
  - **修复**：比对 SHA-256 哈希。

### `pl_109`（7）
- **`BUG-25` [中] 水平钳制离屏不隐藏、`clampFlushLeft` 缺左界钳制、`100vw` `max-width` 窄分栏溢出**（二轮补充：最右分栏会被 `windowSpace` 钳成向左溢入邻栏）
  - **位置**：`src/editor/inlineMathPreviewState.ts:135-152,163-226`、`styles.css:24`
- **`BUG-26` [中] `fallback`/未就绪异步切换窗口内未重置 `is-measuring`（含 `<mjx-merror>` 残留尺寸）**
  - **位置**：`src/editor/inlineMathPreviewView.ts:159,228,368-417`、`src/editor/mathPreviewStage.ts:154-156,171-202,276-308`
- **`BUG-27` [中] 未接入 `isVimCommandModeState` / `setVimModeEffect` / `view.composing`**
  - **位置**：`src/editor/inlineMathPreview.ts:123-165`、`src/editor/inlineMathPreviewState.ts:84-104,330-359`
- **`BUG-28` [中] `resolveInlineRegionForSelection` 的 `direct` 分支未排除 `!region.isClosed` 全选及跨公式定界符**（二轮纠偏：保留现有单测「正文→公式」持续显示语义）
  - **位置**：`src/editor/inlineMathPreviewState.ts:303-322`、`tests/editor/inlineMathPreviewState.test.ts:234-240`
- **`BUG-72` [中]（二轮新增 `NEW-109-1`）悬浮模式复用 `TooltipView` 触发 CM6 `knownHeight` 永久毒化，矮公式被拉成巨型空白框**
  - **位置**：`src/editor/inlineMathPreview.ts:97-102`、`src/editor/inlineMathPreviewView.ts:128`（CM6：`index.js:10356,10540,10553-10563`）
  - **复现**：悬浮模式下看过一次 `120px` 高公式被压至 `60px` 后，CM6 将 `120` 永久写入 `knownHeight.set(tView, 120)`；切到 `$x$`（`24px`）且位于 `spaceVert = 80~100px` 区域时，被强行拉伸成 `100px` 巨型空白框并在 `above` 模式下大幅飘离公式行。
  - **修复**：设为 `this.resize = false`，自行按可用竖向空间设 `max-height` + `overflow-y: auto`。
- **`BUG-73` [中]（二轮新增 `NEW-109-2`）未配置 `tooltips({ tooltipSpace })` 与 `visualViewport` 监听，移动端软键盘遮挡悬浮窗**
  - **位置**：`src/editor/inlineMathPreview.ts`（CM6：`index.js:10342-10345,10386`；可复用 `src/editor/visual/selectionGeometry.ts:276-292` 的 `getVisibleViewportRect`）
  - **修复**：经 `tooltipSpace` 接入 `getVisibleViewportRect`，并在 `visualViewport` 的 `resize`/`scroll` 上节流调用 `repositionTooltips(view)`。
- **`BUG-74` [中]（二轮新增 `NEW-109-3`）Canvas `transform: scale(S)` 宿主下混用视口 px 与本地 CSS px，撑高与补偿失真**
  - **位置**：`src/editor/inlineMathPreviewView.ts:86-87,212-216,243-252,268`
  - **复现**：缩放 `50%` 时撑高少一半遮挡正文，缩放 `200%` 时撑高翻倍（`absolute` 态可达 `S²`），`padLeft`/`padRight` 与 `scrollTop` 补偿亦偏差 `S`/`1/S`。
  - **修复**：按 `measureElementScale` 的 `{ scaleX, scaleY }` 归一化后再写入 `RESERVE_CSS_VAR`/`scrollTop` 及参与 `DOMRect` 运算。

### `pl_110`（5）
- **`BUG-29` [中] 包围盒 `-1/+1` 扩张映射吞并边界外紧贴输入的新模板**（二轮补充：`scopeFrom` 左边界完全对称）
  - **位置**：`src/editor/tabstopField.ts:85-102,141-142`
- **`BUG-30` [中] `tryDispatchTriggerJump` 回退跳转未确认成功前提前独立派发 `clearTabstopsEffect`**
  - **位置**：`src/editor/smartJump.ts:236-261,293,306,319`
- **`BUG-31` [中] VisualMath 下 `raw` 槽位跳点被最近邻吸附静默跳过或错位**（二轮核实：`\textcolor`/`\href`/`\label` 受影响、`\operatorname` 不受影响；`tryResolveTabstopAfterTrigger:299` 同受影响）
  - **位置**：`src/editor/tabstopField.ts:192-209,299`、`src/visual/caretModel.ts:152`
- **`BUG-75` [中]（二轮新增 `NEW-110-1`）单事务覆盖整个 `[scopeFrom, scopeTo]` 时边界跳点逃逸 `MapMode.TrackDel` 成为幽灵会话**
  - **位置**：`src/editor/tabstopField.ts:65-77,140-149`（CM6：`node_modules/@codemirror/state/dist/index.js:747`）
  - **复现**：单步无 `setTabstopsEffect` 事务整体替换 `[1,12)` 或 `[0,4)` 时，`TrackDel` 严格不等式保留了边界上的 `12`/`4`/左边界逆序站，用户按 `Tab` 会跳进新文本。
  - **修复**：若存在单条 change 覆盖 `fromA <= prev.scopeFrom && toA >= prev.scopeTo` 且无新 `setTabstopsEffect`，直接置 `current = null`。
- **`BUG-76` [中]（二轮新增 `NEW-110-2`）正文多跳点模板内点击被动可视化数学组件或其 `</>` 按钮未清空 `tabstopField`**
  - **位置**：`src/editor/visual/visualBoundaryEntry.ts:106-111`、`src/editor/visual/visualPendingClick.ts:104-112`、`src/editor/visual/visualMathRuntime.ts:154-160`
  - **复现**：正文展开 `"$x$（）"`（`${1}` 在括号内）后点击 `$x$` 进可视化编辑，再按 `Tab` 期望跳出公式却被拽至外部 `（|）`。
  - **修复**：点击触发的进入路径与 `enterSourceMode` 补 `clearTabstopsEffect.of(null)`（区分键盘箭头进入）。

### `pl_111`（7）
- **`BUG-32` [中] `\tag{1}` 等标注失败回退时先插 `<mjx-merror>` 再 `rAF` 回退，闪烁至少 1 帧红错**
  - **位置**：`src/editor/visual/visualRenderController.ts:132-140`、`src/editor/mathPreviewStage.ts:186-188,274-319`
- **`BUG-33` [中] 不可见修饰符/`\color` raw/`%` 注释并入相邻 stop，「严格隐藏」仍显实心光标**（二轮补充：`\text{a \color{r|ed} b}`、`\frac{\color{r|ed}}{b}`、`\left( \middle| |\right)` 同命中）
  - **位置**：`src/visual/sourcePreviewModel.ts:81-85`、`src/visual/caretModel.ts:99-107,123,136,192,201-204,229-231,254-255`
- **`BUG-34` [中] 矩阵/表格末行 `\hline`/`\hdashline` 在 `dim-boundary` 下词内及两侧边界均返回 `null`**（二轮升级：见 `BUG-77`）
  - **位置**：`src/visual/sourcePreviewModel.ts:27,87-91`、`src/visual/caretModel.ts:250-253`、`src/visual/visualTreeModel.ts:196-200`
- **`BUG-77` [中]（二轮新增 `NEW-111-1`）末行 `\hline`/`\hdashline` 后的空白/换行/注释把光标瞬移至环境起点，连带 `Shift+Click` 误选整个环境**
  - **位置**：`src/visual/sourcePreviewModel.ts:36-44,87-91`、`src/visual/sourcePreviewSelection.ts:75-78`、`src/visual/caretModel.ts:253`
  - **复现**：`\begin{array}{c} a \\ \hline  | \end{array}` 返回 `{ offset: 0, approx: true }`；此处 `Shift+Click` 至末尾直接全选 `{ from: 0, to: 42 }`。
  - **修复**：在 `resolveEnclosingBoundaryOffset` 中识别末行 `isTrailingTableRule` 全区（含 `\hline` 边界及尾随空白/注释），回退至前一 `\\` 的 `coreFrom` 或父环境 `obj.coreTo`（同步消除 `BUG-34`）。
- **`BUG-78` [中]（二轮新增 `NEW-111-2`）`blockMathPreview` 无原生 `.math-block` 异步替换监听，Obsidian 非事务重建后双渲染**
  - **位置**：`src/editor/blockMathPreview.ts:292-384`
  - **修复**：对 `view.contentDOM` 挂轻量 `MutationObserver`，当 `suppressedEl` 脱离或新增兄弟节点时节流重调 `syncHostState()`，`destroy()` 断开。
- **`BUG-79` [中]（二轮新增 `NEW-111-3`）`\tag*{...}` 缺 `COMMAND_SIGNATURES` 条目被拆成 3 个 `\class`，标注渲染必报参数缺失**
  - **位置**：`src/parser/commandTable.ts:55-136`、`src/visual/renderTexBuilder.ts:182-197,229-237`、`src/visual/bracelessNormalizer.ts:38-55`
  - **复现**：`x=1 \tag*{*}` 输出 `\class{...}{\tag}\class{...}{*}\class{...}{{\class{...}{*}}}`。
  - **修复**：登记 `\tag`（`allowStar: true`）签名，并避免把 `\tag`/`\tag*` 包入 `\class{...}{...}`。
- **`BUG-80` [中]（二轮新增 `NEW-111-4`）源码预览零防抖全量重排 + 同帧 2～3 次 `measureGeometryNow` + 未闭合公式双倍失败 `renderMath`**
  - **位置**：`src/editor/mathPreviewStage.ts:178-196,274-319,402`、`src/editor/visual/visualRenderController.ts:132-167,223-232`、`src/editor/visual/geometryMap.ts:212-222`、`src/editor/blockMathPreview.ts:78`、`src/editor/mathJaxCacheCore.ts:144-150`
  - **修复**：排版更新增加轻量防抖/帧合并（保持纯光标位移 O(1)）；`geometryMap` 仅在字号变更时读 `getComputedStyle`；避免 `BlockPreviewSession` 冗余观测整个 `view.contentDOM`；短时复用失败态。

### `pl_112`（3）
- **`BUG-35` [中] `VisualWidgetSession` 表格横滚监听在 detached 构造时永久漏绑，且漏听非冒泡 `cellView.scrollDOM` 横滚**
  - **位置**：`src/editor/visual/visualWidgetSession.ts:129,288-315`
- **`BUG-81` [中]（二轮新增 `NEW-112-1`）`liveViews.dispatchEffects()` 遇 `!view.dom.isConnected` 永久剔除存活 `EditorView`**
  - **位置**：`src/editor/editorRefresh.ts:64-66,70-80`
  - **复现**：后台标签页/Popout 迁移或 detached 构造单元格期间触发设置刷新，`views.delete(view)`（行 `75`）将其永久剔除，此后切回再改任何设置永不生效。
  - **修复**：移除 `views.delete(view)` 改为仅 `continue`，统一由 `ViewPlugin.destroy()` 回收。
- **`BUG-82` [中]（二轮新增 `NEW-112-2`）`styles.css` 中 `.sl-visual-block`/`.sl-passive-block` 相邻隐藏选择器未限定 `.cm-math`/`.math-block`**
  - **位置**：`styles.css:1492-1498`（对照 `src/editor/blockMathPreview.ts:165-169`）
  - **复现**：无空行紧邻 `$$a$$` 后接表格/Callout/其他嵌入块且无原生 `.math-block` 兄弟占位时，无条件的 `+ .cm-embed-block` / `+ .cm-preview-code-block` 会整块隐藏表格或 Callout。
  - **修复**：收窄为 `.cm-embed-block.cm-math`、`.cm-embed-block:has(.math-block)` 与 `.cm-preview-code-block:has(.math-block)`（待真机确认各版本兄弟占位）。

### `pl_113`（6）
- **`BUG-36` [中] `MathPreviewPointerController` 漏检 `isVimCommandModeView(view)`**
  - **位置**：`src/editor/mathPreviewPointer.ts:97-106,127-143`、`src/editor/mathPreviewStage.ts:254-272`
- **`BUG-37` [中] `occupyLine: false` 悬浮模式无条件开启 `pointer-events: auto`，遮挡下方正文行**
  - **位置**：`src/editor/inlineMathPreviewView.ts:127-140,229-231`、`src/editor/mathPreviewStage.ts:254-272`、`styles.css:11-38`
- **`BUG-83` [中]（二轮新增 `NEW-113-1`）`dragSession.ts` 漏检 `ev.button === 0`，且缺 `Escape` 取消与 `visibilitychange` 收尾**
  - **位置**：`src/editor/visual/dragSession.ts:103-121`
  - **修复**：`onMouseUp` 校验 `ev.button === 0`；监听 `Escape`（`finish(true)`）与 `visibilitychange`（`hidden` 时 `finish(true)`）。
- **`BUG-84` [中]（二轮新增 `NEW-113-2`）超高 `blockMathPreview` 拖拽完全缺少纵向自动滚动**
  - **位置**：`src/editor/visual/mathMouseController.ts:145-190`、`src/editor/mathPreviewPointer.ts:58`、`styles.css:110-113`
  - **修复**：新增可选 `getVerticalAutoScrollViewport: () => view.scrollDOM`，对称支持 `scrollTop` 边缘滚动。
- **`BUG-85` [中]（二轮新增 `NEW-113-3`）源码预览拖拽 `mousemove` 无 `rAF` 节流，双重强制同步重排与高频 CM6 事务**
  - **位置**：`src/editor/visual/mathMouseController.ts:104-109`、`src/editor/mathPreviewPointer.ts:114-160`、`src/editor/mathPreviewStage.ts:125,141,366-368,409-421`
  - **修复**：按 `rAF` 合并 `onMove` 最新坐标，`mouseup` 前立即 flush。
- **`BUG-86` [中]（二轮新增 `NEW-113-4`）源码预览交互样式漏配 `-webkit-touch-callout: none`，且触控端无拖拽选区支持**
  - **位置**：`styles.css:33-38,84-97`、`src/editor/mathPreviewPointer.ts:43-72`
  - **修复**：补齐 `-webkit-touch-callout: none;`（iOS 实际弹出需真机确认）；按需复用 `touchGesture`。

---

## 六、低危（44）

### `pl_107`（3）
- **`BUG-38`**：`src/editor/smartBackspace.ts:122,142`、`src/input/triggerEngine.ts:285` — 触发器删除与 `unmatchedPrefix > 0` 分支未切至 `resolveStructuralDeleteEdit`，单字符非字母分隔符漏触发。
- **`BUG-39`**：`src/input/ruleEngine.ts:201` — `applyControlWordBoundarySpacing` 未跳过多行公式 `%` 行注释。
- **`BUG-87`**（`NEW-107-3`）：`src/editor/visual/visualEditSession.ts:142` — `applyMathBoundarySpacing` 对 `insertText.length === 0` 提前短路（直接调用 `replaceSelection("", false)` 会删出 `\sumx`），与 `ruleEngine.ts:218` 契约不一致。

### `pl_108`（15）
- **`BUG-40`**：`tools/obs-debug/cdp.mjs:476-525` — `launchObsidianDebug` 捕获 `VAULT_GUARD_BLOCKED` 空转重试满 25s；`pluginLoaded === false` 仍报成功。
- **`BUG-41`**：`tools/obs-debug/cdp.mjs:643-654` — `CdpClient.send` 中 `ws.send` 同步抛错泄漏 `pending` 与 15s 定时器。
- **`BUG-42`**：`src/settings/ephemeralProfile.ts:80-86,154-165` — 绕过控制器开启 store 覆盖槽时 `patchSettings()` 跳过备份。
- **`BUG-43`**：`src/main.ts:161`、`src/settings/ephemeralProfile.ts` — 二轮修正：`official-en` 仅设 `locale: "en"` 而未同步 `settings.language`，且 `onProfileChanged()` 不会调用 `syncLocale()` 与刷新命令名（修复时禁止调会写盘的 `syncRulesForLocale()`）。
- **`BUG-44`**：`tools/obs-debug/start_debug_obsidian.bat:1-13` — 实测纯 LF（`CR=0, LF=13`）+ `chcp 65001` UTF-8 中文，建议改 CRLF。
- **`BUG-45`**：`tools/obs-debug/cdp.mjs:119,157`、`tools/obs-debug/scenarios.mjs:70,282` — 读 JSON 未剥离可能存在的 UTF-8 BOM（插件与 `obsidian.json` **写入**均为无 BOM）。
- **`BUG-46`**：`tools/obs-debug/probes.mjs:449-464` — 残留裸 `restoreSnapshot` 分支（及无 `patchEphemeralSettings` 时 `opts.patch` 回落），且覆盖态下 `ctx.originalSettings` 记录的是覆盖态快照。
- **`BUG-88`**（`NEW-108-5`）：`src/settings/ruleStore.ts:68-77,245-256` — `setEphemeralRules()` 与 `save()` 先 `cloneRule()` 后 `validateRulesFile()`，传 `[null]`/非数组抛裸 `TypeError`。
- **`BUG-89`**（`NEW-108-6`）：`tools/obs-debug/cdp.mjs:313-321` — `ensureIsolatedVaultTrusted()` 盲点首个非取消按钮，可能误点无关弹窗导致插件未启用。
- **`BUG-90`**（`NEW-108-7`）：`tools/obs-debug/cli.mjs:118,154,161-174,184-205,224` — `settings --set` 多项丢参数/空值退化/空键写入；`act click/drag` 接受 `NaN` 与 `""`→`0`；`profile use ./p.json` 未传 `baseDir: process.cwd()`。
- **`BUG-91`**（`NEW-108-8`）：`tools/obs-debug/scenarios.mjs:70-78` — `resolveProfileSpec()` 缺文件环路检测且 `settings`/`settingsPatch` 接受数组。
- **`BUG-92`**（`NEW-108-9`）：`tools/obs-debug/suite.mjs:65-77` — 缺少单剧本 `try/catch`，单个损坏 JSON 中断整套回归。
- **`BUG-93`**（`NEW-108-10`）：`tools/obs-debug/cdp.mjs:194-200` — `.asar` 增量同步在 POSIX 上因 `copyFileSync` 不保留 `mtime` 恒全量拷贝，且缺占用容错。
- **`BUG-94`**（`NEW-108-11`）：`tools/obs-debug/cli.mjs:82-89`、`tools/deploy_pc.bat:4` — `enabledelayedexpansion` 会吞路径中的 `!`，双侧空格路径经 `cmd.exe` 转发脆弱。
- **`BUG-95`**（`NEW-108-12`）：`tools/obs-debug/scenarios.mjs:220-225,333` — `type: "shot"` 丢弃返回元数据；无 `patch` 的 `settings` 只读步骤仍置 `settingsTouched = true`。

### `pl_109`（5）
- **`BUG-47`**：`src/editor/inlineMathPreviewView.ts:171-190` — 悬浮模式被 CM6 自动翻转为 `above`/`below` 时未读 `.cm-tooltip-above`/`.cm-tooltip-below`，悬挂缩进或 `startCoords === null` 时错位/遮挡首行。
- **`BUG-48`**：`src/editor/inlineMathPreviewView.ts:129,140-143`、`src/editor/visual/visualRenderController.ts:200-202` — 构造期节点被 popout 文档领养前即调 `syncTarget()`，初始 `rAF`/`ResizeObserver` 挂在主窗口。
- **`BUG-49`**：`styles.css:198-216` — `height: 1em` + `vertical-align: text-top/text-bottom` 在高 content-area CJK 字体下净撑高偏小 5~6px。
- **`BUG-50`**：`src/editor/inlineMathPreviewView.ts:128`、`styles.css:25,74` — `resize = !occupyLine` 配 `overflow: hidden` 导致高公式硬裁切不可纵滚。
- **`BUG-51`**：`src/editor/inlineMathPreviewView.ts:62-65` — 引用块/列表/任务框/标题内多行公式首行锚在 Markdown 标记左侧而非正文起点。

### `pl_110`（6）
- **`BUG-52`**：`src/editor/tabstopField.ts:121-123` — 未拦截 `select.undo` / `select.redo`，选择撤销后会话与光标脱节。
- **`BUG-53`**（**二轮注：默认配置下不复现**）：`src/input/ruleEngine.ts:218-221` — 右接缝补空格不移偏移，但默认启用 `js-cmd-space` 会拦截后续字母，仅在关闭 `js-cmd-space`/构成命令前缀/JS 规则输出未知词时发生重粘连。
- **`BUG-54`**：`src/input/dialectConverter.ts:325-331` — `raw`/空串早退分支未对 `nextCursorOffsets` 去重与空数组省略。
- **`BUG-96`**（`NEW-110-3`，历史遗留 `pl_89`）：`src/input/previewEvaluator.ts:153-161` vs `src/input/ruleEngine.ts:130-135` — 空 `trigger` 正则快捷键规则在预览中传模拟捕获组而运行时保留字面 `$1`。
- **`BUG-97`**（`NEW-110-4`）：`src/editor/tabstopField.ts:161,184-199` — `bfr` 逆序模板用 `Shift+Tab` 到达 `scopeTo` 后会话仍存活，再按 `Tab` 倒拽回分子（与 `BUG-29` 同源）。
- **`BUG-98`**（`NEW-110-5`）：`src/editor/tabstopField.ts:246-249`、`src/editor/smartJump.ts:180,199-212` — `tryConsumeTabstop` 在全站过期时独立派发清理事务，闭合公式产生双 `dispatch`。

### `pl_111`（7）
- **`BUG-55`**（二轮修正修复方向）：`src/editor/mathPreviewStage.ts:178-196` — 切新公式未重置 `viewportEl.scrollLeft = 0`；**须按 `prev.contentFrom !== next.contentFrom` 判断（而非 `regionMoved`）**。
- **`BUG-56`**：`src/editor/blockMathPreview.ts:349-360`、`src/editor/blockMathPreviewState.ts:134` — 同行双块 `$$a$$ $$b$$` 若右侧为兄弟 `.math-block`，`pos <= endLineTo` 会误藏右侧块。
- **`BUG-57`**（二轮修正描述）：`src/editor/blockMathPreviewState.ts:123-128`、`src/editor/inlineMathPreviewState.ts:340-345` — 纯 `% note` 公式在标注模式下渲染虚线空槽占位框（无标注回退才渲染空 padding 框）。
- **`BUG-58`**：`styles.css:77-82` — `.sl-preview-stage.sl-preview-inline .sl-preview-canvas` 缺 `flex-shrink: 0`，长可换行内容可能被 flex 压窄。
- **`BUG-59`**：`src/visual/sourcePreviewModel.ts:229`、`src/visual/visualProjection.ts:35,89` — `\left( a \middle| b \right)` 精确选中 `\middle|` 无高亮（修复时不可直接包 `\class{...}{\middle|}`）。
- **`BUG-60`**：`src/editor/blockMathPreview.ts:309,336` — 残留无引用 CSS 类 `.sl-block-preview-active`。
- **`BUG-99`**（`NEW-111-5`）：`src/editor/blockMathPreview.ts:161-170,352-360` — `isNativeLivePreviewCandidate` 未排除 `.cm-callout`/`.cm-table-widget`/`.markdown-embed`/`.internal-embed`，同行 `[blockFrom, endLineTo]` 内命中含 `.math-block` 的嵌入块会整块隐藏。

### `pl_112`（3）
- **`BUG-61`**（二轮修正条件）：`src/editor/editorHostContext.ts:180-236` — 仅当 `view.dom` 本身在 `ViewPlugin.destroy()` 前脱离 `.table-cell-wrapper`/`.cm-table-widget` 祖先时才会误降级 `true → false`（整子树脱离不触发）；修复应仅拦截 `true → false` 脱离降级，不可粗暴拒接 detached 初始 `true` 同步。
- **`BUG-62`**：`src/editor/editorHostContext.ts:112-125` — `resolveVisualHandleScrollContainer` 未限定 `isTableCellEditorDom` 且爬至最外层 `.cm-scroller`。
- **`BUG-63`**：`src/editor/editorHostContext.ts:128-141`、`src/main.ts:273,293` — `resolveActiveEditorView` 依赖未公开 `editor.activeCM` 且未判 `isConnected !== false`。

### `pl_113`（5）
- **`BUG-64`**：`src/editor/mathPreviewStage.ts:254-272` vs `src/editor/mathPreviewPointer.ts:97-106` — `syncInteractiveState()` 漏检 `stops.length > 0`、`!readOnly`、`!composing`、越界与 `getGeometry() !== null`。
- **`BUG-65`**：`src/editor/mathPreviewPointer.ts:135-138` — 同位置点击去重跳过 `select.pointer`，未清空活跃 tabstop。
- **`BUG-100`**（`NEW-113-5`）：`styles.css:104-122`、`src/editor/mathPreviewPointer.ts:84-89` — `.sl-preview-canvas` 的 `inline-block` baseline 缝隙被 `isScrollbarTarget`（仅判 `!canvasEl.contains(target)`）误判为滚动条。
- **`BUG-101`**（`NEW-113-6`）：`src/editor/visual/mathMouseController.ts:59-62` — `Shift+mousedown` 执行一次扩选后直接返回，继续拖选无响应。
- **`BUG-102`**（`NEW-113-7`）：`src/editor/mathPreviewPointer.ts:199-215` — `handleTripleClick` 在公式内已有选区时忽略第 3 击 `hit` 坐标，与 `VisualSelectionOverlay.selectAllAtPoint` 语义不一致。

---

## 七、文档与工程规范偏差（非运行时 Bug）

1. `PLAN/PLAN_101~200/PLAN_101~110/PLAN_108.md:33`（二轮修正行号）：仍写「25 字段」，实际 `src/input/types.ts:89-120` 共有 **30 字段**。
2. 超出 `GEMINI.md` 单文件 300 行目标的文件（二轮补齐）：
   - 源码：`src/editor/mathPreviewStage.ts`（422）、`src/editor/inlineMathPreviewView.ts`（418）、`src/editor/blockMathPreview.ts`（386）、`src/main.ts`（375）、`src/editor/inlineMathPreviewState.ts`（360）、`src/settings/settingTab.ts`（359）、`src/editor/tabstopField.ts`（324）、`src/settings/ruleStore.ts`（311）。
   - 工具：`tools/gemini-console/bridge.mjs`（1879）、`tools/obs-debug/cdp.mjs`（717）、`tools/obs-debug/probes.mjs`（509）、`tools/obs-debug/scenarios.mjs`（410）、`tools/obs-debug/actions.mjs`（385）、`tools/obs-debug/cli.mjs`（338）。

---

## 八、待真机核验项 & 已确认安全项

- **待真机验证**：macOS/WebKit 原生 overlay 滚动条点击的 `event.target` 归属（`BUG-100`）；iOS WKWebView 长按预览框是否弹出系统 callout 菜单（`BUG-86`）；表格内无空行紧邻 `$$a$$` + 表格/Callout 的原生兄弟占位（`BUG-82`）；表格单元格内 `autoDelim` / `array c|c` 字面 `|` 与 Obsidian 序列化器的转义互动；`| - | - |` 在 Obsidian 中的表格识别。
- **两轮核验均安全**：
  - `pl_108 × pl_109 / pl_111` 全部 30 个设置字段、`i18n` 三端与 `REFRESH_EFFECT_BY_SCOPE` 对齐，配置文件写入无 BOM；
  - `pl_107 × pl_110` 偏移传递链、内置默认规则与目录（均不含 `${N}`）、`flattenMultilineInsert` / `adaptTopLevelBlockMathInsert`、`tokenizer.ts`、`deleteResolver.ts` 均未见新漏洞；
  - `pl_111` 对原有 `visualMath`（`caretModel.ts`/`selectionOps.ts`/`visualSelectionRenderer.ts`）零行为回归，`BlockWidget` 跨屏导航/拷贝/行号正常；
  - `pl_112` 中 `smartInput`、`mathNormalization`、`visualEditSession` 表格单行安全、`visualRegionLocator` 降级逻辑、跨窗口焦点/监听清理正常；
  - `pl_113` 失焦点击 `blockMathPreview` 焦点恢复、`sourcePreviewSelection.ts` 极值与反向选区正常；
  - `git diff d9402b5^..d8373c0 -- src/ styles.css` 零禁用 API / `innerHTML` / `eval` / `any`。

---

## 九、建议分批修复顺序

1. **第一批（隔离与进程安全 — `pl_108`）**：`BUG-01`、`BUG-02`、`BUG-03`、`BUG-04`，顺带收掉 `BUG-20`～`BUG-24`、`BUG-68`～`BUG-71`。
2. **第二批（指针回归与渲染竞态 — `pl_113` + `pl_111`）**：`BUG-09`、`BUG-13`、`BUG-14`、`BUG-15`，顺带收掉 `BUG-36`、`BUG-37`、`BUG-64`、`BUG-65`、`BUG-83`～`BUG-86`。
3. **第三批（表格嵌套宿主联动 — `pl_112 × 109/111`）**：`BUG-10`、`BUG-11`、`BUG-12`、`BUG-35`，顺带收掉 `BUG-81`、`BUG-82`、`BUG-61`～`BUG-63`。
4. **第四批（行内预览补偿、缩放与移动端 — `pl_109`）**：`BUG-05`、`BUG-06`、`BUG-07`，顺带收掉 `BUG-25`～`BUG-28`、`BUG-72`～`BUG-74`。
5. **第五批（跳转点、防粘连与 `\hline`/`\tag` 语义 — `pl_110` + `pl_107` + `pl_111`）**：`BUG-08`、`BUG-29`～`BUG-31`、`BUG-75`、`BUG-76`、`BUG-16`～`BUG-19`、`BUG-66`、`BUG-67`、`BUG-32`～`BUG-34`、`BUG-77`～`BUG-80`，最后按需清理剩余低危项。
