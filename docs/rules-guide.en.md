# Struct LaTeX Smart Input Rules (`rules.json`) Authoring Guide

> This specification serves both as a human reference and a ready-to-paste AI prompt contract. JSON generated strictly following this guide passes the plugin validator cleanly, supports live MathJax previews, and imports safely via **Smart Input → Import (Merge)**.

---

## 1. File Format, Import Workflow & Priority

Standard `rules.json` root structure:

```json
{
  "version": 1,
  "rules": [
    { "...single rule object..." }
  ]
}
```

- `version` MUST be the number `1`; `rules` MUST be an array of rule objects.
- **Array order = priority**: within the same `triggerMode`, rules evaluate top-to-bottom and stop on the first match (place longer triggers like `arcsin` before shorter ones like `sin`).
- **Unique IDs**: every `id` must be a non-empty unique string. Always prefix custom rules with `custom-` (e.g. `"custom-ket"`) to avoid colliding with the 194 built-in rules.
- **AI output protocol**:
  - For import, output a standard `{ "version": 1, "rules": [ ... ] }` JSON block containing only the newly requested/updated rules (the plugin's default **Merge** import prepends new rules and updates matching IDs without wiping existing rules).
  - If the user asks to paste a single JS rule directly into the editor textarea, also provide the unescaped JavaScript function body in a `js` code block.

---

## 2. Rule Schema (1:1 with Runtime Validator)

### 2.1 Common Fields

| Field | Type | Required | Notes |
| :--- | :--- | :---: | :--- |
| `id` | `string` | Yes | Non-empty unique ID; use `custom-<slug>` |
| `name` | `string` | Yes | Display name; **must be non-whitespace** when `type: "js"` |
| `group` | `string` | Yes | Category label (e.g. `"Custom"`, `"Physics"`) |
| `type` | `"text" \| "regex" \| "js"` | Yes | Plain text / regex / JavaScript rule |
| `enabled` | `boolean` | Yes | Active flag |
| `scope` | `"math" \| "text" \| "any"` | Yes | Context scope (see 2.2) |
| `triggerMode` | `"auto" \| "confirm" \| "hotkey"` | Yes | Trigger mode (see 2.3) |
| `confirmKey` | `string` | If `confirm` | Confirm key, e.g. `"Space"`, `"Tab"`, `"Enter"`, `";"` |
| `hotkey` | `string` | If `hotkey` | Single combo or 2-step chord, e.g. `"Alt+F"`, `"Mod+K F"` |
| `guards` | `RuleGuardOptions` | No | Context guard booleans (see 2.4) |
| `exampleInput` | `string` | Recommended | Sample input for Settings live preview (strongly recommended for `regex` / `js`) |
| `preview` | `string` | No | Custom preview LaTeX override (omit to auto-derive) |
| `skipDialect` | `boolean` | No | When `true`, skips global Output Style (`latex` / `unicode`) conversion |

### 2.2 Scope Semantics (`scope`)

- `"math"`: active only inside math regions (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`), excluded in code blocks. **`ctx.before` / `ctx.after` span the math block interior only (excluding outer `$` delimiters)**.
- `"text"`: active only outside math and code blocks. `ctx.before` / `ctx.after` span the current Markdown line.
- `"any"`: active anywhere (check `ctx.inMath` / `ctx.inCode` inside JS). **`ctx.before` / `ctx.after` span the full current Markdown line (including `$` delimiters)**.

### 2.3 Trigger Modes & Keybind Format

- `"auto"`: automatically evaluates trailing text as you type.
- `"confirm"`: type the trigger, then press `confirmKey`. The engine consumes the confirm key automatically — **do NOT include it in `trigger` or JS `replaceLength`**; at evaluation time `ctx.key === ""` and `ctx.text === ctx.before`.
- `"hotkey"`: triggered by a single combo or 2-step chord (max 2 space-separated steps). In `"hotkey"` mode, `text` and `regex` rules MAY set `trigger: ""` to insert a template unconditionally; `ctx.key === ""`.
- **Canonical key names**:
  - Modifiers in order: `Mod` (Ctrl on Win/Linux, Cmd on macOS), `Ctrl`, `Meta`, `Alt`, `Shift`.
  - Named keys: `Space`, `Tab`, `Enter`, `Escape`, `Backspace`, `Delete`, `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `F1`–`F12`, or single character.

### 2.4 Context Guards (`guards`, all optional `boolean`)

| Field | Default (`scope: "math"`) | Default (non-`math`) | Behavior & Pitfalls |
| :--- | :---: | :---: | :--- |
| `wordBoundary` | `false` | `false` | Blocks match when preceded by `[a-zA-Z]`. **⚠️ Enforced automatically ONLY for `text` / `regex`; `js` rules MUST check it manually!** |
| `excludeInTextMode` | `true` | `false` | Skips inside `\text{...}`, `\mathrm{...}`, etc. |
| `excludeInCommand` | `true` | `false` | Skips while typing `\command` AND blocks replacements that slice an existing `\token`. Set `false` when intentionally matching `\`-prefixed text (e.g. `\le>`). |
| `excludeInEnvName` | `true` | `false` | Skips inside `\begin{...}` / `\end{...}` env names |

### 2.5 Type-Specific Fields

- **`type: "text"`**:
  - `trigger: string` (non-empty unless `triggerMode === "hotkey"`)
  - `replacement: string` (non-empty)
- **`type: "regex"`**:
  - `trigger: string` (non-empty unless `triggerMode === "hotkey"`; compiled as `new RegExp("(?:${trigger})$", flags)` **anchored at cursor** — do not append `$`; static ReDoS check **rejects nested variable quantifiers** like `(a+)+`, `(.*)*`, `([a-z]+){2,}`)
  - `flags?: string` (default `""`; **only unique characters from `i`, `u`, `s`**; `g`, `y`, `m` are rejected)
  - `replacement: string` (non-empty; `$1`, `$2`... insert capture groups verbatim without re-parsing placeholders; `$0`, `${1}`... mark caret and tabstops)
- **`type: "js"`**:
  - `code: string` (non-empty; executed as the **function body** of `new Function("ctx", code)` — do NOT wrap in `function(ctx) { ... }`; synchronous `return` only, no `import`/`export`/`async`/`await`)

---

## 3. Placeholders, Tabstops & Seam Spacing

- **`$0`**: initial caret position after expansion.
- **`${0}`, `${1}`, `${2}`, ...** (non-negative integers up to 6 digits): ordered initial caret and one-shot follow-up Tab jump stops (e.g. `\\frac{$0}{${1}}${2}`).
- Omitting all markers places the caret at the end of `insert`.
- **Literal escaping**: write `\$0` or `\${1}` to output literal `$0` / `${1}` (odd preceding backslashes stay literal).
- **⚠️ Difference from VSCode snippets**:
  - **Default text syntax `${1:default}` is NOT supported** (it prints literally);
  - In `text` rules and `ctx.helpers.expandTemplate`, `$1` is literal text — use `${1}` for the second stop;
  - In `regex` rules, `$1`/`$2` are capture groups and `${1}` is the second tabstop.
- **Automatic control-word seam spacing**: in math mode, the engine automatically inserts a separating space when a `\command` would merge with an adjacent ASCII letter, so rules should not pad trailing spaces unnecessarily.

---

<!-- SECTION:JS_API_START -->
## 4. JavaScript Rule API Reference

### 4.1 Signature & Runtime Limits

`code` is a synchronous function body equivalent to `(ctx: InputRuleContext) => RuleAction | null | undefined`:

- Keep logic **pure and synchronous** (no DOM or Obsidian internals) so Settings live preview works reliably.
- Input clamping: `ctx.before` is clamped to the trailing `4096` chars; `ctx.after` is clamped to the leading `1024` chars.
- Slow-execution circuit breaker: 3 consecutive runs taking `>= 50ms` automatically disable the rule until edited and saved.
- **Manual word boundary**: the engine does **not** enforce `guards.wordBoundary` for `js` rules; check it in code:
  `if (m.index > 0 && /[a-zA-Z]/.test(ctx.text[m.index - 1])) return null;`

### 4.2 `ctx: InputRuleContext` Read-Only Properties

| Property | Type | Description |
| :--- | :--- | :--- |
| `ctx.key` | `string` | Newly typed Unicode character (`""` in `confirm` / `hotkey` modes) |
| `ctx.before` | `string` | Text before cursor (from math start for `math` scope, line start for `text`/`any`; excludes `key`) |
| `ctx.text` | `string` | Equal to `ctx.before + ctx.key` (match trailing patterns against `ctx.text`) |
| `ctx.after` | `string` | Text after cursor within the same scope |
| `ctx.inMath` | `boolean` | Whether cursor is inside a math region |
| `ctx.inBlockMath` | `boolean` | Whether cursor is inside display math (`$$...$$` / `\[...\]`) |
| `ctx.inCode` | `boolean` | Whether cursor is inside code blocks / inline code / frontmatter |
| `ctx.inTextMode` | `boolean` | Whether cursor is inside a `\text{...}`-like non-math slot |
| `ctx.inCommandTyping` | `boolean` | Whether user is currently typing a `\command` name |
| `ctx.inEnvName` | `boolean` | Whether cursor is inside a `\begin{...}` / `\end{...}` env name |
| `ctx.tree` | `MathTree \| null` | Live parse tree of the current math block (built from `before + after`, **excluding `key`**) |
| `ctx.relPos` | `number` | Caret offset (before `key`) inside `ctx.tree.source` (equal to `ctx.before.length`) |
| `ctx.prevObject` | `LatexObject \| null` | Preceding sibling structural object in the current slot |
| `ctx.currentSlot` | `Slot \| null` | Deepest enclosing bracket slot (`null` at math root) |
| `ctx.helpers` | `InputRuleHelpers` | Built-in helper functions (see 4.3) |

### 4.3 `ctx.helpers` Built-In Functions

```ts
interface InputRuleHelpers {
  /** Expands $0 / ${0} / ${1}... stops into { insert, cursorOffset, nextCursorOffsets? } */
  expandTemplate(tpl: string): {
    insert: string;
    cursorOffset: number;
    nextCursorOffsets?: number[];
  };
  /** True if cmd (e.g. "\\sin") is a known LaTeX command (built-in catalog + enabled rules) */
  isKnownCommand(cmd: string): boolean;
  /** True if prefix (e.g. "\\si") can still extend into any known LaTeX command */
  isCommandPrefix(prefix: string): boolean;
}
```

Recommended usage:

```js
return Object.assign(
  { replaceLength: m[0].length },
  ctx.helpers.expandTemplate("\\frac{\\mathrm{d}" + m[1] + "}{\\mathrm{d}" + m[2] + "}$0")
);
```

### 4.4 Live Parse-Tree Shapes (`MathTree` / `LatexObject` / `Slot`)

```ts
interface MathTree {
  source: string;              // Current math block source (excluding key)
  roots: LatexObject[];        // Top-level structural objects
  allObjects: LatexObject[];   // Flattened list of all parsed objects
  oddBarSpans: { from: number; to: number }[];
}

type LatexObject = BracketObject | WordObject | AtomObject;

interface BaseLatexObject {
  id: number;
  kind: "bracket" | "word" | "atom";
  from: number;                // Start offset
  coreFrom: number;            // Core start offset
  coreTo: number;              // Core end offset (excluding trailing whitespace)
  to: number;                  // End offset (including absorbed trailing whitespace)
  parent?: BracketObject;      // Enclosing bracket parent
  host?: LatexObject;          // For scripts/modifiers, points to host object
  dependents: LatexObject[];   // Scripts/modifiers attached to this host
}

interface BracketObject extends BaseLatexObject {
  kind: "bracket";
  subtype: "delim" | "env" | "cmd" | "group" | "script";
  name?: string;               // e.g. "\\frac", "\\sqrt", "bmatrix"
  headTo?: number;             // End of command head
  slots: Slot[];               // Ordered argument slots
}

interface WordObject extends BaseLatexObject { kind: "word"; text: string; }
interface AtomObject extends BaseLatexObject { kind: "atom"; text: string; }

interface Slot {
  openFrom: number;            // Opening delimiter start
  openCoreTo: number;          // Opening delimiter core end
  bodyFrom: number;            // Body start (after opening whitespace)
  bodyTo: number;              // Body end (before closing delimiter)
  closeFrom?: number;          // Protected leading newline before closing delimiter
  closeTo: number;             // Closing delimiter end
  children: LatexObject[];     // Child objects inside this slot
  mode: "math" | "text" | "raw";
}
```

> **Parse-tree wrapping tip**: Because `ctx.tree` is built from `before + after` (before `ctx.key`), a single-character postfix trigger in `auto` mode (or a `hotkey` rule) leaves `ctx.prevObject` pointing cleanly to the preceding math structure. Resolve `var root = prev.host || prev;` and scan `root.dependents` to wrap an entire expression like `x_{1}^{2}` atomically.

### 4.5 Return Value Contract (`RuleAction`)

- Return `null` or `undefined` to skip triggering.
- Return an action object:

```ts
interface RuleAction {
  replaceLength: number;        // Required >= 0: chars to replace from end of ctx.text (includes key in auto mode)
  insert: string;               // Required: replacement string
  deleteAfter?: number;         // Optional >= 0: extra chars to delete after cursor (default 0)
  cursorOffset?: number;        // Optional: initial caret offset relative to insert start (default insert.length)
  nextCursorOffsets?: number[]; // Optional: ordered follow-up one-shot Tab stop offsets
}
```

> Preview note: in `auto` mode, `exampleInput` splits its final Unicode code point into `ctx.key` and the rest into `ctx.before`; in `confirm` / `hotkey` modes, the entire string is `ctx.before` and `ctx.key === ""`.
<!-- SECTION:JS_API_END -->

---

## 5. Golden Examples (Ready to Import)

```json
{
  "version": 1,
  "rules": [
    {
      "id": "custom-pdv",
      "name": "Partial derivative template (2 stops)",
      "group": "Custom",
      "type": "text",
      "enabled": true,
      "scope": "math",
      "triggerMode": "auto",
      "trigger": "pdv",
      "replacement": "\\frac{\\partial $0}{\\partial ${1}}",
      "guards": { "wordBoundary": true }
    },
    {
      "id": "custom-set-confirm",
      "name": "Set braces (Tab confirm)",
      "group": "Custom",
      "type": "text",
      "enabled": true,
      "scope": "math",
      "triggerMode": "confirm",
      "confirmKey": "Tab",
      "trigger": "set",
      "replacement": "\\{ $0 \\}",
      "guards": { "wordBoundary": true }
    },
    {
      "id": "custom-cases-chord",
      "name": "Piecewise cases (2-step chord)",
      "group": "Custom",
      "type": "text",
      "enabled": true,
      "scope": "math",
      "triggerMode": "hotkey",
      "hotkey": "Mod+K C",
      "trigger": "",
      "replacement": "\\begin{cases}\n  $0 \\\\\n  ${1}\n\\end{cases}"
    },
    {
      "id": "custom-ket",
      "name": "Quantum ket |psi>",
      "group": "Custom",
      "type": "regex",
      "enabled": true,
      "scope": "math",
      "triggerMode": "auto",
      "trigger": "ket([a-zA-Z0-9]+)",
      "replacement": "\\left| $1 \\right\\rangle$0",
      "guards": { "wordBoundary": true },
      "exampleInput": "ketpsi"
    },
    {
      "id": "custom-dv-js",
      "name": "Derivative generator dv<y,x>",
      "group": "Custom",
      "type": "js",
      "enabled": true,
      "scope": "math",
      "triggerMode": "auto",
      "exampleInput": "dv<y,x>",
      "code": "var m = /dv<([^,<>\\n]+),([^,<>\\n]+)>$/.exec(ctx.text);\nif (!m) return null;\nif (m.index > 0 && /[a-zA-Z]/.test(ctx.text[m.index - 1])) return null;\nreturn Object.assign({ replaceLength: m[0].length }, ctx.helpers.expandTemplate(\"\\\\frac{\\\\mathrm{d}\" + m[1] + \"}{\\\\mathrm{d}\" + m[2] + \"}$0\"));"
    },
    {
      "id": "custom-wrap-tilde",
      "name": "Wrap preceding object with tilde (Parse-tree JS)",
      "group": "Custom",
      "type": "js",
      "enabled": true,
      "scope": "math",
      "triggerMode": "auto",
      "exampleInput": "x_{1}~",
      "code": "if (ctx.key !== \"~\" || !ctx.prevObject) return null;\nvar prev = ctx.prevObject;\nif (prev.coreTo !== ctx.relPos) return null;\nvar root = prev.host || prev;\nvar end = prev.coreTo;\nfor (var i = 0; i < root.dependents.length; i++) {\n  if (root.dependents[i].coreTo > end) end = root.dependents[i].coreTo;\n}\nif (end !== ctx.relPos) return null;\nvar body = ctx.before.slice(root.coreFrom, end);\nreturn { replaceLength: (ctx.relPos - root.coreFrom) + ctx.key.length, insert: \"\\\\tilde{\" + body + \"}\" };"
    }
  ]
}
```

---

## 6. JSON Backslash Escape Cheat Sheet

| Intended Output / Pattern | `text` / `regex` JSON String | Raw JS `code` | JSON-encoded `code` in `rules.json` |
| :--- | :--- | :--- | :--- |
| LaTeX command `\frac` | `"\\frac"` | `"\\frac"` | `"\\\\frac"` |
| LaTeX line break `\\` | `"\\\\"` | `"\\\\"` | `"\\\\\\\\"` |
| Actual newline | `"\n"` | `"\n"` | `"\\n"` |
| Regex digit `\d` | `"\\d"` | `/\d/` | `"/\\d/"` |
| Literal double quote `"` | `"\""` | `"\\\""` | `"\\\"..."` |

---

## 7. AI Pre-Output Self-Check (10 Rules)

1. Is the root valid JSON `{ "version": 1, "rules": [...] }` with no comments or trailing commas?
2. Does every rule include `id`, `name`, `group`, `type`, `enabled`, `scope`, `triggerMode`, with unique `custom-`-prefixed IDs?
3. Do `confirm` rules specify a valid `confirmKey` and `hotkey` rules specify a valid `hotkey` (max 2 steps)?
4. Do `regex` `flags` only use unique `i` / `u` / `s` (never `g`, `y`, or `m`)?
5. Are `regex` patterns free of nested variable quantifiers (e.g. `(a+)+`, `(.*)*`) to pass ReDoS validation?
6. Do placeholders only use `$0` / `${1}` / `${2}` (never `${1:default}`, and never `$1` in `text` rules)?
7. Do `js` rules have a non-empty `name` and a bare synchronous function body in `code` (no `function(ctx){...}`, no `async`/`import`)?
8. Do `js` rules needing word boundaries manually check the preceding `[a-zA-Z]` character?
9. Are all backslashes properly escaped (single layer in `text`/`regex` JSON, double layer inside JSON-encoded JS `code`)?
10. Does every `regex` / `js` rule include an `exampleInput` that genuinely triggers the rule for live preview?
