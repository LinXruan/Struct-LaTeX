import { ActiveDragSession, startDragSession } from "./dragSession";

const MOUSE_DRAG_THRESHOLD_PX = 4;
const EDGE_SCROLL_ZONE_PX = 20;
const EDGE_SCROLL_MAX_STEP_PX = 14;
const EDGE_SCROLL_MIN_STEP_PX = 3;

export interface MathMouseControllerHost {
  getWindow: () => Window;
  /** Return true to completely ignore `mousedown` without calling `preventDefault()`. */
  shouldIgnoreMouseDown?: (event: MouseEvent) => boolean;
  /** Return true to swallow synthetic post-touch `mousedown` (`preventDefault` + `stopPropagation`). */
  shouldSwallowSyntheticMouse?: () => boolean;
  onMouseDownAccepted?: (event: MouseEvent) => void;
  /** Return the fixed anchor offset to continue dragging seamlessly from Shift+mousedown. */
  onShiftClick: (clientX: number, clientY: number) => number | null | void;
  onDoubleClick: (clientX: number, clientY: number) => void;
  onTripleClick: (clientX: number, clientY: number) => void;
  hitStopOffset: (clientX: number, clientY: number) => number | null;
  dispatchCollapsed: (relOffset: number) => void;
  selectToPoint: (anchorRel: number, clientX: number, clientY: number) => void;
  onDragStateChanged?: (dragging: boolean) => void;
  onDragEnd?: (didMove: boolean, cancelled: boolean) => void;
  getAutoScrollViewport?: () => HTMLElement | null;
  getVerticalAutoScrollViewport?: () => HTMLElement | null;
}

/** Computes a smooth per-frame edge auto-scroll delta along one axis. */
export function computeAxisEdgeDelta(
  pointer: number,
  rectStart: number,
  rectEnd: number,
  scrollPos: number,
  maxScroll: number
): number {
  if (maxScroll <= 1 || rectEnd <= rectStart) return 0;
  if (pointer < rectStart + EDGE_SCROLL_ZONE_PX && scrollPos > 0) {
    const ratio = Math.min(1, (rectStart + EDGE_SCROLL_ZONE_PX - pointer) / EDGE_SCROLL_ZONE_PX);
    return -(EDGE_SCROLL_MIN_STEP_PX + ratio * (EDGE_SCROLL_MAX_STEP_PX - EDGE_SCROLL_MIN_STEP_PX));
  }
  if (pointer > rectEnd - EDGE_SCROLL_ZONE_PX && scrollPos < maxScroll) {
    const ratio = Math.min(1, (pointer - (rectEnd - EDGE_SCROLL_ZONE_PX)) / EDGE_SCROLL_ZONE_PX);
    return EDGE_SCROLL_MIN_STEP_PX + ratio * (EDGE_SCROLL_MAX_STEP_PX - EDGE_SCROLL_MIN_STEP_PX);
  }
  return 0;
}

function stepAxisAutoScroll(
  vp: HTMLElement | null | undefined,
  axis: "x" | "y",
  pointer: number,
  apply: boolean
): boolean {
  if (!vp) return false;
  const clientSize = axis === "x" ? vp.clientWidth : vp.clientHeight;
  if (clientSize <= 0) return false;
  const curPos = axis === "x" ? vp.scrollLeft : vp.scrollTop;
  const maxScroll = Math.max(0, (axis === "x" ? vp.scrollWidth : vp.scrollHeight) - clientSize);
  const rect = vp.getBoundingClientRect();
  const delta = computeAxisEdgeDelta(
    pointer,
    axis === "x" ? rect.left : rect.top,
    axis === "x" ? rect.right : rect.bottom,
    curPos,
    maxScroll
  );
  if (delta === 0) return false;
  if (!apply) return true;
  const nextPos = Math.max(0, Math.min(maxScroll, curPos + delta));
  if (axis === "x") vp.scrollLeft = nextPos;
  else vp.scrollTop = nextPos;
  return Math.abs(nextPos - curPos) > 0.25;
}

/**
 * Shared desktop mouse interaction controller for WYSIWYG math widgets and source-mode live
 * previews: single-click caret placement, 4px-threshold drag selection (with leading+trailing
 * rAF move coalescing and 2D edge auto-scroll), Shift+click/drag, double-click, and triple-click.
 */
export class MathMouseController {
  private activeDrag: ActiveDragSession | null = null;
  private boundRoot: HTMLElement | null = null;
  private boundMouseDown: ((event: MouseEvent) => void) | null = null;
  private autoScrollRafId: number | null = null;
  private moveRafId: number | null = null;
  private pendingMove: { x: number; y: number } | null = null;
  private dragGeneration = 0;
  private destroyed = false;
  private dragAnchorRel = 0;
  private dragClientX = 0;
  private dragClientY = 0;

  constructor(private readonly host: MathMouseControllerHost) {}

  hasActiveSession(): boolean {
    return this.activeDrag !== null;
  }

  bind(root: HTMLElement): void {
    this.unbind();
    if (this.destroyed) return;
    const onMouseDown = (event: MouseEvent): void => {
      if (this.destroyed || event.button !== 0 || this.host.shouldIgnoreMouseDown?.(event)) return;
      if (this.host.shouldSwallowSyntheticMouse?.()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      this.stopDrag();
      this.host.onMouseDownAccepted?.(event);
      if (this.destroyed) return;

      if (event.shiftKey) {
        const gen = this.dragGeneration;
        const anchorRel = this.host.onShiftClick(event.clientX, event.clientY);
        if (!this.destroyed && gen === this.dragGeneration && typeof anchorRel === "number" && Number.isFinite(anchorRel)) {
          this.startMouseDrag(anchorRel, event.clientX, event.clientY);
        }
        return;
      }
      if (event.detail >= 3) {
        this.host.onTripleClick(event.clientX, event.clientY);
        return;
      }
      if (event.detail === 2) {
        this.host.onDoubleClick(event.clientX, event.clientY);
        return;
      }

      const hit = this.host.hitStopOffset(event.clientX, event.clientY);
      if (hit !== null) {
        const gen = this.dragGeneration;
        this.host.dispatchCollapsed(hit);
        if (!this.destroyed && gen === this.dragGeneration) {
          this.startMouseDrag(hit, event.clientX, event.clientY);
        }
      }
    };

    root.addEventListener("mousedown", onMouseDown);
    this.boundRoot = root;
    this.boundMouseDown = onMouseDown;
  }

  startMouseDrag(
    anchorRel: number,
    startX: number,
    startY: number,
    currentX?: number,
    currentY?: number
  ): void {
    if (this.destroyed) return;
    this.stopDrag();
    if (this.destroyed) return;

    const sessionGen = this.dragGeneration;
    this.dragAnchorRel = anchorRel;
    this.dragClientX = currentX ?? startX;
    this.dragClientY = currentY ?? startY;

    const isSessionLive = (): boolean => !this.destroyed && sessionGen === this.dragGeneration;
    const deliverMove = (x: number, y: number): void => {
      if (!isSessionLive()) return;
      this.dragClientX = x;
      this.dragClientY = y;
      this.host.selectToPoint(anchorRel, x, y);
      if (isSessionLive()) this.syncEdgeAutoScroll(sessionGen);
    };
    const armMoveFrame = (): void => {
      const win = this.host.getWindow();
      if (typeof win.requestAnimationFrame !== "function") return;
      this.moveRafId = win.requestAnimationFrame(() => {
        this.moveRafId = null;
        if (!isSessionLive()) {
          this.pendingMove = null;
          return;
        }
        const next = this.pendingMove;
        if (!next) return;
        this.pendingMove = null;
        deliverMove(next.x, next.y);
        if (isSessionLive() && this.moveRafId === null) armMoveFrame();
      });
    };

    const session = startDragSession({
      win: this.host.getWindow(),
      mode: "mouse",
      startX,
      startY,
      thresholdPx: MOUSE_DRAG_THRESHOLD_PX,
      initialX: currentX,
      initialY: currentY,
      onMove: (x, y, isFirst) => {
        if (!isSessionLive()) return;
        if (isFirst) this.host.onDragStateChanged?.(true);
        if (!isSessionLive()) return;
        this.dragClientX = x;
        this.dragClientY = y;
        if (this.moveRafId === null) {
          deliverMove(x, y);
          if (isSessionLive()) armMoveFrame();
        } else {
          this.pendingMove = { x, y };
        }
      },
      onEnd: (didMove, cancelled) => {
        const pending = this.pendingMove;
        this.cancelPendingMove();
        this.stopAutoScroll();
        this.activeDrag = null;
        this.dragGeneration++;
        if (!cancelled && !this.destroyed && pending) {
          this.dragClientX = pending.x;
          this.dragClientY = pending.y;
          this.host.selectToPoint(anchorRel, pending.x, pending.y);
        }
        if (!this.destroyed) {
          this.host.onDragStateChanged?.(false);
          this.host.onDragEnd?.(didMove, cancelled);
        }
      },
    });
    if (!isSessionLive()) {
      session.stop();
      return;
    }
    this.activeDrag = session;
  }

  stopDrag(): void {
    this.dragGeneration++;
    this.cancelPendingMove();
    this.stopAutoScroll();
    if (this.activeDrag) {
      this.activeDrag.stop();
      this.activeDrag = null;
    }
    this.host.onDragStateChanged?.(false);
  }

  unbind(): void {
    if (this.boundRoot && this.boundMouseDown) {
      this.boundRoot.removeEventListener("mousedown", this.boundMouseDown);
    }
    this.boundRoot = null;
    this.boundMouseDown = null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopDrag();
    this.unbind();
  }

  private syncEdgeAutoScroll(sessionGen: number): void {
    const canX = stepAxisAutoScroll(this.host.getAutoScrollViewport?.(), "x", this.dragClientX, false);
    const canY = stepAxisAutoScroll(this.host.getVerticalAutoScrollViewport?.(), "y", this.dragClientY, false);
    if (this.destroyed || sessionGen !== this.dragGeneration || (!canX && !canY)) {
      this.stopAutoScroll();
      return;
    }
    if (this.autoScrollRafId !== null) return;
    const win = this.host.getWindow();
    if (typeof win.requestAnimationFrame !== "function") return;

    const tick = (): void => {
      this.autoScrollRafId = null;
      if (this.destroyed || sessionGen !== this.dragGeneration) return;
      const sx = stepAxisAutoScroll(this.host.getAutoScrollViewport?.(), "x", this.dragClientX, true);
      const sy = stepAxisAutoScroll(this.host.getVerticalAutoScrollViewport?.(), "y", this.dragClientY, true);
      if (sx || sy) {
        this.host.selectToPoint(this.dragAnchorRel, this.dragClientX, this.dragClientY);
        if (!this.destroyed && sessionGen === this.dragGeneration) {
          this.autoScrollRafId = win.requestAnimationFrame(tick);
        }
      }
    };
    this.autoScrollRafId = win.requestAnimationFrame(tick);
  }

  private cancelPendingMove(): void {
    this.pendingMove = null;
    if (this.moveRafId !== null) {
      this.host.getWindow().cancelAnimationFrame?.(this.moveRafId);
      this.moveRafId = null;
    }
  }

  private stopAutoScroll(): void {
    if (this.autoScrollRafId !== null) {
      this.host.getWindow().cancelAnimationFrame?.(this.autoScrollRafId);
      this.autoScrollRafId = null;
    }
  }
}
