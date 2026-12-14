<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo-light.svg" />
    <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo.svg" alt="Struct LaTeX" width="320" />
  </picture>
</p>

<p align="center">
  <a href="https://github.com/LinXruan/Struct-LaTeX/releases">
    <img src="https://img.shields.io/github/v/release/LinXruan/Struct-LaTeX?style=flat-square&color=7C3AED" alt="Release" />
  </a>
  <img src="https://img.shields.io/badge/Obsidian-Desktop%20%26%20Mobile-8B5CF6?style=flat-square&logo=obsidian&logoColor=white" alt="Platform" />
  <img src="https://img.shields.io/badge/License-AGPL--3.0-2ea44f?style=flat-square" alt="License" />
</p>

<p align="center">
  <a href="https://github.com/LinXruan/Struct-LaTeX/blob/main/README.md">English</a> · <strong>简体中文</strong>
</p>

**Obsidian 强大的 LaTeX 编辑插件**，基于**解析树**而非正则

> 仅在数学公式区域生效，支持任意深度嵌套，不干扰正文写作与中文输入法。

## 功能
- **所见即所得公式编辑**：在实时预览模式下隐藏源码原地渲染编辑行内与块级公式，支持类 MathType 光标导航、选区与移动端水滴手柄，以及一键切换临时源码模式
- **结构删除**：按照**解析树层级**整块删除矩阵、分式、根式、上下标、括号、函数
- **光标跳转**：按照**解析树层级**智能跳转，支持**左右双向**单对象与多实心连续对象跳转
- **智能输入**：支持**JavaScript 接口、正则、纯替换**
- **彩虹括号**：基于嵌套解析树的多层级括号着色（完整支持 `\left...\right` 与多槽命令），内置可视化 HSV 取色盘与实时预览
- **括号自适应**：自动检测含高大符号的括号与绝对值并伸缩为 `\left...\right`
- **内联数学式实时渲染**：实时悬浮预览行内公式，支持调整显示位置

## 亮点
- **解析树引擎**：告别数百条嵌套正则的规则冲突与层数上限，实现**无限深度嵌套**
- **双端适配**：针对桌面端与移动端深度适配分层设置界面与所见即所得公式编辑，支持 Obsidian 1.4.0 及以上
- **完善的默认输入逻辑**：涵盖几乎所有的数学输入
- **JavaScript 接口**：支持上限极高的复杂编辑
- **轻量极速**：局部解析当前公式块，响应低于 0.1 ms

## 截图

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/3.png" alt="内联数学式实时渲染" width="720" />
  <br />
  <sub>内联数学式实时渲染</sub>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/1.jpg" alt="光标跳转设置" width="300" />
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/2.png" alt="内置输入规则" width="500" />
  <br />
  <sub>光标跳转与输入规则设置 · 内置 JavaScript 规则</sub>
</p>

## 下载与安装
- 插件已上传至第三方插件库：https://community.obsidian.md/plugins/struct-latex
