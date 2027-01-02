# Struct LaTeX 智能输入规则（`rules.json`）编写规范

> 本文档既是面向用户的语法参考，也是可直接发给 AI 的完整技术契约。严格遵守本规范生成的 JSON 可直接通过插件「智能输入 → 导入（追加合并）」零报错导入并支持实时 MathJax 预览。

---

## 1. 文件结构、导入方式与优先级

`rules.json` 的标准顶层结构：

```json
{
  "version": 1,
  "rules": [
    { "...单条规则对象..." }
  ]
}
```

- `version` 必须为数字 `1`；`rules` 为规则对象数组。
- **数组顺序 = 匹配优先级**：同触发模式下自上而下依次匹配，命中第一条后立即停止（因此长触发词如 `arcsin` 必须排在短触发词 `sin` 之前）。
- **ID 唯一性**：每条规则的 `id` 必须非空且全表唯一；新增自定义规则**统一使用 `custom-` 前缀**（如 `"custom-ket"`），避免与 194 条内置规则冲突。
- **AI 输出约定**：
  - 供用户通过「导入（追加合并）」导入时，请输出标准 `{ "version": 1, "rules": [ ... ] }` JSON 代码块（仅需包含本次新增或修改的规则，插件会自动置顶追加并更新同 ID 规则，不会清空用户原有规则）。
  - 若用户仅需在 JS 规则编辑框手动粘贴单条代码，请额外提供未经 JSON 转义的纯 JavaScript 函数体代码块。

---

## 2. 规则字段 Schema（与引擎校验器 1:1 对齐）

### 2.1 通用字段

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :---: | :--- |
| `id` | `string` | 是 | 非空唯一标识，建议 `custom-<slug>` |
| `name` | `string` | 是 | 规则名称；`type: "js"` 时**不能为空白** |
| `group` | `string` | 是 | 所属分组（如 `"自定义"`、`"物理公式"`） |
| `type` | `"text" \| "regex" \| "js"` | 是 | 纯替换 / 正则替换 / JavaScript 脚本 |
| `enabled` | `boolean` | 是 | 是否启用 |
| `scope` | `"math" \| "text" \| "any"` | 是 | 生效作用域（见 2.2） |
| `triggerMode` | `"auto" \| "confirm" \| "hotkey"` | 是 | 触发方式（见 2.3） |
| `confirmKey` | `string` | `confirm` 必填 | 确认键，如 `"Space"`、`"Tab"`、`"Enter"`、`";"` |
| `hotkey` | `string` | `hotkey` 必填 | 单组合键或二段连按，如 `"Alt+F"`、`"Mod+K F"` |
| `guards` | `RuleGuardOptions` | 否 | 上下文守卫对象（见 2.4） |
| `exampleInput` | `string` | 强烈建议 | 设置页实时预览试跑示例（`regex` / `js` 强烈建议提供） |
| `preview` | `string` | 否 | 自定义预览 LaTeX，留空则由引擎自动推导 |
| `skipDialect` | `boolean` | 否 | 设为 `true` 时跳过全局输出风格（LaTeX / Unicode）自动转换 |

### 2.2 作用域 `scope` 语义差异

- `"math"`：仅在数学区（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`）内生效，自动跳过代码块。**`ctx.before` / `ctx.after` 仅为当前数学块内部文本（不含外层 `$` 定界符）**。
- `"text"`：仅在非数学正文生效，自动跳过代码块。`ctx.before` / `ctx.after` 为当前 Markdown 整行。
- `"any"`：数学区与正文均可触发（JS 规则需自行判断 `ctx.inMath` / `ctx.inCode`）。**`ctx.before` / `ctx.after` 为当前 Markdown 整行（含 `$` 定界符）**。

### 2.3 触发方式 `triggerMode` 与按键规范

- `"auto"`：键入字符后自动匹配光标前末尾文本。
- `"confirm"`：输入触发词后再按 `confirmKey` 触发。确认键由引擎自动消耗，**不要将确认键写入 `trigger` 或计入 JS 的 `replaceLength`**；触发时 `ctx.key === ""` 且 `ctx.text === ctx.before`。
- `"hotkey"`：按下快捷键或二段连按（最多 2 段，空格分隔）触发。此模式下 `text` / `regex` 的 `trigger` **可为空字符串 `""`**（表示直接插入模板）；触发时 `ctx.key === ""`。
- **按键标准格式**：
  - 修饰键顺序：`Mod`（Win/Linux 为 Ctrl，macOS 为 Cmd）、`Ctrl`、`Meta`、`Alt`、`Shift`。
  - 具名键：`Space`、`Tab`、`Enter`、`Escape`、`Backspace`、`Delete`、`ArrowUp`、`ArrowDown`、`ArrowLeft`、`ArrowRight`、`F1`–`F12` 或单个字符。

### 2.4 上下文守卫 `guards`（所有键均为可选 `boolean`）

| 字段 | `scope: "math"` 默认 | 非 `math` 默认 | 行为与注意事项 |
| :--- | :---: | :---: | :--- |
| `wordBoundary` | `false` | `false` | 触发词左侧紧邻 `[a-zA-Z]` 时不触发。**⚠️ 仅对 `text` / `regex` 自动生效；`js` 规则必须在代码中自行判断！** |
| `excludeInTextMode` | `true` | `false` | 跳过 `\text{...}`、`\mathrm{...}` 等文本槽内部 |
| `excludeInCommand` | `true` | `false` | 跳过手写 `\command`，且**禁止替换起点切碎已有 `\token`**。若规则专门匹配 `\` 开头序列（如 `\le>`），必须显式设 `false` |
| `excludeInEnvName` | `true` | `false` | 跳过 `\begin{...}` / `\end{...}` 环境名内部 |

### 2.5 按 `type` 区分的专属字段

- **`type: "text"`**：
  - `trigger: string`（非 `hotkey` 模式不能为空）
  - `replacement: string`（不能为空）
- **`type: "regex"`**：
  - `trigger: string`（非 `hotkey` 模式不能为空；引擎自动编译为 `new RegExp("(?:${trigger})$", flags)` **锚定在光标前末尾**，无需在末尾加 `$`；受静态 ReDoS 校验，**严禁嵌套可变量词**如 `(a+)+`、`(.*)*`、`([a-z]+){2,}`）
  - `flags?: string`（默认 `""`；**仅允许不重复的 `i`、`u`、`s`**，严禁 `g`、`y`、`m`）
  - `replacement: string`（不能为空；`$1`、`$2`... 原样插入捕获组内容且不二次解析占位符；`$0`、`${1}`... 标记光标与跳点）
- **`type: "js"`**：
  - `code: string`（非空；作为 `new Function("ctx", code)` 的**函数体**执行，不要包裹 `function(ctx) { ... }`；仅允许同步 `return`，禁止 `import`/`export`/`async`/`await`）

---

## 3. 光标占位符、多跳点与自动接缝保护

- **`$0`**：展开后的初始光标落点。
- **`${0}`、`${1}`、`${2}`...**（非负整数，最多 6 位）：按编号升序排列的初始光标与后续一次性 Tab 跳点（例如 `\\frac{$0}{${1}}${2}`）。
- 省略全部占位符时，光标默认落在替换文本末尾。
- **字面量转义**：要输出字面 `$0` 或 `${1}`，写成 `\$0` / `\${1}`（奇数个反斜杠前的 `$` 保持字面）。
- **⚠️ 与 VSCode Snippet 的区别**：
  - **不支持 `${1:default}` 带默认文本语法**（会原样输出字面字符）；
  - 在 `text` 规则与 `ctx.helpers.expandTemplate` 中，`$1` 是普通文本，第 2 个跳点必须写成 `${1}`；
  - 在 `regex` 规则中，`$1`/`$2` 专指正则捕获组，第 2 个跳点同样写成 `${1}`。
- **自动控制词接缝空格**：在数学区内，若展开结果以 `\cmd` 结尾且光标右侧紧邻英文字母（或左侧 `\cmd` 与新插入字母相接），引擎自动补 1 个空格避免词元粘连，规则无需在末尾多写空格。

---

<!-- SECTION:JS_API_START -->
## 4. JavaScript 规则完整 API 参考

### 4.1 函数签名与运行限制

`code` 字段为函数体，运行时等价于 `(ctx: InputRuleContext) => RuleAction | null | undefined`：

- 必须是**纯同步逻辑**（不要访问 DOM 或 Obsidian 内部对象，以兼容设置页无编辑器实时预览试跑）。
- 长度保护：`ctx.before` 超长时截断保留末尾 `4096` 字符，`ctx.after` 截断保留开头 `1024` 字符。
- 性能熔断：连续 3 次执行耗时 `>= 50ms` 将自动熔断停用该规则，修改保存后重置。
- **词边界提醒**：引擎**不会**为 JS 规则自动执行 `guards.wordBoundary`，需要词边界时请自行判断：
  `if (m.index > 0 && /[a-zA-Z]/.test(ctx.text[m.index - 1])) return null;`

### 4.2 `ctx: InputRuleContext` 只读属性

| 属性 | 类型 | 说明 |
| :--- | :--- | :--- |
| `ctx.key` | `string` | 本次刚键入的单个 Unicode 字符（`confirm` / `hotkey` 模式下为 `""`） |
| `ctx.before` | `string` | 光标前文本（`math` 作用域从数学块头起；`text`/`any` 从行首起；不含 `key`） |
| `ctx.text` | `string` | 等于 `ctx.before + ctx.key`（正则通常直接匹配 `ctx.text` 末尾） |
| `ctx.after` | `string` | 光标后文本（同作用域范围） |
| `ctx.inMath` | `boolean` | 光标是否位于数学区域内 |
| `ctx.inBlockMath` | `boolean` | 光标是否位于块级公式（`$$...$$` / `\[...\]`）内 |
| `ctx.inCode` | `boolean` | 光标是否位于代码块 / 行内代码 / frontmatter 排除区 |
| `ctx.inTextMode` | `boolean` | 光标是否位于 `\text{...}` 等非数学文本槽内 |
| `ctx.inCommandTyping` | `boolean` | 是否正在键入 `\command` 命令名 |
| `ctx.inEnvName` | `boolean` | 是否正在键入 `\begin{...}` / `\end{...}` 环境名 |
| `ctx.tree` | `MathTree \| null` | 当前数学块实时解析树（基于 `before + after` 构建，**不含刚键入的 `key`**） |
| `ctx.relPos` | `number` | 光标（插入 `key` 前）在 `ctx.tree.source` 中的字符偏移（等于 `ctx.before.length`） |
| `ctx.prevObject` | `LatexObject \| null` | 当前槽位内光标左侧紧邻的结构对象 |
| `ctx.currentSlot` | `Slot \| null` | 光标当前所处的最深括号槽位（顶层为 `null`） |
| `ctx.helpers` | `InputRuleHelpers` | 内置辅助函数集合（见 4.3） |

### 4.3 `ctx.helpers` 内置调用函数

```ts
interface InputRuleHelpers {
  /** 展开 $0 / ${0} / ${1}... 占位符，返回 { insert, cursorOffset, nextCursorOffsets? } */
  expandTemplate(tpl: string): {
    insert: string;
    cursorOffset: number;
    nextCursorOffsets?: number[];
  };
  /** 判断带反斜杠命令（如 "\\sin"）是否为已知 LaTeX 命令（含内置表 + 已启用规则命令） */
  isKnownCommand(cmd: string): boolean;
  /** 判断前缀（如 "\\si"）是否为任意已知命令的前缀，用于避免打断正在输入的命令 */
  isCommandPrefix(prefix: string): boolean;
}
```

典型配合写法：

```js
return Object.assign(
  { replaceLength: m[0].length },
  ctx.helpers.expandTemplate("\\frac{\\mathrm{d}" + m[1] + "}{\\mathrm{d}" + m[2] + "}$0")
);
```

### 4.4 实时解析树对象结构（`MathTree` / `LatexObject` / `Slot`）

```ts
interface MathTree {
  source: string;              // 当前数学块源码（不含 key）
  roots: LatexObject[];        // 顶层结构对象列表
  allObjects: LatexObject[];   // 全部节点平铺列表
  oddBarSpans: { from: number; to: number }[];
}

type LatexObject = BracketObject | WordObject | AtomObject;

interface BaseLatexObject {
  id: number;
  kind: "bracket" | "word" | "atom";
  from: number;                // 节点起始偏移
  coreFrom: number;            // 核心内容起始偏移
  coreTo: number;              // 核心内容结束偏移（不含尾随空白）
  to: number;                  // 节点结束偏移（含吸收的尾随空白）
  parent?: BracketObject;      // 所属外层括号对象
  host?: LatexObject;          // 若当前为上下标/后置修饰，指向其宿主对象
  dependents: LatexObject[];   // 挂载在当前对象上的附属上下标/修饰列表
}

interface BracketObject extends BaseLatexObject {
  kind: "bracket";
  subtype: "delim" | "env" | "cmd" | "group" | "script";
  name?: string;               // 如 "\\frac"、"\\sqrt"、"bmatrix"
  headTo?: number;             // 命令头结束偏移
  slots: Slot[];               // 有序参数槽列表
}

interface WordObject extends BaseLatexObject { kind: "word"; text: string; }
interface AtomObject extends BaseLatexObject { kind: "atom"; text: string; }

interface Slot {
  openFrom: number;            // 开界起始
  openCoreTo: number;          // 开界核心结束
  bodyFrom: number;            // 槽体起始（跳过开界后空白）
  bodyTo: number;              // 槽体结束（闭界前）
  closeFrom?: number;          // 闭界前受保护换行起点（若存在）
  closeTo: number;             // 闭界结束
  children: LatexObject[];     // 槽内子对象列表
  mode: "math" | "text" | "raw";
}
```

> **解析树包裹前序对象技巧**：因为 `ctx.tree` 基于 `before + after` 构建（不含刚输入的 `ctx.key`），使用**单字符后缀触发**（`auto` 模式）或 **`hotkey` 模式**时，`ctx.prevObject` 恰好指向光标前的完整数学结构；通过 `var root = prev.host || prev;` 与 `root.dependents` 即可连同 `x_{1}^{2}` 的全部上下标一并包裹。

### 4.5 返回值 `RuleAction` 契约

- 返回 `null` 或 `undefined`：表示不触发。
- 返回动作对象：

```ts
interface RuleAction {
  replaceLength: number;        // 必填 >= 0：从 ctx.text 末尾向前替换的字符数（auto 模式含 key）
  insert: string;               // 必填：要插入的文本
  deleteAfter?: number;         // 可选 >= 0：额外删除光标右侧字符数（默认 0）
  cursorOffset?: number;        // 可选：初始光标相对 insert 开头的偏移（默认 insert.length）
  nextCursorOffsets?: number[]; // 可选：按顺序的后续一次性 Tab 跳点偏移数组
}
```

> 预览机制说明：`exampleInput` 在 `auto` 模式下会将最后一个 Unicode 字符拆成 `ctx.key`、其余作为 `ctx.before`；在 `confirm` / `hotkey` 模式下整串作为 `ctx.before` 且 `ctx.key === ""`。
<!-- SECTION:JS_API_END -->

---

## 5. 标准示例集（可直接导入）

```json
{
  "version": 1,
  "rules": [
    {
      "id": "custom-pdv",
      "name": "偏导模板（双跳点）",
      "group": "自定义",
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
      "name": "集合花括号（Tab 确认）",
      "group": "自定义",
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
      "name": "分段函数（二段快捷键）",
      "group": "自定义",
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
      "name": "右矢态 |psi>",
      "group": "自定义",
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
      "name": "导数生成器 dv<y,x>",
      "group": "自定义",
      "type": "js",
      "enabled": true,
      "scope": "math",
      "triggerMode": "auto",
      "exampleInput": "dv<y,x>",
      "code": "var m = /dv<([^,<>\\n]+),([^,<>\\n]+)>$/.exec(ctx.text);\nif (!m) return null;\nif (m.index > 0 && /[a-zA-Z]/.test(ctx.text[m.index - 1])) return null;\nreturn Object.assign({ replaceLength: m[0].length }, ctx.helpers.expandTemplate(\"\\\\frac{\\\\mathrm{d}\" + m[1] + \"}{\\\\mathrm{d}\" + m[2] + \"}$0\"));"
    },
    {
      "id": "custom-wrap-tilde",
      "name": "为前一个完整对象加波浪号（解析树 JS）",
      "group": "自定义",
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

## 6. JSON 反斜杠转义速查表

| 实际输出 / 匹配意图 | `text` / `regex` 的 JSON 值 | JS 编辑器中的 `code` | 写入 `rules.json` 的 `code` 字符串 |
| :--- | :--- | :--- | :--- |
| LaTeX 命令 `\frac` | `"\\frac"` | `"\\frac"` | `"\\\\frac"` |
| LaTeX 换行 `\\` | `"\\\\"` | `"\\\\"` | `"\\\\\\\\"` |
| 真实换行符 | `"\n"` | `"\n"` | `"\\n"` |
| 正则匹配数字 `\d` | `"\\d"` | `/\d/` | `"/\\d/"` |
| 字符串内双引号 `"` | `"\""` | `"\\\""` | `"\\\"..."` |

---

## 7. AI 输出前自检清单（10 条红线）

1. 根结构是否为 `{ "version": 1, "rules": [...] }`，且无多余非法注释或尾逗号？
2. 每条规则是否包含 `id`、`name`、`group`、`type`、`enabled`、`scope`、`triggerMode`，且 `id` 使用 `custom-` 前缀且无重复？
3. `confirm` 规则是否含合法 `confirmKey`，`hotkey` 规则是否含合法 `hotkey`（最多 2 段）？
4. `regex` 的 `flags` 是否仅含 `i` / `u` / `s`（严禁 `g`、`y`、`m`）？
5. `regex` 是否避开了嵌套可变量词（如 `(a+)+`、`(.*)*`）以免触发 ReDoS 拦截？
6. 占位符是否仅用 `$0` / `${1}` / `${2}`（未使用 `${1:default}`，也未在 `text` 中误用 `$1`）？
7. `js` 规则的 `name` 是否非空，且 `code` 是纯函数体（未包裹 `function(ctx){...}`，无 `async`/`import`）？
8. 需要词边界的 `js` 规则是否在代码内**手动**检查了前导字母 `[a-zA-Z]`？
9. `rules.json` 中 `text`/`regex` 的单反斜杠与 `js` 的双层反斜杠是否全部正确转义？
10. 是否已为每条 `regex` / `js` 规则填写了**一定能命中触发**的 `exampleInput`？
