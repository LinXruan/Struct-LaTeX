import { EditorState, Text } from "@codemirror/state";
import { isTableCellEditorState } from "./editorHostContext";

const BLOCKQUOTE_LINE_RE = /^([ \t]*)(?:((?:[-+*]|\d{1,9}[.)])[ \t]+))?((?:[ \t]*>[ \t]?)+)/;
const LAZY_CONTINUATION_BREAK_RE =
  /^[ \t]*(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|(?:[-+*]|\d{1,9}[.)])[ \t]|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;
const MAX_LAZY_SCAN_LINES = 200;

export interface LineBlockquoteInfo {
  readonly prefixLen: number;
  readonly continuationPrefix: string;
  readonly depth: number;
}

const NO_BLOCKQUOTE: LineBlockquoteInfo = {
  prefixLen: 0,
  continuationPrefix: "",
  depth: 0,
};

/**
 * Parses leading Markdown blockquote markers on a single line, including nested
 * (`> > `, `>>`), indented (`  > `), and list-nested (`- > `, `1. > `) forms.
 * For list-nested quotes, `continuationPrefix` replaces the list marker with spaces
 * of identical width so inserted continuation lines stay aligned inside the item.
 */
export function getLineBlockquoteInfo(lineText: string): LineBlockquoteInfo {
  const m = BLOCKQUOTE_LINE_RE.exec(lineText);
  if (!m) return NO_BLOCKQUOTE;

  const indent = m[1];
  const listMarker = m[2] ?? "";
  const quotes = m[3];
  const prefixLen = m[0].length;
  const continuationPrefix = listMarker
    ? indent + " ".repeat(listMarker.length) + quotes
    : m[0];

  let depth = 0;
  for (let i = 0; i < quotes.length; i++) {
    if (quotes[i] === ">") depth++;
  }

  return { prefixLen, continuationPrefix, depth };
}

/**
 * Extracts the leading Markdown blockquote prefix from a single line,
 * or `""` when the line does not open/continue a blockquote.
 */
export function extractBlockquotePrefix(lineText: string): string {
  const len = getLineBlockquoteInfo(lineText).prefixLen;
  return len > 0 ? lineText.slice(0, len) : "";
}

/**
 * Returns `lineText` with its leading Markdown blockquote prefix removed.
 */
export function stripBlockquotePrefix(lineText: string): string {
  return lineText.slice(getLineBlockquoteInfo(lineText).prefixLen);
}

/**
 * Counts the nesting depth (number of leading `>` markers) of a blockquote line.
 */
export function getBlockquoteDepth(lineText: string): number {
  return getLineBlockquoteInfo(lineText).depth;
}

/**
 * Returns true when `lineNumber` (1-based) belongs to a Markdown blockquote or
 * Obsidian Callout (all Callouts are blockquotes), including CommonMark lazy
 * continuation lines attached to a preceding non-blank blockquote line.
 */
export function isLineInBlockquote(doc: Text, lineNumber: number): boolean {
  if (lineNumber < 1 || lineNumber > doc.lines) return false;

  const startText = doc.line(lineNumber).text;
  if (getLineBlockquoteInfo(startText).depth > 0) return true;
  if (startText.trim().length === 0 || LAZY_CONTINUATION_BREAK_RE.test(startText)) {
    return false;
  }

  const minScanLine = Math.max(1, lineNumber - MAX_LAZY_SCAN_LINES);
  for (let i = lineNumber - 1; i >= minScanLine; i--) {
    const text = doc.line(i).text;
    const info = getLineBlockquoteInfo(text);
    if (info.depth > 0) {
      return text.slice(info.prefixLen).trim().length > 0;
    }
    if (text.trim().length === 0 || LAZY_CONTINUATION_BREAK_RE.test(text)) {
      return false;
    }
  }

  return false;
}

/**
 * Returns true when document offset `pos` lies inside a Markdown blockquote or Callout.
 */
export function isPosInBlockquote(state: EditorState, pos: number): boolean {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  return isLineInBlockquote(state.doc, state.doc.lineAt(clamped).number);
}

/**
 * Returns true when a HyperMD syntax node represents only leading blockquote prefix
 * markers/spaces on a line whose quote depth is at least `expectedQuoteDepth`, so math
 * region scans can cross continuation lines of quoted `$$...$$` blocks without breaking
 * or escaping into shallower outer lines.
 */
export function isQuotePrefixNode(
  doc: Text,
  from: number,
  to: number,
  nodeName: string,
  expectedQuoteDepth: number
): boolean {
  if (expectedQuoteDepth <= 0 || !nodeName.includes("quote")) return false;
  const line = doc.lineAt(from);
  if (to > line.to) return false;

  const info = getLineBlockquoteInfo(line.text);
  if (info.depth < expectedQuoteDepth) return false;
  if (to > line.from + info.prefixLen) return false;

  const beforeEnd = doc.sliceString(line.from, to);
  let seenQuotes = 0;
  for (let i = 0; i < beforeEnd.length; i++) {
    if (beforeEnd[i] === ">") {
      seenQuotes++;
      if (seenQuotes > expectedQuoteDepth) return false;
    }
  }

  return true;
}

/**
 * Replaces up to `quoteDepth` leading `>` blockquote markers on every continuation line
 * (after `\n` / `\r`) with spaces of identical length, preserving 1:1 character offsets
 * while preventing quote markers from being parsed as LaTeX `>` operators.
 */
export function maskContinuationQuotePrefixes(source: string, quoteDepth: number): string {
  if (quoteDepth <= 0 || (!source.includes("\n") && !source.includes("\r"))) {
    return source;
  }

  let out = "";
  let lineStart = true;
  let isFirstLine = true;
  let maskedOnLine = 0;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\n" || ch === "\r") {
      out += ch;
      lineStart = true;
      isFirstLine = false;
      maskedOnLine = 0;
      continue;
    }

    if (!isFirstLine && lineStart) {
      if (ch === " " || ch === "\t") {
        out += ch;
        continue;
      }
      if (ch === ">" && maskedOnLine < quoteDepth) {
        out += " ";
        maskedOnLine++;
        if (maskedOnLine >= quoteDepth) {
          lineStart = false;
        }
        continue;
      }
      lineStart = false;
    }

    out += ch;
  }

  return out;
}

const GFM_TABLE_SEP_RE = /^\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*\|?)?$/;
const MAX_TABLE_SCAN_LINES = 10_000;
const markdownTableLineCache = new WeakMap<Text, Map<number, boolean>>();

function parseTablePipeLine(lineText: string): { depth: number; content: string } | null {
  if (!lineText.includes("|")) return null;
  const info = getLineBlockquoteInfo(lineText);
  const content = lineText.slice(info.prefixLen).trim();
  if (content.length === 0 || !content.includes("|")) return null;
  return { depth: info.depth, content };
}

function getDocTableCache(doc: Text): Map<number, boolean> {
  let cache = markdownTableLineCache.get(doc);
  if (!cache) {
    cache = new Map();
    markdownTableLineCache.set(doc, cache);
  }
  return cache;
}

/**
 * Returns true when `pos` lies inside a Markdown table: either an Obsidian Live Preview
 * nested table cell editor (`isTableCellEditorState`), or a GFM Markdown table row (a line
 * containing `|` whose contiguous blockquote-depth-consistent block has a valid `| --- |`
 * delimiter row at row 2 or above). Cached per immutable CM6 `Text` document for O(1) lookups.
 */
export function isPosInMarkdownTable(state: EditorState, pos: number): boolean {
  if (isTableCellEditorState(state)) return true;
  const doc = state.doc;
  const clamped = Math.max(0, Math.min(pos, doc.length));
  const lineNum = doc.lineAt(clamped).number;

  const existing = markdownTableLineCache.get(doc)?.get(lineNum);
  if (existing !== undefined) return existing;

  const cur = parseTablePipeLine(doc.line(lineNum).text);
  if (!cur) return false;

  const cache = getDocTableCache(doc);
  if (GFM_TABLE_SEP_RE.test(cur.content)) {
    cache.set(lineNum, true);
    return true;
  }

  // In GFM a table delimiter row sits immediately below the header row (row 2).
  if (lineNum < doc.lines) {
    const next = parseTablePipeLine(doc.line(lineNum + 1).text);
    if (next && next.depth === cur.depth && GFM_TABLE_SEP_RE.test(next.content)) {
      cache.set(lineNum, true);
      cache.set(lineNum + 1, true);
      return true;
    }
  }

  const minLine = Math.max(1, lineNum - MAX_TABLE_SCAN_LINES);
  let result = false;
  let lowestChecked = lineNum;
  let hitFuse = false;

  for (let i = lineNum - 1; i >= minLine; i--) {
    const prev = parseTablePipeLine(doc.line(i).text);
    if (!prev || prev.depth !== cur.depth) break;

    if (GFM_TABLE_SEP_RE.test(prev.content)) {
      cache.set(i, true);
      result = true;
      break;
    }

    const cachedPrev = cache.get(i);
    if (cachedPrev !== undefined) {
      result = cachedPrev;
      break;
    }

    lowestChecked = i;
    if (i === minLine && minLine > 1) {
      hitFuse = true;
    }
  }

  if (hitFuse && !result) {
    cache.set(lineNum, false);
  } else {
    for (let i = lowestChecked; i <= lineNum; i++) {
      cache.set(i, result);
    }
  }
  return result;
}

function flattenSegmentWithOffsets(
  segment: string,
  offsets: readonly number[]
): { text: string; mapped: number[] } {
  if (offsets.length === 0) {
    return { text: segment.replace(/\r?\n[ \t]*/g, " "), mapped: [] };
  }

  const re = /\r?\n[ \t]*/g;
  const spans: Array<{ from: number; to: number; outFrom: number }> = [];
  let text = "";
  let lastEnd = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(segment)) !== null) {
    text += segment.slice(lastEnd, match.index);
    const outFrom = text.length;
    text += " ";
    spans.push({ from: match.index, to: match.index + match[0].length, outFrom });
    lastEnd = match.index + match[0].length;
  }
  text += segment.slice(lastEnd);

  const mapped = offsets.map((rawOffset) => {
    const pos = Math.max(0, Math.min(rawOffset, segment.length));
    let delta = 0;
    for (const span of spans) {
      if (pos <= span.from) return pos + delta;
      if (pos <= span.to) return span.outFrom + 1;
      delta += 1 - (span.to - span.from);
    }
    return pos + delta;
  });
  return { text, mapped };
}

function remapOuterBlockTrimOffset(
  rawPos: number,
  fullLen: number,
  bodyFrom: number,
  bodyTo: number,
  leadTrim: number,
  nextLen: number
): number {
  if (rawPos <= 2) return rawPos;
  if (rawPos <= bodyFrom) return 2;
  if (rawPos >= fullLen - 2) return nextLen - (fullLen - rawPos);
  if (rawPos >= bodyTo) return nextLen - 2;
  return rawPos - leadTrim;
}

/**
 * Flattens a multiline smart-input insertion into a single-line form for single-line
 * constrained containers (inline `$...$` math, Markdown blockquotes/callouts, and
 * Markdown table rows), preventing embedded newlines from breaking math delimiters,
 * leaking quote prefixes, or tearing table rows.
 *
 * Splits at `cursorOffset` so leading indentation after `\n` collapses to a single space
 * without eating spaces after the cursor, then trims whitespace immediately inside outer
 * `$$...$$` delimiters symmetrically while mapping `cursorOffset` and any `extraOffsets`.
 */
export function flattenMultilineInsert(
  insert: string,
  cursorOffset: number,
  extraOffsets?: readonly number[]
): { insert: string; cursorOffset: number; extraOffsets?: number[] } {
  const hasExtras = Boolean(extraOffsets && extraOffsets.length > 0);
  if (!insert.includes("\n") && !insert.includes("\r")) {
    return hasExtras
      ? { insert, cursorOffset, extraOffsets: extraOffsets!.slice() }
      : { insert, cursorOffset };
  }

  const clamped = Math.max(0, Math.min(cursorOffset, insert.length));
  const leftInputs: number[] = [];
  const rightInputs: number[] = [];
  const isRight: boolean[] = [];

  if (hasExtras) {
    for (const offset of extraOffsets!) {
      const pos = Math.max(0, Math.min(offset, insert.length));
      if (pos <= clamped) {
        isRight.push(false);
        leftInputs.push(pos);
      } else {
        isRight.push(true);
        rightInputs.push(pos - clamped);
      }
    }
  }

  const leftFlat = flattenSegmentWithOffsets(insert.slice(0, clamped), leftInputs);
  const rightFlat = flattenSegmentWithOffsets(insert.slice(clamped), rightInputs);
  const full = leftFlat.text + rightFlat.text;

  let mappedExtras: number[] | undefined;
  if (hasExtras) {
    mappedExtras = [];
    let li = 0;
    let ri = 0;
    for (const onRight of isRight) {
      mappedExtras.push(onRight ? leftFlat.text.length + rightFlat.mapped[ri++] : leftFlat.mapped[li++]);
    }
  }

  if (full.startsWith("$$") && full.endsWith("$$") && full.length >= 4) {
    const inner = full.slice(2, -2);
    const leadTrim = inner.match(/^[ \t]+/)?.[0].length ?? 0;
    const bodyFrom = 2 + leadTrim;
    const trailTrim = full.slice(bodyFrom, -2).match(/[ \t]+$/)?.[0].length ?? 0;
    const bodyTo = full.length - 2 - trailTrim;
    const nextInsert = "$$" + full.slice(bodyFrom, bodyTo) + "$$";
    const nextCursor = remapOuterBlockTrimOffset(
      leftFlat.text.length,
      full.length,
      bodyFrom,
      bodyTo,
      leadTrim,
      nextInsert.length
    );

    if (mappedExtras) {
      mappedExtras = mappedExtras.map((pos) =>
        remapOuterBlockTrimOffset(pos, full.length, bodyFrom, bodyTo, leadTrim, nextInsert.length)
      );
      return { insert: nextInsert, cursorOffset: nextCursor, extraOffsets: mappedExtras };
    }
    return { insert: nextInsert, cursorOffset: nextCursor };
  }

  return mappedExtras
    ? { insert: full, cursorOffset: leftFlat.text.length, extraOffsets: mappedExtras }
    : { insert: full, cursorOffset: leftFlat.text.length };
}
