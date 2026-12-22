# BUG 批次 7 — MathJax 缓存、行内预览与主入口生命周期（5 项）

- 依赖：建议在批次 6 之后执行（无硬性阻塞，可单独收口 `src/editor/` + `src/main.ts`）
- 涉及文件：`src/editor/mathJaxCache.ts`、`src/editor/inlineMathPreview.ts`、`src/main.ts`、`src/settings/rainbowColorSection.ts`（配合 `[4.11]` 按变更类别局部刷新）
- 验证方式：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build` + `verify deploy=true` + `TestObsidian` 验证行内预览弹窗、只读切换、插件热重载与零报错
- 注意：完成本批即收口整个 Section 4（12/12）；先落盘 `PLAN/PLAN_<n>.md`

| 原编号 | 级别 | 标题 |
| --- | :---: | --- |
| 4.6 | 中 | MathJax 缓存 `flushed` 标记早于真正排版完成，且缓存原节点从未被附加/排版 |
| 4.10 | 低 | `ensureMathJax()` 失败时 catch 吞掉错误并让 Promise 正常 resolve |
| 4.12 | 低 | `onunload` 未清理 `mathJaxCache` 的定时器与模块级缓存 |
| 4.8 | 低 | 行内公式预览字段未响应 `readOnly` 状态变化，只读切换后 tooltip 残留 |
| 4.11 | 低 | `onSpecialSettingsChanged` 每次都向所有编辑器分发全部四类刷新效果 |

---

### [4.6] [中] MathJax 缓存 `flushed` 标记早于真正排版完成，且缓存原节点从未被附加/排版
- 位置：`src/editor/mathJaxCache.ts:53-84,108-126`、`src/editor/inlineMathPreview.ts:61-73`
- 触发场景：同一 `tex` 在首个 `finishRenderMath()` 完成前被第二个消费者请求；或 `renderIntoTooltipDom` 命中 `getCachedTexDom` 分支。
- 问题分析：`entry.flushed = true` 在 clone append 时立即设置，未等 `finishRenderMath()` resolve；`entry.node` 本身从未附加到 DOM。另 `inlineMathPreview` 命中缓存后直接 `return`，不调用 `flushFinishRenderMath()` 也不 `repositionTooltips`。
- 验证结论：**已复现（Node Mock）**。`finishRenderMath()` 未 resolve 时立即调用 `getCachedTexDom("x+1", false)` 已返回克隆节点。

### [4.10] [低] `ensureMathJax()` 失败时 catch 吞掉错误并让 Promise 正常 resolve
- 位置：`src/editor/mathJaxCache.ts:24-35`（调用方如 `src/editor/inlineMathPreview.ts:83-87`）
- 触发场景：`loadMathJax()` reject（离线/CSP/资源异常）。
- 问题分析：`.catch(() => { mathJaxReadyPromise = null; })` 返回已 fulfilled 的 Promise，调用方 `.then` 在 `isMathJaxLoaded() === false` 时继续执行渲染逻辑。
- 验证结论：**已复现（Node Mock）**。实测 `{ resolved: true, rejected: false, isMathJaxLoaded: false }`。

### [4.12] [低] `onunload` 未清理 `mathJaxCache` 的定时器与模块级缓存
- 位置：`src/main.ts:260-263`、`src/editor/mathJaxCache.ts:7,41-51,14`
- 触发场景：触发 `scheduleFinishRenderMath()` 后 40ms 内禁用/卸载插件，或长期使用后卸载插件。
- 问题分析：模块级 `flushTimer` 未 `clearTimeout`，最多 512 个 `texDomCache` 节点及 `mathJaxReadyPromise` 未释放/重置。
- 验证结论：**代码确认**。

### [4.8] [低] 行内公式预览字段未响应 `readOnly` 状态变化，只读切换后 tooltip 残留
- 位置：`src/editor/inlineMathPreview.ts:181-214`
- 触发场景：行内公式 tooltip 显示时，仅通过 Compartment reconfigure 切换 `state.readOnly`（无 doc/selection/effect 变化）。
- 问题分析：`previewTooltipField.update` 快路径未比较 `tr.startState.readOnly !== tr.state.readOnly`，保留了旧 tooltip。
- 验证结论：**代码确认**。

### [4.11] [低] `onSpecialSettingsChanged` 每次都向所有编辑器分发全部四类刷新效果
- 位置：`src/main.ts:236-249`（调用方 `src/settings/rainbowColorSection.ts:180-196`）
- 触发场景：多面板打开时，编辑彩虹颜色导致 `normalized` 变化（含增删有效色码或编辑已有色码）。
- 问题分析：无差别向所有 MarkdownView 派发 `refreshOddBarsEffect`、`refreshRainbowBracketsEffect`、`refreshInlineMathPreviewEffect`、`refreshVisualMathEffect`，且 `saveSettings()` 为并发未串行调用。注：`rainbowColorSection.ts:190` 有 `host.settings.rainbowBracketColors !== normalized` 守卫，因此不会在无效中间字符未改变 `normalized` 时触发，但有效色码变动时仍触发全量跨面板重建。
- 验证结论：**代码确认（附触发条件细化）**。
