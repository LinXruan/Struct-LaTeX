import { EditorState, Text } from "@codemirror/state";
import {
  getLineBlockquoteInfo,
  isPosInBlockquote,
  isPosInMarkdownTable,
} from "./blockquoteContext";

const LIST_ITEM_MARKER_RE = /^([ \t]*)((?:[-+*]|\d{1,9}[.)])[ \t]+)/;
const LIST_ITEM_LINE_RE = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;
const ATX_HEADING_RE = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/;
const CLOSING_FENCE_RE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
const OPENING_FENCE_RE = /^([ \t]*)(`{3,}|~{3,})/;
const STANDALONE_BLOCK_DELIM_RE = /^[ \t]*\$\$[ \t]*$/;
const LEADING_HSPACE_RE = /^[ \t]+/;
const TRAILING_HSPACE_RE = /[ \t]+$/;
const INDENTED_CODE_WIDTH = 4;
const MAX_LIST_CONTINUATION_SCAN_LINES = 200;

function computeColumnWidth(text: string): number {
  let col = 0;
  for (let i = 0; i < text.length; i++) {
    col += text[i] === "\t" ? 4 - (col % 4) : 1;
  }
  return col;
}

/**
 * Computes CommonMark leading horizontal whitespace column width on `lineText`
 * (spaces advance by 1; tabs advance to the next 4-column stop).
 */
export function getLeadingIndentWidth(lineText: string): number {
  let width = 0;
  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    if (ch === " ") {
      width += 1;
    } else if (ch === "\t") {
      width += 4 - (width % 4);
    } else {
      break;
    }
  }
  return width;
}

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
 * Returns true when `lineText` has 4+ columns of CommonMark indentation (indented code block
 * at top level, or deeply nested list continuation).
 */
export function isIndentedCodeLine(lineText: string): boolean {
  return getLeadingIndentWidth(lineText) >= INDENTED_CODE_WIDTH;
}

/**
 * Returns the enclosing Markdown list item's CommonMark content indentation column width
 * when `lineNumber` (1-based) is an indented continuation line belonging to a preceding
 * list item (tight, loose, or nested), or `null` otherwise.
 */
export function findEnclosingListContentIndent(doc: Text, lineNumber: number): number | null {
  if (lineNumber < 2 || lineNumber > doc.lines) return null;

  const lineText = doc.line(lineNumber).text;
  const indentWidth = getLeadingIndentWidth(lineText);
  if (indentWidth === 0 || isMarkdownListLine(lineText)) return null;

  let sawBlankLine = false;
  let sawZeroIndentProse = false;
  let inPriorBlockMath = false;
  let skipFenceChar: string | null = null;
  let skipFenceIndent = 0;
  const minLine = Math.max(1, lineNumber - MAX_LIST_CONTINUATION_SCAN_LINES);

  for (let i = lineNumber - 1; i >= minLine; i--) {
    const text = doc.line(i).text;

    if (skipFenceChar !== null) {
      const openFence = OPENING_FENCE_RE.exec(text);
      if (
        openFence &&
        openFence[2][0] === skipFenceChar &&
        getLeadingIndentWidth(openFence[1]) <= skipFenceIndent
      ) {
        skipFenceChar = null;
      }
      continue;
    }

    if (STANDALONE_BLOCK_DELIM_RE.test(text)) {
      if (inPriorBlockMath) {
        inPriorBlockMath = false;
        if (getLeadingIndentWidth(text) === 0) {
          if (sawBlankLine) return null;
          sawZeroIndentProse = true;
        }
      } else {
        inPriorBlockMath = true;
      }
      continue;
    }
    if (inPriorBlockMath) continue;

    if (text.trim().length === 0) {
      if (sawZeroIndentProse) return null;
      sawBlankLine = true;
      continue;
    }

    const closeFence = CLOSING_FENCE_RE.exec(text);
    if (closeFence) {
      const fenceIndent = getLeadingIndentWidth(closeFence[1]);
      if (fenceIndent === 0) return null;
      skipFenceChar = closeFence[2][0];
      skipFenceIndent = fenceIndent;
      continue;
    }

    const listMatch = LIST_ITEM_MARKER_RE.exec(text);
    if (listMatch) {
      const itemIndent = getLeadingIndentWidth(listMatch[1]);
      const contentIndent = computeColumnWidth(listMatch[0]);
      if (!sawBlankLine) return contentIndent;
      if (indentWidth >= contentIndent) return contentIndent;
      if (itemIndent === 0) return null;
      continue;
    }

    const prevIndent = getLeadingIndentWidth(text);
    if (
      prevIndent === 0 &&
      (isMarkdownHeadingLine(text) || getLineBlockquoteInfo(text).depth > 0)
    ) {
      return null;
    }

    if (prevIndent === 0) {
      if (sawBlankLine) return null;
      sawZeroIndentProse = true;
    }
  }

  return null;
}

/**
 * Returns true when `lineNumber` (1-based) is an indented continuation line belonging
 * to a preceding Markdown list item (tight or loose, including nested lists), while
 * allowing ordinary top-level 1–3 space indented lines outside any list.
 */
export function isLineInMarkdownListContinuation(doc: Text, lineNumber: number): boolean {
  return findEnclosingListContentIndent(doc, lineNumber) !== null;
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
 * list continuations, headings, and 4-column/tab indented code lines).
 */
export function isTopLevelBlockEligibleLine(state: EditorState, pos: number): boolean {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  if (isPosInBlockquote(state, clamped) || isPosInMarkdownTable(state, clamped)) {
    return false;
  }
  const line = state.doc.lineAt(clamped);
  const lineText = line.text;
  if (
    isMarkdownListLine(lineText) ||
    isMarkdownHeadingLine(lineText) ||
    isIndentedCodeLine(lineText) ||
    isLineInMarkdownListContinuation(state.doc, line.number)
  ) {
    return false;
  }
  return true;
}

/**
 * Resolves the canonical leading indentation prefix for normalizing a closed block math
 * span `[blockFrom, blockTo]` onto standalone lines, or `null` when the container must
 * not be normalized (blockquotes/callouts, tables, headings, bare list-marker `$$`, or
 * indented code blocks).
 *
 * - Top-level prose / 0–3 space lines -> `""`
 * - List item lines with prose before `$$` (`1. text   $$...$$`, `- [ ] text $$...$$`) ->
 *   CommonMark list continuation spaces (`"   "`, `"  "`, etc.)
 * - List continuation lines (`1. item\n   $$...$$`, `1. item\n   text   $$...$$`, nested
 *   `- a\n  - b\n    $$...$$`) -> the line's leading indent (padded to list content indent
 *   when narrower in a tight list, and excluding 4+ extra columns of nested code indent).
 */
export function resolveBlockMathNormalizationIndent(
  state: EditorState,
  blockFrom: number,
  blockTo: number
): string | null {
  const doc = state.doc;
  const clampedFrom = Math.max(0, Math.min(blockFrom, doc.length));
  const clampedTo = Math.max(0, Math.min(blockTo, doc.length));

  if (isPosInBlockquote(state, clampedFrom) || isPosInMarkdownTable(state, clampedFrom)) {
    return null;
  }

  const startLine = doc.lineAt(clampedFrom);
  const endLine = doc.lineAt(clampedTo);
  if (endLine.number !== startLine.number) {
    if (isPosInBlockquote(state, clampedTo) || isPosInMarkdownTable(state, clampedTo)) {
      return null;
    }
    if (isMarkdownListLine(endLine.text)) return null;
  }

  const lineText = startLine.text;
  if (isMarkdownHeadingLine(lineText)) return null;

  const listPrefixLen = getMarkdownListPrefixLen(lineText);
  if (listPrefixLen > 0) {
    if (clampedFrom <= startLine.from + listPrefixLen) return null;
    const proseAfterMarker = doc.sliceString(startLine.from + listPrefixLen, clampedFrom);
    if (proseAfterMarker.trim().length === 0) return null;
    const listMatch = LIST_ITEM_MARKER_RE.exec(lineText);
    if (!listMatch) return null;
    return " ".repeat(computeColumnWidth(listMatch[0]));
  }

  const enclosingListIndent = findEnclosingListContentIndent(doc, startLine.number);
  if (enclosingListIndent !== null) {
    const lineLead = LEADING_HSPACE_RE.exec(lineText)?.[0] ?? "";
    const leadWidth = getLeadingIndentWidth(lineLead);
    if (leadWidth >= enclosingListIndent + INDENTED_CODE_WIDTH) return null;
    return leadWidth >= enclosingListIndent ? lineLead : " ".repeat(enclosingListIndent);
  }

  if (isIndentedCodeLine(lineText)) return null;
  return "";
}

export interface AdaptedBlockInsert {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  readonly cursorOffset: number;
  readonly extraOffsets?: readonly number[];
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
  cursorOffset: number,
  extraOffsets?: readonly number[]
): AdaptedBlockInsert {
  const hasExtras = Boolean(extraOffsets && extraOffsets.length > 0);
  if (!insert.startsWith("$$") || !insert.endsWith("$$") || !insert.includes("\n")) {
    return hasExtras
      ? { from, to: targetTo, insert, cursorOffset, extraOffsets: extraOffsets!.slice() }
      : { from, to: targetTo, insert, cursorOffset };
  }
  if (!isTopLevelBlockEligibleLine(baseState, from)) {
    return hasExtras
      ? { from, to: targetTo, insert, cursorOffset, extraOffsets: extraOffsets!.slice() }
      : { from, to: targetTo, insert, cursorOffset };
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
  let nextExtras = hasExtras ? extraOffsets!.slice() : undefined;

  if (prefix.length > 0) {
    if (prefix.trim().length > 0) {
      const trailSpaces = TRAILING_HSPACE_RE.exec(prefix)?.[0].length ?? 0;
      nextFrom -= trailSpaces;
      nextInsert = "\n" + nextInsert;
      nextCursor += 1;
      if (nextExtras) nextExtras = nextExtras.map((p) => p + 1);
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

  return nextExtras
    ? {
        from: nextFrom,
        to: nextTo,
        insert: nextInsert,
        cursorOffset: nextCursor,
        extraOffsets: nextExtras,
      }
    : {
        from: nextFrom,
        to: nextTo,
        insert: nextInsert,
        cursorOffset: nextCursor,
      };
}
