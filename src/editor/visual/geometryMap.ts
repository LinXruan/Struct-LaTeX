import { CaretStop } from "../../visual/caretModel";

export interface RelativeRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  fontPx: number;
}

export interface CaretRect {
  left: number;
  top: number;
  height: number;
  width: number;
}

export interface MeasuredGeometry {
  rects: Map<string, RelativeRect>;
  contentRect: RelativeRect;
  baseFontPx: number;
  atomicBoxes?: RelativeRect[];
}

export interface MeasureVisualGeometryOptions {
  includeAtomicBoxes?: boolean;
}

export interface ResolvedCaretRects {
  primary: CaretRect;
  secondary?: CaretRect;
}

function toRelativeRect(raw: DOMRect, origin: DOMRect, fontPx: number): RelativeRect {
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
    fontPx,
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
    fontPx: Math.max(a.fontPx, b.fontPx),
  };
}

function isMarkerToken(cls: string): boolean {
  return (
    cls.startsWith("mjx-sl-id-") ||
    cls.startsWith("mjx-sl-do-") ||
    cls.startsWith("mjx-sl-dc-") ||
    cls.startsWith("mjx-sl-sc-") ||
    cls.startsWith("mjx-sl-ph-") ||
    cls.startsWith("mjx-sl-sp-")
  );
}

function readElementFontPx(
  win: Window | null,
  el: Element,
  fallbackPx: number
): number {
  if (!win) return fallbackPx;
  const parsed = Number.parseFloat(win.getComputedStyle(el).fontSize);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackPx;
}

const SKIP_INLINE_ATOMIC_TAGS = new Set(["mjx-break", "mjx-assistive-mml", "mjx-help"]);

function isInlineBreakableContainer(el: Element, tag: string): boolean {
  if (tag === "mjx-container" || tag === "mjx-math" || tag === "mjx-linebox") return true;
  if (typeof el.hasAttribute !== "function") return false;
  return el.hasAttribute("inline-breaks") || el.hasAttribute("breakable");
}

function collectInlineAtomicBoxes(
  el: Element,
  origin: DOMRect,
  baseFontPx: number,
  win: Window | null,
  out: RelativeRect[]
): void {
  const tag = el.tagName?.toLowerCase() ?? "";
  if (SKIP_INLINE_ATOMIC_TAGS.has(tag)) return;
  if (isInlineBreakableContainer(el, tag)) {
    const children = el.children;
    if (children) {
      for (let i = 0; i < children.length; i++) {
        collectInlineAtomicBoxes(children[i], origin, baseFontPx, win, out);
      }
    }
    return;
  }
  const domRect = el.getBoundingClientRect();
  if (domRect.width === 0 && domRect.height === 0) return;
  out.push(toRelativeRect(domRect, origin, readElementFontPx(win, el, baseFontPx)));
}

/**
 * Measures all MathJax-annotated object, script, space, and placeholder bounding boxes
 * and their MathJax-computed local font sizes relative to `originEl` (defaults to `widgetRoot`;
 * callers pass the zero-size `position: absolute` layer so multi-line `display: inline` widgets
 * measure in the exact CSS containing-block coordinate frame).
 */
export function measureVisualGeometry(
  widgetRoot: HTMLElement,
  mathHost: HTMLElement,
  originEl: HTMLElement = widgetRoot,
  options?: MeasureVisualGeometryOptions
): MeasuredGeometry {
  const origin = originEl.getBoundingClientRect();
  const mjxEl = mathHost.querySelector("mjx-container") ?? mathHost;
  const win = widgetRoot.ownerDocument.defaultView;
  const rootFontPx = readElementFontPx(win, widgetRoot, 16);
  const baseFontPx = readElementFontPx(win, mjxEl, rootFontPx);
  const contentRect = toRelativeRect(mjxEl.getBoundingClientRect(), origin, baseFontPx);
  const rects = new Map<string, RelativeRect>();
  const includeAtomicBoxes = options?.includeAtomicBoxes ?? true;
  const atomicBoxes = includeAtomicBoxes ? [] : undefined;
  if (atomicBoxes) {
    collectInlineAtomicBoxes(mjxEl, origin, baseFontPx, win, atomicBoxes);
  }

  const nodes = mathHost.querySelectorAll(".mjx-sl-o, .mjx-sl-sc, .mjx-sl-ph");
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const domRect = el.getBoundingClientRect();
    if (domRect.width === 0 && domRect.height === 0) continue;
    const fontPx = readElementFontPx(win, el, baseFontPx);
    const rel = toRelativeRect(domRect, origin, fontPx);
    for (let c = 0; c < el.classList.length; c++) {
      const cls = el.classList[c];
      if (!isMarkerToken(cls)) continue;
      const prev = rects.get(cls);
      rects.set(cls, prev ? unionRects(prev, rel) : rel);
    }
  }

  return { rects, contentRect, baseFontPx, atomicBoxes };
}

function translateRelativeRect(r: RelativeRect, dx: number, dy: number): RelativeRect {
  return {
    left: r.left + dx,
    right: r.right + dx,
    top: r.top + dy,
    bottom: r.bottom + dy,
    width: r.width,
    height: r.height,
    fontPx: r.fontPx,
  };
}

/**
 * Shifts all relative coordinates in `geom` by `(dx, dy)` in pure O(N) arithmetic
 * without touching the DOM or triggering layout reflow.
 */
export function translateMeasuredGeometry(
  geom: MeasuredGeometry,
  dx: number,
  dy: number
): MeasuredGeometry {
  if (dx === 0 && dy === 0) return geom;
  const rects = new Map<string, RelativeRect>();
  for (const [key, rect] of geom.rects) {
    rects.set(key, translateRelativeRect(rect, dx, dy));
  }
  const atomicBoxes = geom.atomicBoxes?.map((box) => translateRelativeRect(box, dx, dy));
  return {
    rects,
    contentRect: translateRelativeRect(geom.contentRect, dx, dy),
    baseFontPx: geom.baseFontPx,
    atomicBoxes,
  };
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
 * Resolves the visual `(left, top, height, width)` caret rectangle for `stop` within `geom`.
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
