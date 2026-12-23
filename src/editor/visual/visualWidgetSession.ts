import { EditorView } from "@codemirror/view";
import {
  ensureMathJax,
  flushFinishRenderMath,
  isMathJaxLoaded,
  renderTexToElement,
} from "../mathJaxCache";
import {
  computeCaretRect,
  hitTestCaretStop,
  MeasuredGeometry,
  measureVisualGeometry,
  translateMeasuredGeometry,
} from "./geometryMap";
import {
  canCommitAsyncVisualPaste,
  readClipboardText,
  writeClipboardText,
} from "./proxyInputProtocol";
import { resolvePendingClickDisposition } from "./selectionGeometry";
import { showVisualContextMenu } from "./visualActionMenu";
import { VisualActionCallbacks, VisualActionPill } from "./visualActionPill";
import { handoffVisualFocusOnDestroy } from "./visualEditorFocusBridge";
import { VisualActiveContext, VisualEditSession } from "./visualEditSession";
import type { VisualMathWidgetData } from "./visualMathWidget";
import { VisualProxyAdapter } from "./visualProxyAdapter";
import { VisualSelectionOverlay } from "./visualSelectionOverlay";

/**
 * Owns the live mounted DOM instance of a `VisualMathWidget`, encapsulating MathJax
 * rendering, geometry measurement, caret/proxy alignment, pending click handoff,
 * selection overlay, floating action pill, and teardown lifecycle.
 */
export class VisualWidgetSession {
  readonly root: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly caretEl: HTMLElement;
  private readonly proxy: VisualProxyAdapter;
  private readonly overlay: VisualSelectionOverlay;
  private readonly actionPill: VisualActionPill;
  private readonly isBlockWidget: boolean;
  private readonly resizeObserver: ResizeObserver | null;

  private data: VisualMathWidgetData;
  private view: EditorView;
  private renderedTex: string | null = null;
  private renderedDisplay: boolean | null = null;
  private geom: MeasuredGeometry | null = null;
  private framedGeom: MeasuredGeometry | null = null;
  private measuredScroll = { left: 0, top: 0 };
  private relayoutRafId: number | null = null;
  private pendingRelayout: "scroll" | "full" | null = null;
  private renderSeq = 0;
  private destroyed = false;

  constructor(data: VisualMathWidgetData, view: EditorView) {
    this.data = data;
    this.view = view;
    this.isBlockWidget = data.isBlockWidget;

    const doc = view.dom.ownerDocument;
    this.root = data.isBlockWidget
      ? createDiv({ cls: "sl-visual-math sl-visual-block", attr: { contenteditable: "false" } })
      : createSpan({ cls: "sl-visual-math sl-visual-inline", attr: { contenteditable: "false" } });

    this.contentEl = createSpan({ cls: "sl-visual-content" });

    this.caretEl = createSpan({ cls: "sl-visual-caret", attr: { "aria-hidden": "true" } });

    const actionCallbacks = this.createActionCallbacks();
    this.actionPill = new VisualActionPill(doc, this.root, actionCallbacks, (node) =>
      this.overlay.isHandleNode(node)
    );

    const bridgeConfig = data.runtime.bridgeConfig;
    this.overlay = new VisualSelectionOverlay(this.root, {
      getView: () => this.view,
      getRegion: () => this.data.region,
      getStops: () => this.data.stops,
      getSelectionRange: () => this.data.selection,
      getParseAmbiguousBars: () => bridgeConfig.getParseAmbiguousBars(),
      isMobile: () => Boolean(bridgeConfig.isMobile),
      getScrollContainer: () => this.view.scrollDOM ?? null,
      ensureGeometry: () => this.ensureGeometry(),
      focusProxy: () => this.proxy.focus(),
      markWantsFocus: () => this.data.runtime.setWantsFocus(this.view, true),
      openContextMenu: (ev, hasSelection) => {
        showVisualContextMenu(ev, hasSelection, actionCallbacks);
      },
      showActionPill: (anchor, hasSelection) => this.actionPill.show(anchor, hasSelection),
      repositionActionPill: (anchor, hasSelection) =>
        this.actionPill.reposition(anchor, hasSelection),
      hideActionPill: () => this.actionPill.hide(),
      isActionPillVisible: () => this.actionPill.isVisible(),
    });

    this.proxy = new VisualProxyAdapter(doc, {
      getView: () => this.view,
      getActiveContext: () => this.activeContext(),
      getBridgeConfig: () => this.data.runtime.bridgeConfig,
      getGeometry: () => this.geom,
      isOwnedFocusTarget: (node) => this.root.contains(node) || this.overlay.isHandleNode(node),
      scheduleViewFocusSync: () => this.data.runtime.scheduleViewFocusSync(this.view),
      setWantsFocus: (wants) => this.data.runtime.setWantsFocus(this.view, wants),
      onFocusChanged: (focused) => {
        this.root.classList.toggle("is-focused", focused);
        this.overlay.setFocused(focused);
        this.data.runtime.onProxyFocusChanged?.(focused, this.root.ownerDocument);
      },
      hideTransientUi: () => this.overlay.hideTransientUi(),
      returnFocusToEditor: () => this.returnFocusToEditor(),
    });

    if (!this.isBlockWidget) {
      this.root.appendChild(this.overlay.frameLayerEl);
    }
    this.root.appendChild(this.overlay.layerEl);
    this.root.appendChild(this.contentEl);
    this.root.appendChild(this.caretEl);
    this.root.appendChild(this.proxy.element);
    this.overlay.mountHandles();

    this.resizeObserver = this.createResizeObserver();
    this.bindRootEvents();
    this.renderMath();
    this.focusProxyIfWanted();
  }

  canReuseFor(next: VisualMathWidgetData, prevBlockFrom: number): boolean {
    return (
      this.isBlockWidget === next.isBlockWidget &&
      prevBlockFrom === next.region.blockFrom
    );
  }

  update(nextData: VisualMathWidgetData, view: EditorView): void {
    const sourceChanged = this.data.source !== nextData.source;
    this.data = nextData;
    this.view = view;

    if (sourceChanged) {
      this.overlay.hideTransientUi();
    }

    const texChanged =
      this.renderedTex !== nextData.annotatedTex ||
      this.renderedDisplay !== nextData.region.isBlock;

    if (texChanged) this.renderMath();
    else this.positionCaretAndProxy();

    this.focusProxyIfWanted();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.renderSeq++;
    this.cancelScheduledRelayout();
    const proxyWasFocused = this.proxy.isActiveElement();
    this.proxy.destroy();
    this.resizeObserver?.disconnect();
    this.overlay.destroy();
    this.actionPill.destroy();

    const { view, data } = this;
    const { runtime } = data;
    if (proxyWasFocused) {
      runtime.onProxyFocusChanged?.(false, this.root.ownerDocument);
    }
    handoffVisualFocusOnDestroy({
      view,
      proxyWasFocused,
      wantsFocus: runtime.getWantsFocus(view),
      isViewDestroyed: () => runtime.isViewDestroyed(view),
      isVisualActive: () => runtime.isVisualActive(view),
      clearWantsFocus: () => runtime.setWantsFocus(view, false),
    });
  }

  private getWindow(): Window {
    return this.root.ownerDocument.defaultView ?? window;
  }

  private activeContext(): VisualActiveContext {
    return {
      region: this.data.region,
      source: this.data.source,
      stops: this.data.stops,
    };
  }

  private createEditSession(): VisualEditSession {
    return new VisualEditSession(
      this.view,
      this.activeContext(),
      this.data.runtime.bridgeConfig
    );
  }

  private cancelScheduledRelayout(): void {
    if (this.relayoutRafId !== null) {
      this.getWindow().cancelAnimationFrame(this.relayoutRafId);
      this.relayoutRafId = null;
    }
    this.pendingRelayout = null;
  }

  private measureGeometryNow(): MeasuredGeometry {
    this.cancelScheduledRelayout();
    this.measuredScroll = {
      left: this.contentEl.scrollLeft,
      top: this.contentEl.scrollTop,
    };
    this.geom = measureVisualGeometry(this.root, this.contentEl, this.overlay.layerEl, {
      includeAtomicBoxes: !this.isBlockWidget,
    });
    return this.geom;
  }

  private applyScrollTranslation(): void {
    this.cancelScheduledRelayout();
    if (!this.geom) return;
    const curLeft = this.contentEl.scrollLeft;
    const curTop = this.contentEl.scrollTop;
    const dx = this.measuredScroll.left - curLeft;
    const dy = this.measuredScroll.top - curTop;
    this.measuredScroll = { left: curLeft, top: curTop };
    this.geom = translateMeasuredGeometry(this.geom, dx, dy);
  }

  private scheduleRelayout(kind: "scroll" | "full"): void {
    if (this.destroyed || !this.root.isConnected) return;
    if (this.pendingRelayout === "full") return;
    this.pendingRelayout = kind;
    if (this.relayoutRafId !== null) return;
    this.relayoutRafId = this.getWindow().requestAnimationFrame(() => {
      this.relayoutRafId = null;
      const pending = this.pendingRelayout;
      this.pendingRelayout = null;
      if (this.destroyed || !this.root.isConnected || !pending) return;
      if (pending === "scroll" && this.geom) {
        this.applyScrollTranslation();
      } else {
        this.measureGeometryNow();
      }
      this.positionCaretAndProxy();
    });
  }

  private ensureGeometry(): MeasuredGeometry | null {
    if (!this.root.isConnected) return this.geom;
    if (!this.geom || this.pendingRelayout === "full") {
      return this.measureGeometryNow();
    }
    if (this.pendingRelayout === "scroll") {
      this.applyScrollTranslation();
    }
    return this.geom;
  }

  private returnFocusToEditor(): void {
    this.overlay.hideTransientUi();
    this.data.runtime.setWantsFocus(this.view, false);
    this.data.runtime.focusContentDom(this.view);
  }

  private focusProxyIfWanted(): void {
    const shouldFocus = this.view.hasFocus || this.data.runtime.getWantsFocus(this.view);
    if (!shouldFocus) return;
    queueMicrotask(() => {
      if (!this.destroyed) this.proxy.focus();
    });
  }

  private positionCaretAndProxy(): void {
    if (!this.root.isConnected) return;
    const geom = this.ensureGeometry();
    if (!geom) return;

    if (!this.isBlockWidget && this.framedGeom !== geom) {
      this.framedGeom = geom;
      this.overlay.syncInlineFrame(geom);
    }

    const { stops, caretStopIdx, selection } = this.data;
    const stop = stops[caretStopIdx] ?? stops[0];
    if (!stop) return;

    const rect = computeCaretRect(stop, geom);
    this.caretEl.style.setProperty("--sl-caret-x", `${rect.left}px`);
    this.caretEl.style.setProperty("--sl-caret-y", `${rect.top}px`);
    this.caretEl.style.setProperty("--sl-caret-h", `${rect.height}px`);
    this.caretEl.style.setProperty("--sl-caret-w", `${rect.width}px`);
    this.proxy.positionAt(rect);
    this.overlay.syncVisual(rect, geom);

    if (selection) {
      this.caretEl.classList.remove("sl-caret-blink");
    } else {
      this.caretEl.classList.remove("sl-caret-blink");
      void this.caretEl.offsetWidth;
      this.caretEl.classList.add("sl-caret-blink");
    }
  }

  private consumePendingClickIfAny(): void {
    const pending = this.data.runtime.getPendingClick(this.view);
    if (!pending) return;

    const disposition = resolvePendingClickDisposition(
      pending,
      Date.now(),
      this.data.region.blockFrom,
      this.geom !== null
    );
    if (disposition === "defer") return;
    this.data.runtime.clearPendingClick(this.view);
    if (disposition === "discard" || !this.geom) return;

    const idx = hitTestCaretStop(
      this.data.stops,
      this.geom,
      this.overlay.getOriginRect(),
      pending.clientX,
      pending.clientY
    );
    if (idx < 0) return;

    const stop = this.data.stops[idx];
    if (idx !== this.data.caretStopIdx) {
      this.view.dispatch({
        selection: { anchor: this.data.region.contentFrom + stop.offset },
        scrollIntoView: true,
        userEvent: "select.struct-latex",
      });
    }

    if (this.data.runtime.bridgeConfig.isMobile) {
      this.overlay.revealTouchCaretHandle();
    } else if (pending.pointerDown) {
      this.overlay.startMouseDrag(
        stop.offset,
        pending.clientX,
        pending.clientY,
        pending.dragClientX,
        pending.dragClientY
      );
    }
  }

  private renderMath(): void {
    const { annotatedTex, region, runtime } = this.data;
    const seq = ++this.renderSeq;

    const apply = (): void => {
      if (seq !== this.renderSeq) return;
      this.contentEl.replaceChildren();
      const res = renderTexToElement(this.contentEl, annotatedTex, region.isBlock);
      if (!res.ok || res.hasError || this.contentEl.querySelector("mjx-merror") !== null) {
        queueMicrotask(() => {
          if (!this.destroyed) runtime.enterSourceMode(this.view, this.data.region);
        });
        return;
      }

      this.renderedTex = annotatedTex;
      this.renderedDisplay = region.isBlock;
      this.geom = null;

      const finalizeMeasure = (allowConsumeClick: boolean): void => {
        if (seq !== this.renderSeq || !this.root.isConnected) return;
        this.measureGeometryNow();
        this.positionCaretAndProxy();
        if (allowConsumeClick) this.consumePendingClickIfAny();
      };

      if (this.root.isConnected) finalizeMeasure(false);
      const scheduleFrame = (): void => {
        this.getWindow().requestAnimationFrame(() => finalizeMeasure(true));
      };
      if (!res.cached) {
        void flushFinishRenderMath()
          .then(scheduleFrame)
          .catch(() => {});
      } else {
        scheduleFrame();
      }
    };

    if (isMathJaxLoaded()) {
      apply();
      return;
    }
    void ensureMathJax().then(apply, () => {
      if (seq === this.renderSeq && !this.destroyed) {
        runtime.enterSourceMode(this.view, this.data.region);
      }
    });
  }

  private createResizeObserver(): ResizeObserver | null {
    if (typeof ResizeObserver === "undefined") return null;
    const ro = new ResizeObserver(() => {
      this.scheduleRelayout("full");
    });
    ro.observe(this.root);
    if (this.view.contentDOM) ro.observe(this.view.contentDOM);
    if (this.view.scrollDOM) ro.observe(this.view.scrollDOM);
    return ro;
  }

  private bindRootEvents(): void {
    // Fallback for mobile WebViews (e.g. iOS WKWebView) that only honor `.focus()` during `click`
    this.root.addEventListener("click", (event) => {
      event.stopPropagation();
      if (this.overlay.isHandleNode(event.target as Node | null)) return;
      if (!this.proxy.isActiveElement()) {
        this.data.runtime.setWantsFocus(this.view, true);
        this.proxy.focus();
      }
    });

    // Reposition caret and selection highlights when wide block formulas scroll horizontally
    this.contentEl.addEventListener(
      "scroll",
      (event) => {
        if (!this.root.isConnected) return;
        this.overlay.hideTransientUi();
        this.scheduleRelayout(
          event.target === this.contentEl && this.geom ? "scroll" : "full"
        );
      },
      { capture: true, passive: true }
    );
  }

  private createActionCallbacks(): VisualActionCallbacks {
    return {
      onCut: () => {
        if (this.destroyed) return;
        const cutText = this.createEditSession().cutSelection();
        if (cutText !== null) void writeClipboardText(cutText);
        this.overlay.hideTransientUi();
        this.proxy.focus();
      },
      onCopy: () => {
        if (this.destroyed) return;
        const copied = this.createEditSession().getCopyText();
        if (copied !== null) void writeClipboardText(copied);
        this.proxy.focus();
      },
      onPaste: () => {
        if (this.destroyed) return;
        const expectedDoc = this.view.state.doc;
        const expectedSelection = this.view.state.selection;
        this.data.runtime.setWantsFocus(this.view, true);
        this.overlay.hideTransientUi();
        void readClipboardText().then((text) => {
          const ownerDoc = this.root.ownerDocument;
          if (
            !canCommitAsyncVisualPaste({
              destroyed: this.destroyed,
              rootConnected: this.root.isConnected,
              text,
              readOnly: this.view.state.readOnly,
              doc: this.view.state.doc,
              expectedDoc,
              selection: this.view.state.selection,
              expectedSelection,
              viewDestroyed: this.data.runtime.isViewDestroyed(this.view),
              visualActive: this.data.runtime.isVisualActive(this.view),
              ownerDocument: ownerDoc,
              workspaceLeaf: this.view.dom.closest?.(".workspace-leaf") ?? null,
              isInsideEditor: (el) => this.root.contains(el) || this.view.dom.contains(el),
              proxyIsActiveElement: this.proxy.isActiveElement(),
              wantsFocus: this.data.runtime.getWantsFocus(this.view),
            })
          ) {
            return;
          }
          this.createEditSession().commitTextInput(text, true);
          this.proxy.focus();
        });
      },
      onSelectAll: () => {
        if (this.destroyed) return;
        this.overlay.requestActionPillRefresh();
        this.createEditSession().selectAll(() => this.returnFocusToEditor());
      },
      onShowSource: () => {
        if (this.destroyed) return;
        this.overlay.hideTransientUi();
        this.data.runtime.enterSourceMode(this.view, this.data.region);
      },
    };
  }
}
