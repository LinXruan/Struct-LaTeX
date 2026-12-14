import { EditorView, WidgetType } from "@codemirror/view";
import { CaretStop } from "../../visual/caretModel";
import {
  ensureMathJax,
  flushFinishRenderMath,
  isMathJaxLoaded,
  renderTexToElement,
} from "../mathJaxCache";
import { MathRegion } from "../mathRegion";
import {
  computeCaretRect,
  hitTestCaretStop,
  MeasuredGeometry,
  measureVisualGeometry,
} from "./geometryMap";
import { showVisualContextMenu } from "./visualActionMenu";
import { VisualActionCallbacks, VisualActionPill } from "./visualActionPill";
import { VISUAL_PROXY_CLASS } from "./visualEditorFocusBridge";
import {
  classifyProxyBeforeInput,
  classifyProxyInput,
  executeVisualBackspace,
  executeVisualCut,
  executeVisualEnter,
  executeVisualSelectAll,
  getVisualSelectionCopyText,
  handleVisualKeydown,
  handleVisualTextInput,
  ProxyActionKind,
  readClipboardText,
  resetProxyTextarea,
  stripProxySentinel,
  VisualActiveContext,
  VisualBridgeConfig,
  writeClipboardText,
} from "./visualInputBridge";
import { VisualSelectionOverlay } from "./visualSelectionOverlay";

export interface PendingClickCoords {
  clientX: number;
  clientY: number;
  at: number;
  pointerDown?: boolean;
  dragClientX?: number;
  dragClientY?: number;
}

export interface VisualWidgetSelection {
  anchor: number;
  head: number;
  from: number;
  to: number;
}

export interface VisualWidgetRuntime {
  bridgeConfig: VisualBridgeConfig;
  ensureFocusBridge: (view: EditorView) => void;
  getPendingClick: (view: EditorView) => PendingClickCoords | null;
  clearPendingClick: (view: EditorView) => void;
  setWantsFocus: (view: EditorView, wants: boolean) => void;
  getWantsFocus: (view: EditorView) => boolean;
  triggerFallback: (view: EditorView, blockKey: string) => void;
  isVisualActive: (view: EditorView) => boolean;
}

export interface VisualMathWidgetData {
  region: MathRegion;
  source: string;
  annotatedTex: string;
  stops: readonly CaretStop[];
  caretStopIdx: number;
  selection: VisualWidgetSelection | null;
  blockKey: string;
  isBlockWidget: boolean;
  runtime: VisualWidgetRuntime;
}

interface WidgetDomState {
  widget: VisualMathWidget;
  view: EditorView;
  root: HTMLElement;
  contentEl: HTMLElement;
  caretEl: HTMLElement;
  proxyEl: HTMLTextAreaElement;
  overlay: VisualSelectionOverlay;
  actionPill: VisualActionPill;
  isBlockWidget: boolean;
  renderedTex: string | null;
  renderedDisplay: boolean | null;
  geom: MeasuredGeometry | null;
  composing: boolean;
  suppressNextInputKind: ProxyActionKind | null;
  resizeObserver: ResizeObserver | null;
  renderSeq: number;
}

const widgetStates = new WeakMap<HTMLElement, WidgetDomState>();

function activeContextOf(w: VisualMathWidget): VisualActiveContext {
  return {
    region: w.data.region,
    source: w.data.source,
    stops: w.data.stops,
  };
}

function positionCaretAndProxy(state: WidgetDomState): void {
  const { widget, root, caretEl, proxyEl, overlay } = state;
  if (!root.isConnected) return;

  if (!state.geom) {
    state.geom = measureVisualGeometry(root, state.contentEl);
  }

  const { stops, caretStopIdx, selection } = widget.data;
  const stop = stops[caretStopIdx] ?? stops[0];
  if (!stop) return;

  const rect = computeCaretRect(stop, state.geom);
  caretEl.style.setProperty("--sl-caret-x", `${rect.left}px`);
  caretEl.style.setProperty("--sl-caret-y", `${rect.top}px`);
  caretEl.style.setProperty("--sl-caret-h", `${rect.height}px`);
  caretEl.style.setProperty("--sl-caret-w", `${rect.width}px`);
  proxyEl.style.setProperty("--sl-caret-x", `${rect.left}px`);
  proxyEl.style.setProperty("--sl-caret-y", `${rect.top}px`);
  proxyEl.style.setProperty("--sl-caret-h", `${rect.height}px`);

  overlay.syncVisual(rect, state.geom);

  if (selection) {
    caretEl.classList.remove("sl-caret-blink");
  } else {
    // Briefly restart blink so caret stays visible during active motion
    caretEl.classList.remove("sl-caret-blink");
    void caretEl.offsetWidth;
    caretEl.classList.add("sl-caret-blink");
  }
}

function consumePendingClickIfAny(state: WidgetDomState): void {
  const { widget, view, root } = state;
  const pending = widget.data.runtime.getPendingClick(view);
  if (!pending) return;
  widget.data.runtime.clearPendingClick(view);
  if (Date.now() - pending.at > 400 || !state.geom) return;

  const idx = hitTestCaretStop(
    widget.data.stops,
    state.geom,
    root.getBoundingClientRect(),
    pending.clientX,
    pending.clientY
  );
  if (idx < 0) return;

  const stop = widget.data.stops[idx];
  if (idx !== widget.data.caretStopIdx) {
    view.dispatch({
      selection: { anchor: widget.data.region.contentFrom + stop.offset },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  if (widget.data.runtime.bridgeConfig.isMobile) {
    state.overlay.revealTouchCaretHandle();
  } else if (pending.pointerDown) {
    state.overlay.startMouseDrag(
      stop.offset,
      pending.clientX,
      pending.clientY,
      pending.dragClientX,
      pending.dragClientY
    );
  }
}

function renderWidgetMath(state: WidgetDomState): void {
  const { widget, view, contentEl, root } = state;
  const { annotatedTex, region, blockKey, runtime } = widget.data;
  const seq = ++state.renderSeq;

  const apply = (): void => {
    if (seq !== state.renderSeq) return;
    contentEl.replaceChildren();
    const res = renderTexToElement(contentEl, annotatedTex, region.isBlock);
    if (!res.ok || contentEl.querySelector("mjx-merror") !== null) {
      queueMicrotask(() => runtime.triggerFallback(view, blockKey));
      return;
    }

    state.renderedTex = annotatedTex;
    state.renderedDisplay = region.isBlock;
    state.geom = null;

    const finalizeMeasure = (allowConsumeClick: boolean): void => {
      if (seq !== state.renderSeq || !root.isConnected) return;
      state.geom = measureVisualGeometry(root, contentEl);
      positionCaretAndProxy(state);
      if (allowConsumeClick) {
        consumePendingClickIfAny(state);
      }
    };

    if (root.isConnected) {
      finalizeMeasure(false);
    }
    if (!res.cached) {
      void flushFinishRenderMath().then(() => {
        window.requestAnimationFrame(() => finalizeMeasure(true));
      });
    } else {
      window.requestAnimationFrame(() => finalizeMeasure(true));
    }
  };

  if (isMathJaxLoaded()) {
    apply();
    return;
  }

  void ensureMathJax().then(() => {
    apply();
  });
}

function focusProxyElement(state: WidgetDomState): void {
  const { widget, view, proxyEl, root } = state;
  if (!proxyEl.isConnected) return;
  widget.data.runtime.ensureFocusBridge(view);
  if (root.ownerDocument.activeElement !== proxyEl) {
    proxyEl.focus({ preventScroll: true });
  }
  if (!state.composing) {
    resetProxyTextarea(proxyEl);
  }
  root.classList.add("is-focused");
  state.overlay.setFocused(true);
}

function focusProxyIfWanted(state: WidgetDomState): void {
  const { widget, view } = state;
  const shouldFocus = view.hasFocus || widget.data.runtime.getWantsFocus(view);
  if (!shouldFocus) return;

  queueMicrotask(() => {
    focusProxyElement(state);
  });
}

function createActionCallbacks(getState: () => WidgetDomState | null): VisualActionCallbacks {
  return {
    onCut: () => {
      const s = getState();
      if (!s) return;
      const cutText = executeVisualCut(
        s.view,
        activeContextOf(s.widget),
        s.widget.data.runtime.bridgeConfig
      );
      if (cutText !== null) {
        void writeClipboardText(cutText);
      }
      s.overlay.hideTransientUi();
      focusProxyElement(s);
    },
    onCopy: () => {
      const s = getState();
      if (!s) return;
      const copied = getVisualSelectionCopyText(
        s.view,
        activeContextOf(s.widget),
        s.widget.data.runtime.bridgeConfig
      );
      if (copied !== null) {
        void writeClipboardText(copied);
      }
      focusProxyElement(s);
    },
    onPaste: () => {
      const s = getState();
      if (!s) return;
      s.overlay.hideTransientUi();
      void readClipboardText().then((text) => {
        const cur = getState();
        if (!cur || !cur.root.isConnected || !text) return;
        handleVisualTextInput(
          cur.view,
          text,
          activeContextOf(cur.widget),
          cur.widget.data.runtime.bridgeConfig,
          true
        );
        focusProxyElement(cur);
      });
    },
    onSelectAll: () => {
      const s = getState();
      if (!s) return;
      s.overlay.requestActionPillRefresh();
      executeVisualSelectAll(
        s.view,
        activeContextOf(s.widget),
        s.widget.data.runtime.bridgeConfig,
        () => {
          s.overlay.hideTransientUi();
          s.widget.data.runtime.setWantsFocus(s.view, false);
          s.view.focus();
        }
      );
    },
  };
}

function bindWidgetEvents(state: WidgetDomState): void {
  const { root, contentEl, proxyEl, overlay } = state;

  const returnFocusToEditor = (): void => {
    overlay.hideTransientUi();
    state.widget.data.runtime.setWantsFocus(state.view, false);
    state.view.focus();
  };

  // Fallback for mobile WebViews (e.g. iOS WKWebView) that only honor `.focus()` during `click`
  root.addEventListener("click", (event) => {
    event.stopPropagation();
    if (overlay.isHandleNode(event.target as Node | null)) return;
    if (root.ownerDocument.activeElement !== proxyEl) {
      state.widget.data.runtime.setWantsFocus(state.view, true);
      focusProxyElement(state);
    }
  });

  // Reposition caret and selection highlights when wide block formulas scroll horizontally
  contentEl.addEventListener(
    "scroll",
    () => {
      if (!root.isConnected) return;
      overlay.hideTransientUi();
      state.geom = null;
      positionCaretAndProxy(state);
    },
    { capture: true, passive: true }
  );

  proxyEl.addEventListener("focus", () => {
    state.widget.data.runtime.ensureFocusBridge(state.view);
    root.classList.add("is-focused");
    overlay.setFocused(true);
    state.widget.data.runtime.setWantsFocus(state.view, true);
    if (!state.composing) resetProxyTextarea(proxyEl);
  });

  proxyEl.addEventListener("blur", (event) => {
    const next = event.relatedTarget as (Node & { closest?: (sel: string) => Element | null }) | null;
    if (next && (root.contains(next) || overlay.isHandleNode(next))) return;
    if (next && typeof next.closest === "function" && next.closest(".mobile-toolbar")) return;
    overlay.hideTransientUi();
    overlay.setFocused(false);
    root.classList.remove("is-focused");
    if (next === state.view.contentDOM) return;
    state.widget.data.runtime.setWantsFocus(state.view, false);
  });

  proxyEl.addEventListener("keydown", (event) => {
    if (event.key !== "Shift" && event.key !== "Control" && event.key !== "Meta" && event.key !== "Alt") {
      overlay.hideTransientUi();
    }
    handleVisualKeydown(
      event,
      state.view,
      activeContextOf(state.widget),
      state.geom,
      state.widget.data.runtime.bridgeConfig,
      returnFocusToEditor
    );
  });

  proxyEl.addEventListener("compositionstart", () => {
    state.composing = true;
    overlay.hideTransientUi();
  });

  proxyEl.addEventListener("compositionend", () => {
    state.composing = false;
    const committed = stripProxySentinel(proxyEl.value);
    resetProxyTextarea(proxyEl);
    if (committed) {
      handleVisualTextInput(
        state.view,
        committed,
        activeContextOf(state.widget),
        state.widget.data.runtime.bridgeConfig,
        false
      );
    }
  });

  proxyEl.addEventListener("beforeinput", (event) => {
    const decision = classifyProxyBeforeInput(
      event.inputType ?? "",
      event.cancelable,
      state.composing
    );
    if (decision.kind !== "handle") return;

    event.preventDefault();
    overlay.hideTransientUi();
    state.suppressNextInputKind = decision.suppressInput;
    queueMicrotask(() => {
      if (state.suppressNextInputKind === decision.suppressInput) {
        state.suppressNextInputKind = null;
      }
    });
    resetProxyTextarea(proxyEl);
    if (decision.action === "backspace") {
      executeVisualBackspace(
        state.view,
        state.widget.data.runtime.bridgeConfig,
        state.widget.data.region
      );
    } else {
      executeVisualEnter(
        state.view,
        activeContextOf(state.widget),
        state.widget.data.runtime.bridgeConfig
      );
    }
  });

  proxyEl.addEventListener("input", (event) => {
    const inputType = (event as InputEvent).inputType ?? "";
    const decision = classifyProxyInput(
      proxyEl.value,
      inputType,
      state.composing,
      state.suppressNextInputKind
    );
    state.suppressNextInputKind = null;

    if (decision.kind === "ignore") {
      if (!state.composing) resetProxyTextarea(proxyEl);
      return;
    }

    overlay.hideTransientUi();
    resetProxyTextarea(proxyEl);
    if (decision.kind === "backspace") {
      executeVisualBackspace(
        state.view,
        state.widget.data.runtime.bridgeConfig,
        state.widget.data.region
      );
    } else if (decision.kind === "enter") {
      executeVisualEnter(
        state.view,
        activeContextOf(state.widget),
        state.widget.data.runtime.bridgeConfig
      );
    } else {
      handleVisualTextInput(
        state.view,
        decision.text,
        activeContextOf(state.widget),
        state.widget.data.runtime.bridgeConfig,
        false
      );
    }
  });

  proxyEl.addEventListener("copy", (event) => {
    const copied = getVisualSelectionCopyText(
      state.view,
      activeContextOf(state.widget),
      state.widget.data.runtime.bridgeConfig
    );
    if (copied === null) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", copied);
  });

  proxyEl.addEventListener("cut", (event) => {
    const cutText = executeVisualCut(
      state.view,
      activeContextOf(state.widget),
      state.widget.data.runtime.bridgeConfig
    );
    if (cutText === null) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", cutText);
    overlay.hideTransientUi();
    resetProxyTextarea(proxyEl);
  });

  proxyEl.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain") ?? "";
    overlay.hideTransientUi();
    resetProxyTextarea(proxyEl);
    if (text) {
      handleVisualTextInput(
        state.view,
        text,
        activeContextOf(state.widget),
        state.widget.data.runtime.bridgeConfig,
        true
      );
    }
  });
}

function selectionsEqual(
  a: VisualWidgetSelection | null,
  b: VisualWidgetSelection | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.anchor === b.anchor && a.head === b.head && a.from === b.from && a.to === b.to;
}

export class VisualMathWidget extends WidgetType {
  constructor(readonly data: VisualMathWidgetData) {
    super();
  }

  eq(other: VisualMathWidget): boolean {
    return (
      this.data.isBlockWidget === other.data.isBlockWidget &&
      this.data.region.isBlock === other.data.region.isBlock &&
      this.data.annotatedTex === other.data.annotatedTex &&
      this.data.caretStopIdx === other.data.caretStopIdx &&
      this.data.region.contentFrom === other.data.region.contentFrom &&
      this.data.region.contentTo === other.data.region.contentTo &&
      selectionsEqual(this.data.selection, other.data.selection)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const root = doc.createElement(this.data.isBlockWidget ? "div" : "span");
    root.className = this.data.isBlockWidget
      ? "sl-visual-math sl-visual-block"
      : "sl-visual-math sl-visual-inline";
    root.setAttribute("contenteditable", "false");

    const contentEl = doc.createElement("span");
    contentEl.className = "sl-visual-content";

    const caretEl = doc.createElement("span");
    caretEl.className = "sl-visual-caret";
    caretEl.setAttribute("aria-hidden", "true");

    const proxyEl = doc.createElement("textarea");
    proxyEl.className = VISUAL_PROXY_CLASS;
    proxyEl.rows = 1;
    proxyEl.setAttribute("autocapitalize", "off");
    proxyEl.setAttribute("autocomplete", "off");
    proxyEl.setAttribute("autocorrect", "off");
    proxyEl.setAttribute("spellcheck", "false");
    proxyEl.setAttribute("enterkeyhint", "enter");
    proxyEl.setAttribute("inputmode", "text");
    proxyEl.setAttribute("aria-label", "Math input");
    resetProxyTextarea(proxyEl);

    let state: WidgetDomState | null = null;
    let overlayRef: VisualSelectionOverlay | null = null;
    const bridgeConfig = this.data.runtime.bridgeConfig;
    const actionCallbacks = createActionCallbacks(() => state);
    const actionPill = new VisualActionPill(doc, root, actionCallbacks, (node) =>
      overlayRef ? overlayRef.isHandleNode(node) : false
    );

    const overlay = new VisualSelectionOverlay(root, {
      getView: () => state?.view ?? view,
      getRegion: () => (state ? state.widget.data.region : this.data.region),
      getStops: () => (state ? state.widget.data.stops : this.data.stops),
      getSelectionRange: () => (state ? state.widget.data.selection : this.data.selection),
      getParseAmbiguousBars: () => bridgeConfig.getParseAmbiguousBars(),
      isMobile: () => Boolean(bridgeConfig.isMobile),
      getScrollContainer: () => (state?.view ?? view).scrollDOM ?? null,
      ensureGeometry: () => {
        if (!state) return null;
        if (!state.geom && root.isConnected) {
          state.geom = measureVisualGeometry(root, contentEl);
        }
        return state.geom;
      },
      focusProxy: () => {
        if (state) focusProxyElement(state);
      },
      markWantsFocus: () => {
        if (state) state.widget.data.runtime.setWantsFocus(state.view, true);
      },
      openContextMenu: (ev, hasSelection) => {
        showVisualContextMenu(ev, hasSelection, actionCallbacks);
      },
      showActionPill: (anchor, hasSelection) => {
        actionPill.show(anchor, hasSelection);
      },
      repositionActionPill: (anchor, hasSelection) => {
        actionPill.reposition(anchor, hasSelection);
      },
      hideActionPill: () => {
        actionPill.hide();
      },
      isActionPillVisible: () => actionPill.isVisible(),
    });

    overlayRef = overlay;
    root.appendChild(overlay.layerEl);
    root.appendChild(contentEl);
    root.appendChild(caretEl);
    root.appendChild(proxyEl);
    overlay.mountHandles();

    const initializedState: WidgetDomState = {
      widget: this,
      view,
      root,
      contentEl,
      caretEl,
      proxyEl,
      overlay,
      actionPill,
      isBlockWidget: this.data.isBlockWidget,
      renderedTex: null,
      renderedDisplay: null,
      geom: null,
      composing: false,
      suppressNextInputKind: null,
      resizeObserver: null,
      renderSeq: 0,
    };
    state = initializedState;

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        if (!root.isConnected) return;
        initializedState.geom = null;
        positionCaretAndProxy(initializedState);
      });
      ro.observe(root);
      if (view.contentDOM) ro.observe(view.contentDOM);
      if (view.scrollDOM) ro.observe(view.scrollDOM);
      initializedState.resizeObserver = ro;
    }

    widgetStates.set(root, initializedState);
    bindWidgetEvents(initializedState);
    renderWidgetMath(initializedState);
    focusProxyIfWanted(initializedState);
    return root;
  }

  updateDOM(dom: HTMLElement, view: EditorView, from: VisualMathWidget): boolean {
    const state = widgetStates.get(dom);
    if (
      !state ||
      state.isBlockWidget !== this.data.isBlockWidget ||
      from.data.region.blockFrom !== this.data.region.blockFrom
    ) {
      return false;
    }

    state.widget = this;
    state.view = view;

    const texChanged =
      state.renderedTex !== this.data.annotatedTex ||
      state.renderedDisplay !== this.data.region.isBlock;

    if (texChanged) {
      renderWidgetMath(state);
    } else {
      positionCaretAndProxy(state);
    }

    focusProxyIfWanted(state);
    return true;
  }

  destroy(dom: HTMLElement): void {
    const state = widgetStates.get(dom);
    if (!state) return;
    state.renderSeq++;
    state.resizeObserver?.disconnect();
    state.overlay.destroy();
    state.actionPill.destroy();
    widgetStates.delete(dom);

    const { view, widget } = state;
    const { runtime } = widget.data;
    if (runtime.getWantsFocus(view)) {
      queueMicrotask(() => {
        if (!runtime.isVisualActive(view) && runtime.getWantsFocus(view)) {
          runtime.setWantsFocus(view, false);
          view.focus();
        }
      });
    }
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Passive non-interactive rendered math widget placed when the cursor touches the
 * outer boundary (`blockFrom` / `blockTo`) of a formula, preventing Obsidian Live Preview
 * from flashing raw LaTeX source across the 1-char boundary gap.
 */
export class PassiveMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly isBlockWidget: boolean
  ) {
    super();
  }

  eq(other: PassiveMathWidget): boolean {
    return (
      this.tex === other.tex &&
      this.display === other.display &&
      this.isBlockWidget === other.isBlockWidget
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument;
    const el = doc.createElement(this.isBlockWidget ? "div" : "span");
    el.className = this.isBlockWidget
      ? "sl-passive-math sl-passive-block"
      : "sl-passive-math sl-passive-inline";

    const render = (): void => {
      el.replaceChildren();
      const res = renderTexToElement(el, this.tex, this.display);
      if (res.ok && !res.cached) {
        void flushFinishRenderMath();
      }
    };

    if (isMathJaxLoaded()) {
      render();
    } else {
      void ensureMathJax().then(() => {
        if (el.isConnected) render();
      });
    }

    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}
