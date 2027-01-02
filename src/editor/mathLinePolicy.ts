import { EditorState } from "@codemirror/state";
import {
  classifyMarkdownContainer,
  getLeadingIndentWidth,
  getListContinuationIndentWidth,
} from "./markdownContainer";
import { isPosInMarkdownTable } from "./markdownTable";
import type { MathRegion } from "./mathRegion";
import { flattenMultilineInsert } from "./textLineSanitizer";

const LEADING_HSPACE_RE = /^[ \t]+/;
const TRAILING_HSPACE_RE = /[ \t]+$/;

export interface AdaptedMathInsert {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  readonly cursorOffset: number;
  readonly extraOffsets?: readonly number[];
}

export interface AdaptMathInsertParams {
  readonly baseState: EditorState;
  readonly from: number;
  readonly baseTo: number;
  readonly targetTo: number;
  readonly insert: string;
  readonly cursorOffset: number;
  readonly extraOffsets?: readonly number[];
  readonly region: MathRegion | null;
}

/**
 * Returns true when raw `\n` characters may be inserted inside `region` (e.g. visual math
 * paste, IME commit, or `Enter`). Disallows newlines inside inline `$...$` formulas and
 * inside any single-line-constrained container (tables, blockquotes/callouts, headings,
 * and list-item header lines).
 */
export function canMathRegionUseNewlines(
  state: EditorState,
  region: Pick<MathRegion, "blockFrom" | "blockTo" | "isBlock">
): boolean {
  if (!region.isBlock) return false;
  if (classifyMarkdownContainer(state, region.blockFrom).singleLineOnly) return false;
  if (region.blockTo !== region.blockFrom && isPosInMarkdownTable(state, region.blockTo)) {
    return false;
  }
  return true;
}

/**
 * Returns true when exiting block math `region` via smart jump or visual horizontal exit
 * may break onto an adjacent line with `\n` (disallowed in Markdown tables and ATX headings
 * where raw line breaks tear table rows/cells or split headings; permitted in blockquotes
 * which preserve `quote.continuationPrefix`).
 */
export function canMathBlockExitWithNewline(
  state: EditorState,
  region: Pick<MathRegion, "blockFrom" | "blockTo" | "isBlock">
): boolean {
  if (!region.isBlock) return false;
  const startKind = classifyMarkdownContainer(state, region.blockFrom).kind;
  if (startKind === "table" || startKind === "heading") return false;
  if (region.blockTo !== region.blockFrom) {
    const endKind = classifyMarkdownContainer(state, region.blockTo).kind;
    if (endKind === "table" || endKind === "heading") return false;
  }
  return true;
}

/**
 * Returns true when `[from, to]` stays strictly inside a single-line constrained context:
 * inline `$...$` math content or a single-line container (`table`, `blockquote`, `heading`,
 * `list-item`). Delimiter-spanning upgrades (e.g. `$|$` -> `$$\n\n$$`) cross
 * `contentFrom`/`contentTo` and remain free to break on top-level prose lines.
 */
export function mustStaySingleLine(
  state: EditorState,
  from: number,
  to: number,
  region: MathRegion | null
): boolean {
  if (region && !region.isBlock && from >= region.contentFrom && to <= region.contentTo) {
    return true;
  }
  return classifyMarkdownContainer(state, from).singleLineOnly;
}

/**
 * Returns true when the line at `pos` is a top-level prose line eligible for standalone
 * multiline `$$...$$` display math.
 */
export function isTopLevelBlockEligibleLine(state: EditorState, pos: number): boolean {
  return classifyMarkdownContainer(state, pos).kind === "top-level";
}

/**
 * Resolves the canonical leading indentation prefix for normalizing a closed block math
 * span `[blockFrom, blockTo]` onto standalone lines, or `null` when the container must
 * not be normalized (tables, blockquotes/callouts, headings, bare list-marker `$$`, or
 * indented code blocks).
 */
export function resolveBlockMathNormalizationIndent(
  state: EditorState,
  blockFrom: number,
  blockTo: number
): string | null {
  const doc = state.doc;
  const clampedFrom = Math.max(0, Math.min(blockFrom, doc.length));
  const clampedTo = Math.max(0, Math.min(blockTo, doc.length));

  const startContainer = classifyMarkdownContainer(state, clampedFrom);
  if (
    startContainer.kind === "table" ||
    startContainer.kind === "blockquote" ||
    startContainer.kind === "heading" ||
    startContainer.kind === "indented-code"
  ) {
    return null;
  }

  const startLine = doc.lineAt(clampedFrom);
  const endLine = doc.lineAt(clampedTo);
  if (endLine.number !== startLine.number) {
    const endContainer = classifyMarkdownContainer(state, clampedTo);
    if (
      endContainer.kind === "table" ||
      endContainer.kind === "blockquote" ||
      endContainer.kind === "list-item"
    ) {
      return null;
    }
  }

  if (startContainer.kind === "list-item") {
    const listPrefixLen = startContainer.listPrefixLen;
    if (clampedFrom <= startLine.from + listPrefixLen) return null;
    const proseAfterMarker = doc.sliceString(startLine.from + listPrefixLen, clampedFrom);
    if (proseAfterMarker.trim().length === 0) return null;
    const width = getListContinuationIndentWidth(startLine.text);
    return width !== null ? " ".repeat(width) : null;
  }

  if (startContainer.kind === "list-continuation") {
    const enclosingIndent = startContainer.enclosingListIndent!;
    const lineLead = LEADING_HSPACE_RE.exec(startLine.text)?.[0] ?? "";
    const leadWidth = getLeadingIndentWidth(lineLead);
    return leadWidth >= enclosingIndent ? lineLead : " ".repeat(enclosingIndent);
  }

  return "";
}

/**
 * Adapts a multiline `$$...$$` block insertion on a top-level prose line so opening and
 * closing `$$` land on clean standalone lines (absorbing adjacent horizontal spaces and
 * breaking before/after surrounding prose while leaving constrained containers untouched).
 */
export function adaptTopLevelBlockMathInsert(
  baseState: EditorState,
  from: number,
  baseTo: number,
  targetTo: number,
  insert: string,
  cursorOffset: number,
  extraOffsets?: readonly number[]
): AdaptedMathInsert {
  const hasExtras = Boolean(extraOffsets && extraOffsets.length > 0);
  if (
    !insert.startsWith("$$") ||
    !insert.endsWith("$$") ||
    !insert.includes("\n") ||
    !isTopLevelBlockEligibleLine(baseState, from)
  ) {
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

/**
 * Single container-aware adaptation pipeline for smart-input insertions: flattens multiline
 * text inside single-line constrained contexts, otherwise adapts top-level standalone
 * `$$...$$` insertions onto clean lines.
 */
export function adaptMathInsertForContainer(params: AdaptMathInsertParams): AdaptedMathInsert {
  const { baseState, from, baseTo, targetTo, insert, cursorOffset, extraOffsets, region } = params;
  if (mustStaySingleLine(baseState, from, baseTo, region)) {
    const flattened = flattenMultilineInsert(insert, cursorOffset, extraOffsets);
    return flattened.extraOffsets
      ? {
          from,
          to: targetTo,
          insert: flattened.insert,
          cursorOffset: flattened.cursorOffset,
          extraOffsets: flattened.extraOffsets,
        }
      : {
          from,
          to: targetTo,
          insert: flattened.insert,
          cursorOffset: flattened.cursorOffset,
        };
  }
  return adaptTopLevelBlockMathInsert(
    baseState,
    from,
    baseTo,
    targetTo,
    insert,
    cursorOffset,
    extraOffsets
  );
}

/**
 * Plans the exact text inserted by `Enter` inside a visual math region, or `null` when
 * inserting bare `\\` at the trailing edge of a single-line formula (`$...$` or single-line
 * `$$...$$` in a table/constrained container) would trigger Obsidian's `\\$` / `\\$$`
 * escaped-closing-delimiter parse bug.
 */
export function planVisualEnterInsert(
  state: EditorState,
  region: Pick<MathRegion, "blockFrom" | "blockTo" | "contentTo" | "isBlock">,
  selTo: number
): string | null {
  if (!canMathRegionUseNewlines(state, region)) {
    if (state.doc.sliceString(selTo, region.contentTo).trim().length === 0) {
      return null;
    }
    return "\\\\";
  }

  const startLine = state.doc.lineAt(region.blockFrom);
  const beforeBlock = state.doc.sliceString(startLine.from, region.blockFrom);
  const blockIndent = /^[ \t]*$/.test(beforeBlock) ? beforeBlock : "";
  return `\\\\\n${blockIndent}`;
}
