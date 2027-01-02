import { InlineMathPreviewAlign } from "../input/types";
import { ViewportRect } from "./visual/selectionGeometry";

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

export interface FloatingFlipInput {
  preferredSide: "above" | "below";
  currentDomSide: "above" | "below" | null;
  startCoords: PreviewAnchorRect | null;
  endCoords: PreviewAnchorRect | null;
  tooltipHeight: number;
  offsetY: number;
  space: PreviewAnchorRect;
}

export interface InlineTooltipMaxSizeInput {
  occupyLine: boolean;
  effectiveSide: "above" | "below";
  anchorTop: number;
  anchorBottom: number;
  anchorHeightCss: number;
  offsetYViewport: number;
  trailingMarginCss: number;
  space: PreviewAnchorRect;
  hostScrollWidthViewport: number;
  hostScrollHeightViewport: number;
  editorScaleY: number;
  tooltipScaleX: number;
  tooltipScaleY: number;
}

export interface InlineTooltipMaxSize {
  maxWidthCss: number;
  maxHeightCss: number;
}

const MIN_TOOLTIP_MAX_WIDTH_CSS = 120;
const MIN_TOOLTIP_MAX_HEIGHT_CSS = 24;
const PANE_HORIZONTAL_MARGIN_PX = 16;
const FLOAT_VERTICAL_MARGIN_PX = 4;
const OCCUPY_VERTICAL_MARGIN_PX = 8;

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

function isHorizontallyVisible(
  minLeft: number,
  maxRight: number,
  bounds: HorizontalClampBounds | null | undefined
): boolean {
  if (!bounds || bounds.right <= bounds.left) return true;
  return maxRight >= bounds.left - 0.1 && minLeft <= bounds.right + 0.1;
}

/**
 * Composes a combined anchor rect across `[blockFrom, blockTo]`:
 * - Rejects horizontally offscreen formulas before clamping so offscreen anchors are never
 *   pulled back onscreen to defeat CM6's visibility clip.
 * - Unifies horizontal clamping (both left and right bounds) across single-line and wrapped spans.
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

  const viewportBounds = fallbackClampBounds ?? clampBounds ?? null;
  const rawMinLeft = Math.min(
    startCoords ? startCoords.left : Infinity,
    endCoords ? endCoords.left : Infinity
  );
  const rawMaxRight = Math.max(
    startCoords ? startCoords.right : -Infinity,
    endCoords ? endCoords.right : -Infinity
  );
  if (!isHorizontallyVisible(rawMinLeft, rawMaxRight, viewportBounds)) return null;

  const width = Math.max(0, tooltipWidth);
  const bounds = selectEffectiveBounds(width, clampBounds, fallbackClampBounds);

  if (!startCoords && endCoords) {
    if (position === "above") return null;
    const rawLeft = lastLineStartCoords?.left ?? endCoords.left;
    const left = clampHorizontalLeft(rawLeft, width, bounds);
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
    const left = clampHorizontalLeft(rawLeft, width, bounds);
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
    left = clampHorizontalLeft(flushLeft, width, bounds);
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
 * Predicts the effective side CM6 `tooltipPlugin` will pick for a floating (`!occupyLine`)
 * tooltip, matching CM6's flip predicate (`spaceAbove >= height` / `spaceBelow >= height`)
 * and returning `null` if the resulting side's endpoint is offscreen (preventing line overlap).
 */
export function resolveFloatingEffectiveSide(input: FloatingFlipInput): "above" | "below" | null {
  const { preferredSide, currentDomSide, startCoords, endCoords, tooltipHeight, offsetY, space } =
    input;
  if (!startCoords && !endCoords) return null;

  const anchorTop = startCoords ? startCoords.top : endCoords!.top;
  const anchorBottom = endCoords ? endCoords.bottom : startCoords!.bottom;
  const roomAbove = anchorTop - space.top - offsetY;
  const roomBelow = space.bottom - anchorBottom - offsetY;
  const needed = Math.max(0, tooltipHeight);

  let effective: "above" | "below" = currentDomSide ?? preferredSide;
  if (effective === "above") {
    if (roomAbove < needed && roomBelow > roomAbove) effective = "below";
    else if (preferredSide === "below" && roomBelow >= needed) effective = "below";
  } else {
    if (roomBelow < needed && roomAbove > roomBelow) effective = "above";
    else if (preferredSide === "above" && roomAbove >= needed) effective = "above";
  }

  if (effective === "above" && !startCoords) return null;
  if (effective === "below" && !endCoords) return null;
  return effective;
}

/**
 * Computes exact pocket clearance in local CSS px for visual-line space reservation.
 */
export function computeInlinePreviewReservePx(
  tooltipHeightCss: number,
  gapYCss: number,
  trailingMarginCss: number
): number {
  return tooltipHeightCss > 0 ? Math.ceil(tooltipHeightCss + gapYCss + trailingMarginCss) : 0;
}

/**
 * Computes the CSS `margin-top`/`margin-bottom` applied to a `height: 0` inline-block strut
 * anchored via `vertical-align: text-top/text-bottom`. Adding `anchorHeightCss` ensures exact
 * `pocketPx` clearance across Latin, tall CJK, Heading, and Canvas-scaled hosts.
 */
export function computeInlinePreviewStrutMarginPx(
  pocketPx: number,
  anchorHeightCss: number
): number {
  return pocketPx > 0 ? Math.ceil(pocketPx + Math.max(0, anchorHeightCss)) : 0;
}

/**
 * Computes scale-normalized `max-width` and `max-height` (in tooltip local CSS px):
 * - Constrains width to the host pane so narrow splits never overflow into neighbor panes.
 * - Constrains floating height to available space on the effective side (`resize = false`).
 * - Constrains line-occupancy height to a safe viewport fraction so tall matrices never push
 *   the anchor line out of view and oscillate.
 */
export function computeInlineTooltipMaxSize(
  input: InlineTooltipMaxSizeInput
): InlineTooltipMaxSize {
  const safeTipX = input.tooltipScaleX > 0.05 ? input.tooltipScaleX : 1;
  const safeTipY = input.tooltipScaleY > 0.05 ? input.tooltipScaleY : 1;
  const safeEdY = input.editorScaleY > 0.05 ? input.editorScaleY : 1;

  const maxWidthCss = Math.max(
    MIN_TOOLTIP_MAX_WIDTH_CSS,
    Math.floor((input.hostScrollWidthViewport - PANE_HORIZONTAL_MARGIN_PX) / safeTipX)
  );

  let maxHeightCss: number;
  if (input.occupyLine) {
    const visibleHeightCss = input.hostScrollHeightViewport / safeEdY;
    const offsetYCss = input.offsetYViewport / safeEdY;
    const safeCapCss = Math.min(
      visibleHeightCss * 0.5,
      visibleHeightCss -
        input.anchorHeightCss -
        offsetYCss -
        input.trailingMarginCss -
        OCCUPY_VERTICAL_MARGIN_PX
    );
    maxHeightCss = Math.max(
      MIN_TOOLTIP_MAX_HEIGHT_CSS,
      Math.floor((safeCapCss * safeEdY) / safeTipY)
    );
  } else {
    const availVertViewport =
      input.effectiveSide === "above"
        ? input.anchorTop - input.space.top - input.offsetYViewport - FLOAT_VERTICAL_MARGIN_PX
        : input.space.bottom - input.anchorBottom - input.offsetYViewport - FLOAT_VERTICAL_MARGIN_PX;
    maxHeightCss = Math.max(MIN_TOOLTIP_MAX_HEIGHT_CSS, Math.floor(availVertViewport / safeTipY));
  }

  return { maxWidthCss, maxHeightCss };
}

/**
 * Returns the character offset where Markdown content begins after nested blockquote (`>`),
 * bullet/ordered list markers, task checkboxes (`[ ]`), and ATX heading hashes (`#`).
 * Plain lines (including indented lines) return `0`.
 */
export function resolveMarkdownLineContentStartOffset(lineText: string): number {
  let offset = 0;
  while (offset < lineText.length) {
    const rest = lineText.slice(offset);
    const quoteMatch = /^[ \t]*>[ \t]?/.exec(rest);
    if (quoteMatch) {
      offset += quoteMatch[0].length;
      continue;
    }
    const listMatch = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[^\]]\][ \t]+)?/.exec(rest);
    if (listMatch) {
      offset += listMatch[0].length;
      continue;
    }
    const headingMatch = /^[ \t]*#{1,6}[ \t]+/.exec(rest);
    if (headingMatch) {
      offset += headingMatch[0].length;
    }
    break;
  }
  return offset;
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
 * Computes CM6's `tooltipSpace` rect by intersecting the visual viewport (which excludes
 * mobile soft keyboards) with `documentElement.clientWidth/clientHeight` (excluding desktop
 * scrollbars).
 */
export function resolveViewportRectSpace(
  vp: ViewportRect,
  docClientWidth: number,
  docClientHeight: number
): PreviewAnchorRect {
  const vpLeft = Number.isFinite(vp.left) ? vp.left : 0;
  const vpTop = Number.isFinite(vp.top) ? vp.top : 0;
  const vpRight = vpLeft + Math.max(0, vp.width);
  const vpBottom = vpTop + Math.max(0, vp.height);

  const right = docClientWidth > 0 ? Math.min(vpRight, docClientWidth) : vpRight;
  const bottom = docClientHeight > 0 ? Math.min(vpBottom, docClientHeight) : vpBottom;
  const left = Math.max(0, vpLeft);
  const top = Math.max(0, vpTop);
  return {
    left,
    top,
    right: Math.max(left, right),
    bottom: Math.max(top, bottom),
  };
}
