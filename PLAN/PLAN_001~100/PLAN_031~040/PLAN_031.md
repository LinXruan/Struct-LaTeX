# PLAN 31 — 基于嵌套解析树的彩虹括号与可视化取色配置

日期：2026-12-08

## 1. 需求与背景

- **需求**：基于插件现有的「词法分词 + 作用域配对栈 + `MathTree` 嵌套对象树」，新增**彩虹括号（Rainbow Brackets）**着色功能，并在设置界面提供单字段 Hex 颜色编码编辑（每个 Hex 词直接着自身颜色）、动态等数量嵌套括号实时预览，以及可内联展开的拖拽式 HSV 取色盘。
- **优势**：直接复用 `docCache`（`WeakMap<Text, ...>`）缓存的 `MathTree` 与可见数学区扫描，零重复解析即可天然识别 `\left(...\right)`、`\left....\right|`、`\{...\}`、`\langle...\rangle`、半开区间 `[0, 1)`、多槽命令（`\frac{}{}` / `\sqrt[]{}` 同层同色）以及已配对竖线 `|...|` / `∥...∥`，且强作用域错误隔离避免局部未闭合括号污染外层配色。

---

## 2. 目标语义与方案

1. **解析与着色语义（`src/parser/rainbowResolver.ts`）**：
   - 遍历 `MathTree` 中所有 `BracketObject`：
     - `delim` / `group` / `cmd` / `script` 参与着色与深度递增：每个槽位仅着色定界符区间 `[slot.openFrom, slot.openCoreTo)` 与 `[slot.bodyTo, slot.closeTo)`（`\left(` / `\right)` 整体着色；命令头 `\frac` / `_` / `^` 保持原语法色；同一命令多槽共享相同 `depth`）。
     - `env`（`\begin{...}...\end{...}`）不着色且不计入层级深度，其内部括号以相同 `depth` 起算。
     - 未配对括号在树中已降级为普通原子，保持原色（保留既有奇数竖线标红）。
   - 单趟 $O(N)$ DFS 产出严格升序、互不重叠的 `RainbowBracketSpan[]`。
2. **颜色存储与动态任意色阶渲染（`src/editor/rainbowBrackets.ts`、`src/editor/mathRegion.ts`）**：
   - 新增配置字段：`rainbowBracketsEnabled`（默认 `true`）与 `rainbowBracketColors`（默认 `"D98A16,AC65ED,2B8CEE,1FA662,E05896,12A4AE"`，明暗双主题亮度均衡的 6 色组合：琥珀金 / 兰花紫 / 蔚海蓝 / 翠玉绿 / 莓果粉 / 松石青）。
   - 将 `collectVisibleMathRegions` 从 `oddBarHighlight.ts` 上提至 `mathRegion.ts` 供两侧共享，命中同一 `docCache`。
   - CM6 `ViewPlugin` 按 `depth % colors.length` 循环分配预缓存的 `Decoration.mark({ class: "struct-latex-rb", attributes: { style: "--struct-latex-rb-color: #<HEX>" } })`，支持任意数量颜色且兼容多窗口；仅在 `docChanged || viewportChanged || settingChanged || forced` 更新，移动光标零开销。
3. **设置页彩色编码输入、动态预览与内联 HSV 取色盘（`src/settings/colorMath.ts`、`src/settings/rainbowColorSection.ts`、`src/settings/settingAboutAndSpecial.ts`）**：
   - 在「特殊设置」页新增独立「彩虹括号」分组卡片：启用开关 + 括号颜色编码输入区 + 实时嵌套括号预览 + 内联折叠式取色盘。
   - **彩色词输入框**：采用「透明前景自动高度 `<textarea>` + 同步着色底层 `<div>`」实现，每个合法 6 位 Hex 词直接显示自身颜色（按相对亮度在浅/深主题自动附加极轻 `text-shadow` 保证可读性），非法词标红波浪下划线；失焦时自动规整为大写无 `#` 逗号串（支持容错解析 `#`、小写、空格与中文逗号 `，`）。
   - **等数量嵌套括号预览**：`buildRainbowPreviewTex(colorCount)` 动态构造恰好含 `colorCount` 对嵌套括号的合法 LaTeX 表达式，并直接送入 `buildMathTree` + `collectRainbowBracketSpans` 实时渲染。
   - **内联 HSV 取色盘**：点击 `palette` 图标按钮在输入框正下方平滑展开/收起，包含纯 CSS 2D 饱和度/明度色板（Pointer Events 跨 PC/移动端顺滑拖拽指针）、横向色相滑条、预览色块、双向 6 位 Hex 输入框、**纯图标复制按钮**（Lucide `copy` → `check` + Notice，支持剪贴板降级）以及 **纯图标追加按钮**（`plus` 一键追加到末尾）；顶部附 `rotate-ccw` 恢复默认按钮。
4. **版本流水号递增**：`src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"125"` 递增至 `"126"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_031.md`：本计划文档。
- `src/parser/rainbowResolver.ts`：纯 AST 彩虹括号区间解析、Hex 色板分词/规整与动态 N 括号预览生成器。
- `src/editor/rainbowBrackets.ts`：CM6 彩虹括号 `ViewPlugin` 与 `refreshRainbowBracketsEffect`。
- `src/settings/colorMath.ts`：纯 HSV ↔ Hex 转换与 WCAG 相对亮度计算模块。
- `src/settings/inlineColorPicker.ts`：内联拖拽式 HSV 取色盘组件（2D 色板、色相条、双向 Hex 输入、纯图标复制与追加按钮）。
- `src/settings/rainbowColorSection.ts`：设置页「彩虹括号」卡片、彩色 Hex 词输入框与动态等数括号实时预览。
- `tests/parser/rainbowResolver.test.ts`：彩虹括号解析、色板解析规整、动态预览生成与色彩数学单测。

### 修改
- `src/editor/mathRegion.ts`：导出共享的 `collectVisibleMathRegions`。
- `src/editor/oddBarHighlight.ts`：复用 `mathRegion.ts` 的 `collectVisibleMathRegions`。
- `src/input/types.ts`：`PluginSettings` 与 `DEFAULT_PLUGIN_SETTINGS` 新增彩虹括号配置项。
- `src/main.ts`：注册彩虹括号编辑器扩展、配置加载兼容与 `onSpecialSettingsChanged` 联动刷新。
- `src/settings/settingAboutAndSpecial.ts`：接入「彩虹括号」卡片并将 `BUILD_TAG` 递增至 `"126"`。
- `src/i18n/types.ts`、`src/i18n/zh.ts`、`src/i18n/en.ts`：补充中英文文案键。
- `styles.css`：新增编辑器彩虹括号样式、彩色输入框双层样式、预览条与内联 HSV 取色盘样式（含移动端适配）。
- `tests/settings/toolbarAndI18n.test.ts`：补充彩虹括号默认配置断言与既有 i18n 键一致性覆盖。

---

## 4. 验证方式

1. **自动化校验**：运行 `npm run typecheck`、`npm test`、`npm run build`、`npm run lint` 全部通过，且 `main.js` 未内联外部依赖。
2. **真实 Obsidian 验证**：将 `manifest.json`、`main.js`、`styles.css` 同步至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex`，在真实 Obsidian（源码模式 + 实时预览模式、深色 + 浅色主题）验证多层级嵌套着色、`\left...\right` 整体着色、`\begin...\end` 排除、奇数竖线不冲突、彩色输入框编辑与失焦规整、动态 N 括号预览、拖拽取色盘与纯图标复制/追加/重置功能，确认控制台零报错。

---

## 5. 回退方案

- 若需回退，移除新增文件与 `main.ts` / `settingAboutAndSpecial.ts` / `types.ts` / `i18n` / `styles.css` 对应修改并重新构建即可恢复至原状；旧版 `data.json` 会安全忽略多余字段，不影响既有功能。
