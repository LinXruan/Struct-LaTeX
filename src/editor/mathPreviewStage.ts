import { EditorView } from "@codemirror/view";
import { MathTree } from "../parser/types";
import { CaretStop } from "../visual/caretModel";
import { SourcePreviewTokenCaretMode } from "../visual/sourcePreviewModel";
import { ensureMathJax, flushFinishRenderMath, isMathJaxLoaded, renderTexToElement } from "./mathJaxCache";
import {
  clearPreviewOverlay,
  createPreviewStageDom,
  PreviewOverlayState,
  PreviewStageDom,
  renderPreviewFallbackDom,
  syncPreviewOverlay,
} from "./mathPreviewOverlay";
import { MathPreviewPointerContext, MathPreviewPointerController } from "./mathPreviewPointer";
import { VisualRenderController, VisualRenderMathJaxDeps } from "./visual/visualRenderController";

export interface MathPreviewStagePayload {
  readonly tree: MathTree | null;
  readonly stops: readonly CaretStop[];
  readonly annotatedTex: string | null;
  readonly fallbackTex: string;
  readonly display: boolean;
  readonly showOverlay: boolean;
  readonly allowInteraction?: boolean;
  readonly hasFocus: boolean;
  readonly selAnchor: number;
  readonly selHead: number;
  readonly tokenCaretMode: SourcePreviewTokenCaretMode;
  readonly contentFrom?: number;
  readonly contentTo?: number;
}

export interface MathPreviewInteractiveOptions {
  readonly view: EditorView;
  readonly hitRootEl?: HTMLElement;
  readonly allowScrollbarBypass: boolean;
}

export interface MathPreviewStageOptions {
  readonly display: boolean;
  readonly observeTargets?: readonly (Element | null | undefined)[];
  readonly onLayoutChanged?: () => void;
  readonly onRenderPending?: () => void;
  readonly interactive?: MathPreviewInteractiveOptions;
  readonly mathJax?: VisualRenderMathJaxDeps;
}

type StageRenderState = "idle" | "pending" | "annotated" | "fallback";

const DEFAULT_STAGE_MATHJAX: VisualRenderMathJaxDeps = {
  isMathJaxLoaded, ensureMathJax, renderTexToElement, flushFinishRenderMath,
};

/**
 * Shared live-preview stage for inline popups and display blocks: 4-state render machine,
 * rAF edit coalescing, synchronous loaded fallback, overlay sync, and pointer interaction.
 */
export class MathPreviewStage {
  private readonly dom: PreviewStageDom;
  private readonly overlayState: PreviewOverlayState = { selRectEls: [], lastCaretKey: null };
  private readonly mathJax: VisualRenderMathJaxDeps;
  private readonly renderer: VisualRenderController;
  private readonly pointer: MathPreviewPointerController | null;
  private payload: MathPreviewStagePayload | null = null;
  private lastRenderKey: string | null = null;
  private renderState: StageRenderState = "idle";
  private expectingAnnotated = false;
  private pendingNotified = false;
  private renderRafId: number | null = null;
  private renderRafWin: Window | null = null;
  private fallbackSeq = 0;
  private destroyed = false;

  constructor(hostEl: HTMLElement, private readonly options: MathPreviewStageOptions) {
    this.dom = createPreviewStageDom(hostEl, options.display);
    this.mathJax = options.mathJax ?? DEFAULT_STAGE_MATHJAX;
    this.renderer = new VisualRenderController(
      {
        root: this.dom.canvasEl,
        contentEl: this.dom.contentEl,
        isBlockWidget: true,
        getWindow: () => this.getWindow() ?? window,
        getOriginEl: () => this.dom.selectionLayerEl,
        getObserveTargets: () => [this.dom.canvasEl, this.dom.viewportEl, ...(options.observeTargets ?? [])],
        onGeometryUpdated: () => {
          if (this.destroyed || !this.expectingAnnotated || this.renderer.getGeometry() === null) return;
          this.renderState = "annotated";
          this.pendingNotified = false;
          this.syncInteractiveState();
          this.syncOverlay();
          this.options.onLayoutChanged?.();
        },
        onRenderFailed: () => {
          if (!this.destroyed && this.payload) this.renderFallback(this.payload.fallbackTex, this.payload.display);
        },
      },
      this.mathJax
    );
    const interactive = options.interactive;
    this.pointer = interactive
      ? new MathPreviewPointerController({
          hitRootEl: interactive.hitRootEl ?? this.dom.stageEl,
          viewportEl: this.dom.viewportEl,
          canvasEl: this.dom.canvasEl,
          allowScrollbarBypass: interactive.allowScrollbarBypass,
          getOriginRect: () => this.dom.selectionLayerEl.getBoundingClientRect(),
          getContext: (allowMeasure) => this.buildPointerContext(interactive.view, allowMeasure),
        })
      : null;
  }

  get stageEl(): HTMLElement { return this.dom.stageEl; }
  get viewportEl(): HTMLElement { return this.dom.viewportEl; }
  get canvasEl(): HTMLElement { return this.dom.canvasEl; }
  get selectionLayerEl(): HTMLElement { return this.dom.selectionLayerEl; }
  get contentEl(): HTMLElement { return this.dom.contentEl; }
  get caretEl(): HTMLElement { return this.dom.caretEl; }

  hasRenderedContent(): boolean {
    return this.renderState === "annotated" || this.renderState === "fallback";
  }

  invalidateGeometry(): void {
    if (!this.destroyed && this.renderState === "annotated") this.renderer.invalidateGeometry();
  }

  sync(next: MathPreviewStagePayload): void {
    if (this.destroyed) return;
    const prev = this.payload;
    const switchedFormula = prev !== null && prev.contentFrom !== next.contentFrom;
    const regionMoved = prev !== null && (switchedFormula || prev.contentTo !== next.contentTo);
    this.payload = next;
    if (switchedFormula) this.dom.viewportEl.scrollLeft = 0;

    const useAnnotated = next.showOverlay && next.annotatedTex !== null;
    const renderKey = `${useAnnotated ? "a" : "f"}:${next.display ? 1 : 0}:${useAnnotated ? next.annotatedTex : next.fallbackTex}`;
    if (renderKey !== this.lastRenderKey) {
      this.cancelScheduledRender();
      this.pointer?.stopDrag();
      this.lastRenderKey = renderKey;
      this.renderState = "pending";
      this.expectingAnnotated = useAnnotated;
      clearPreviewOverlay(this.dom, this.overlayState);
      this.syncInteractiveState();
      if (prev === null || switchedFormula) {
        this.commitRender();
        this.notifyRenderPending();
      } else {
        this.scheduleCommitRender();
      }
      return;
    }

    if (regionMoved) this.pointer?.stopDrag();
    this.syncInteractiveState();
    if (this.renderState === "annotated") this.syncOverlay();
    else clearPreviewOverlay(this.dom, this.overlayState);
  }

  syncSelectionOnly(
    selAnchor: number,
    selHead: number,
    hasFocus: boolean,
    tokenCaretMode: SourcePreviewTokenCaretMode
  ): void {
    if (this.destroyed || !this.payload) return;
    const p = this.payload;
    const unchanged =
      p.selAnchor === selAnchor && p.selHead === selHead && p.hasFocus === hasFocus && p.tokenCaretMode === tokenCaretMode;
    if (!unchanged) this.payload = { ...p, selAnchor, selHead, hasFocus, tokenCaretMode };
    this.syncInteractiveState();
    if (unchanged) return;
    if (this.renderState === "annotated") this.syncOverlay();
    else clearPreviewOverlay(this.dom, this.overlayState);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelScheduledRender();
    this.fallbackSeq++;
    this.renderState = "idle";
    this.expectingAnnotated = false;
    this.pendingNotified = false;
    this.pointer?.destroy();
    this.toggleInteractiveClass(false);
    this.renderer.destroy();
    clearPreviewOverlay(this.dom, this.overlayState);
    this.payload = null;
  }

  private buildPointerContext(view: EditorView, allowMeasure: boolean): MathPreviewPointerContext | null {
    const p = this.payload;
    if (
      this.destroyed || this.renderState !== "annotated" || !p?.showOverlay ||
      p.allowInteraction === false || !p.tree || p.contentFrom === undefined || p.contentTo === undefined
    ) return null;
    const geom = allowMeasure ? this.renderer.ensureGeometry() : this.renderer.getGeometry();
    return geom
      ? { view, tree: p.tree, stops: p.stops, geom, contentFrom: p.contentFrom, contentTo: p.contentTo, allowInteraction: p.allowInteraction }
      : null;
  }

  private getWindow(): Window | null {
    return this.dom.stageEl.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  }

  private commitRender(): void {
    const p = this.payload;
    if (this.destroyed || !p) return;
    if (p.showOverlay && p.annotatedTex !== null) {
      this.fallbackSeq++;
      this.expectingAnnotated = true;
      this.renderer.render(p.annotatedTex, p.display);
      this.syncInteractiveState();
      return;
    }
    this.expectingAnnotated = false;
    this.renderer.cancelPendingRender();
    this.renderFallback(p.fallbackTex, p.display);
  }

  private scheduleCommitRender(): void {
    const win = this.getWindow();
    if (!win || typeof win.requestAnimationFrame !== "function") {
      this.commitRender();
      this.notifyRenderPending();
      return;
    }
    this.renderRafWin = win;
    this.renderRafId = win.requestAnimationFrame(() => {
      this.renderRafId = null;
      this.renderRafWin = null;
      if (!this.destroyed) this.commitRender();
    });
  }

  private notifyRenderPending(): void {
    if (this.destroyed || this.renderState !== "pending" || this.pendingNotified) return;
    this.pendingNotified = true;
    this.options.onRenderPending?.();
  }

  private cancelScheduledRender(): void {
    if (this.renderRafId === null) return;
    (this.renderRafWin ?? this.getWindow())?.cancelAnimationFrame?.(this.renderRafId);
    this.renderRafId = null;
    this.renderRafWin = null;
  }

  private toggleInteractiveClass(active: boolean): void {
    this.dom.stageEl.classList.toggle("is-interactive", active);
    const hitRoot = this.options.interactive?.hitRootEl;
    if (hitRoot && hitRoot !== this.dom.stageEl) hitRoot.classList.toggle("is-interactive", active);
  }

  private syncInteractiveState(): void {
    const active = Boolean(this.pointer?.canInteract());
    this.toggleInteractiveClass(active);
    if (!active) this.pointer?.stopDrag();
  }

  private renderFallback(tex: string, display: boolean): void {
    const seq = ++this.fallbackSeq;
    this.expectingAnnotated = false;
    this.renderState = "pending";
    this.renderer.cancelPendingRender();
    clearPreviewOverlay(this.dom, this.overlayState);
    this.syncInteractiveState();

    const apply = (): void => {
      if (this.destroyed || seq !== this.fallbackSeq) return;
      renderPreviewFallbackDom(
        this.dom, tex, display, this.mathJax, () => !this.destroyed && seq === this.fallbackSeq, this.options.onLayoutChanged
      );
      this.renderState = "fallback";
      this.pendingNotified = false;
      this.syncInteractiveState();
      this.options.onLayoutChanged?.();
    };

    if (this.mathJax.isMathJaxLoaded()) { apply(); return; }
    this.notifyRenderPending();
    void this.mathJax.ensureMathJax().then(apply).catch(() => {});
  }

  private syncOverlay(): void {
    syncPreviewOverlay(
      this.dom, this.overlayState, this.payload, () => this.renderer.ensureGeometry(), !(this.pointer?.isPointerInteracting() ?? false)
    );
  }
}
