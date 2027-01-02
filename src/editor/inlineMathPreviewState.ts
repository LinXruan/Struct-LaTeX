import { EditorState, Text } from "@codemirror/state";
import { convertSourceForMathJaxRender } from "../input/dialectConverter";
import {
  InlineMathPreviewAlign,
  InlineMathPreviewConfig,
  SourcePreviewTokenCaretMode,
} from "../input/types";
import { hasRenderableMathContent } from "../parser/tokenizer";
import { getBlockquoteDepth, maskContinuationQuotePrefixes } from "./blockquoteContext";
import { isTableCellEditorState } from "./editorHostContext";
import { findMathRegion, isExcludedMarkdownRegion, MathRegion } from "./mathRegion";

export interface InlineMathPreviewResolveConfig extends InlineMathPreviewConfig {
  inlinePreviewCursorEnabled?: boolean;
  sourcePreviewTokenCaretMode?: SourcePreviewTokenCaretMode;
  parseAmbiguousBars?: boolean;
}

export interface InlineMathPreviewTarget {
  blockFrom: number;
  blockTo: number;
  contentFrom: number;
  contentTo: number;
  tex: string;
  position: "above" | "below";
  occupyLine: boolean;
  align: InlineMathPreviewAlign;
  cursorEnabled: boolean;
  tokenCaretMode: SourcePreviewTokenCaretMode;
  parseAmbiguousBars: boolean;
}

export interface PreviewAnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface HorizontalClampBounds {
  left: number;
  right: number;
}

export interface InlinePreviewAnchorInput {
  startCoords: PreviewAnchorRect | null;
  endCoords: PreviewAnchorRect | null;
  firstLineStartCoords: PreviewAnchorRect | null;
  lastLineStartCoords: PreviewAnchorRect | null;
  position: "above" | "below";
  align: InlineMathPreviewAlign;
  tooltipWidth: number;
  clampBounds?: HorizontalClampBounds | null;
  fallbackClampBounds?: HorizontalClampBounds | null;
}

export interface InlinePreviewStrutRange {
  from: number;
  to: number;
  side: "above" | "below";
}

export interface AboveScrollCompensationResult {
  scrollDelta: number;
  nextApplied: number;
}

export interface InlinePreviewUpdateContext {
  readonly docChanged: boolean;
  readonly selectionChanged: boolean;
  readonly syntaxTreeChanged: boolean;
  readonly relevantEffect: boolean;
  readonly prevLivePreview: boolean;
  readonly nextLivePreview: boolean;
  readonly prevVisual: boolean;
  readonly nextVisual: boolean;
  readonly prevReadOnly: boolean;
  readonly nextReadOnly: boolean;
  readonly hasFocus: boolean;
}

export type InlinePreviewTransition = "keep" | "clear" | "recompute";

/**
 * Classifies how the inline math preview tooltip field should react to a CM6 transaction.
 */
export function classifyInlinePreviewTransition(
  ctx: InlinePreviewUpdateContext
): InlinePreviewTransition {
  if (
    !ctx.docChanged &&
    !ctx.selectionChanged &&
    !ctx.syntaxTreeChanged &&
    !ctx.relevantEffect &&
    ctx.prevLivePreview === ctx.nextLivePreview &&
    ctx.prevVisual === ctx.nextVisual &&
    ctx.prevReadOnly === ctx.nextReadOnly
  ) {
    return "keep";
  }

  if (!ctx.hasFocus || !ctx.nextLivePreview || ctx.nextVisual || ctx.nextReadOnly) {
    return "clear";
  }

  return "recompute";
}

/**
 * Returns true when the formula end coordinate sits on a lower visual line than its start.
 */
export function isMultiLinePreviewSpan(
  startCoords: PreviewAnchorRect,
  endCoords: PreviewAnchorRect
): boolean {
  const lineHeight = Math.max(1, startCoords.bottom - startCoords.top);
  return endCoords.bottom - startCoords.bottom > lineHeight * 0.5;
}

function selectEffectiveBounds(
  tooltipWidth: number,
  primary?: HorizontalClampBounds | null,
  fallback?: HorizontalClampBounds | null
): HorizontalClampBounds | null {
  if (primary && primary.right > primary.left) {
    if (tooltipWidth <= 0 || primary.right - primary.left >= tooltipWidth) {
      return primary;
    }
    if (fallback && fallback.right > fallback.left) {
      return fallback;
    }
    return primary;
  }
  return fallback && fallback.right > fallback.left ? fallback : null;
}

function clampHorizontalLeft(
  rawLeft: number,
  tooltipWidth: number,
  bounds: HorizontalClampBounds | null
): number {
  if (!bounds) return rawLeft;
  const maxLeft = Math.max(bounds.left, bounds.right - Math.max(0, tooltipWidth));
  return Math.max(bounds.left, Math.min(rawLeft, maxLeft));
}

function clampFlushLeft(
  flushLeft: number,
  tooltipWidth: number,
  bounds: HorizontalClampBounds | null
): number {
  if (!bounds || tooltipWidth <= 0) return flushLeft;
  if (flushLeft + tooltipWidth <= bounds.right) return flushLeft;
  return Math.max(bounds.left, bounds.right - tooltipWidth);
}

/**
 * Composes a combined anchor rect across `[blockFrom, blockTo]`:
 * - Vertical: spans `[min(top), max(bottom)]` so `"below"` sits under the last visual line
 *   and `"above"` sits above the first visual line.
 * - Horizontal: single visual line obeys `align` (`"center"` centered over `[start.left, end.right]`
 *   with container clamping, `"left"` aligned to `start.left`); wrapped/multi-line formulas always
 *   align flush-left to the target visual line start for both `"above"` and `"below"`.
 */
export function computeInlineMathPreviewAnchorRect(
  input: InlinePreviewAnchorInput
): PreviewAnchorRect | null {
  const {
    startCoords,
    endCoords,
    firstLineStartCoords,
    lastLineStartCoords,
    position,
    align,
    tooltipWidth,
    clampBounds,
    fallbackClampBounds,
  } = input;

  if (!startCoords && !endCoords) return null;

  const width = Math.max(0, tooltipWidth);
  const bounds = selectEffectiveBounds(width, clampBounds, fallbackClampBounds);

  if (!startCoords && endCoords) {
    if (position === "above") return null;
    const rawLeft = lastLineStartCoords?.left ?? endCoords.left;
    const left = clampFlushLeft(rawLeft, width, bounds);
    return {
      left,
      right: Math.max(left + width, endCoords.right),
      top: endCoords.top,
      bottom: endCoords.bottom,
    };
  }

  if (startCoords && !endCoords) {
    if (position === "below") return null;
    const rawLeft = firstLineStartCoords?.left ?? startCoords.left;
    const left = clampFlushLeft(rawLeft, width, bounds);
    return {
      left,
      right: Math.max(left + width, startCoords.right),
      top: startCoords.top,
      bottom: startCoords.bottom,
    };
  }

  const start = startCoords!;
  const end = endCoords!;
  const multiLine = isMultiLinePreviewSpan(start, end);

  let left: number;
  if (multiLine) {
    const flushLeft =
      position === "above"
        ? (firstLineStartCoords?.left ?? Math.min(start.left, end.left))
        : (lastLineStartCoords?.left ?? Math.min(start.left, end.left));
    left = clampFlushLeft(flushLeft, width, bounds);
  } else if (align === "center") {
    const centeredLeft = (start.left + end.right - width) / 2;
    left = clampHorizontalLeft(centeredLeft, width, bounds);
  } else {
    left = clampHorizontalLeft(start.left, width, bounds);
  }

  return {
    left,
    right: Math.max(left + width, start.right, end.right),
    top: Math.min(start.top, end.top),
    bottom: Math.max(start.bottom, end.bottom),
  };
}

/**
 * Resolves the single-character (UTF-16 surrogate-safe) outer delimiter range used
 * to host the CSS visual-line strut in line-occupancy mode.
 */
export function resolveInlinePreviewStrutRange(
  doc: Text,
  target: Pick<InlineMathPreviewTarget, "blockFrom" | "blockTo" | "position" | "occupyLine">
): InlinePreviewStrutRange | null {
  if (!target.occupyLine || target.blockTo <= target.blockFrom) return null;

  if (target.position === "below") {
    let from = target.blockTo - 1;
    const code = doc.sliceString(from, target.blockTo).charCodeAt(0);
    if (code >= 0xdc00 && code <= 0xdfff && from - 1 >= target.blockFrom) {
      from -= 1;
    }
    return { from, to: target.blockTo, side: "below" };
  }

  let to = target.blockFrom + 1;
  const code = doc.sliceString(target.blockFrom, to).charCodeAt(0);
  if (code >= 0xd800 && code <= 0xdbff && to + 1 <= target.blockTo) {
    to += 1;
  }
  return { from: target.blockFrom, to, side: "above" };
}

/**
 * Computes exact pixel reserve margin for the visual-line strut.
 */
export function computeInlinePreviewReservePx(
  tooltipHeight: number,
  gapY: number,
  trailingMargin: number
): number {
  return tooltipHeight > 0 ? Math.ceil(tooltipHeight + gapY + trailingMargin) : 0;
}

/**
 * Computes safe scrollTop compensation from the actual measured vertical shift `actualShiftPx`
 * of the edited line in `"above"` line-occupancy mode, keeping the line visually pinned when
 * viewport space permits without ever pushing the preview pocket above the viewport top.
 */
export function computeAboveScrollCompensation(
  actualShiftPx: number,
  requiredTopRoomPx: number,
  roomAboveBeforeShift: number,
  appliedCompensation: number,
  currentScrollTop: number
): AboveScrollCompensationResult {
  if (actualShiftPx > 0.5) {
    const maxSafeScroll = Math.max(0, roomAboveBeforeShift + actualShiftPx - requiredTopRoomPx);
    const scrollDelta = Math.min(actualShiftPx, maxSafeScroll);
    return { scrollDelta, nextApplied: appliedCompensation + scrollDelta };
  }
  if (actualShiftPx < -0.5) {
    const revert = Math.min(appliedCompensation, -actualShiftPx, Math.max(0, currentScrollTop));
    return { scrollDelta: -revert, nextApplied: appliedCompensation - revert };
  }
  return { scrollDelta: 0, nextApplied: appliedCompensation };
}

function findInlineRegionAt(state: EditorState, pos: number): MathRegion | null {
  if (pos < 0 || pos > state.doc.length || isExcludedMarkdownRegion(state, pos)) {
    return null;
  }
  const region = findMathRegion(state, pos);
  return region && !region.isBlock ? region : null;
}

function resolveInlineRegionForSelection(state: EditorState): MathRegion | null {
  const { selection } = state;
  if (selection.ranges.length !== 1) return null;

  const main = selection.main;
  const direct = findInlineRegionAt(state, main.head);
  if (direct) return direct;
  if (main.empty) return null;

  // Selection endpoints may sit right on outer delimiters (`$...$` or `\(...\)`);
  // probe inward and accept only when the selection is fully contained in that inline formula.
  const probes = [main.from + 1, main.from + 2, main.to - 1, main.to - 2];
  for (const probe of probes) {
    if (probe <= main.from || probe >= main.to) continue;
    const region = findInlineRegionAt(state, probe);
    if (region && main.from >= region.blockFrom && main.to <= region.blockTo) {
      return region;
    }
  }
  return null;
}

/**
 * Computes the visible intersection between the host scroll viewport and an optional
 * enclosing `.cm-table-widget` rect (returning `null` if the intersection is empty).
 */
export function computeHostVisibleClipRect(
  hostRect: PreviewAnchorRect,
  tableRect: PreviewAnchorRect | null
): PreviewAnchorRect | null {
  const left = tableRect ? Math.max(hostRect.left, tableRect.left) : hostRect.left;
  const right = tableRect ? Math.min(hostRect.right, tableRect.right) : hostRect.right;
  const top = tableRect ? Math.max(hostRect.top, tableRect.top) : hostRect.top;
  const bottom = tableRect ? Math.min(hostRect.bottom, tableRect.bottom) : hostRect.bottom;
  return right > left && bottom > top ? { left, right, top, bottom } : null;
}

/**
 * Returns true when at least one formula endpoint intersects `clip` both horizontally and vertically.
 */
export function isAnchorIntersectingClip(
  start: PreviewAnchorRect | null,
  end: PreviewAnchorRect | null,
  clip: PreviewAnchorRect
): boolean {
  const intersects = (r: PreviewAnchorRect | null): boolean =>
    Boolean(
      r &&
        r.right >= clip.left - 0.5 &&
        r.left <= clip.right + 0.5 &&
        r.bottom >= clip.top - 0.5 &&
        r.top <= clip.bottom + 0.5
    );
  return intersects(start) || intersects(end);
}

/**
 * Resolves whether an inline math live preview should be shown for `state`
 * (keeping the preview active across non-empty selections inside the formula)
 * and computes the normalized TeX source plus layout options.
 */
export function resolveInlineMathPreviewTarget(
  state: EditorState,
  config: InlineMathPreviewResolveConfig
): InlineMathPreviewTarget | null {
  if (config.inlineMathPreview === "off" || state.readOnly) return null;

  const region = resolveInlineRegionForSelection(state);
  if (!region) return null;

  const quoteDepth = getBlockquoteDepth(state.doc.lineAt(region.blockFrom).text);
  const rawSource = maskContinuationQuotePrefixes(
    state.doc.sliceString(region.contentFrom, region.contentTo),
    quoteDepth
  ).trim();
  if (!hasRenderableMathContent(rawSource)) return null;

  const tex = convertSourceForMathJaxRender(rawSource);
  return {
    blockFrom: region.blockFrom,
    blockTo: region.blockTo,
    contentFrom: region.contentFrom,
    contentTo: region.contentTo,
    tex,
    position: config.inlineMathPreview,
    occupyLine: config.inlineMathPreviewOccupyLine && !isTableCellEditorState(state),
    align: config.inlineMathPreviewAlign,
    cursorEnabled: config.inlinePreviewCursorEnabled ?? true,
    tokenCaretMode: config.sourcePreviewTokenCaretMode ?? "dim-boundary",
    parseAmbiguousBars: config.parseAmbiguousBars ?? true,
  };
}
