import { t } from "../i18n";
import { buildMathTree } from "../parser/builder";
import { MathParseOptions } from "../parser/types";
import { buildRuleContext, expandTemplate, splitLastCodePoint } from "./contextBuilder";
import { convertOutputDialect } from "./dialectConverter";
import { buildRuleHelpers, compileValidatedRule } from "./ruleCompiler";
import { evaluateSingleRule, expandRegexReplacement } from "./ruleEngine";
import { InputRule, InputRuleHelpers, OutputDialect, RulePreviewResult } from "./types";
import { validateRule } from "./validation";

function fillEmptyBraces(tex: string): string {
  let out = "";
  let i = 0;
  while (i < tex.length) {
    if (tex[i] === "{" && tex[i + 1] === "}") {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && tex[j] === "\\"; j--) backslashes++;
      if (backslashes % 2 === 0) {
        out += "{\\square}";
        i += 2;
        continue;
      }
    }
    out += tex[i];
    i++;
  }
  return out;
}

function formatTexForMathJax(rawTex: string): string {
  let tex = rawTex.trim();
  if (!tex) return "\\square";

  tex = fillEmptyBraces(tex);
  tex = tex.replace(/\[(\s*)\]/g, "[\\square]");
  tex = tex.replace(/_\{=\}/g, "_{\\square=}");

  tex = tex.replace(/\\left\(\\right\)/g, "\\left(\\square\\right)");
  tex = tex.replace(/\\left\[\\right\]/g, "\\left[\\square\\right]");
  tex = tex.replace(/\\left\\\{\\right\\\}/g, "\\left\\{\\square\\right\\}");
  tex = tex.replace(/\\left\|\\right\|/g, "\\left|\\square\\right|");
  tex = tex.replace(/\\left\.\\right\|/g, "\\left.\\square\\right|");
  tex = tex.replace(/\\left\|\\right\./g, "\\left|\\square\\right.");
  tex = tex.replace(/\\left\\langle\\right\\rangle/g, "\\left\\langle\\square\\right\\rangle");
  tex = tex.replace(/\\left\\lfloor\\right\\rfloor/g, "\\left\\lfloor\\square\\right\\rfloor");
  tex = tex.replace(/\\left\\lceil\\right\\rceil/g, "\\left\\lceil\\square\\right\\rceil");
  tex = tex.replace(/\\left\\Vert\\right\\Vert/g, "\\left\\Vert\\square\\right\\Vert");
  tex = tex.replace(/\(\)/g, "(\\square)");
  tex = tex.replace(/\|\|/g, "|\\square|");
  tex = tex.replace(/\\\{\\\}/g, "\\{\\square\\}");
  tex = tex.replace(/\\langle\s*\\rangle/g, "\\langle \\square \\rangle");
  tex = tex.replace(/\\lfloor\s*\\rfloor/g, "\\lfloor \\square \\rfloor");
  tex = tex.replace(/\\lceil\s*\\rceil/g, "\\lceil \\square \\rceil");
  tex = tex.replace(/\\\|\s*\\\|/g, "\\| \\square \\|");
  tex = tex.replace(/⟨⟩/g, "⟨\\square⟩");
  tex = tex.replace(/⌊⌋/g, "⌊\\square⌋");
  tex = tex.replace(/⌈⌉/g, "⌈\\square⌉");
  tex = tex.replace(/∥∥/g, "∥\\square∥");

  tex = tex.replace(
    /(\\begin\{(?:cases|align|[bpvBV]?matrix|smallmatrix)\})\s*(\\end\{(?:cases|align|[bpvBV]?matrix|smallmatrix)\})/g,
    "$1\\square$2"
  );
  tex = tex.replace(
    /(\\begin\{(?:[bpvBV]?matrix|smallmatrix)\}|\\begin\{array\}\{[^}]*\})([\s\S]*?)(\\end\{(?:[bpvBV]?matrix|smallmatrix|array)\})/g,
    (_, open: string, body: string, close: string) => {
      const filled = body
        .split("\\\\")
        .map((row) =>
          row
            .split("&")
            .map((cell) => (cell.trim().length === 0 ? " \\square " : cell))
            .join("&")
        )
        .join("\\\\");
      return `${open}${filled}${close}`;
    }
  );

  if (tex.includes("&") && !tex.includes("\\begin{")) {
    tex = `\\begin{aligned}x ${tex} y\\end{aligned}`;
  }

  if (/^[_^]/.test(tex)) {
    tex = `x${tex}`;
  }

  return tex;
}

function toCanonicalLatex(
  rawSource: string,
  convertedText: string,
  rule: InputRule,
  inMath: boolean,
  dialect: OutputDialect
): string {
  if (rule.skipDialect || !inMath) return convertedText;
  if (dialect === "latex") return convertedText;
  return convertOutputDialect(rawSource, rawSource.length, "latex").insert;
}

function toDialectOutput(
  text: string,
  cursor: number,
  rule: InputRule,
  inMath: boolean,
  dialect: OutputDialect
): { insert: string; cursorOffset: number } {
  if (rule.skipDialect || !inMath || dialect === "raw") {
    return { insert: text, cursorOffset: cursor };
  }
  return convertOutputDialect(text, cursor, dialect);
}

export interface RulePreviewOptions extends MathParseOptions {
  helpers?: InputRuleHelpers | null;
  allRules?: readonly InputRule[];
}

/**
 * Computes the MathJax preview TeX and dialect-converted output string for any rule.
 * Reuses `ruleEngine`'s exact guard & evaluation pipeline for regex/JS sample previews.
 */
export function evaluateRulePreview(
  rule: InputRule,
  dialect: OutputDialect,
  options?: RulePreviewOptions
): RulePreviewResult {
  const validation = validateRule(rule);
  if (!validation.valid) {
    return { tex: "", rawOutput: "", error: validation.errors[0] };
  }

  const inMath = rule.scope !== "text";

  if (typeof rule.preview === "string" && rule.preview.trim().length > 0) {
    const rawOutput = toDialectOutput(rule.preview, rule.preview.length, rule, inMath, dialect).insert;
    const canonical = toCanonicalLatex(rule.preview, rawOutput, rule, inMath, dialect);
    return { tex: formatTexForMathJax(canonical), rawOutput };
  }

  if (rule.type === "text") {
    const expanded = expandTemplate(rule.replacement);
    const converted = toDialectOutput(expanded.insert, expanded.cursorOffset, rule, inMath, dialect);
    const canonical = toCanonicalLatex(expanded.insert, converted.insert, rule, inMath, dialect);
    return {
      tex: formatTexForMathJax(canonical),
      rawOutput: converted.insert,
    };
  }

  const sample = typeof rule.exampleInput === "string" ? rule.exampleInput : "";
  if (rule.type === "regex" && rule.trigger.length === 0) {
    const expanded = expandTemplate(rule.replacement);
    const converted = toDialectOutput(expanded.insert, expanded.cursorOffset, rule, inMath, dialect).insert;
    const canonical = toCanonicalLatex(expanded.insert, converted, rule, inMath, dialect);
    return {
      tex: formatTexForMathJax(canonical),
      rawOutput: converted,
    };
  }
  if (rule.type === "regex" && sample.length === 0) {
    const rawExpanded = expandRegexReplacement(rule.replacement, ["", "x", "n", "k"]).insert;
    const converted = toDialectOutput(rawExpanded, rawExpanded.length, rule, inMath, dialect).insert;
    const canonical = toCanonicalLatex(rawExpanded, converted, rule, inMath, dialect);
    return {
      tex: formatTexForMathJax(canonical),
      rawOutput: converted,
    };
  }

  if (rule.type === "js" && sample.length === 0) {
    return { tex: "\\text{JS}", rawOutput: t("preview.jsNoSample") };
  }

  const isAuto = rule.triggerMode === "auto";
  const { before, key } = isAuto ? splitLastCodePoint(sample) : { before: sample, key: "" };
  const effectiveHelpers =
    options?.helpers ?? (options?.allRules ? buildRuleHelpers(options.allRules) : null);
  const tree = inMath
    ? buildMathTree(before, { parseAmbiguousBars: options?.parseAmbiguousBars ?? true })
    : null;
  const ctx = buildRuleContext({
    key,
    before,
    after: "",
    inMath,
    inBlockMath: false,
    inCode: false,
    tree,
    relPos: before.length,
    helpers: effectiveHelpers,
  });

  let jsError: string | undefined;
  const compiled = compileValidatedRule(rule);
  const evaluated = evaluateSingleRule(
    compiled,
    ctx,
    dialect,
    rule.triggerMode === "hotkey",
    (_, msg) => {
      jsError = msg;
    }
  );

  if (jsError) {
    return { tex: "", rawOutput: "", error: jsError };
  }
  if (!evaluated) {
    const keyName = rule.type === "regex" ? "preview.regexMismatch" : "preview.jsReturnedNull";
    return { tex: "", rawOutput: "", error: t(keyName, { sample }) };
  }

  const prefixKeep = sample.slice(0, Math.max(0, sample.length - evaluated.rawAction.replaceLength));
  const combinedRaw = prefixKeep + evaluated.rawAction.insert;
  const combinedFinal = prefixKeep + evaluated.finalAction.insert;
  const canonical = toCanonicalLatex(combinedRaw, combinedFinal, rule, inMath, dialect);
  return {
    tex: formatTexForMathJax(canonical),
    rawOutput: combinedFinal,
  };
}
