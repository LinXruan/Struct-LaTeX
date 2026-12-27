import { EditorState, StateField, Text, Transaction } from "@codemirror/state";
import { isExcludedMarkdownRegion, scanTreeMathRegion } from "./mathRegionScan";

function isEscapedByOddBackslashes(doc: Text, pos: number): boolean {
  let count = 0;
  for (let i = pos - 1; i >= 0 && doc.sliceString(i, i + 1) === "\\"; i--) {
    count++;
  }
  return count % 2 === 1;
}

function hasIsolatedUnescapedDoubleDollarAt(state: EditorState, pos: number): boolean {
  const doc = state.doc;
  const docLen = doc.length;
  if (pos < 1 || pos >= docLen) return false;
  if (doc.sliceString(pos - 1, pos + 1) !== "$$") return false;
  if (pos >= 2 && doc.sliceString(pos - 2, pos - 1) === "$") return false;
  if (pos + 1 < docLen && doc.sliceString(pos + 1, pos + 2) === "$") return false;
  if (isEscapedByOddBackslashes(doc, pos - 1)) return false;
  return !isExcludedMarkdownRegion(state, pos);
}

/**
 * Structural proof 1: a single non-multiline insertion of `$$` (with optional outer spaces)
 * wrapped the collapsed caret at `[pos - 1, pos + 1]` (covers `js-math-delim`, Obsidian's
 * native `$` auto-close, and undo reverting `$$\n\n$$` back to `$|$`, while rejecting single
 * `$` typing next to an existing `$` and pastes whose caret lands after `$$`).
 */
function didInsertEmptyInlinePair(tr: Transaction, pos: number): boolean {
  let matched = false;
  tr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
    if (matched) return;
    if (fromB <= pos - 1 && toB >= pos + 1) {
      const inserted = tr.state.doc.sliceString(fromB, toB);
      if (!inserted.includes("\n") && inserted.trim() === "$$") {
        matched = true;
      }
    }
  });
  return matched;
}

/**
 * Structural proof 2: the start selection lived strictly inside a closed inline math region
 * whose delimiters mapped across `tr.changes` to collapse cleanly into `[pos - 1, pos + 1]`
 * (covers backspacing, cutting, or undoing the last character inside `$x$` -> `$|$`).
 */
function didEmptyInlineRegionCollapseTo(tr: Transaction, pos: number): boolean {
  if (tr.startState.selection.ranges.length !== 1) return false;
  const startSel = tr.startState.selection.main;
  const scan = scanTreeMathRegion(tr.startState, startSel.from);
  if (scan.status !== "found") return false;
  const { region } = scan;
  if (region.isBlock || !region.isClosed) return false;
  if (startSel.from < region.contentFrom || startSel.to > region.contentTo) return false;
  return (
    tr.changes.mapPos(region.blockFrom, -1) === pos - 1 &&
    tr.changes.mapPos(region.blockTo, 1) === pos + 1
  );
}

/**
 * Tracks the exact caret position of an actively created/emptied inline math pair `$|$`,
 * disambiguating in-flight empty inline editing from block `$$` delimiters even when HyperMD
 * pairs the temporary `$$` with an existing `$$...$$` block below.
 */
export const emptyInlinePairField = StateField.define<number | null>({
  create() {
    return null;
  },
  update(prev, tr) {
    if (tr.state.selection.ranges.length !== 1 || !tr.state.selection.main.empty) {
      return null;
    }
    const pos = tr.state.selection.main.head;

    if (!tr.docChanged) {
      return prev !== null && pos === prev && hasIsolatedUnescapedDoubleDollarAt(tr.state, pos)
        ? pos
        : null;
    }

    if (!hasIsolatedUnescapedDoubleDollarAt(tr.state, pos)) {
      return null;
    }

    if (didInsertEmptyInlinePair(tr, pos) || didEmptyInlineRegionCollapseTo(tr, pos)) {
      return pos;
    }

    return null;
  },
});

/**
 * Returns the active empty-inline caret position when `emptyInlinePairField` is installed on
 * `state` (`number | null`), or `undefined` when the field is not installed (e.g. bare tests).
 */
export function getActiveEmptyInlinePairPos(state: EditorState): number | null | undefined {
  return state.field(emptyInlinePairField, false);
}

/**
 * Returns true when `pos` is the proven in-flight empty inline `$|$` tracked by
 * `emptyInlinePairField` on `state`.
 */
export function isActiveEmptyInlinePair(state: EditorState, pos: number): boolean {
  return state.field(emptyInlinePairField, false) === pos;
}
