import {
  isInsideUnclosedNonMathScope,
  tokenizeMath,
  wouldMergeControlWord,
} from "./tokenizer";
import { LatexObject, MathTree, SlotMode } from "./types";

/**
 * Walks `objects` top-down to find the deepest slot containing `relPos` and returns its
 * `SlotMode` (`"math" | "text" | "raw"`), or `null` at root level / outside any slot body.
 */
export function getEnclosingSlotMode(
  objects: readonly LatexObject[],
  relPos: number
): SlotMode | null {
  let list = objects;
  let mode: SlotMode | null = null;
  while (true) {
    let descended = false;
    for (const obj of list) {
      if (obj.kind !== "bracket") continue;
      if (relPos < obj.coreFrom || relPos > obj.coreTo) continue;
      for (let s = 0; s < obj.slots.length; s++) {
        const slot = obj.slots[s];
        if (relPos < slot.bodyFrom || relPos > slot.bodyTo) continue;
        mode = slot.mode;
        if (slot.mode !== "math") return mode;
        list = slot.children;
        descended = true;
        break;
      }
      if (descended) break;
    }
    if (!descended) return mode;
  }
}

/**
 * Returns true when `relPos` lies inside a closed `"text"` or `"raw"` command slot.
 */
export function isPosInClosedNonMathSlot(
  objects: readonly LatexObject[],
  relPos: number
): boolean {
  const mode = getEnclosingSlotMode(objects, relPos);
  return mode === "text" || mode === "raw";
}

/**
 * Returns true when `relPos` lies inside a closed `"raw"` command argument slot
 * (such as `\textcolor{...}`, `\href{...}`, `\label{...}`).
 */
export function isPosInRawSlot(tree: MathTree, relPos: number): boolean {
  return getEnclosingSlotMode(tree.roots, relPos) === "raw";
}

/**
 * Returns true when `relPos` lies inside either a closed `"text"`/`"raw"` slot OR an
 * unclosed non-math scope (`\text{...`, `\href{...`, `\textcolor[RGB]{...`).
 */
export function isPosInNonMathScope(tree: MathTree, relPos: number): boolean {
  const clamped = Math.max(0, Math.min(relPos, tree.source.length));
  if (isPosInClosedNonMathSlot(tree.roots, clamped)) return true;
  return isInsideUnclosedNonMathScope(tree.source.slice(0, clamped));
}

/**
 * Returns true when `src` ends inside a math-mode `%` line comment (ignoring escaped `\%`
 * and `%` inside `\text{...}` / raw slots via `tokenizeMath`'s `NonMathScopeTracker`).
 */
export function isEndingInMathComment(src: string): boolean {
  if (src.length === 0) return false;
  const lastNl = Math.max(src.lastIndexOf("\n"), src.lastIndexOf("\r"));
  if (src.indexOf("%", lastNl + 1) === -1) return false;
  const tokens = tokenizeMath(src);
  return tokens.length > 0 && tokens[tokens.length - 1].kind === "comment";
}

/**
 * Extracts the contiguous leading ASCII letter run (`[a-zA-Z]+`) at the start of `text`.
 */
export function extractLeadingAsciiLetters(text: string): string {
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) i++;
    else break;
  }
  return text.slice(0, i);
}

export interface SeamSpacingOptions {
  readonly cursorOffset?: number;
  readonly nextCursorOffsets?: readonly number[];
  readonly allowLeftSpace?: boolean;
  readonly skip?: boolean;
}

export interface SeamSpacingResult {
  readonly insert: string;
  readonly cursorOffset: number;
  readonly nextCursorOffsets?: number[];
  readonly changed: boolean;
}

/**
 * Protects both left and right control-word/letter lexical seams around `insert` (including
 * empty `insert === ""` deletion/replacement) while skipping `%` line comments and non-math scopes.
 * - Left seam space shifts `cursorOffset` and all `nextCursorOffsets` by `+1`.
 * - Right seam space keeps primary `cursorOffset` before the space (preserving immediate
 *   `\sum`+`_`, `<=`+`>`, 1-hit Backspace) while shifting any follow-up `nextCursorOffsets`
 *   that sit at `endBeforeSpace` by `+1` so jumping out lands safely past the separator.
 */
export function applyControlWordSeamSpacing(
  leftBefore: string,
  rightAfter: string,
  rawInsert: string,
  opts: SeamSpacingOptions = {}
): SeamSpacingResult {
  const baseCursor = opts.cursorOffset ?? rawInsert.length;
  const baseNext = opts.nextCursorOffsets;
  if (opts.skip) {
    return {
      insert: rawInsert,
      cursorOffset: baseCursor,
      ...(baseNext ? { nextCursorOffsets: [...baseNext] } : {}),
      changed: false,
    };
  }

  let insert = rawInsert;
  let cursorOffset = baseCursor;
  let nextCursorOffsets = baseNext ? [...baseNext] : undefined;
  let changed = false;

  const allowLeft = opts.allowLeftSpace ?? true;
  if (allowLeft && wouldMergeControlWord(leftBefore, insert) && !isEndingInMathComment(leftBefore)) {
    insert = " " + insert;
    cursorOffset += 1;
    if (nextCursorOffsets) {
      nextCursorOffsets = nextCursorOffsets.map((pos) => pos + 1);
    }
    changed = true;
  }

  const combined = leftBefore + insert;
  if (wouldMergeControlWord(combined, rightAfter) && !isEndingInMathComment(combined)) {
    const endBeforeSpace = insert.length;
    insert = insert + " ";
    if (nextCursorOffsets) {
      nextCursorOffsets = nextCursorOffsets.map((pos) => (pos === endBeforeSpace ? pos + 1 : pos));
    }
    changed = true;
  }

  return {
    insert,
    cursorOffset,
    ...(nextCursorOffsets ? { nextCursorOffsets } : {}),
    changed,
  };
}
