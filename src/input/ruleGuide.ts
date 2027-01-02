import rulesGuideEn from "../../docs/rules-guide.en.md";
import rulesGuideZh from "../../docs/rules-guide.zh.md";
import { Locale } from "../i18n";
import { EN_MESSAGES } from "../i18n/en";
import { ZH_MESSAGES } from "../i18n/zh";
import { JsInputRule } from "./types";

export {
  parseRuleImportPayload,
  stripJsonCodeFence,
  summarizeMergeImport,
  type MergeRuleImportSummary,
  type ParsedRuleImportPayload,
  type RuleImportMode,
  type RuleImportParseResult,
  type RuleImportSourceKind,
} from "./ruleImportParser";

const JS_SECTION_START = "<!-- SECTION:JS_API_START -->";
const JS_SECTION_END = "<!-- SECTION:JS_API_END -->";

function rawGuideForLocale(locale: Locale): string {
  return locale === "zh" ? rulesGuideZh : rulesGuideEn;
}

function stripSectionMarkers(markdown: string): string {
  return markdown
    .replace(/<!--\s*SECTION:JS_API_START\s*-->\r?\n?/g, "")
    .replace(/<!--\s*SECTION:JS_API_END\s*-->\r?\n?/g, "")
    .trim();
}

/**
 * Returns the complete, clean Markdown authoring specification for `rules.json`.
 */
export function getRuleGuideMarkdown(locale: Locale): string {
  return stripSectionMarkers(rawGuideForLocale(locale));
}

/**
 * Extracts the dedicated JavaScript API reference section from the single-source guide.
 */
export function getJsApiQuickRefMarkdown(locale: Locale): string {
  const raw = rawGuideForLocale(locale);
  const startIdx = raw.indexOf(JS_SECTION_START);
  const endIdx = raw.indexOf(JS_SECTION_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    return raw.slice(startIdx + JS_SECTION_START.length, endIdx).trim();
  }
  return stripSectionMarkers(raw);
}

/**
 * Wraps the full specification in a ready-to-paste AI prompt with a trailing user-request slot.
 */
export function buildAiRulePrompt(locale: Locale): string {
  const guide = getRuleGuideMarkdown(locale);
  if (locale === "zh") {
    return [
      "请作为 Obsidian Struct LaTeX 插件规则编写专家，严格按照以下规范为我编写智能输入规则。",
      "输出要求：仅输出 100% 通过插件 rules.json 校验器的标准 JSON（默认供「导入 → 追加合并」使用，无需包含原有内置规则），反斜杠正确转义，并为每条正则/JS 规则附带可实时预览的 exampleInput。",
      "",
      "---",
      "",
      guide,
      "",
      "---",
      "",
      "请根据上述规范为我编写以下规则（输出可直接复制导入的 JSON 代码块，并简要说明每条规则的触发方式与效果）：",
      "[请在这里描述你想要的规则]",
    ].join("\n");
  }

  return [
    "Act as an Obsidian Struct LaTeX rule authoring expert and write Smart Input rules strictly following the specification below.",
    "Output requirements: provide valid JSON that passes the plugin rules.json validator cleanly (ready for Import → Merge, including only the requested rules), with properly escaped backslashes and a working exampleInput for every regex/JS rule.",
    "",
    "---",
    "",
    guide,
    "",
    "---",
    "",
    "Write rules for the following requirements (output a copy-ready JSON code block plus a brief note on how each rule triggers):",
    "[Describe the rules you want here]",
  ].join("\n");
}

/**
 * Returns true when `code` is empty or matches the untouched built-in draft template.
 */
export function isDefaultJsDraftCode(code: string): boolean {
  const trimmed = code.trim();
  return (
    trimmed.length === 0 ||
    trimmed === ZH_MESSAGES["draft.jsTemplate"].trim() ||
    trimmed === EN_MESSAGES["draft.jsTemplate"].trim()
  );
}

/**
 * Returns true when a JS rule draft has user-written code, sample input, or a preview error
 * worth forwarding to AI for completion or debugging.
 */
export function hasCustomJsDraftContext(
  draft: JsInputRule | null | undefined,
  previewError?: string | null
): boolean {
  if (!draft) return false;
  return (
    !isDefaultJsDraftCode(draft.code) ||
    Boolean(draft.exampleInput?.trim()) ||
    Boolean(previewError?.trim())
  );
}

/**
 * Builds a JS-focused AI prompt; automatically appends the user's current JS draft and
 * preview error when present so AI can directly finish or debug the rule.
 */
export function buildJsRuleAiPrompt(
  locale: Locale,
  draft?: JsInputRule | null,
  previewError?: string | null
): string {
  const guide = getRuleGuideMarkdown(locale);
  const includeDraft = hasCustomJsDraftContext(draft, previewError);

  if (locale === "zh") {
    const lines = [
      "请作为 Obsidian Struct LaTeX 插件 JavaScript 规则编写专家，严格按照以下规范为我编写或修复一条 `type: \"js\"` 智能输入规则。",
      "输出要求：同时给出（1）可直接粘贴到 JS 代码编辑框的纯函数体代码块（无需 JSON 双重转义）与推荐的 exampleInput，（2）可直接导入的完整 JSON 对象。",
      "",
      "---",
      "",
      guide,
      "",
      "---",
      "",
    ];
    if (includeDraft && draft) {
      lines.push("当前正在编辑的 JS 规则草稿如下：");
      lines.push(`- 名称：${draft.name || "(未命名)"}`);
      lines.push(`- 作用域：${draft.scope} | 触发方式：${draft.triggerMode}`);
      if (draft.exampleInput?.trim()) lines.push(`- 示例输入：${draft.exampleInput}`);
      if (previewError?.trim()) lines.push(`- 当前预览/校验报错：${previewError}`);
      lines.push("```js", draft.code, "```", "");
      lines.push("请帮我修复或完善上述规则（补充说明）：");
      lines.push("[请在这里补充你的目标效果或问题]");
    } else {
      lines.push("请根据上述规范为我编写一条 JavaScript 规则：");
      lines.push("[请在这里描述你想要的触发输入与展开效果]");
    }
    return lines.join("\n");
  }

  const lines = [
    "Act as an Obsidian Struct LaTeX JavaScript rule expert and write or fix a `type: \"js\"` Smart Input rule strictly following the specification below.",
    "Output requirements: provide both (1) the raw unescaped JS function body ready to paste into the rule editor plus a working exampleInput, and (2) a valid importable JSON object.",
    "",
    "---",
    "",
    guide,
    "",
    "---",
    "",
  ];
  if (includeDraft && draft) {
    lines.push("Current JS rule draft:");
    lines.push(`- Name: ${draft.name || "(unnamed)"}`);
    lines.push(`- Scope: ${draft.scope} | Trigger mode: ${draft.triggerMode}`);
    if (draft.exampleInput?.trim()) lines.push(`- Example input: ${draft.exampleInput}`);
    if (previewError?.trim()) lines.push(`- Current preview/validation error: ${previewError}`);
    lines.push("```js", draft.code, "```", "");
    lines.push("Please fix or complete this rule (additional details):");
    lines.push("[Describe the desired behavior or issue here]");
  } else {
    lines.push("Write a JavaScript rule for the following requirement:");
    lines.push("[Describe the desired trigger input and output here]");
  }
  return lines.join("\n");
}
