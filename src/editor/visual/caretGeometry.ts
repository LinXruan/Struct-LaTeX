import { CaretStop } from "../../visual/caretModel";
import { CaretRect, getGeometryScale, MeasuredGeometry, RelativeRect } from "./geometryMap";

export interface ResolvedCaretRects {
  primary: CaretRect;
  secondary?: CaretRect;
}

function resolveCaretWidth(localFontPx: number, baseFontPx: number): number {
  return localFontPx < baseFontPx * 0.85 ? 1.2 : 1.5;
}

function ensureReadableHeight(
  refRect: RelativeRect,
  fallbackRect: RelativeRect | undefined,
  geom: MeasuredGeometry
): { top: number; height: number; width: number } {
  const localFontPx = refRect.fontPx > 0 ? refRect.fontPx : geom.baseFontPx;
  const width = resolveCaretWidth(localFontPx, geom.baseFontPx);
  const minHeight = Math.max(6, localFontPx);
  if (refRect.height >= minHeight) {
    return { top: refRect.top, height: refRect.height, width };
  }

  const maxAdoptHeight = localFontPx * 1.6;
  if (
    fallbackRect &&
    fallbackRect.height >= minHeight &&
    fallbackRect.height <= maxAdoptHeight &&
    Math.abs(fallbackRect.fontPx - localFontPx) <= localFontPx * 0.25
  ) {
    const midY = refRect.top + refRect.height / 2;
    if (midY >= fallbackRect.top - 4 && midY <= fallbackRect.bottom + 4) {
      return { top: fallbackRect.top, height: fallbackRect.height, width };
    }
  }

  const centerY = refRect.top + refRect.height / 2;
  return {
    top: centerY - minHeight / 2,
    height: minHeight,
    width,
  };
}

function verticallyOverlap(a: RelativeRect, b: RelativeRect): boolean {
  return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > -4;
}

/**
 * Resolves the primary caret rectangle (and optional previous-line trailing edge when `stop`
 * straddles an inline soft-wrap break) so rendering and pointer hit-testing share one model.
 */
export function resolveCaretRects(
  stop: CaretStop,
  geom: MeasuredGeometry
): ResolvedCaretRects {
  if (stop.placeholderMarker) {
    const ph = geom.rects.get(stop.placeholderMarker);
    if (ph) {
      const sized = ensureReadableHeight(ph, undefined, geom);
      return {
        primary: {
          left: (ph.left + ph.right) / 2,
          top: sized.top,
          height: sized.height,
          width: sized.width,
        },
      };
    }
  }

  const rightRect = stop.rightMarker ? geom.rects.get(stop.rightMarker) : undefined;
  const hostRect = stop.hostMarker ? geom.rects.get(stop.hostMarker) : undefined;

  const leftRects: RelativeRect[] = [];
  for (const m of stop.leftMarkers) {
    const r = geom.rects.get(m);
    if (r) leftRects.push(r);
  }

  if (leftRects.length > 0) {
    let maxRight = -Infinity;
    for (const r of leftRects) {
      if (r.right > maxRight) maxRight = r.right;
    }

    let left = maxRight;
    if (rightRect && verticallyOverlap(hostRect ?? leftRects[leftRects.length - 1], rightRect)) {
      const gap = rightRect.left - maxRight;
      if (gap > 0 && gap <= 12) {
        left = maxRight + gap / 2;
      }
    }

    const vRef = hostRect ?? leftRects[leftRects.length - 1];
    const sized = ensureReadableHeight(vRef, rightRect, geom);
    const leftCaret: CaretRect = {
      left,
      top: sized.top,
      height: sized.height,
      width: sized.width,
    };

    // Detect inline soft-wrap break while excluding script dependents (e.g. display `\sum_{i=1}` under-limits)
    if (
      !stop.placeholderMarker &&
      rightRect &&
      !stop.rightMarker?.startsWith("mjx-sl-sc-") &&
      rightRect.top > leftCaret.top + leftCaret.height - 2 &&
      rightRect.left < maxRight - 1
    ) {
      const rightSized = ensureReadableHeight(rightRect, undefined, geom);
      return {
        primary: {
          left: rightRect.left,
          top: rightSized.top,
          height: rightSized.height,
          width: rightSized.width,
        },
        secondary: leftCaret,
      };
    }

    return { primary: leftCaret };
  }

  if (rightRect) {
    const sized = ensureReadableHeight(rightRect, undefined, geom);
    return {
      primary: {
        left: rightRect.left,
        top: sized.top,
        height: sized.height,
        width: sized.width,
      },
    };
  }

  const fallback = geom.contentRect;
  const h = Math.max(10, Math.min(geom.baseFontPx * 1.25, fallback.height || geom.baseFontPx));
  const midY = fallback.top + fallback.height / 2;
  return {
    primary: {
      left: fallback.left + fallback.width / 2,
      top: midY - h / 2,
      height: h,
      width: 1.5,
    },
  };
}

/**
 * Resolves the visual `(left, top, height, width)` caret rectangle in local CSS pixels.
 */
export function computeCaretRect(stop: CaretStop, geom: MeasuredGeometry): CaretRect {
  return resolveCaretRects(stop, geom).primary;
}

function scoreCaretHit(
  rx: number,
  ry: number,
  r: Pick<CaretRect, "left" | "top" | "height">
): number {
  const dy =
    ry < r.top - 2
      ? r.top - 2 - ry
      : ry > r.top + r.height + 2
        ? ry - (r.top + r.height + 2)
        : 0;
  const dx = Math.abs(rx - r.left);
  return dy * 4 + dx;
}

/**
 * Finds the caret stop index visually nearest to viewport pointer coordinates `(clientX, clientY)`,
 * normalizing pointer offsets into `geom`'s local unscaled CSS pixel frame once at entry.
 */
export function hitTestCaretStop(
  stops: readonly CaretStop[],
  geom: MeasuredGeometry,
  widgetOrigin: DOMRect,
  clientX: number,
  clientY: number
): number {
  if (stops.length === 0) return -1;

  const { scaleX, scaleY } = getGeometryScale(geom);
  const rx = (clientX - widgetOrigin.left) / scaleX;
  const ry = (clientY - widgetOrigin.top) / scaleY;

  let bestIdx = 0;
  let bestScore = Infinity;

  for (let i = 0; i < stops.length; i++) {
    const { primary, secondary } = resolveCaretRects(stops[i], geom);
    let score = scoreCaretHit(rx, ry, primary);
    if (secondary) {
      const altScore = scoreCaretHit(rx, ry, secondary);
      if (altScore < score) score = altScore;
    }

    if (score < bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx;
}

/**
 * Finds the nearest caret stop vertically above (`dir = -1`) or below (`dir = 1`) `currentIdx`.
 * Returns `null` when already at the topmost/bottommost visual row inside the formula.
 */
export function findVerticalCaretStop(
  stops: readonly CaretStop[],
  currentIdx: number,
  geom: MeasuredGeometry,
  dir: -1 | 1
): number | null {
  if (currentIdx < 0 || currentIdx >= stops.length) return null;

  const cur = computeCaretRect(stops[currentIdx], geom);
  const curBottom = cur.top + cur.height;
  const curMidY = cur.top + cur.height / 2;
  const minDyThreshold = Math.max(2, Math.min(5, cur.height * 0.3));

  const separated: Array<{ idx: number; dy: number; dx: number }> = [];
  const overlapping: Array<{ idx: number; dy: number; dx: number }> = [];

  for (let i = 0; i < stops.length; i++) {
    if (i === currentIdx) continue;
    const cand = computeCaretRect(stops[i], geom);
    const candBottom = cand.top + cand.height;
    const candMidY = cand.top + cand.height / 2;
    const signedDy = candMidY - curMidY;
    if (dir === -1 && signedDy >= -minDyThreshold) continue;
    if (dir === 1 && signedDy <= minDyThreshold) continue;

    // Skip tall wrapper/delimiter stops whose vertical span straddles the current caret midpoint
    if (cand.top < curMidY - minDyThreshold && candBottom > curMidY + minDyThreshold) {
      continue;
    }

    const entry = {
      idx: i,
      dy: Math.abs(signedDy),
      dx: Math.abs(cand.left - cur.left),
    };
    const isSeparated =
      dir === 1 ? cand.top >= curBottom - 2 : candBottom <= cur.top + 2;
    if (isSeparated) separated.push(entry);
    else overlapping.push(entry);
  }

  // Prefer vertically separated rows (e.g. fraction denominator / matrix row) over same-band neighbors
  const candidates = separated.length > 0 ? separated : overlapping;
  if (candidates.length === 0) return null;

  let minDy = Infinity;
  for (const c of candidates) {
    if (c.dy < minDy) minDy = c.dy;
  }

  const bandTolerance = Math.max(10, geom.baseFontPx * 0.75);
  let bestIdx = -1;
  let bestScore = Infinity;

  for (const c of candidates) {
    if (c.dy > minDy + bandTolerance) continue;
    const score = c.dx + (c.dy - minDy) * 0.5;
    if (score < bestScore) {
      bestScore = score;
      bestIdx = c.idx;
    }
  }

  return bestIdx === -1 ? null : bestIdx;
}
