import { EditorView } from "@codemirror/view";
import { clearTabstopsEffect, hasActiveTabstops } from "../tabstopField";
import { CaretStop } from "../../visual/caretModel";
import {
  resolveObjectSelectionAtOffset,
  resolveVisualSelectAll,
} from "../../visual/selectionCommands";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import { collectSelectedVisualRuns } from "../../visual/selectionOps";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { hitTestCaretStop } from "./caretGeometry";
import { CaretRect, getGeometryScale, MeasuredGeometry, Scale2D } from "./geometryMap";
import {
  ActionPillAnchor,
  computeInlineFrameRects,
  computeOverlayViewportAnchor,
  computeSelectionOverlay,
  SelectionOverlayGeometry,
} from "./selectionGeometry";
import { attachTouchGesture, TouchGestureHandle } from "./touchGesture";
import { VisualHandleController } from "./visualHandleController";
import { VisualSelectionRenderer } from "./visualSelectionRenderer";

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

const SYNTHETIC_MOUSE_GUARD_MS = 700;

/**
 * Coordinates visual selection highlights, scroller-hosted teardrop handles, pointer/handle
 * drag controllers, mobile touch gestures (tap, double-tap, long-press-to-slide), and
 * mobile floating action pill placement.
 */
export class VisualSelectionOverlay {
  private readonly renderer: VisualSelectionRenderer;
  private readonly handleController: VisualHandleController;
  private readonly touchGesture: TouchGestureHandle;

  private lastCaretRect: CaretRect | null = null;
  private lastOverlay: SelectionOverlayGeometry | null = null;
  private lastScale: Scale2D = { scaleX: 1, scaleY: 1 };
  private pendingPillOnSync = false;
  private dragging = false;
  private lastTouchAt = 0;
  private longPressSeed: { from: number; to: number } | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly host: OverlayHostContext
  ) {
    this.renderer = new VisualSelectionRenderer(
      root,
      () => host.getScrollContainer?.() ?? null,
      host.isMobile()
    );

    this.handleController = new VisualHandleController({
      getWindow: () => this.getWindow(),
      getRootRect: () => this.renderer.getOriginRect(),
      getGeometryScale: () => this.lastScale,
      getLastTouchAt: () => this.lastTouchAt,
      markTouch: () => {
        this.lastTouchAt = Date.now();
      },
      syntheticMouseGuardMs: SYNTHETIC_MOUSE_GUARD_MS,
      isHandleNode: (node) => this.isHandleNode(node),
      getLastCaretRect: () => this.lastCaretRect,
      getLastOverlay: () => this.lastOverlay,
      getSelectionRange: () => this.host.getSelectionRange(),
      getHeadRelPos: () =>
        this.host.getView().state.selection.main.head - this.host.getRegion().contentFrom,
      isEmptyRegion: () => {
        const r = this.host.getRegion();
        return r.contentFrom === r.contentTo;
      },
      hitStopOffset: (x, y) => this.hitStopOffset(x, y),
      dispatchCollapsed: (offset) => this.dispatchSelection(offset),
      selectToPoint: (anchorRel, x, y) => this.selectToPoint(anchorRel, x, y),
      selectAllAtPoint: (x, y) => {
        const hit = this.hitStopOffset(x, y) ?? 0;
        const decision = resolveVisualSelectAll(this.getTree(), hit, hit);
        if (decision.kind === "range") this.dispatchSelection(decision.from, decision.to);
      },
      selectObjectAtPoint: (x, y) => {
        this.selectObjectAtPoint(x, y, false, false);
      },
      onDragStateChanged: (dragging) => {
        this.dragging = dragging;
        if (!dragging) this.longPressSeed = null;
      },
      onMousePointerDown: () => {
        this.renderer.setCaretHandleVisible(false);
        this.renderer.setTouchHandlesVisible(false);
        this.renderer.syncClasses(this.lastOverlay !== null);
        this.host.hideActionPill();
        this.host.markWantsFocus();
        this.host.focusProxy();
      },
      onCaretHandleDragStart: () => this.renderer.setCaretHandleVisible(true),
      onEdgeHandleDragStart: () => {
        this.renderer.setTouchHandlesVisible(true);
        this.host.hideActionPill();
      },
      onHideActionPill: () => this.host.hideActionPill(),
      onToggleCaretPill: () => {
        if (this.host.isActionPillVisible()) this.host.hideActionPill();
        else this.openPill(false);
      },
      onShowSelectionPillIfSelected: () => {
        const sel = this.host.getSelectionRange();
        if (sel && sel.to > sel.from) this.openPill(true);
      },
      onOpenContextMenu: (ev, hasSel) => {
        this.host.markWantsFocus();
        this.host.focusProxy();
        this.host.openContextMenu(ev, hasSel);
      },
      onFocusProxy: () => this.host.focusProxy(),
    });

    this.handleController.bindRootMouseEvents(this.root);
    this.touchGesture = this.createTouchGesture();
    this.handleController.bindHandles(
      this.renderer.caretHandleEl,
      this.renderer.startHandleEl,
      this.renderer.endHandleEl
    );
  }

  get frameLayerEl(): HTMLElement { return this.renderer.frameLayerEl; }
  get layerEl(): HTMLElement { return this.renderer.layerEl; }
  getOriginRect(): DOMRect { return this.renderer.getOriginRect(); }
  get handleHostEl(): HTMLElement { return this.renderer.handleHostEl; }
  get caretHandleEl(): HTMLElement { return this.renderer.caretHandleEl; }
  get startHandleEl(): HTMLElement { return this.renderer.startHandleEl; }
  get endHandleEl(): HTMLElement { return this.renderer.endHandleEl; }

  mountHandles(): void {
    this.renderer.mountHandles();
  }

  setFocused(focused: boolean): void {
    this.renderer.setFocused(focused);
  }

  isHandleNode(node: Node | null): boolean {
    return this.renderer.isHandleNode(node);
  }

  hideTransientUi(): void {
    this.pendingPillOnSync = false;
    this.renderer.setCaretHandleVisible(false);
    this.renderer.setTouchHandlesVisible(false);
    this.host.hideActionPill();
  }

  revealTouchCaretHandle(): void {
    if (!this.host.isMobile() && Date.now() - this.lastTouchAt > 3000) return;
    this.renderer.setCaretHandleVisible(true);
    this.renderer.mountHandles();
    this.renderer.syncClasses(this.lastOverlay !== null);
    if (this.lastCaretRect) this.renderer.positionCaretHandle(this.lastCaretRect, this.lastScale);
  }

  requestActionPillRefresh(): void {
    if (
      this.host.isMobile() ||
      this.renderer.hasTouchHandlesVisible() ||
      this.host.isActionPillVisible()
    ) {
      this.renderer.setTouchHandlesVisible(true);
      this.pendingPillOnSync = true;
    }
  }

  syncInlineFrame(geom: MeasuredGeometry): void {
    this.renderer.renderInlineFrame(computeInlineFrameRects(geom));
  }

  syncVisual(caretRect: CaretRect, geom: MeasuredGeometry): void {
    this.lastCaretRect = caretRect;
    this.lastScale = getGeometryScale(geom);
    this.renderer.mountHandles();
    this.renderer.positionCaretHandle(caretRect, this.lastScale);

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
      this.syncActionPill(false);
      return;
    }

    this.lastOverlay = overlay;
    this.renderer.renderSelection(overlay, this.lastScale);
    this.syncActionPill(true);
  }

  startMouseDrag(
    anchorRel: number,
    startX: number,
    startY: number,
    currentX?: number,
    currentY?: number
  ): void {
    this.handleController.startMouseDrag(anchorRel, startX, startY, currentX, currentY);
  }

  destroy(): void {
    this.touchGesture.destroy();
    this.handleController.destroy();
    this.host.hideActionPill();
    this.renderer.destroy();
  }

  private getWindow(): Window {
    return this.root.ownerDocument.defaultView ?? window;
  }

  private getTree() {
    return analyzeMathRegion(this.host.getView().state, this.host.getRegion(), {
      parseAmbiguousBars: this.host.getParseAmbiguousBars(),
    }).tree;
  }

  private clearSelection(): void {
    this.lastOverlay = null;
    this.renderer.clearSelection();
  }

  private openPill(hasSelection: boolean): void {
    if (!this.root.isConnected) return;
    const anchor = computeOverlayViewportAnchor(
      this.renderer.getOriginRect(),
      this.lastOverlay,
      this.lastCaretRect,
      hasSelection,
      this.root.getBoundingClientRect(),
      this.lastScale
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
        this.renderer.getOriginRect(),
        this.lastOverlay,
        this.lastCaretRect,
        hasSelection,
        this.root.getBoundingClientRect(),
        this.lastScale
      );
      this.host.repositionActionPill(anchor, hasSelection);
    }
  }

  private dispatchSelection(anchorRel: number, headRel = anchorRel): void {
    const view = this.host.getView();
    const from = this.host.getRegion().contentFrom;
    view.dispatch({
      selection:
        anchorRel === headRel
          ? { anchor: from + anchorRel }
          : { anchor: from + anchorRel, head: from + headRel },
      ...(hasActiveTabstops(view.state) ? { effects: clearTabstopsEffect.of(null) } : {}),
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  private hitStopOffset(x: number, y: number): number | null {
    const geom = this.host.ensureGeometry();
    const stops = this.host.getStops();
    if (!geom || stops.length === 0) return null;
    const idx = hitTestCaretStop(stops, geom, this.renderer.getOriginRect(), x, y);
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
    this.renderer.setCaretHandleVisible(false);
    this.renderer.setTouchHandlesVisible(fromTouch || this.host.isMobile());
    const curSel = this.host.getSelectionRange();
    const sameSelection =
      curSel !== null &&
      curSel.anchor === objSel.anchor &&
      curSel.head === objSel.head &&
      curSel.from === objSel.from &&
      curSel.to === objSel.to;
    if (sameSelection) {
      this.pendingPillOnSync = false;
      this.renderer.syncClasses(this.lastOverlay !== null);
      if (openPill) this.openPill(true);
    } else {
      this.pendingPillOnSync = openPill;
      this.dispatchSelection(objSel.anchor, objSel.head);
    }
    return { from: objSel.from, to: objSel.to };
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
        this.renderer.setCaretHandleVisible(true);
        const hit = this.hitStopOffset(x, y);
        if (hit !== null) this.dispatchSelection(hit);
        else if (curSel && curSel.to > curSel.from) this.dispatchSelection(curSel.head);
        this.renderer.mountHandles();
        this.renderer.syncClasses(false);
        if (this.lastCaretRect) this.renderer.positionCaretHandle(this.lastCaretRect, this.lastScale);
        this.host.focusProxy();
      },
      onDoubleTap: (x, y) => {
        this.host.markWantsFocus();
        if (!this.selectObjectAtPoint(x, y, true, true)) return false;
        this.host.focusProxy();
        return true;
      },
      onLongPressStart: (x, y) => {
        this.handleController.stop();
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
          this.renderer.setCaretHandleVisible(true);
          this.renderer.syncClasses(false);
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
}
