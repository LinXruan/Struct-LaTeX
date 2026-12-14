import { EditorView } from "@codemirror/view";
import { CaretStop } from "../../visual/caretModel";
import {
  resolveObjectSelectionAtOffset,
  resolveVisualSelectAll,
} from "../../visual/selectionCommands";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import { collectSelectedVisualRuns } from "../../visual/selectionOps";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { ActiveDragSession, bindHandlePointerStart, startDragSession } from "./dragSession";
import { CaretRect, hitTestCaretStop, MeasuredGeometry } from "./geometryMap";
import {
  ActionPillAnchor,
  computeHandleLayerOffset,
  computeOverlayViewportAnchor,
  computeSelectionOverlay,
  HandleAnchor,
  SelectionOverlayGeometry,
} from "./selectionGeometry";
import { attachTouchGesture, TouchGestureHandle } from "./touchGesture";

export interface OverlayHostContext {
  getView: () => EditorView;
  getRegion: () => MathRegion;
  getStops: () => readonly CaretStop[];
  getSelectionRange: () => { anchor: number; head: number; from: number; to: number } | null;
  getParseAmbiguousBars: () => boolean;
  isMobile: () => boolean;
  getScrollContainer?: () => HTMLElement | null;
  ensureGeometry: () => MeasuredGeometry | null;
  focusProxy: () => void;
  markWantsFocus: () => void;
  openContextMenu: (event: MouseEvent, hasSelection: boolean) => void;
  showActionPill: (anchor: ActionPillAnchor, hasSelection: boolean) => void;
  repositionActionPill: (anchor: ActionPillAnchor, hasSelection: boolean) => void;
  hideActionPill: () => void;
  isActionPillVisible: () => boolean;
}

const MOUSE_DRAG_THRESHOLD_PX = 4;
const CARET_HANDLE_DRAG_PX = 5;
const SYNTHETIC_MOUSE_GUARD_MS = 700;
const TOUCH_CONTEXTMENU_GUARD_MS = 900;

function createHandleEl(doc: Document, kind: "caret" | "start" | "end"): HTMLElement {
  const el = doc.createElement("span");
  el.className =
    kind === "caret"
      ? "sl-visual-handle sl-visual-caret-handle"
      : `sl-visual-handle sl-visual-handle-${kind}`;
  el.setAttribute("aria-hidden", "true");
  const pin = doc.createElement("span");
  pin.className = "sl-visual-handle-pin";
  el.appendChild(pin);
  return el;
}

export class VisualSelectionOverlay {
  readonly layerEl: HTMLElement;
  readonly handleHostEl: HTMLElement;
  readonly caretHandleEl: HTMLElement;
  readonly startHandleEl: HTMLElement;
  readonly endHandleEl: HTMLElement;
  private rectEls: HTMLElement[] = [];
  private lastCaretRect: CaretRect | null = null;
  private lastOverlay: SelectionOverlayGeometry | null = null;
  private focused = false;
  private mountedInScroller = false;
  private showCaretHandle = false;
  private showTouchHandles: boolean;
  private pendingPillOnSync = false;
  private dragging = false;
  private lastTouchAt = 0;
  private longPressSeed: { from: number; to: number } | null = null;
  private activeDrag: ActiveDragSession | null = null;
  private readonly touchGesture: TouchGestureHandle;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: OverlayHostContext
  ) {
    this.showTouchHandles = host.isMobile();
    const doc = root.ownerDocument;
    this.layerEl = doc.createElement("span");
    this.layerEl.className = "sl-visual-selection-layer";
    this.layerEl.setAttribute("aria-hidden", "true");

    this.handleHostEl = doc.createElement("div");
    this.handleHostEl.className = "sl-visual-handle-layer";
    this.handleHostEl.setAttribute("aria-hidden", "true");

    this.caretHandleEl = createHandleEl(doc, "caret");
    this.startHandleEl = createHandleEl(doc, "start");
    this.endHandleEl = createHandleEl(doc, "end");
    this.handleHostEl.appendChild(this.caretHandleEl);
    this.handleHostEl.appendChild(this.startHandleEl);
    this.handleHostEl.appendChild(this.endHandleEl);

    this.bindDesktopMouseEvents();
    this.touchGesture = this.createTouchGesture();
    this.bindHandleDrags();
  }

  mountHandles(): void {
    const scroller = this.host.getScrollContainer?.() ?? null;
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

  isHandleNode(node: Node | null): boolean {
    if (!node) return false;
    return (
      this.handleHostEl.contains(node) ||
      this.caretHandleEl.contains(node) ||
      this.startHandleEl.contains(node) ||
      this.endHandleEl.contains(node)
    );
  }

  hideTransientUi(): void {
    this.showCaretHandle = false;
    this.pendingPillOnSync = false;
    this.handleHostEl.classList.remove("is-caret-handle");
    this.host.hideActionPill();
  }

  revealTouchCaretHandle(): void {
    if (!this.host.isMobile() && Date.now() - this.lastTouchAt > 3000) return;
    this.showCaretHandle = true;
    this.mountHandles();
    this.syncHandleClasses(this.lastOverlay !== null);
    if (this.lastCaretRect) {
      const off = this.computeHandleOffset();
      this.caretHandleEl.style.transform = `translate3d(${off.x + this.lastCaretRect.left}px, ${off.y + this.lastCaretRect.top + this.lastCaretRect.height}px, 0)`;
    }
  }

  requestActionPillRefresh(): void {
    if (this.host.isMobile() || this.showTouchHandles || this.host.isActionPillVisible()) {
      this.showTouchHandles = true;
      this.pendingPillOnSync = true;
    }
  }

  syncVisual(caretRect: CaretRect, geom: MeasuredGeometry): void {
    this.lastCaretRect = caretRect;
    this.mountHandles();
    const off = this.computeHandleOffset();
    this.caretHandleEl.style.transform = `translate3d(${off.x + caretRect.left}px, ${off.y + caretRect.top + caretRect.height}px, 0)`;

    const sel = this.host.getSelectionRange();
    if (!sel || sel.to <= sel.from) {
      this.clearSelection();
      this.syncActionPill(false);
      return;
    }

    const runs = collectSelectedVisualRuns(this.getTree(), sel.from, sel.to);
    const overlay = computeSelectionOverlay(runs, this.host.getStops(), sel.from, sel.to, geom);
    if (!overlay) {
      this.clearSelection();
      return;
    }

    this.lastOverlay = overlay;
    this.renderSelectionRects(overlay);
    this.startHandleEl.style.transform = `translate3d(${off.x + overlay.startAnchor.x}px, ${off.y + overlay.startAnchor.y}px, 0)`;
    this.endHandleEl.style.transform = `translate3d(${off.x + overlay.endAnchor.x}px, ${off.y + overlay.endAnchor.y}px, 0)`;
    this.root.classList.add("has-selection");
    this.syncHandleClasses(true);
    this.syncActionPill(true);
  }

  startMouseDrag(
    anchorRel: number,
    startX: number,
    startY: number,
    currentX?: number,
    currentY?: number
  ): void {
    this.stopDrag();
    this.showCaretHandle = false;
    this.showTouchHandles = false;
    this.syncHandleClasses(this.lastOverlay !== null);
    this.host.hideActionPill();

    this.activeDrag = startDragSession({
      win: this.getWindow(),
      mode: "mouse",
      startX,
      startY,
      thresholdPx: MOUSE_DRAG_THRESHOLD_PX,
      initialX: currentX,
      initialY: currentY,
      onMove: (x, y) => this.selectToPoint(anchorRel, x, y),
      onEnd: () => {
        this.activeDrag = null;
        this.host.focusProxy();
      },
    });
  }

  destroy(): void {
    this.touchGesture.destroy();
    this.stopDrag();
    this.host.hideActionPill();
    this.handleHostEl.remove?.();
    this.mountedInScroller = false;
  }

  private syncHandleClasses(hasSelection: boolean): void {
    this.handleHostEl.classList.toggle("is-focused", this.focused);
    this.handleHostEl.classList.toggle("has-selection", hasSelection);
    this.handleHostEl.classList.toggle("is-caret-handle", !hasSelection && this.showCaretHandle);
    this.handleHostEl.classList.toggle("is-touch-handles", hasSelection && this.showTouchHandles);
  }

  private computeHandleOffset(): HandleAnchor {
    if (!this.mountedInScroller) return { x: 0, y: 0 };
    const scroller = this.host.getScrollContainer?.();
    if (!scroller) return { x: 0, y: 0 };
    const rootRect = this.root.getBoundingClientRect();
    const scrollRect = scroller.getBoundingClientRect();
    return computeHandleLayerOffset(rootRect, {
      left: scrollRect.left,
      top: scrollRect.top,
      clientLeft: scroller.clientLeft || 0,
      clientTop: scroller.clientTop || 0,
      scrollLeft: scroller.scrollLeft || 0,
      scrollTop: scroller.scrollTop || 0,
    });
  }

  private getWindow(): Window {
    return this.root.ownerDocument.defaultView ?? window;
  }

  private getTree() {
    return analyzeMathRegion(this.host.getView().state, this.host.getRegion(), {
      parseAmbiguousBars: this.host.getParseAmbiguousBars(),
    }).tree;
  }

  private stopDrag(): void {
    this.activeDrag?.stop();
    this.activeDrag = null;
    this.dragging = false;
    this.longPressSeed = null;
  }

  private clearSelection(): void {
    this.lastOverlay = null;
    this.root.classList.remove("has-selection");
    this.syncHandleClasses(false);
    if (this.rectEls.length > 0) {
      this.layerEl.replaceChildren();
      this.rectEls = [];
    }
  }

  private renderSelectionRects(overlay: SelectionOverlayGeometry): void {
    const doc = this.root.ownerDocument;
    while (this.rectEls.length < overlay.rects.length) {
      const el = doc.createElement("span");
      el.className = "sl-visual-sel-rect";
      this.layerEl.appendChild(el);
      this.rectEls.push(el);
    }
    while (this.rectEls.length > overlay.rects.length) this.rectEls.pop()?.remove();
    for (let i = 0; i < overlay.rects.length; i++) {
      const r = overlay.rects[i];
      const el = this.rectEls[i];
      el.style.transform = `translate3d(${r.left}px, ${r.top}px, 0)`;
      el.style.width = `${r.width}px`;
      el.style.height = `${r.height}px`;
    }
  }

  private openPill(hasSelection: boolean): void {
    if (!this.root.isConnected) return;
    const anchor = computeOverlayViewportAnchor(
      this.root.getBoundingClientRect(),
      this.lastOverlay,
      this.lastCaretRect,
      hasSelection
    );
    this.host.showActionPill(anchor, hasSelection);
  }

  private syncActionPill(hasSelection: boolean): void {
    if (this.dragging || !this.root.isConnected) return;
    if (this.pendingPillOnSync) {
      this.pendingPillOnSync = false;
      this.openPill(hasSelection);
    } else if (this.host.isActionPillVisible()) {
      const anchor = computeOverlayViewportAnchor(
        this.root.getBoundingClientRect(),
        this.lastOverlay,
        this.lastCaretRect,
        hasSelection
      );
      this.host.repositionActionPill(anchor, hasSelection);
    }
  }

  private dispatchSelection(anchorRel: number, headRel = anchorRel): void {
    const from = this.host.getRegion().contentFrom;
    this.host.getView().dispatch({
      selection:
        anchorRel === headRel
          ? { anchor: from + anchorRel }
          : { anchor: from + anchorRel, head: from + headRel },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  private hitStopOffset(x: number, y: number): number | null {
    const geom = this.host.ensureGeometry();
    const stops = this.host.getStops();
    if (!geom || stops.length === 0) return null;
    const idx = hitTestCaretStop(stops, geom, this.root.getBoundingClientRect(), x, y);
    return idx >= 0 ? stops[idx].offset : null;
  }

  private selectNormalized(anchorRel: number, headRel: number): void {
    if (headRel === anchorRel) {
      this.dispatchSelection(anchorRel);
      return;
    }
    const norm = resolveStructuralSelection(this.getTree(), anchorRel, headRel);
    this.dispatchSelection(norm ? norm.anchor : anchorRel, norm ? norm.head : anchorRel);
  }

  private selectToPoint(anchorRel: number, x: number, y: number): void {
    const hit = this.hitStopOffset(x, y);
    if (hit !== null) this.selectNormalized(anchorRel, hit);
  }

  private selectObjectAtPoint(
    x: number,
    y: number,
    fromTouch: boolean,
    openPill: boolean
  ): { from: number; to: number } | null {
    const region = this.host.getRegion();
    if (region.contentFrom === region.contentTo) return null;
    const hit = this.hitStopOffset(x, y);
    if (hit === null) return null;
    const objSel = resolveObjectSelectionAtOffset(this.getTree(), hit);
    if (!objSel) return null;
    this.showCaretHandle = false;
    this.showTouchHandles = fromTouch || this.host.isMobile();
    this.pendingPillOnSync = openPill;
    this.dispatchSelection(objSel.anchor, objSel.head);
    return { from: objSel.from, to: objSel.to };
  }

  private bindDesktopMouseEvents(): void {
    this.root.addEventListener("mousedown", (event) => {
      if (Date.now() - this.lastTouchAt < SYNTHETIC_MOUSE_GUARD_MS) return;
      if (this.isHandleNode(event.target as Node | null) || event.button !== 0) return;

      event.preventDefault();
      event.stopPropagation();
      this.showCaretHandle = false;
      this.showTouchHandles = false;
      this.host.hideActionPill();
      this.host.markWantsFocus();
      this.host.focusProxy();

      const region = this.host.getRegion();
      const curSel = this.host.getSelectionRange();
      if (event.shiftKey) {
        const anchorRel = curSel
          ? curSel.anchor
          : this.host.getView().state.selection.main.head - region.contentFrom;
        this.selectToPoint(anchorRel, event.clientX, event.clientY);
        return;
      }
      if (event.detail >= 3) {
        if (region.contentFrom === region.contentTo) return;
        const hit = this.hitStopOffset(event.clientX, event.clientY) ?? 0;
        const decision = resolveVisualSelectAll(this.getTree(), hit, hit);
        if (decision.kind === "range") this.dispatchSelection(decision.from, decision.to);
        return;
      }
      if (event.detail === 2) {
        this.selectObjectAtPoint(event.clientX, event.clientY, false, false);
        return;
      }
      const hit = this.hitStopOffset(event.clientX, event.clientY);
      if (hit !== null) {
        this.dispatchSelection(hit);
        this.startMouseDrag(hit, event.clientX, event.clientY);
      }
    });

    this.root.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (Date.now() - this.lastTouchAt < TOUCH_CONTEXTMENU_GUARD_MS) return;
      const curSel = this.host.getSelectionRange();
      const hasSel = curSel !== null && curSel.to > curSel.from;
      if (!hasSel) {
        const hit = this.hitStopOffset(event.clientX, event.clientY);
        if (hit !== null) this.dispatchSelection(hit);
      }
      this.host.markWantsFocus();
      this.host.focusProxy();
      this.host.openContextMenu(event, hasSel);
    });
  }

  private createTouchGesture(): TouchGestureHandle {
    return attachTouchGesture({
      root: this.root,
      isIgnoredTarget: (target) => this.isHandleNode(target),
      onTouchActivity: () => {
        this.lastTouchAt = Date.now();
      },
      onTap: (x, y) => {
        const curSel = this.host.getSelectionRange();
        this.host.markWantsFocus();
        this.host.hideActionPill();
        this.showCaretHandle = true;
        const hit = this.hitStopOffset(x, y);
        if (hit !== null) {
          this.dispatchSelection(hit);
        } else if (curSel && curSel.to > curSel.from) {
          this.dispatchSelection(curSel.head);
        }
        this.mountHandles();
        this.syncHandleClasses(false);
        this.host.focusProxy();
      },
      onDoubleTap: (x, y) => {
        this.host.markWantsFocus();
        if (!this.selectObjectAtPoint(x, y, true, true)) return false;
        this.host.focusProxy();
        return true;
      },
      onLongPressStart: (x, y) => {
        this.stopDrag();
        this.host.markWantsFocus();
        this.host.focusProxy();
        try {
          this.getWindow().navigator?.vibrate?.(10);
        } catch {
          // Ignore unsupported vibration
        }
        this.host.hideActionPill();

        const seed = this.selectObjectAtPoint(x, y, true, false);
        if (!seed) {
          this.showCaretHandle = true;
          this.syncHandleClasses(false);
          this.openPill(false);
          return false;
        }
        this.dragging = true;
        this.longPressSeed = seed;
        return true;
      },
      onLongPressMove: (x, y) => {
        const seed = this.longPressSeed;
        if (!seed) return;
        const hit = this.hitStopOffset(x, y);
        if (hit === null) return;
        if (hit >= seed.from && hit <= seed.to) this.dispatchSelection(seed.from, seed.to);
        else if (hit < seed.from) this.selectNormalized(seed.to, hit);
        else this.selectNormalized(seed.from, hit);
      },
      onLongPressEnd: () => {
        this.dragging = false;
        this.longPressSeed = null;
        const sel = this.host.getSelectionRange();
        if (sel && sel.to > sel.from) this.openPill(true);
        this.host.focusProxy();
      },
    });
  }

  private bindHandleDrags(): void {
    const getLastTouch = () => this.lastTouchAt;
    const markTouch = () => {
      this.lastTouchAt = Date.now();
    };

    bindHandlePointerStart(
      this.caretHandleEl,
      getLastTouch,
      markTouch,
      SYNTHETIC_MOUSE_GUARD_MS,
      (event, startX, startY, mode) => {
        event.preventDefault();
        event.stopPropagation();
        this.stopDrag();
        this.dragging = true;
        this.showCaretHandle = true;
        const rr = this.root.getBoundingClientRect();
        const c = this.lastCaretRect;
        const dx = c ? startX - (rr.left + c.left) : 0;
        const dy = c ? startY - (rr.top + c.top + c.height / 2) : 0;

        this.activeDrag = startDragSession({
          win: this.getWindow(),
          mode,
          startX,
          startY,
          thresholdPx: CARET_HANDLE_DRAG_PX,
          onMove: (x, y, isFirst) => {
            if (isFirst) this.host.hideActionPill();
            const hit = this.hitStopOffset(x - dx, y - dy);
            if (hit !== null) this.dispatchSelection(hit);
          },
          onEnd: (didMove) => {
            this.activeDrag = null;
            this.dragging = false;
            if (!didMove) {
              if (this.host.isActionPillVisible()) this.host.hideActionPill();
              else this.openPill(false);
            }
            this.host.focusProxy();
          },
        });
      }
    );

    const bindEdge = (handleEl: HTMLElement, side: "start" | "end"): void => {
      bindHandlePointerStart(
        handleEl,
        getLastTouch,
        markTouch,
        SYNTHETIC_MOUSE_GUARD_MS,
        (event, startX, startY, mode) => {
          event.preventDefault();
          event.stopPropagation();
          const curSel = this.host.getSelectionRange();
          if (!curSel) return;
          this.stopDrag();
          this.dragging = true;
          this.showTouchHandles = true;
          this.host.hideActionPill();

          const fixedAnchor = side === "start" ? curSel.to : curSel.from;
          const rr = this.root.getBoundingClientRect();
          const ov = this.lastOverlay;
          const pt = ov ? (side === "start" ? ov.startAnchor : ov.endAnchor) : null;
          const row = ov ? (side === "start" ? ov.rects[0] : ov.rects[ov.rects.length - 1]) : null;
          const dx = pt ? startX - (rr.left + pt.x) : 0;
          const dy = row ? startY - (rr.top + row.top + row.height / 2) : 0;

          this.activeDrag = startDragSession({
            win: this.getWindow(),
            mode,
            startX,
            startY,
            thresholdPx: 0,
            onMove: (x, y) => this.selectToPoint(fixedAnchor, x - dx, y - dy),
            onEnd: () => {
              this.activeDrag = null;
              this.dragging = false;
              const sel = this.host.getSelectionRange();
              if (sel && sel.to > sel.from) this.openPill(true);
              this.host.focusProxy();
            },
          });
        }
      );
    };

    bindEdge(this.startHandleEl, "start");
    bindEdge(this.endHandleEl, "end");
  }
}
