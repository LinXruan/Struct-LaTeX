import { EditorState, Extension, Prec, StateField, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { MathTree } from "../../parser/types";
import { planBracelessScriptNormalization } from "../../visual/bracelessNormalizer";
import { CaretStop, collectCaretStops } from "../../visual/caretModel";
import { resolveEffectiveNormalizationOptions } from "../../visual/mathNormalizer";
import { buildAnnotatedRenderTex } from "../../visual/renderTexBuilder";
import { canRenderMathJaxTex, isMathJaxLoaded } from "../mathJaxCache";
import { canPromoteBlockMathToVisual, planEditorMathNormalization } from "../mathNormalization";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { isVimCommandModeView } from "../vimMode";
import { hitTestCaretStop } from "./caretGeometry";
import { MeasuredGeometry } from "./geometryMap";
import { resolvePendingClickDisposition } from "./selectionGeometry";
import type {
  VisualFieldValue,
  VisualMathExtensionOptions,
  VisualMathRuntime,
} from "./visualMathField";
import { isStandaloneBlockMath, resolveArrowSkipTarget } from "./visualNavigation";
import { findEntryRegionForArrow, isVisualEligibleRegion } from "./visualRegionLocator";

/**
 * Eligibility predicate for explicit visual entry (click / horizontal arrow): accepts
 * already visual-eligible regions plus top-level block math regions that will be
 * atomically promoted onto standalone lines by `enterVisualRegionAtBoundary`.
 */
export function isVisualEntryEligibleRegion(
  state: EditorState,
  region: MathRegion | null,
  options: Pick<VisualMathExtensionOptions, "isEnabled" | "getNormalizationConfig">
): region is MathRegion {
  if (isVisualEligibleRegion(state, region)) return true;
  return canPromoteBlockMathToVisual(
    state,
    region,
    options.getNormalizationConfig?.(),
    options.isEnabled()
  );
}

/**
 * Builds annotated TeX for `tree` and synchronously verifies MathJax renderability when
 * MathJax is loaded (populating the shared LRU cache). Single gatekeeper shared by
 * click/arrow entry and `VisualMathField` widget mounting.
 */
export function resolveVisualRenderTex(tree: MathTree, display: boolean): string | null {
  const annotated = buildAnnotatedRenderTex(tree);
  if (!annotated.ok) return null;
  if (isMathJaxLoaded() && !canRenderMathJaxTex(annotated.tex, display)) return null;
  return annotated.tex;
}

export function enterVisualRegionAtBoundary(
  view: EditorView,
  region: MathRegion,
  options: VisualMathExtensionOptions,
  runtime: VisualMathRuntime,
  preferEnd: boolean,
  focusSync = false
): boolean {
  const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
  const tree = analyzeMathRegion(view.state, region, { parseAmbiguousBars }).tree;
  if (resolveVisualRenderTex(tree, region.isBlock) === null) return false;

  const stops = collectCaretStops(tree);
  if (stops.length === 0) return false;
  const initialRelPos = preferEnd ? stops[stops.length - 1].offset : stops[0].offset;
  const initialAbsPos = region.contentFrom + initialRelPos;
  const normOpts = resolveEffectiveNormalizationOptions(options.getNormalizationConfig?.(), true);
  const needsBlockPromotion = region.isBlock && !isStandaloneBlockMath(view.state.doc, region);
  if (
    needsBlockPromotion &&
    !canPromoteBlockMathToVisual(
      view.state,
      region,
      options.getNormalizationConfig?.(),
      options.isEnabled()
    )
  ) {
    return false;
  }
  const norm = !view.state.readOnly
    ? planEditorMathNormalization(view.state, region, initialAbsPos, initialAbsPos, normOpts, parseAmbiguousBars, tree)
    : null;
  if (needsBlockPromotion && !norm) {
    return false;
  }

  runtime.setWantsFocus(view, true);
  if (norm) {
    const pending = runtime.getPendingClick(view);
    if (pending && pending.regionBlockFrom === region.blockFrom) {
      if (
        norm.edits.some(
          (e) =>
            (e.from <= region.blockFrom && e.insert.includes("\n")) ||
            (region.isBlock && e.from < region.blockFrom)
        )
      ) {
        runtime.clearPendingClick(view);
      } else {
        pending.regionBlockFrom = norm.nextBlockFrom;
      }
    }
    view.dispatch({
      changes: norm.edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })),
      selection: { anchor: norm.mappedHead },
      scrollIntoView: true,
      annotations: [Transaction.addToHistory.of(false)],
      userEvent: "select.struct-latex",
    });
  } else {
    view.dispatch({ selection: { anchor: initialAbsPos }, scrollIntoView: true, userEvent: "select.struct-latex" });
  }

  if (focusSync) {
    runtime.focusActiveProxy(view);
  }
  return true;
}

/**
 * Intercepts outer `ArrowLeft` / `ArrowRight` at closed formula boundaries to either enter
 * visual math editing or skip cleanly across the formula when arrow entry is disabled.
 */
export function createBoundaryArrowExtension(
  options: VisualMathExtensionOptions,
  runtime: VisualMathRuntime,
  visualField: StateField<VisualFieldValue>
): Extension {
  return Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (!options.isEnabled()) return false;
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return false;

        const { state } = view;
        if (state.readOnly || view.composing || event.isComposing) return false;
        if (isVimCommandModeView(view)) return false;
        if (!state.field(editorLivePreviewField, false)) return false;
        if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
        const fieldVal = state.field(visualField, false);
        if (fieldVal?.active || fieldVal?.sourceRange) return false;

        const dir: -1 | 1 = event.key === "ArrowRight" ? 1 : -1;
        const head = state.selection.main.head;
        const arrowEntryEnabled = options.isArrowEntryEnabled?.() ?? true;
        const region = findEntryRegionForArrow(
          state,
          head,
          dir,
          arrowEntryEnabled
            ? (st, candidate): candidate is MathRegion =>
                isVisualEntryEligibleRegion(st, candidate, options)
            : isVisualEligibleRegion
        );
        if (!region) return false;

        if (!arrowEntryEnabled) {
          const skipTarget = resolveArrowSkipTarget(state.doc, region, dir);
          if (skipTarget === head) return false;
          view.dispatch({
            selection: { anchor: skipTarget },
            scrollIntoView: true,
            userEvent: "select.struct-latex",
          });
          event.preventDefault();
          event.stopPropagation();
          return true;
        }

        if (!enterVisualRegionAtBoundary(view, region, options, runtime, dir === -1)) {
          return false;
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
    })
  );
}

export interface NormalizationSchedulerHost {
  getParseAmbiguousBars: () => boolean;
  isViewDestroyed: (view: EditorView) => boolean;
  getActiveRegion: (view: EditorView) => MathRegion | null;
}

/**
 * Schedules asynchronous braceless-script normalization with a monotonic generation token
 * (`normalizeSeq`) so `undo`/`redo` and plugin teardown immediately invalidate stale
 * microtasks, and coalesced same-tick calls merge `fromDocChange` rather than locking an
 * outdated closure.
 */
export class VisualNormalizationScheduler {
  private normalizeSeq = 0;
  private scheduled = false;
  private pendingFromDocChange = false;
  private destroyed = false;

  constructor(private readonly host: NormalizationSchedulerHost) {}

  invalidate(): void {
    this.normalizeSeq++;
    this.scheduled = false;
    this.pendingFromDocChange = false;
  }

  destroy(): void {
    this.destroyed = true;
    this.invalidate();
  }

  schedule(view: EditorView, fromDocChange: boolean): void {
    if (this.destroyed || this.host.isViewDestroyed(view)) return;
    if (this.scheduled) {
      this.pendingFromDocChange = this.pendingFromDocChange || fromDocChange;
      return;
    }

    const region = this.host.getActiveRegion(view);
    if (!region || view.state.readOnly || view.composing) return;
    if (view.state.selection.ranges.length !== 1 || !view.state.selection.main.empty) return;
    if (region.contentFrom === region.contentTo) return;

    const parseAmbiguousBars = this.host.getParseAmbiguousBars();
    const tree = analyzeMathRegion(view.state, region, { parseAmbiguousBars }).tree;
    const relPos = view.state.selection.main.head - region.contentFrom;
    if (
      !planBracelessScriptNormalization(tree, relPos, {
        deferUnknownCommandAtCursor: fromDocChange,
      })
    ) {
      return;
    }

    const seq = ++this.normalizeSeq;
    this.scheduled = true;
    this.pendingFromDocChange = fromDocChange;

    queueMicrotask(() => {
      if (this.destroyed || seq !== this.normalizeSeq) return;
      const mergedFromDocChange = this.pendingFromDocChange;
      this.scheduled = false;
      this.pendingFromDocChange = false;

      if (
        this.host.isViewDestroyed(view) ||
        !view.dom.isConnected ||
        view.state.readOnly ||
        view.composing
      ) {
        return;
      }
      const curRegion = this.host.getActiveRegion(view);
      if (!curRegion || curRegion.contentFrom === curRegion.contentTo) return;
      if (view.state.selection.ranges.length !== 1 || !view.state.selection.main.empty) return;

      const curTree = analyzeMathRegion(view.state, curRegion, {
        parseAmbiguousBars: this.host.getParseAmbiguousBars(),
      }).tree;
      const curRelPos = view.state.selection.main.head - curRegion.contentFrom;
      const plan = planBracelessScriptNormalization(curTree, curRelPos, {
        deferUnknownCommandAtCursor: mergedFromDocChange,
      });
      if (!plan) return;

      view.dispatch({
        changes: plan.edits.map((e) => ({
          from: curRegion.contentFrom + e.from,
          to: curRegion.contentFrom + e.to,
          insert: e.insert,
        })),
        selection: { anchor: curRegion.contentFrom + plan.mappedRelPos },
        scrollIntoView: true,
        annotations: mergedFromDocChange ? undefined : [Transaction.addToHistory.of(false)],
        userEvent: mergedFromDocChange ? "input.type" : "struct-latex.normalize",
      });
    });
  }
}

export interface PendingClickConsumerHost {
  view: EditorView;
  runtime: Pick<VisualMathRuntime, "getPendingClick" | "clearPendingClick" | "bridgeConfig">;
  region: MathRegion;
  stops: readonly CaretStop[];
  caretStopIdx: number;
  geom: MeasuredGeometry | null;
  getOriginRect: () => DOMRect;
  revealTouchCaretHandle: () => void;
  startMouseDrag: (
    anchorRel: number,
    downX: number,
    downY: number,
    dragX?: number,
    dragY?: number
  ) => void;
}

/**
 * Resolves and consumes a deferred click-to-enter coordinate once widget geometry is ready,
 * placing the caret at the hit stop and handing off to mobile handles or mouse drag.
 */
export function consumePendingVisualClick(host: PendingClickConsumerHost): void {
  const pending = host.runtime.getPendingClick(host.view);
  if (!pending) return;

  const disposition = resolvePendingClickDisposition(
    pending,
    Date.now(),
    host.region.blockFrom,
    host.geom !== null
  );
  if (disposition === "defer") return;
  host.runtime.clearPendingClick(host.view);
  if (disposition === "discard" || !host.geom) return;

  const idx = hitTestCaretStop(
    host.stops,
    host.geom,
    host.getOriginRect(),
    pending.clientX,
    pending.clientY
  );
  if (idx < 0) return;

  const stop = host.stops[idx];
  if (idx !== host.caretStopIdx) {
    host.view.dispatch({
      selection: { anchor: host.region.contentFrom + stop.offset },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  if (host.runtime.bridgeConfig.isMobile) {
    host.revealTouchCaretHandle();
  } else if (pending.pointerDown) {
    host.startMouseDrag(
      stop.offset,
      pending.clientX,
      pending.clientY,
      pending.dragClientX,
      pending.dragClientY
    );
  }
}
