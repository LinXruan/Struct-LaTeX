import { EditorState, StateEffect, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MathNormalizationConfig } from "../../input/types";
import { enterVisualSourceModeEffect } from "../editorRefresh";
import { MathRegion } from "../mathRegion";
import { clearTabstopsEffect, hasActiveTabstops } from "../tabstopField";
import { isVisualProxyFocusedInEditor } from "./visualEditorFocusBridge";
import { VisualBridgeConfig } from "./visualEditSession";
import {
  PendingClickCoords,
  VisualActiveSessionHandle,
  VisualWidgetRuntime,
} from "./visualMathWidget";
import { isVisualMathActive } from "./visualRegionLocator";

export { enterVisualSourceModeEffect } from "../editorRefresh";
export const refreshVisualMathEffect = StateEffect.define<null>();
export const releasePassiveHoldEffect = StateEffect.define<null>();

export interface VisualMathExtensionOptions {
  isEnabled: () => boolean;
  isArrowEntryEnabled?: () => boolean;
  getNormalizationConfig?: () => MathNormalizationConfig;
  bridgeConfig: VisualBridgeConfig;
  onProxyFocusChanged?: (focused: boolean, ownerDoc?: Document) => void;
}

export interface AttachedViewHooks {
  scheduleFocusSync: () => void;
  focusContentDom: () => void;
  isPointerExitHeld?: () => boolean;
}

const runtimeByView = new WeakMap<EditorView, VisualMathRuntime>();

/**
 * Returns true when the active visual math proxy for `view` is currently in IME composition.
 */
export function isVisualProxyComposing(view: EditorView): boolean {
  return runtimeByView.get(view)?.isActiveProxyComposing(view) ?? false;
}

/**
 * Per-extension runtime coordinator shared between the visual StateField, interaction plugin,
 * and mounted `VisualMathWidget` sessions.
 */
export class VisualMathRuntime implements VisualWidgetRuntime {
  readonly bridgeConfig: VisualBridgeConfig;
  private readonly pendingClicks = new WeakMap<EditorView, PendingClickCoords>();
  private readonly wantsFocusMap = new WeakMap<EditorView, boolean>();
  private readonly activeSessions = new WeakMap<EditorView, VisualActiveSessionHandle>();
  private readonly attachedViews = new Map<EditorView, AttachedViewHooks>();
  private readonly destroyedViews = new WeakSet<EditorView>();

  constructor(private readonly options: VisualMathExtensionOptions) {
    this.bridgeConfig = options.bridgeConfig;
  }

  attachView(view: EditorView, hooks: AttachedViewHooks): void {
    this.attachedViews.set(view, hooks);
    runtimeByView.set(view, this);
  }

  detachView(view: EditorView): void {
    this.attachedViews.delete(view);
    this.activeSessions.delete(view);
    if (runtimeByView.get(view) === this) {
      runtimeByView.delete(view);
    }
  }

  registerSession(view: EditorView, session: VisualActiveSessionHandle): void {
    this.activeSessions.set(view, session);
    runtimeByView.set(view, this);
  }

  unregisterSession(view: EditorView, session: VisualActiveSessionHandle): void {
    if (this.activeSessions.get(view) === session) {
      this.activeSessions.delete(view);
    }
  }

  focusActiveProxy(view: EditorView): boolean {
    const session = this.activeSessions.get(view);
    return session ? session.focusProxy() : false;
  }

  isActiveProxyComposing(view: EditorView): boolean {
    return this.activeSessions.get(view)?.isProxyComposing() ?? false;
  }

  scheduleViewFocusSync(view: EditorView): void {
    this.attachedViews.get(view)?.scheduleFocusSync();
  }

  focusContentDom(view: EditorView): void {
    const hooks = this.attachedViews.get(view);
    if (hooks) {
      hooks.focusContentDom();
      return;
    }
    if (
      view.dom.isConnected &&
      !view.state.readOnly &&
      view.dom.ownerDocument.activeElement !== view.contentDOM
    ) {
      view.contentDOM.focus({ preventScroll: true });
    }
  }

  isProxyFocusedForState(state: EditorState): boolean {
    for (const view of this.attachedViews.keys()) {
      if (view.state === state) {
        return isVisualProxyFocusedInEditor(view.dom);
      }
    }
    return false;
  }

  isPointerExitHeldForState(state: EditorState): boolean {
    for (const [view, hooks] of this.attachedViews.entries()) {
      if (view.state === state) {
        return Boolean(hooks.isPointerExitHeld?.());
      }
    }
    return false;
  }

  setPendingClick(view: EditorView, coords: PendingClickCoords): void {
    this.pendingClicks.set(view, coords);
  }

  getPendingClick(view: EditorView): PendingClickCoords | null {
    return this.pendingClicks.get(view) ?? null;
  }

  clearPendingClick(view: EditorView): void {
    this.pendingClicks.delete(view);
  }

  setWantsFocus(view: EditorView, wants: boolean): void {
    this.wantsFocusMap.set(view, wants);
  }

  getWantsFocus(view: EditorView): boolean {
    return this.wantsFocusMap.get(view) ?? false;
  }

  enterSourceMode(view: EditorView, region: MathRegion, anchorPos?: number): void {
    this.clearPendingClick(view);
    this.setWantsFocus(view, false);
    this.focusContentDom(view);
    const selection = anchorPos !== undefined ? { anchor: anchorPos } : view.state.selection;
    const effects: StateEffect<unknown>[] = [
      enterVisualSourceModeEffect.of({ from: region.blockFrom, to: region.blockTo }),
    ];
    if (hasActiveTabstops(view.state)) {
      effects.push(clearTabstopsEffect.of(null));
    }
    view.dispatch({
      selection,
      effects,
      scrollIntoView: anchorPos !== undefined,
      annotations: [Transaction.addToHistory.of(false)],
      userEvent: "select.struct-latex",
    });
  }

  isVisualActive(view: EditorView): boolean {
    return isVisualMathActive(view.state);
  }

  markViewDestroyed(view: EditorView): void {
    this.destroyedViews.add(view);
  }

  clearViewDestroyed(view: EditorView): void {
    this.destroyedViews.delete(view);
  }

  isViewDestroyed(view: EditorView): boolean {
    return this.destroyedViews.has(view);
  }

  onProxyFocusChanged(focused: boolean, ownerDoc?: Document): void {
    this.options.onProxyFocusChanged?.(focused, ownerDoc);
  }
}

export interface PointerExitHoldHost {
  isEnabled: () => boolean;
  hasVisualShield: () => boolean;
  hasPassiveHold: () => boolean;
  isViewDestroyed: () => boolean;
}

/**
 * Tracks primary-button presses originating outside an active visual formula whenever any
 * visual or passive math shield is mounted while Obsidian Live Preview freezes rebuilds
 * during `mousedown`, and flushes `releasePassiveHoldEffect` in a post-release microtask
 * for an atomic zero-flicker handover.
 */
export class PointerExitHoldTracker {
  private readonly root: HTMLElement;
  private readonly onMouseDown: (event: MouseEvent) => void;
  private releaseCleanup: (() => void) | null = null;
  private held = false;

  constructor(
    private readonly view: EditorView,
    private readonly host: PointerExitHoldHost
  ) {
    this.root = view.scrollDOM ?? view.contentDOM;
    this.onMouseDown = (ev) => this.handleMouseDown(ev);
    this.root.addEventListener("mousedown", this.onMouseDown, true);
  }

  isHeld(): boolean {
    return this.held;
  }

  destroy(): void {
    this.clearReleaseListeners();
    this.held = false;
    this.root.removeEventListener("mousedown", this.onMouseDown, true);
  }

  private clearReleaseListeners(): void {
    this.releaseCleanup?.();
    this.releaseCleanup = null;
  }

  private handleMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    if (this.held) {
      this.clearReleaseListeners();
      this.held = false;
    }
    if (!this.host.isEnabled() || this.view.state.readOnly || !this.host.hasVisualShield()) return;

    const scroller = this.view.scrollDOM;
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      const rect = scroller.getBoundingClientRect();
      if (event.clientX > rect.left + scroller.clientWidth) return;
    }

    const target = event.target as Element | null;
    if (
      target &&
      (target.closest(".sl-visual-math") ||
        target.closest(".sl-visual-handle-layer") ||
        target.closest(".sl-visual-action-pill"))
    ) {
      return;
    }

    this.arm();
  }

  private arm(): void {
    this.clearReleaseListeners();
    this.held = true;

    const doc = this.view.dom.ownerDocument;
    if (!doc || typeof doc.addEventListener !== "function") return;
    const win = doc.defaultView;
    const hasWin = Boolean(win && typeof win.addEventListener === "function");

    const release = (): void => {
      this.clearReleaseListeners();
      this.held = false;
      queueMicrotask(() => this.flush());
    };
    const onMouseUp = (ev: MouseEvent): void => {
      if (ev.button === 0) release();
    };

    doc.addEventListener("mouseup", onMouseUp, true);
    doc.addEventListener("drag", release, true);
    doc.addEventListener("pointercancel", release, true);
    if (hasWin) win?.addEventListener("blur", release);
    this.releaseCleanup = () => {
      doc.removeEventListener("mouseup", onMouseUp, true);
      doc.removeEventListener("drag", release, true);
      doc.removeEventListener("pointercancel", release, true);
      if (hasWin) win?.removeEventListener("blur", release);
    };
  }

  private flush(): void {
    if (this.held || this.host.isViewDestroyed() || !this.view.dom.isConnected) return;
    if (!this.host.hasPassiveHold()) return;
    this.view.dispatch({
      effects: releasePassiveHoldEffect.of(null),
      annotations: [Transaction.addToHistory.of(false)],
    });
  }
}
