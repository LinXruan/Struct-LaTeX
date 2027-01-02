import { EditorView } from "@codemirror/view";
import { MathTree } from "../parser/types";
import { CaretStop } from "../visual/caretModel";
import { resolveSourcePreviewCaret } from "../visual/sourcePreviewModel";
import {
  resolveSourcePreviewObjectSelection,
  resolveSourcePreviewSelectAll,
  resolveSourcePreviewSelection,
  resolveSourcePreviewShiftSelection,
} from "../visual/sourcePreviewSelection";
import { clearTabstopsEffect, hasActiveTabstops } from "./tabstopField";
import { isVimCommandModeView } from "./vimMode";
import { hitTestCaretStop } from "./visual/caretGeometry";
import { MeasuredGeometry } from "./visual/geometryMap";
import { MathMouseController } from "./visual/mathMouseController";
import { attachTouchGesture, TouchGestureHandle } from "./visual/touchGesture";

const SYNTHETIC_MOUSE_GUARD_MS = 700;

export interface MathPreviewPointerContext {
  readonly view: EditorView;
  readonly tree: MathTree;
  readonly stops: readonly CaretStop[];
  readonly geom: MeasuredGeometry;
  readonly contentFrom: number;
  readonly contentTo: number;
  readonly allowInteraction?: boolean;
}

export interface MathPreviewPointerHost {
  readonly hitRootEl: HTMLElement;
  readonly viewportEl: HTMLElement;
  readonly canvasEl: HTMLElement;
  readonly allowScrollbarBypass: boolean;
  readonly getOriginRect: () => DOMRect;
  readonly getContext: (allowMeasure: boolean) => MathPreviewPointerContext | null;
}

/**
 * Unified desktop mouse and mobile touch pointer controller for source-mode live previews:
 * centralizes interaction gating (`canInteract`), suppresses conflicting auto-scrolls during
 * active pointer sessions, bypasses native horizontal scrollbars accurately, and handles
 * Shift+drag, coordinate-aware triple-click, tabstop clearing, and touch gestures.
 */
export class MathPreviewPointerController {
  private readonly mouse: MathMouseController;
  private readonly touch: TouchGestureHandle;
  private readonly onClick: (event: MouseEvent) => void;
  private pointerDispatchDepth = 0;
  private lastTouchAt = 0;
  private touchSliding = false;
  private touchLongPressSeed: { from: number; to: number } | null = null;

  constructor(private readonly host: MathPreviewPointerHost) {
    this.mouse = new MathMouseController({
      getWindow: () => this.host.hitRootEl.ownerDocument?.defaultView ?? window,
      shouldIgnoreMouseDown: (event) => this.shouldIgnoreEvent(event),
      shouldSwallowSyntheticMouse: () => Date.now() - this.lastTouchAt < SYNTHETIC_MOUSE_GUARD_MS,
      onMouseDownAccepted: () => {
        const ctx = this.getLiveContext(true);
        if (ctx) this.ensureEditorFocus(ctx.view);
      },
      onShiftClick: (x, y) => this.handleShiftClick(x, y),
      onDoubleClick: (x, y) => { this.selectObjectAtPoint(x, y, false); },
      onTripleClick: (x, y) => this.handleTripleClick(x, y),
      hitStopOffset: (x, y) => this.hitStopOffset(x, y),
      dispatchCollapsed: (relOffset) => {
        const ctx = this.getLiveContext(true);
        if (ctx) this.dispatchSelection(ctx, ctx.contentFrom + relOffset, ctx.contentFrom + relOffset);
      },
      selectToPoint: (anchorRel, x, y) => this.selectToPoint(anchorRel, x, y),
      getAutoScrollViewport: () => this.host.viewportEl,
      getVerticalAutoScrollViewport: () =>
        this.host.allowScrollbarBypass ? (this.getLiveContext(false)?.view.scrollDOM ?? null) : null,
    });
    this.mouse.bind(this.host.hitRootEl);

    this.touch = attachTouchGesture({
      root: this.host.hitRootEl,
      isIgnoredTarget: () => this.getLiveContext(true) === null,
      onTouchActivity: () => { if (this.canInteract()) this.lastTouchAt = Date.now(); },
      onTap: (x, y) => {
        const ctx = this.getLiveContext(true);
        if (!ctx) return;
        this.ensureEditorFocus(ctx.view);
        const hit = this.hitStopOffset(x, y);
        if (hit !== null) this.dispatchSelection(ctx, ctx.contentFrom + hit, ctx.contentFrom + hit);
      },
      onDoubleTap: (x, y) => this.selectObjectAtPoint(x, y, true),
      onLongPressStart: (x, y) => this.handleTouchLongPressStart(x, y),
      onLongPressMove: (x, y) => this.handleTouchLongPressMove(x, y),
      onLongPressEnd: () => {
        this.touchSliding = false;
        this.touchLongPressSeed = null;
      },
    });

    this.onClick = (event: MouseEvent): void => {
      if (event.button !== 0 || this.shouldIgnoreEvent(event)) return;
      const ctx = this.getLiveContext(false);
      if (!ctx) return;
      event.stopPropagation();
      this.ensureEditorFocus(ctx.view);
    };
    this.host.hitRootEl.addEventListener("click", this.onClick);
  }

  canInteract(): boolean {
    return this.getLiveContext(false) !== null;
  }

  isPointerInteracting(): boolean {
    return this.pointerDispatchDepth > 0 || this.mouse.hasActiveSession() || this.touchSliding;
  }

  stopDrag(): void {
    this.mouse.stopDrag();
    this.touch.cancel();
    this.touchSliding = false;
    this.touchLongPressSeed = null;
  }

  destroy(): void {
    this.touchSliding = false;
    this.touchLongPressSeed = null;
    this.touch.destroy();
    this.mouse.destroy();
    this.host.hitRootEl.removeEventListener("click", this.onClick);
  }

  private isScrollbarTarget(event: MouseEvent): boolean {
    if (!this.host.allowScrollbarBypass) return false;
    const vp = this.host.viewportEl;
    if (vp.scrollWidth <= vp.clientWidth) return false;
    const rect = vp.getBoundingClientRect();
    if (vp.clientHeight > 0 && rect.height > vp.clientHeight + 1) {
      return event.clientY >= rect.top + (vp.clientTop || 0) + vp.clientHeight;
    }
    const target = event.target as Node | null;
    return !target || !this.host.canvasEl.contains(target);
  }

  private shouldIgnoreEvent(event: MouseEvent): boolean {
    return event.ctrlKey || event.metaKey || event.altKey || this.isScrollbarTarget(event) || this.getLiveContext(true) === null;
  }

  private getLiveContext(allowMeasure: boolean): MathPreviewPointerContext | null {
    const ctx = this.host.getContext(allowMeasure);
    if (!ctx || ctx.allowInteraction === false) return null;
    const { view, tree, stops, geom, contentFrom, contentTo } = ctx;
    if (!tree || !geom || stops.length === 0 || view.state.readOnly || view.composing || isVimCommandModeView(view)) {
      return null;
    }
    return contentFrom >= 0 && contentTo >= contentFrom && contentTo <= view.state.doc.length ? ctx : null;
  }

  private ensureEditorFocus(view: EditorView): void {
    if (!view.hasFocus && view.dom.isConnected && !view.state.readOnly) {
      view.contentDOM.focus({ preventScroll: true });
    }
  }

  private hitStopOffset(clientX: number, clientY: number): number | null {
    const ctx = this.getLiveContext(true);
    if (!ctx) return null;
    const idx = hitTestCaretStop(ctx.stops, ctx.geom, this.host.getOriginRect(), clientX, clientY);
    return idx >= 0 ? ctx.stops[idx].offset : null;
  }

  private dispatchSelection(ctx: MathPreviewPointerContext, rawAnchor: number, rawHead: number): void {
    const docLen = ctx.view.state.doc.length;
    const anchor = Math.max(0, Math.min(docLen, rawAnchor));
    const head = Math.max(0, Math.min(docLen, rawHead));
    const sel = ctx.view.state.selection;
    const sameSelection = sel.ranges.length === 1 && sel.main.anchor === anchor && sel.main.head === head;
    const hasTabstops = hasActiveTabstops(ctx.view.state);
    if (sameSelection && !hasTabstops) return;

    this.pointerDispatchDepth++;
    try {
      ctx.view.dispatch(
        sameSelection
          ? { effects: clearTabstopsEffect.of(null), scrollIntoView: false, userEvent: "select.pointer" }
          : {
              selection: anchor === head ? { anchor } : { anchor, head },
              ...(hasTabstops ? { effects: clearTabstopsEffect.of(null) } : {}),
              scrollIntoView: false,
              userEvent: "select.pointer",
            }
      );
    } finally {
      this.pointerDispatchDepth--;
    }
  }

  private selectToPoint(anchorRel: number, clientX: number, clientY: number): void {
    const ctx = this.getLiveContext(true);
    if (!ctx) return;
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return;
    if (anchorRel < 0 || anchorRel > ctx.contentTo - ctx.contentFrom) {
      this.dispatchSelection(ctx, ctx.contentFrom + anchorRel, ctx.contentFrom + hit);
      return;
    }
    const span = hit === anchorRel ? null : resolveSourcePreviewSelection(ctx.tree, anchorRel, hit);
    if (span) this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    else this.dispatchSelection(ctx, ctx.contentFrom + anchorRel, ctx.contentFrom + anchorRel);
  }

  private handleShiftClick(clientX: number, clientY: number): number | null {
    const ctx = this.getLiveContext(true);
    if (!ctx) return null;
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return null;

    const main = ctx.view.state.selection.main;
    if (main.anchor < ctx.contentFrom || main.anchor > ctx.contentTo) {
      this.dispatchSelection(ctx, main.anchor, ctx.contentFrom + hit);
      return main.anchor - ctx.contentFrom;
    }
    const rawAnchor = main.anchor - ctx.contentFrom;
    const clampedAnchor = Math.max(0, Math.min(ctx.tree.source.length, rawAnchor));
    const alignedAnchor =
      resolveSourcePreviewCaret(ctx.tree, ctx.stops, clampedAnchor, "dim-boundary")?.stop.offset ?? clampedAnchor;
    const span = resolveSourcePreviewShiftSelection(ctx.tree, ctx.stops, rawAnchor, hit);
    if (span) this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    else this.dispatchSelection(ctx, ctx.contentFrom + hit, ctx.contentFrom + hit);
    return alignedAnchor;
  }

  private selectObjectAtPoint(clientX: number, clientY: number, focus: boolean): boolean {
    const ctx = this.getLiveContext(true);
    if (!ctx) return false;
    if (focus) this.ensureEditorFocus(ctx.view);
    const hit = this.hitStopOffset(clientX, clientY);
    const span = hit !== null ? resolveSourcePreviewObjectSelection(ctx.tree, hit) : null;
    if (!span) return false;
    this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    return true;
  }

  private handleTripleClick(clientX: number, clientY: number): void {
    const ctx = this.getLiveContext(true);
    if (!ctx) return;
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return;
    const main = ctx.view.state.selection.main;
    let curFrom = hit;
    let curTo = hit;
    if (!main.empty && main.from >= ctx.contentFrom && main.to <= ctx.contentTo) {
      const selFrom = main.from - ctx.contentFrom;
      const selTo = main.to - ctx.contentFrom;
      if ((hit >= selFrom && hit <= selTo) || (hit > selTo && ctx.tree.source.slice(selTo, hit).trim() === "")) {
        curFrom = selFrom;
        curTo = selTo;
      }
    }
    const span = resolveSourcePreviewSelectAll(ctx.tree, curFrom, curTo);
    if (span) this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
  }

  private handleTouchLongPressStart(clientX: number, clientY: number): boolean {
    const ctx = this.getLiveContext(true);
    if (!ctx) return false;
    this.mouse.stopDrag();
    this.ensureEditorFocus(ctx.view);
    try {
      (this.host.hitRootEl.ownerDocument?.defaultView ?? window).navigator?.vibrate?.(10);
    } catch {
      // Ignore unsupported vibration
    }
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return false;
    const span = resolveSourcePreviewObjectSelection(ctx.tree, hit);
    if (!span) {
      this.dispatchSelection(ctx, ctx.contentFrom + hit, ctx.contentFrom + hit);
      return false;
    }
    this.touchSliding = true;
    this.touchLongPressSeed = { from: span.from, to: span.to };
    this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    return this.touchSliding;
  }

  private handleTouchLongPressMove(clientX: number, clientY: number): void {
    const seed = this.touchLongPressSeed;
    const ctx = seed ? this.getLiveContext(true) : null;
    if (!seed || !ctx) return;
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return;
    if (hit >= seed.from && hit <= seed.to) {
      this.dispatchSelection(ctx, ctx.contentFrom + seed.from, ctx.contentFrom + seed.to);
      return;
    }
    const span = resolveSourcePreviewSelection(ctx.tree, hit < seed.from ? seed.to : seed.from, hit);
    if (span) this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    else this.dispatchSelection(ctx, ctx.contentFrom + seed.from, ctx.contentFrom + seed.to);
  }
}
