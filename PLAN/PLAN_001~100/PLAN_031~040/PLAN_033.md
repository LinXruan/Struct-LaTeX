# PLAN 33 — 修复移动端设置页闪屏与二级页面动画掉帧（单 Modal 内部页面栈 + 常驻合成层横向过渡）

日期：2026-12-09

## 1. 需求与根因

基于 Android 真机现象反馈与 Obsidian 移动端运行时源码核查（`obsidian.asar` 1.11.7 与 `obsidian-1.15.1.asar`），当前移动端设置导航存在两类核心渲染缺陷：

1. **主设置页进入任意一级子页时闪屏（新页滑到顶后消失 0.x 秒露出下层主设置页，再重新出现）**：
   - 当前 [settingPageModal.ts](../../../src/settings/settingPageModal.ts) 直接让 `SettingsSubPageModal extends Modal` 继承 Obsidian 移动端默认的底部 Sheet 弹入动画（`animateOpen()` → `Dl()` / `vl()`）与 `dimBackground` 半透明遮罩；
   - 在 Obsidian ≤ 1.11 中，`vl()` 仅在 250ms 过渡期间靠 `transform` 临时将 `modalEl` 提升至 GPU 合成层，到达顶端触发 `transitionend` 时调用 `fl()` 立即清空 `transition`，同时 `body.removeClass("hide-cursor")` 引发样式重算；由于 `.modal.struct-latex-page-modal` 未维持常驻 GPU 合成层，Android Chromium WebView 在此刻瞬间销毁其 GPU 图层并重新光栅化；
   - 而下层 Obsidian 原生 `SettingModal` 的 `.vertical-tab-content` 带有 `will-change: transform`（常驻显存 GPU 层），在 1 级页面降层重光栅化的短暂窗口内，下层主设置页直接透出屏幕，造成「到顶后突然消失再重现」的闪屏。
2. **「光标跳转」二级设置页及重列表页入场动画掉帧**：
   - 每进一级子页都新开一个全屏 `Modal` 压栈，进入二级页时 `document.body` 中同时存活并绘制 3 层完整全屏弹窗（`SettingModal` + 1 级 + 2 级），叠满全屏 `.modal-bg` 淡入与 `.mod-dim` 阴影（Overdraw × 3）；
   - `onOpen()` 内同步构建整页 DOM（如「智能输入」一次性创建 194 条规则行与 388 个 SVG 且 `LazyMathPreviewManager` 在入场途中抢占主线程；「光标跳转」二级页同步构建表单与触发规则工具栏），紧接 `Dl()`/`vl()` 两次强制同步回流（`offsetHeight`），导致首帧光栅化吞噬动画前几帧。
3. **附带移动端样式兼容问题**：
   - [styles.css](../../../styles.css) 使用 `env(safe-area-inset-*)` 而非 Obsidian 移动端注入的 `var(--safe-area-inset-*)`；
   - Obsidian 1.15+ 将弹窗关闭按钮类名由 `.modal-close-button` 改为 `.modal-header-button`，原选择器未能隐藏新版关闭按钮。

---

## 2. 目标语义与方案

采用**单 `Modal` 托管内部页面栈 + 常驻 GPU 合成层横向推入动画 + 重列表首屏错峰渲染**方案：

1. **单 `Modal` 页面栈托管（重构 `src/settings/settingPageModal.ts`）**：
   - 无论移动端下钻 1 级、2 级（光标跳转详情）还是 3 级（规则/触发器编辑器），全局至多仅打开 **1 个**宿主 `MobilePageHostModal extends Modal`；
   - 覆写 `close()`：栈深度 `> 1` 时在宿主内弹出顶层页面而不关闭 `Modal`（兼容 Obsidian ≤ 1.11 的 `Am.last().close()` 与 1.15+ 的 `$r.back() → onHistoryBack() → close()`，Android 系统返回手势与 `Esc` 仍逐级回退，且不影响上层原生 `Menu` 与导出/导入/重置确认 `Modal`）；栈深度为 `1` 时才调用 `super.close()` 返回插件设置首页；
   - 在构造函数内即设置 `shouldRestoreSelection = false`、`dimBackground = false` 并挂载 `.struct-latex-page-modal-container` / `.struct-latex-page-modal`，关闭 `.modal-bg` 与全屏 `.mod-dim` 阴影。
2. **自控横向滑动过渡与零降层闪屏**：
   - 覆写 `animateOpen()` 与 `animateClose()`，完全绕开 Obsidian 原生 `Dl()`/`vl()`/`y6()` 底部弹窗动画与 `body.hide-cursor` 切换；
   - 宿主 `.modal.struct-latex-page-modal` 与栈内每页 `.struct-latex-mobile-page` 永久保留 GPU 合成层提示（`transform: translate3d(0, 0, 0); will-change: transform; backface-visibility: hidden; contain: layout style paint`），动画结束仅移除 `transition` 类、绝不撤掉合成层，彻底消除 `transitionend` 降层闪屏；
   - 推入新页采用**双 `requestAnimationFrame`（首帧离屏光栅化上传 GPU 后再启动 200ms `translate3d(100%, 0, 0) → translate3d(0, 0, 0)` 横向滑入）**，底页轻微视差左移（`-18%`），过渡完成后对被遮挡下页添加 `.is-covered`（`visibility: hidden; pointer-events: none`，消除多层 Overdraw 同时保留 `scrollTop`）；
   - 退出当前页时在滑出前即解除底页 `.is-covered` 并提前刷新父页摘要（`onAfterClose` / `onEmpty`），滑出途中即可看到最新状态且无退场后重绘闪动；连续快速返回或 `closeAll()` 时同步收尾在途动画，保证无残影、无孤儿节点；自动遵循 `prefers-reduced-motion: reduce` 与平板端无动画回退。
3. **重列表首屏错峰渲染与预览暂停（`src/settings/mathPreview.ts`、`src/settings/settingRuleList.ts`、`src/settings/settingTab.ts`）**：
   - `LazyMathPreviewManager` 新增 `setPaused(paused: boolean)`，入场动画期间暂停触发 `MathJax` 渲染队列，入场完成后立即排空可见区预览；
   - `RuleListController` 支持首屏限量同步渲染（如前 12 行铺满手机首屏）+ 其余未缓存行在 `afterEnter` 后按 `requestAnimationFrame` 分批追加（通过 `renderToken` 防止筛选/关闭竞态），避免「智能输入」页入场主线程卡顿。
4. **移动端安全区与 1.15+ 样式兼容（`styles.css`）**：
   - 顶栏与正文内边距改用 `max(var(--safe-area-inset-top/bottom, 0px), env(safe-area-inset-top/bottom, 0px))`；
   - 同步隐藏 `.modal.struct-latex-page-modal > .modal-header-button` 与 `.struct-latex-page-modal-container > .modal-bg`；
   - 为 `.struct-latex-nav-row` 增加 `-webkit-tap-highlight-color: transparent`。
5. **内部版本号递增**：`src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 由 `"127"` 递增至 `"128"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_031~040/PLAN_033.md`：本计划文档。
- `src/settings/mobileTransition.ts`：纯过渡调度辅助模块（双 `rAF` 离屏首帧等待、`transform` `transitionend` 监听兜底、可取消单飞过渡与 `prefers-reduced-motion` 检测）。
- `tests/settings/mobileTransition.test.ts`：移动端过渡调度（双 `rAF`、事件过滤、快速打断幂等收尾）自动化单测。

### 修改
- `src/settings/settingPageModal.ts`：重构为单 `Modal` 内部页面栈（`MobilePageHandle`、`MobileModalStack`），自控常驻合成层横向进出场动画、下层遮挡隐藏、快速连退保护与 `afterEnter` 生命周期回调。
- `src/settings/mathPreview.ts`：`LazyMathPreviewManager` 新增 `setPaused(paused)` 控制动画期暂停与结束后自动排空。
- `src/settings/settingRuleList.ts`：`RuleListController` 支持首屏同步行数上限与 `afterEnter` 后 `rAF` 分批追加未缓存规则行及 `setPreviewsPaused()` 透传。
- `src/settings/settingTab.ts`：适配 `MobilePageHandle`（`afterEnter` 错峰回调与独立 `page.close()`），清理已不再使用的多弹窗耦合逻辑。
- `src/settings/settingAboutAndSpecial.ts`：将 `BUILD_TAG` 由 `"127"` 递增至 `"128"`。
- `styles.css`：更新移动端全屏宿主 Modal 与内部页面栈合成层样式、横向过渡状态类、遮挡隐藏类、安全区变量与 Obsidian 1.15+ 关闭按钮隐藏规则。

---

## 4. 验证方式

1. **自动化校验**：执行 `npm run typecheck`、`npm test`、`npm run build`、`npm run lint` 全绿，确认 `main.js` 未内联 `obsidian` / `@codemirror/*` / `@lezer/*`。
2. **构建同步**：将 `manifest.json`、`main.js`、`styles.css` 同步至 `C:\Users\Administrator\Desktop\TestObsidian\.obsidian\plugins\struct-latex`，供后续部署到手机端由用户真机验证：
   - 首页点入「智能输入」「结构删除」「光标跳转」「特殊设置」「关于」均平滑横向滑入，到达左边缘后零闪屏、不露底页；
   - 「光标跳转」进入 4 个二级详情页及再进入触发规则编辑器动画流畅无掉帧，返回时父页状态即时更新且 Android 系统侧滑返回逐级生效；
   - 「智能输入」194 条规则首屏即刻可见、滑入流畅、结束后自动补齐剩余列表与 MathJax 预览。

---

## 5. 回退方案

- 本次仅修改 `src/settings/` 设置页导航/渲染控制与 `styles.css`，不涉及 `data.json`/`rules.json`/`trigger.json` 数据结构与编辑器核心功能；若需回退，直接 `git checkout` 本次涉及文件并重新执行 `npm run build` 即可完整还原。
