import { isKnownCommand } from "../input/commandCatalog";
import { buildMathTree } from "../parser/builder";
import { COMMAND_SIGNATURES, SIZED_DELIM_PREFIXES } from "../parser/commandTable";
import { LatexObject, MathTree } from "../parser/types";
import { isColorSwitchBracket, isRawFirstSlotCommand } from "./visualTreeModel";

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

/**
 * Commands that require a following delimiter/argument token and would throw a TeX
 * parse error if emitted standalone when incomplete.
 */
export const INCOMPLETE_PREFIX_COMMANDS: ReadonlySet<string> = new Set([
  "\\",
  "\\left",
  "\\right",
  "\\middle",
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

function collectBracelessScripts(
  objects: readonly LatexObject[],
  source: string,
  out: BracelessScriptSpan[]
): void {
  for (const obj of objects) {
    if (obj.kind === "bracket") {
      if (obj.subtype === "script" && obj.slots.length === 1 && source[obj.slots[0].openFrom] !== "{") {
        const slot = obj.slots[0];
        out.push({
          wordFrom: obj.coreFrom,
          wordTo: obj.coreTo,
          op: obj.name === "^" ? "^" : "_",
          bodyFrom: slot.bodyFrom,
          bodyTo: slot.bodyTo,
          objId: obj.id,
        });
        continue;
      }
      if (isColorSwitchBracket(obj)) continue;
      const skipFirst = isRawFirstSlotCommand(obj);
      for (let s = 0; s < obj.slots.length; s++) {
        if (skipFirst && s === 0) continue;
        const slot = obj.slots[s];
        if (slot.textMode) continue;
        collectBracelessScripts(slot.children, source, out);
      }
      continue;
    }

    const span = parseBracelessScript(obj);
    if (!span) continue;
    const body = source.slice(span.bodyFrom, span.bodyTo);
    if (!isSafeSingleScriptBody(body)) continue;
    out.push(span);
  }
}

export interface BracelessNormalizationOptions {
  /** When actively typing, defer wrapping an unknown `\cmd` whose end sits at the cursor. */
  deferUnknownCommandAtCursor?: boolean;
}

/**
 * Plans non-overlapping source edits to normalize all safe brace-less scripts in `tree`
 * (`x_1`, `^T`, `x_\alpha` -> `x_{1}`, `^{T}`, `x_{\alpha}`), while deterministically
 * mapping `relPos` across the edits. Returns `null` when nothing needs normalization.
 */
export function planBracelessScriptNormalization(
  tree: MathTree,
  relPos: number,
  options?: BracelessNormalizationOptions
): BracelessNormalizationPlan | null {
  const spans: BracelessScriptSpan[] = [];
  collectBracelessScripts(tree.roots, tree.source, spans);
  if (spans.length === 0) return null;

  const deferUnknown = Boolean(options?.deferUnknownCommandAtCursor);
  const edits: TextRangeEdit[] = [];
  let delta = 0;
  let mappedRelPos = relPos;
  let cursorResolved = false;

  for (const span of spans) {
    const body = tree.source.slice(span.bodyFrom, span.bodyTo);
    if (
      deferUnknown &&
      relPos === span.wordTo &&
      /^\\[a-zA-Z]+$/.test(body) &&
      !isKnownCommand(body)
    ) {
      continue;
    }
    const insert = `${span.op}{${body}}`;
    edits.push({ from: span.wordFrom, to: span.wordTo, insert });

    if (!cursorResolved) {
      if (relPos <= span.wordFrom) {
        mappedRelPos = relPos + delta;
        cursorResolved = true;
      } else if (relPos < span.wordTo) {
        mappedRelPos = span.wordFrom + delta + 2 + Math.max(0, relPos - span.bodyFrom);
        cursorResolved = true;
      }
    }

    delta += insert.length - (span.wordTo - span.wordFrom);
  }

  if (edits.length === 0) return null;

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
    if (isColorSwitchBracket(obj)) {
      const slot = obj.slots[0];
      if (slot && relPos >= slot.bodyFrom && relPos <= slot.bodyTo) return true;
      continue;
    }
    const skipFirst = isRawFirstSlotCommand(obj);
    for (let s = 0; s < obj.slots.length; s++) {
      const slot = obj.slots[s];
      if (relPos < slot.bodyFrom || relPos > slot.bodyTo) continue;
      if (slot.textMode || (skipFirst && s === 0)) return true;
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
