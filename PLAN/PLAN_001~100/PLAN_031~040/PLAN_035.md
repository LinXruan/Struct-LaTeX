# PLAN 35 — 修复视觉公式编辑四大核心缺陷（MathJax 安全类白名单、首次离屏渲染、边界真空带与单击全选冲突）

日期：2026-12-13

## 1. 根因分析（基于 `sources/129` 真机截图与 `obsidian-1.15.1.asar` 运行时核查）

1. **光标卡在公式正中央（标注类全被 MathJax `safe` 剥离）**：
   - Obsidian 内置 MathJax 4.1.3 启用 `safe` 扩展，其 `allow.classes = "safe"` 与 `classPattern = /^mjx-[-a-zA-Z0-9_.]+$/` 会按空格拆开并静默移除所有不以 `mjx-` 开头的 CSS 类名。
   - `PLAN 34` 注入的 `sl-o` / `sl-id-*` / `sl-sc-*` / `sl-ph*` / `sl-raw` 全部被过滤，`measureVisualGeometry` 查表为空，所有停靠点均退化至盒子中心。
2. **按 `→` 进入公式首帧变成空紫框，需再按一次 `→` 才渲染**：
   - `VisualMathWidget.toDOM()` 同步调用 `renderWidgetMath()` 时节点尚未插入 DOM（`root.isConnected === false`），`apply()` 内的 `if (!root.isConnected) return;` 直接跳过了首次渲染，直到下一次按键触发 `updateDOM()` 才补渲染。
3. **光标靠近公式外边缘时源码与底部预览闪烁暴露**：
   - Obsidian Live Preview 按闭区间 `[blockFrom, blockTo]` 撤掉渲染并露出源码（块级另挂 `.math.math-block.cm-embed-block` 预览）；我们的 `visualField` 仅接管内区间 `[contentFrom, contentTo]`，导致 `pos === blockFrom` 与 `pos === blockTo` 出现 1 字符真空带。
4. **单击已渲染公式触发 Obsidian 默认全选展开源码**：
   - 桌面端 Obsidian 单击 `.math` 时由 `zh()` → `Zp.selectElement()` 派发非空全选 `{ head: contentFrom, anchor: contentTo }`；我们原 `mousedown` 直接放行给 Obsidian，导致 `visualField` 命中 `!sel.empty` 放弃接管，整段公式展开成被全选源码。

---

## 2. 修复方案

1. **统一 `mjx-sl-*` 安全前缀**：
   - 将所有 `\class` 标注类统一改为 `mjx-sl-o`、`mjx-sl-id-*`、`mjx-sl-sc-*`、`mjx-sl-ph`、`mjx-sl-ph-*`、`mjx-sl-sp-*`、`mjx-sl-raw`，原生符合 MathJax `classPattern` 白名单；同步更新 `geometryMap.ts`、`styles.css` 与单测。
2. **修复 `toDOM` 首次离屏渲染 + 预热 MathJax**：
   - `apply()` 不再以 `!root.isConnected` 阻断 `renderTexToElement` 离屏写入 `contentEl`，仅在挂载后的 `requestAnimationFrame` 几何测量中校验 `root.isConnected`；插件启用视觉扩展时主动调用 `ensureMathJax()` 预热，避免首次进入异步空白。
3. **消除外边缘真空带（被动纯渲染层 + 独立块级 `$$` 一步进出）**：
   - 新增轻量 `PassiveMathWidget`（无紫框、无视觉光标、不抢焦点，仅做与 Obsidian 一致的纯渲染）：当光标落在行内/块级公式外边缘 `blockFrom` 或 `blockTo` 时，自动覆盖 `[blockFrom, blockTo]` 防止源码暴露，块级同时经 CSS 隐藏 Obsidian 冗余底部预览。
   - 对独立成行的块级 `$$...$$`：从上一行末尾按 `→` 或下一行行首按 `←` 时直接一步落入公式首/末停靠点；从块级首/末停靠点按 `←`/`→` 退出时直接落回上一行行尾/下一行行首，避免在 `|$$` 处多按一次键。
4. **捕获阶段拦截单击公式**：
   - 在 `view.contentDOM` 注册捕获阶段（`capture: true`）`mousedown` 与 `click` 监听（放行块右上角 `.edit-block-button`），命中非活动 `.math` / `.math-block` / `.sl-passive-math` 时通过 `view.posAtDOM()` 定位 `MathRegion`，直接 `preventDefault()` + `stopPropagation()` 阻断 Obsidian 全选展开，记录点击坐标 `(clientX, clientY)` 并派发折叠光标进入该公式，由 `VisualMathWidget` 立即精准落标至所点字符。
5. **版本更新**：
   - 内部版本号 `BUILD_TAG` 由 `"129"` 递增至 `"130"`；按用户要求将发布版本升级至 `1.1.2`（同步更新 `manifest.json`、`package.json`、`package-lock.json`、`versions.json`）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_035.md`：本计划文档。

### 修改
- `src/visual/caretModel.ts`：标注类前缀改为 `mjx-sl-*`。
- `src/visual/renderTexBuilder.ts`：注入类前缀改为 `mjx-sl-*`。
- `src/editor/visual/geometryMap.ts`：查询与匹配前缀改为 `mjx-sl-*`。
- `src/editor/visual/visualMathWidget.ts`：修复 `toDOM` 离屏跳过渲染缺陷，新增轻量 `PassiveMathWidget`。
- `src/editor/visual/visualInputBridge.ts`：独立块级 `$$` 左右退出直接落回上下行，避免停在 `|$$`。
- `src/editor/visual/visualMathField.ts`：补全外边缘被动渲染防露源码、跨行一步进入独立 `$$` 块、捕获阶段拦截单击公式精准落标、启动预热 `ensureMathJax()`。
- `styles.css`：更新 `.mjx-sl-ph` / `.mjx-sl-raw` 选择器，补充被动渲染块隐藏 Obsidian 冗余预览样式。
- `tests/visual/caretModel.test.ts`、`tests/visual/renderTexBuilder.test.ts`：同步更新 `mjx-sl-*` 断言并补充安全白名单格式校验。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"130"`。
- `manifest.json`、`package.json`、`package-lock.json`、`versions.json`：发布版本升级至 `1.1.2`。

---

## 4. 验证方式

1. **自动化校验**：`npm run typecheck`、`npm test`、变更文件 `eslint`、`npm run build` 全部通过，产物 `main.js` 未内联外部依赖。
2. **同步部署至测试仓库**：将 `manifest.json`、`main.js`、`styles.css` 同步至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex` 供用户真机验收：
   - 行内与块级按 `→`/`←` 进出全程不暴露源码、不出现空紫框；
   - 光标精准贴合每个字符/上下标/分式/括号边界与高度；
   - 单击任意已渲染行内或块级公式直接激活视觉光标并落在点击字符处，不再触发 Obsidian 默认全选源码。

---

## 5. 回退方案

- 本次修改仅限 `src/visual/`、`src/editor/visual/`、`styles.css` 与版本元数据，不涉及持久化数据结构；若需回退，直接 `git checkout` 相关文件并重新构建即可。
