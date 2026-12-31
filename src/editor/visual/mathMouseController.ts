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
  onShiftClick: (clientX: number, clientY: number) => void;
  onDoubleClick: (clientX: number, clientY: number) => void;
  onTripleClick: (clientX: number, clientY: number) => void;
  hitStopOffset: (clientX: number, clientY: number) => number | null;
  dispatchCollapsed: (relOffset: number) => void;
  selectToPoint: (anchorRel: number, clientX: number, clientY: number) => void;
  onDragStateChanged?: (dragging: boolean) => void;
  onDragEnd?: (didMove: boolean, cancelled: boolean) => void;
  /** Optional scroll container that smoothly auto-scrolls horizontally during edge drags. */
  getAutoScrollViewport?: () => HTMLElement | null;
}

/**
 * Shared desktop mouse interaction controller for both active WYSIWYG math widgets
 * and source-mode live preview stages: handles single-click caret placement, 4px-threshold
 * drag selection (with optional horizontal edge auto-scroll), Shift+click extension,
 * double-click object selection, and triple-click progressive selection.
 */
export class MathMouseController {
  private activeDrag: ActiveDragSession | null = null;
  private boundRoot: HTMLElement | null = null;
  private boundMouseDown: ((event: MouseEvent) => void) | null = null;
  private autoScrollRafId: number | null = null;
  private dragAnchorRel = 0;
  private dragClientX = 0;
  private dragClientY = 0;

  constructor(private readonly host: MathMouseControllerHost) {}

  bind(root: HTMLElement): void {
    this.unbind();
    const onMouseDown = (event: MouseEvent): void => {
      if (event.button !== 0) return;
      if (this.host.shouldIgnoreMouseDown?.(event)) return;
      if (this.host.shouldSwallowSyntheticMouse?.()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      this.host.onMouseDownAccepted?.(event);

      if (event.shiftKey) {
        this.host.onShiftClick(event.clientX, event.clientY);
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
        this.host.dispatchCollapsed(hit);
        this.startMouseDrag(hit, event.clientX, event.clientY);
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
    this.stopDrag();
    this.dragAnchorRel = anchorRel;
    this.dragClientX = currentX ?? startX;
    this.dragClientY = currentY ?? startY;

    this.activeDrag = startDragSession({
      win: this.host.getWindow(),
      mode: "mouse",
      startX,
      startY,
      thresholdPx: MOUSE_DRAG_THRESHOLD_PX,
      initialX: currentX,
      initialY: currentY,
      onMove: (x, y, isFirst) => {
        if (isFirst) this.host.onDragStateChanged?.(true);
        this.dragClientX = x;
        this.dragClientY = y;
        this.host.selectToPoint(anchorRel, x, y);
        this.syncEdgeAutoScroll();
      },
      onEnd: (didMove, cancelled) => {
        this.stopAutoScroll();
        this.activeDrag = null;
        this.host.onDragStateChanged?.(false);
        this.host.onDragEnd?.(didMove, cancelled);
      },
    });
  }

  stopDrag(): void {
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
    this.stopDrag();
    this.unbind();
  }

  private computeEdgeScrollDelta(): number {
    const vp = this.host.getAutoScrollViewport?.();
    if (!vp || vp.clientWidth <= 0) return 0;
    const maxScroll = vp.scrollWidth - vp.clientWidth;
    if (maxScroll <= 1) return 0;

    const rect = vp.getBoundingClientRect();
    const x = this.dragClientX;
    if (x < rect.left + EDGE_SCROLL_ZONE_PX && vp.scrollLeft > 0) {
      const ratio = Math.min(1, (rect.left + EDGE_SCROLL_ZONE_PX - x) / EDGE_SCROLL_ZONE_PX);
      return -(EDGE_SCROLL_MIN_STEP_PX + ratio * (EDGE_SCROLL_MAX_STEP_PX - EDGE_SCROLL_MIN_STEP_PX));
    }
    if (x > rect.right - EDGE_SCROLL_ZONE_PX && vp.scrollLeft < maxScroll) {
      const ratio = Math.min(1, (x - (rect.right - EDGE_SCROLL_ZONE_PX)) / EDGE_SCROLL_ZONE_PX);
      return EDGE_SCROLL_MIN_STEP_PX + ratio * (EDGE_SCROLL_MAX_STEP_PX - EDGE_SCROLL_MIN_STEP_PX);
    }
    return 0;
  }

  private syncEdgeAutoScroll(): void {
    if (!this.activeDrag) {
      this.stopAutoScroll();
      return;
    }
    if (this.computeEdgeScrollDelta() === 0) {
      this.stopAutoScroll();
      return;
    }
    if (this.autoScrollRafId !== null) return;
    const win = this.host.getWindow();
    if (typeof win.requestAnimationFrame !== "function") return;

    const tick = (): void => {
      this.autoScrollRafId = null;
      if (!this.activeDrag) return;
      const vp = this.host.getAutoScrollViewport?.();
      const delta = this.computeEdgeScrollDelta();
      if (!vp || delta === 0) return;

      const prevLeft = vp.scrollLeft;
      const maxScroll = Math.max(0, vp.scrollWidth - vp.clientWidth);
      vp.scrollLeft = Math.max(0, Math.min(maxScroll, prevLeft + delta));
      if (Math.abs(vp.scrollLeft - prevLeft) > 0.25) {
        this.host.selectToPoint(this.dragAnchorRel, this.dragClientX, this.dragClientY);
        this.autoScrollRafId = win.requestAnimationFrame(tick);
      }
    };
    this.autoScrollRafId = win.requestAnimationFrame(tick);
  }

  private stopAutoScroll(): void {
    if (this.autoScrollRafId !== null) {
      const win = this.host.getWindow();
      win.cancelAnimationFrame?.(this.autoScrollRafId);
      this.autoScrollRafId = null;
    }
  }
}
