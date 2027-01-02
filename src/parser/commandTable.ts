import { SlotMode } from "./types";

export interface CommandParam {
  readonly kind: "brace" | "bracket";
  readonly optional?: boolean;
  readonly mode: SlotMode;
}

export interface CommandSignature {
  /** Ordered argument slots declared for this command */
  readonly params: readonly CommandParam[];
  /** Number of mandatory (non-optional) slots */
  readonly mandatory: number;
  /** True when any parameter slot uses `"raw"` or `"text"` mode */
  readonly hasNonMathSlot?: boolean;
  /** True when the command accepts an optional `*` variant immediately after its name */
  readonly allowStar?: boolean;
}

const BRACE_MATH: CommandParam = { kind: "brace", mode: "math" };
const BRACE_RAW: CommandParam = { kind: "brace", mode: "raw" };
const BRACE_TEXT: CommandParam = { kind: "brace", mode: "text" };
const OPT_BRACKET_MATH: CommandParam = { kind: "bracket", optional: true, mode: "math" };
const OPT_BRACKET_RAW: CommandParam = { kind: "bracket", optional: true, mode: "raw" };

function sig(...params: CommandParam[]): CommandSignature {
  let mandatory = 0;
  let hasNonMathSlot = false;
  for (const p of params) {
    if (!p.optional) mandatory++;
    if (p.mode !== "math") hasNonMathSlot = true;
  }
  return hasNonMathSlot
    ? { params, mandatory, hasNonMathSlot: true }
    : { params, mandatory };
}

function sigStar(...params: CommandParam[]): CommandSignature {
  return { ...sig(...params), allowStar: true };
}

const MATH1 = sig(BRACE_MATH);
const MATH1_STAR = sigStar(BRACE_MATH);
const MATH2 = sig(BRACE_MATH, BRACE_MATH);
const OPT_MATH_MATH1 = sig(OPT_BRACKET_MATH, BRACE_MATH);
const RAW1 = sig(BRACE_RAW);
const RAW1_STAR = sigStar(BRACE_RAW);
const OPT_RAW_RAW1 = sig(OPT_BRACKET_RAW, BRACE_RAW);
const OPT_RAW_RAW2 = sig(OPT_BRACKET_RAW, BRACE_RAW, BRACE_RAW);
const OPT_RAW_MATH1 = sig(OPT_BRACKET_RAW, BRACE_MATH);
const RAW_MATH = sig(BRACE_RAW, BRACE_MATH);
const OPT_RAW_RAW_MATH = sig(OPT_BRACKET_RAW, BRACE_RAW, BRACE_MATH);
const OPT_RAW_RAW2_MATH = sig(OPT_BRACKET_RAW, BRACE_RAW, BRACE_RAW, BRACE_MATH);
const ENCLOSE_SIG = sig(BRACE_RAW, OPT_BRACKET_RAW, BRACE_MATH);
const RAISEBOX_SIG = sig(BRACE_RAW, OPT_BRACKET_RAW, OPT_BRACKET_RAW, BRACE_MATH);
const TEXT1 = sig(BRACE_TEXT);

export const COMMAND_SIGNATURES: ReadonlyMap<string, CommandSignature> = new Map([
  // Two mandatory linked slots
  ["\\frac", MATH2],
  ["\\dfrac", MATH2],
  ["\\tfrac", MATH2],
  ["\\cfrac", MATH2],
  ["\\binom", MATH2],
  ["\\dbinom", MATH2],
  ["\\tbinom", MATH2],
  ["\\overset", MATH2],
  ["\\underset", MATH2],
  ["\\stackrel", MATH2],
  ["\\xrightarrow", OPT_MATH_MATH1],
  ["\\xleftarrow", OPT_MATH_MATH1],
  ["\\xRightarrow", OPT_MATH_MATH1],
  ["\\xLeftarrow", OPT_MATH_MATH1],
  ["\\xleftrightarrow", OPT_MATH_MATH1],
  ["\\sqrt", OPT_MATH_MATH1],

  // Single mandatory slot (math formatting / accents / operators)
  ["\\mathbf", MATH1],
  ["\\mathrm", MATH1],
  ["\\mathcal", MATH1],
  ["\\mathbb", MATH1],
  ["\\mathfrak", MATH1],
  ["\\mathsf", MATH1],
  ["\\mathtt", MATH1],
  ["\\mathit", MATH1],
  ["\\boldsymbol", MATH1],
  ["\\bm", MATH1],
  ["\\operatorname", MATH1_STAR],
  ["\\overline", MATH1],
  ["\\underline", MATH1],
  ["\\overbrace", MATH1],
  ["\\underbrace", MATH1],
  ["\\hat", MATH1],
  ["\\widehat", MATH1],
  ["\\tilde", MATH1],
  ["\\widetilde", MATH1],
  ["\\vec", MATH1],
  ["\\bar", MATH1],
  ["\\dot", MATH1],
  ["\\ddot", MATH1],
  ["\\boxed", MATH1],
  ["\\cancel", MATH1],
  ["\\phantom", MATH1],
  ["\\substack", MATH1],

  // Commands containing raw non-math arguments (color names, dimensions, CSS, labels, URLs)
  ["\\textcolor", OPT_RAW_RAW_MATH],
  ["\\colorbox", OPT_RAW_RAW_MATH],
  ["\\fcolorbox", OPT_RAW_RAW2_MATH],
  ["\\color", OPT_RAW_RAW1],
  ["\\hspace", RAW1_STAR],
  ["\\vspace", RAW1_STAR],
  ["\\rule", OPT_RAW_RAW2],
  ["\\raisebox", RAISEBOX_SIG],
  ["\\smash", OPT_RAW_MATH1],
  ["\\class", RAW_MATH],
  ["\\style", RAW_MATH],
  ["\\cssId", RAW_MATH],
  ["\\bbox", OPT_RAW_MATH1],
  ["\\href", RAW_MATH],
  ["\\enclose", ENCLOSE_SIG],
  ["\\unicode", OPT_RAW_RAW1],
  ["\\require", RAW1],
  ["\\label", RAW1],
  ["\\ref", RAW1],
  ["\\eqref", RAW1],
  ["\\tag", RAW1_STAR],

  // Text-mode commands (spaces inside remain ordinary visible text spaces)
  ["\\text", TEXT1],
  ["\\textrm", TEXT1],
  ["\\textbf", TEXT1],
  ["\\textit", TEXT1],
  ["\\texttt", TEXT1],
  ["\\textsf", TEXT1],
  ["\\textnormal", TEXT1],
  ["\\textsc", TEXT1],
  ["\\textsl", TEXT1],
  ["\\textup", TEXT1],
  ["\\textmd", TEXT1],
  ["\\mbox", TEXT1],
  ["\\hbox", TEXT1],
]);

/** Returns true when `cmd` is a known command whose argument signature includes a text-mode slot. */
export function isTextModeCommand(cmd: string): boolean {
  const sigEntry = COMMAND_SIGNATURES.get(cmd);
  if (!sigEntry?.hasNonMathSlot) return false;
  return sigEntry.params.some((p) => p.mode === "text");
}

/** Single-char delimiters valid immediately after `\left` or `\right` */
export const SINGLE_CHAR_DELIMS = new Set([
  "(",
  ")",
  "[",
  "]",
  "|",
  ".",
  "/",
  "<",
  ">",
]);

/** Escaped / named command delimiters valid immediately after `\left` or `\right` */
export const COMMAND_DELIMS = new Set([
  "\\{",
  "\\}",
  "\\|",
  "\\backslash",
  "\\Vert",
  "\\vert",
  "\\lvert",
  "\\rvert",
  "\\lVert",
  "\\rVert",
  "\\langle",
  "\\rangle",
  "\\lfloor",
  "\\rfloor",
  "\\lceil",
  "\\rceil",
  "\\uparrow",
  "\\downarrow",
  "\\updownarrow",
  "\\Uparrow",
  "\\Downarrow",
  "\\Updownarrow",
  "\\ulcorner",
  "\\urcorner",
  "\\llcorner",
  "\\lrcorner",
]);

/** Environments that take a mandatory `{...}` header argument immediately after `\begin{env}` */
export const ENV_MANDATORY_HEADER_ARGS = new Set([
  "array",
  "alignat",
  "alignat*",
  "alignedat",
  "subarray",
]);

/** Environments that may take an optional `[t]` / `[b]` / `[c]` header argument */
export const ENV_OPTIONAL_HEADER_ARGS = new Set([
  "aligned",
  "gathered",
  "alignedat",
  "array",
]);

/** Commands that attach as unidirectional postfix modifiers onto the preceding host */
export const POSTFIX_MODIFIER_COMMANDS = new Set([
  "\\limits",
  "\\nolimits",
]);

/** Sized delimiter prefix commands (`\bigl`, `\Bigr`, `\bigm`, `\big`, ...) and their pairing tier/role */
export interface SizedDelimPrefixInfo {
  tier: "big" | "Big" | "bigg" | "Bigg";
  role: "open" | "close" | "mid" | "neutral";
}

export const SIZED_DELIM_PREFIXES: ReadonlyMap<string, SizedDelimPrefixInfo> = new Map([
  ["\\big", { tier: "big", role: "neutral" }],
  ["\\bigl", { tier: "big", role: "open" }],
  ["\\bigr", { tier: "big", role: "close" }],
  ["\\bigm", { tier: "big", role: "mid" }],
  ["\\Big", { tier: "Big", role: "neutral" }],
  ["\\Bigl", { tier: "Big", role: "open" }],
  ["\\Bigr", { tier: "Big", role: "close" }],
  ["\\Bigm", { tier: "Big", role: "mid" }],
  ["\\bigg", { tier: "bigg", role: "neutral" }],
  ["\\biggl", { tier: "bigg", role: "open" }],
  ["\\biggr", { tier: "bigg", role: "close" }],
  ["\\biggm", { tier: "bigg", role: "mid" }],
  ["\\Bigg", { tier: "Bigg", role: "neutral" }],
  ["\\Biggl", { tier: "Bigg", role: "open" }],
  ["\\Biggr", { tier: "Bigg", role: "close" }],
  ["\\Biggm", { tier: "Bigg", role: "mid" }],
]);

/** Relation symbols recognized inside composite align line-breaks like `\\ =&` or `\\ ⇔&` */
export const ALIGN_BREAK_RELATIONS = [
  "\\Leftrightarrow",
  "\\Rightarrow",
  "\\Leftarrow",
  "\\approx",
  "⇔",
  "⇒",
  "⇐",
  "≈",
  "=",
];
