import { CaretRect, Scale2D } from "./geometryMap";
import {
  computeHandleLayerOffset,
  HandleAnchor,
  SelectionOverlayGeometry,
  SelectionVisualRect,
} from "./selectionGeometry";

export function syncRectPool(
  layer: HTMLElement,
  pool: HTMLElement[],
  className: string,
  rects: readonly SelectionVisualRect[]
): void {
  while (pool.length < rects.length) {
    pool.push(layer.createSpan({ cls: className }));
  }
  while (pool.length > rects.length) {
    pool.pop()?.remove();
  }
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    const el = pool[i];
    el.style.transform = `translate3d(${r.left}px, ${r.top}px, 0)`;
    el.style.width = `${r.width}px`;
    el.style.height = `${r.height}px`;
  }
}

function createHandleEl(host: HTMLElement, kind: "caret" | "start" | "end"): HTMLElement {
  const el = host.createSpan({
    cls:
      kind === "caret"
        ? "sl-visual-handle sl-visual-caret-handle"
        : `sl-visual-handle sl-visual-handle-${kind}`,
    attr: { "aria-hidden": "true" },
  });
  el.createSpan({ cls: "sl-visual-handle-pin" });
  return el;
}

/**
 * Owns the DOM layers for visual math selection highlight rectangles and top-level
 * scroller-mounted teardrop handles (caret, start, end), keeping coordinate mapping
 * and CSS state classes synchronized cleanly.
 */
export class VisualSelectionRenderer {
  readonly frameLayerEl: HTMLElement;
  readonly layerEl: HTMLElement;
  readonly handleHostEl: HTMLElement;
  readonly caretHandleEl: HTMLElement;
  readonly startHandleEl: HTMLElement;
  readonly endHandleEl: HTMLElement;

  private frameRectEls: HTMLElement[] = [];
  private rectEls: HTMLElement[] = [];
  private focused = false;
  private mountedInScroller = false;
  private showCaretHandle = false;
  private showTouchHandles: boolean;

  constructor(
    private readonly root: HTMLElement,
    private readonly getScrollContainer: () => HTMLElement | null,
    initialTouchHandles: boolean
  ) {
    this.showTouchHandles = initialTouchHandles;

    this.frameLayerEl = createSpan({
      cls: "sl-visual-frame-layer",
      attr: { "aria-hidden": "true" },
    });

    this.layerEl = createSpan({
      cls: "sl-visual-selection-layer",
      attr: { "aria-hidden": "true" },
    });

    this.handleHostEl = createDiv({
      cls: "sl-visual-handle-layer",
      attr: { "aria-hidden": "true" },
    });

    this.caretHandleEl = createHandleEl(this.handleHostEl, "caret");
    this.startHandleEl = createHandleEl(this.handleHostEl, "start");
    this.endHandleEl = createHandleEl(this.handleHostEl, "end");
  }

  mountHandles(): void {
    const scroller = this.getScrollContainer();
    const useScroller = Boolean(scroller && scroller.isConnected !== false);
    const targetParent = useScroller && scroller ? scroller : this.root;
    if (this.handleHostEl.parentNode !== targetParent) {
      targetParent.appendChild(this.handleHostEl);
    }
    this.mountedInScroller = useScroller;
  }

  setFocused(focused: boolean): void {
    this.focused = focused;
    this.handleHostEl.classList.toggle("is-focused", focused);
  }

  setCaretHandleVisible(visible: boolean): void {
    this.showCaretHandle = visible;
    if (!visible) {
      this.handleHostEl.classList.remove("is-caret-handle");
    }
  }

  setTouchHandlesVisible(visible: boolean): void {
    this.showTouchHandles = visible;
    if (!visible) {
      this.handleHostEl.classList.remove("is-touch-handles");
    }
  }

  hasTouchHandlesVisible(): boolean {
    return this.showTouchHandles;
  }

  isHandleNode(node: Node | null): boolean {
    if (!node) return false;
    return (
      this.handleHostEl.contains(node) ||
      this.caretHandleEl.contains(node) ||
      this.startHandleEl.contains(node) ||
      this.endHandleEl.contains(node)
    );
  }

  syncClasses(hasSelection: boolean): void {
    this.handleHostEl.classList.toggle("is-focused", this.focused);
    this.handleHostEl.classList.toggle("has-selection", hasSelection);
    this.handleHostEl.classList.toggle("is-caret-handle", !hasSelection && this.showCaretHandle);
    this.handleHostEl.classList.toggle("is-touch-handles", hasSelection && this.showTouchHandles);
  }

  positionCaretHandle(caretRect: CaretRect, scale?: Scale2D): void {
    const off = this.computeHandleOffset(scale);
    this.caretHandleEl.style.transform = `translate3d(${off.x + caretRect.left}px, ${off.y + caretRect.top + caretRect.height}px, 0)`;
  }

  renderInlineFrame(rects: readonly SelectionVisualRect[]): void {
    syncRectPool(
      this.frameLayerEl,
      this.frameRectEls,
      "sl-visual-frame-rect",
      rects
    );
  }

  renderSelection(overlay: SelectionOverlayGeometry, scale?: Scale2D): void {
    syncRectPool(
      this.layerEl,
      this.rectEls,
      "sl-visual-sel-rect",
      overlay.rects
    );

    const off = this.computeHandleOffset(scale);
    this.startHandleEl.style.transform = `translate3d(${off.x + overlay.startAnchor.x}px, ${off.y + overlay.startAnchor.y}px, 0)`;
    this.endHandleEl.style.transform = `translate3d(${off.x + overlay.endAnchor.x}px, ${off.y + overlay.endAnchor.y}px, 0)`;
    this.root.classList.add("has-selection");
    this.syncClasses(true);
  }

  clearSelection(): void {
    this.root.classList.remove("has-selection");
    this.syncClasses(false);
    if (this.rectEls.length > 0) {
      this.layerEl.replaceChildren();
      this.rectEls = [];
    }
  }

  getOriginRect(): DOMRect {
    return this.layerEl.getBoundingClientRect();
  }

  destroy(): void {
    this.handleHostEl.remove?.();
    this.mountedInScroller = false;
  }

  private computeHandleOffset(scale?: Scale2D): HandleAnchor {
    if (!this.mountedInScroller) return { x: 0, y: 0 };
    const scroller = this.getScrollContainer();
    if (!scroller) return { x: 0, y: 0 };
    const originRect = this.getOriginRect();
    const scrollRect = scroller.getBoundingClientRect();
    return computeHandleLayerOffset(
      originRect,
      {
        left: scrollRect.left,
        top: scrollRect.top,
        clientLeft: scroller.clientLeft || 0,
        clientTop: scroller.clientTop || 0,
        scrollLeft: scroller.scrollLeft || 0,
        scrollTop: scroller.scrollTop || 0,
      },
      scale
    );
  }
}
