import { ActiveDragSession, bindHandlePointerStart, startDragSession } from "./dragSession";
import { CaretRect, Scale2D } from "./geometryMap";
import { MathMouseController } from "./mathMouseController";
import { isPointInSelectionOverlay, SelectionOverlayGeometry } from "./selectionGeometry";

const CARET_HANDLE_DRAG_PX = 5;
const TOUCH_CONTEXTMENU_GUARD_MS = 900;

const DEFAULT_SCALE: Scale2D = { scaleX: 1, scaleY: 1 };

export interface HandleControllerHost {
  getWindow: () => Window;
  getRootRect: () => DOMRect;
  getGeometryScale?: () => Scale2D;
  getLastTouchAt: () => number;
  markTouch: () => void;
  syntheticMouseGuardMs: number;
  isHandleNode: (node: Node | null) => boolean;
  getLastCaretRect: () => CaretRect | null;
  getLastOverlay: () => SelectionOverlayGeometry | null;
  getSelectionRange: () => { anchor: number; head: number; from: number; to: number } | null;
  getHeadRelPos: () => number;
  isEmptyRegion: () => boolean;
  hitStopOffset: (clientX: number, clientY: number) => number | null;
  dispatchCollapsed: (relOffset: number) => void;
  selectToPoint: (anchorRel: number, clientX: number, clientY: number) => void;
  selectAllAtPoint: (clientX: number, clientY: number) => void;
  selectObjectAtPoint: (clientX: number, clientY: number) => void;
  onDragStateChanged: (dragging: boolean) => void;
  onMousePointerDown: () => void;
  onCaretHandleDragStart: () => void;
  onEdgeHandleDragStart: () => void;
  onHideActionPill: () => void;
  onToggleCaretPill: () => void;
  onShowSelectionPillIfSelected: () => void;
  onOpenContextMenu: (event: MouseEvent, hasSelection: boolean) => void;
  onFocusProxy: () => void;
}

/**
 * Owns desktop mouse selection/context-menu bindings and active drag sessions for
 * mouse sweep selection, single-caret handle drag/tap, and start/end handle drags.
 */
export class VisualHandleController {
  private readonly mouseController: MathMouseController;
  private activeHandleDrag: ActiveDragSession | null = null;
  private boundContextMenuRoot: HTMLElement | null = null;
  private boundContextMenu: ((event: MouseEvent) => void) | null = null;

  constructor(private readonly host: HandleControllerHost) {
    this.mouseController = new MathMouseController({
      getWindow: () => this.host.getWindow(),
      shouldIgnoreMouseDown: (ev) => this.host.isHandleNode(ev.target as Node | null),
      shouldSwallowSyntheticMouse: () =>
        Date.now() - this.host.getLastTouchAt() < this.host.syntheticMouseGuardMs,
      onMouseDownAccepted: () => {
        this.stop();
        this.host.onMousePointerDown();
      },
      onShiftClick: (x, y) => {
        const curSel = this.host.getSelectionRange();
        const anchorRel = curSel ? curSel.anchor : this.host.getHeadRelPos();
        if (!Number.isFinite(anchorRel)) return null;
        if (this.host.hitStopOffset(x, y) === null) return null;
        this.host.selectToPoint(anchorRel, x, y);
        return anchorRel;
      },
      onDoubleClick: (x, y) => this.host.selectObjectAtPoint(x, y),
      onTripleClick: (x, y) => {
        if (!this.host.isEmptyRegion()) {
          this.host.selectAllAtPoint(x, y);
        }
      },
      hitStopOffset: (x, y) => this.host.hitStopOffset(x, y),
      dispatchCollapsed: (offset) => this.host.dispatchCollapsed(offset),
      selectToPoint: (anchorRel, x, y) => this.host.selectToPoint(anchorRel, x, y),
      onDragStateChanged: (dragging) => this.host.onDragStateChanged(dragging),
      onDragEnd: (_didMove, cancelled) => {
        if (!cancelled) this.host.onFocusProxy();
      },
    });
  }

  bindRootMouseEvents(root: HTMLElement): void {
    if (this.boundContextMenuRoot && this.boundContextMenu) {
      this.boundContextMenuRoot.removeEventListener("contextmenu", this.boundContextMenu);
      this.boundContextMenuRoot = null;
      this.boundContextMenu = null;
    }
    this.mouseController.bind(root);

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (Date.now() - this.host.getLastTouchAt() < TOUCH_CONTEXTMENU_GUARD_MS) return;
      const curSel = this.host.getSelectionRange();
      const hasSel = curSel !== null && curSel.to > curSel.from;
      let keepSelection = false;
      let hit: number | null | undefined;
      if (hasSel) {
        const overlay = this.host.getLastOverlay();
        if (overlay) {
          keepSelection = isPointInSelectionOverlay(
            overlay,
            this.host.getRootRect(),
            event.clientX,
            event.clientY,
            2,
            this.getScale()
          );
        } else {
          hit = this.host.hitStopOffset(event.clientX, event.clientY);
          keepSelection = hit !== null && hit >= curSel.from && hit <= curSel.to;
        }
      }
      if (!keepSelection) {
        if (hit === undefined) hit = this.host.hitStopOffset(event.clientX, event.clientY);
        if (hit !== null) this.host.dispatchCollapsed(hit);
      }
      this.host.onOpenContextMenu(event, keepSelection);
    };

    root.addEventListener("contextmenu", onContextMenu);
    this.boundContextMenuRoot = root;
    this.boundContextMenu = onContextMenu;
  }

  bindHandles(
    caretHandleEl: HTMLElement,
    startHandleEl: HTMLElement,
    endHandleEl: HTMLElement
  ): void {
    this.bindCaretHandle(caretHandleEl);
    this.bindEdgeHandle(startHandleEl, "start");
    this.bindEdgeHandle(endHandleEl, "end");
  }

  startMouseDrag(
    anchorRel: number,
    startX: number,
    startY: number,
    currentX?: number,
    currentY?: number
  ): void {
    this.stop();
    this.host.onMousePointerDown();
    this.mouseController.startMouseDrag(anchorRel, startX, startY, currentX, currentY);
  }

  stop(): void {
    this.mouseController.stopDrag();
    this.stopHandleDrag();
    this.host.onDragStateChanged(false);
  }

  destroy(): void {
    this.stop();
    this.mouseController.destroy();
    if (this.boundContextMenuRoot && this.boundContextMenu) {
      this.boundContextMenuRoot.removeEventListener("contextmenu", this.boundContextMenu);
    }
    this.boundContextMenuRoot = null;
    this.boundContextMenu = null;
  }

  private stopHandleDrag(): void {
    this.activeHandleDrag?.stop();
    this.activeHandleDrag = null;
  }

  private bindCaretHandle(handleEl: HTMLElement): void {
    bindHandlePointerStart(
      handleEl,
      () => this.host.getLastTouchAt(),
      () => this.host.markTouch(),
      this.host.syntheticMouseGuardMs,
      (event, startX, startY, mode, touchId) => {
        event.preventDefault();
        event.stopPropagation();
        this.stop();
        this.host.onDragStateChanged(true);
        this.host.onCaretHandleDragStart();

        const rr = this.host.getRootRect();
        const scale = this.getScale();
        const c = this.host.getLastCaretRect();
        const dx = c ? startX - (rr.left + c.left * scale.scaleX) : 0;
        const dy = c ? startY - (rr.top + (c.top + c.height / 2) * scale.scaleY) : 0;

        this.activeHandleDrag = startDragSession({
          win: this.host.getWindow(),
          mode,
          startX,
          startY,
          thresholdPx: CARET_HANDLE_DRAG_PX,
          touchId,
          onMove: (x, y, isFirst) => {
            if (isFirst) this.host.onHideActionPill();
            const hit = this.host.hitStopOffset(x - dx, y - dy);
            if (hit !== null) this.host.dispatchCollapsed(hit);
          },
          onEnd: (didMove, cancelled) => {
            this.activeHandleDrag = null;
            this.host.onDragStateChanged(false);
            if (cancelled) return;
            if (!didMove) this.host.onToggleCaretPill();
            this.host.onFocusProxy();
          },
        });
      }
    );
  }

  private bindEdgeHandle(handleEl: HTMLElement, side: "start" | "end"): void {
    bindHandlePointerStart(
      handleEl,
      () => this.host.getLastTouchAt(),
      () => this.host.markTouch(),
      this.host.syntheticMouseGuardMs,
      (event, startX, startY, mode, touchId) => {
        event.preventDefault();
        event.stopPropagation();
        const curSel = this.host.getSelectionRange();
        if (!curSel) return;

        this.stop();
        this.host.onDragStateChanged(true);
        this.host.onEdgeHandleDragStart();

        const fixedAnchor = side === "start" ? curSel.to : curSel.from;
        const rr = this.host.getRootRect();
        const scale = this.getScale();
        const ov = this.host.getLastOverlay();
        const pt = ov ? (side === "start" ? ov.startAnchor : ov.endAnchor) : null;
        const row = ov ? (side === "start" ? ov.rects[0] : ov.rects[ov.rects.length - 1]) : null;
        const dx = pt ? startX - (rr.left + pt.x * scale.scaleX) : 0;
        const dy = row ? startY - (rr.top + (row.top + row.height / 2) * scale.scaleY) : 0;

        this.activeHandleDrag = startDragSession({
          win: this.host.getWindow(),
          mode,
          startX,
          startY,
          thresholdPx: 0,
          touchId,
          onMove: (x, y) => this.host.selectToPoint(fixedAnchor, x - dx, y - dy),
          onEnd: (_didMove, cancelled) => {
            this.activeHandleDrag = null;
            this.host.onDragStateChanged(false);
            if (cancelled) return;
            this.host.onShowSelectionPillIfSelected();
            this.host.onFocusProxy();
          },
        });
      }
    );
  }

  private getScale(): Scale2D {
    return this.host.getGeometryScale?.() ?? DEFAULT_SCALE;
  }
}
