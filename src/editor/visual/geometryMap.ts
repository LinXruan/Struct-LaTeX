export interface Scale2D {
  scaleX: number;
  scaleY: number;
}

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
  scaleX?: number;
  scaleY?: number;
  atomicBoxes?: RelativeRect[];
}

export interface MeasureVisualGeometryOptions {
  includeAtomicBoxes?: boolean;
}

const IDENTITY_SCALE: Scale2D = { scaleX: 1, scaleY: 1 };
const MIN_VALID_SCALE = 0.05;
const MAX_VALID_SCALE = 20;

function isValidScale(value: number | undefined): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= MIN_VALID_SCALE &&
    value <= MAX_VALID_SCALE
  );
}

/**
 * Returns the validated `{ scaleX, scaleY }` local-to-viewport scale stored on `geom`
 * (defaulting to `{ scaleX: 1, scaleY: 1 }`).
 */
export function getGeometryScale(geom: Pick<MeasuredGeometry, "scaleX" | "scaleY"> | null | undefined): Scale2D {
  if (!geom) return IDENTITY_SCALE;
  const scaleX = isValidScale(geom.scaleX) ? geom.scaleX : 1;
  const scaleY = isValidScale(geom.scaleY) ? geom.scaleY : 1;
  return scaleX === 1 && scaleY === 1 ? IDENTITY_SCALE : { scaleX, scaleY };
}

function readElementScale(el: HTMLElement | null | undefined): Scale2D | null {
  if (!el) return null;
  const ow = el.offsetWidth;
  const oh = el.offsetHeight;
  if (!Number.isFinite(ow) || !Number.isFinite(oh) || ow <= 0 || oh <= 0) return null;
  const rect = el.getBoundingClientRect();
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  const rawX = rect.width / ow;
  const rawY = rect.height / oh;
  if (!isValidScale(rawX) || !isValidScale(rawY)) return null;
  const scaleX = Math.abs(rect.width - ow) <= 0.75 && Math.abs(rawX - 1) < 0.05 ? 1 : rawX;
  const scaleY = Math.abs(rect.height - oh) <= 0.75 && Math.abs(rawY - 1) < 0.05 ? 1 : rawY;
  return { scaleX, scaleY };
}

/**
 * Measures the effective CSS transform scale (`getBoundingClientRect / offsetSize`)
 * for `widgetRoot`, preferring its block `offsetParent` when `widgetRoot` is `display: inline`
 * so soft-wrapped inline widgets avoid multi-line box rounding artifacts.
 */
export function measureElementScale(
  widgetRoot: HTMLElement,
  mathHost: HTMLElement,
  win: Window | null
): Scale2D {
  const isInline = win ? win.getComputedStyle(widgetRoot).display === "inline" : false;
  if (isInline) {
    const parentScale = readElementScale(widgetRoot.offsetParent as HTMLElement | null);
    if (parentScale) return parentScale;
  }
  return (
    readElementScale(widgetRoot) ??
    readElementScale(mathHost) ??
    readElementScale(widgetRoot.offsetParent as HTMLElement | null) ??
    IDENTITY_SCALE
  );
}

function toRelativeRect(
  raw: DOMRect,
  origin: DOMRect,
  fontPx: number,
  scale: Scale2D
): RelativeRect {
  const left = (raw.left - origin.left) / scale.scaleX;
  const top = (raw.top - origin.top) / scale.scaleY;
  const right = (raw.right - origin.left) / scale.scaleX;
  const bottom = (raw.bottom - origin.top) / scale.scaleY;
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

function readMarkerFontPx(
  win: Window | null,
  el: Element,
  fallbackPx: number,
  fontCache: Map<Element, number>
): number {
  if (!win) return fallbackPx;
  const inlineStyle = typeof el.getAttribute === "function" ? el.getAttribute("style") : null;
  let onlySl = el.classList.length > 0;
  for (let i = 0; onlySl && i < el.classList.length; i++) {
    if (!el.classList[i].startsWith("mjx-sl-")) onlySl = false;
  }
  const target = el.parentElement && !inlineStyle && onlySl ? el.parentElement : el;
  const cached = fontCache.get(target);
  if (cached !== undefined) return cached;
  const px = readElementFontPx(win, target, fallbackPx);
  fontCache.set(target, px);
  return px;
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
  scale: Scale2D,
  out: RelativeRect[]
): void {
  const tag = el.tagName?.toLowerCase() ?? "";
  if (SKIP_INLINE_ATOMIC_TAGS.has(tag)) return;
  if (isInlineBreakableContainer(el, tag)) {
    const children = el.children;
    if (children) {
      for (let i = 0; i < children.length; i++) {
        collectInlineAtomicBoxes(children[i], origin, baseFontPx, win, scale, out);
      }
    }
    return;
  }
  const domRect = el.getBoundingClientRect();
  if (domRect.width === 0 && domRect.height === 0) return;
  out.push(toRelativeRect(domRect, origin, readElementFontPx(win, el, baseFontPx), scale));
}

/**
 * Measures all MathJax-annotated object, script, space, and placeholder bounding boxes
 * normalized into local unscaled CSS pixels relative to `originEl`, storing `{ scaleX, scaleY }`
 * once so downstream caret, selection, scroll, and overlay consumers stay scale-invariant.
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
  const scale = measureElementScale(widgetRoot, mathHost, win);
  const rootFontPx = readElementFontPx(win, widgetRoot, 16);
  const baseFontPx = readElementFontPx(win, mjxEl, rootFontPx);
  const contentRect = toRelativeRect(mjxEl.getBoundingClientRect(), origin, baseFontPx, scale);
  const rects = new Map<string, RelativeRect>();
  const includeAtomicBoxes = options?.includeAtomicBoxes ?? true;
  const atomicBoxes = includeAtomicBoxes ? [] : undefined;
  if (atomicBoxes) {
    collectInlineAtomicBoxes(mjxEl, origin, baseFontPx, win, scale, atomicBoxes);
  }

  const nodes = mathHost.querySelectorAll(".mjx-sl-o, .mjx-sl-sc, .mjx-sl-ph");
  const fontCache = new Map<Element, number>([
    [widgetRoot, rootFontPx],
    [mjxEl, baseFontPx],
  ]);
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const domRect = el.getBoundingClientRect();
    if (domRect.width === 0 && domRect.height === 0) continue;
    const fontPx = readMarkerFontPx(win, el, baseFontPx, fontCache);
    const rel = toRelativeRect(domRect, origin, fontPx, scale);
    for (let c = 0; c < el.classList.length; c++) {
      const cls = el.classList[c];
      if (!isMarkerToken(cls)) continue;
      const prev = rects.get(cls);
      rects.set(cls, prev ? unionRects(prev, rel) : rel);
    }
  }

  return {
    rects,
    contentRect,
    baseFontPx,
    scaleX: scale.scaleX,
    scaleY: scale.scaleY,
    atomicBoxes,
  };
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
 * Shifts all local-CSS relative coordinates in `geom` by `(dx, dy)` in pure O(N) arithmetic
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
    scaleX: geom.scaleX,
    scaleY: geom.scaleY,
    atomicBoxes,
  };
}
