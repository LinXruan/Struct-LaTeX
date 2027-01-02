import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, Rect, repositionTooltips, TooltipView, ViewUpdate } from "@codemirror/view";
import { MathTree } from "../parser/types";
import { CaretStop, collectCaretStops } from "../visual/caretModel";
import { buildAnnotatedRenderTex } from "../visual/renderTexBuilder";
import {
  createTableHostScrollObserver,
  HostScrollObserver,
  resolveHostScrollContainer,
  resolveTableWidgetElement,
} from "./editorHostScroll";
import {
  computeHostVisibleClipRect,
  computeInlineMathPreviewAnchorRect,
  computeInlinePreviewReservePx,
  computeInlinePreviewStrutMarginPx,
  computeInlineTooltipMaxSize,
  HorizontalClampBounds,
  isAnchorIntersectingClip,
  isMultiLinePreviewSpan,
  PreviewAnchorRect,
  resolveFloatingEffectiveSide,
  resolveMarkdownLineContentStartOffset,
  resolveViewportRectSpace,
} from "./inlineMathPreviewLayout";
import { InlinePreviewScrollLedger, StrutApplySample } from "./inlineMathPreviewLedger";
import { InlineMathPreviewTarget } from "./inlineMathPreviewState";
import { MathPreviewStage } from "./mathPreviewStage";
import { analyzeMathRegion } from "./mathRegion";
import { measureElementScale, Scale2D } from "./visual/geometryMap";
import { getVisibleViewportRect } from "./visual/selectionGeometry";

const TOOLTIP_OFFSET_Y = 4;
const RESERVE_TRAILING_MARGIN_CSS = 4;
const RESERVE_CSS_VAR = "--struct-latex-inline-preview-reserve";
const MAX_WIDTH_CSS_VAR = "--struct-latex-inline-preview-max-width";

const OFFSCREEN_RECT: Rect = {
  left: -100_000,
  right: -100_000,
  top: -100_000,
  bottom: -100_000,
};

interface PendingMeasure {
  readonly sample: StrutApplySample;
  readonly effectiveSide: "above" | "below";
  readonly anchorTop: number;
  readonly anchorBottom: number;
  readonly anchorHeightCss: number;
  readonly hostScrollWidthViewport: number;
  readonly hostScrollHeightViewport: number;
  readonly editorScaleY: number;
  readonly tooltipScaleX: number;
  readonly tooltipScaleY: number;
}

interface CachedInlineAnalysis {
  readonly key: string;
  readonly tree: MathTree;
  readonly stops: readonly CaretStop[];
  readonly annotatedTex: string | null;
}

function getOwningWindow(el: HTMLElement): Window {
  return el.ownerDocument?.defaultView ?? window;
}

function syncTooltipFontSize(view: EditorView, dom: HTMLElement): boolean {
  const win = view.dom.ownerDocument?.defaultView;
  const fontSize = win?.getComputedStyle(view.contentDOM).fontSize;
  if (fontSize && dom.style.fontSize !== fontSize) {
    dom.style.fontSize = fontSize;
    return true;
  }
  return false;
}

function measureVisualLineStart(view: EditorView, pos: number, assoc: 1 | -1): Rect | null {
  const boundary = view.moveToLineBoundary(EditorSelection.cursor(pos, assoc), false, true);
  const line = view.state.doc.lineAt(boundary.head);
  if (boundary.head === line.from) {
    const prefixLen = resolveMarkdownLineContentStartOffset(line.text);
    if (prefixLen > 0) {
      const contentPos = Math.min(pos, line.from + prefixLen);
      return view.coordsAtPos(contentPos, 1) ?? view.coordsAtPos(boundary.head, 1);
    }
  }
  return view.coordsAtPos(boundary.head, 1);
}

function resolveLineHorizontalBounds(
  view: EditorView,
  anchorPos: number,
  visualLineStart: Rect | null,
  scrollRect: PreviewAnchorRect,
  editorScaleX: number
): HorizontalClampBounds | null {
  let lineLeft = visualLineStart?.left ?? scrollRect.left;
  let lineRight = scrollRect.right;
  try {
    const domPos = view.domAtPos(anchorPos);
    const node = domPos.node;
    const baseEl = node.nodeType === 1 ? (node as Element) : node.parentElement;
    const lineEl = baseEl?.closest?.(".cm-line") as HTMLElement | null;
    if (lineEl) {
      const rect = lineEl.getBoundingClientRect();
      const win = view.dom.ownerDocument?.defaultView;
      const style = win?.getComputedStyle(lineEl);
      const padLeft = (Number.parseFloat(style?.paddingLeft ?? "0") || 0) * editorScaleX;
      const padRight = (Number.parseFloat(style?.paddingRight ?? "0") || 0) * editorScaleX;
      if (!visualLineStart) lineLeft = rect.left + padLeft;
      lineRight = rect.right - padRight;
    }
  } catch { /* fallback to viewport bounds */ }
  const left = Math.max(scrollRect.left, lineLeft);
  const right = Math.min(scrollRect.right, lineRight);
  return right > left ? { left, right } : null;
}

/**
 * Reusable CM6 `TooltipView` controller for inline math live previews.
 * Uses `resize = false` (avoiding CM6 `knownHeight` poisoning), post-adoption `mount()`
 * initialization for popout windows, scale-normalized geometry, and a conserved strut/scroll
 * ledger via `InlinePreviewScrollLedger`.
 */
export class InlinePreviewTooltipController implements TooltipView {
  readonly dom: HTMLElement;
  readonly offset = { x: 0, y: TOOLTIP_OFFSET_Y };
  readonly resize = false;

  private stage: MathPreviewStage | null = null;
  private hostScrollObserver: HostScrollObserver | null = null;
  private readonly ledger: InlinePreviewScrollLedger;
  private cachedAnalysis: CachedInlineAnalysis | null = null;
  private lastBlockFrom: number | null = null;
  private lastBlockTo: number | null = null;
  private lastAlign: InlineMathPreviewTarget["align"] | null = null;
  private pendingMeasure: PendingMeasure | null = null;
  private repositionRafId: number | null = null;
  private repositionRafWin: Window | null = null;
  private offscreenRafId: number | null = null;
  private offscreenRafWin: Window | null = null;
  private lastAnchorVisible = false;
  private lastMaxHeightCss = "";
  private lastMaxWidthCss = "";
  private visualViewportCleanup: (() => void) | null = null;
  private mounted = false;
  private destroyed = false;

  constructor(
    private readonly view: EditorView,
    private readonly getTarget: (state: EditorState) => InlineMathPreviewTarget | null,
    private readonly occupyLine: boolean
  ) {
    this.dom = createDiv({ cls: "struct-latex-inline-preview-tooltip is-measuring" });
    this.ledger = new InlinePreviewScrollLedger({
      getScrollTop: () => (resolveHostScrollContainer(this.view) ?? this.view.scrollDOM).scrollTop,
      setScrollTop: (next) => {
        const scroller = resolveHostScrollContainer(this.view) ?? this.view.scrollDOM;
        scroller.scrollTop = next;
        return scroller.scrollTop;
      },
      setReserveCssPx: (px) => {
        if (px !== null && px > 0) this.view.dom.style.setProperty(RESERVE_CSS_VAR, `${px}px`);
        else this.view.dom.style.removeProperty(RESERVE_CSS_VAR);
      },
      requestEditorMeasure: () => this.view.requestMeasure(),
    });
  }

  mount(view: EditorView): void {
    if (this.destroyed || this.mounted) return;
    this.mounted = true;
    this.stage = new MathPreviewStage(this.dom, {
      display: false,
      observeTargets: [this.dom],
      onLayoutChanged: () => this.scheduleReposition(),
      onRenderPending: () => {
        if (!this.destroyed) this.dom.addClass("is-measuring");
      },
      interactive: this.occupyLine
        ? { view, hitRootEl: this.dom, allowScrollbarBypass: false }
        : undefined,
    });
    syncTooltipFontSize(view, this.dom);
    this.hostScrollObserver = createTableHostScrollObserver(
      view,
      () => this.scheduleReposition(),
      { includeOwnScroller: false, includeHostScroller: true }
    );
    this.bindVisualViewport();
    const initial = this.getTarget(view.state);
    if (initial) this.syncTarget(view.state, initial);
  }

  update(update: ViewUpdate): void {
    if (this.destroyed || this.view.composing) return;
    this.ensureMounted();
    this.hostScrollObserver?.sync();
    if (update.docChanged) {
      if (this.lastBlockFrom !== null) this.lastBlockFrom = update.changes.mapPos(this.lastBlockFrom, 1);
      if (this.lastBlockTo !== null) this.lastBlockTo = update.changes.mapPos(this.lastBlockTo, -1);
    }
    if (update.geometryChanged && syncTooltipFontSize(update.view, this.dom)) {
      this.stage?.invalidateGeometry();
    }
    if (!update.view.inView && this.stage?.hasRenderedContent()) {
      this.scheduleOffscreenSuspend();
    }
    const target = this.getTarget(update.state);
    if (target) this.syncTarget(update.state, target);
  }

  getCoords(): Rect {
    if (this.destroyed) return OFFSCREEN_RECT;
    this.ensureMounted();
    this.hostScrollObserver?.sync();
    const target = this.getTarget(this.view.state);
    if (!target || !this.stage?.hasRenderedContent()) {
      this.pendingMeasure = null;
      return OFFSCREEN_RECT;
    }

    const startCoords = this.view.coordsAtPos(target.blockFrom, 1);
    const endCoords = this.view.coordsAtPos(target.blockTo, -1);
    const ownScrollRect = this.view.scrollDOM.getBoundingClientRect();
    const hostScroller = resolveHostScrollContainer(this.view) ?? this.view.scrollDOM;
    const isNestedHost = hostScroller !== this.view.scrollDOM;
    const hostScrollRect = isNestedHost ? hostScroller.getBoundingClientRect() : ownScrollRect;
    const tableRect = isNestedHost
      ? (resolveTableWidgetElement(this.view.dom)?.getBoundingClientRect() ?? null)
      : null;
    const visibleClip = computeHostVisibleClipRect(hostScrollRect, tableRect);

    if (!visibleClip || !isAnchorIntersectingClip(startCoords, endCoords, visibleClip)) {
      this.pendingMeasure = null;
      this.lastAnchorVisible = false;
      this.scheduleOffscreenSuspend();
      return OFFSCREEN_RECT;
    }

    const win = getOwningWindow(this.dom);
    const editorScale: Scale2D = measureElementScale(this.view.dom, this.view.scrollDOM, win);
    const tipScale: Scale2D = this.stage
      ? measureElementScale(this.dom, this.stage.canvasEl, win)
      : editorScale;
    const tooltipRect = this.dom.getBoundingClientRect();
    const space = this.readViewportSpace(win);

    let effectiveSide: "above" | "below" = target.position;
    if (!target.occupyLine) {
      const domSide = this.lastAnchorVisible
        ? this.dom.classList.contains("cm-tooltip-above")
          ? "above"
          : this.dom.classList.contains("cm-tooltip-below")
            ? "below"
            : null
        : null;
      const flipped = resolveFloatingEffectiveSide({
        preferredSide: target.position,
        currentDomSide: domSide,
        startCoords,
        endCoords,
        tooltipHeight: tooltipRect.height,
        offsetY: TOOLTIP_OFFSET_Y,
        space,
      });
      if (!flipped) {
        this.pendingMeasure = null;
        this.lastAnchorVisible = false;
        return OFFSCREEN_RECT;
      }
      effectiveSide = flipped;
    }

    const multiLine = Boolean(
      startCoords && endCoords && isMultiLinePreviewSpan(startCoords, endCoords)
    );
    const firstLineStartCoords =
      startCoords && (multiLine || !endCoords || effectiveSide === "above")
        ? measureVisualLineStart(this.view, target.blockFrom, 1)
        : null;
    const lastLineStartCoords =
      endCoords && (multiLine || !startCoords || effectiveSide === "below")
        ? measureVisualLineStart(this.view, target.blockTo, -1)
        : null;

    const lineClipRect = isNestedHost
      ? (computeHostVisibleClipRect(ownScrollRect, visibleClip) ?? visibleClip)
      : ownScrollRect;
    const anchorPos = effectiveSide === "above" ? target.blockFrom : target.blockTo;
    const anchorLineStart = effectiveSide === "above" ? firstLineStartCoords : lastLineStartCoords;
    const clampBounds = resolveLineHorizontalBounds(
      this.view,
      anchorPos,
      anchorLineStart,
      lineClipRect,
      editorScale.scaleX
    );

    const anchorRect = computeInlineMathPreviewAnchorRect({
      startCoords,
      endCoords,
      firstLineStartCoords,
      lastLineStartCoords,
      position: effectiveSide,
      align: target.align,
      tooltipWidth: tooltipRect.width,
      clampBounds,
      fallbackClampBounds: { left: hostScrollRect.left, right: hostScrollRect.right },
    });

    if (!anchorRect) {
      this.pendingMeasure = null;
      this.lastAnchorVisible = false;
      this.scheduleOffscreenSuspend();
      return OFFSCREEN_RECT;
    }

    this.cancelOffscreenSuspend();
    this.lastAnchorVisible = true;
    const sampleAnchor = effectiveSide === "above" ? (startCoords ?? endCoords!) : (endCoords ?? startCoords!);
    const anchorHeightCss = (sampleAnchor.bottom - sampleAnchor.top) / editorScale.scaleY;
    const tooltipHeightCss = tooltipRect.height / editorScale.scaleY;
    const offsetYCss = TOOLTIP_OFFSET_Y / editorScale.scaleY;
    const pocketCssPx = target.occupyLine
      ? computeInlinePreviewReservePx(tooltipHeightCss, offsetYCss, RESERVE_TRAILING_MARGIN_CSS)
      : 0;
    const strutMarginCssPx = target.occupyLine
      ? computeInlinePreviewStrutMarginPx(pocketCssPx, anchorHeightCss)
      : 0;

    this.pendingMeasure = {
      sample: {
        occupyLine: target.occupyLine,
        position: target.position,
        pocketCssPx,
        strutMarginCssPx,
        startRelTopCss: startCoords ? (startCoords.top - hostScrollRect.top) / editorScale.scaleY : null,
        halfLeadingCss: Math.max(0, (this.view.defaultLineHeight - anchorHeightCss) / 2),
        scrollTop: hostScroller.scrollTop,
      },
      effectiveSide,
      anchorTop: anchorRect.top,
      anchorBottom: anchorRect.bottom,
      anchorHeightCss,
      hostScrollWidthViewport: hostScrollRect.right - hostScrollRect.left,
      hostScrollHeightViewport: hostScrollRect.bottom - hostScrollRect.top,
      editorScaleY: editorScale.scaleY,
      tooltipScaleX: tipScale.scaleX,
      tooltipScaleY: tipScale.scaleY,
    };

    return anchorRect;
  }

  positioned(space: Rect): void {
    const measured = this.pendingMeasure;
    this.pendingMeasure = null;
    if (this.destroyed || this.view.composing || !this.stage?.hasRenderedContent() || !measured) {
      return;
    }

    const actualSide: "above" | "below" = this.dom.classList.contains("cm-tooltip-above")
      ? "above"
      : this.dom.classList.contains("cm-tooltip-below")
        ? "below"
        : measured.effectiveSide;
    const maxSize = computeInlineTooltipMaxSize({
      occupyLine: measured.sample.occupyLine,
      effectiveSide: actualSide,
      anchorTop: measured.anchorTop,
      anchorBottom: measured.anchorBottom,
      anchorHeightCss: measured.anchorHeightCss,
      offsetYViewport: TOOLTIP_OFFSET_Y,
      trailingMarginCss: RESERVE_TRAILING_MARGIN_CSS,
      space,
      hostScrollWidthViewport: measured.hostScrollWidthViewport,
      hostScrollHeightViewport: measured.hostScrollHeightViewport,
      editorScaleY: measured.editorScaleY,
      tooltipScaleX: measured.tooltipScaleX,
      tooltipScaleY: measured.tooltipScaleY,
    });
    const nextWidth = `${maxSize.maxWidthCss}px`;
    const nextHeight = `${maxSize.maxHeightCss}px`;
    const sizeChanged = nextWidth !== this.lastMaxWidthCss || nextHeight !== this.lastMaxHeightCss;
    if (sizeChanged) {
      this.lastMaxWidthCss = nextWidth;
      this.lastMaxHeightCss = nextHeight;
      this.dom.style.setProperty(MAX_WIDTH_CSS_VAR, nextWidth);
      this.dom.style.maxHeight = nextHeight;
    }

    if (!measured.sample.occupyLine) {
      this.ledger.clear(false);
      const sideFlipped = actualSide !== measured.effectiveSide;
      if (sideFlipped || (sizeChanged && this.dom.scrollHeight > this.dom.clientHeight + 1)) {
        this.scheduleReposition();
        if (sideFlipped) return;
      }
      this.dom.removeClass("is-measuring");
      return;
    }

    const outcome = this.ledger.applyMeasurement(measured.sample);
    if (outcome.shouldReveal) this.dom.removeClass("is-measuring");
    if (outcome.needsReposition || sizeChanged) this.scheduleReposition();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelReposition();
    this.cancelOffscreenSuspend();
    this.visualViewportCleanup?.();
    this.visualViewportCleanup = null;
    this.hostScrollObserver?.destroy();
    this.hostScrollObserver = null;
    this.stage?.destroy();
    this.stage = null;
    this.cachedAnalysis = null;
    this.pendingMeasure = null;
    this.ledger.clear(true);
  }

  private ensureMounted(): void {
    if (!this.mounted && !this.destroyed) this.mount(this.view);
  }

  private readViewportSpace(win: Window): PreviewAnchorRect {
    const docEl = win.document?.documentElement;
    return resolveViewportRectSpace(
      getVisibleViewportRect(win),
      docEl?.clientWidth ?? 0,
      docEl?.clientHeight ?? 0
    );
  }

  private bindVisualViewport(): void {
    const vv = getOwningWindow(this.dom).visualViewport;
    if (!vv || typeof vv.addEventListener !== "function") return;
    const onViewportChange = (): void => this.scheduleReposition();
    vv.addEventListener("resize", onViewportChange);
    vv.addEventListener("scroll", onViewportChange);
    this.visualViewportCleanup = () => {
      vv.removeEventListener("resize", onViewportChange);
      vv.removeEventListener("scroll", onViewportChange);
    };
  }

  private scheduleReposition(): void {
    if (this.repositionRafId !== null || this.destroyed) return;
    const win = getOwningWindow(this.dom);
    this.repositionRafWin = win;
    this.repositionRafId = win.requestAnimationFrame(() => {
      this.repositionRafId = null;
      this.repositionRafWin = null;
      if (this.destroyed || !this.dom.isConnected) return;
      repositionTooltips(this.view);
    });
  }

  private cancelReposition(): void {
    if (this.repositionRafId === null) return;
    (this.repositionRafWin ?? getOwningWindow(this.dom)).cancelAnimationFrame(this.repositionRafId);
    this.repositionRafId = null;
    this.repositionRafWin = null;
  }

  private scheduleOffscreenSuspend(): void {
    if (this.offscreenRafId !== null || this.destroyed || !this.occupyLine) return;
    const win = getOwningWindow(this.dom);
    this.offscreenRafWin = win;
    this.offscreenRafId = win.requestAnimationFrame(() => {
      this.offscreenRafId = null;
      this.offscreenRafWin = null;
      if (!this.destroyed && !this.lastAnchorVisible) this.ledger.suspendOffscreen();
    });
  }

  private cancelOffscreenSuspend(): void {
    if (this.offscreenRafId === null) return;
    (this.offscreenRafWin ?? getOwningWindow(this.dom)).cancelAnimationFrame(this.offscreenRafId);
    this.offscreenRafId = null;
    this.offscreenRafWin = null;
  }

  private resolveInlineAnalysis(state: EditorState, target: InlineMathPreviewTarget): CachedInlineAnalysis | null {
    if (!target.cursorEnabled) { this.cachedAnalysis = null; return null; }
    const docSlice = state.doc.sliceString(target.contentFrom, target.contentTo);
    const key = `${target.contentFrom}:${target.contentTo}:${target.parseAmbiguousBars ? 1 : 0}:${docSlice}`;
    if (this.cachedAnalysis?.key === key) return this.cachedAnalysis;
    const tree = analyzeMathRegion(
      state,
      { blockFrom: target.blockFrom, blockTo: target.blockTo, contentFrom: target.contentFrom, contentTo: target.contentTo, isBlock: false, isClosed: true },
      { parseAmbiguousBars: target.parseAmbiguousBars }
    ).tree;
    const built = buildAnnotatedRenderTex(tree);
    this.cachedAnalysis = { key, tree, stops: collectCaretStops(tree), annotatedTex: built.ok ? built.tex : null };
    return this.cachedAnalysis;
  }

  private syncTarget(state: EditorState, target: InlineMathPreviewTarget): void {
    if (!this.stage) return;
    const switchedFormula = this.lastBlockFrom !== null && this.lastBlockFrom !== target.blockFrom;
    const spanOrAlignChanged =
      switchedFormula || this.lastBlockTo !== target.blockTo || this.lastAlign !== target.align;

    if (switchedFormula) {
      this.ledger.resetForFormulaSwitch();
      this.dom.addClass("is-measuring");
    }

    this.lastBlockFrom = target.blockFrom;
    this.lastBlockTo = target.blockTo;
    this.lastAlign = target.align;

    const main = state.selection.main;
    const selAnchor = main.anchor - target.contentFrom;
    const selHead = main.head - target.contentFrom;
    const hasFocus = this.view.hasFocus;

    const prevKey = this.cachedAnalysis?.key ?? null;
    const analysis = this.resolveInlineAnalysis(state, target);
    if (analysis !== null && analysis.key === prevKey && !spanOrAlignChanged) {
      this.stage.syncSelectionOnly(selAnchor, selHead, hasFocus, target.tokenCaretMode);
      return;
    }

    this.stage.sync({
      tree: analysis?.tree ?? null,
      stops: analysis?.stops ?? [],
      annotatedTex: analysis?.annotatedTex ?? null,
      fallbackTex: target.tex,
      display: false,
      showOverlay: target.cursorEnabled,
      allowInteraction: target.occupyLine,
      hasFocus,
      selAnchor,
      selHead,
      tokenCaretMode: target.tokenCaretMode,
      contentFrom: target.contentFrom,
      contentTo: target.contentTo,
    });

    if (!this.stage.hasRenderedContent()) this.dom.addClass("is-measuring");
    if (spanOrAlignChanged) this.scheduleReposition();
  }
}
