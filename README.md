<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo-light.svg" />
    <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/logo.svg" alt="Struct LaTeX" width="340" />
  </picture>
</p>

<p align="center">
  <strong>Structure-aware LaTeX editing for Obsidian — powered by a real-time parse tree, not fragile regex.</strong>
</p>

<p align="center">
  <a href="https://github.com/LinXruan/Struct-LaTeX/releases">
    <img src="https://img.shields.io/github/v/release/LinXruan/Struct-LaTeX?style=flat-square&color=7C3AED" alt="Latest Release" />
  </a>
  <a href="https://community.obsidian.md/plugins/struct-latex">
    <img src="https://img.shields.io/badge/Obsidian-Community%20Plugin-8B5CF6?style=flat-square&logo=obsidian&logoColor=white" alt="Obsidian Community Plugin" />
  </a>
  <img src="https://img.shields.io/badge/Platform-Desktop%20%26%20Mobile%20(1.4%2B)-0EA5E9?style=flat-square" alt="Desktop and Mobile" />
  <a href="https://github.com/LinXruan/Struct-LaTeX/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/License-AGPL--3.0-2EA44F?style=flat-square" alt="AGPL-3.0 License" />
  </a>
</p>

<p align="center">
  <strong>English</strong> · <a href="https://github.com/LinXruan/Struct-LaTeX/blob/main/README.zh.md">简体中文</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#core-features">Features</a> · <a href="#quick-start">Quick Start</a> · <a href="#installation">Installation</a> · <a href="#compatibility--tips">Compatibility</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-wysiwyg-en.webp" alt="Struct LaTeX Visual Math Editing Demo" width="840" />
  <br />
  <sub><strong>True in-place Visual Math Editing (WYSIWYG)</strong> — type, jump across slots, drag-select, cut/paste, and delete entire structures directly inside rendered formulas.</sub>
</p>

> Active **only inside math regions** (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`) with sub-0.1 ms local parsing — infinite nesting depth, zero interference with Markdown prose or IME composition.

---

## Why Parse Tree, Not Regex?

Traditional math helpers match flat strings with hundreds of regex patterns, which easily break when braces, fractions, radicals, and environments nest deeply. **Struct LaTeX** parses the active formula in real time into a lightweight **lexer → scope stack → object tree**, unlocking editing behaviors regex simply cannot do:

| Aspect | Traditional / Regex-based Editing | Struct LaTeX (Parse Tree) |
| :--- | :--- | :--- |
| **Nested Formulas** | Rule conflicts & nesting depth limits | **Infinite nesting depth** — exact bracket & multi-slot scoping |
| **Editing Experience** | Jumps back to raw TeX as soon as cursor enters | **In-place WYSIWYG editing** + one-click temporary source mode |
| **Deleting Structures** | Mash Backspace repeatedly and break braces | **1× <kbd>Backspace</kbd>** deletes whole matrices, fractions, roots, and brackets |
| **Cursor Navigation** | One-shot `$0` placeholders that expire after leaving | **4-mode bidirectional jump** works on *any* formula anytime |
| **Custom Automation** | Static string or regex replacements | **194 built-in rules** + **JavaScript API** with live parse-tree context |

---

## Core Features

### 1. Visual Math Editing (WYSIWYG)

Keep inline and block formulas rendered while editing directly in Obsidian Live Preview — no sudden jumps back to raw LaTeX source (see the top demo):

- **MathType-like 2D Caret & Selection**: Click or move into formulas with arrow keys (`←` / `→`), drag-select across rendered structures, and use native-feeling **teardrop touch handles** on mobile.
- **Full Structural Workflow Inside Rendered Math**: Smart Input (`it0+`, `/`, `sq`, ...), 4-Mode Smart Jump, Cut/Copy/Paste, and 1× Backspace Atomic Delete all work seamlessly without leaving rendered view.
- **One-Click Temporary Source Mode**: Tap the floating **Source** button whenever you want to inspect or edit raw TeX directly, then return effortlessly.

---

### 2. Structural Atomic Deletion

Stop mashing <kbd>Backspace</kbd> twenty times or leaving broken `\end{pmatrix}` fragments behind. Press <kbd>Backspace</kbd> once after any structural unit to remove it cleanly along the parse tree hierarchy:

- Atomically deletes **matrices & environments** (`\begin{...}...\end{...}`), **fractions**, **radicals**, **scripts** (`^{...}` / `_{...}`), **paired brackets** (including `\left...\right`), and **commands**.
- Committed as a **single atomic undo step** — press <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Cmd</kbd>+<kbd>Z</kbd> to restore the entire removed structure in one go.
- Supports custom keybinds, input trigger rules, and a dedicated **mobile toolbar button**.

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-delete-en.webp" alt="Structural Atomic Deletion Demo" width="840" />
</p>

---

### 3. Programmable Smart Input Engine

Ships with **194 curated built-in rules** (162 text · 16 regex · 16 JavaScript) covering Greek letters, auto-sizing delimiters, multi-mode big operators, calculus derivatives, and symbolic matrices — all searchable, reorderable by drag-and-drop, and importable/exportable via `rules.json`.

- **Three Rule Types**: Plain text (`$0` cursor marker), regex (`$1`/`$2` capture groups), and full **JavaScript rules** with read-only access to the live parse tree (`ctx.prevObject`, `ctx.currentSlot`, `ctx.helpers.expandTemplate`, etc.).
- **Three Trigger Modes**: Auto-expand on keystroke, Trigger + Confirm Key (<kbd>Space</kbd> / <kbd>Tab</kbd> / <kbd>Enter</kbd>), or Hotkey / 2-step Chord.
- **Output Dialects & Context Guards**: Switch globally between **Standard LaTeX**, **Unicode Symbols**, or **Rule-defined** output; automatically guard word boundaries, `\text{...}` slots, `\command` typing, and `\begin{...}` names.
- **Built-in Spec & AI Rule Authoring**: Includes a complete [rules.json & JS API Authoring Guide](https://github.com/LinXruan/Struct-LaTeX/blob/main/docs/rules-guide.en.md) embedded offline in Settings with one-click **Copy for AI** and safe **Merge & Prepend** JSON import.

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-input-en.webp" alt="Programmable JS Smart Input Engine Demo" width="840" />
</p>

---

### 4. 4-Mode Bidirectional Smart Jump

Forget fragile `$0` tabstops that stop working the moment you click away or reopen a note. Struct LaTeX computes jump boundaries directly from the live parse tree on **any existing or pasted formula**:

| Mode | Default Key | Behavior |
| :--- | :---: | :--- |
| **Right Single-Object** (`→\|`) | <kbd>Tab</kbd> | Step rightward across 1 structural object or bracket slot boundary |
| **Right Multi-Object** (`»`) | <kbd>Shift</kbd>+<kbd>Tab</kbd> | Leap directly to the end of contiguous same-level solid objects |
| **Left Single-Object** (`\|←`) | *Unbound* | Step leftward back across 1 object or into the previous slot |
| **Left Multi-Object** (`«`) | *Unbound* | Reverse-leap to the start of contiguous same-level solid objects |

All four modes can be bound to any hotkey, triggered via custom input rules, or pinned directly to the **Obsidian mobile toolbar**.

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-jump-en.webp" alt="4-Mode Bidirectional Smart Jump Demo" width="840" />
</p>

---

### 5. Built-in Polish

- **Rainbow Brackets**: Parse-tree-aware nested bracket coloring (full support for `\left...\right` and multi-slot commands, while cleanly excluding `\begin...\end` and unmatched delimiters), with customizable hex palette, live preview, and inline HSV color picker.
- **Adaptive Brackets & Ambiguous Bar Pairing**: Automatically scales `(...)`, `|...|`, `\|...\|`, and `∥...∥` to `\left...\right` when containing tall expressions or nested brackets; optionally pairs same-level even bars and highlights unmatched odd bars in red.
- **Real-time Inline Math Preview**: Live floating MathJax preview popup while editing inline math, configurable **Below**, **Above**, or **Off**.
- **Lightweight & Cross-Platform**: Locally parses only the active math block (`< 0.1 ms`), with dedicated hierarchical settings UI on both **Desktop and Mobile** (`Obsidian 1.4.0+`) in **English** and **简体中文**.

<p align="center">
  <img src="https://raw.githubusercontent.com/LinXruan/Struct-LaTeX/main/assets/demo/demo-extras-en.webp" alt="Rainbow Brackets, Adaptive Sizing, Inline Preview, and Performance Demo" width="840" />
</p>

---

## Quick Start

### Default Controls

| Action | Default Trigger |
| :--- | :--- |
| Enter / exit Visual Math Editing | Click formula or move in with <kbd>←</kbd> / <kbd>→</kbd> (configurable) |
| Temporarily switch to raw TeX | Click **Source** in the visual floating action pill |
| Structural Atomic Delete | <kbd>Backspace</kbd> |
| Right Single / Multi Jump | <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> |
| Left Single / Multi Jump | Configure in **Settings → Struct LaTeX → Cursor Jump** |

### Selected Built-in Shortcuts (194 Total)

| Type | Output | Category |
| :--- | :--- | :--- |
| `$` / `$$` | Auto-paired `$ $` / upgrades empty `$ $` to `$$...$$` | Math delimiters |
| `/` | `\frac{$0}{}` | Fractions & roots |
| `sq` / `nsq` | `\sqrt{$0}` / `\sqrt[$0]{}` | Fractions & roots |
| `^` / `_` / `pw2` / `sbk` | `^{$0}` / `_{$0}` / `^{2}` / `_{k}` | Scripts |
| `;a` `;b` `;q` `;;a` | `\alpha` `\beta` `\theta` `\boldsymbol{\alpha}` | Greek & bold Greek |
| `it0+` / `it-+` / `sm0n` / `lmx+` | `\int_{0}^{+\infty}` / `\int_{-\infty}^{+\infty}` / `\sum_{n=0}^{\infty}` / `\lim\limits_{x \to +\infty}` | 5-mode big operators |
| `mp23` / `mb22` | 2×3 `pmatrix` / 2×2 `bmatrix` (`m[bpvBVms]RC`) | Dynamic matrices |
| `vdm<x>` / `jac<y,x>` | Vandermonde determinant / Symbolic Jacobian matrix | JS matrix generators |
| `bbR` / `calF` / `bfx` / `ddx` / `pp2x` | `\mathbb{R}` / `\mathcal{F}` / `\mathbf{x}` / `\frac{\mathrm{d}}{\mathrm{d}x}` / `\frac{\partial^{2}}{\partial x^{2}}` | Fonts & calculus |

<details>
<summary><strong>Example: Write a custom JavaScript input rule in 6 lines</strong></summary>

```js
// Inside Settings -> Struct LaTeX -> Smart Input -> + Add -> JavaScript Rule
// Example: type `dv<y,x>` in math mode -> `\frac{\mathrm{d}y}{\mathrm{d}x}`
const m = /dv<([^,<>]+),([^,<>]+)>$/.exec(ctx.text);
if (!m || !ctx.inMath) return null;
return {
  replaceLength: m[0].length,
  ...ctx.helpers.expandTemplate(`\\frac{\\mathrm{d}${m[1]}}{\\mathrm{d}${m[2]}}$0`),
};
```

Each JS rule receives `ctx` (`key`, `before`, `text`, `after`, `inMath`, `inBlockMath`, `inTextMode`, `inCommandTyping`, `inEnvName`, `prevObject`, `currentSlot`, `helpers`) and can be live-previewed directly inside the rule editor.

</details>

---

## Installation

### Option 1: Obsidian Community Plugins (Recommended)

1. Open Obsidian **Settings → Community plugins** and make sure Restricted Mode is turned off.
2. Click **Browse** and search for **`Struct LaTeX`** (or open directly via [community.obsidian.md/plugins/struct-latex](https://community.obsidian.md/plugins/struct-latex)).
3. Click **Install**, then **Enable**.

### Option 2: Manual Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub Release](https://github.com/LinXruan/Struct-LaTeX/releases/latest).
2. Place all three files into `<your-vault>/.obsidian/plugins/struct-latex/`.
3. Reload Obsidian and enable **Struct LaTeX** in **Settings → Community plugins**.

---

## Compatibility & Tips

- **Requirements**: Obsidian **1.4.0+** on Desktop (Windows, macOS, Linux) and Mobile (iOS, Android).
- **Safe with Prose & IME**: Completely inactive outside math blocks, never intercepts normal writing, IME composition, multi-cursor edits, or read-only views.
- **Coexisting with Other Plugins**: If you also use plugins that intercept <kbd>Tab</kbd> or <kbd>Backspace</kbd> (such as *Easy Typing* or *LaTeX Suite*), every feature toggle and keybind in Struct LaTeX can be individually customized or disabled in Settings.

---

## Feedback & License

- Found a bug or have a feature idea? Open an issue on [GitHub Issues](https://github.com/LinXruan/Struct-LaTeX/issues) (Chinese Community QQ Group: `119852328`).
- Released under the [AGPL-3.0 License](https://github.com/LinXruan/Struct-LaTeX/blob/main/LICENSE).
