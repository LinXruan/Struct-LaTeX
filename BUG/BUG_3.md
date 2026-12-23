# BUG 3 — 编辑器核心底座：公共护栏、带熔断态数学区与去负缓存 MathJax

- **所属阶段**：Phase 3 — 编辑器核心基础设施
- **来源基线**：[BUG.md](../BUG.md)（基线 `ce1b1ea` / `0f065aa`）
- **包含条目**：7 项（**High 0** / **Medium 3** / **Low 4**：`E-01`、`VE-07`、`E-04`、`E-06`、`E-07`、`E-02`、`E-05`）
- **前置依赖**：[BUG_2.md](BUG_2.md)
- **解除阻塞**：
  - 统一 CM6 扩展的 `syntaxTree` 增量刷新与 IME 公共守卫原语，供 [BUG_5.md](BUG_5.md) 与 [BUG_8.md](BUG_8.md) 直接复用；
  - 夯实 `mathRegion` 边界与去负缓存的 `mathJaxCacheCore`，为智能输入、可视化编辑与设置预览消除共同上游缺陷。
- **改动影响域**：`src/editor/` 公共层、`src/editor/visual/visualMathField.ts`、`src/main.ts`；须新建 `PLAN_<n>.md` 并递增 `BUILD_TAG`。

---

## 一、架构诊断与极简重构蓝图（以重构代补丁）

### 为什么拒绝逐项打补丁
这 7 项缺陷横跨 9 个文件，但本质都源于“公共契约散落、返回类型有损”：
1. **CM6 状态失效判定各写各的**（`E-01`、`VE-07`）：`oddBarHighlight`、`rainbowBrackets`、`inlineMathPreview`、`visualMathField` 4 处各自拼装刷新条件，集体漏掉 `syntaxTree(startState) !== syntaxTree(state)`（`visualMathField` 还漏 `readOnly`）。
2. **`MathRegion | null` 有损编码混淆了两种语义**（`E-06`、`E-07`）：超限熔断与“未闭合”都返回 `null`，导致 `$$|` 退格误把已闭合的超长块当成孤立未闭合 `$$` 整对删掉；非数学排除守卫也未覆盖 Obsidian 注释 `%%...%%` 与未解析文档尾部。
3. **负结果永久写入 LRU 缓存**（`E-04`）：MathJax 渲染 `<mjx-merror>` 也被长期缓存在 512 容量 LRU 中，动态加载宏或按需扩展后永久锁死在错误态。
4. **插件生命周期与多视图广播过于狭隘**（`E-02`、`E-05`）：异步 `onload()` 无卸载守卫；设置刷新过滤 `instanceof MarkdownView`，遗漏 Canvas 嵌入式 CM6。

### 核心极简重构设计
1. **沉淀编辑器公共护栏原语（放入 [editorRefresh.ts](../src/editor/editorRefresh.ts) 或精简 `editorGuards.ts`）**：
   - `didSyntaxTreeChange(startState, state): boolean`（统一判断 `syntaxTree(startState) !== syntaxTree(state)`）；
   - `isImeComposingEvent(event, view?, proxyComposing?): boolean`（统一判断 `Boolean(view?.composing || proxyComposing || event.isComposing || event.keyCode === 229 || event.key === "Process")`，先在本批落盘并预埋，供 `BUG_5` 与 `BUG_8` 全仓替换所有散落的 IME 判断！）；
   - `oddBarHighlight`、`rainbowBrackets`、`inlineMathPreview`/`inlineMathPreviewState`、`visualMathField` 全部接入 `didSyntaxTreeChange`，`visualMathField` 同步校验 `tr.startState.readOnly !== tr.state.readOnly`（一次性消除 `E-01`、`VE-07`）。
2. **显式区分扫描状态的 `mathRegionScan`（消除有损 `null`）**：
   - `scanTreeMathRegion` 返回显式判别联合 `{ status: "found", region } | { status: "fuse-exceeded" } | { status: "none" }`，`findTreeMathRegion` 仍可作为薄包装，而 `findEmptyMathBlockDeleteSpan` 遇 `"fuse-exceeded"` 明确返回 `null` 放行原生单字符退格（`E-06`）；
   - 将 `isInCodeOrFrontmatter` 重构为 `isExcludedMarkdownRegion(state, pos)`：覆盖 `"code"`、`"frontmatter"`、`"comment"`，并在 `pos > syntaxTree(state).length` 未解析区保守禁掉纯文本空对回退（`E-07`）。
3. **MathJax 缓存零负缓存原则（`mathJaxCacheCore.ts`）**：
   - 当 `entry.hasError === true` 时**禁止写入 `texDomCache` LRU**（只返回瞬态渲染结果），彻底消除自定义宏或按需扩展加载后被旧 `<mjx-merror>` 永久锁死的问题，无需引入复杂 TTL 定时器（`E-04`）。
4. **基于活视图注册表的刷新广播 + 异步卸载守卫（`main.ts`）**：
   - `StructLatexPlugin` 维护 `private unloaded = false`，`onunload()` 置位、`onload()` 在每个 `await` 后检查 `if (this.unloaded) return`（`E-02`）；
   - 通过轻量 `ViewPlugin` 注册当前存活的全部 CM6 `EditorView` 实例集合（含 MarkdownView 与 Canvas 嵌入式编辑器），`onSpecialSettingsChanged` 直接遍历活视图集合派发刷新 Effect，删除脆弱的 `leaf.view instanceof MarkdownView` 过滤（`E-05`）。

### 架构消解映射表

| 重构原语 | 一次性消解的 Bug |
| --- | --- |
| `didSyntaxTreeChange` 统一刷新守卫（+ `readOnly` 变更检测） | `E-01`、`VE-07` |
| 判别联合扫描态 + `isExcludedMarkdownRegion` | `E-06`、`E-07` |
| `mathJaxCacheCore` 禁止负缓存 `<mjx-merror>` | `E-04` |
| 存活 `EditorView` 集合广播 + `unloaded` 守卫 | `E-02`、`E-05` |
| 沉淀 `isImeComposingEvent` 公共守卫 | 为 `BUG_5` (`I-13`) 与 `BUG_8` (`VE-02`/`E-08`) 提供唯一真源 |

---

## 二、涉及文件清单

- **重构**：
  - [src/editor/editorRefresh.ts](../src/editor/editorRefresh.ts)（增加公共刷新/语法树/IME 守卫与活视图注册表）
  - [src/editor/mathRegionScan.ts](../src/editor/mathRegionScan.ts)
  - [src/editor/mathRegion.ts](../src/editor/mathRegion.ts)
  - [src/editor/mathJaxCacheCore.ts](../src/editor/mathJaxCacheCore.ts)
  - [src/editor/oddBarHighlight.ts](../src/editor/oddBarHighlight.ts)
  - [src/editor/rainbowBrackets.ts](../src/editor/rainbowBrackets.ts)
  - [src/editor/inlineMathPreview.ts](../src/editor/inlineMathPreview.ts)
  - [src/editor/inlineMathPreviewState.ts](../src/editor/inlineMathPreviewState.ts)
  - [src/editor/visual/visualMathField.ts](../src/editor/visual/visualMathField.ts)
  - [src/main.ts](../src/main.ts)
- **测试目录**：`tests/editor/`

---

## 三、涵盖缺陷全量明细（7 项）

### E-01｜Medium｜Confirmed｜后台 `syntaxTree` 解析完成时，`oddBarHighlight`、`rainbowBrackets`、`inlineMathPreview` 不刷新
- **位置**：[src/editor/oddBarHighlight.ts:53-64](../src/editor/oddBarHighlight.ts#L53-L64)、[src/editor/rainbowBrackets.ts:85-108](../src/editor/rainbowBrackets.ts#L85-L108)、[src/editor/inlineMathPreview.ts:189-216](../src/editor/inlineMathPreview.ts#L189-L216)、[src/editor/inlineMathPreviewState.ts:39-58](../src/editor/inlineMathPreviewState.ts#L39-L58)
- **复现输入**：超长 Markdown 文档跳转至未解析区域，后台派发 `Language.setState` 仅更新 `syntaxTree`。
- **根因**：上述扩展均未检查 `syntaxTree(update.startState) !== syntaxTree(update.state)`。
- **影响**：解析完成后高亮与行内预览浮窗漏渲染，须等下次操作才出现。

### VE-07｜Medium｜Confirmed｜`visualField.update()` 短路漏检 `syntaxTree` 与 `readOnly` 变化
- **位置**：[src/editor/visual/visualMathField.ts:336-342](../src/editor/visual/visualMathField.ts#L336-L342)
- **复现输入**：长文档后台解析完成，或动态切换 `readOnly` facet。
- **根因**：短路条件未检查 `syntaxTree` 与 `readOnly` 变化。
- **影响**：后台解析完成后不刷新可视化态；切只读时可视化 Widget 滞留。

### E-04｜Medium｜Confirmed｜`mathJaxCacheCore.ts` 将 `<mjx-merror>` 渲染错误永久写入 LRU 缓存且无失效机制
- **位置**：[src/editor/mathJaxCacheCore.ts:143-179](../src/editor/mathJaxCacheCore.ts#L143-L179)
- **复现输入**：含自定义宏的公式在 `\newcommand` 或按需 TeX 扩展加载前被探测渲染，随后宏加载完成。
- **根因**：`hasError: true` 条目与正常条目同等长期缓存在 LRU 中且无运行时失效机制。
- **影响**：永久阻止可视化与被动渲染，预览持续显示旧错误。

### E-02｜Low（原 Medium）｜Confirmed（REAL_EDGE）｜`onload()` 缺少卸载守卫，异步加载期间卸载插件仍继续初始化与注册
- **位置**：[src/main.ts:103-119](../src/main.ts#L103-L119)
- **复现输入**：慢盘或移动端启动阶段在 `await` 未完成时禁用/卸载插件。
- **根因**：`onload()` 在 `await` 之后无卸载标志检查。
- **影响**：已卸载实例仍会修改全局 locale、弹 Notice 并执行重复初始化。

### E-05｜Low｜Likely｜`onSpecialSettingsChanged` 仅遍历 `MarkdownView`，不刷新 Canvas 等非 `MarkdownView` 编辑器
- **位置**：[src/main.ts:234-241](../src/main.ts#L234-L241)
- **复现输入**：Canvas 卡片编辑公式时修改彩虹括号、可视化数学等设置。
- **根因**：`iterateAllLeaves` 过滤了 `!(leaf.view instanceof MarkdownView)`。
- **影响**：Canvas 嵌入式 CM6 保持旧设置直至下次文档/选区变更。

### E-06｜Low｜Confirmed｜超限（>200 行或 >10,000 字符）已闭合 `$$...$$` 块在开界 `$$|` 退格会整对删除 `$$`
- **位置**：[src/editor/mathRegion.ts:91-109](../src/editor/mathRegion.ts#L91-L109)、[src/editor/mathRegionScan.ts:144-151](../src/editor/mathRegionScan.ts#L144-L151)
- **复现输入**：已闭合但超限的 `$$...$$` 块在首行开界后 `$$|` 按 Backspace。
- **根因**：熔断返回 `null` 与未闭合混为一谈，误触发整对删除 `$$`。
- **影响**：一次性删掉开界 `$$` 留下裸公式与孤立闭合 `$$`。

### E-07｜Low｜Confirmed｜空数学对回退检测（`$|$`/`$$|$$`）未排除 Obsidian 注释 `%%...%%`，且在未解析区误判代码块/Frontmatter
- **位置**：[src/editor/mathRegion.ts:191-246](../src/editor/mathRegion.ts#L191-L246)、[src/editor/mathRegionScan.ts:41-59](../src/editor/mathRegionScan.ts#L41-L59)
- **复现输入**：`%% $$ %%`（`$|$`）、`%% $$$$ %%`（`$$|$$`），或未解析区域内的代码块/Frontmatter。
- **根因**：排除守卫漏 `"comment"`，且 `pos > syntaxTree(state).length` 返回 `Document` 导致回退生效。
- **影响**：注释或未解析代码块中的空美元对被误识别为数学区。

---

## 四、不变量与验收清单

1. **自动化单测（`tests/editor/`）**：
   - 模拟仅更新 `syntaxTree` 的事务（`docChanged === false`），验证 `inlineMathPreviewState` 与 `visualMathField` 触发刷新；验证 `readOnly` 动态切换退出可视化态；
   - 验证 `mathJaxCacheCore` 首次产出 `<mjx-merror>` 不污染缓存，二次正常渲染立即命中；
   - 验证超限已闭合 `$$...$$` 在 `$$|` 退格返回 `null`；验证 `%% $$ %%` 与未解析区不触发空数学对回退；
   - 验证异步 `onload()` 在 `onunload()` 后提前中止。
2. **门禁与真机 CDP 验证**：`node tools/gemini-console/call.mjs verify deploy=true` 全绿；在 `TestObsidian` 实测超长文档跳转末尾自动刷新、`%% $$ %%` 不误触发数学输入与退格。
