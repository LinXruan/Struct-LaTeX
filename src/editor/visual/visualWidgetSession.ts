import { EditorView } from "@codemirror/view";
import {
  createTableHostScrollObserver,
  HostScrollObserver,
  resolveHostScrollContainer,
} from "../editorHostScroll";
import { isVimCommandModeView } from "../vimMode";
import { computeCaretRect } from "./caretGeometry";
import { MeasuredGeometry } from "./geometryMap";
import { createVisualActionCallbacks, showVisualContextMenu } from "./visualActionMenu";
import { VisualActionPill } from "./visualActionPill";
import {
  consumePendingVisualClick,
  isPendingClickActiveForRegion,
  PendingClickConsumeOutcome,
} from "./visualPendingClick";
import { handoffVisualFocusOnDestroy } from "./visualEditorFocusBridge";
import { VisualActiveContext, VisualEditSession } from "./visualEditSession";
import type { VisualActiveSessionHandle, VisualMathWidgetData } from "./visualMathWidget";
import { VisualProxyAdapter } from "./visualProxyAdapter";
import { VisualRenderController } from "./visualRenderController";
import { VisualSelectionOverlay } from "./visualSelectionOverlay";

/**
 * Owns the live mounted DOM instance of a `VisualMathWidget`, coordinating the proxy
 * textarea, selection overlay, floating action pill, caret alignment, pending click
 * handoff, and teardown lifecycle while delegating MathJax rendering & measurement
 * to `VisualRenderController`.
 */
export class VisualWidgetSession implements VisualActiveSessionHandle {
  readonly root: HTMLElement;
  private readonly contentEl: HTMLElement;
  private readonly caretEl: HTMLElement;
  private readonly proxy: VisualProxyAdapter;
  private readonly overlay: VisualSelectionOverlay;
  private readonly actionPill: VisualActionPill;
  private readonly renderer: VisualRenderController;
  private readonly isBlockWidget: boolean;

  private data: VisualMathWidgetData;
  private view: EditorView;
  private framedGeom: MeasuredGeometry | null = null;
  private tableScrollObserver: HostScrollObserver | null = null;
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

    const actionCallbacks = createVisualActionCallbacks({
      isDestroyed: () => this.destroyed,
      getRoot: () => this.root,
      getView: () => this.view,
      getRegion: () => this.data.region,
      getRuntime: () => this.data.runtime,
      createEditSession: () => this.createEditSession(),
      isProxyActiveElement: () => this.proxy.isActiveElement(),
      focusProxy: () => this.focusProxy(),
      hideTransientUi: () => this.overlay.hideTransientUi(),
      requestActionPillRefresh: () => this.overlay.requestActionPillRefresh(),
      returnFocusToEditor: () => this.returnFocusToEditor(),
    });
    this.actionPill = new VisualActionPill(doc, this.root, actionCallbacks, (n) =>
      this.overlay.isHandleNode(n)
    );

    const bridgeConfig = data.runtime.bridgeConfig;
    this.overlay = new VisualSelectionOverlay(this.root, {
      getView: () => this.view,
      getRegion: () => this.data.region,
      getStops: () => this.data.stops,
      getSelectionRange: () => this.data.selection,
      getParseAmbiguousBars: () => bridgeConfig.getParseAmbiguousBars(),
      isMobile: () => Boolean(bridgeConfig.isMobile),
      getScrollContainer: () => resolveHostScrollContainer(this.view),
      ensureGeometry: () => this.renderer.ensureGeometry(),
      focusProxy: () => this.focusProxy(),
      markWantsFocus: () => this.data.runtime.setWantsFocus(this.view, true),
      openContextMenu: (ev, hasSel) => showVisualContextMenu(ev, hasSel, actionCallbacks),
      showActionPill: (anchor, hasSel) => this.actionPill.show(anchor, hasSel),
      repositionActionPill: (anchor, hasSel) => this.actionPill.reposition(anchor, hasSel),
      hideActionPill: () => this.actionPill.hide(),
      isActionPillVisible: () => this.actionPill.isVisible(),
    });

    this.proxy = new VisualProxyAdapter(doc, {
      getView: () => this.view,
      getActiveContext: () => this.activeContext(),
      getBridgeConfig: () => this.data.runtime.bridgeConfig,
      getGeometry: () => this.renderer.getGeometry(),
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

    this.renderer = new VisualRenderController({
      root: this.root,
      contentEl: this.contentEl,
      isBlockWidget: this.isBlockWidget,
      getOriginEl: () => this.overlay.layerEl,
      getObserveTargets: () => [this.root, this.view.contentDOM, this.view.scrollDOM],
      onGeometryUpdated: (allowConsumeClick) => {
        if (allowConsumeClick) {
          if (this.consumePendingClickIfAny() !== "fallback") return;
        } else if (this.hasPendingClickForRegion()) {
          return;
        }
        this.positionCaretAndProxy();
      },
      onRenderFailed: () => this.data.runtime.enterSourceMode(this.view, this.data.region),
    });

    if (!this.isBlockWidget) this.root.appendChild(this.overlay.frameLayerEl);
    this.root.append(this.overlay.layerEl, this.contentEl, this.caretEl, this.proxy.element);
    this.overlay.mountHandles();

    this.data.runtime.registerSession(this.view, this);
    this.bindRootEvents();
    this.renderer.render(this.data.annotatedTex, this.data.region.isBlock);
    this.focusProxyIfWanted();
  }

  canReuseFor(next: VisualMathWidgetData, prevBlockFrom: number): boolean {
    return this.isBlockWidget === next.isBlockWidget && prevBlockFrom === next.region.blockFrom;
  }

  update(nextData: VisualMathWidgetData, view: EditorView): void {
    const sourceChanged = this.data.source !== nextData.source;
    const viewChanged = this.view !== view;
    if (viewChanged) {
      this.data.runtime.unregisterSession(this.view, this);
    }
    this.data = nextData;
    this.view = view;
    this.data.runtime.registerSession(view, this);
    if (viewChanged) {
      this.bindTableScrollObserver();
    } else {
      this.tableScrollObserver?.sync();
    }

    if (sourceChanged) {
      this.overlay.hideTransientUi();
    }

    if (!this.renderer.hasSameRender(nextData.annotatedTex, nextData.region.isBlock)) {
      this.renderer.render(nextData.annotatedTex, nextData.region.isBlock);
    } else if (!this.hasPendingClickForRegion()) {
      this.positionCaretAndProxy();
    }

    this.focusProxyIfWanted();
  }

  focusProxy(): boolean {
    if (this.destroyed) return false;
    return this.proxy.focus();
  }

  isProxyComposing(): boolean {
    return !this.destroyed && this.proxy.isComposing();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    const { view, data } = this;
    const { runtime } = data;
    runtime.unregisterSession(view, this);

    const proxyWasFocused = this.proxy.isActiveElement();
    this.tableScrollObserver?.destroy();
    this.tableScrollObserver = null;
    this.proxy.destroy();
    this.renderer.destroy();
    this.overlay.destroy();
    this.actionPill.destroy();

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
      focusContentDom: () => runtime.focusContentDom(view),
    });
  }

  private activeContext(): VisualActiveContext {
    return { region: this.data.region, source: this.data.source, stops: this.data.stops };
  }

  private createEditSession(): VisualEditSession {
    return new VisualEditSession(this.view, this.activeContext(), this.data.runtime.bridgeConfig);
  }

  private returnFocusToEditor(): void {
    this.overlay.hideTransientUi();
    this.data.runtime.setWantsFocus(this.view, false);
    this.data.runtime.focusContentDom(this.view);
  }

  private focusProxyIfWanted(): void {
    if (isVimCommandModeView(this.view)) return;
    const shouldFocus = this.view.hasFocus || this.data.runtime.getWantsFocus(this.view);
    if (!shouldFocus) return;
    queueMicrotask(() => {
      if (!this.destroyed && !isVimCommandModeView(this.view)) this.proxy.focus();
    });
  }

  private hasPendingClickForRegion(): boolean {
    return isPendingClickActiveForRegion(
      this.data.runtime.getPendingClick(this.view),
      Date.now(),
      this.data.region.blockFrom
    );
  }

  private positionCaretAndProxy(): void {
    this.tableScrollObserver?.sync();
    if (!this.root.isConnected) return;
    const geom = this.renderer.ensureGeometry();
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
    this.caretEl.classList.add("is-positioned");
    this.proxy.positionAt(rect);
    this.overlay.syncVisual(rect, geom);

    this.caretEl.classList.remove("sl-caret-blink");
    if (!selection) {
      void this.caretEl.offsetWidth;
      this.caretEl.classList.add("sl-caret-blink");
    }
  }

  private consumePendingClickIfAny(): PendingClickConsumeOutcome {
    return consumePendingVisualClick({
      view: this.view,
      runtime: this.data.runtime,
      region: this.data.region,
      stops: this.data.stops,
      caretStopIdx: this.data.caretStopIdx,
      geom: this.renderer.getGeometry(),
      getOriginRect: () => this.overlay.getOriginRect(),
      positionCaret: () => this.positionCaretAndProxy(),
      revealTouchCaretHandle: () => this.overlay.revealTouchCaretHandle(),
      startMouseDrag: (anchorRel, downX, downY, dragX, dragY) =>
        this.overlay.startMouseDrag(anchorRel, downX, downY, dragX, dragY),
    });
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
        this.renderer.scheduleRelayout(
          event.target === this.contentEl && this.renderer.getGeometry() ? "scroll" : "full"
        );
      },
      { capture: true, passive: true }
    );

    this.bindTableScrollObserver();
  }

  private bindTableScrollObserver(): void {
    this.tableScrollObserver?.destroy();
    this.tableScrollObserver = createTableHostScrollObserver(
      this.view,
      () => {
        if (!this.root.isConnected) return;
        this.overlay.hideTransientUi();
        this.renderer.scheduleRelayout(this.renderer.getGeometry() ? "scroll" : "full");
      },
      { includeOwnScroller: true, includeHostScroller: false }
    );
  }
}
