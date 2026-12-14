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
  <strong>English</strong> · <a href="https://github.com/LinXruan/Struct-LaTeX/blob/main/README.zh.md">简体中文</a>
</p>

**A powerful LaTeX editing plugin for Obsidian**, powered by a **parse tree** instead of regex.

> Active only inside math regions, supporting arbitrary nesting depth without interfering with prose writing or IME input.

## Features
- **Visual Math Editing (WYSIWYG)**: Edit rendered inline and block formulas in place without raw TeX, with MathType-like caret navigation, selection & mobile touch handles, and one-click temporary source mode
- **Structural Deletion**: Delete matrices, fractions, radicals, scripts, brackets, and functions as complete units along the **parse tree hierarchy**
- **Smart Cursor Jumping**: Jump along the **parse tree hierarchy** in both **left and right** directions, supporting single-object and contiguous multi-object jumps
- **Smart Input**: Supports **JavaScript API, regex, and plain text replacement**
- **Rainbow Brackets**: Parse-tree-based nested bracket coloring (including `\left...\right` and multi-slot commands) with customizable palette, live preview, and inline HSV color picker
- **Adaptive Brackets**: Automatically scales parentheses and vertical bars to `\left...\right` when containing tall expressions
- **Real-time Inline Math Preview**: Live floating preview for inline math with configurable display position

## Highlights
- **Parse Tree Engine**: Say goodbye to rule conflicts and depth limits of hundreds of nested regexes, achieving **infinite nesting depth**
- **Desktop & Mobile Ready**: Native-feeling hierarchical settings UI and in-place visual math editing across both desktop and mobile; supports Obsidian 1.4.0 and above
- **Comprehensive Built-in Rules**: Covers nearly all common mathematical input workflows
- **JavaScript API**: Enables highly extensible, complex editing behaviors
- **Lightweight & Fast**: Locally parses only the active math block with sub-0.1 ms response time

## Screenshots

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/3.png" alt="Real-time inline math rendering" width="720" />
  <br />
  <sub>Real-time inline math rendering</sub>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/1.jpg" alt="Cursor Jump settings" width="300" />
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/2.png" alt="Built-in input rules" width="500" />
  <br />
  <sub>Cursor Jump &amp; input rule settings · built-in JavaScript rules</sub>
</p>

## Download & Installation
- Uploaded to the Community Plugins directory: https://community.obsidian.md/plugins/struct-latex
