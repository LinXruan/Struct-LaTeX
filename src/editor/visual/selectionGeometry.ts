import { CaretStop, findCaretStopIndex } from "../../visual/caretModel";
import { VisualSelectionRun } from "../../visual/selectionOps";
import { CaretRect, computeCaretRect, MeasuredGeometry, RelativeRect } from "./geometryMap";
import type { PendingClickCoords } from "./visualMathWidget";

export interface SelectionVisualRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface HandleAnchor {
  x: number;
  y: number;
}

export interface SelectionOverlayGeometry {
  rects: SelectionVisualRect[];
  startAnchor: HandleAnchor;
  endAnchor: HandleAnchor;
  bounds: SelectionVisualRect;
}

function caretAtOffset(
  stops: readonly CaretStop[],
  offset: number,
  geom: MeasuredGeometry
): CaretRect {
  const idx = findCaretStopIndex(stops, offset);
  const stop = stops[idx] ?? stops[0];
  if (!stop) {
    return {
      left: geom.contentRect.left,
      top: geom.contentRect.top,
      height: Math.max(10, geom.baseFontPx),
      width: 1.5,
    };
  }
  return computeCaretRect(stop, geom);
}

function unionSelectionRects(rects: readonly SelectionVisualRect[]): SelectionVisualRect {
  let minL = Infinity;
  let minT = Infinity;
  let maxR = -Infinity;
  let maxB = -Infinity;

  for (const r of rects) {
    if (r.left < minL) minL = r.left;
    if (r.top < minT) minT = r.top;
    if (r.left + r.width > maxR) maxR = r.left + r.width;
    if (r.top + r.height > maxB) maxB = r.top + r.height;
  }

  return {
    left: minL,
    top: minT,
    width: Math.max(2, maxR - minL),
    height: Math.max(6, maxB - minT),
  };
}

export interface VisualRowBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  fontPx: number;
}

function measureMarkerCluster(
  markers: readonly string[],
  geom: MeasuredGeometry
): VisualRowBox | null {
  let minL = Infinity;
  let minT = Infinity;
  let maxR = -Infinity;
  let maxB = -Infinity;
  let maxFont = 0;
  let found = false;

  for (const marker of markers) {
    const r: RelativeRect | undefined = geom.rects.get(marker);
    if (!r) continue;
    found = true;
    if (r.left < minL) minL = r.left;
    if (r.top < minT) minT = r.top;
    if (r.right > maxR) maxR = r.right;
    if (r.bottom > maxB) maxB = r.bottom;
    if (r.fontPx > maxFont) maxFont = r.fontPx;
  }

  return found
    ? { left: minL, right: maxR, top: minT, bottom: maxB, fontPx: maxFont }
    : null;
}

/**
 * Merges ordered visual boxes into per-line bounding boxes, splitting cleanly whenever
 * a box wraps onto a lower line (handling both small/narrow glyphs and touching tall lines).
 */
export function groupBoxesIntoVisualRows(boxes: readonly VisualRowBox[]): VisualRowBox[] {
  if (boxes.length === 0) return [];
  const rows: VisualRowBox[] = [];
  let cur: VisualRowBox = { ...boxes[0] };

  for (let i = 1; i < boxes.length; i++) {
    const box = boxes[i];
    const verticalOverlap = Math.min(cur.bottom, box.bottom) - Math.max(cur.top, box.top);
    const curMidY = (cur.top + cur.bottom) / 2;
    const boxMidY = (box.top + box.bottom) / 2;
    const separatedVertically =
      verticalOverlap <= 2 || (boxMidY > cur.bottom && curMidY < box.top);
    const startsNewLine =
      separatedVertically && box.top > cur.top && box.left < cur.right - 1;
    if (startsNewLine) {
      rows.push(cur);
      cur = { ...box };
    } else {
      if (box.left < cur.left) cur.left = box.left;
      if (box.top < cur.top) cur.top = box.top;
      if (box.right > cur.right) cur.right = box.right;
      if (box.bottom > cur.bottom) cur.bottom = box.bottom;
      if (box.fontPx > cur.fontPx) cur.fontPx = box.fontPx;
    }
  }
  rows.push(cur);
  return rows;
}

function finalizeRowRect(
  row: VisualRowBox,
  baseFontPx: number,
  padX = 1,
  padY = 0
): SelectionVisualRect {
  const fontPx = row.fontPx > 0 ? row.fontPx : baseFontPx;
  const minH = Math.max(6, fontPx);
  let top = row.top;
  let height = row.bottom - row.top;
  if (height < minH) {
    const midY = (row.top + row.bottom) / 2;
    top = midY - minH / 2;
    height = minH;
  }
  return {
    left: row.left - padX,
    top: top - padY,
    width: Math.max(4, row.right - row.left + padX * 2),
    height: height + padY * 2,
  };
}

function computeRunRects(
  run: VisualSelectionRun,
  stops: readonly CaretStop[],
  geom: MeasuredGeometry
): SelectionVisualRect[] {
  const groups =
    run.markerGroups && run.markerGroups.length > 0
      ? run.markerGroups
      : run.markers.map((m) => [m]);

  const boxes: VisualRowBox[] = [];
  for (const group of groups) {
    const box = measureMarkerCluster(group, geom);
    if (box) boxes.push(box);
  }

  if (boxes.length > 0) {
    return groupBoxesIntoVisualRows(boxes).map((row) => finalizeRowRect(row, geom.baseFontPx));
  }

  // Fallback for marker-less selections (e.g. bare `'` prime or `&` / `\\` separator)
  const startC = caretAtOffset(stops, run.startOffset, geom);
  const endC = caretAtOffset(stops, run.endOffset, geom);
  const left = Math.min(startC.left, endC.left);
  const right = Math.max(startC.left, endC.left);
  const top = Math.min(startC.top, endC.top);
  const bottom = Math.max(startC.top + startC.height, endC.top + endC.height);
  return [
    {
      left: left - 1,
      top,
      width: Math.max(6, right - left + 2),
      height: Math.max(6, bottom - top),
    },
  ];
}

export interface ActionPillAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ActionPillPosition {
  left: number;
  top: number;
  placement: "above" | "below";
}

/**
 * Prevents translucent multi-row rectangles from overlapping vertically
 * (optionally enforcing a `gap` in px so adjacent borders do not collide).
 */
export function resolveNonOverlappingRowRects(
  rects: readonly SelectionVisualRect[],
  gap = 0
): SelectionVisualRect[] {
  if (rects.length <= 1) return rects.map((r) => ({ ...r }));
  const sorted = rects.map((r) => ({ ...r })).sort((a, b) => a.top - b.top);

  for (let i = 0; i < sorted.length - 1; i++) {
    const cur = sorted[i];
    const next = sorted[i + 1];
    const curBottom = cur.top + cur.height;
    if (curBottom + gap > next.top) {
      const mid = (curBottom + next.top) / 2;
      const halfGap = gap / 2;
      const nextBottom = next.top + next.height;
      cur.height = Math.max(2, mid - halfGap - cur.top);
      next.top = mid + halfGap;
      next.height = Math.max(2, nextBottom - next.top);
    }
  }
  return sorted;
}

const INLINE_FRAME_PAD_X = 3;
const INLINE_FRAME_PAD_Y = 2;
const INLINE_FRAME_ROW_GAP = 2;

/**
 * Computes per-line adaptive editing frame rectangles for inline visual math widgets,
 * tightly wrapping tall structures (matrices, fractions, limits) while splitting cleanly
 * across soft-wrapped lines.
 */
export function computeInlineFrameRects(geom: MeasuredGeometry): SelectionVisualRect[] {
  const rawBoxes =
    geom.atomicBoxes && geom.atomicBoxes.length > 0
      ? geom.atomicBoxes
      : geom.contentRect.width > 0 || geom.contentRect.height > 0
        ? [geom.contentRect]
        : [];
  if (rawBoxes.length === 0) return [];
  const rows = groupBoxesIntoVisualRows(rawBoxes);
  const rects = rows.map((row) =>
    finalizeRowRect(row, geom.baseFontPx, INLINE_FRAME_PAD_X, INLINE_FRAME_PAD_Y)
  );
  return resolveNonOverlappingRowRects(rects, INLINE_FRAME_ROW_GAP);
}

/**
 * Computes viewport-clamped `(left, top)` for the mobile floating action pill:
 * prefers placing above the anchor rect, flips below (clearing handles) when near viewport top.
 */
export function computeActionPillPosition(
  anchor: ActionPillAnchor,
  pillWidth: number,
  pillHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
  aboveGap = 10,
  belowGap = 30
): ActionPillPosition {
  const centerX = (anchor.left + anchor.right) / 2;
  const maxLeft = Math.max(margin, viewportWidth - pillWidth - margin);
  const left = Math.min(maxLeft, Math.max(margin, centerX - pillWidth / 2));

  const aboveTop = anchor.top - pillHeight - aboveGap;
  if (aboveTop >= margin) {
    return { left, top: aboveTop, placement: "above" };
  }

  const belowTop = anchor.bottom + belowGap;
  const clampedBelow = Math.min(Math.max(margin, viewportHeight - pillHeight - margin), belowTop);
  return { left, top: clampedBelow, placement: "below" };
}

/**
 * Computes per-row non-overlapping visual highlight rectangles, bottom-corner start/end
 * handle anchors, and overall bounding box for a non-empty normalized visual selection.
 */
export function computeSelectionOverlay(
  runs: readonly VisualSelectionRun[],
  stops: readonly CaretStop[],
  selFrom: number,
  selTo: number,
  geom: MeasuredGeometry
): SelectionOverlayGeometry | null {
  if (selTo <= selFrom || runs.length === 0) return null;

  const rects = resolveNonOverlappingRowRects(
    runs.flatMap((run) => computeRunRects(run, stops, geom))
  );
  const first = rects[0];
  const last = rects[rects.length - 1];
  const startAnchor: HandleAnchor = { x: first.left, y: first.top + first.height };
  const endAnchor: HandleAnchor = { x: last.left + last.width, y: last.top + last.height };
  const bounds = unionSelectionRects(rects);

  return { rects, startAnchor, endAnchor, bounds };
}

/**
 * Computes viewport coordinates for the mobile action pill from selection bounds or caret rect.
 */
export function computeOverlayViewportAnchor(
  originRect: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
  overlay: SelectionOverlayGeometry | null,
  caretRect: CaretRect | null,
  hasSelection: boolean,
  fallbackRect: Pick<DOMRect, "left" | "top" | "right" | "bottom"> = originRect
): ActionPillAnchor {
  if (hasSelection && overlay) {
    const b = overlay.bounds;
    return {
      left: originRect.left + b.left,
      right: originRect.left + b.left + b.width,
      top: originRect.top + b.top,
      bottom: originRect.top + b.top + b.height,
    };
  }
  if (caretRect) {
    return {
      left: originRect.left + caretRect.left - 8,
      right: originRect.left + caretRect.left + 8,
      top: originRect.top + caretRect.top,
      bottom: originRect.top + caretRect.top + caretRect.height,
    };
  }
  return {
    left: fallbackRect.left,
    right: fallbackRect.right,
    top: fallbackRect.top,
    bottom: fallbackRect.bottom,
  };
}

export interface ScrollContainerMetrics {
  left: number;
  top: number;
  clientLeft: number;
  clientTop: number;
  scrollLeft: number;
  scrollTop: number;
}

/**
 * Computes the translation offset converting `root`-relative coordinates into
 * a scrolling ancestor's (`view.scrollDOM`) positioned content coordinates.
 */
export function computeHandleLayerOffset(
  rootRect: Pick<DOMRect, "left" | "top">,
  scroll: ScrollContainerMetrics
): HandleAnchor {
  return {
    x: rootRect.left - scroll.left - scroll.clientLeft + scroll.scrollLeft,
    y: rootRect.top - scroll.top - scroll.clientTop + scroll.scrollTop,
  };
}

/**
 * Returns `true` when viewport coordinates `(clientX, clientY)` fall inside any
 * highlighted selection rectangle in `overlay` (within `slopPx` tolerance).
 */
export function isPointInSelectionOverlay(
  overlay: SelectionOverlayGeometry | null,
  originRect: Pick<DOMRect, "left" | "top">,
  clientX: number,
  clientY: number,
  slopPx = 2
): boolean {
  if (!overlay || overlay.rects.length === 0) return false;
  const rx = clientX - originRect.left;
  const ry = clientY - originRect.top;
  for (const r of overlay.rects) {
    if (
      rx >= r.left - slopPx &&
      rx <= r.left + r.width + slopPx &&
      ry >= r.top - slopPx &&
      ry <= r.top + r.height + slopPx
    ) {
      return true;
    }
  }
  return false;
}

export type PendingClickDisposition = "defer" | "discard" | "consume";

const PENDING_CLICK_MAX_AGE_MS = 5000;

/**
 * Decides whether a pending click-to-enter handoff should wait for geometry (`"defer"`),
 * be dropped as stale or scoped to another formula (`"discard"`), or be consumed (`"consume"`).
 */
export function resolvePendingClickDisposition(
  pending: Pick<PendingClickCoords, "at" | "pointerDown" | "regionBlockFrom">,
  now: number,
  regionBlockFrom: number,
  hasGeom: boolean
): PendingClickDisposition {
  if (!hasGeom) return "defer";
  if (pending.regionBlockFrom !== undefined && pending.regionBlockFrom !== regionBlockFrom) {
    return "discard";
  }
  if (!pending.pointerDown && now - pending.at > PENDING_CLICK_MAX_AGE_MS) {
    return "discard";
  }
  return "consume";
}
