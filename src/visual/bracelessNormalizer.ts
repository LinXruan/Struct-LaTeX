import { isKnownCommand } from "../input/commandCatalog";
import { buildMathTree } from "../parser/builder";
import { COMMAND_SIGNATURES, SIZED_DELIM_PREFIXES } from "../parser/commandTable";
import { LatexObject, MathTree } from "../parser/types";

export interface BracelessScriptSpan {
  wordFrom: number;
  wordTo: number;
  op: "_" | "^";
  bodyFrom: number;
  bodyTo: number;
  objId: number;
}

export interface TextRangeEdit {
  from: number;
  to: number;
  insert: string;
}

export interface BracelessNormalizationPlan {
  edits: TextRangeEdit[];
  mappedRelPos: number;
}

export interface ScriptOrTokenInspection {
  bracelessScript: BracelessScriptSpan | null;
  bodyText: string;
  isUnsafeBlock: boolean;
  isIncomplete: boolean;
  isSafeScriptBody: boolean;
}

/**
 * Plain TeX infix operators and macro definitions that alter surrounding grouping
 * and cannot be safely wrapped with `\class{...}{...}`.
 */
export const UNSAFE_BLOCK_COMMANDS: ReadonlySet<string> = new Set([
  "\\over",
  "\\choose",
  "\\atop",
  "\\above",
  "\\overwithdelims",
  "\\atopwithdelims",
  "\\abovewithdelims",
  "\\def",
  "\\gdef",
  "\\edef",
  "\\xdef",
  "\\let",
  "\\newcommand",
  "\\renewcommand",
  "\\newenvironment",
  "\\renewenvironment",
]);

/**
 * Commands that require a following delimiter/argument token and would throw a TeX
 * parse error if emitted standalone when incomplete.
 */
export const INCOMPLETE_PREFIX_COMMANDS: ReadonlySet<string> = new Set([
  "\\",
  "\\left",
  "\\right",
  "\\middle",
  "\\not",
  "\\begin",
  "\\end",
  ...SIZED_DELIM_PREFIXES.keys(),
]);

/** Bare characters that break TeX math mode when degraded/unmatched. */
export const DANGEROUS_BARE_ATOMS: ReadonlySet<string> = new Set([
  "{",
  "}",
  "\\",
  "_",
  "^",
  "%",
  "#",
  "$",
  "~",
]);

export function isIncompleteCommandWord(text: string): boolean {
  if (INCOMPLETE_PREFIX_COMMANDS.has(text)) return true;
  const sig = COMMAND_SIGNATURES.get(text);
  return sig !== undefined && sig.mandatory > 0;
}

/**
 * Returns true when `body` is a complete, TeX-safe single-token script argument
 * that can be wrapped into `_{body}` / `^{body}` without corrupting syntax (e.g. `x_\` -> `x_{\}`).
 */
export function isSafeSingleScriptBody(body: string): boolean {
  if (!body || body === "&") return false;
  if (DANGEROUS_BARE_ATOMS.has(body)) return false;
  if (UNSAFE_BLOCK_COMMANDS.has(body)) return false;
  if (body.startsWith("\\middle")) return false;
  return !isIncompleteCommandWord(body);
}

/**
 * Parses a brace-less single-token script WordObject (`_2`, `^n`, `_\alpha`)
 * into its operator and body source coordinates.
 */
export function parseBracelessScript(obj: LatexObject): BracelessScriptSpan | null {
  if (obj.kind !== "word") return null;
  if (obj.text.length < 2) return null;
  const op = obj.text[0];
  if (op !== "_" && op !== "^") return null;

  let bodyOffset = 1;
  while (bodyOffset < obj.text.length && /\s/.test(obj.text[bodyOffset])) {
    bodyOffset++;
  }
  if (bodyOffset >= obj.text.length) return null;

  return {
    wordFrom: obj.coreFrom,
    wordTo: obj.coreTo,
    op,
    bodyFrom: obj.coreFrom + bodyOffset,
    bodyTo: obj.coreTo,
    objId: obj.id,
  };
}

/**
 * Single-source semantic classifier for tokens and brace-less scripts (`x_\over`, `x_\middle|`,
 * `x_\not`, `a + \not`, etc.) shared by visual safety checks, normalization, and rendering.
 */
export function inspectScriptOrToken(obj: LatexObject, source: string): ScriptOrTokenInspection {
  if (obj.kind === "bracket") {
    const name = obj.subtype === "cmd" ? (obj.name ?? "") : "";
    const isUnsafeBlock = name !== "" && UNSAFE_BLOCK_COMMANDS.has(name);
    return {
      bracelessScript: null,
      bodyText: name,
      isUnsafeBlock,
      isIncomplete: false,
      isSafeScriptBody: !isUnsafeBlock,
    };
  }

  const bracelessScript = parseBracelessScript(obj);
  const bodyText = bracelessScript
    ? source.slice(bracelessScript.bodyFrom, bracelessScript.bodyTo)
    : obj.text;
  const isUnsafeBlock = UNSAFE_BLOCK_COMMANDS.has(bodyText);
  const isIncomplete = isIncompleteCommandWord(bodyText);
  const isSafeScriptBody = isSafeSingleScriptBody(bodyText);

  return {
    bracelessScript,
    bodyText,
    isUnsafeBlock,
    isIncomplete,
    isSafeScriptBody,
  };
}

function collectBracelessEdits(
  objects: readonly LatexObject[],
  source: string,
  relPos: number,
  deferUnknown: boolean,
  out: TextRangeEdit[]
): void {
  for (const obj of objects) {
    if (obj.kind === "bracket") {
      if (
        obj.subtype === "script" &&
        obj.slots.length === 1 &&
        source[obj.slots[0].openFrom] !== "{"
      ) {
        const slot = obj.slots[0];
        const op = obj.name === "^" ? "^" : "_";
        out.push({ from: obj.coreFrom, to: slot.bodyFrom, insert: `${op}{` });
        collectBracelessEdits(slot.children, source, relPos, deferUnknown, out);
        out.push({ from: slot.bodyTo, to: obj.coreTo, insert: "}" });
        continue;
      }
      for (let s = 0; s < obj.slots.length; s++) {
        const slot = obj.slots[s];
        if (slot.mode !== "math") continue;
        collectBracelessEdits(slot.children, source, relPos, deferUnknown, out);
      }
      continue;
    }

    const info = inspectScriptOrToken(obj, source);
    if (!info.bracelessScript || !info.isSafeScriptBody) continue;
    const span = info.bracelessScript;
    const body = info.bodyText;
    if (
      deferUnknown &&
      relPos === span.wordTo &&
      /^\\[a-zA-Z]+$/.test(body) &&
      !isKnownCommand(body)
    ) {
      continue;
    }
    out.push({ from: span.wordFrom, to: span.bodyFrom, insert: `${span.op}{` });
    out.push({ from: span.bodyTo, to: span.wordTo, insert: "}" });
  }
}

export interface BracelessNormalizationOptions {
  /** When actively typing, defer wrapping an unknown `\cmd` whose end sits at the cursor. */
  deferUnknownCommandAtCursor?: boolean;
}

/**
 * Plans non-overlapping source edits to normalize all safe brace-less scripts in `tree`
 * (`x_1`, `^T`, `x_\alpha`, `x_\frac{a_1}{b}` -> `x_{1}`, `^{T}`, `x_{\alpha}`, `x_{\frac{a_{1}}{b}}`)
 * in a single idempotent pass while deterministically mapping `relPos` across the edits.
 * Returns `null` when nothing needs normalization.
 */
export function planBracelessScriptNormalization(
  tree: MathTree,
  relPos: number,
  options?: BracelessNormalizationOptions
): BracelessNormalizationPlan | null {
  const deferUnknown = Boolean(options?.deferUnknownCommandAtCursor);
  const edits: TextRangeEdit[] = [];
  collectBracelessEdits(tree.roots, tree.source, relPos, deferUnknown, edits);
  if (edits.length === 0) return null;

  let delta = 0;
  let mappedRelPos = relPos;
  let cursorResolved = false;

  for (const ed of edits) {
    if (!cursorResolved) {
      if (relPos < ed.from || (relPos === ed.from && ed.to > ed.from)) {
        mappedRelPos = relPos + delta;
        cursorResolved = true;
      } else if (relPos < ed.to) {
        mappedRelPos = ed.from + delta + ed.insert.length;
        cursorResolved = true;
      }
    }
    delta += ed.insert.length - (ed.to - ed.from);
  }

  if (!cursorResolved) {
    mappedRelPos = relPos + delta;
  }

  return { edits, mappedRelPos };
}

/**
 * Normalizes brace-less scripts inside a standalone LaTeX fragment (used for paste).
 */
export function normalizeBracelessScriptsInText(
  text: string,
  parseAmbiguousBars = true
): string {
  if (!text.includes("_") && !text.includes("^")) return text;
  const tree = buildMathTree(text, { parseAmbiguousBars });
  const plan = planBracelessScriptNormalization(tree, text.length);
  if (!plan) return text;

  let out = "";
  let cursor = 0;
  for (const edit of plan.edits) {
    out += text.slice(cursor, edit.from) + edit.insert;
    cursor = edit.to;
  }
  out += text.slice(cursor);
  return out;
}

function checkPosInTextOrRaw(objects: readonly LatexObject[], relPos: number): boolean {
  for (const obj of objects) {
    if (obj.kind !== "bracket") continue;
    if (relPos < obj.coreFrom || relPos > obj.coreTo) continue;
    for (let s = 0; s < obj.slots.length; s++) {
      const slot = obj.slots[s];
      if (relPos < slot.bodyFrom || relPos > slot.bodyTo) continue;
      if (slot.mode !== "math") return true;
      return checkPosInTextOrRaw(slot.children, relPos);
    }
  }
  return false;
}

/**
 * Returns true when `relPos` lies inside a `\text{...}` text slot or a raw command argument slot.
 */
export function isPosInTextOrRawSlot(tree: MathTree, relPos: number): boolean {
  return checkPosInTextOrRaw(tree.roots, relPos);
}
