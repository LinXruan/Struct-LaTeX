import { Extension, StateField } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import {
  isNodeInNestedEditor,
  isTargetInChildTableWidget,
} from "../editorHostContext";
import { ensureMathJax } from "../mathJaxCache";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { isVimCommandModeView } from "../vimMode";
import {
  enterVisualRegionAtBoundary,
  isVisualEntryEligibleRegion,
  resolveVisualRenderTex,
  VisualNormalizationScheduler,
} from "./visualBoundaryEntry";
import {
  attachVisualViewFocusBridge,
  isVisualProxyFocusedInEditor,
  VisualViewFocusBridge,
} from "./visualEditorFocusBridge";
import type { VisualFieldValue } from "./visualMathField";
import {
  PointerExitHoldTracker,
  VisualMathExtensionOptions,
  VisualMathRuntime,
} from "./visualMathRuntime";
import { PendingClickCoords } from "./visualMathWidget";
import {
  isRegionCoveredBySourceRange,
  resolveMathBlockFromEditButton,
  resolveRegionFromClickedMathEl,
  resolveSourceEntryPos,
} from "./visualRegionLocator";
import { VisualNativeBlockSuppressor } from "./visualNativeBlockSuppressor";

/**
 * Handles click-to-enter capture over rendered Obsidian math, visual active CSS classes,
 * silent `contentDOM` focus handoff, pointer-exit passive hold tracking, active-session
 * proxy convergence, and generation-guarded braceless-script normalization.
 */
export class VisualMathInteractionPlugin {
  private readonly focusBridge: VisualViewFocusBridge;
  private readonly normalizer: VisualNormalizationScheduler;
  private readonly pointerExitHold: PointerExitHoldTracker;
  private readonly nativeBlockSuppressor: VisualNativeBlockSuppressor;
  private readonly onMouseDownCapture: (event: MouseEvent) => void;
  private readonly onClickCapture: (event: MouseEvent) => void;
  private readonly onContentFocus: () => void;
  private pendingDragCleanup: (() => void) | null = null;
  private suppressSyncOnContentFocus = false;

  constructor(
    private readonly view: EditorView,
    private readonly options: VisualMathExtensionOptions,
    private readonly runtime: VisualMathRuntime,
    private readonly visualField: StateField<VisualFieldValue>
  ) {
    this.runtime.clearViewDestroyed(view);
    this.focusBridge = attachVisualViewFocusBridge(view);
    this.normalizer = new VisualNormalizationScheduler({
      getParseAmbiguousBars: () => this.options.bridgeConfig.getParseAmbiguousBars(),
      isViewDestroyed: (v) => this.runtime.isViewDestroyed(v),
      getActiveRegion: (v) => {
        const val = v.state.field(this.visualField, false);
        return val?.active ? val.region : null;
      },
    });
    this.pointerExitHold = new PointerExitHoldTracker(view, {
      isEnabled: () => this.options.isEnabled(),
      hasVisualShield: () =>
        (this.view.state.field(this.visualField, false)?.shieldedRanges.length ?? 0) > 0,
      hasPassiveHold: () =>
        (this.view.state.field(this.visualField, false)?.passiveHoldRanges.length ?? 0) > 0,
      isViewDestroyed: () => this.runtime.isViewDestroyed(this.view),
    });
    this.runtime.attachView(view, {
      scheduleFocusSync: () => this.focusBridge.scheduleFocusSync(),
      focusContentDom: () => this.focusContentDomSilently(),
      isPointerExitHeld: () => this.pointerExitHold.isHeld(),
    });
    void ensureMathJax().catch(() => {});
    this.nativeBlockSuppressor = new VisualNativeBlockSuppressor(view);
    this.syncClasses(view);
    this.syncProxyFocus(view);
    this.normalizer.schedule(view, false);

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
    if (isHistoryNav) {
      this.normalizer.invalidate();
      return;
    }
    this.normalizer.schedule(update.view, update.docChanged);
  }

  destroy(): void {
    this.normalizer.destroy();
    this.pointerExitHold.destroy();
    this.runtime.markViewDestroyed(this.view);
    this.runtime.detachView(this.view);
    this.focusBridge.detach();
    this.nativeBlockSuppressor.destroy();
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

  private resetPointerIntent(): void {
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
    if (target && isNodeInNestedEditor(target, this.view.dom)) {
      if (!isClick && event.button === 0) {
        this.resetPointerIntent();
      }
      return;
    }

    const isOutsideVisual =
      !target ||
      (!target.closest(".sl-visual-math") && !target.closest(".sl-visual-handle-layer"));

    if (!isClick && event.button === 0 && isOutsideVisual) {
      if (!this.view.state.readOnly && isVisualProxyFocusedInEditor(this.view.dom)) {
        this.focusContentDomSilently();
      }
      // Always clear stale focus/click intent before any modifier-key or edit-button early return
      this.resetPointerIntent();
    }

    if (!this.options.isEnabled() || event.button !== 0) return;
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.view.state.readOnly || !this.view.state.field(editorLivePreviewField, false)) return;
    if (!target) return;
    if (isTargetInChildTableWidget(target, this.view.dom)) return;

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
    if (isVimCommandModeView(this.view)) return;

    const mathEl = target.closest(".cm-callout")
      ? null
      : target.closest(".sl-passive-math, .math, .math-block");
    if (!mathEl) return;

    const region = resolveRegionFromClickedMathEl(
      this.view,
      mathEl,
      event.clientX,
      event.clientY,
      (st, candidate): candidate is MathRegion =>
        isVisualEntryEligibleRegion(st, candidate, this.options)
    );
    if (!region) return;
    const activeSourceRange = this.view.state.field(this.visualField, false)?.sourceRange ?? null;
    if (isRegionCoveredBySourceRange(region, activeSourceRange)) return;

    const parseAmbiguousBars = this.options.bridgeConfig.getParseAmbiguousBars();
    const tree = analyzeMathRegion(this.view.state, region, { parseAmbiguousBars }).tree;
    if (resolveVisualRenderTex(tree, region.isBlock) === null) return;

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

    enterVisualRegionAtBoundary(this.view, region, this.options, this.runtime, false, true, true);
  }

  private syncClasses(view: EditorView): void {
    const val = view.state.field(this.visualField, false);
    const hasBlockWidget = Boolean(val?.hasBlockWidget);
    view.dom.classList.toggle("sl-visual-active", Boolean(val?.active));
    view.dom.classList.toggle("sl-visual-block-active", hasBlockWidget);
    this.nativeBlockSuppressor.sync(hasBlockWidget);
  }

  /**
   * Synchronously hands focus from CM6 `contentDOM` to the registered live visual session's
   * input proxy so rapid keystrokes never leak into `contentDOM` outside the closing delimiter.
   */
  private syncProxyFocus(view: EditorView): void {
    const val = view.state.field(this.visualField, false);
    if (!val?.active || view.state.readOnly || isVimCommandModeView(view)) return;
    if (view.dom.ownerDocument.activeElement !== view.contentDOM) return;
    if (this.runtime.focusActiveProxy(view)) {
      this.runtime.setWantsFocus(view, true);
    }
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
