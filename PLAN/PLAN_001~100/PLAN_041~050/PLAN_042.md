# PLAN 42 — 所见即所得二级设置页、方向键步入/跳转触发拦截、水滴顶层覆层与移动端单击落标

日期：2026-12-14

## 1. 需求与根因

基于 `138_pl_41` 真机与日常使用反馈，集中优化所见即所得设置组织与移动端交互体验：

1. **特殊设置中的所见即所得配置项需要独立二级界面，并新增两项精细开关**：
   - 所见即所得体量已显著增大，但此前在「特殊设置」中仅占一条裸开关，不利于承载专项子选项；
   - 部分用户希望在正文用 `←`/`→` 浏览时直接跳过公式而不被频繁拖入公式内部（仅点击进入）；
   - 部分用户希望在所见即所得激活态下屏蔽智能光标跳转的按键绑定（如 `Tab`/`Shift+Tab`）与 `trigger.json` 输入触发规则，同时**完整保留移动端快捷工具栏按钮与命令面板调用**。
2. **移动端外显公式选中水滴在底部被公式范围框/邻近容器遮挡或裁切**：
   - 此前 3 个水滴手柄直接挂载于 `.sl-visual-math` 内部且仅设 `z-index: 4`，`.sl-visual-math` 未设 `z-index` 与 `overflow: visible`；
   - `PLAN 41` 将水滴放大至 `22px`（含顶距向下伸出 `23px`），而外显公式 `mjx-container[display]` 底部内边距仅 `1em`（约 `16px`），在底部选中时水滴底端必然探出公式框 `7px+`，易被后方元素层叠覆盖或被容器 `overflow`/`contain` 裁切。
3. **移动端选区态单击选中区内部仅隐藏操作胶囊而不折叠选区**：
   - `visualSelectionOverlay.ts` 的 `onTap` 存在 `isPointInsideOverlay` 特判，点击高亮区域内部仅切换 4 按钮操作胶囊显隐，违背移动端标准文本编辑「选区态单击任意处即折叠选区并在触碰处落光标」的基础直觉。

---

## 2. 目标语义与方案

### 2.1 特殊设置 → 所见即所得二级界面与持久化字段
- `src/input/types.ts`、`src/main.ts`：
  - 新增两项持久化设置字段并在 `loadSettings()` 做布尔类型兜底：
    - `visualMathArrowEntry: boolean`（默认 `true`）：正文按 `←`/`→` 触及公式边界时自动进入所见即所得；关闭后按 `←`/`→` 直接跳过公式至另一侧外边界，仅点击进入。
    - `visualMathDisableSmartJumpTriggers: boolean`（默认 `false`）：在所见即所得激活态下屏蔽智能光标跳转的按键绑定与输入触发规则，不影响移动端快捷工具栏/命令及源码模式。
- `src/settings/settingAboutAndSpecial.ts`、`src/settings/settingTab.ts`、`src/i18n/*`：
  - 「特殊设置」页顶部改为独立卡片导航行（`renderNavRow` + 状态点 + 已开启/已关闭摘要），复现 `jump` 页一致的二级导航架构（桌面端 `activeSpecialSubPage` + 面包屑 + `Esc` 返回与滚动位恢复；移动端 `MobileModalStack` 侧滑压栈并在关闭时刷新父页状态）；
  - 二级页面顶部为总开关 `visualMathEnabled`，下方为折叠分组卡片（关闭总开关时自动隐藏）承载 `visualMathArrowEntry` 与 `visualMathDisableSmartJumpTriggers` 两项开关；补全中英文双语文案。

### 2.2 方向键跳过公式与所见即所得跳转触发拦截
- `src/editor/visual/visualInputBridge.ts`、`src/editor/visual/visualMathField.ts`：
  - `VisualMathExtensionOptions` 新增 `isArrowEntryEnabled?: () => boolean`（默认 `true`），并在 `src/main.ts` 绑定至 `this.settings.visualMathArrowEntry`；
  - 在无 Obsidian 依赖的 `visualInputBridge.ts` 中抽离并导出纯函数 `isStandaloneBlockMath(doc, region)` 与 `resolveArrowSkipTarget(doc, region, dir)` 供 `visualMathField.ts` 与 `exitMathHorizontally` 复用：当 `isArrowEntryEnabled()` 返回 `false` 且 `boundaryKeydown` 在公式外侧命中相邻闭合公式时，行内公式直接跳至 `blockTo`/`blockFrom`，独立块级 `$$...$$` 直接跳至下一行行首/上一行行尾（首末行兜底至 `blockFrom`/`blockTo`），跳过公式不进入视觉编辑态；点击公式与公式内 `←`/`→` 行为保持不变。
- `src/editor/visual/visualInputBridge.ts`：
  - `VisualBridgeConfig` 新增 `isSmartJumpTriggerDisabled?: () => boolean`，并在 `src/main.ts` 绑定至 `this.settings.visualMathDisableSmartJumpTriggers`；
  - 开启时，在 `handleVisualTextInput` 跳过四向跳转输入触发规则评估，在 `handleVisualKeydown` 跳过四向跳转按键绑定评估（非空选区下的 `Tab` 同样不再移动光标）；
  - 对未消费的 `Tab` / `Shift+Tab` 统一 `preventDefault()` + `stopPropagation()`，防止焦点从隐藏代理 `<textarea>` 逃逸至 Obsidian 外围 UI；
  - `src/main.ts` 注册的 4 条跳转命令（供移动端快捷工具栏与命令面板调用）及源码模式 `smartJump.ts` 完全不受此开关影响。

### 2.3 水滴手柄迁移至 `view.scrollDOM` 顶层覆层
- `src/editor/visual/selectionGeometry.ts`：
  - 新增纯函数 `computeHandleLayerOffset(rootRect, scroll)` 计算公式根容器相对 `view.scrollDOM`（`.cm-scroller`）内容坐标系的偏移量；
  - 删除已废弃的 `isPointInsideOverlay`。
- `src/editor/visual/visualSelectionOverlay.ts`、`src/editor/visual/visualMathWidget.ts`、`src/editor/visual/visualActionPill.ts`、`styles.css`：
  - 新增 `handleHostEl`（`<div class="sl-visual-handle-layer">`）包裹 3 个水滴手柄，优先挂载到 `view.scrollDOM`（测试/无滚动容器环境自动回退 `root`），位于 `.cm-scroller` 局部层叠上下文的 `z-index: 210`（高于 `.cm-content`、CM6 `.cm-cursorLayer: 150` 及 `.cm-gutters: 200`，同时仍严格低于 `.cm-scroller` 之外的 Obsidian 顶栏、移动端工具栏与 `--layer-popover` 浮动操作胶囊），并跟随文档原生滚动零拖影；
  - 统一同步 `is-focused` / `is-caret-handle` / `has-selection` / `is-touch-handles` 状态类到 `handleHostEl`，销毁时随 `overlay.destroy()` 彻底移除；
  - `VisualMathWidget` 的 `ResizeObserver` 同步监听 `root` 与 `view.scrollDOM`/`view.contentDOM`，并在 `proxyEl` `blur` 守卫与 `VisualActionPill` 外部点击关闭判定中将 `overlay.isHandleNode(node)` 纳入自属节点；`.sl-visual-math` 补充 `overflow: visible`。

### 2.4 移动端选区态单击直接折叠落标与版本迭代
- `src/editor/visual/visualSelectionOverlay.ts`：
  - 移除 `onTap` 中的 `isPointInsideOverlay` 特判分支，选区态单击公式任意位置统一隐藏操作胶囊、切换回单光标水滴并在触碰处派发折叠光标（若无命中且存在选区则兜底折叠至 `curSel.head`）；
  - 双击选对象、长按滑选、单光标水滴轻点唤起 `粘贴 | 全选`、选区水滴拖拽/轻点重弹胶囊均保持正常。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"139"`（不改动发布版本号）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_042.md`：本计划文档。

### 修改
- `src/input/types.ts`：新增 `visualMathArrowEntry` 与 `visualMathDisableSmartJumpTriggers` 配置项及默认值。
- `src/main.ts`：持久化加载上述两项配置并透传至 `createVisualMathExtension`。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：新增所见即所得二级页标题、分组标题与两项新开关的中英文文案。
- `src/settings/settingAboutAndSpecial.ts`：特殊设置顶部的所见即所得改为导航行卡片，新增 `renderVisualMathSettingsPage`，`BUILD_TAG` 更新为 `"139"`。
- `src/settings/settingTab.ts`：桌面端与移动端接入「特殊设置 → 所见即所得」二级导航与返回状态同步。
- `src/editor/visual/visualMathField.ts`：新增 `isArrowEntryEnabled`，关闭方向键步入时调用 `resolveArrowSkipTarget` 直接跳过公式，并复用 `isStandaloneBlockMath`。
- `src/editor/visual/visualInputBridge.ts`：抽离共享纯函数 `isStandaloneBlockMath` / `resolveArrowSkipTarget`；新增 `isSmartJumpTriggerDisabled` 拦截所见即所得内跳转按键绑定与输入触发规则，并防止未消费 `Tab` 焦点逃逸。
- `src/editor/visual/selectionGeometry.ts`：新增 `computeHandleLayerOffset`，删除废弃的 `isPointInsideOverlay`。
- `src/editor/visual/visualSelectionOverlay.ts`：水滴手柄迁入 `handleHostEl`（挂载 `view.scrollDOM`）、支持 `setFocused` 与坐标偏移同步、移除 `onTap` 选区内特判。
- `src/editor/visual/visualMathWidget.ts`：挂载 `handleHostEl` 至 `view.scrollDOM`、同步焦点状态、更新 `blur` 守卫与 `ResizeObserver`、向 `VisualActionPill` 传入自属节点判定。
- `src/editor/visual/visualActionPill.ts`：支持可选 `isOwnedNode` 回调，防止点击移出 `root` 的水滴手柄误触发全局关闭。
- `styles.css`：新增 `.sl-visual-handle-layer` 样式与显隐选择器，`.sl-visual-math` 补充 `overflow: visible`。
- `tests/visual/geometryMap.test.ts`、`tests/visual/mobileVisualBridge.test.ts`：补充 `computeHandleLayerOffset`、`resolveArrowSkipTarget`、所见即所得跳转触发拦截与 `Tab` 防逃逸、水滴顶层覆层挂载与选区态单击直接落光标单测。

### 删除（被取代旧逻辑）
- `src/editor/visual/selectionGeometry.ts` 中的 `isPointInsideOverlay`；
- `src/editor/visual/visualSelectionOverlay.ts` 中 `onTap` 命中选区仅切换胶囊不折叠的分支；
- `styles.css` 中依赖 `.sl-visual-math ... .sl-visual-handle` 父子嵌套的旧手柄显隐选择器。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run lint`、`npm run build` 全部通过，确认 `main.js` 未内联 `obsidian` / `@codemirror/*` / `@lezer/*` 外部依赖且全库无 `isPointInsideOverlay` 残留；
2. 自动化单测覆盖：
   - `resolveArrowSkipTarget` 跳过行内公式、独立块级公式、连续块级公式与文档首末边界；
   - `visualMathDisableSmartJumpTriggers` 开启时，所见即所得内 `Tab`/`Shift+Tab`/输入触发器均被拦截、未消费 `Tab` 自动 `preventDefault()` 防焦点逃逸，关闭时照常触发；
   - `computeHandleLayerOffset` 在带滚动偏移与边框时精确映射 `root` 到 `scrollDOM` 坐标；
   - `VisualSelectionOverlay` 将 `handleHostEl` 挂载到 `scrollDOM` 并在销毁时移除，选区态单击高亮区域内部直接隐藏胶囊并派发折叠光标；
   - `VisualActionPill` 点击外部挂载的手柄节点时不误关闭；
3. 真机移动端与桌面端手工验收由用户执行。

---

## 5. 回退方案

- 本次新增的两项布尔配置向后兼容（旧版 `data.json` 缺省自动回落默认值 `true` / `false`），不破坏解析器与旧规则文件；如需回退，直接 `git checkout` 修改文件并删除 `PLAN/PLAN_001~100/PLAN_041~050/PLAN_042.md` 后重新构建即可恢复至 `138_pl_41`。
