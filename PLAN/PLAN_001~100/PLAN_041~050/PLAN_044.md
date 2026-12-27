# PLAN 44 — 所见即所得编辑器层（`src/editor/visual/`）功能结构拆分、面向对象重构与缺陷修复

日期：2026-12-14

## 1. 需求与根因

`src/editor/visual/` 中存在全库体积最大的 4 个文件（累计 2,855 行），职责高度混杂且多处以过程式状态包代替面向对象封装，同时暗藏 5 项边界缺陷：

1. **`visualInputBridge.ts`（897 行）**：将代理 `<textarea>` 哨兵协议、剪贴板工具、文档编辑与选区替换、水平/垂直导航与块外跳逻辑，以及 260 行单函数 `handleVisualKeydown` 全部堆叠在同一文件内；
2. **`visualMathWidget.ts`（759 行）**：混放 `VisualMathWidget` 与 `PassiveMathWidget`，并以模块级 `WeakMap<HTMLElement, WidgetDomState>` + 8 个顶层过程式函数（含 195 行 `bindWidgetEvents`）管理组件生命周期；
3. **`visualSelectionOverlay.ts`（585 行）**：将高亮矩形池/滚动层手柄渲染、拖拽会话控制器、桌面鼠标交互与移动端触控手势全部揉入单一类；
4. **`visualMathField.ts`（614 行）**：混杂数学区定位器、状态字段与匿名 `ViewPlugin`；
5. **审计发现的 5 项缺陷**：
   - **UTF-16 代理对撕裂**：视觉模式回退单字 `Backspace`/`Delete` 仅按 `±1` 删码元，删除 Unicode 方言中的增补平面符号（如 `𝔸`、`𝒜`、`𝐁` 或 `\text{}` 内 emoji）会残留孤立代理码元破坏渲染；
   - **全局可变单例污染**：`visualMathField.ts` 使用模块级 `activeVisualFieldRef` 追踪活动态，多实例/重载时后创建的扩展会覆盖前一个导致 `isVisualMathActive(state)` 误判；
   - **冗余全量 TeX 序列化与窗口失焦拖拽泄漏**：点击/贴边判定重复调用完整 `buildAnnotatedRenderTex(tree)` 并丢弃结果；点击公式后的全局 `mousemove`/`mouseup` 未监听 `blur` 清理；
   - **弹出窗口帧调度偏差**：`VisualMathWidget` 渲染测量直接调用全局 `window.requestAnimationFrame` 而非所属文档窗口；
   - **空覆层残留操作胶囊**：`VisualSelectionOverlay.syncVisual` 在 `computeSelectionOverlay` 返回 `null` 时未同步收起/刷新浮动胶囊。

---

## 2. 目标语义与方案

严格按功能边界拆分为无环有向依赖的面向对象模块（删除旧合并文件，不留兼容壳）：

1. **输入桥接四分层（替代并删除 `visualInputBridge.ts`）**：
   - `proxyInputProtocol.ts`：代理 `<textarea>` 哨兵协议（`PROXY_SENTINEL`、`classifyProxyBeforeInput`、`classifyProxyInput`、`resetProxyTextarea`、`stripProxySentinel`）与剪贴板读写；
   - `visualEditSession.ts`：`VisualEditSession` 类封装视觉选区删除/替换、复制/剪切、渐进全选、回车、退格、前删及文本/粘贴/触发/智能输入提交管道，补齐代理对安全的 `prevCodePointPos` / `nextCodePointPos`；导出命令便捷入口 `executeVisualDeleteSelectionIfInsideMath`；
   - `visualNavigation.ts`：`VisualNavigator` 类封装水平/垂直步进、Home/End、Shift 结构扩选与公式外跳，导出共享纯函数 `isStandaloneBlockMath` 与 `resolveArrowSkipTarget`；
   - `visualKeyboardController.ts`：`VisualKeyboardController` 类组合 `VisualEditSession` 与 `VisualNavigator`，将 `handleKeydown` 拆分为全局快捷键、非空选区、折叠态触发键、折叠态常规键 4 个清晰私有方法。
2. **Widget 生命周期与代理适配分层（重构 `visualMathWidget.ts`）**：
   - `passiveMathWidget.ts`：独立 `PassiveMathWidget` 类；
   - `visualProxyAdapter.ts`：`VisualProxyAdapter` 类独占隐藏 `<textarea>`、IME 合成态、`beforeinput`/`input` 去重与键盘/剪贴板事件绑定；
   - `visualWidgetSession.ts`：`VisualWidgetSession` 类取代 `WidgetDomState` 与顶层过程式函数，统一管理 MathJax 渲染（改用所属窗口 `rAF`）、几何测量、`ResizeObserver`、光标定位、待处理点击消费与资源销毁；
   - `visualMathWidget.ts`：保持精简的 CM6 `WidgetType` 适配壳（~110 行）。
3. **选区覆层渲染与交互解耦（重构 `visualSelectionOverlay.ts`）**：
   - `visualSelectionRenderer.ts`：`VisualSelectionRenderer` 类负责高亮矩形池、`scrollDOM` 顶层手柄挂载、坐标偏移同步与状态类管理；
   - `visualHandleController.ts`：`VisualHandleController` 类负责单光标水滴、左右选区水滴及鼠标框选的统一拖拽控制；
   - `visualSelectionOverlay.ts`：作为协调器组合渲染器、手柄控制器、桌面鼠标/右键菜单、`TouchGesture` 与浮动胶囊，并在 `computeSelectionOverlay` 为 `null` 时同步隐藏/更新胶囊。
4. **区域定位、外围交互与扩展运行时解耦（重构 `visualMathField.ts`）**：
   - `visualRegionLocator.ts`：抽离空行内 `$|$`、活动公式区、相邻闭合公式、方向键跨行步入与点击目标探测等 CM6 区域定位函数，并承载零 Obsidian 依赖的 `visualMathActiveFacet` 与 `isVisualMathActive`（取代原全局可变 `activeVisualFieldRef`）；
   - `visualMathInteractions.ts`：抽离方向键边界进入/跳过处理器与 `VisualMathInteractionPlugin`（点击进入捕获、无花括号脚本规范化调度与活动态类名同步），改用 $O(N)$ `canRenderVisualTree` 并在 `blur` 时清理挂起鼠标拖拽监听；
   - `visualMathField.ts`：封装 `VisualMathRuntime` 与 `StateField` 装饰构建并通过 `visualMathActiveFacet` 暴露活动态。
5. **单测按模块拆分并补充回归用例**：
   - 将 756 行 `tests/visual/mobileVisualBridge.test.ts` 拆分为 `visualFocusBridge.test.ts`、`visualInputAndKeyboard.test.ts` 与 `visualOverlayAndTouch.test.ts`，补充 UTF-16 代理对删字、`visualMathActiveFacet` 多实例隔离与空覆层隐藏胶囊回归测试。
6. **内部版本号迭代**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增至 `"141"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_044.md`：本计划文档。
- `src/editor/visual/proxyInputProtocol.ts`
- `src/editor/visual/visualEditSession.ts`
- `src/editor/visual/visualNavigation.ts`
- `src/editor/visual/visualKeyboardController.ts`
- `src/editor/visual/passiveMathWidget.ts`
- `src/editor/visual/visualProxyAdapter.ts`
- `src/editor/visual/visualWidgetSession.ts`
- `src/editor/visual/visualSelectionRenderer.ts`
- `src/editor/visual/visualHandleController.ts`
- `src/editor/visual/visualRegionLocator.ts`
- `src/editor/visual/visualMathInteractions.ts`
- `tests/visual/visualFocusBridge.test.ts`
- `tests/visual/visualInputAndKeyboard.test.ts`
- `tests/visual/visualOverlayAndTouch.test.ts`

### 修改
- `src/editor/visual/visualMathWidget.ts`
- `src/editor/visual/visualSelectionOverlay.ts`
- `src/editor/visual/visualMathField.ts`
- `src/main.ts`：同步 `executeVisualDeleteSelectionIfInsideMath` 导入路径至 `visualEditSession.ts`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 更新为 `"141"`。

### 删除（被取代旧文件）
- `src/editor/visual/visualInputBridge.ts`
- `tests/visual/mobileVisualBridge.test.ts`

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run build` 全部通过，`eslint` 对所有改动文件零报错/警告，全库无 `visualInputBridge` 残留引用；
2. `src/editor/visual/` 下所有文件均控制在 300 行以内；
3. 新增单测覆盖 UTF-16 增补平面符号（`𝔸`）视觉退格/前删、`isVisualMathActive` 多实例隔离、空覆层隐藏胶囊以及全部既有视觉交互用例。

---

## 5. 回退方案

- 本次仅涉及 `src/editor/visual/` 内部模块拆分与上述 5 项局部缺陷修复，不改动持久化配置；如需回退，直接 `git checkout` 至 `140_pl_43` 并重新构建即可。
