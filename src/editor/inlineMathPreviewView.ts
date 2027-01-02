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
  computeAboveScrollCompensation,
  computeHostVisibleClipRect,
  computeInlineMathPreviewAnchorRect,
  computeInlinePreviewReservePx,
  HorizontalClampBounds,
  InlineMathPreviewTarget,
  isAnchorIntersectingClip,
  isMultiLinePreviewSpan,
} from "./inlineMathPreviewState";
import { MathPreviewStage } from "./mathPreviewStage";
import { analyzeMathRegion } from "./mathRegion";

const TOOLTIP_OFFSET_Y = 4;
const RESERVE_TRAILING_MARGIN = 4;
const MANUAL_SCROLL_TOLERANCE_PX = 4;
const RESERVE_CSS_VAR = "--struct-latex-inline-preview-reserve";

const OFFSCREEN_RECT: Rect = {
  left: -100_000,
  right: -100_000,
  top: -100_000,
  bottom: -100_000,
};

interface PendingReserveMeasure {
  readonly occupyLine: boolean;
  readonly position: "above" | "below";
  readonly reservePx: number;
  readonly startTop: number | null;
  readonly roomAboveLine: number;
  readonly scrollTop: number;
}

interface PendingAboveShiftCheck {
  readonly startTopBefore: number;
  readonly roomAboveBefore: number;
  readonly scrollTopBefore: number;
  readonly requiredTopRoomPx: number;
}

interface CachedInlineAnalysis {
  readonly key: string;
  readonly tree: MathTree;
  readonly stops: readonly CaretStop[];
  readonly annotatedTex: string | null;
}

function syncTooltipFontSize(view: EditorView, dom: HTMLElement): boolean {
  const win = view.dom.ownerDocument.defaultView;
  const fontSize = win?.getComputedStyle(view.contentDOM).fontSize;
  if (fontSize && dom.style.fontSize !== fontSize) {
    dom.style.fontSize = fontSize;
    return true;
  }
  return false;
}

function measureVisualLineStart(view: EditorView, pos: number, assoc: 1 | -1): Rect | null {
  const boundary = view.moveToLineBoundary(EditorSelection.cursor(pos, assoc), false, true);
  return view.coordsAtPos(boundary.head, 1);
}

function resolveLineHorizontalBounds(
  view: EditorView,
  anchorPos: number,
  visualLineStart: Rect | null,
  scrollRect: DOMRect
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
      const win = view.dom.ownerDocument.defaultView;
      const style = win?.getComputedStyle(lineEl);
      const padLeft = Number.parseFloat(style?.paddingLeft ?? "0") || 0;
      const padRight = Number.parseFloat(style?.paddingRight ?? "0") || 0;
      if (!visualLineStart) lineLeft = rect.left + padLeft;
      lineRight = rect.right - padRight;
    }
  } catch {
    // Fall back to viewport bounds when anchor DOM is not mounted.
  }

  const left = Math.max(scrollRect.left, lineLeft);
  const right = Math.min(scrollRect.right, lineRight);
  return right > left ? { left, right } : null;
}

/**
 * Reusable CM6 `TooltipView` controller for inline math live previews.
 * Delegates annotated MathJax rendering, visual caret, and strict complete-object selection
 * overlays to `MathPreviewStage`, while coordinating visual-line space reservation and
 * `"above"` scrollTop compensation without layout thrashing.
 */
export class InlinePreviewTooltipController implements TooltipView {
  readonly dom: HTMLElement;
  readonly offset = { x: 0, y: TOOLTIP_OFFSET_Y };
  readonly resize: boolean;

  private readonly stage: MathPreviewStage;
  private readonly hostScrollObserver: HostScrollObserver;
  private cachedAnalysis: CachedInlineAnalysis | null = null;
  private lastBlockFrom: number | null = null;
  private lastBlockTo: number | null = null;
  private lastAlign: InlineMathPreviewTarget["align"] | null = null;
  private appliedReservePx = 0;
  private appliedAboveCompensation = 0;
  private lastCompensatedScrollTop: number | null = null;
  private pendingMeasure: PendingReserveMeasure | null = null;
  private pendingAboveShift: PendingAboveShiftCheck | null = null;
  private repositionQueued = false;
  private destroyed = false;

  constructor(
    private readonly view: EditorView,
    private readonly getTarget: (state: EditorState) => InlineMathPreviewTarget | null,
    occupyLine: boolean
  ) {
    this.resize = !occupyLine;
    this.dom = createDiv({ cls: "struct-latex-inline-preview-tooltip is-measuring" });
    this.stage = new MathPreviewStage(this.dom, {
      display: false,
      observeTargets: [this.dom],
      onLayoutChanged: () => this.scheduleReposition(),
      onRenderPending: () => {
        if (!this.destroyed) this.dom.addClass("is-measuring");
      },
      interactive: occupyLine
        ? {
            view,
            hitRootEl: this.dom,
            allowScrollbarBypass: false,
          }
        : undefined,
    });
    syncTooltipFontSize(view, this.dom);
    this.hostScrollObserver = createTableHostScrollObserver(
      view,
      () => this.scheduleReposition(),
      { includeOwnScroller: false, includeHostScroller: true }
    );
    const initial = this.getTarget(view.state);
    if (initial) {
      this.syncTarget(view.state, initial);
    }
  }

  update(update: ViewUpdate): void {
    this.hostScrollObserver.sync();
    if (update.geometryChanged && syncTooltipFontSize(update.view, this.dom)) {
      this.stage.invalidateGeometry();
    }
    const target = this.getTarget(update.state);
    if (target) {
      this.syncTarget(update.state, target);
    }
  }

  getCoords(): Rect {
    this.hostScrollObserver.sync();
    const target = this.getTarget(this.view.state);
    if (!target || !this.stage.hasRenderedContent()) {
      this.pendingMeasure = null;
      return OFFSCREEN_RECT;
    }

    const startCoords = this.view.coordsAtPos(target.blockFrom, 1);
    const endCoords = this.view.coordsAtPos(target.blockTo, -1);
    const multiLine = Boolean(
      startCoords && endCoords && isMultiLinePreviewSpan(startCoords, endCoords)
    );

    const firstLineStartCoords =
      startCoords && (multiLine || !endCoords || target.position === "above")
        ? measureVisualLineStart(this.view, target.blockFrom, 1)
        : null;
    const lastLineStartCoords =
      endCoords && (multiLine || !startCoords || target.position === "below")
        ? measureVisualLineStart(this.view, target.blockTo, -1)
        : null;

    const ownScrollRect = this.view.scrollDOM.getBoundingClientRect();
    const hostScroller = resolveHostScrollContainer(this.view) ?? this.view.scrollDOM;
    const isNestedHost = hostScroller !== this.view.scrollDOM;
    const hostScrollRect = isNestedHost ? hostScroller.getBoundingClientRect() : ownScrollRect;
    let lineClipRect: DOMRect = ownScrollRect;

    if (isNestedHost) {
      const tableRect = resolveTableWidgetElement(this.view.dom)?.getBoundingClientRect() ?? null;
      const visibleClip = computeHostVisibleClipRect(hostScrollRect, tableRect);
      if (!visibleClip || !isAnchorIntersectingClip(startCoords, endCoords, visibleClip)) {
        this.pendingMeasure = null;
        return OFFSCREEN_RECT;
      }
      const intersected = computeHostVisibleClipRect(ownScrollRect, visibleClip) ?? visibleClip;
      lineClipRect = {
        ...ownScrollRect,
        left: intersected.left,
        right: intersected.right,
        top: intersected.top,
        bottom: intersected.bottom,
      };
    }

    const anchorPos = target.position === "above" ? target.blockFrom : target.blockTo;
    const anchorLineStart = target.position === "above" ? firstLineStartCoords : lastLineStartCoords;
    const clampBounds = resolveLineHorizontalBounds(
      this.view,
      anchorPos,
      anchorLineStart,
      lineClipRect
    );
    const tooltipRect = this.dom.getBoundingClientRect();

    const anchorRect = computeInlineMathPreviewAnchorRect({
      startCoords,
      endCoords,
      firstLineStartCoords,
      lastLineStartCoords,
      position: target.position,
      align: target.align,
      tooltipWidth: tooltipRect.width,
      clampBounds,
      fallbackClampBounds: { left: hostScrollRect.left, right: hostScrollRect.right },
    });

    if (!anchorRect) {
      this.pendingMeasure = null;
      return OFFSCREEN_RECT;
    }

    this.pendingMeasure = {
      occupyLine: target.occupyLine,
      position: target.position,
      reservePx: target.occupyLine
        ? computeInlinePreviewReservePx(
            tooltipRect.height,
            TOOLTIP_OFFSET_Y,
            RESERVE_TRAILING_MARGIN
          )
        : 0,
      startTop: startCoords ? startCoords.top : null,
      roomAboveLine: startCoords ? startCoords.top - hostScrollRect.top : 0,
      scrollTop: hostScroller.scrollTop,
    };

    return anchorRect;
  }

  positioned(): void {
    const measured = this.pendingMeasure;
    this.pendingMeasure = null;
    if (this.destroyed || !this.stage.hasRenderedContent() || !measured) return;

    if (!measured.occupyLine) {
      this.clearReserveVars(false);
      this.dom.removeClass("is-measuring");
      return;
    }

    if (this.pendingAboveShift && measured.position === "above") {
      const check = this.pendingAboveShift;
      this.pendingAboveShift = null;
      if (
        measured.startTop !== null &&
        Math.abs(measured.scrollTop - check.scrollTopBefore) <= MANUAL_SCROLL_TOLERANCE_PX
      ) {
        const actualShift = measured.startTop - check.startTopBefore;
        const comp = computeAboveScrollCompensation(
          actualShift,
          check.requiredTopRoomPx,
          check.roomAboveBefore,
          this.appliedAboveCompensation,
          measured.scrollTop
        );
        if (Math.abs(comp.scrollDelta) > 0.5) {
          this.view.scrollDOM.scrollTop = Math.max(0, measured.scrollTop + comp.scrollDelta);
          this.appliedAboveCompensation = comp.nextApplied;
          this.lastCompensatedScrollTop = this.view.scrollDOM.scrollTop;
          this.scheduleReposition();
          return;
        }
      }
    }

    if (measured.reservePx === this.appliedReservePx) {
      this.dom.removeClass("is-measuring");
      return;
    }

    const prevReserve = this.appliedReservePx;
    this.appliedReservePx = measured.reservePx;
    this.view.dom.style.setProperty(RESERVE_CSS_VAR, `${measured.reservePx}px`);

    if (measured.position === "above") {
      if (measured.startTop !== null) {
        this.pendingAboveShift = {
          startTopBefore: measured.startTop,
          roomAboveBefore: measured.roomAboveLine,
          scrollTopBefore: measured.scrollTop,
          requiredTopRoomPx: measured.reservePx,
        };
      }
      if (prevReserve > 0) this.dom.removeClass("is-measuring");
      this.scheduleReposition();
      return;
    }

    this.dom.removeClass("is-measuring");
    this.scheduleReposition();
  }

  destroy(): void {
    this.destroyed = true;
    this.hostScrollObserver.destroy();
    this.stage.destroy();
    this.cachedAnalysis = null;
    this.pendingMeasure = null;
    this.pendingAboveShift = null;
    this.clearReserveVars(true);
  }

  private clearReserveVars(revertAboveScroll: boolean): void {
    const hadReserve = this.appliedReservePx > 0;
    if (
      revertAboveScroll &&
      this.appliedAboveCompensation > 0 &&
      this.lastCompensatedScrollTop !== null
    ) {
      const curTop = this.view.scrollDOM.scrollTop;
      if (Math.abs(curTop - this.lastCompensatedScrollTop) <= MANUAL_SCROLL_TOLERANCE_PX) {
        this.view.scrollDOM.scrollTop = Math.max(0, curTop - this.appliedAboveCompensation);
      }
    }
    this.appliedReservePx = 0;
    this.appliedAboveCompensation = 0;
    this.lastCompensatedScrollTop = null;
    this.pendingAboveShift = null;
    if (hadReserve) {
      this.view.dom.style.removeProperty(RESERVE_CSS_VAR);
      this.view.requestMeasure();
    }
  }

  private scheduleReposition(): void {
    if (this.repositionQueued || this.destroyed) return;
    this.repositionQueued = true;
    const win = this.view.dom.ownerDocument.defaultView ?? window;
    win.requestAnimationFrame(() => {
      this.repositionQueued = false;
      if (this.destroyed || !this.dom.isConnected) return;
      repositionTooltips(this.view);
    });
  }

  private resolveInlineAnalysis(
    state: EditorState,
    target: InlineMathPreviewTarget
  ): CachedInlineAnalysis | null {
    if (!target.cursorEnabled) {
      this.cachedAnalysis = null;
      return null;
    }

    const docSlice = state.doc.sliceString(target.contentFrom, target.contentTo);
    const key = `${target.contentFrom}:${target.contentTo}:${target.parseAmbiguousBars ? 1 : 0}:${docSlice}`;
    if (this.cachedAnalysis?.key === key) {
      return this.cachedAnalysis;
    }

    const tree = analyzeMathRegion(
      state,
      {
        blockFrom: target.blockFrom,
        blockTo: target.blockTo,
        contentFrom: target.contentFrom,
        contentTo: target.contentTo,
        isBlock: false,
        isClosed: true,
      },
      { parseAmbiguousBars: target.parseAmbiguousBars }
    ).tree;
    const stops = collectCaretStops(tree);
    const built = buildAnnotatedRenderTex(tree);
    this.cachedAnalysis = {
      key,
      tree,
      stops,
      annotatedTex: built.ok ? built.tex : null,
    };
    return this.cachedAnalysis;
  }

  private syncTarget(state: EditorState, target: InlineMathPreviewTarget): void {
    const switchedFormula = this.lastBlockFrom !== null && this.lastBlockFrom !== target.blockFrom;
    const spanOrAlignChanged =
      switchedFormula ||
      this.lastBlockTo !== target.blockTo ||
      this.lastAlign !== target.align;

    if (switchedFormula) {
      this.appliedAboveCompensation = 0;
      this.lastCompensatedScrollTop = null;
      this.pendingAboveShift = null;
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
    const sameAnalysis = analysis !== null && analysis.key === prevKey;

    if (sameAnalysis && !spanOrAlignChanged) {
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

    if (spanOrAlignChanged) {
      this.scheduleReposition();
    }
  }
}
