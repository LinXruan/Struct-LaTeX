import { EditorState, Text } from "@codemirror/state";
import {
  getLineBlockquoteInfo,
  isLineInBlockquote,
  LineBlockquoteInfo,
} from "./blockquoteContext";
import { isPosInMarkdownTable } from "./markdownTable";

const LIST_ITEM_MARKER_RE = /^([ \t]*)((?:[-+*]|\d{1,9}[.)])[ \t]+)/;
const LIST_ITEM_LINE_RE = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;
const ATX_HEADING_RE = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/;
const CLOSING_FENCE_RE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
const OPENING_FENCE_RE = /^([ \t]*)(`{3,}|~{3,})/;
const STANDALONE_BLOCK_DELIM_RE = /^[ \t]*\$\$[ \t]*$/;
const INDENTED_CODE_WIDTH = 4;
const MAX_LIST_CONTINUATION_SCAN_LINES = 200;

export type MarkdownContainerKind =
  | "top-level"
  | "blockquote"
  | "table"
  | "heading"
  | "list-item"
  | "list-continuation"
  | "indented-code";

export interface MarkdownContainerInfo {
  readonly kind: MarkdownContainerKind;
  /** True when `pos` sits inside the container body (at/after leading syntax markers). */
  readonly inBody: boolean;
  /** True when insertions at `pos` must remain single-line (no raw `\n`). */
  readonly singleLineOnly: boolean;
  readonly quote: LineBlockquoteInfo;
  readonly listPrefixLen: number;
  readonly headingPrefixLen: number;
  readonly enclosingListIndent: number | null;
}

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

export function getMarkdownListPrefixLen(lineText: string): number {
  return LIST_ITEM_LINE_RE.exec(lineText)?.[0].length ?? 0;
}

export function getMarkdownHeadingPrefixLen(lineText: string): number {
  return ATX_HEADING_RE.exec(lineText)?.[0].length ?? 0;
}

/**
 * Returns the CommonMark content continuation column width for a Markdown list item line,
 * or `null` when `lineText` does not start a list item.
 */
export function getListContinuationIndentWidth(lineText: string): number | null {
  const match = LIST_ITEM_MARKER_RE.exec(lineText);
  return match ? computeColumnWidth(match[0]) : null;
}

export function isMarkdownListLine(lineText: string): boolean {
  return LIST_ITEM_LINE_RE.test(lineText);
}

export function isMarkdownHeadingLine(lineText: string): boolean {
  return ATX_HEADING_RE.test(lineText);
}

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

export function isLineInMarkdownListContinuation(doc: Text, lineNumber: number): boolean {
  return findEnclosingListContentIndent(doc, lineNumber) !== null;
}

export function isPosInMarkdownListItem(state: EditorState, pos: number): boolean {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  const line = state.doc.lineAt(clamped);
  const prefixLen = getMarkdownListPrefixLen(line.text);
  return prefixLen > 0 && clamped >= line.from + prefixLen;
}

/**
 * Single source of truth classifying the Markdown structural container at `pos` in strict
 * precedence order: `table` > `blockquote` > `heading` > `list-item` > `list-continuation`
 * (or nested `indented-code`) > `indented-code` > `top-level`.
 */
export function classifyMarkdownContainer(
  state: EditorState,
  pos: number
): MarkdownContainerInfo {
  const doc = state.doc;
  const clamped = Math.max(0, Math.min(pos, doc.length));
  const line = doc.lineAt(clamped);
  const lineText = line.text;
  const quote = getLineBlockquoteInfo(lineText);
  const headingPrefixLen = getMarkdownHeadingPrefixLen(lineText);
  const listPrefixLen = getMarkdownListPrefixLen(lineText);

  if (isPosInMarkdownTable(state, clamped)) {
    return {
      kind: "table",
      inBody: true,
      singleLineOnly: true,
      quote,
      listPrefixLen,
      headingPrefixLen,
      enclosingListIndent: null,
    };
  }

  if (quote.depth > 0 || isLineInBlockquote(doc, line.number)) {
    const inBody = quote.prefixLen === 0 || clamped >= line.from + quote.prefixLen;
    return {
      kind: "blockquote",
      inBody,
      singleLineOnly: inBody,
      quote,
      listPrefixLen,
      headingPrefixLen,
      enclosingListIndent: null,
    };
  }

  if (headingPrefixLen > 0) {
    const inBody = clamped >= line.from + headingPrefixLen;
    return {
      kind: "heading",
      inBody,
      singleLineOnly: inBody,
      quote,
      listPrefixLen,
      headingPrefixLen,
      enclosingListIndent: null,
    };
  }

  if (listPrefixLen > 0) {
    const inBody = clamped >= line.from + listPrefixLen;
    return {
      kind: "list-item",
      inBody,
      singleLineOnly: inBody,
      quote,
      listPrefixLen,
      headingPrefixLen,
      enclosingListIndent: null,
    };
  }

  const enclosingListIndent = findEnclosingListContentIndent(doc, line.number);
  if (enclosingListIndent !== null) {
    const isNestedCode = getLeadingIndentWidth(lineText) >= enclosingListIndent + INDENTED_CODE_WIDTH;
    return {
      kind: isNestedCode ? "indented-code" : "list-continuation",
      inBody: true,
      singleLineOnly: false,
      quote,
      listPrefixLen: 0,
      headingPrefixLen: 0,
      enclosingListIndent,
    };
  }

  return {
    kind: isIndentedCodeLine(lineText) ? "indented-code" : "top-level",
    inBody: true,
    singleLineOnly: false,
    quote,
    listPrefixLen: 0,
    headingPrefixLen: 0,
    enclosingListIndent: null,
  };
}
