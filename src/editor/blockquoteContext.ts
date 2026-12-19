import { EditorState, Text } from "@codemirror/state";

const BLOCKQUOTE_PREFIX_RE = /^(?:[ \t]*>[ \t]?)+/;
const CALLOUT_HEADER_RE = /^[ \t]*\[![^\]\r\n]+\][+-]?(?:[ \t]|$)/;
const LAZY_CONTINUATION_BREAK_RE = /^[ \t]*(?:#{1,6}(?:[ \t]|$)|```|~~~)/;
const MAX_CALLOUT_SCAN_LINES = 500;

/**
 * Extracts the leading Markdown blockquote prefix from a single line
 * (e.g. `"> "`, `"> > "`, `">>"`, `"  > "`), or `""` when not a blockquote line.
 */
export function extractBlockquotePrefix(lineText: string): string {
  const m = BLOCKQUOTE_PREFIX_RE.exec(lineText);
  return m ? m[0] : "";
}

/**
 * Returns `lineText` with its leading Markdown blockquote prefix removed.
 */
export function stripBlockquotePrefix(lineText: string): string {
  return lineText.slice(extractBlockquotePrefix(lineText).length);
}

/**
 * Counts the nesting depth (number of leading `>` markers) of a blockquote line.
 */
export function getBlockquoteDepth(lineText: string): number {
  const prefix = extractBlockquotePrefix(lineText);
  let depth = 0;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] === ">") depth++;
  }
  return depth;
}

/**
 * Returns true when `lineNumber` (1-based) belongs to an Obsidian Callout block
 * (`> [!type]...`), including title lines, body lines, nested callouts, and
 * CommonMark lazy continuation lines attached to the callout.
 */
export function isLineInCallout(doc: Text, lineNumber: number): boolean {
  if (lineNumber < 1 || lineNumber > doc.lines) return false;

  const minScanLine = Math.max(1, lineNumber - MAX_CALLOUT_SCAN_LINES);
  let cur = lineNumber;
  let minDepth = getBlockquoteDepth(doc.line(cur).text);

  if (minDepth === 0) {
    const startText = doc.line(cur).text;
    if (startText.trim().length === 0 || LAZY_CONTINUATION_BREAK_RE.test(startText)) {
      return false;
    }
    while (cur > minScanLine) {
      cur--;
      const text = doc.line(cur).text;
      const depth = getBlockquoteDepth(text);
      if (depth > 0) {
        minDepth = depth;
        break;
      }
      if (text.trim().length === 0 || LAZY_CONTINUATION_BREAK_RE.test(text)) {
        return false;
      }
    }
    if (minDepth === 0) return false;
  }

  for (let i = cur; i >= minScanLine; i--) {
    const text = doc.line(i).text;
    const depth = getBlockquoteDepth(text);
    if (depth === 0) {
      if (text.trim().length === 0 || LAZY_CONTINUATION_BREAK_RE.test(text)) {
        return false;
      }
      continue;
    }

    if (depth <= minDepth) {
      minDepth = depth;
      if (CALLOUT_HEADER_RE.test(stripBlockquotePrefix(text))) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Returns true when document offset `pos` lies inside an Obsidian Callout block.
 */
export function isPosInCallout(state: EditorState, pos: number): boolean {
  const clamped = Math.max(0, Math.min(pos, state.doc.length));
  return isLineInCallout(state.doc, state.doc.lineAt(clamped).number);
}

/**
 * Returns true when a math region spans multiple lines and starts inside a blockquote/callout.
 */
export function isMultilineBlockquoteRegion(
  doc: Text,
  region: { blockFrom: number; blockTo: number }
): boolean {
  const startLine = doc.lineAt(region.blockFrom);
  if (getBlockquoteDepth(startLine.text) === 0) return false;
  const endLine = doc.lineAt(region.blockTo);
  return endLine.number > startLine.number;
}

/**
 * Returns true when a HyperMD syntax node represents only leading blockquote prefix
 * markers/spaces on a line (within `maxQuoteDepth` nested `>` levels), so math region
 * scans can cross continuation lines of quoted `$$...$$` blocks without breaking or
 * merging non-math quote prose.
 */
export function isQuotePrefixNode(
  doc: Text,
  from: number,
  to: number,
  nodeName: string,
  maxQuoteDepth: number
): boolean {
  if (maxQuoteDepth <= 0 || !nodeName.includes("quote")) return false;
  const line = doc.lineAt(from);
  if (to > line.to) return false;

  const beforeEnd = doc.sliceString(line.from, to);
  let seenQuotes = 0;
  for (let i = 0; i < beforeEnd.length; i++) {
    const ch = beforeEnd[i];
    if (ch === ">") {
      seenQuotes++;
      if (seenQuotes > maxQuoteDepth) return false;
    } else if (ch !== " " && ch !== "\t") {
      return false;
    }
  }

  return seenQuotes > 0 || getBlockquoteDepth(line.text) > 0;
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

/**
 * Flattens a multiline smart-input insertion into a single-line form for use inside
 * Markdown blockquotes/callouts (`> ...`), avoiding Obsidian Live Preview's native
 * bug where continuation `>` markers inside multiline `> $$\n> ...\n> $$` blocks leak
 * into MathJax as literal `>` operators.
 *
 * Splits at `cursorOffset` so leading indentation after `\n` collapses to a single space
 * without eating spaces after the cursor, and trims whitespace immediately adjacent to
 * outer `$$` delimiters (`$$\n\n$$` -> `$$$$` with cursor in the middle).
 */
export function flattenMultilineInsertForBlockquote(
  insert: string,
  cursorOffset: number
): { insert: string; cursorOffset: number } {
  if (!insert.includes("\n") && !insert.includes("\r")) {
    return { insert, cursorOffset };
  }

  const clamped = Math.max(0, Math.min(cursorOffset, insert.length));
  let left = insert.slice(0, clamped).replace(/\r?\n[ \t]*/g, " ");
  let right = insert.slice(clamped).replace(/\r?\n[ \t]*/g, " ");

  if (left.startsWith("$$ ")) {
    left = "$$" + left.slice(3).trimStart();
  }
  if (right.endsWith(" $$")) {
    right = right.slice(0, -3).trimEnd() + "$$";
  }

  return { insert: left + right, cursorOffset: left.length };
}
