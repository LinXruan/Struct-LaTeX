import { CaretStop } from "../../visual/caretModel";

export interface RelativeRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface CaretRect {
  left: number;
  top: number;
  height: number;
}

export interface MeasuredGeometry {
  rects: Map<string, RelativeRect>;
  contentRect: RelativeRect;
  baseFontPx: number;
}

function toRelativeRect(raw: DOMRect, origin: DOMRect): RelativeRect {
  const left = raw.left - origin.left;
  const top = raw.top - origin.top;
  const right = raw.right - origin.left;
  const bottom = raw.bottom - origin.top;
  return {
    left,
    right,
    top,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function unionRects(a: RelativeRect, b: RelativeRect): RelativeRect {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  const right = Math.max(a.right, b.right);
  const bottom = Math.max(a.bottom, b.bottom);
  return {
    left,
    right,
    top,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function isMarkerToken(cls: string): boolean {
  return (
    cls.startsWith("mjx-sl-id-") ||
    cls.startsWith("mjx-sl-sc-") ||
    cls.startsWith("mjx-sl-ph-") ||
    cls.startsWith("mjx-sl-sp-")
  );
}

/**
 * Measures all MathJax-annotated object, script, space, and placeholder bounding boxes
 * relative to `widgetRoot`.
 */
export function measureVisualGeometry(
  widgetRoot: HTMLElement,
  mathHost: HTMLElement
): MeasuredGeometry {
  const origin = widgetRoot.getBoundingClientRect();
  const mjxEl = mathHost.querySelector("mjx-container") ?? mathHost;
  const contentRect = toRelativeRect(mjxEl.getBoundingClientRect(), origin);
  const rects = new Map<string, RelativeRect>();

  const win = widgetRoot.ownerDocument.defaultView;
  const parsedFont = win ? Number.parseFloat(win.getComputedStyle(widgetRoot).fontSize) : 16;
  const baseFontPx = Number.isFinite(parsedFont) && parsedFont > 0 ? parsedFont : 16;

  const nodes = mathHost.querySelectorAll(".mjx-sl-o, .mjx-sl-sc, .mjx-sl-ph");
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const domRect = el.getBoundingClientRect();
    if (domRect.width === 0 && domRect.height === 0) continue;
    const rel = toRelativeRect(domRect, origin);
    for (let c = 0; c < el.classList.length; c++) {
      const cls = el.classList[c];
      if (!isMarkerToken(cls)) continue;
      const prev = rects.get(cls);
      rects.set(cls, prev ? unionRects(prev, rel) : rel);
    }
  }

  return { rects, contentRect, baseFontPx };
}

function ensureReadableHeight(
  top: number,
  height: number,
  fallbackRect: RelativeRect | undefined,
  geom: MeasuredGeometry
): { top: number; height: number } {
  const minHeight = Math.max(10, Math.min(geom.baseFontPx * 1.0, geom.contentRect.height || 14));
  if (height >= minHeight) {
    return { top, height };
  }
  const maxAdoptHeight = geom.baseFontPx * 1.6;
  if (fallbackRect && fallbackRect.height >= minHeight && fallbackRect.height <= maxAdoptHeight) {
    const midY = top + height / 2;
    if (midY >= fallbackRect.top - 4 && midY <= fallbackRect.bottom + 4) {
      return { top: fallbackRect.top, height: fallbackRect.height };
    }
  }
  const centerY = top + height / 2;
  return {
    top: centerY - minHeight / 2,
    height: minHeight,
  };
}

function verticallyOverlap(a: RelativeRect, b: RelativeRect): boolean {
  return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > -4;
}

/**
 * Resolves the visual `(left, top, height)` caret rectangle for `stop` within `geom`.
 */
export function computeCaretRect(stop: CaretStop, geom: MeasuredGeometry): CaretRect {
  if (stop.placeholderMarker) {
    const ph = geom.rects.get(stop.placeholderMarker);
    if (ph) {
      const sized = ensureReadableHeight(ph.top, ph.height, undefined, geom);
      return {
        left: (ph.left + ph.right) / 2,
        top: sized.top,
        height: sized.height,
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
    const sized = ensureReadableHeight(vRef.top, vRef.height, rightRect, geom);
    return { left, top: sized.top, height: sized.height };
  }

  if (rightRect) {
    const sized = ensureReadableHeight(rightRect.top, rightRect.height, undefined, geom);
    return { left: rightRect.left, top: sized.top, height: sized.height };
  }

  const fallback = geom.contentRect;
  const h = Math.max(12, Math.min(geom.baseFontPx * 1.25, fallback.height || geom.baseFontPx));
  const midY = fallback.top + fallback.height / 2;
  return {
    left: fallback.left + fallback.width / 2,
    top: midY - h / 2,
    height: h,
  };
}

/**
 * Finds the caret stop index visually nearest to viewport pointer coordinates `(clientX, clientY)`.
 */
export function hitTestCaretStop(
  stops: readonly CaretStop[],
  geom: MeasuredGeometry,
  widgetOrigin: DOMRect,
  clientX: number,
  clientY: number
): number {
  if (stops.length === 0) return -1;

  const rx = clientX - widgetOrigin.left;
  const ry = clientY - widgetOrigin.top;

  let bestIdx = 0;
  let bestScore = Infinity;

  for (let i = 0; i < stops.length; i++) {
    const r = computeCaretRect(stops[i], geom);
    const dy = ry < r.top - 2 ? r.top - 2 - ry : ry > r.top + r.height + 2 ? ry - (r.top + r.height + 2) : 0;
    const dx = Math.abs(rx - r.left);
    const score = dy * 4 + dx;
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
  const curMidY = cur.top + cur.height / 2;

  const candidates: Array<{ idx: number; dy: number; dx: number }> = [];
  let minDy = Infinity;

  for (let i = 0; i < stops.length; i++) {
    if (i === currentIdx) continue;
    const cand = computeCaretRect(stops[i], geom);
    const candMidY = cand.top + cand.height / 2;
    const signedDy = candMidY - curMidY;
    if (dir === -1 && signedDy >= -5) continue;
    if (dir === 1 && signedDy <= 5) continue;

    const dy = Math.abs(signedDy);
    const dx = Math.abs(cand.left - cur.left);
    candidates.push({ idx: i, dy, dx });
    if (dy < minDy) minDy = dy;
  }

  if (candidates.length === 0) return null;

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
