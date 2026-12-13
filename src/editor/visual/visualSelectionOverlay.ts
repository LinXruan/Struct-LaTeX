import { EditorView } from "@codemirror/view";
import { CaretStop } from "../../visual/caretModel";
import {
  resolveObjectSelectionAtOffset,
  resolveStructuralSelection,
  resolveVisualSelectAll,
} from "../../visual/selectionModel";
import { collectSelectedVisualRuns } from "../../visual/selectionOps";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { CaretRect, hitTestCaretStop, MeasuredGeometry } from "./geometryMap";
import {
  ActionPillAnchor,
  computeSelectionOverlay,
  SelectionOverlayGeometry,
} from "./selectionGeometry";

export interface OverlayHostContext {
  getView: () => EditorView;
  getRegion: () => MathRegion;
  getStops: () => readonly CaretStop[];
  getSelectionRange: () => { anchor: number; head: number; from: number; to: number } | null;
  getParseAmbiguousBars: () => boolean;
  isMobile: () => boolean;
  ensureGeometry: () => MeasuredGeometry | null;
  focusProxy: () => void;
  markWantsFocus: () => void;
  openContextMenu: (event: MouseEvent, hasSelection: boolean) => void;
  showActionPill: (anchor: ActionPillAnchor, hasSelection: boolean) => void;
  repositionActionPill: (anchor: ActionPillAnchor, hasSelection: boolean) => void;
  hideActionPill: () => void;
  isActionPillVisible: () => boolean;
}

const DRAG_THRESHOLD_PX = 4;
const TOUCH_MOVE_CANCEL_PX = 8;
const CARET_HANDLE_DRAG_PX = 5;
const LONG_PRESS_MS = 400;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DIST_PX = 24;
const CARET_LONG_PRESS_RADIUS_PX = 24;
const SYNTHETIC_MOUSE_GUARD_MS = 700;
const TOUCH_CONTEXTMENU_GUARD_MS = 900;
const HANDLE_TOUCH_Y_OFFSET_PX = 20;

export class VisualSelectionOverlay {
  readonly layerEl: HTMLElement;
  readonly caretHandleEl: HTMLElement;
  readonly startHandleEl: HTMLElement;
  readonly endHandleEl: HTMLElement;
  private rectEls: HTMLElement[] = [];
  private lastCaretRect: CaretRect | null = null;
  private lastOverlay: SelectionOverlayGeometry | null = null;
  private showCaretHandle = false;
  private showTouchHandles: boolean;
  private pendingPillOnSync = false;
  private draggingHandle = false;
  private lastTouchAt = 0;
  private lastTapAt = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  private longPressTimer: number | null = null;
  private activeWindowCleanup: (() => void) | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: OverlayHostContext
  ) {
    this.showTouchHandles = host.isMobile();
    const doc = root.ownerDocument;
    this.layerEl = doc.createElement("span");
    this.layerEl.className = "sl-visual-selection-layer";
    this.layerEl.setAttribute("aria-hidden", "true");

    this.caretHandleEl = this.createHandleEl(doc, "caret");
    this.startHandleEl = this.createHandleEl(doc, "start");
    this.endHandleEl = this.createHandleEl(doc, "end");
    this.bindPointerEvents();
  }

  private createHandleEl(doc: Document, kind: "caret" | "start" | "end"): HTMLElement {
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

  isHandleNode(node: Node | null): boolean {
    if (!node) return false;
    return (
      this.caretHandleEl.contains(node) ||
      this.startHandleEl.contains(node) ||
      this.endHandleEl.contains(node)
    );
  }

  /**
   * Hides transient mobile handles and floating action pill when typing, scrolling, or blurring.
   */
  hideTransientUi(): void {
    this.showCaretHandle = false;
    this.pendingPillOnSync = false;
    this.root.classList.remove("is-caret-handle");
    this.host.hideActionPill();
  }

  /**
   * Called when touch enters an active formula via tap or when mobile Select All fires.
   */
  revealTouchCaretHandle(): void {
    if (!this.host.isMobile() && Date.now() - this.lastTouchAt > 3000) return;
    this.showCaretHandle = true;
    this.root.classList.add("is-caret-handle");
  }

  /**
   * Requests the mobile floating action pill to refresh/open after the next selection sync.
   */
  requestActionPillRefresh(): void {
    if (this.host.isMobile() || this.showTouchHandles || this.host.isActionPillVisible()) {
      this.showTouchHandles = true;
      this.pendingPillOnSync = true;
    }
  }

  /**
   * Re-renders selection highlights and custom handles (zero MathJax re-render).
   */
  syncVisual(caretRect: CaretRect, geom: MeasuredGeometry): void {
    this.lastCaretRect = caretRect;
    this.caretHandleEl.style.transform = `translate3d(${caretRect.left}px, ${caretRect.top + caretRect.height}px, 0)`;

    const sel = this.host.getSelectionRange();
    if (!sel || sel.to <= sel.from) {
      this.lastOverlay = null;
      this.clearSelectionDom();
      this.root.classList.toggle("is-caret-handle", this.showCaretHandle);
      if (this.pendingPillOnSync) {
        this.pendingPillOnSync = false;
        this.openPillAtCurrentAnchor(false);
      } else if (this.host.isActionPillVisible() && !this.draggingHandle) {
        const anchor = this.computeViewportAnchor(false);
        if (anchor) this.host.repositionActionPill(anchor, false);
      }
      return;
    }

    const view = this.host.getView();
    const region = this.host.getRegion();
    const tree = analyzeMathRegion(view.state, region, {
      parseAmbiguousBars: this.host.getParseAmbiguousBars(),
    }).tree;

    const runs = collectSelectedVisualRuns(tree, sel.from, sel.to);
    const overlay = computeSelectionOverlay(runs, this.host.getStops(), sel.from, sel.to, geom);
    if (!overlay) {
      this.lastOverlay = null;
      this.clearSelectionDom();
      this.root.classList.toggle("is-caret-handle", this.showCaretHandle);
      return;
    }

    this.lastOverlay = overlay;
    this.renderSelectionRects(overlay);
    this.positionSelectionHandles(overlay);
    this.root.classList.add("has-selection");
    this.root.classList.remove("is-caret-handle");
    this.root.classList.toggle("is-touch-handles", this.showTouchHandles);

    if (this.pendingPillOnSync && !this.draggingHandle) {
      this.pendingPillOnSync = false;
      this.openPillAtCurrentAnchor(true);
    } else if (this.host.isActionPillVisible() && !this.draggingHandle) {
      const anchor = this.computeViewportAnchor(true);
      if (anchor) this.host.repositionActionPill(anchor, true);
    }
  }

  /**
   * Starts a mouse drag selection from `anchorRelOffset` (both for direct drag on an active
   * widget and seamless drag continuation from an inactive rendered formula).
   */
  startMouseDrag(
    anchorRelOffset: number,
    startX: number,
    startY: number,
    currentX?: number,
    currentY?: number
  ): void {
    this.stopActiveWindowDrag();
    this.showCaretHandle = false;
    this.showTouchHandles = false;
    this.root.classList.remove("is-caret-handle", "is-touch-handles");
    this.host.hideActionPill();

    const win = this.root.ownerDocument.defaultView ?? window;
    let dragging = false;

    const updateDrag = (clientX: number, clientY: number): void => {
      if (!dragging) {
        if (Math.hypot(clientX - startX, clientY - startY) < DRAG_THRESHOLD_PX) return;
        dragging = true;
      }
      this.dispatchNormalizedSelectionToPoint(anchorRelOffset, clientX, clientY);
    };

    if (currentX !== undefined && currentY !== undefined) {
      updateDrag(currentX, currentY);
    }

    const onMove = (ev: MouseEvent): void => {
      if ((ev.buttons & 1) === 0) {
        this.stopActiveWindowDrag();
        return;
      }
      updateDrag(ev.clientX, ev.clientY);
    };

    const onUp = (): void => {
      this.stopActiveWindowDrag();
      this.host.focusProxy();
    };

    win.addEventListener("mousemove", onMove, true);
    win.addEventListener("mouseup", onUp, true);
    this.activeWindowCleanup = () => {
      win.removeEventListener("mousemove", onMove, true);
      win.removeEventListener("mouseup", onUp, true);
    };
  }

  destroy(): void {
    this.cancelLongPress();
    this.stopActiveWindowDrag();
    this.host.hideActionPill();
  }

  private clearSelectionDom(): void {
    this.root.classList.remove("has-selection", "is-touch-handles");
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
    while (this.rectEls.length > overlay.rects.length) {
      this.rectEls.pop()?.remove();
    }
    for (let i = 0; i < overlay.rects.length; i++) {
      const r = overlay.rects[i];
      const el = this.rectEls[i];
      el.style.transform = `translate3d(${r.left}px, ${r.top}px, 0)`;
      el.style.width = `${r.width}px`;
      el.style.height = `${r.height}px`;
    }
  }

  private positionSelectionHandles(overlay: SelectionOverlayGeometry): void {
    const s = overlay.startCaret;
    const e = overlay.endCaret;
    this.startHandleEl.style.transform = `translate3d(${s.left}px, ${s.top + s.height}px, 0)`;
    this.endHandleEl.style.transform = `translate3d(${e.left}px, ${e.top + e.height}px, 0)`;
  }

  private computeViewportAnchor(hasSelection: boolean): ActionPillAnchor | null {
    if (!this.root.isConnected) return null;
    const rootRect = this.root.getBoundingClientRect();
    if (hasSelection && this.lastOverlay) {
      const b = this.lastOverlay.bounds;
      return {
        left: rootRect.left + b.left,
        right: rootRect.left + b.left + b.width,
        top: rootRect.top + b.top,
        bottom: rootRect.top + b.top + b.height,
      };
    }
    if (this.lastCaretRect) {
      const c = this.lastCaretRect;
      return {
        left: rootRect.left + c.left - 8,
        right: rootRect.left + c.left + 8,
        top: rootRect.top + c.top,
        bottom: rootRect.top + c.top + c.height,
      };
    }
    return {
      left: rootRect.left,
      right: rootRect.right,
      top: rootRect.top,
      bottom: rootRect.bottom,
    };
  }

  private openPillAtCurrentAnchor(hasSelection: boolean): void {
    const anchor = this.computeViewportAnchor(hasSelection);
    if (anchor) this.host.showActionPill(anchor, hasSelection);
  }

  private isNearCurrentCaret(clientX: number, clientY: number): boolean {
    if (!this.lastCaretRect || !this.root.isConnected) return false;
    const rootRect = this.root.getBoundingClientRect();
    const cx = rootRect.left + this.lastCaretRect.left;
    const top = rootRect.top + this.lastCaretRect.top;
    const bottom = top + this.lastCaretRect.height;
    const dx = Math.abs(clientX - cx);
    const dy = clientY < top ? top - clientY : clientY > bottom ? clientY - bottom : 0;
    return Math.hypot(dx, dy) <= CARET_LONG_PRESS_RADIUS_PX;
  }

  private isInsideCurrentSelection(clientX: number, clientY: number): boolean {
    if (!this.lastOverlay || !this.root.isConnected) return false;
    const rootRect = this.root.getBoundingClientRect();
    const b = this.lastOverlay.bounds;
    const pad = 6;
    return (
      clientX >= rootRect.left + b.left - pad &&
      clientX <= rootRect.left + b.left + b.width + pad &&
      clientY >= rootRect.top + b.top - pad &&
      clientY <= rootRect.top + b.top + b.height + pad
    );
  }

  private dispatchCursorOffset(relOffset: number): void {
    const view = this.host.getView();
    const region = this.host.getRegion();
    view.dispatch({
      selection: { anchor: region.contentFrom + relOffset },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  private dispatchRange(anchorRel: number, headRel: number): void {
    const view = this.host.getView();
    const region = this.host.getRegion();
    view.dispatch({
      selection: {
        anchor: region.contentFrom + anchorRel,
        head: region.contentFrom + headRel,
      },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  private hitStopOffset(clientX: number, clientY: number): number | null {
    const geom = this.host.ensureGeometry();
    const stops = this.host.getStops();
    if (!geom || stops.length === 0) return null;
    const idx = hitTestCaretStop(stops, geom, this.root.getBoundingClientRect(), clientX, clientY);
    return idx >= 0 ? stops[idx].offset : null;
  }

  private dispatchNormalizedSelectionToPoint(
    anchorRel: number,
    clientX: number,
    clientY: number
  ): void {
    const hitOffset = this.hitStopOffset(clientX, clientY);
    if (hitOffset === null) return;
    if (hitOffset === anchorRel) {
      this.dispatchCursorOffset(anchorRel);
      return;
    }
    const view = this.host.getView();
    const region = this.host.getRegion();
    const tree = analyzeMathRegion(view.state, region, {
      parseAmbiguousBars: this.host.getParseAmbiguousBars(),
    }).tree;
    const norm = resolveStructuralSelection(tree, anchorRel, hitOffset);
    if (norm) {
      this.dispatchRange(norm.anchor, norm.head);
    } else {
      this.dispatchCursorOffset(anchorRel);
    }
  }

  private selectObjectAtPoint(clientX: number, clientY: number, fromTouch: boolean): boolean {
    const hitOffset = this.hitStopOffset(clientX, clientY);
    if (hitOffset === null) return false;
    const view = this.host.getView();
    const region = this.host.getRegion();
    if (region.contentFrom === region.contentTo) return false;
    const tree = analyzeMathRegion(view.state, region, {
      parseAmbiguousBars: this.host.getParseAmbiguousBars(),
    }).tree;
    const objSel = resolveObjectSelectionAtOffset(tree, hitOffset);
    if (!objSel) return false;
    this.showCaretHandle = false;
    this.showTouchHandles = fromTouch || this.host.isMobile();
    this.pendingPillOnSync = fromTouch;
    this.dispatchRange(objSel.anchor, objSel.head);
    return true;
  }

  private vibrateSubtle(): void {
    const win = this.root.ownerDocument.defaultView ?? window;
    try {
      win.navigator?.vibrate?.(10);
    } catch {
      // Ignore unsupported vibration (e.g. iOS WKWebView)
    }
  }

  private bindPointerEvents(): void {
    this.bindDesktopMouseEvents();
    this.bindTouchEvents();
    this.bindCaretHandleEvents();
    this.bindSelectionHandleEvents(this.startHandleEl, "start");
    this.bindSelectionHandleEvents(this.endHandleEl, "end");
  }

  private bindDesktopMouseEvents(): void {
    this.root.addEventListener("mousedown", (event) => {
      if (Date.now() - this.lastTouchAt < SYNTHETIC_MOUSE_GUARD_MS) return;
      if (this.isHandleNode(event.target as Node | null)) return;
      if (event.button !== 0) return;

      event.preventDefault();
      event.stopPropagation();

      this.showCaretHandle = false;
      this.showTouchHandles = false;
      this.host.hideActionPill();
      this.host.markWantsFocus();
      this.host.focusProxy();

      const view = this.host.getView();
      const region = this.host.getRegion();
      const curSel = this.host.getSelectionRange();

      if (event.shiftKey) {
        const anchorRel = curSel
          ? curSel.anchor
          : view.state.selection.main.head - region.contentFrom;
        this.dispatchNormalizedSelectionToPoint(anchorRel, event.clientX, event.clientY);
        return;
      }

      if (event.detail >= 3) {
        if (region.contentFrom === region.contentTo) return;
        const tree = analyzeMathRegion(view.state, region, {
          parseAmbiguousBars: this.host.getParseAmbiguousBars(),
        }).tree;
        const hit = this.hitStopOffset(event.clientX, event.clientY) ?? 0;
        const decision = resolveVisualSelectAll(tree, hit, hit);
        if (decision.kind === "range") {
          this.dispatchRange(decision.from, decision.to);
        }
        return;
      }

      if (event.detail === 2) {
        this.selectObjectAtPoint(event.clientX, event.clientY, false);
        return;
      }

      const hit = this.hitStopOffset(event.clientX, event.clientY);
      if (hit !== null) {
        this.dispatchCursorOffset(hit);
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
        if (hit !== null) this.dispatchCursorOffset(hit);
      }
      this.host.markWantsFocus();
      this.host.focusProxy();
      this.host.openContextMenu(event, hasSel);
    });
  }

  private bindTouchEvents(): void {
    let startX = 0;
    let startY = 0;
    let startAt = 0;
    let moved = false;
    let longPressed = false;

    this.root.addEventListener(
      "touchstart",
      (event) => {
        this.lastTouchAt = Date.now();
        if (event.touches.length !== 1) {
          this.cancelLongPress();
          return;
        }
        if (this.isHandleNode(event.target as Node | null)) return;

        const touch = event.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        startAt = Date.now();
        moved = false;
        longPressed = false;

        this.cancelLongPress();
        const win = this.root.ownerDocument.defaultView ?? window;
        this.longPressTimer = win.setTimeout(() => {
          this.longPressTimer = null;
          if (moved) return;
          longPressed = true;
          this.host.markWantsFocus();
          this.host.focusProxy();
          this.vibrateSubtle();

          const curSel = this.host.getSelectionRange();
          const hasSel = curSel !== null && curSel.to > curSel.from;
          if (hasSel && this.isInsideCurrentSelection(startX, startY)) {
            this.openPillAtCurrentAnchor(true);
            return;
          }

          const isEmptyFormula =
            this.host.getRegion().contentFrom === this.host.getRegion().contentTo;
          if ((!hasSel && this.isNearCurrentCaret(startX, startY)) || isEmptyFormula) {
            this.showCaretHandle = true;
            this.root.classList.add("is-caret-handle");
            this.openPillAtCurrentAnchor(false);
            return;
          }

          if (!this.selectObjectAtPoint(startX, startY, true)) {
            this.showCaretHandle = true;
            this.root.classList.add("is-caret-handle");
            this.openPillAtCurrentAnchor(false);
          }
        }, LONG_PRESS_MS);
      },
      { passive: true }
    );

    this.root.addEventListener(
      "touchmove",
      (event) => {
        if (event.touches.length !== 1) {
          moved = true;
          this.cancelLongPress();
          return;
        }
        const touch = event.touches[0];
        if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > TOUCH_MOVE_CANCEL_PX) {
          moved = true;
          this.cancelLongPress();
        }
      },
      { passive: true }
    );

    const onTouchEndOrCancel = (isCancel: boolean): void => {
      this.lastTouchAt = Date.now();
      this.cancelLongPress();
      if (isCancel || moved || longPressed || Date.now() - startAt > 350) return;

      const curSel = this.host.getSelectionRange();
      const hasSel = curSel !== null && curSel.to > curSel.from;
      if (hasSel && this.isInsideCurrentSelection(startX, startY)) {
        if (this.host.isActionPillVisible()) {
          this.host.hideActionPill();
        } else {
          this.openPillAtCurrentAnchor(true);
        }
        return;
      }

      const now = Date.now();
      const isDoubleTap =
        now - this.lastTapAt <= DOUBLE_TAP_MS &&
        Math.hypot(startX - this.lastTapX, startY - this.lastTapY) <= DOUBLE_TAP_DIST_PX;
      this.lastTapAt = now;
      this.lastTapX = startX;
      this.lastTapY = startY;

      this.host.markWantsFocus();
      if (isDoubleTap && this.selectObjectAtPoint(startX, startY, true)) {
        this.host.focusProxy();
        return;
      }

      this.host.hideActionPill();
      this.showCaretHandle = true;
      this.root.classList.add("is-caret-handle");
      const hit = this.hitStopOffset(startX, startY);
      if (hit !== null) {
        this.dispatchCursorOffset(hit);
      }
      this.host.focusProxy();
    };

    this.root.addEventListener("touchend", () => onTouchEndOrCancel(false), { passive: true });
    this.root.addEventListener("touchcancel", () => onTouchEndOrCancel(true), { passive: true });
  }

  private bindCaretHandleEvents(): void {
    const startCaretDrag = (event: Event, startX: number, startY: number, isTouch: boolean): void => {
      event.preventDefault();
      event.stopPropagation();
      this.stopActiveWindowDrag();
      this.draggingHandle = true;
      this.showCaretHandle = true;

      const win = this.root.ownerDocument.defaultView ?? window;
      const yLift = isTouch ? HANDLE_TOUCH_Y_OFFSET_PX : 0;
      let dragged = false;

      const move = (clientX: number, clientY: number): void => {
        if (!dragged) {
          if (Math.hypot(clientX - startX, clientY - startY) < CARET_HANDLE_DRAG_PX) return;
          dragged = true;
          this.host.hideActionPill();
        }
        const hit = this.hitStopOffset(clientX, clientY - yLift);
        if (hit !== null) this.dispatchCursorOffset(hit);
      };

      const finish = (): void => {
        this.draggingHandle = false;
        this.stopActiveWindowDrag();
        if (!dragged) {
          if (this.host.isActionPillVisible()) {
            this.host.hideActionPill();
          } else {
            this.openPillAtCurrentAnchor(false);
          }
        }
        this.host.focusProxy();
      };

      if (isTouch) {
        const onMove = (ev: TouchEvent): void => {
          if (ev.touches.length === 0) return;
          ev.preventDefault();
          move(ev.touches[0].clientX, ev.touches[0].clientY);
        };
        win.addEventListener("touchmove", onMove, { capture: true, passive: false });
        win.addEventListener("touchend", finish, true);
        win.addEventListener("touchcancel", finish, true);
        this.activeWindowCleanup = () => {
          win.removeEventListener("touchmove", onMove, true);
          win.removeEventListener("touchend", finish, true);
          win.removeEventListener("touchcancel", finish, true);
        };
      } else {
        const onMove = (ev: MouseEvent): void => move(ev.clientX, ev.clientY);
        win.addEventListener("mousemove", onMove, true);
        win.addEventListener("mouseup", finish, true);
        this.activeWindowCleanup = () => {
          win.removeEventListener("mousemove", onMove, true);
          win.removeEventListener("mouseup", finish, true);
        };
      }
    };

    this.caretHandleEl.addEventListener("touchstart", (ev) => {
      this.lastTouchAt = Date.now();
      if (ev.touches.length > 0) {
        startCaretDrag(ev, ev.touches[0].clientX, ev.touches[0].clientY, true);
      }
    });
    this.caretHandleEl.addEventListener("mousedown", (ev) => {
      if (Date.now() - this.lastTouchAt < SYNTHETIC_MOUSE_GUARD_MS || ev.button !== 0) return;
      startCaretDrag(ev, ev.clientX, ev.clientY, false);
    });
  }

  private bindSelectionHandleEvents(handleEl: HTMLElement, side: "start" | "end"): void {
    const beginHandleDrag = (event: Event, isTouch: boolean): void => {
      event.preventDefault();
      event.stopPropagation();
      const curSel = this.host.getSelectionRange();
      if (!curSel) return;

      this.stopActiveWindowDrag();
      this.draggingHandle = true;
      this.showTouchHandles = true;
      this.host.hideActionPill();

      const fixedAnchor = side === "start" ? curSel.to : curSel.from;
      const win = this.root.ownerDocument.defaultView ?? window;
      const yLift = isTouch ? HANDLE_TOUCH_Y_OFFSET_PX : 0;

      const update = (clientX: number, clientY: number): void => {
        this.dispatchNormalizedSelectionToPoint(fixedAnchor, clientX, clientY - yLift);
      };

      const finish = (): void => {
        this.draggingHandle = false;
        this.stopActiveWindowDrag();
        const sel = this.host.getSelectionRange();
        if (sel && sel.to > sel.from) {
          this.openPillAtCurrentAnchor(true);
        }
        this.host.focusProxy();
      };

      if (isTouch) {
        const onTouchMove = (ev: TouchEvent): void => {
          if (ev.touches.length === 0) return;
          ev.preventDefault();
          update(ev.touches[0].clientX, ev.touches[0].clientY);
        };
        win.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
        win.addEventListener("touchend", finish, true);
        win.addEventListener("touchcancel", finish, true);
        this.activeWindowCleanup = () => {
          win.removeEventListener("touchmove", onTouchMove, true);
          win.removeEventListener("touchend", finish, true);
          win.removeEventListener("touchcancel", finish, true);
        };
      } else {
        const onMouseMove = (ev: MouseEvent): void => update(ev.clientX, ev.clientY);
        win.addEventListener("mousemove", onMouseMove, true);
        win.addEventListener("mouseup", finish, true);
        this.activeWindowCleanup = () => {
          win.removeEventListener("mousemove", onMouseMove, true);
          win.removeEventListener("mouseup", finish, true);
        };
      }
    };

    handleEl.addEventListener("touchstart", (ev) => {
      this.lastTouchAt = Date.now();
      if (ev.touches.length > 0) beginHandleDrag(ev, true);
    });
    handleEl.addEventListener("mousedown", (ev) => {
      if (Date.now() - this.lastTouchAt < SYNTHETIC_MOUSE_GUARD_MS || ev.button !== 0) return;
      beginHandleDrag(ev, false);
    });
  }

  private cancelLongPress(): void {
    if (this.longPressTimer !== null) {
      const win = this.root.ownerDocument.defaultView ?? window;
      win.clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
  }

  private stopActiveWindowDrag(): void {
    if (this.activeWindowCleanup) {
      this.activeWindowCleanup();
      this.activeWindowCleanup = null;
    }
  }
}
