import { Extension, Prec, StateField, Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { MathTree } from "../../parser/types";
import { planBracelessScriptNormalization } from "../../visual/bracelessNormalizer";
import { collectCaretStops } from "../../visual/caretModel";
import { buildAnnotatedRenderTex } from "../../visual/renderTexBuilder";
import { canRenderMathJaxTex, ensureMathJax, isMathJaxLoaded } from "../mathJaxCache";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import {
  attachVisualViewFocusBridge,
  isVisualProxyFocusedInEditor,
  VISUAL_PROXY_CLASS,
  VisualViewFocusBridge,
} from "./visualEditorFocusBridge";
import type {
  VisualFieldValue,
  VisualMathExtensionOptions,
  VisualMathRuntime,
} from "./visualMathField";
import { PendingClickCoords } from "./visualMathWidget";
import { resolveArrowSkipTarget } from "./visualNavigation";
import {
  findEntryRegionForArrow,
  isRegionCoveredBySourceRange,
  resolveMathBlockFromEditButton,
  resolveRegionFromClickedMathEl,
  resolveSourceEntryPos,
} from "./visualRegionLocator";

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
  const norm = !view.state.readOnly
    ? planBracelessScriptNormalization(tree, initialRelPos)
    : null;

  runtime.setWantsFocus(view, true);
  if (norm) {
    view.dispatch({
      changes: norm.edits.map((e) => ({
        from: region.contentFrom + e.from,
        to: region.contentFrom + e.to,
        insert: e.insert,
      })),
      selection: { anchor: region.contentFrom + norm.mappedRelPos },
      scrollIntoView: true,
      annotations: [Transaction.addToHistory.of(false)],
      userEvent: "select.struct-latex",
    });
  } else {
    view.dispatch({
      selection: { anchor: region.contentFrom + initialRelPos },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  if (focusSync) {
    const proxy = view.contentDOM.querySelector<HTMLTextAreaElement>(`.${VISUAL_PROXY_CLASS}`);
    if (proxy && proxy.isConnected && view.dom.ownerDocument.activeElement !== proxy) {
      proxy.focus({ preventScroll: true });
    }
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
        if (!state.field(editorLivePreviewField, false)) return false;
        if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
        const fieldVal = state.field(visualField, false);
        if (fieldVal?.active || fieldVal?.sourceRange) return false;

        const dir: -1 | 1 = event.key === "ArrowRight" ? 1 : -1;
        const head = state.selection.main.head;
        const region = findEntryRegionForArrow(state, head, dir);
        if (!region) return false;

        if (!(options.isArrowEntryEnabled?.() ?? true)) {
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

/**
 * Handles click-to-enter capture over rendered Obsidian math, visual active CSS classes,
 * and asynchronous braceless-script normalization while inside visual math editing.
 */
class VisualMathInteractionPlugin {
  private readonly focusBridge: VisualViewFocusBridge;
  private readonly onMouseDownCapture: (event: MouseEvent) => void;
  private readonly onClickCapture: (event: MouseEvent) => void;
  private readonly onContentFocus: () => void;
  private pendingDragCleanup: (() => void) | null = null;
  private normalizeScheduled = false;
  private suppressSyncOnContentFocus = false;

  constructor(
    private readonly view: EditorView,
    private readonly options: VisualMathExtensionOptions,
    private readonly runtime: VisualMathRuntime,
    private readonly visualField: StateField<VisualFieldValue>
  ) {
    this.runtime.clearViewDestroyed(view);
    this.focusBridge = attachVisualViewFocusBridge(view);
    this.runtime.attachView(view, {
      scheduleFocusSync: () => this.focusBridge.scheduleFocusSync(),
      focusContentDom: () => this.focusContentDomSilently(),
    });
    void ensureMathJax().catch(() => {});
    this.syncClasses(view);
    this.syncProxyFocus(view);
    this.scheduleActiveNormalization(view, false);

    this.onMouseDownCapture = (e) => this.interceptMathPointer(e, false);
    this.onClickCapture = (e) => this.interceptMathPointer(e, true);
    this.onContentFocus = () => {
      if (!this.suppressSyncOnContentFocus) this.syncProxyFocus(view);
    };
    view.contentDOM.addEventListener("mousedown", this.onMouseDownCapture, true);
    view.contentDOM.addEventListener("click", this.onClickCapture, true);
    view.contentDOM.addEventListener("focus", this.onContentFocus);
  }

  update(update: ViewUpdate): void {
    this.syncClasses(update.view);
    this.syncProxyFocus(update.view);
    const isHistoryNav = update.transactions.some(
      (tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo")
    );
    if (!isHistoryNav) {
      this.scheduleActiveNormalization(update.view, update.docChanged);
    }
  }

  destroy(): void {
    this.runtime.markViewDestroyed(this.view);
    this.runtime.detachView(this.view);
    this.focusBridge.detach();
    this.clearPendingDrag();
    this.view.dom.classList.remove("sl-visual-active", "sl-visual-block-active");
    this.view.contentDOM.removeEventListener("mousedown", this.onMouseDownCapture, true);
    this.view.contentDOM.removeEventListener("click", this.onClickCapture, true);
    this.view.contentDOM.removeEventListener("focus", this.onContentFocus);
  }

  private clearPendingDrag(): void {
    this.pendingDragCleanup?.();
    this.pendingDragCleanup = null;
  }

  private resetPointerIntent(isClick: boolean): void {
    if (isClick) return;
    this.clearPendingDrag();
    this.runtime.clearPendingClick(this.view);
    this.runtime.setWantsFocus(this.view, false);
  }

  private focusContentDomSilently(): void {
    if (!this.view.dom.isConnected || this.view.state.readOnly) return;
    if (this.view.dom.ownerDocument.activeElement === this.view.contentDOM) return;
    this.suppressSyncOnContentFocus = true;
    try {
      this.view.contentDOM.focus({ preventScroll: true });
    } finally {
      this.suppressSyncOnContentFocus = false;
    }
  }

  private interceptMathPointer(event: MouseEvent, isClick: boolean): void {
    const target = event.target as Element | null;
    if (
      !isClick &&
      event.button === 0 &&
      !this.view.state.readOnly &&
      target &&
      !target.closest(".sl-visual-math") &&
      !target.closest(".sl-visual-handle-layer") &&
      isVisualProxyFocusedInEditor(this.view.dom)
    ) {
      this.focusContentDomSilently();
    }

    if (!this.options.isEnabled() || event.button !== 0) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.view.state.readOnly || !this.view.state.field(editorLivePreviewField, false)) return;
    if (!target) return;

    const editRegion = resolveMathBlockFromEditButton(
      this.view,
      target,
      event.clientX,
      event.clientY
    );
    if (editRegion) {
      event.preventDefault();
      event.stopPropagation();
      if (isClick) {
        this.clearPendingDrag();
        this.runtime.enterSourceMode(
          this.view,
          editRegion,
          resolveSourceEntryPos(this.view.state.doc, editRegion)
        );
      }
      return;
    }

    if (target.closest(".sl-visual-math") || target.closest(".edit-block-button")) {
      return;
    }

    const mathEl = target.closest(".cm-callout")
      ? null
      : target.closest(".sl-passive-math, .math, .math-block");
    if (!mathEl) {
      this.resetPointerIntent(isClick);
      return;
    }

    const region = resolveRegionFromClickedMathEl(this.view, mathEl, event.clientX, event.clientY);
    if (!region) {
      this.resetPointerIntent(isClick);
      return;
    }
    const activeSourceRange = this.view.state.field(this.visualField, false)?.sourceRange ?? null;
    if (isRegionCoveredBySourceRange(region, activeSourceRange)) {
      this.resetPointerIntent(isClick);
      return;
    }

    const parseAmbiguousBars = this.options.bridgeConfig.getParseAmbiguousBars();
    const tree = analyzeMathRegion(this.view.state, region, { parseAmbiguousBars }).tree;
    if (resolveVisualRenderTex(tree, region.isBlock) === null) {
      this.resetPointerIntent(isClick);
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (isClick) return;

    this.clearPendingDrag();
    const pending: PendingClickCoords = {
      clientX: event.clientX,
      clientY: event.clientY,
      at: Date.now(),
      regionBlockFrom: region.blockFrom,
      pointerDown: !this.options.bridgeConfig.isMobile,
    };
    this.runtime.setPendingClick(this.view, pending);

    if (pending.pointerDown) {
      const win = this.view.dom.ownerDocument.defaultView ?? window;
      const onUp = (): void => {
        pending.pointerDown = false;
        this.clearPendingDrag();
      };
      const onMove = (ev: MouseEvent): void => {
        if ((ev.buttons & 1) === 0) {
          onUp();
          return;
        }
        pending.dragClientX = ev.clientX;
        pending.dragClientY = ev.clientY;
      };
      win.addEventListener("mousemove", onMove, true);
      win.addEventListener("mouseup", onUp, true);
      win.addEventListener("blur", onUp);
      this.pendingDragCleanup = () => {
        win.removeEventListener("mousemove", onMove, true);
        win.removeEventListener("mouseup", onUp, true);
        win.removeEventListener("blur", onUp);
      };
    }

    enterVisualRegionAtBoundary(this.view, region, this.options, this.runtime, false, true);
  }

  private syncClasses(view: EditorView): void {
    const val = view.state.field(this.visualField, false);
    view.dom.classList.toggle("sl-visual-active", Boolean(val?.active));
    view.dom.classList.toggle("sl-visual-block-active", Boolean(val?.hasBlockWidget));
  }

  /**
   * Synchronously hands focus from CM6 `contentDOM` to the active visual input proxy so rapid
   * keystrokes never leak into `contentDOM` outside the closing math delimiter.
   */
  private syncProxyFocus(view: EditorView): void {
    const val = view.state.field(this.visualField, false);
    if (!val?.active || view.state.readOnly) return;
    if (view.dom.ownerDocument.activeElement !== view.contentDOM) return;
    const proxy = view.contentDOM.querySelector<HTMLTextAreaElement>(`.${VISUAL_PROXY_CLASS}`);
    if (!proxy || !proxy.isConnected) return;
    this.runtime.setWantsFocus(view, true);
    proxy.focus({ preventScroll: true });
  }

  private scheduleActiveNormalization(view: EditorView, fromDocChange: boolean): void {
    if (this.normalizeScheduled) return;
    const val = view.state.field(this.visualField, false);
    if (!val?.active || !val.region || view.state.readOnly || view.composing) return;
    if (view.state.selection.ranges.length !== 1 || !view.state.selection.main.empty) return;
    if (val.region.contentFrom === val.region.contentTo) return;

    const parseAmbiguousBars = this.options.bridgeConfig.getParseAmbiguousBars();
    const tree = analyzeMathRegion(view.state, val.region, { parseAmbiguousBars }).tree;
    const relPos = view.state.selection.main.head - val.region.contentFrom;
    if (!planBracelessScriptNormalization(tree, relPos, { deferUnknownCommandAtCursor: fromDocChange })) {
      return;
    }

    this.normalizeScheduled = true;
    queueMicrotask(() => {
      this.normalizeScheduled = false;
      if (!view.dom.isConnected || view.state.readOnly || view.composing) return;
      const cur = view.state.field(this.visualField, false);
      if (!cur?.active || !cur.region) return;
      if (view.state.selection.ranges.length !== 1 || !view.state.selection.main.empty) return;
      if (cur.region.contentFrom === cur.region.contentTo) return;

      const curTree = analyzeMathRegion(view.state, cur.region, { parseAmbiguousBars }).tree;
      const curRelPos = view.state.selection.main.head - cur.region.contentFrom;
      const plan = planBracelessScriptNormalization(curTree, curRelPos, {
        deferUnknownCommandAtCursor: fromDocChange,
      });
      if (!plan) return;

      const region = cur.region;
      view.dispatch({
        changes: plan.edits.map((e) => ({
          from: region.contentFrom + e.from,
          to: region.contentFrom + e.to,
          insert: e.insert,
        })),
        selection: { anchor: region.contentFrom + plan.mappedRelPos },
        scrollIntoView: true,
        annotations: fromDocChange ? undefined : [Transaction.addToHistory.of(false)],
        userEvent: fromDocChange ? "input.type" : "struct-latex.normalize",
      });
    });
  }
}

export function createVisualInteractionPlugin(
  options: VisualMathExtensionOptions,
  runtime: VisualMathRuntime,
  visualField: StateField<VisualFieldValue>
): Extension {
  return ViewPlugin.fromClass(
    class extends VisualMathInteractionPlugin {
      constructor(view: EditorView) {
        super(view, options, runtime, visualField);
      }
    }
  );
}
