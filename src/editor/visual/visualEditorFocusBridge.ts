export const VISUAL_PROXY_CLASS = "sl-visual-proxy";

export interface FocusContainerLike {
  ownerDocument?: {
    hasFocus?: () => boolean;
    activeElement?: unknown;
  } | null;
  contains: (node: unknown) => boolean;
}

export interface ObsidianEditorLike {
  hasFocus?: () => boolean;
  cm?: { dom?: FocusContainerLike } | null;
  containerEl?: FocusContainerLike | null;
  editorComponent?: {
    activeCM?: { dom?: FocusContainerLike } | null;
  } | null;
}

interface EditorHasFocusProto {
  hasFocus?: (this: ObsidianEditorLike) => boolean;
}

/**
 * Returns true when the active element inside a focused document is this plugin's
 * visual math proxy textarea residing within `containerEl`.
 */
export function isVisualProxyFocusedInEditor(
  containerEl: FocusContainerLike | null | undefined
): boolean {
  if (!containerEl) return false;
  const doc = containerEl.ownerDocument;
  if (!doc || (typeof doc.hasFocus === "function" && !doc.hasFocus())) return false;
  const active = doc.activeElement as
    | { classList?: { contains?: (cls: string) => boolean } }
    | null
    | undefined;
  if (!active || typeof active.classList?.contains !== "function") return false;
  return active.classList.contains(VISUAL_PROXY_CLASS) && containerEl.contains(active);
}

export interface VisualTeardownFocusView {
  readonly dom: {
    readonly isConnected: boolean;
    readonly ownerDocument: {
      readonly activeElement: unknown;
      readonly body: unknown;
    };
  };
  readonly contentDOM: {
    readonly ownerDocument: {
      readonly activeElement: unknown;
    };
    focus: (options?: FocusOptions) => void;
  };
  readonly state: {
    readonly readOnly: boolean;
  };
  readonly hasFocus: boolean;
  focus: () => void;
}

export interface VisualTeardownFocusOptions {
  view: VisualTeardownFocusView;
  proxyWasFocused: boolean;
  wantsFocus: boolean;
  isViewDestroyed: () => boolean;
  isVisualActive: () => boolean;
  clearWantsFocus: () => void;
}

function focusContentDomSync(view: VisualTeardownFocusView): void {
  if (!view.dom.isConnected || view.state.readOnly) return;
  const contentDOM = view.contentDOM;
  if (contentDOM && contentDOM.ownerDocument.activeElement !== contentDOM) {
    contentDOM.focus({ preventScroll: true });
  }
}

/**
 * Synchronously transfers focus from a tearing-down visual math widget's proxy `<textarea>`
 * to `view.contentDOM` BEFORE CodeMirror's `tile.sync()` detaches the widget DOM.
 * Prevents mobile WebViews (Android WebView / iOS WKWebView) from dropping focus to
 * `document.body` and dismissing the soft keyboard when deleting a formula block (`$$$$`).
 */
export function handoffVisualFocusOnDestroy(opts: VisualTeardownFocusOptions): void {
  const { view, proxyWasFocused, wantsFocus, isViewDestroyed, isVisualActive, clearWantsFocus } =
    opts;
  if (isViewDestroyed()) return;
  if (!wantsFocus && !proxyWasFocused) return;

  if (!isVisualActive()) {
    clearWantsFocus();
    focusContentDomSync(view);
    // Safety net if destroy ran outside an active EditorView.update cycle and focus fell to body
    queueMicrotask(() => {
      if (isViewDestroyed() || isVisualActive()) return;
      if (!view.dom.isConnected || view.state.readOnly || view.hasFocus) return;
      const doc = view.dom.ownerDocument;
      if (!doc.activeElement || doc.activeElement === doc.body) {
        view.focus();
      }
    });
    return;
  }

  // Visual mode remains active (widget replaced rather than exited): park focus on editable
  // `contentDOM` before detaching this proxy so the soft keyboard stays alive until the new
  // replacement widget focuses its proxy in its microtask.
  if (proxyWasFocused) {
    focusContentDomSync(view);
  }
}

/**
 * Wraps Obsidian's CM6 `Editor.prototype.hasFocus` so focusing `.sl-visual-proxy`
 * inside a `VisualMathWidget` still reports the editor as focused (preserving
 * Obsidian's mobile toolbar, keyboard scroll-into-view, and keyboard toggle).
 * Never patches CodeMirror's own `EditorView.prototype.hasFocus`.
 */
export class VisualEditorFocusBridge {
  private patchedProto: EditorHasFocusProto | null = null;
  private originalHasFocus: ((this: ObsidianEditorLike) => boolean) | null = null;
  private wrappedHasFocus: ((this: ObsidianEditorLike) => boolean) | null = null;
  private active = true;

  attachToEditor(editor: unknown): boolean {
    if (!this.active || !editor || typeof editor !== "object") return false;
    const proto = Object.getPrototypeOf(editor) as EditorHasFocusProto | null;
    if (!proto || proto === Object.prototype || typeof proto.hasFocus !== "function") {
      return false;
    }
    if (this.patchedProto === proto) return true;
    if (this.patchedProto !== null) return false;

    const orig = proto.hasFocus;
    const isBridgeActive = (): boolean => this.active;
    const wrapped = function (this: ObsidianEditorLike): boolean {
      if (orig.call(this)) return true;
      if (!isBridgeActive()) return false;
      const container = this.editorComponent?.activeCM?.dom ?? this.cm?.dom ?? this.containerEl;
      return isVisualProxyFocusedInEditor(container);
    };

    proto.hasFocus = wrapped;
    this.patchedProto = proto;
    this.originalHasFocus = orig;
    this.wrappedHasFocus = wrapped;
    return true;
  }

  uninstall(): void {
    this.active = false;
    if (
      this.patchedProto &&
      this.originalHasFocus &&
      this.patchedProto.hasFocus === this.wrappedHasFocus
    ) {
      this.patchedProto.hasFocus = this.originalHasFocus;
    }
    this.patchedProto = null;
    this.originalHasFocus = null;
    this.wrappedHasFocus = null;
  }
}
