const LINE_BREAK_RUN_RE = /(?:[ \t]*(?:\r\n|\r|\n)+)+[ \t]*/g;
const LEADING_LINE_BREAK_RUN_RE = /^(?:[ \t]*(?:\r\n|\r|\n)+)+[ \t]*/;
const TRAILING_LINE_BREAK_RUN_RE = /(?:[ \t]*(?:\r\n|\r|\n)+)+[ \t]*$/;

export interface FlattenedInsertResult {
  readonly insert: string;
  readonly cursorOffset: number;
  readonly extraOffsets?: number[];
}

/**
 * Normalizes CRLF (`\r\n`) and legacy CR (`\r`) line endings to LF (`\n`).
 */
export function normalizeLineEndings(text: string): string {
  if (!text.includes("\r")) return text;
  return text.replace(/\r\n|\r/g, "\n");
}

function collapseLineBreakRunsWithOffsets(
  segment: string,
  offsets: readonly number[]
): { text: string; mapped: number[] } {
  const re = new RegExp(LINE_BREAK_RUN_RE.source, "g");
  if (offsets.length === 0) {
    return { text: segment.replace(re, " "), mapped: [] };
  }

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
 * Sanitizes plain/pasted text before inserting into a math region:
 * - Multiline allowed (`allowNewlines === true`): normalizes `\r\n` / `\r` to `\n`.
 * - Single-line constrained (`allowNewlines === false`): strips outer pure-newline runs
 *   (preventing leading/trailing spaces that break inline delimiters) and collapses every
 *   interior line-break run with adjacent horizontal whitespace into a single space.
 */
export function sanitizeMathInsertText(text: string, allowNewlines: boolean): string {
  if (!text.includes("\r") && !text.includes("\n")) return text;
  if (allowNewlines) return normalizeLineEndings(text);

  const trimmed = text
    .replace(LEADING_LINE_BREAK_RUN_RE, "")
    .replace(TRAILING_LINE_BREAK_RUN_RE, "");
  if (!trimmed) return "";
  return collapseLineBreakRunsWithOffsets(trimmed, []).text;
}

/**
 * Flattens a multiline template/smart-input insertion into single-line form for single-line
 * constrained containers (inline `$...$`, tables, blockquotes/callouts, headings, list items),
 * sharing the exact same line-break collapsing engine as `sanitizeMathInsertText`.
 *
 * Splits around `cursorOffset` so empty template slots keep breathing spaces on both sides,
 * trims whitespace symmetrically inside outer `$$...$$` delimiters, and accurately remaps
 * `cursorOffset` and any multi-tabstop `extraOffsets`.
 */
export function flattenMultilineInsert(
  insert: string,
  cursorOffset: number,
  extraOffsets?: readonly number[]
): FlattenedInsertResult {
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

  const leftFlat = collapseLineBreakRunsWithOffsets(insert.slice(0, clamped), leftInputs);
  const rightFlat = collapseLineBreakRunsWithOffsets(insert.slice(clamped), rightInputs);
  const full = leftFlat.text + rightFlat.text;

  let mappedExtras: number[] | undefined;
  if (hasExtras) {
    mappedExtras = [];
    let li = 0;
    let ri = 0;
    for (const onRight of isRight) {
      mappedExtras.push(
        onRight ? leftFlat.text.length + rightFlat.mapped[ri++] : leftFlat.mapped[li++]
      );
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
