import { SlotMode } from "./types";

export interface CommandSignature {
  /** Number of mandatory `{...}` slots */
  mandatory: number;
  /** Whether an optional `[...]` slot may precede the mandatory slot(s) */
  optionalBracket?: boolean;
  /** Mode for the optional `[...]` slot when present (defaults to `"math"`) */
  optionalMode?: SlotMode;
  /** Per-slot mode for mandatory slots (defaults to `"math"`) */
  slotModes?: readonly SlotMode[];
}

const RAW1: readonly SlotMode[] = ["raw"];
const RAW2: readonly SlotMode[] = ["raw", "raw"];
const RAW_MATH: readonly SlotMode[] = ["raw", "math"];
const RAW2_MATH: readonly SlotMode[] = ["raw", "raw", "math"];
const TEXT1: readonly SlotMode[] = ["text"];

export const COMMAND_SIGNATURES: ReadonlyMap<string, CommandSignature> = new Map([
  // Two mandatory linked slots
  ["\\frac", { mandatory: 2 }],
  ["\\dfrac", { mandatory: 2 }],
  ["\\tfrac", { mandatory: 2 }],
  ["\\cfrac", { mandatory: 2 }],
  ["\\binom", { mandatory: 2 }],
  ["\\dbinom", { mandatory: 2 }],
  ["\\tbinom", { mandatory: 2 }],
  ["\\overset", { mandatory: 2 }],
  ["\\underset", { mandatory: 2 }],
  ["\\stackrel", { mandatory: 2 }],
  ["\\xrightarrow", { mandatory: 1, optionalBracket: true }],
  ["\\xleftarrow", { mandatory: 1, optionalBracket: true }],
  ["\\xRightarrow", { mandatory: 1, optionalBracket: true }],
  ["\\xLeftarrow", { mandatory: 1, optionalBracket: true }],
  ["\\xleftrightarrow", { mandatory: 1, optionalBracket: true }],
  ["\\sqrt", { mandatory: 1, optionalBracket: true }],

  // Single mandatory slot (math formatting / accents / operators)
  ["\\mathbf", { mandatory: 1 }],
  ["\\mathrm", { mandatory: 1 }],
  ["\\mathcal", { mandatory: 1 }],
  ["\\mathbb", { mandatory: 1 }],
  ["\\mathfrak", { mandatory: 1 }],
  ["\\mathsf", { mandatory: 1 }],
  ["\\mathtt", { mandatory: 1 }],
  ["\\mathit", { mandatory: 1 }],
  ["\\boldsymbol", { mandatory: 1 }],
  ["\\bm", { mandatory: 1 }],
  ["\\operatorname", { mandatory: 1 }],
  ["\\overline", { mandatory: 1 }],
  ["\\underline", { mandatory: 1 }],
  ["\\overbrace", { mandatory: 1 }],
  ["\\underbrace", { mandatory: 1 }],
  ["\\hat", { mandatory: 1 }],
  ["\\widehat", { mandatory: 1 }],
  ["\\tilde", { mandatory: 1 }],
  ["\\widetilde", { mandatory: 1 }],
  ["\\vec", { mandatory: 1 }],
  ["\\bar", { mandatory: 1 }],
  ["\\dot", { mandatory: 1 }],
  ["\\ddot", { mandatory: 1 }],
  ["\\boxed", { mandatory: 1 }],
  ["\\cancel", { mandatory: 1 }],
  ["\\phantom", { mandatory: 1 }],
  ["\\substack", { mandatory: 1 }],

  // Commands containing raw non-math arguments (color names, dimensions, CSS, labels, URLs)
  ["\\textcolor", { mandatory: 2, optionalBracket: true, optionalMode: "raw", slotModes: RAW_MATH }],
  ["\\colorbox", { mandatory: 2, optionalBracket: true, optionalMode: "raw", slotModes: RAW_MATH }],
  ["\\fcolorbox", { mandatory: 3, optionalBracket: true, optionalMode: "raw", slotModes: RAW2_MATH }],
  ["\\color", { mandatory: 1, optionalBracket: true, optionalMode: "raw", slotModes: RAW1 }],
  ["\\hspace", { mandatory: 1, slotModes: RAW1 }],
  ["\\vspace", { mandatory: 1, slotModes: RAW1 }],
  ["\\rule", { mandatory: 2, optionalBracket: true, optionalMode: "raw", slotModes: RAW2 }],
  ["\\raisebox", { mandatory: 2, slotModes: RAW_MATH }],
  ["\\smash", { mandatory: 1, optionalBracket: true, optionalMode: "raw" }],
  ["\\class", { mandatory: 2, slotModes: RAW_MATH }],
  ["\\style", { mandatory: 2, slotModes: RAW_MATH }],
  ["\\cssId", { mandatory: 2, slotModes: RAW_MATH }],
  ["\\bbox", { mandatory: 1, optionalBracket: true, optionalMode: "raw" }],
  ["\\href", { mandatory: 2, slotModes: RAW_MATH }],
  ["\\enclose", { mandatory: 2, optionalBracket: true, optionalMode: "raw", slotModes: RAW_MATH }],
  ["\\unicode", { mandatory: 1, optionalBracket: true, optionalMode: "raw", slotModes: RAW1 }],
  ["\\require", { mandatory: 1, slotModes: RAW1 }],
  ["\\label", { mandatory: 1, slotModes: RAW1 }],
  ["\\ref", { mandatory: 1, slotModes: RAW1 }],
  ["\\eqref", { mandatory: 1, slotModes: RAW1 }],

  // Text-mode commands (spaces inside remain ordinary visible text spaces)
  ["\\text", { mandatory: 1, slotModes: TEXT1 }],
  ["\\textrm", { mandatory: 1, slotModes: TEXT1 }],
  ["\\textbf", { mandatory: 1, slotModes: TEXT1 }],
  ["\\textit", { mandatory: 1, slotModes: TEXT1 }],
  ["\\mbox", { mandatory: 1, slotModes: TEXT1 }],
]);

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
  "flalign",
]);

/** Environments that may take an optional `[t]` / `[b]` / `[c]` header argument */
export const ENV_OPTIONAL_HEADER_ARGS = new Set([
  "aligned",
  "gathered",
  "array",
  "matrix",
  "pmatrix",
  "bmatrix",
  "Bmatrix",
  "vmatrix",
  "Vmatrix",
  "cases",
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
