import type { Transaction } from "@codemirror/state";
import { EditorDomContainerLike, isNodeOwnedByEditorDom } from "../editorHostContext";

export const VISUAL_PROXY_CLASS = "sl-visual-proxy";

const CM_FOCUS_SYNC_DELAY_MS = 10;

interface TimerHostLike {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface FocusContainerLike extends EditorDomContainerLike {
  ownerDocument?: {
    hasFocus?: () => boolean;
    activeElement?: unknown;
    defaultView?: Partial<TimerHostLike> | null;
  } | null;
}

export interface VisualViewFocusTarget {
  readonly dom: FocusContainerLike;
  readonly hasFocus: boolean;
  update: (transactions: readonly Transaction[]) => void;
}

export interface VisualViewFocusBridge {
  /**
   * Schedules a deferred `view.update([])` (mirroring CM6's `updateForFocusChange`) so
   * focus transitions between external UI and `.sl-visual-proxy` synchronize CM6's
   * `notifiedFocused`, `.cm-focused`, and `ViewUpdate.focusChanged`.
   */
  scheduleFocusSync: () => void;
  /**
   * Cancels pending focus-sync timers and restores `view.hasFocus` to its prior descriptor.
   */
  detach: () => void;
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
  return active.classList.contains(VISUAL_PROXY_CLASS) && isNodeOwnedByEditorDom(active, containerEl);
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
  /**
   * Optional silent focus handoff (e.g. `runtime.focusContentDom(view)`) that parks focus
   * on `view.contentDOM` without re-triggering synchronous `syncProxyFocus` bounce-back.
   */
  focusContentDom?: () => void;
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
  const {
    view,
    proxyWasFocused,
    wantsFocus,
    isViewDestroyed,
    isVisualActive,
    clearWantsFocus,
    focusContentDom,
  } = opts;
  if (isViewDestroyed()) return;
  if (!wantsFocus && !proxyWasFocused) return;

  const parkOnContentDom = focusContentDom ?? (() => focusContentDomSync(view));

  if (!isVisualActive()) {
    clearWantsFocus();
    parkOnContentDom();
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

  // Visual mode remains active (widget replaced rather than exited): park focus silently on
  // `contentDOM` before detaching this proxy so the soft keyboard stays alive until the new
  // replacement widget focuses its proxy in its microtask, without bouncing back to the dying proxy.
  if (proxyWasFocused) {
    parkOnContentDom();
  }
}

export interface KeymapHostLike<TScope> {
  pushScope(scope: TScope): void;
  popScope(scope: TScope): void;
}

export interface KeymapOwnerDocLike {
  readonly defaultView?: unknown;
  readonly activeElement?: {
    readonly classList?: {
      contains?: (cls: string) => boolean;
    };
  } | null;
}

/**
 * Tracks per-Window ownership of the active visual-math `Keymap.Scope` across main and
 * Popout windows so a blur or widget teardown in a non-owning window never pops another
 * window's active keymap scope.
 */
export class VisualKeymapScopeManager<TScope> {
  private scope: TScope | null = null;
  private pushed = false;
  private ownerWin: unknown = null;

  constructor(
    private readonly keymap: KeymapHostLike<TScope>,
    private readonly createScope: () => TScope
  ) {}

  sync(focused: boolean, ownerDoc?: KeymapOwnerDocLike | null): void {
    const sourceWin =
      ownerDoc?.defaultView ?? (typeof window !== "undefined" ? window : null);

    if (!focused) {
      if (!this.pushed) return;
      if (sourceWin && this.ownerWin && sourceWin !== this.ownerWin) return;
      if (ownerDoc?.activeElement?.classList?.contains?.(VISUAL_PROXY_CLASS)) return;
      this.pop();
      return;
    }

    if (!this.scope) {
      this.scope = this.createScope();
    }
    this.ownerWin = sourceWin;
    if (!this.pushed) {
      this.keymap.pushScope(this.scope);
      this.pushed = true;
    }
  }

  pop(): void {
    if (!this.pushed || !this.scope) return;
    this.keymap.popScope(this.scope);
    this.pushed = false;
    this.ownerWin = null;
  }

  isPushed(): boolean {
    return this.pushed;
  }

  getOwnerWindow(): unknown {
    return this.ownerWin;
  }
}

function findInheritedHasFocusDescriptor(startProto: object | null): PropertyDescriptor | undefined {
  let cur = startProto;
  while (cur && cur !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(cur, "hasFocus");
    if (desc) return desc;
    cur = Object.getPrototypeOf(cur) as object | null;
  }
  return undefined;
}

/**
 * Installs a per-instance `hasFocus` bridge on a single CodeMirror `EditorView` so
 * focusing `.sl-visual-proxy` inside `view.dom` keeps `view.hasFocus === true` as the
 * single source of truth for Obsidian (`Editor.hasFocus()` delegates to `activeCM.hasFocus`),
 * mobile toolbars, scroll anchoring, and CM6 ecosystem plugins — without mutating any
 * global prototype (`EditorView.prototype` or Obsidian `Editor.prototype`).
 */
export function attachVisualViewFocusBridge(
  view: VisualViewFocusTarget
): VisualViewFocusBridge {
  const ownDesc = Object.getOwnPropertyDescriptor(view, "hasFocus");
  const protoDesc = ownDesc
    ? undefined
    : findInheritedHasFocusDescriptor(Object.getPrototypeOf(view) as object | null);
  const baseDesc = ownDesc ?? protoDesc;
  const fallbackValue = ownDesc && !ownDesc.get ? Boolean(ownDesc.value) : false;

  let detached = false;
  let installed = false;
  let syncTimer: unknown = null;

  const getTimerHost = (): Partial<TimerHostLike> | null =>
    view.dom?.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);

  const clearPendingSync = (): void => {
    if (syncTimer === null) return;
    getTimerHost()?.clearTimeout?.(syncTimer);
    syncTimer = null;
  };

  const bridgedGetter = function (this: VisualViewFocusTarget): boolean {
    const base = baseDesc?.get ? Boolean(baseDesc.get.call(this)) : fallbackValue;
    if (base || detached) return base;
    return isVisualProxyFocusedInEditor(this.dom);
  };

  if ((!ownDesc || ownDesc.configurable) && Object.isExtensible(view)) {
    Object.defineProperty(view, "hasFocus", {
      configurable: true,
      enumerable: ownDesc?.enumerable ?? false,
      get: bridgedGetter,
    });
    installed = true;
  }

  return {
    scheduleFocusSync(): void {
      if (detached) return;
      clearPendingSync();
      const run = (): void => {
        syncTimer = null;
        if (detached || view.dom?.isConnected === false) return;
        try {
          view.update([]);
        } catch {
          // Ignore if view is already destroyed or currently mid-update
        }
      };
      syncTimer = getTimerHost()?.setTimeout?.(run, CM_FOCUS_SYNC_DELAY_MS) ?? null;
    },
    detach(): void {
      if (detached) return;
      detached = true;
      clearPendingSync();
      if (!installed) return;
      const currentDesc = Object.getOwnPropertyDescriptor(view, "hasFocus");
      if (!currentDesc || Reflect.get(currentDesc, "get") !== bridgedGetter) return;
      if (ownDesc) {
        Object.defineProperty(view, "hasFocus", ownDesc);
      } else {
        delete (view as { hasFocus?: boolean }).hasFocus;
      }
    },
  };
}
