# PLAN 34 — 纯粹隐藏源码的所见即所得公式编辑（Visual Math Editing 统一架构）

日期：2026-12-13

## 1. 需求与背景

当前插件已建成基于 `MathTree` 的结构化解析树、四向光标跳转、结构化整体删除与三轨智能输入引擎，但编辑活动公式时仍直接暴露原始 LaTeX 源码。目标是在 Obsidian Live Preview 中实现类似 MathType 体验的**隐藏源码所见即所得公式编辑**（纯键盘转换输入，默认开启），同时恪守“最少改动、零状态机、一个架构管到底”的设计理念：

1. **统一架构覆盖全场景**：同一套管线同时服务行内公式（`$...$` / `\(...\)`）与块级公式（`$$...$$` / `\[...\]`），通过 Widget 内置跟随视觉光标的 1px 透明 `<textarea>` 代理输入，统一兼容桌面键盘、移动端软键盘与中文 IME。
2. **唯一露出公理**：解析树认出的合法结构自动隐藏源码并由 MathJax 4 CHTML 渲染；未认出或结构不完整的对象（手打半截命令 `\al`、缺参 `\frac`、无花括号 `\frac12`、未配对括号、悬空 `_`/`^`、`\`）原地原样露出源码文本，拼全后自动转渲染态，零额外状态机。
3. **零破坏复用既有能力**：不改动 `src/parser/*` 解析树与删除/跳转语义；`x_2` 无花括号上下标复用 CM6 原生 `selection.assoc`（`-1` 槽内矮光标 / `1` 槽外高光标）区分并在输入时原子升级为 `x_{2...}`；`Enter` 统一插 `\\` 换行；公式边界左右方向键支持平滑步入/步出；活动公式进入视觉模式时自动让位行内悬浮预览窗。
4. **`cases` / 矩阵本期不做专门网格定制**：`&` 与 `\\` 原样透传给 MathJax 正常渲染与换行，留待后续计划细化单元格操作。

---

## 2. 目标语义与方案

### 2.1 纯逻辑层（零 Obsidian / DOM 依赖）

1. **光标停靠点模型（`src/visual/caretModel.ts`）**：
   - 基于现有 `MathTree` 先序展开 `CaretStop[]`（停靠序列与 `JumpSegment` 严格对齐），记录 `offset`、`assoc`、所属槽位、左右邻接对象标记（含 `Host → Dependent` 聚合右边界）及空槽占位标记。
   - 识别无花括号上下标 `WordObject`（`_2`、`^n`、`_\alpha`），展开为虚拟槽停靠点：槽前（`assoc: 1`）→ 槽首（`assoc: 1`）→ 槽尾（`assoc: -1`）→ 槽后（`assoc: 1`）；在槽内键入时由 `planBracelessScriptUpgrade` 规划单步原子升级事务（`x_2` → `x_{23}`）。
   - 支持 `\text{...}` 文本槽内空白字符步进。
   - 提供 `findCaretStopIndex` 与 `stepCaretStop` 供 `←`/`→` 导航与停靠点吸附。
2. **注释化渲染 TeX 生成器（`src/visual/renderTexBuilder.ts`）**：
   - 安全检查：遇到 Plain TeX 中缀命令（`\over` / `\choose` / `\atop` 等）或宏定义（`\def` / `\newcommand` 等）返回 `{ ok: false }`，使该块自动回退至源码编辑。
   - 为每个可渲染对象注入 `\class{sl-o sl-id-<id>}{...}` 以便渲染后 DOM 几何测量；空槽注入 `\class{sl-ph sl-ph-<slotKey>}{\phantom{x}}`（虚线占位框）；不可独立渲染/降级/缺参对象统一按 `\class{sl-o sl-raw sl-id-<id>}{\text{\texttt{...}}}` 原地露出文字。
   - 上下标、`'`、`\limits`/`\nolimits` 直接附着宿主不破坏 TeX 核连接；`\displaystyle` 等作用域开关及 `&`/`\\` 原样透传不加组包裹；`\textcolor`/`\color` 首槽颜色名原样透传；Unicode 数学符号经 `dialectConverter` 转为 MathJax 可识别 LaTeX。

### 2.2 CM6 视觉集成层（`src/editor/visual/`）

1. **几何测量与导航（`geometryMap.ts`）**：
   - 渲染后读取 `.sl-o` / `.sl-sc` / `.sl-ph` 的相对 `DOMRect`，计算任意 `CaretStop` 的视觉光标矩形 `(left, top, height)`（上下标与分式自动适配高度）。
   - 提供点击最近停靠点命中 `hitTestCaretStop` 与几何 `↑`/`↓` 换行导航 `findVerticalCaretStop`。
2. **透明输入代理与规则桥接（`visualInputBridge.ts`）**：
   - 统一接收 `<textarea>` 的 `keydown`、`beforeinput`/`input`、`compositionstart`/`compositionend`、`paste`。
   - 直接复用抽出的 `smartInput`、`smartJump`（含四向快捷键与输入触发规则）、`smartBackspace`（含触发规则）及 CM6 `undo`/`redo`；无花括号上下标槽内输入自动原子补花括号；`Enter` 在块级插入 `\\\n`、行内插入 `\\`；保留安卓虚拟键盘退格兼容（哨兵字符 + `deleteContentBackward`）。
3. **复用的替换小部件（`visualMathWidget.ts`）**：
   - `VisualMathWidget extends WidgetType` 实现 `toDOM` / `updateDOM` / `destroy` / `ignoreEvent() => true`：同块内容或光标更新通过 `updateDOM` 原地复用 DOM 与 `<textarea>`，不丢焦点、不中断 IME；纯光标移动跳过 MathJax 重渲染，仅更新视觉光标 div 位置。
   - 渲染结果若包含 `mjx-merror`，自动派发 `visualMathFallbackEffect` 将该块无痛回退源码编辑。
4. **统一状态场与边界接管（`visualMathField.ts`）**：
   - 单一 `StateField` 在 Live Preview、非只读、单空选区、光标位于已闭合数学块时提供 `Decoration.replace({ widget, block })`，同时覆盖行内与块级公式。
   - 接管公式外边缘的 `ArrowRight`（进入首个停靠点）与 `ArrowLeft`（进入末个停靠点），并记录点击非活动 Obsidian 渲染公式时的指针坐标以精准落标。
   - 块级公式视觉激活时为 `view.dom` 添加标记类，经 CSS 隐藏 Obsidian 下方冗余预览框；同时 `inlineMathPreview` 检测视觉模式激活时自动让位。

### 2.3 设置项、国际化与版本

- `PluginSettings` 新增 `visualMathEnabled: boolean`（默认 `true`），在「设置 → 特殊设置」提供启停开关并支持即时刷新。
- `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"128"` 递增至 `"129"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_034.md`：本计划文档。
- `src/visual/caretModel.ts`：纯光标停靠点模型与无花括号上下标升级规划。
- `src/visual/renderTexBuilder.ts`：纯注释化渲染 TeX 生成器与安全检查。
- `src/editor/visual/geometryMap.ts`：DOM 几何测量、光标矩形计算、点击命中与 `↑`/`↓` 几何导航。
- `src/editor/visual/visualInputBridge.ts`：透明 `<textarea>` 输入/键盘/IME/剪贴板桥接层。
- `src/editor/visual/visualMathWidget.ts`：支持 `updateDOM` 原地复用的 MathJax 交互渲染小部件。
- `src/editor/visual/visualMathField.ts`：统一行内/块级替换装饰 `StateField` 与边界进入处理。
- `tests/visual/caretModel.test.ts`：停靠点模型与无花括号上下标升级单测。
- `tests/visual/renderTexBuilder.test.ts`：注释化渲染 TeX、露出公理与安全回退单测。

### 修改
- `src/input/dialectConverter.ts`：导出单 Token Unicode→LaTeX 转换辅助函数供渲染层复用。
- `src/editor/smartInput.ts`：导出可复用的单次文本与快捷键处理入口。
- `src/editor/smartJump.ts`：导出可复用的输入触发跳转入口。
- `src/editor/smartBackspace.ts`：导出可复用的输入触发删除入口。
- `src/editor/inlineMathPreview.ts`：视觉模式激活时自动让位悬浮预览。
- `src/input/types.ts`：`PluginSettings` 增加 `visualMathEnabled`（默认 `true`）。
- `src/settings/settingAboutAndSpecial.ts`：新增视觉公式编辑开关，`BUILD_TAG` 递增至 `"129"`。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：新增中英文配置文案。
- `src/main.ts`：注册 `createVisualMathExtension`、设置读写与即时刷新。
- `styles.css`：新增视觉公式容器、虚线占位框、视觉光标、透明输入代理、露出源码样式及块级冗余预览隐藏规则。

---

## 4. 验证方式

1. **自动化校验**：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build` 全部通过，且产物 `main.js` 未内联 `obsidian` / `@codemirror/*` / `@lezer/*`。
2. **真实 Obsidian 实测**（同步至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex` 后启动 `D:\Install\Obsidian\Obsidian.exe` 验证）：
   - 控制台零报错；
   - 行内 `$...$` 与块级 `$$...$$` 编辑时始终保持隐藏源码的渲染态，点击与 `←`/`→` 可平滑进出，光标位置与高度准确（含分式、根式、上下标、`\sum\limits_{i=1}^{n}`、`\left(...\right)`）；
   - `\class` 包裹前后公式排版间距与上下标不走样；
   - 输入规则（`/`、`sq`、`;a`、`$`）、`Tab` 跳转、`Backspace` 结构删除、`Enter` 换行、`x_2` 进槽续输升级 `x_{23}`、`Ctrl+Z` 撤销均正常；
   - 手打 `\al` / `\frac` / `\frac12` / 未配对 `{` 原地露出源码，补全后自动变渲染态；`\over` 等自动回退源码不崩溃；
   - 透明 `<textarea>` 持有焦点期间 Obsidian 编辑器状态、撤销/重做、切换源码模式正常，不破坏正文原生编辑。

---

## 5. 回退方案

- 新功能完全封装于新增模块并受 `visualMathEnabled` 开关控制，未破坏现有解析树、规则库与数据格式；如需回退，关闭设置开关即可恢复传统源码编辑，或直接 `git revert` 本次提交并重新构建。
