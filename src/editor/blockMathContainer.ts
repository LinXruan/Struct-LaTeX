import { EditorState } from "@codemirror/state";
import { isPosInBlockquote, isPosInMarkdownTable } from "./blockquoteContext";

const LIST_ITEM_LINE_RE = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;
const ATX_HEADING_RE = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/;
const INDENTED_CONTINUATION_RE = /^(?:\t| {2,})/;
const LEADING_HSPACE_RE = /^[ \t]+/;
const TRAILING_HSPACE_RE = /[ \t]+$/;

/**
 * Returns the leading Markdown list marker length (including task checkbox) on `lineText`,
 * or `0` when the line does not start a list item.
 */
export function getMarkdownListPrefixLen(lineText: string): number {
  return LIST_ITEM_LINE_RE.exec(lineText)?.[0].length ?? 0;
}

/**
 * Returns true when `lineText` starts a Markdown unordered, ordered, or task list item.
 */
export function isMarkdownListLine(lineText: string): boolean {
  return LIST_ITEM_LINE_RE.test(lineText);
}

/**
 * Returns true when `lineText` is an ATX Markdown heading (`# ...`).
 */
export function isMarkdownHeadingLine(lineText: string): boolean {
  return ATX_HEADING_RE.test(lineText);
}

/**
 * Returns true when `lineText` starts with tab or 2+ spaces (list continuation or code indent).
 */
export function isIndentedContinuationLine(lineText: string): boolean {
  return INDENTED_CONTINUATION_RE.test(lineText);
}

/**
 * Returns true when `pos` sits inside the body of a Markdown list item (at or after the marker).
 */
export function isPosInMarkdownListItem(state: EditorState, pos: number): boolean {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  const line = state.doc.lineAt(clamped);
  const prefixLen = getMarkdownListPrefixLen(line.text);
  return prefixLen > 0 && clamped >= line.from + prefixLen;
}

/**
 * Returns true when the line at `pos` is a top-level prose line eligible for standalone
 * multiline `$$...$$` display math (excluding blockquotes, callouts, tables, list items,
 * headings, and indented continuation/code lines).
 */
export function isTopLevelBlockEligibleLine(state: EditorState, pos: number): boolean {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  if (isPosInBlockquote(state, clamped) || isPosInMarkdownTable(state, clamped)) {
    return false;
  }
  const lineText = state.doc.lineAt(clamped).text;
  if (
    isMarkdownListLine(lineText) ||
    isMarkdownHeadingLine(lineText) ||
    isIndentedContinuationLine(lineText)
  ) {
    return false;
  }
  return true;
}

/**
 * Returns true when a closed block math span `[blockFrom, blockTo]` lies on top-level
 * eligible line(s) safe for outer standalone-line and inner-newline normalization.
 */
export function isBlockMathNormalizableTopLevel(
  state: EditorState,
  blockFrom: number,
  blockTo: number
): boolean {
  if (!isTopLevelBlockEligibleLine(state, blockFrom)) return false;
  const startLine = state.doc.lineAt(blockFrom);
  const endLine = state.doc.lineAt(blockTo);
  if (endLine.number !== startLine.number) {
    if (isPosInBlockquote(state, blockTo) || isPosInMarkdownTable(state, blockTo)) {
      return false;
    }
    if (isMarkdownListLine(endLine.text)) return false;
  }
  return true;
}

export interface AdaptedBlockInsert {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  readonly cursorOffset: number;
}

/**
 * Adapts a multiline `$$...$$` block insertion on a top-level prose line so opening and
 * closing `$$` land on clean standalone lines (absorbing adjacent horizontal spaces and
 * breaking before/after surrounding prose while leaving single-line containers untouched).
 */
export function adaptTopLevelBlockMathInsert(
  baseState: EditorState,
  from: number,
  baseTo: number,
  targetTo: number,
  insert: string,
  cursorOffset: number
): AdaptedBlockInsert {
  if (!insert.startsWith("$$") || !insert.endsWith("$$") || !insert.includes("\n")) {
    return { from, to: targetTo, insert, cursorOffset };
  }
  if (!isTopLevelBlockEligibleLine(baseState, from)) {
    return { from, to: targetTo, insert, cursorOffset };
  }

  const doc = baseState.doc;
  const fromLine = doc.lineAt(from);
  const toLine = doc.lineAt(baseTo);
  const prefix = doc.sliceString(fromLine.from, from);
  const suffix = doc.sliceString(baseTo, toLine.to);

  let nextFrom = from;
  let nextTo = targetTo;
  let nextInsert = insert;
  let nextCursor = cursorOffset;

  if (prefix.length > 0) {
    if (prefix.trim().length > 0) {
      const trailSpaces = TRAILING_HSPACE_RE.exec(prefix)?.[0].length ?? 0;
      nextFrom -= trailSpaces;
      nextInsert = "\n" + nextInsert;
      nextCursor += 1;
    } else {
      nextFrom = fromLine.from;
    }
  }

  if (suffix.length > 0) {
    if (suffix.trim().length > 0) {
      const leadSpaces = LEADING_HSPACE_RE.exec(suffix)?.[0].length ?? 0;
      nextTo += leadSpaces;
      nextInsert = nextInsert + "\n";
    } else {
      nextTo += suffix.length;
    }
  }

  return {
    from: nextFrom,
    to: nextTo,
    insert: nextInsert,
    cursorOffset: nextCursor,
  };
}
