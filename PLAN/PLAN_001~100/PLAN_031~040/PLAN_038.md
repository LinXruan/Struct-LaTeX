# PLAN 38 — 所见即所得移动端适配（快捷栏焦点保持与软键盘兼容）及显式公式末尾换行挂载修复

日期：2026-12-13

## 1. 需求与根因

1. **移动端开启所见即所得后，进入公式编辑状态快捷栏（Mobile Toolbar）消失**：
   - 核查 Obsidian 运行时 `app.js`：`MobileToolbar.prototype.update()` 监听 `window` 的 `focusin` / `focusout` 与 CM6 `focus` / `blur`，通过 `app.workspace.activeEditor?.editor?.hasFocus()` 决定快捷栏显隐（Android 叠加软键盘可见状态）。
   - Obsidian `Editor.prototype.hasFocus()` 委托给 `this.editorComponent.activeCM.hasFocus`，而 CodeMirror 6 严格检查 `root.activeElement == this.contentDOM`。
   - `VisualMathWidget` 将焦点切入内部隐藏 `<textarea class="sl-visual-proxy">` 后，`activeElement !== view.contentDOM` 导致 `editor.hasFocus()` 返回 `false`，触发 `MobileToolbar.hide()` 卸载快捷栏，并连带影响软键盘弹起时的自动滚入视口（`onResize`）与收起键盘按钮（`editor:toggle-keyboard`）。
2. **移动端软键盘与触控交互三处适配隐患**：
   - Android 软键盘按回车常发 `keydown(Unidentified)` + `beforeinput(insertLineBreak/insertParagraph)` / `input("\n")`，此前仅在 `keydown` 拦截 `event.key === "Enter"`，导致移动端软键盘回车漏插裸 `\n` 而非 `\\\n` / `\\`；
   - `proxyEl` 同时在 `beforeinput(deleteContentBackward)` 与 `input(raw.length === 0)` 触发 `executeVisualBackspace`，在 Android WebView 上 `beforeinput` 不可取消或 `preventDefault()` 被忽略时可能造成单次退格双删；
   - 点击非激活公式进入视觉模式时，`focusProxyIfWanted` 通过 `queueMicrotask` 异步聚焦，部分移动 WebView（如 iOS WKWebView）可能脱离同步用户手势导致不弹键盘；且 `proxyEl` `blur` 监听未排除 `relatedTarget` 位于 `.mobile-toolbar` 的情况。
3. **显式公式 `$$\n\sin\\\n|\n$$` 单击删除只删换行不删 `\\`**：
   - `src/parser/builder.ts` 中 `PLAN 10` 引入的 `resolveTrailingSpaceEnd` 在根级数学块末尾（`parent === undefined && i + 1 === endIdx`）遇到**首个** `\r`/`\n` 即截断。
   - 对于 `source = "\n\\sin\\\\\n\n"`（末尾 `whitespace` token 为 `"\n\n"`，`[7, 9]`），函数在 `idx = 0` 即返回 `7`，导致 `\\` 未吸收 `[7, 8]` 的公式内部换行：
     - 删除：光标在 `relPos = 8` 未命中 `\\` 触发区间 `[7, 7]`，退回原生单字符删除仅删 `\n`，留下 `$$\n\sin\\|\n$$`；
     - 跳转与所见即所得：`\\` 段的 `to = 7`，导致 `Tab`/`→` 落点与 `caretModel` 的第二行空单元格占位框偏移落在 `\n` 前而非新行行首 `8`。

---

## 2. 目标语义与方案

1. **Obsidian `Editor.hasFocus()` 焦点桥接（新增 `src/editor/visual/visualEditorFocusBridge.ts`）**：
   - 提供纯判定函数 `isVisualProxyFocusedInEditor(containerEl)`（跨窗口/无强 `instanceof` 依赖）：检查 `ownerDocument.hasFocus()` 且 `activeElement` 带有 `.sl-visual-proxy` 并位于该编辑器容器内。
   - 提供可安全卸载还原的 `VisualEditorFocusBridge`：对 Obsidian `Editor` 实现原型包装 `hasFocus()`（原 `hasFocus()` 为真直接返回，否则校验当前 `activeCM.dom ?? cm.dom ?? containerEl` 内是否聚焦于 `.sl-visual-proxy`），**绝不修改** CM6 自身的 `EditorView.prototype.hasFocus`。
   - 在 `src/main.ts` 的 `onload`（`onLayoutReady` 遍历现有 leaf + `active-leaf-change` 监听）及 `VisualMathWidget` / `enterRegionAtBoundary` 聚焦 `proxyEl` 前幂等挂载，在 `onunload()` 中完整还原并失活。
2. **移动端软键盘与触控适配（`src/editor/visual/visualInputBridge.ts`、`visualMathWidget.ts`、`visualMathField.ts`）**：
   - 在 `visualInputBridge.ts` 抽出 `executeVisualEnter(view, active)` 与纯判定函数 `classifyProxyBeforeInput` / `classifyProxyInput`：
     - `beforeinput` 命中 `deleteContentBackward` 或 `insertLineBreak`/`insertParagraph` 时，仅在 `event.cancelable` 为真时就地拦截执行并立微任务去重标记；不可取消时交由紧随的 `input` 事件统一执行一次，杜绝双删/双回车；
     - `input` 兜底识别 `deleteContentBackward` / `raw.length === 0`（退格）与 `insertLineBreak` / `insertParagraph` / 单纯换行符（回车转 `\\\n`/`\\`），遇到同次 `beforeinput` 已处理的去重标记时直接复位哨兵并返回。
   - `proxyEl` 增加 `enterkeyhint="enter"` 与 `inputmode="text"`；`blur` 监听放行 `relatedTarget` 落在 `.mobile-toolbar` 内的情况；`root` 补充 `click` 聚焦兜底，并在 `enterRegionAtBoundary` 由指针点击触发时在 `view.dispatch` 后同步聚焦已挂载的 `.sl-visual-proxy` 以保留移动 WebView 用户手势。
3. **根级数学块末尾空白统一改为仅保护「最后一个换行」（方案 2A，`src/parser/builder.ts`）**：
   - `resolveTrailingSpaceEnd` 改为从 `tok.text` 末尾反向查找最后一个行尾换行（`\r\n` 停在 `\r` 前，单独 `\n` 或 `\r` 停在其前），仅保护闭合定界符（`$$` / `\]`）自身的前导换行及同行缩进，让之前的所有同行空格与内部换行（含 `\\\n`）按统一空白模型自然挂载到前驱对象，零对象类型特判。
   - 同步更新 `REQUIRMENT.md` §1.2 与 §4.1 空白边界说明。
4. **内部版本号递增**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"134"` 递增至 `"135"`（保持发布版本 `1.1.2` 不变）。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_038.md`：本计划文档。
- `src/editor/visual/visualEditorFocusBridge.ts`：Obsidian `Editor.hasFocus()` 视觉代理焦点桥接与卸载清理。
- `tests/visual/mobileVisualBridge.test.ts`：`VisualEditorFocusBridge` 焦点判定/卸载还原与移动端 `beforeinput`/`input` 去重与回车转换单测。

### 修改
- `src/parser/builder.ts`：`resolveTrailingSpaceEnd` 改为仅在最后一个 `\r\n`/`\n`/`\r` 处截断。
- `src/editor/visual/visualInputBridge.ts`：抽出 `executeVisualEnter` 及 `beforeinput`/`input` 分类与去重辅助函数。
- `src/editor/visual/visualMathWidget.ts`：接入焦点桥接、软键盘 `beforeinput`/`input` 去重与回车转换、`.mobile-toolbar` 失焦保护、`click` 聚焦兜底与移动端输入属性。
- `src/editor/visual/visualMathField.ts`：透传焦点桥接回调，指针点击进入公式时同步聚焦 `.sl-visual-proxy`。
- `src/main.ts`：实例化并托管 `VisualEditorFocusBridge`（挂载至 `onLayoutReady` / `active-leaf-change` / `createVisualMathExtension`，并于 `onunload` 清理）。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"135"`。
- `tests/parser/structuralDelete.test.ts`、`tests/parser/structuralJump.test.ts`、`tests/visual/caretModel.test.ts`：更新 `$$\n123456\n|\n$$` 预期并补充 `$$\n\sin\\\n|\n$$`（含 LF/CRLF、空格、缩进）的删除、跳转与占位框对齐单测。
- `REQUIRMENT.md`：同步更新根级数学块末尾仅保护最后一个换行的空白规则描述。

---

## 4. 验证方式

1. **自动化校验**：`npm run typecheck`、`npm test`、`npm run lint`、`npm run build` 全部通过，且产物 `main.js` 未内联 `obsidian` / `@codemirror/*` / `@lezer/*`。
2. **真实 Obsidian 验收**：
   - 同步 `manifest.json`、`main.js`、`styles.css` 至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex\`；
   - 启动本地 Obsidian 实测：
     - 控制台零报错；
     - `$$\n\sin\\\n|\n$$` 单击 `Backspace` 一步变为 `$$\n\sin|\n$$`，`$$\n123456|\n$$` 退格仍保留 `\n$$`，所见即所得按 `Enter` 换行后空占位框对齐且退格一步撤销；
     - 进入/退出所见即所得时 `activeEditor.editor.hasFocus()` 在 `.sl-visual-proxy` 聚焦期间恒为 `true`，退出后正确交还 `contentDOM` 或失焦返回 `false`，不破坏原生正文输入、缩进、撤销栈与 IME。
   - 供用户在手机端实测进入所见即所得编辑后快捷栏持续显示、软键盘退格不双删、软键盘回车正常换行。

---

## 5. 回退方案

- 本次修改仅涉及 `src/editor/visual/*`、`src/parser/builder.ts`、`src/main.ts`、测试与文档，不涉及任何持久化配置格式变更；如需回退，直接 `git checkout` 相关文件并重新构建即可无损恢复至 `134_pl_37`。
