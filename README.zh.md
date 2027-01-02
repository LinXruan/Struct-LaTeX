<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo-light.svg" />
    <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo.svg" alt="Struct LaTeX" width="340" />
  </picture>
</p>

<p align="center">
  <strong>面向 Obsidian 的结构化 LaTeX 编辑插件——由实时解析树驱动，而非脆弱的正则。</strong>
</p>

<p align="center">
  <a href="https://github.com/LinXruan/Struct-LaTeX/releases">
    <img src="https://img.shields.io/github/v/release/LinXruan/Struct-LaTeX?style=flat-square&color=7C3AED" alt="最新版本" />
  </a>
  <a href="https://community.obsidian.md/plugins/struct-latex">
    <img src="https://img.shields.io/badge/Obsidian-%E7%A4%BE%E5%8C%BA%E6%8F%92%E4%BB%B6-8B5CF6?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian 社区插件" />
  </a>
  <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-%E6%A1%8C%E9%9D%A2%E7%AB%AF%20%26%20%E7%A7%BB%E5%8A%A8%E7%AB%AF%20(1.4%2B)-0EA5E9?style=flat-square" alt="桌面端与移动端" />
  <a href="https://github.com/LinXruan/Struct-LaTeX/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/License-AGPL--3.0-2EA44F?style=flat-square" alt="AGPL-3.0 协议" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/LinXruan/Struct-LaTeX/blob/main/README.md">English</a> · <strong>简体中文</strong>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#核心功能">核心功能</a> · <a href="#快速上手">快速上手</a> · <a href="#安装方式">安装方式</a> · <a href="#兼容性与使用提示">兼容说明</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-wysiwyg-zh.webp" alt="Struct LaTeX 所见即所得公式编辑演示" width="840" />
  <br />
  <sub><strong>真正的原地所见即所得公式编辑（WYSIWYG）</strong>——无需退回源码，直接在渲染态中完成输入、跨槽跳转、框选剪贴与整块秒删。</sub>
</p>

> 仅在数学公式区域（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`）局部解析生效，响应低于 `0.1 ms`；支持任意深度嵌套，绝不干扰正文写作与中文输入法。

---

## 为什么是解析树，而非正则？

传统数学辅助插件通常依赖数百条扁平正则进行字符串匹配，一旦遇到多层嵌套的括号、分式、根式与环境就容易发生规则冲突或误截断。**Struct LaTeX** 在编辑时将当前公式实时构建为轻量的 **词法分词 → 作用域配对栈 → 对象关系树**，带来正则引擎无法企及的编辑体验：

| 对比维度 | 普通编辑 / 传统正则插件 | Struct LaTeX（解析树引擎） |
| :--- | :--- | :--- |
| **深层嵌套公式** | 易产生规则冲突与层数上限 | **无限深度嵌套**，精准识别所有括号与多槽命令 |
| **编辑视觉体验** | 光标一进入公式就跳回大片源码 | **原地所见即所得渲染编辑** + 一键临时切回源码 |
| **删除公式结构** | 狂敲退格键，稍不留神删残括号报错 | **单次 <kbd>Backspace</kbd>** 原子整块秒删矩阵、分式、根式与括号 |
| **公式内光标导航** | 依赖一次性 `$0` 占位符，跳出即失效 | **四模式双向智能跳转**，对**任意已有/粘贴公式**随时生效 |
| **自定义输入上限** | 局限于静态文本或单行正则替换 | **194 条内置规则** + 可读解析树上下文的 **JavaScript 接口** |

---

## 核心功能

### 1. 所见即所得公式编辑（WYSIWYG）

在 Obsidian 实时预览模式下保持行内与块级公式原地渲染编辑，告别源码与预览反复闪烁切换（见页首演示）：

- **类 MathType 二维光标与选区**：支持点击或方向键（`←` / `→`）步入公式、拖拽框选渲染结构，并在移动端深度适配**水滴触摸手柄**与悬浮操作栏。
- **渲染态完整闭环**：智能输入（`it0+`、`/`、`sq` 等）、四模式跳转、剪切/复制/粘贴与单次退格删块全部在渲染态中原生生效。
- **一键临时源码模式**：随时点击悬浮胶囊中的「源码」按钮临时查看或微调原始 TeX，改完丝滑回到渲染态。

---

### 2. 解析树级结构删除

不再反复狂敲 <kbd>Backspace</kbd>，也不会留下残缺的 `\end{pmatrix}` 导致整块公式报错。光标位于任意完整结构之后按一次 <kbd>Backspace</kbd>，即可沿解析树层级精准整块清除：

- 原子级整块删除**矩阵与环境**（`\begin{...}...\end{...}`）、**分式**、**根式**、**上下标**（`^{...}` / `_{...}`）、**成对括号**（完整支持 `\left...\right`）与**命令**。
- 作为**单步原子事务**提交，按一次 <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Cmd</kbd>+<kbd>Z</kbd> 即可完整撤回整个被删结构。
- 支持自定义按键、输入触发规则与**移动端工具栏快捷按钮**。

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-delete-zh.webp" alt="解析树级结构删除演示" width="840" />
</p>

---

### 3. 极高上限的智能输入引擎

开箱内置 **194 条精选规则**（162 条纯替换 · 16 条正则 · 16 条 JavaScript），覆盖希腊字母、自适应定界符、5 模式大型算子、高阶微积分与动态符号矩阵；支持分组检索、拖拽调整优先级与 `rules.json` 导入导出。

- **三种规则形态**：纯替换（`$0` 定位光标）、正则替换（`$1`/`$2` 捕获组），以及可读取完整实时解析树上下文（`ctx.prevObject`、`ctx.currentSlot`、`ctx.helpers.expandTemplate` 等）的 **JavaScript 规则**。
- **三种触发模式**：键入自动触发、触发词 + 确认键（<kbd>Space</kbd> / <kbd>Tab</kbd> / <kbd>Enter</kbd>）、快捷键 / 二段式组合键（Chord）。
- **双方言输出与上下文守卫**：支持全局切换**标准 LaTeX** / **Unicode 符号** / **按规则定义**输出；内置词边界、`\text{...}` 文本槽、`\command` 命令输入与 `\begin{...}` 环境名守卫，杜绝误触发。
- **规则编写文档与 AI 一键生成**：提供完整的 [rules.json 编写规范与 JS API 文档](https://github.com/LinXruan/Struct-LaTeX/blob/main/docs/rules-guide.zh.md)，并在设置页「智能输入」内支持离线查阅、一键复制规范发给 AI 自动生成规则，以及安全的追加合并导入。

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-input-zh.webp" alt="JS 自定义智能输入引擎演示" width="840" />
</p>

---

### 4. 四模式双向智能光标跳转

彻底告别跳出就失效的一次性 `$0` 静态占位符——Struct LaTeX 直接依据实时解析树计算边界，**对任何历史公式或粘贴进来的公式随时都能左右丝滑穿梭**：

| 跳转模式 | 默认按键 | 行为说明 |
| :--- | :---: | :--- |
| **向右单对象**（`→\|`） | <kbd>Tab</kbd> | 向右步进 1 个结构对象或括号槽位边界 |
| **向右多对象**（`»`） | <kbd>Shift</kbd>+<kbd>Tab</kbd> | 保持括号层级步进，一次跨过同级连续实心对象 |
| **向左单对象**（`\|←`） | *默认未绑定* | 向左回退 1 个结构对象或步入上一个槽位 |
| **向左多对象**（`«`） | *默认未绑定* | 反向一次跨过同级连续实心对象直达槽首 |

四种模式均可在设置中自由绑定快捷键、配置输入触发规则，或一键添加到 **Obsidian 移动端工具栏**。

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-jump-zh.webp" alt="四模式双向智能光标跳转演示" width="840" />
</p>

---

### 5. 更多顺手细节

- **彩虹括号**：基于解析树嵌套层级自动为成对括号着色（完整支持 `\left...\right` 与多槽命令，自动排除 `\begin...\end` 与未闭合括号），内置自定义色板、实时预览与内联 HSV 取色盘。
- **括号自适应与竖线配对**：检测到括号或绝对值（`(...)`、`|...|`、`\|...\|`、`∥...∥`）内含高大符号或嵌套结构时自动升级为 `\left...\right`；支持可选的同层竖线配对与奇数孤立竖线标红提示。
- **行内数学式实时悬浮预览**：编辑行内公式时实时悬浮呈现 MathJax 渲染结果，支持设置为**下方**、**上方**或**关闭**。
- **轻量极速 & 双端原生体验**：仅局部解析当前活动公式块（响应 `< 0.1 ms`），提供针对桌面端与移动端深度打磨的分层设置界面，完整支持 Obsidian `1.4.0+` 与中英双语界面。

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-extras-zh.webp" alt="彩虹括号、括号自适应、行内悬浮预览与极速性能演示" width="840" />
</p>

---

## 快速上手

### 默认操作速查

| 操作 | 默认触发方式 |
| :--- | :--- |
| 进入 / 退出所见即所得编辑 | 点击公式，或按 <kbd>←</kbd> / <kbd>→</kbd> 方向键步入（可配置） |
| 临时切换源码查看/微调 | 点击渲染态悬浮操作胶囊中的「源码」按钮 |
| 解析树结构化整块删除 | <kbd>Backspace</kbd> |
| 向右单对象 / 多对象跳转 | <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> |
| 向左单对象 / 多对象跳转 | 在 **设置 → Struct LaTeX → 光标跳转** 中自定义快捷键或加入移动工具栏 |

### 精选内置快捷输入（共 194 条）

| 输入 | 展开结果 | 分类 |
| :--- | :--- | :--- |
| `$` / `￥` / `$$` | 自动补全行内 `$ $`（兼容中文键盘 `￥`），空 `$ $` 内再按升级为块级 `$$...$$` | 定界符入口 |
| `/` | `\frac{$0}{}` | 分式与根式 |
| `sq` / `nsq` | `\sqrt{$0}` / `\sqrt[$0]{}` | 分式与根式 |
| `^` / `_` / `pw2` / `sbk` | `^{$0}` / `_{$0}` / `^{2}` / `_{k}` | 上下标 |
| `;a` `;b` `;q` `;;a` | `\alpha` `\beta` `\theta` `\boldsymbol{\alpha}` | 希腊字母与粗体 |
| `it0+` / `it-+` / `sm0n` / `lmx+` | `\int_{0}^{+\infty}` / `\int_{-\infty}^{+\infty}` / `\sum_{n=0}^{\infty}` / `\lim\limits_{x \to +\infty}` | 5 模式大型算子 |
| `mp23` / `mb22` | 2×3 `pmatrix` / 2×2 `bmatrix`（支持 `m[bpvBVms]行列`） | 动态矩阵 |
| `vdm<x>` / `jac<y,x>` | 范德蒙德行列式 / 符号雅可比矩阵 | JS 矩阵生成器 |
| `bbR` / `calF` / `bfx` / `ddx` / `pp2x` | `\mathbb{R}` / `\mathcal{F}` / `\mathbf{x}` / `\frac{\mathrm{d}}{\mathrm{d}x}` / `\frac{\partial^{2}}{\partial x^{2}}` | 字体与微积分 |

<details>
<summary><strong>示例：6 行代码编写自定义 JavaScript 输入规则</strong></summary>

```js
// 路径：设置 -> Struct LaTeX -> 智能输入 -> + 新增 -> JavaScript 规则
// 示例：数学区内输入 `dv<y,x>` 自动生成 `\frac{\mathrm{d}y}{\mathrm{d}x}`
const m = /dv<([^,<>]+),([^,<>]+)>$/.exec(ctx.text);
if (!m || !ctx.inMath) return null;
return {
  replaceLength: m[0].length,
  ...ctx.helpers.expandTemplate(`\\frac{\\mathrm{d}${m[1]}}{\\mathrm{d}${m[2]}}$0`),
};
```

每条 JS 规则均可直接读取 `ctx`（`key`、`before`、`text`、`after`、`inMath`、`inBlockMath`、`inTextMode`、`inCommandTyping`、`inEnvName`、`prevObject`、`currentSlot`、`helpers`），并可在规则编辑器中实时预览渲染结果。

</details>

---

## 安装方式

### 方式一：Obsidian 社区插件市场（推荐）

1. 打开 Obsidian **设置 → 第三方插件**，确保已关闭安全模式。
2. 点击 **浏览**，搜索 **`Struct LaTeX`**（或直接访问 [community.obsidian.md/plugins/struct-latex](https://community.obsidian.md/plugins/struct-latex)）。
3. 点击 **安装** 并 **启用** 即可。

### 方式二：手动安装

1. 前往 [GitHub Releases 最新版本](https://github.com/LinXruan/Struct-LaTeX/releases/latest) 下载 `main.js`、`manifest.json` 和 `styles.css`。
2. 将上述 3 个文件放入 `<你的仓库>/.obsidian/plugins/struct-latex/` 目录。
3. 重载 Obsidian，在 **设置 → 第三方插件** 中启用 **Struct LaTeX**。

---

## 兼容性与使用提示

- **系统要求**：支持 Obsidian **1.4.0 及以上**，覆盖桌面端（Windows、macOS、Linux）与移动端（iOS、Android）。
- **零正文与输入法干扰**：插件在数学区域外完全休眠，安全放行中文 IME 合成态、多光标编辑与只读视图。
- **与其他插件共存**：若你同时启用了会拦截 <kbd>Tab</kbd> 或 <kbd>Backspace</kbd> 的插件（如 *Easy Typing* 或 *LaTeX Suite*），Struct LaTeX 的每个功能模块与快捷键均可在设置页中单独调整或关闭。

---

## 反馈与开源协议

- 遇到问题或有新想法？欢迎在 [GitHub Issues](https://github.com/LinXruan/Struct-LaTeX/issues) 提交反馈，或加入反馈交流 QQ 群：`119852328`。
- 本项目基于 [AGPL-3.0 协议](https://github.com/LinXruan/Struct-LaTeX/blob/main/LICENSE) 开源。
