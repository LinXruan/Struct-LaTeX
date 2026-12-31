import { EditorView } from "@codemirror/view";
import { MathTree } from "../parser/types";
import { CaretStop } from "../visual/caretModel";
import {
  resolveSourcePreviewObjectSelection,
  resolveSourcePreviewSelectAll,
  resolveSourcePreviewSelection,
  resolveSourcePreviewShiftSelection,
} from "../visual/sourcePreviewSelection";
import { hitTestCaretStop } from "./visual/caretGeometry";
import { MeasuredGeometry } from "./visual/geometryMap";
import { MathMouseController } from "./visual/mathMouseController";

export interface MathPreviewPointerContext {
  readonly view: EditorView;
  readonly tree: MathTree;
  readonly stops: readonly CaretStop[];
  readonly geom: MeasuredGeometry;
  readonly contentFrom: number;
  readonly contentTo: number;
}

export interface MathPreviewPointerHost {
  readonly hitRootEl: HTMLElement;
  readonly viewportEl: HTMLElement;
  readonly canvasEl: HTMLElement;
  readonly allowScrollbarBypass: boolean;
  readonly getOriginRect: () => DOMRect;
  readonly getContext: () => MathPreviewPointerContext | null;
}

/**
 * Thin source-preview adapter over the shared `MathMouseController`:
 * preserves/restores `view.contentDOM` focus, bypasses native block-preview scrollbars,
 * maps clicks and drags into trailing-space-trimmed CM6 selections without viewport jumps,
 * and cleans up cleanly on formula changes or unannotated fallbacks.
 */
export class MathPreviewPointerController {
  private readonly mouse: MathMouseController;
  private readonly onClick: (event: MouseEvent) => void;

  constructor(private readonly host: MathPreviewPointerHost) {
    this.mouse = new MathMouseController({
      getWindow: () => this.host.hitRootEl.ownerDocument.defaultView ?? window,
      shouldIgnoreMouseDown: (event) => this.shouldIgnoreEvent(event),
      onMouseDownAccepted: () => {
        const ctx = this.getLiveContext();
        if (ctx) this.ensureEditorFocus(ctx.view);
      },
      onShiftClick: (x, y) => this.handleShiftClick(x, y),
      onDoubleClick: (x, y) => this.handleDoubleClick(x, y),
      onTripleClick: (x, y) => this.handleTripleClick(x, y),
      hitStopOffset: (x, y) => this.hitStopOffset(x, y),
      dispatchCollapsed: (relOffset) => {
        const ctx = this.getLiveContext();
        if (ctx) this.dispatchSelection(ctx, ctx.contentFrom + relOffset, ctx.contentFrom + relOffset);
      },
      selectToPoint: (anchorRel, x, y) => this.selectToPoint(anchorRel, x, y),
      getAutoScrollViewport: () => this.host.viewportEl,
    });

    this.mouse.bind(this.host.hitRootEl);

    // Fallback for mobile WebViews that only honor `.focus()` during `click`.
    this.onClick = (event: MouseEvent): void => {
      if (event.button !== 0 || this.shouldIgnoreEvent(event)) return;
      const ctx = this.getLiveContext();
      if (!ctx) return;
      event.stopPropagation();
      this.ensureEditorFocus(ctx.view);
    };
    this.host.hitRootEl.addEventListener("click", this.onClick);
  }

  stopDrag(): void {
    this.mouse.stopDrag();
  }

  destroy(): void {
    this.mouse.destroy();
    this.host.hitRootEl.removeEventListener("click", this.onClick);
  }

  private isScrollbarTarget(target: Node | null): boolean {
    if (!this.host.allowScrollbarBypass) return false;
    const vp = this.host.viewportEl;
    if (vp.scrollWidth <= vp.clientWidth) return false;
    return !target || !this.host.canvasEl.contains(target);
  }

  private shouldIgnoreEvent(event: MouseEvent): boolean {
    if (event.ctrlKey || event.metaKey || event.altKey) return true;
    if (this.isScrollbarTarget(event.target as Node | null)) return true;
    return this.getLiveContext() === null;
  }

  private getLiveContext(): MathPreviewPointerContext | null {
    const ctx = this.host.getContext();
    if (!ctx) return null;
    const { view, stops, contentFrom, contentTo } = ctx;
    if (stops.length === 0 || view.state.readOnly || view.composing) return null;
    if (contentFrom < 0 || contentTo < contentFrom || contentTo > view.state.doc.length) {
      return null;
    }
    return ctx;
  }

  private ensureEditorFocus(view: EditorView): void {
    if (!view.hasFocus && view.dom.isConnected && !view.state.readOnly) {
      view.contentDOM.focus({ preventScroll: true });
    }
  }

  private hitStopOffset(clientX: number, clientY: number): number | null {
    const ctx = this.getLiveContext();
    if (!ctx) return null;
    const idx = hitTestCaretStop(
      ctx.stops,
      ctx.geom,
      this.host.getOriginRect(),
      clientX,
      clientY
    );
    return idx >= 0 ? ctx.stops[idx].offset : null;
  }

  private dispatchSelection(
    ctx: MathPreviewPointerContext,
    rawAnchor: number,
    rawHead: number
  ): void {
    const docLen = ctx.view.state.doc.length;
    const anchor = Math.max(0, Math.min(docLen, rawAnchor));
    const head = Math.max(0, Math.min(docLen, rawHead));
    const sel = ctx.view.state.selection;
    if (sel.ranges.length === 1 && sel.main.anchor === anchor && sel.main.head === head) {
      return;
    }
    ctx.view.dispatch({
      selection: anchor === head ? { anchor } : { anchor, head },
      scrollIntoView: false,
      userEvent: "select.pointer",
    });
  }

  private selectToPoint(anchorRel: number, clientX: number, clientY: number): void {
    const ctx = this.getLiveContext();
    if (!ctx) return;
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return;
    if (hit === anchorRel) {
      this.dispatchSelection(ctx, ctx.contentFrom + anchorRel, ctx.contentFrom + anchorRel);
      return;
    }
    const span = resolveSourcePreviewSelection(ctx.tree, anchorRel, hit);
    if (span) {
      this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    } else {
      this.dispatchSelection(ctx, ctx.contentFrom + anchorRel, ctx.contentFrom + anchorRel);
    }
  }

  private handleShiftClick(clientX: number, clientY: number): void {
    const ctx = this.getLiveContext();
    if (!ctx) return;
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return;

    const main = ctx.view.state.selection.main;
    if (main.anchor < ctx.contentFrom || main.anchor > ctx.contentTo) {
      this.dispatchSelection(ctx, main.anchor, ctx.contentFrom + hit);
      return;
    }

    const span = resolveSourcePreviewShiftSelection(
      ctx.tree,
      ctx.stops,
      main.anchor - ctx.contentFrom,
      hit
    );
    if (span) {
      this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    } else {
      this.dispatchSelection(ctx, ctx.contentFrom + hit, ctx.contentFrom + hit);
    }
  }

  private handleDoubleClick(clientX: number, clientY: number): void {
    const ctx = this.getLiveContext();
    if (!ctx) return;
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return;

    const span = resolveSourcePreviewObjectSelection(ctx.tree, hit);
    if (span) {
      this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    }
  }

  private handleTripleClick(clientX: number, clientY: number): void {
    const ctx = this.getLiveContext();
    if (!ctx) return;
    const hit = this.hitStopOffset(clientX, clientY);
    if (hit === null) return;

    const main = ctx.view.state.selection.main;
    const insideFormula =
      !main.empty && main.from >= ctx.contentFrom && main.to <= ctx.contentTo;
    const curFrom = insideFormula ? main.from - ctx.contentFrom : hit;
    const curTo = insideFormula ? main.to - ctx.contentFrom : hit;

    const span = resolveSourcePreviewSelectAll(ctx.tree, curFrom, curTo);
    if (span) {
      this.dispatchSelection(ctx, ctx.contentFrom + span.anchor, ctx.contentFrom + span.head);
    }
  }
}
