import { MathTree } from "../parser/types";
import { CaretStop } from "../visual/caretModel";
import {
  collectStrictSourceSelectionRuns,
  resolveSourcePreviewCaret,
  SourcePreviewTokenCaretMode,
} from "../visual/sourcePreviewModel";
import { computeCaretRect } from "./visual/caretGeometry";
import { MeasuredGeometry } from "./visual/geometryMap";
import { computeSelectionOverlay } from "./visual/selectionGeometry";
import { VisualRenderMathJaxDeps } from "./visual/visualRenderController";
import { syncRectPool } from "./visual/visualSelectionRenderer";

export interface PreviewOverlayDom {
  readonly stageEl: HTMLElement;
  readonly viewportEl: HTMLElement;
  readonly selectionLayerEl: HTMLElement;
  readonly caretEl: HTMLElement;
}

export interface PreviewStageDom extends PreviewOverlayDom {
  readonly canvasEl: HTMLElement;
  readonly contentEl: HTMLElement;
}

export interface PreviewOverlayState {
  selRectEls: HTMLElement[];
  lastCaretKey: string | null;
}

export interface PreviewOverlayInput {
  readonly tree: MathTree | null;
  readonly stops: readonly CaretStop[];
  readonly showOverlay: boolean;
  readonly hasFocus: boolean;
  readonly selAnchor: number;
  readonly selHead: number;
  readonly tokenCaretMode: SourcePreviewTokenCaretMode;
}

/** Creates the DOM skeleton for an inline or display block live-preview stage. */
export function createPreviewStageDom(hostEl: HTMLElement, display: boolean): PreviewStageDom {
  const stageEl = hostEl.createDiv({
    cls: `sl-preview-stage ${display ? "sl-preview-block" : "sl-preview-inline"}`,
  });
  const viewportEl = stageEl.createDiv({ cls: "sl-preview-viewport" });
  const canvasEl = viewportEl.createDiv({ cls: "sl-preview-canvas" });
  const selectionLayerEl = canvasEl.createSpan({
    cls: "sl-preview-selection-layer",
    attr: { "aria-hidden": "true" },
  });
  const contentEl = canvasEl.createDiv({ cls: "sl-preview-content" });
  const caretEl = canvasEl.createSpan({ cls: "sl-preview-caret", attr: { "aria-hidden": "true" } });
  return { stageEl, viewportEl, canvasEl, selectionLayerEl, contentEl, caretEl };
}

function hideCaret(dom: PreviewOverlayDom, state: PreviewOverlayState): void {
  dom.caretEl.classList.remove("is-positioned", "is-approx", "sl-caret-blink");
  state.lastCaretKey = null;
}

function clearSelectionRects(dom: PreviewOverlayDom, state: PreviewOverlayState): void {
  if (state.selRectEls.length > 0) {
    dom.selectionLayerEl.replaceChildren();
    state.selRectEls = [];
  }
}

/** Scrolls `viewportEl` horizontally so `[targetLeft, targetRight]` stays comfortably visible. */
export function scrollPreviewXIntoView(
  viewportEl: HTMLElement,
  targetLeft: number,
  targetRight: number
): void {
  const maxScroll = viewportEl.scrollWidth - viewportEl.clientWidth;
  if (maxScroll <= 1 || viewportEl.clientWidth <= 0) return;
  const margin = Math.min(24, viewportEl.clientWidth * 0.2);
  const curLeft = viewportEl.scrollLeft;
  if (targetLeft < curLeft + margin) viewportEl.scrollLeft = Math.max(0, targetLeft - margin);
  else if (targetRight > curLeft + viewportEl.clientWidth - margin) {
    viewportEl.scrollLeft = Math.min(maxScroll, targetRight - viewportEl.clientWidth + margin);
  }
}

/** Resets caret and selection highlight DOM state for a live-preview stage. */
export function clearPreviewOverlay(dom: PreviewOverlayDom, state: PreviewOverlayState): void {
  hideCaret(dom, state);
  dom.stageEl.classList.remove("has-selection", "is-focused");
  clearSelectionRects(dom, state);
}

/**
 * Synchronizes visual caret or strict complete-object selection highlights on a live-preview
 * stage. Pass `allowAutoScroll = false` during active pointer interactions to suppress jumps.
 */
export function syncPreviewOverlay(
  dom: PreviewOverlayDom,
  state: PreviewOverlayState,
  input: PreviewOverlayInput | null,
  ensureGeometry: () => MeasuredGeometry | null,
  allowAutoScroll: boolean
): void {
  if (!input || !input.showOverlay || !input.tree || !dom.stageEl.isConnected) {
    clearPreviewOverlay(dom, state);
    return;
  }
  const geom = ensureGeometry();
  if (!geom) return;

  const isSelection = input.selAnchor !== input.selHead;
  dom.stageEl.classList.toggle("is-focused", input.hasFocus);
  dom.stageEl.classList.toggle("has-selection", isSelection);

  if (isSelection) {
    hideCaret(dom, state);
    const selFrom = Math.min(input.selAnchor, input.selHead);
    const selTo = Math.max(input.selAnchor, input.selHead);
    const runs = collectStrictSourceSelectionRuns(input.tree, selFrom, selTo);
    const overlay = computeSelectionOverlay(runs, input.stops, selFrom, selTo, geom);
    if (!overlay) {
      clearSelectionRects(dom, state);
      return;
    }
    syncRectPool(dom.selectionLayerEl, state.selRectEls, "sl-preview-sel-rect", overlay.rects);
    if (allowAutoScroll) {
      const scrollX = input.selHead >= input.selAnchor ? overlay.endAnchor.x : overlay.startAnchor.x;
      scrollPreviewXIntoView(dom.viewportEl, scrollX, scrollX);
    }
    return;
  }

  clearSelectionRects(dom, state);
  if (!input.hasFocus) {
    hideCaret(dom, state);
    return;
  }
  const resolved = resolveSourcePreviewCaret(input.tree, input.stops, input.selHead, input.tokenCaretMode);
  if (!resolved) {
    hideCaret(dom, state);
    return;
  }

  const rect = computeCaretRect(resolved.stop, geom);
  dom.caretEl.style.setProperty("--sl-caret-x", `${rect.left}px`);
  dom.caretEl.style.setProperty("--sl-caret-y", `${rect.top}px`);
  dom.caretEl.style.setProperty("--sl-caret-h", `${rect.height}px`);
  dom.caretEl.style.setProperty("--sl-caret-w", `${rect.width}px`);
  dom.caretEl.classList.add("is-positioned");
  dom.caretEl.classList.toggle("is-approx", resolved.approx);

  const caretKey = `${rect.left.toFixed(1)}:${rect.top.toFixed(1)}:${rect.height.toFixed(1)}:${resolved.approx ? 1 : 0}`;
  if (caretKey !== state.lastCaretKey) {
    state.lastCaretKey = caretKey;
    dom.caretEl.classList.remove("sl-caret-blink");
    void dom.caretEl.offsetWidth;
    dom.caretEl.classList.add("sl-caret-blink");
  }
  if (allowAutoScroll) scrollPreviewXIntoView(dom.viewportEl, rect.left, rect.left + rect.width);
}

/** Renders unannotated fallback TeX (or an inline error span) into `dom.contentEl`. */
export function renderPreviewFallbackDom(
  dom: PreviewStageDom,
  tex: string,
  display: boolean,
  mathJax: Pick<VisualRenderMathJaxDeps, "renderTexToElement" | "flushFinishRenderMath">,
  isCurrent: () => boolean,
  onLayoutChanged?: () => void
): void {
  dom.contentEl.replaceChildren();
  const res = mathJax.renderTexToElement(dom.contentEl, tex, display);
  if (!res.ok) {
    dom.contentEl.createSpan({ cls: "struct-latex-inline-preview-error", text: res.error ?? "" });
  } else if (!res.cached) {
    void mathJax
      .flushFinishRenderMath()
      .then(() => {
        if (isCurrent() && dom.stageEl.isConnected) onLayoutChanged?.();
      })
      .catch(() => {});
  }
}
