import {
  ensureMathJax,
  flushFinishRenderMath,
  isMathJaxLoaded,
  MathJaxContainerLike,
  RenderTexOptions,
  RenderTexResult,
  renderTexToElement,
} from "../mathJaxCache";
import {
  MeasuredGeometry,
  measureVisualGeometry,
  translateMeasuredGeometry,
} from "./geometryMap";

export interface VisualRenderMathJaxDeps {
  isMathJaxLoaded: () => boolean;
  ensureMathJax: () => Promise<void>;
  renderTexToElement: (
    targetEl: MathJaxContainerLike<HTMLElement>,
    tex: string,
    display: boolean,
    options?: RenderTexOptions
  ) => RenderTexResult;
  flushFinishRenderMath: () => Promise<void>;
}

const DEFAULT_MATHJAX_DEPS: VisualRenderMathJaxDeps = {
  isMathJaxLoaded,
  ensureMathJax,
  renderTexToElement,
  flushFinishRenderMath,
};

interface WindowWithResizeObserver extends Window {
  ResizeObserver?: typeof ResizeObserver;
}

export interface VisualRenderHost {
  readonly root: HTMLElement;
  readonly contentEl: HTMLElement;
  readonly isBlockWidget: boolean;
  getWindow?: () => Window;
  getOriginEl: () => HTMLElement;
  getObserveTargets: () => readonly (Element | null | undefined)[];
  onGeometryUpdated: (allowConsumeClick: boolean) => void;
  onRenderFailed: () => void;
}

function isHiddenZeroLayout(el: Element): boolean {
  if (typeof el.getClientRects !== "function") return false;
  if (el.getClientRects().length > 0) return false;
  const rect = el.getBoundingClientRect();
  return rect.width === 0 && rect.height === 0;
}

function hasMerror(node: HTMLElement | null): boolean {
  if (!node) return false;
  if (node.tagName?.toLowerCase() === "mjx-merror") return true;
  return (node.querySelector?.("mjx-merror") ?? null) !== null;
}

/**
 * Owns MathJax rendering, monotonic generation-token (`renderSeq`) cancellation,
 * error-isolated offscreen staging, scroll/resize relayout coalescing, and offscreen
 * zero-rect geometry protection for a single mounted visual/preview stage.
 */
export class VisualRenderController {
  private resizeObserver: ResizeObserver | null = null;
  private observedWin: Window | null = null;
  private renderedTex: string | null = null;
  private renderedDisplay: boolean | null = null;
  private geom: MeasuredGeometry | null = null;
  private measuredScroll = { left: 0, top: 0 };
  private relayoutRafId: number | null = null;
  private relayoutRafWin: Window | null = null;
  private pendingRelayout: "scroll" | "full" | null = null;
  private renderSeq = 0;
  private hasSettledOnce = false;
  private destroyed = false;

  constructor(
    private readonly host: VisualRenderHost,
    private readonly mathJax: VisualRenderMathJaxDeps = DEFAULT_MATHJAX_DEPS
  ) {
    this.ensureResizeObserver();
  }

  hasSameRender(annotatedTex: string, isBlock: boolean): boolean {
    return this.renderedTex === annotatedTex && this.renderedDisplay === isBlock;
  }

  getGeometry(): MeasuredGeometry | null {
    return this.geom;
  }

  ensureGeometry(): MeasuredGeometry | null {
    if (!this.host.root.isConnected) return this.geom;
    if (!this.geom || this.pendingRelayout === "full") {
      return this.measureGeometryNow();
    }
    if (this.pendingRelayout === "scroll") {
      this.applyScrollTranslation();
    }
    return this.geom;
  }

  measureGeometryNow(): MeasuredGeometry | null {
    this.cancelScheduledRelayout();
    const mjxEl = this.host.contentEl.querySelector("mjx-container");
    if (!mjxEl || isHiddenZeroLayout(this.host.contentEl) || isHiddenZeroLayout(mjxEl)) {
      return this.geom;
    }
    this.measuredScroll = {
      left: this.host.contentEl.scrollLeft,
      top: this.host.contentEl.scrollTop,
    };
    this.geom = measureVisualGeometry(
      this.host.root,
      this.host.contentEl,
      this.host.getOriginEl(),
      { includeAtomicBoxes: !this.host.isBlockWidget }
    );
    return this.geom;
  }

  scheduleRelayout(kind: "scroll" | "full"): void {
    if (this.destroyed || !this.host.root.isConnected || !this.hasSettledOnce) return;
    if (this.pendingRelayout === "full") return;
    this.pendingRelayout = kind;
    if (this.relayoutRafId !== null) return;
    const win = this.getWindow();
    this.relayoutRafWin = win;
    this.relayoutRafId = win.requestAnimationFrame(() => {
      this.relayoutRafId = null;
      this.relayoutRafWin = null;
      const pending = this.pendingRelayout;
      this.pendingRelayout = null;
      if (this.destroyed || !this.host.root.isConnected || !pending) return;
      if (pending === "scroll" && this.geom) {
        this.applyScrollTranslation();
      } else {
        this.measureGeometryNow();
      }
      this.host.onGeometryUpdated(true);
    });
  }

  render(annotatedTex: string, isBlock: boolean): void {
    const seq = ++this.renderSeq;
    const isCurrent = (): boolean => !this.destroyed && seq === this.renderSeq;
    this.ensureResizeObserver();
    this.resetRenderState();

    const apply = (): void => {
      if (!isCurrent()) return;
      let staged: HTMLElement | null = null;
      const stagingSink: MathJaxContainerLike<HTMLElement> = {
        appendChild(node: HTMLElement): HTMLElement {
          staged = node;
          return node;
        },
      };
      const res = this.mathJax.renderTexToElement(stagingSink, annotatedTex, isBlock, {
        skipMountOnError: true,
      });
      if (!res.ok || res.hasError || hasMerror(staged)) {
        this.resetRenderState();
        queueMicrotask(() => {
          if (isCurrent()) this.host.onRenderFailed();
        });
        return;
      }

      this.mountRenderedNode(staged);
      this.renderedTex = annotatedTex;
      this.renderedDisplay = isBlock;
      this.geom = null;

      const finalizeMeasure = (allowConsumeClick: boolean): void => {
        if (!isCurrent() || !this.host.root.isConnected) return;
        this.measureGeometryNow();
        this.host.onGeometryUpdated(allowConsumeClick);
      };

      const scheduleFrame = (): void => {
        if (!isCurrent()) return;
        this.getWindow().requestAnimationFrame(() => {
          if (!isCurrent()) return;
          this.hasSettledOnce = true;
          finalizeMeasure(true);
        });
      };

      if (res.cached && this.host.root.isConnected) {
        this.measureGeometryNow();
        if (this.geom !== null) {
          this.hasSettledOnce = true;
          this.host.onGeometryUpdated(true);
          return;
        }
        this.host.onGeometryUpdated(false);
        scheduleFrame();
        return;
      }

      if (this.host.root.isConnected) finalizeMeasure(false);
      if (!res.cached) {
        void this.mathJax
          .flushFinishRenderMath()
          .catch(() => {})
          .finally(scheduleFrame);
      } else {
        scheduleFrame();
      }
    };

    if (this.mathJax.isMathJaxLoaded()) {
      apply();
      return;
    }
    void this.mathJax.ensureMathJax().then(apply, () => {
      if (!isCurrent()) return;
      this.resetRenderState();
      this.host.onRenderFailed();
    });
  }

  invalidateGeometry(): void {
    this.geom = null;
    this.scheduleRelayout("full");
  }

  cancelPendingRender(): void {
    this.renderSeq++;
    this.resetRenderState();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.renderSeq++;
    this.resetRenderState();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.observedWin = null;
  }

  private resetRenderState(): void {
    this.renderedTex = null;
    this.renderedDisplay = null;
    this.geom = null;
    this.hasSettledOnce = false;
    this.cancelScheduledRelayout();
  }

  private mountRenderedNode(staged: HTMLElement | null): void {
    const contentEl = this.host.contentEl;
    if (typeof contentEl.replaceChildren === "function") {
      if (staged) {
        contentEl.replaceChildren(staged);
      } else {
        contentEl.replaceChildren();
      }
      return;
    }
    while (contentEl.firstChild) {
      contentEl.removeChild(contentEl.firstChild);
    }
    if (staged) {
      contentEl.appendChild(staged);
    }
  }

  private getWindow(): Window {
    return this.host.getWindow?.() ?? this.host.root.ownerDocument?.defaultView ?? window;
  }

  private cancelScheduledRelayout(): void {
    if (this.relayoutRafId !== null) {
      (this.relayoutRafWin ?? this.getWindow()).cancelAnimationFrame(this.relayoutRafId);
      this.relayoutRafId = null;
      this.relayoutRafWin = null;
    }
    this.pendingRelayout = null;
  }

  private applyScrollTranslation(): void {
    this.cancelScheduledRelayout();
    if (!this.geom) return;
    const curLeft = this.host.contentEl.scrollLeft;
    const curTop = this.host.contentEl.scrollTop;
    const dx = this.measuredScroll.left - curLeft;
    const dy = this.measuredScroll.top - curTop;
    this.measuredScroll = { left: curLeft, top: curTop };
    this.geom = translateMeasuredGeometry(this.geom, dx, dy);
  }

  private ensureResizeObserver(): void {
    if (this.destroyed) return;
    const win = this.getWindow() as WindowWithResizeObserver;
    if (this.resizeObserver && this.observedWin === win) return;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.observedWin = null;
    const RoCtor = win.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    if (!RoCtor) return;
    const ro = new RoCtor(() => {
      this.scheduleRelayout("full");
    });
    for (const target of this.host.getObserveTargets()) {
      if (target) ro.observe(target);
    }
    this.resizeObserver = ro;
    this.observedWin = win;
  }
}
