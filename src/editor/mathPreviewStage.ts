import { EditorView } from "@codemirror/view";
import { MathTree } from "../parser/types";
import { CaretStop } from "../visual/caretModel";
import {
  collectStrictSourceSelectionRuns,
  resolveSourcePreviewCaret,
  SourcePreviewTokenCaretMode,
} from "../visual/sourcePreviewModel";
import {
  ensureMathJax,
  flushFinishRenderMath,
  getCachedTexDom,
  isMathJaxLoaded,
  renderTexToElement,
} from "./mathJaxCache";
import { MathPreviewPointerController } from "./mathPreviewPointer";
import { computeCaretRect } from "./visual/caretGeometry";
import { computeSelectionOverlay } from "./visual/selectionGeometry";
import { VisualRenderController } from "./visual/visualRenderController";
import { syncRectPool } from "./visual/visualSelectionRenderer";

export interface MathPreviewStagePayload {
  readonly tree: MathTree | null;
  readonly stops: readonly CaretStop[];
  readonly annotatedTex: string | null;
  readonly fallbackTex: string;
  readonly display: boolean;
  readonly showOverlay: boolean;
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
  readonly interactive?: MathPreviewInteractiveOptions;
}

/**
 * Shared live-preview rendering stage for both inline math popups and display block previews.
 * Reuses `VisualRenderController`, `measureVisualGeometry`, `computeCaretRect`, and
 * `computeSelectionOverlay`, smoothly falling back to unannotated TeX when MathJax rejects
 * annotated markup, and scrolling wide formulas horizontally to keep the caret in view.
 */
export class MathPreviewStage {
  readonly stageEl: HTMLElement;
  readonly viewportEl: HTMLElement;
  readonly canvasEl: HTMLElement;
  readonly selectionLayerEl: HTMLElement;
  readonly contentEl: HTMLElement;
  readonly caretEl: HTMLElement;

  private readonly renderer: VisualRenderController;
  private readonly pointer: MathPreviewPointerController | null;
  private selRectEls: HTMLElement[] = [];
  private payload: MathPreviewStagePayload | null = null;
  private lastRenderKey: string | null = null;
  private lastCaretKey: string | null = null;
  private expectingAnnotated = false;
  private annotatedActive = false;
  private rendered = false;
  private fallbackSeq = 0;
  private destroyed = false;

  constructor(
    hostEl: HTMLElement,
    private readonly options: MathPreviewStageOptions
  ) {
    this.stageEl = hostEl.createDiv({
      cls: `sl-preview-stage ${options.display ? "sl-preview-block" : "sl-preview-inline"}`,
    });
    this.viewportEl = this.stageEl.createDiv({ cls: "sl-preview-viewport" });
    this.canvasEl = this.viewportEl.createDiv({ cls: "sl-preview-canvas" });
    this.selectionLayerEl = this.canvasEl.createSpan({
      cls: "sl-preview-selection-layer",
      attr: { "aria-hidden": "true" },
    });
    this.contentEl = this.canvasEl.createDiv({ cls: "sl-preview-content" });
    this.caretEl = this.canvasEl.createSpan({
      cls: "sl-preview-caret",
      attr: { "aria-hidden": "true" },
    });

    this.renderer = new VisualRenderController({
      root: this.canvasEl,
      contentEl: this.contentEl,
      isBlockWidget: true,
      getOriginEl: () => this.selectionLayerEl,
      getObserveTargets: () => [
        this.canvasEl,
        this.viewportEl,
        ...(options.observeTargets ?? []),
      ],
      onGeometryUpdated: () => {
        if (this.destroyed || !this.expectingAnnotated) return;
        this.annotatedActive = true;
        this.rendered = true;
        this.syncInteractiveState();
        this.syncOverlay();
        this.options.onLayoutChanged?.();
      },
      onRenderFailed: () => {
        if (this.destroyed || !this.payload) return;
        this.renderFallback(this.payload.fallbackTex, this.payload.display);
      },
    });

    this.pointer = options.interactive
      ? new MathPreviewPointerController({
          hitRootEl: options.interactive.hitRootEl ?? this.stageEl,
          viewportEl: this.viewportEl,
          canvasEl: this.canvasEl,
          allowScrollbarBypass: options.interactive.allowScrollbarBypass,
          getOriginRect: () => this.selectionLayerEl.getBoundingClientRect(),
          getContext: () => {
            const p = this.payload;
            if (
              this.destroyed ||
              !this.annotatedActive ||
              !p ||
              !p.showOverlay ||
              !p.tree ||
              p.contentFrom === undefined ||
              p.contentTo === undefined
            ) {
              return null;
            }
            const geom = this.renderer.ensureGeometry();
            if (!geom) return null;
            return {
              view: options.interactive!.view,
              tree: p.tree,
              stops: p.stops,
              geom,
              contentFrom: p.contentFrom,
              contentTo: p.contentTo,
            };
          },
        })
      : null;
  }

  hasRenderedContent(): boolean {
    return this.rendered;
  }

  invalidateGeometry(): void {
    if (this.destroyed) return;
    if (this.annotatedActive) {
      this.renderer.invalidateGeometry();
    }
  }

  sync(next: MathPreviewStagePayload): void {
    if (this.destroyed) return;
    const prev = this.payload;
    const regionMoved =
      prev !== null &&
      (prev.contentFrom !== next.contentFrom || prev.contentTo !== next.contentTo);
    this.payload = next;

    const useAnnotated = next.showOverlay && next.annotatedTex !== null;
    const renderKey = useAnnotated
      ? `a:${next.display ? 1 : 0}:${next.annotatedTex}`
      : `f:${next.display ? 1 : 0}:${next.fallbackTex}`;

    if (renderKey !== this.lastRenderKey) {
      this.pointer?.stopDrag();
      this.lastRenderKey = renderKey;
      this.lastCaretKey = null;
      if (useAnnotated && next.annotatedTex !== null) {
        this.fallbackSeq++;
        this.expectingAnnotated = true;
        this.renderer.render(next.annotatedTex, next.display);
        if (this.contentEl.childElementCount > 0) {
          this.rendered = true;
        }
      } else {
        this.expectingAnnotated = false;
        this.renderer.cancelPendingRender();
        this.renderFallback(next.fallbackTex, next.display);
      }
      this.syncInteractiveState();
      return;
    }

    if (regionMoved) {
      this.pointer?.stopDrag();
    }
    this.syncInteractiveState();

    if (this.annotatedActive) {
      this.syncOverlay();
    } else {
      this.clearOverlay();
    }
  }

  syncSelectionOnly(
    selAnchor: number,
    selHead: number,
    hasFocus: boolean,
    tokenCaretMode: SourcePreviewTokenCaretMode
  ): void {
    if (this.destroyed || !this.payload) return;
    if (
      this.payload.selAnchor === selAnchor &&
      this.payload.selHead === selHead &&
      this.payload.hasFocus === hasFocus &&
      this.payload.tokenCaretMode === tokenCaretMode
    ) {
      return;
    }
    this.payload = {
      ...this.payload,
      selAnchor,
      selHead,
      hasFocus,
      tokenCaretMode,
    };
    if (this.annotatedActive) {
      this.syncOverlay();
    } else {
      this.clearOverlay();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.fallbackSeq++;
    this.pointer?.destroy();
    this.stageEl.classList.remove("is-interactive");
    const hitRoot = this.options.interactive?.hitRootEl;
    if (hitRoot && hitRoot !== this.stageEl) {
      hitRoot.classList.remove("is-interactive");
    }
    this.renderer.destroy();
    this.clearOverlay();
    this.payload = null;
  }

  private syncInteractiveState(): void {
    const p = this.payload;
    const active = Boolean(
      this.pointer &&
        this.annotatedActive &&
        p?.showOverlay &&
        p.tree &&
        p.contentFrom !== undefined &&
        p.contentTo !== undefined
    );
    this.stageEl.classList.toggle("is-interactive", active);
    const hitRoot = this.options.interactive?.hitRootEl;
    if (hitRoot && hitRoot !== this.stageEl) {
      hitRoot.classList.toggle("is-interactive", active);
    }
    if (!active) {
      this.pointer?.stopDrag();
    }
  }

  private renderFallback(tex: string, display: boolean): void {
    const seq = ++this.fallbackSeq;
    this.expectingAnnotated = false;
    this.annotatedActive = false;
    this.syncInteractiveState();
    this.renderer.cancelPendingRender();
    this.clearOverlay();

    const apply = (): void => {
      if (this.destroyed || seq !== this.fallbackSeq) return;
      this.contentEl.replaceChildren();
      const res = renderTexToElement(this.contentEl, tex, display);
      this.rendered = true;
      if (!res.ok) {
        this.contentEl.createSpan({
          cls: "struct-latex-inline-preview-error",
          text: res.error ?? "",
        });
        this.options.onLayoutChanged?.();
        return;
      }
      if (!res.cached) {
        void flushFinishRenderMath()
          .then(() => {
            if (!this.destroyed && seq === this.fallbackSeq && this.stageEl.isConnected) {
              this.options.onLayoutChanged?.();
            }
          })
          .catch(() => {});
      }
      this.options.onLayoutChanged?.();
    };

    if (isMathJaxLoaded()) {
      const cached = getCachedTexDom(tex, display);
      if (cached) {
        this.contentEl.replaceChildren(cached);
        this.rendered = true;
        this.options.onLayoutChanged?.();
        return;
      }
      const win = this.stageEl.ownerDocument.defaultView ?? window;
      win.requestAnimationFrame(apply);
      return;
    }

    void ensureMathJax()
      .then(apply)
      .catch(() => {});
  }

  private clearOverlay(): void {
    this.caretEl.classList.remove("is-positioned", "is-approx", "sl-caret-blink");
    this.stageEl.classList.remove("has-selection", "is-focused");
    this.lastCaretKey = null;
    if (this.selRectEls.length > 0) {
      this.selectionLayerEl.replaceChildren();
      this.selRectEls = [];
    }
  }

  private syncOverlay(): void {
    const p = this.payload;
    if (!p || !p.showOverlay || !p.tree || !this.stageEl.isConnected) {
      this.clearOverlay();
      return;
    }

    const geom = this.renderer.ensureGeometry();
    if (!geom) return;

    const isSelection = p.selAnchor !== p.selHead;
    this.stageEl.classList.toggle("is-focused", p.hasFocus);
    this.stageEl.classList.toggle("has-selection", isSelection);

    if (isSelection) {
      this.caretEl.classList.remove("is-positioned", "is-approx", "sl-caret-blink");
      this.lastCaretKey = null;

      const selFrom = Math.min(p.selAnchor, p.selHead);
      const selTo = Math.max(p.selAnchor, p.selHead);
      const runs = collectStrictSourceSelectionRuns(p.tree, selFrom, selTo);
      const overlay = computeSelectionOverlay(runs, p.stops, selFrom, selTo, geom);

      if (!overlay) {
        if (this.selRectEls.length > 0) {
          this.selectionLayerEl.replaceChildren();
          this.selRectEls = [];
        }
        return;
      }

      syncRectPool(this.selectionLayerEl, this.selRectEls, "sl-preview-sel-rect", overlay.rects);
      const scrollX = p.selHead >= p.selAnchor ? overlay.endAnchor.x : overlay.startAnchor.x;
      this.scrollXIntoView(scrollX, scrollX);
      return;
    }

    if (this.selRectEls.length > 0) {
      this.selectionLayerEl.replaceChildren();
      this.selRectEls = [];
    }

    if (!p.hasFocus) {
      this.caretEl.classList.remove("is-positioned", "is-approx", "sl-caret-blink");
      this.lastCaretKey = null;
      return;
    }

    const resolved = resolveSourcePreviewCaret(p.tree, p.stops, p.selHead, p.tokenCaretMode);
    if (!resolved) {
      this.caretEl.classList.remove("is-positioned", "is-approx", "sl-caret-blink");
      this.lastCaretKey = null;
      return;
    }

    const rect = computeCaretRect(resolved.stop, geom);
    this.caretEl.style.setProperty("--sl-caret-x", `${rect.left}px`);
    this.caretEl.style.setProperty("--sl-caret-y", `${rect.top}px`);
    this.caretEl.style.setProperty("--sl-caret-h", `${rect.height}px`);
    this.caretEl.style.setProperty("--sl-caret-w", `${rect.width}px`);
    this.caretEl.classList.add("is-positioned");
    this.caretEl.classList.toggle("is-approx", resolved.approx);

    const caretKey = `${rect.left.toFixed(1)}:${rect.top.toFixed(1)}:${rect.height.toFixed(1)}:${resolved.approx ? 1 : 0}`;
    if (caretKey !== this.lastCaretKey) {
      this.lastCaretKey = caretKey;
      this.caretEl.classList.remove("sl-caret-blink");
      void this.caretEl.offsetWidth;
      this.caretEl.classList.add("sl-caret-blink");
    }

    this.scrollXIntoView(rect.left, rect.left + rect.width);
  }

  private scrollXIntoView(targetLeft: number, targetRight: number): void {
    const vp = this.viewportEl;
    const maxScroll = vp.scrollWidth - vp.clientWidth;
    if (maxScroll <= 1 || vp.clientWidth <= 0) return;

    const margin = Math.min(24, vp.clientWidth * 0.2);
    const curLeft = vp.scrollLeft;
    if (targetLeft < curLeft + margin) {
      vp.scrollLeft = Math.max(0, targetLeft - margin);
    } else if (targetRight > curLeft + vp.clientWidth - margin) {
      vp.scrollLeft = Math.min(maxScroll, targetRight - vp.clientWidth + margin);
    }
  }
}
