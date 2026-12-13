import { EditorView } from "@codemirror/view";
import { CaretStop } from "../../visual/caretModel";
import {
  isFullFormulaSelection,
  resolveObjectSelectionAtOffset,
  resolveStructuralSelection,
  resolveVisualSelectAll,
} from "../../visual/selectionModel";
import { collectSelectedVisualRuns, extractSelectionLatex } from "../../visual/selectionOps";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { CaretRect, hitTestCaretStop, MeasuredGeometry } from "./geometryMap";
import { computeSelectionOverlay, SelectionOverlayGeometry } from "./selectionGeometry";
import {
  buildProxyMirrorPlan,
  isProxySystemSelectAll,
  ProxyMirrorPlan,
} from "./visualInputBridge";

export interface OverlayHostContext {
  getView: () => EditorView;
  getRegion: () => MathRegion;
  getStops: () => readonly CaretStop[];
  getSelectionRange: () => { anchor: number; head: number; from: number; to: number } | null;
  getParseAmbiguousBars: () => boolean;
  isMobile: () => boolean;
  ensureGeometry: () => MeasuredGeometry | null;
  isComposing: () => boolean;
  focusProxy: () => void;
  markWantsFocus: () => void;
  onSelectAll: () => void;
}

const DRAG_THRESHOLD_PX = 4;
const TOUCH_MOVE_CANCEL_PX = 8;
const LONG_PRESS_MS = 420;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DIST_PX = 24;
const SYNTHETIC_MOUSE_GUARD_MS = 700;
const CARET_HITBOX_WIDTH_PX = 28;
const CARET_HITBOX_MIN_H_PX = 30;
const HANDLE_TOUCH_Y_OFFSET_PX = 18;

export class VisualSelectionOverlay {
  readonly layerEl: HTMLElement;
  readonly startHandleEl: HTMLElement;
  readonly endHandleEl: HTMLElement;
  private rectEls: HTMLElement[] = [];
  private mirrorPlan: ProxyMirrorPlan = buildProxyMirrorPlan(null, false);
  private syncingProxy = false;
  private proxyTouchActive = false;
  private draggingHandle: "start" | "end" | null = null;
  private showTouchHandles: boolean;
  private lastTouchAt = 0;
  private lastTapAt = 0;
  private lastTapX = 0;
  private lastTapY = 0;
  private longPressTimer: number | null = null;
  private suppressNextContextMenu = false;
  private activeWindowCleanup: (() => void) | null = null;
  private readonly onDocSelectionChange: () => void;

  constructor(
    private readonly root: HTMLElement,
    private readonly proxyEl: HTMLTextAreaElement,
    private readonly host: OverlayHostContext
  ) {
    this.showTouchHandles = host.isMobile();
    const doc = root.ownerDocument;
    this.layerEl = doc.createElement("span");
    this.layerEl.className = "sl-visual-selection-layer";
    this.layerEl.setAttribute("aria-hidden", "true");

    this.startHandleEl = this.createHandleEl(doc, "start");
    this.endHandleEl = this.createHandleEl(doc, "end");

    this.onDocSelectionChange = () => {
      if (doc.activeElement === this.proxyEl) {
        this.checkSystemSelectAll();
      }
    };

    this.bindPointerAndMenuEvents();
  }

  private createHandleEl(doc: Document, side: "start" | "end"): HTMLElement {
    const el = doc.createElement("span");
    el.className = `sl-visual-handle sl-visual-handle-${side}`;
    el.setAttribute("aria-hidden", "true");
    const pin = doc.createElement("span");
    pin.className = "sl-visual-handle-pin";
    el.appendChild(pin);
    return el;
  }

  hasSelectionMirror(): boolean {
    return this.mirrorPlan.hasSelection;
  }

  /**
   * Executes `fn` while suppressing OS "Select All" detection (e.g. during programmatic
   * `.focus()` calls where some WebViews briefly fire `selectionchange`).
   */
  runSuppressed(fn: () => void): void {
    const prev = this.syncingProxy;
    this.syncingProxy = true;
    try {
      fn();
    } finally {
      this.syncingProxy = prev;
    }
  }

  /**
   * Re-applies the active proxy mirror (sentinel for caret, mirrored LaTeX for selection)
   * without breaking OS native menu state or Android Backspace compatibility.
   */
  syncProxyMirrorOnly(): void {
    if (this.host.isComposing()) return;
    if (this.draggingHandle) {
      this.applyProxyMirror(buildProxyMirrorPlan(null, false));
      return;
    }
    const sel = this.host.getSelectionRange();
    if (!sel || sel.to <= sel.from) {
      this.applyProxyMirror(buildProxyMirrorPlan(null, false));
      return;
    }
    const view = this.host.getView();
    const region = this.host.getRegion();
    const tree = analyzeMathRegion(view.state, region, {
      parseAmbiguousBars: this.host.getParseAmbiguousBars(),
    }).tree;
    const latex = extractSelectionLatex(tree, sel.from, sel.to);
    this.applyProxyMirror(buildProxyMirrorPlan(latex, isFullFormulaSelection(tree, sel.from, sel.to)));
  }

  /**
   * Resets `proxyEl` back to the bare sentinel immediately after consuming an input/paste/cut.
   */
  resetProxyToSentinel(): void {
    this.applyProxyMirror(buildProxyMirrorPlan(null, false));
  }

  /**
   * Re-renders selection highlights, custom mobile handles, and anchors `proxyEl` for
   * both collapsed caret (mobile long-press Paste/Select All) and selected ranges.
   */
  syncVisualAndProxy(caretRect: CaretRect, geom: MeasuredGeometry): void {
    const sel = this.host.getSelectionRange();
    if (!sel || sel.to <= sel.from) {
      this.clearSelectionDom();
      this.positionProxyForCaret(caretRect);
      if (!this.host.isComposing()) {
        this.applyProxyMirror(buildProxyMirrorPlan(null, false));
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
      this.clearSelectionDom();
      this.positionProxyForCaret(caretRect);
      if (!this.host.isComposing()) {
        this.applyProxyMirror(buildProxyMirrorPlan(null, false));
      }
      return;
    }

    this.renderSelectionRects(overlay);
    this.positionHandles(overlay);
    this.root.classList.add("has-selection");
    this.root.classList.toggle("is-touch-handles", this.showTouchHandles);
    this.positionProxyForSelection(overlay);

    if (!this.host.isComposing()) {
      if (this.draggingHandle) {
        this.applyProxyMirror(buildProxyMirrorPlan(null, false));
      } else {
        const latex = extractSelectionLatex(tree, sel.from, sel.to);
        const full = isFullFormulaSelection(tree, sel.from, sel.to);
        this.applyProxyMirror(buildProxyMirrorPlan(latex, full));
      }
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
    this.showTouchHandles = false;
    this.root.classList.remove("is-touch-handles");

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
    this.root.ownerDocument.removeEventListener("selectionchange", this.onDocSelectionChange);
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

  private positionHandles(overlay: SelectionOverlayGeometry): void {
    const s = overlay.startCaret;
    const e = overlay.endCaret;
    this.startHandleEl.style.transform = `translate3d(${s.left}px, ${s.top + s.height}px, 0)`;
    this.endHandleEl.style.transform = `translate3d(${e.left}px, ${e.top + e.height}px, 0)`;
  }

  private positionProxyForCaret(caret: CaretRect): void {
    const mobile = this.host.isMobile();
    const w = mobile ? CARET_HITBOX_WIDTH_PX : 14;
    const h = mobile ? Math.max(CARET_HITBOX_MIN_H_PX, caret.height) : Math.max(16, caret.height);
    const x = caret.left - w / 2;
    const y = caret.top + (caret.height - h) / 2;
    this.proxyEl.style.setProperty("--sl-proxy-x", `${x}px`);
    this.proxyEl.style.setProperty("--sl-proxy-y", `${y}px`);
    this.proxyEl.style.setProperty("--sl-proxy-w", `${w}px`);
    this.proxyEl.style.setProperty("--sl-proxy-h", `${h}px`);
    this.proxyEl.classList.remove("is-selection-mirror");
  }

  private positionProxyForSelection(overlay: SelectionOverlayGeometry): void {
    const b = overlay.bounds;
    const mobile = this.host.isMobile();
    const w = Math.max(mobile ? CARET_HITBOX_WIDTH_PX : 12, b.width);
    const h = Math.max(mobile ? CARET_HITBOX_MIN_H_PX : 16, b.height);
    const x = b.left + (b.width - w) / 2;
    const y = b.top + (b.height - h) / 2;
    this.proxyEl.style.setProperty("--sl-proxy-x", `${x}px`);
    this.proxyEl.style.setProperty("--sl-proxy-y", `${y}px`);
    this.proxyEl.style.setProperty("--sl-proxy-w", `${w}px`);
    this.proxyEl.style.setProperty("--sl-proxy-h", `${h}px`);
    this.proxyEl.classList.add("is-selection-mirror");
  }

  private applyProxyMirror(plan: ProxyMirrorPlan): void {
    this.mirrorPlan = plan;
    this.syncingProxy = true;
    try {
      if (this.proxyEl.value !== plan.value) {
        this.proxyEl.value = plan.value;
      }
      if (
        this.proxyEl.selectionStart !== plan.selectionStart ||
        this.proxyEl.selectionEnd !== plan.selectionEnd
      ) {
        this.proxyEl.setSelectionRange(plan.selectionStart, plan.selectionEnd);
      }
    } catch {
      // Ignore selection range errors when detached
    } finally {
      this.syncingProxy = false;
    }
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
    const tree = analyzeMathRegion(view.state, region, {
      parseAmbiguousBars: this.host.getParseAmbiguousBars(),
    }).tree;
    const objSel = resolveObjectSelectionAtOffset(tree, hitOffset);
    if (!objSel) return false;
    this.showTouchHandles = fromTouch || this.host.isMobile();
    this.dispatchRange(objSel.anchor, objSel.head);
    return true;
  }

  private checkSystemSelectAll(): void {
    if (this.syncingProxy || this.proxyTouchActive || this.host.isComposing()) return;
    const start = this.proxyEl.selectionStart ?? 0;
    const end = this.proxyEl.selectionEnd ?? 0;
    if (isProxySystemSelectAll(this.mirrorPlan, start, end, this.proxyEl.value.length)) {
      this.showTouchHandles = this.host.isMobile() || Date.now() - this.lastTouchAt < 3000;
      this.host.onSelectAll();
    }
  }

  private bindPointerAndMenuEvents(): void {
    this.bindDesktopMouseEvents();
    this.bindTouchAndLongPressEvents();
    this.bindHandleDragEvents(this.startHandleEl, "start");
    this.bindHandleDragEvents(this.endHandleEl, "end");
    this.proxyEl.addEventListener("select", () => this.checkSystemSelectAll());
    this.root.ownerDocument.addEventListener("selectionchange", this.onDocSelectionChange);
  }

  private bindDesktopMouseEvents(): void {
    this.root.addEventListener("mousedown", (event) => {
      if (Date.now() - this.lastTouchAt < SYNTHETIC_MOUSE_GUARD_MS) return;
      const target = event.target as Node | null;
      if (target && (this.startHandleEl.contains(target) || this.endHandleEl.contains(target))) {
        return;
      }

      if (event.button === 2) {
        if (!this.host.getSelectionRange()) {
          const hit = this.hitStopOffset(event.clientX, event.clientY);
          if (hit !== null) this.dispatchCursorOffset(hit);
        }
        this.host.markWantsFocus();
        this.host.focusProxy();
        return;
      }

      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      this.showTouchHandles = false;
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
  }

  private bindTouchAndLongPressEvents(): void {
    let startX = 0;
    let startY = 0;
    let startAt = 0;
    let moved = false;
    let onProxy = false;
    let longPressed = false;

    this.root.addEventListener(
      "touchstart",
      (event) => {
        this.lastTouchAt = Date.now();
        if (event.touches.length !== 1) {
          this.cancelLongPress();
          return;
        }
        const target = event.target as Node | null;
        if (target && (this.startHandleEl.contains(target) || this.endHandleEl.contains(target))) {
          return;
        }

        const touch = event.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        startAt = Date.now();
        moved = false;
        longPressed = false;
        onProxy = target === this.proxyEl;
        this.proxyTouchActive = onProxy;

        // Touch on proxyEl: never preventDefault so Android/iOS native menu fires cleanly
        if (onProxy) return;

        this.cancelLongPress();
        const win = this.root.ownerDocument.defaultView ?? window;
        this.longPressTimer = win.setTimeout(() => {
          this.longPressTimer = null;
          if (moved) return;
          longPressed = true;
          this.suppressNextContextMenu = true;
          if (this.selectObjectAtPoint(startX, startY, true)) {
            this.host.markWantsFocus();
            this.host.focusProxy();
            try {
              win.navigator?.vibrate?.(10);
            } catch {
              // Ignore unsupported vibration (e.g. iOS WKWebView)
            }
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
      this.proxyTouchActive = false;
      this.cancelLongPress();
      if (isCancel || moved || longPressed) return;

      if (Date.now() - startAt > 350) return;

      if (onProxy) {
        if (!this.host.getSelectionRange()) {
          const hit = this.hitStopOffset(startX, startY);
          const curRel =
            this.host.getView().state.selection.main.head - this.host.getRegion().contentFrom;
          if (hit !== null && hit !== curRel) {
            this.dispatchCursorOffset(hit);
          }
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

      const hit = this.hitStopOffset(startX, startY);
      if (hit !== null) {
        this.dispatchCursorOffset(hit);
      }
      this.host.focusProxy();
    };

    this.root.addEventListener("touchend", () => onTouchEndOrCancel(false), { passive: true });
    this.root.addEventListener("touchcancel", () => onTouchEndOrCancel(true), { passive: true });

    this.root.addEventListener("contextmenu", (event) => {
      if (event.target === this.proxyEl) return;
      if (this.suppressNextContextMenu) {
        event.preventDefault();
        this.suppressNextContextMenu = false;
      }
    });
  }

  private bindHandleDragEvents(handleEl: HTMLElement, side: "start" | "end"): void {
    const beginHandleDrag = (event: Event, isTouch: boolean): void => {
      event.preventDefault();
      event.stopPropagation();
      const curSel = this.host.getSelectionRange();
      if (!curSel) return;

      this.stopActiveWindowDrag();
      this.draggingHandle = side;
      this.showTouchHandles = true;
      this.root.classList.add("is-dragging-handle");
      this.applyProxyMirror(buildProxyMirrorPlan(null, false));

      const fixedAnchor = side === "start" ? curSel.to : curSel.from;
      const win = this.root.ownerDocument.defaultView ?? window;
      const yLift = isTouch ? HANDLE_TOUCH_Y_OFFSET_PX : 0;

      const update = (clientX: number, clientY: number): void => {
        this.dispatchNormalizedSelectionToPoint(fixedAnchor, clientX, clientY - yLift);
      };

      const finish = (): void => {
        this.draggingHandle = null;
        this.root.classList.remove("is-dragging-handle");
        this.stopActiveWindowDrag();
        this.syncProxyMirrorOnly();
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
