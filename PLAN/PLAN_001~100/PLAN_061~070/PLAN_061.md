# PLAN 61 — 面向用户的双语 README 全面重构与 5 段式 Animated WebP 动态演示升级

日期：2026-12-16

## 1. 需求与根因

现有 `README.md` 与 `README.zh.md` 存在以下明显短板：
- **首屏冲击力弱、文案重复**：顶部为平铺的 `Features`（7 条）与 `Highlights`（5 条），二者高度重叠（解析树、双端适配、JS 接口重复描述），缺乏“3 秒抓住眼球”的动态演示与清晰层次。
- **演示素材陈旧**：仍使用旧版静态设置页截图（`assets/1.jpg`、`assets/2.png`、`assets/3.png`），完全未展示核心卖点（原地所见即所得公式编辑、解析树原子删除、JS 自定义输入引擎、四模式双向跳转）。
- **缺少上手指引**：未提供装完即可用的默认快捷键、代表性快捷输入示例、JS 规则示例与完整安装指引。
- **双端兼容约束**：Obsidian 社区插件详情页会清洗 `<video>` 标签且不解析 GitHub 专属的 `user-attachments` 裸视频链接；而无声 **Animated WebP** 作为标准 `<img>` 在 GitHub 网页端与 Obsidian 桌面/移动端社区插件浏览器均原生支持 24-bit 真彩自动循环播放，且体积远小于 GIF。

本计划彻底重构面向真实用户的中英文 README，并基于 `promo/` 宣传片工程（跳过前两幕品牌引导、不含结尾品牌幕，直入 Act 03–07 核心功能演示）独立导出 5 段英文版与 5 段中文版轻量化 Animated WebP 动图，同时清理全部 3 张旧截图。

---

## 2. 目标语义与方案

### 2.1 5 段式双语 Animated WebP 导出管道（`promo/`）
1. **新增独立 README 演示容器与场景支持**：
   - 新增 `promo/src/ReadmeDemoClip.tsx`：提供与正片一致的深空暗色渐变背景（静态光晕 + 静态淡雅数学符号 + 暗角，去除全屏随机漂移粒子，使帧间 WebP 压缩率提升 50%+ 且循环衔接零跳变），并支持独立渲染 Act 03–07。
   - 为 `Act03WysiwygLiveEdit`、`Act04SmartDelete`、`Act05JsSmartInput`、`Act06SmartJump` 增加可选 `standalone?: boolean` 属性（默认 `false`，完全不影响原有 8 幕完整宣传片）：独立导出时自动去掉 kicker 前缀旧编号（如 `02 · `），避免与 README 章节编号冲突。
   - 在 `promo/src/Root.tsx` 中注册 `ReadmeDemos` 文件夹下的 10 个独立 Composition（5 段 × `EN`/`ZH`），时长精准收束至每幕最终清晰定格帧：
     1. `Demo01-Wysiwyg-{EN,ZH}`（Act 03，894 帧 / 14.9s）：所见即所得四阶段闭环（输入 → 跳转 → 框选剪贴 → 删块）
     2. `Demo02-Delete-{EN,ZH}`（Act 04，390 帧 / 6.5s）：源码态解析树级单次退格原子删块对比
     3. `Demo03-JsInput-{EN,ZH}`（Act 05，450 帧 / 7.5s）：高上限 JS 自定义输入引擎（`sm0n` / `vdm<x>` / `jac<y,x>`）
     4. `Demo04-SmartJump-{EN,ZH}`（Act 06，390 帧 / 6.5s）：四模式双向智能光标跳转
     5. `Demo05-Extras-{EN,ZH}`（Act 07，246 帧 / 4.1s）：彩虹括号 / 括号自适应 / 行内悬浮预览 / `< 0.1 ms` 四卡巡礼
2. **新增自动化 WebP 渲染与压缩脚本**：
   - 新增 `promo/scripts/export-readme-demos.mjs` 与 Python 编码辅助脚本 `promo/scripts/encode-webp.py`（使用 `gemini` Conda 环境 Pillow 13）：
     - 调用 Remotion 按目标分辨率（`1152×648` 或 `1024×576`）与平滑帧率（`15–20 fps`）渲染每段帧序列至临时目录，随后编码为循环 Animated WebP 输出至仓库根目录 `assets/demo/`：
       - 英文：`demo-wysiwyg-en.webp`、`demo-delete-en.webp`、`demo-input-en.webp`、`demo-jump-en.webp`、`demo-extras-en.webp`
       - 中文：`demo-wysiwyg-zh.webp`、`demo-delete-zh.webp`、`demo-input-zh.webp`、`demo-jump-zh.webp`、`demo-extras-zh.webp`
     - 严格控制单图体积（Act 03 ≤ 3.5 MB，其余每段 ≤ 1.8 MB），确保 GitHub Camo 代理与 Obsidian 社区插件详情页均极速加载、零裂图；编码完成后自动清理临时帧目录。
   - 在 `promo/package.json` 增加 `"render:readme-demos"` 脚本，方便后续宣传片升级时一键刷新 README 动图。

### 2.2 旧资源清理
- 删除 `assets/1.jpg`、`assets/2.png`、`assets/3.png`，全库确认无残留引用。

### 2.3 面向用户的双语 README 架构重构（`README.md` 与 `README.zh.md`）
两份文档保持完全对称的高水准结构，引用各自语言版本的 5 张 Animated WebP（统一使用 `https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/...` 绝对路径，确保 GitHub 与 Obsidian 社区插件页双端完美渲染）：

1. **Hero 头部**：明暗主题自适应 SVG Logo + 一句话强定位副标题 + 精炼徽章（Latest Release、Obsidian Community Downloads、Desktop & Mobile 1.4+、AGPL-3.0）+ 语言切换 + 页内快速锚点。
2. **首屏演示（所见即所得动图直出）**：Hero 正下方直接展示第 1 段 `demo-wysiwyg-{en,zh}.webp`，3 秒建立核心认知。
3. **Why Parse Tree, Not Regex?（极简核心对比表）**：从嵌套稳定性、编辑形态、光标导航、结构删除、规则上限 5 个维度直击痛点。
4. **Core Features（分层展示 + 对应动图）**：
   - **1. Visual Math Editing (WYSIWYG)**（要点精讲，呼应首屏动图）
   - **2. Structural Atomic Deletion** + `demo-delete-{en,zh}.webp`
   - **3. Programmable Smart Input Engine**（194 条内置规则：162 纯替换 / 16 正则 / 16 JS，LaTeX & Unicode 双方言）+ `demo-input-{en,zh}.webp`
   - **4. 4-Mode Bidirectional Smart Jump** + `demo-jump-{en,zh}.webp`
   - **5. Built-in Polish**（彩虹括号 + HSV 取色盘、括号自适应伸缩、行内实时悬浮预览、`< 0.1 ms` 局部解析与双端/IME 零干扰）+ `demo-extras-{en,zh}.webp`
5. **Quick Start（30 秒上手速查）**：
   - 核对源码真实默认值的按键表（`Backspace`、`Tab`、`Shift+Tab`、点击/方向键进入渲染态编辑、临时源码切换）与精选内置快捷输入速查表（`$` / `$$`、`/`、`sq`、`it0+`、`sm0n`、`m[bpv]mn`、`vdm<x>`、`jac<y,x>`、`;a` 等）。
   - 可折叠 `<details>` JS 规则代码范例，展示 AST 上下文编程能力而不增加阅读负担。
6. **Installation & Compatibility**：社区插件市场安装步骤 + 一键跳转链接 + 手动安装步骤 + 兼容性提示（仅数学区生效、与其他按键插件冲突时可在设置自由改键）+ Feedback & License。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_061~070/PLAN_061.md`
- `promo/src/ReadmeDemoClip.tsx`
- `promo/scripts/export-readme-demos.mjs`
- `promo/scripts/encode-webp.py`
- `assets/demo/demo-wysiwyg-en.webp`、`demo-delete-en.webp`、`demo-input-en.webp`、`demo-jump-en.webp`、`demo-extras-en.webp`
- `assets/demo/demo-wysiwyg-zh.webp`、`demo-delete-zh.webp`、`demo-input-zh.webp`、`demo-jump-zh.webp`、`demo-extras-zh.webp`

### 修改
- `promo/src/Root.tsx`
- `promo/src/scenes/Act03WysiwygLiveEdit.tsx`、`Act04SmartDelete.tsx`、`Act05JsSmartInput.tsx`、`Act06SmartJump.tsx`
- `promo/package.json`
- `README.md`
- `README.zh.md`

### 删除
- `assets/1.jpg`
- `assets/2.png`
- `assets/3.png`

---

## 4. 验证方式

1. `promo/` 执行 `npm run typecheck`，确认新增 Composition 与属性改动零类型错误。
2. 运行导出管道生成全部 10 张 Animated WebP，核查每张图片尺寸、帧数、循环标记与文件体积（均低于 GitHub 5 MB 代理红线，推荐 Act 03 ≤ 3.5 MB、其余 ≤ 1.8 MB），并抽取中英文关键帧目检确认文字清晰、无编号残留、无转场残影、无裁切。
3. 核查 `README.md` 与 `README.zh.md` 所有相对/绝对链接、锚点与文件名拼写 100% 匹配，并全库搜索确认旧截图 `assets/1.jpg`、`2.png`、`3.png` 零残留引用。
4. 在仓库根目录执行 `npm run typecheck`、`npm test`、`npm run build`，确保主工程构建与全部单测全绿。

---

## 5. 回退方案

- 通过 `git checkout -- README.md README.zh.md assets/ promo/` 并删除 `assets/demo/`、`promo/src/ReadmeDemoClip.tsx`、`promo/scripts/export-readme-demos.mjs`、`promo/scripts/encode-webp.py` 即可完整回退至改动前状态。
