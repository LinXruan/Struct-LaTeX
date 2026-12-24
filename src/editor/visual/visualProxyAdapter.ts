import { EditorView } from "@codemirror/view";
import { isImeComposingEvent } from "../editorRefresh";
import { clearPendingChord } from "../smartInput";
import { CaretRect, MeasuredGeometry } from "./geometryMap";
import {
  classifyProxyBeforeInput,
  classifyProxyInput,
  isProxyCompositionInput,
  ProxyActionKind,
  resetProxyTextarea,
  stripProxySentinel,
} from "./proxyInputProtocol";
import { VISUAL_PROXY_CLASS } from "./visualEditorFocusBridge";
import {
  VisualActiveContext,
  VisualBridgeConfig,
  VisualEditSession,
} from "./visualEditSession";
import { VisualKeyboardController } from "./visualKeyboardController";

export interface VisualProxyHost {
  getView: () => EditorView;
  getActiveContext: () => VisualActiveContext;
  getBridgeConfig: () => VisualBridgeConfig;
  getGeometry: () => MeasuredGeometry | null;
  isOwnedFocusTarget: (node: Node) => boolean;
  scheduleViewFocusSync: () => void;
  setWantsFocus: (wants: boolean) => void;
  onFocusChanged: (focused: boolean) => void;
  hideTransientUi: () => void;
  returnFocusToEditor: () => void;
}

/**
 * Owns the hidden proxy `<textarea>` inside a live `VisualMathWidget`, managing IME
 * composition state, mobile `beforeinput`/`input` deduplication, focus/blur synchronization,
 * clipboard events, and delegation to `VisualEditSession` / `VisualKeyboardController`.
 */
export class VisualProxyAdapter {
  readonly element: HTMLTextAreaElement;
  private composing = false;
  private destroyed = false;
  private suppressNextInputKind: ProxyActionKind | null = null;

  constructor(
    _doc: Document,
    private readonly host: VisualProxyHost
  ) {
    const el = createEl("textarea", {
      cls: VISUAL_PROXY_CLASS,
      attr: {
        rows: "1",
        autocapitalize: "off",
        autocomplete: "off",
        autocorrect: "off",
        spellcheck: "false",
        enterkeyhint: "enter",
        inputmode: "text",
        "aria-label": "Math input",
      },
    });
    el.rows = 1;
    resetProxyTextarea(el);
    this.element = el;
    this.bindEvents();
  }

  positionAt(rect: CaretRect): void {
    this.element.style.setProperty("--sl-caret-x", `${rect.left}px`);
    this.element.style.setProperty("--sl-caret-y", `${rect.top}px`);
    this.element.style.setProperty("--sl-caret-h", `${rect.height}px`);
  }

  focus(): boolean {
    if (this.destroyed || !this.element.isConnected) return false;
    if (!this.isActiveElement()) {
      this.element.focus({ preventScroll: true });
    }
    if (!this.isActiveElement()) return false;
    if (!this.composing) {
      resetProxyTextarea(this.element);
    }
    this.host.onFocusChanged(true);
    return true;
  }

  destroy(): void {
    this.destroyed = true;
    this.element.classList?.remove?.(VISUAL_PROXY_CLASS);
    this.composing = false;
    this.suppressNextInputKind = null;
  }

  isActiveElement(): boolean {
    return this.element.ownerDocument.activeElement === this.element;
  }

  isComposing(): boolean {
    return this.composing;
  }

  private createEditSession(): VisualEditSession {
    return new VisualEditSession(
      this.host.getView(),
      this.host.getActiveContext(),
      this.host.getBridgeConfig()
    );
  }

  private bindEvents(): void {
    const el = this.element;

    el.addEventListener("focus", () => {
      if (this.destroyed) return;
      this.host.onFocusChanged(true);
      this.host.setWantsFocus(true);
      this.host.scheduleViewFocusSync();
      if (!this.composing) resetProxyTextarea(el);
    });

    el.addEventListener("blur", (event) => {
      if (this.destroyed) return;
      if (this.composing) {
        this.composing = false;
        const pending = stripProxySentinel(el.value);
        resetProxyTextarea(el);
        if (pending) {
          this.createEditSession().commitTextInput(pending, false);
        }
      }
      this.suppressNextInputKind = null;
      const next = event.relatedTarget as
        | (Node & { closest?: (sel: string) => Element | null })
        | null;
      if (next && this.host.isOwnedFocusTarget(next)) return;
      if (next && typeof next.closest === "function" && next.closest(".mobile-toolbar")) return;
      clearPendingChord(this.host.getView());
      this.host.hideTransientUi();
      this.host.onFocusChanged(false);
      if (next === this.host.getView().contentDOM) return;
      this.host.setWantsFocus(false);
      this.host.scheduleViewFocusSync();
    });

    el.addEventListener("keydown", (event) => {
      if (this.destroyed) return;
      const view = this.host.getView();
      if (isImeComposingEvent(event, view, this.composing)) {
        if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
        }
        return;
      }
      if (
        event.key !== "Shift" &&
        event.key !== "Control" &&
        event.key !== "Meta" &&
        event.key !== "Alt"
      ) {
        this.host.hideTransientUi();
      }
      new VisualKeyboardController(
        view,
        this.host.getActiveContext(),
        this.host.getGeometry(),
        this.host.getBridgeConfig(),
        () => this.host.returnFocusToEditor(),
        () => this.destroyed
      ).handleKeydown(event, this.composing);
    });

    el.addEventListener("compositionstart", () => {
      if (this.destroyed) return;
      this.composing = true;
      this.host.hideTransientUi();
    });

    el.addEventListener("compositionend", () => {
      if (this.destroyed) return;
      this.composing = false;
      const committed = stripProxySentinel(el.value);
      resetProxyTextarea(el);
      if (committed) {
        this.createEditSession().commitTextInput(committed, false);
      }
    });

    el.addEventListener("beforeinput", (event) => {
      if (this.destroyed) return;
      const isEventComposing = "isComposing" in event && Boolean(event.isComposing);
      const decision = classifyProxyBeforeInput(
        event.inputType ?? "",
        event.cancelable,
        this.composing || isEventComposing
      );
      if (decision.kind !== "handle") return;

      event.preventDefault();
      this.host.hideTransientUi();
      this.suppressNextInputKind = decision.suppressInput;
      queueMicrotask(() => {
        if (this.suppressNextInputKind === decision.suppressInput) {
          this.suppressNextInputKind = null;
        }
      });
      resetProxyTextarea(el);
      const session = this.createEditSession();
      if (decision.action === "backspace") session.backspace();
      else session.insertEnter();
    });

    el.addEventListener("input", (event) => {
      if (this.destroyed) return;
      const inputType =
        "inputType" in event && typeof event.inputType === "string" ? event.inputType : "";
      const isEventComposing = "isComposing" in event && Boolean(event.isComposing);
      const decision = classifyProxyInput(
        el.value,
        inputType,
        this.composing,
        this.suppressNextInputKind,
        isEventComposing
      );
      this.suppressNextInputKind = null;

      if (decision.kind === "ignore") {
        if (!this.composing && !isProxyCompositionInput(inputType, isEventComposing)) {
          resetProxyTextarea(el);
        }
        return;
      }

      this.host.hideTransientUi();
      resetProxyTextarea(el);
      const session = this.createEditSession();
      if (decision.kind === "backspace") session.backspace();
      else if (decision.kind === "enter") session.insertEnter();
      else session.commitTextInput(decision.text, decision.isPaste);
    });

    el.addEventListener("copy", (event) => {
      if (this.destroyed) return;
      const copied = this.createEditSession().getCopyText();
      if (copied === null) return;
      event.preventDefault();
      event.clipboardData?.setData("text/plain", copied);
    });

    el.addEventListener("cut", (event) => {
      if (this.destroyed || !event.clipboardData) return;
      const session = this.createEditSession();
      const cutText = session.getCopyText();
      if (cutText === null) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", cutText);
      session.deleteSelection();
      this.host.hideTransientUi();
      resetProxyTextarea(el);
    });

    el.addEventListener("paste", (event) => {
      if (this.destroyed) return;
      event.preventDefault();
      const text = event.clipboardData?.getData("text/plain") ?? "";
      this.host.hideTransientUi();
      resetProxyTextarea(el);
      if (text) {
        this.createEditSession().commitTextInput(text, true);
      }
    });
  }
}
