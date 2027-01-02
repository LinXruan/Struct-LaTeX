import { syntaxTree } from "@codemirror/language";
import { EditorState, Extension, StateEffect, StateEffectType } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

export type EditorRefreshScope =
  | "oddBars"
  | "rainbowBrackets"
  | "inlineMathPreview"
  | "blockMathPreview"
  | "visualMath";

export interface VisualSourceRange {
  readonly from: number;
  readonly to: number;
}

export const enterVisualSourceModeEffect = StateEffect.define<VisualSourceRange>();

export const ALL_EDITOR_REFRESH_SCOPES: readonly EditorRefreshScope[] = [
  "oddBars",
  "rainbowBrackets",
  "inlineMathPreview",
  "blockMathPreview",
  "visualMath",
];

/**
 * Returns true when CM6's incremental syntax tree instance changed between `startState` and `state`
 * (e.g. background Lezer parsing finished without a document or selection change).
 */
export function didSyntaxTreeChange(startState: EditorState, state: EditorState): boolean {
  return syntaxTree(startState) !== syntaxTree(state);
}

/**
 * Unified IME composition guard across CM6 views, proxy inputs, and raw KeyboardEvents.
 */
export function isImeComposingEvent(
  event: { readonly isComposing?: boolean; readonly keyCode?: number; readonly key?: string },
  view?: { readonly composing?: boolean } | null,
  proxyComposing = false
): boolean {
  return Boolean(
    view?.composing ||
      proxyComposing ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.key === "Process"
  );
}

export interface LiveEditorViewRegistry {
  readonly extension: Extension;
  dispatchEffects(effects: readonly StateEffect<unknown>[]): void;
  clear(): void;
}

/**
 * Tracks all mounted CM6 `EditorView` instances hosting this plugin's extensions
 * (including MarkdownView, Canvas cards, and popout windows) for targeted effect broadcast.
 */
export function createLiveEditorViewRegistry(): LiveEditorViewRegistry {
  const views = new Set<EditorView>();
  const pendingEffects = new Map<EditorView, StateEffect<unknown>[]>();

  const queuePending = (view: EditorView, effects: readonly StateEffect<unknown>[]): void => {
    const existing = pendingEffects.get(view);
    if (!existing) {
      pendingEffects.set(view, [...effects]);
      return;
    }
    for (const effect of effects) {
      if (!existing.includes(effect)) existing.push(effect);
    }
  };

  const takePending = (view: EditorView): StateEffect<unknown>[] => {
    const queued = pendingEffects.get(view);
    if (!queued || queued.length === 0) return [];
    pendingEffects.delete(view);
    return queued;
  };

  const extension = ViewPlugin.fromClass(
    class {
      private destroyed = false;
      private flushScheduled = false;

      constructor(private readonly view: EditorView) {
        views.add(view);
      }

      update(update: ViewUpdate): void {
        if (this.destroyed || this.flushScheduled) return;
        if (!update.view.dom.isConnected || !pendingEffects.has(update.view)) return;
        this.flushScheduled = true;
        queueMicrotask(() => {
          this.flushScheduled = false;
          if (this.destroyed || !views.has(this.view) || !this.view.dom.isConnected) return;
          const effects = takePending(this.view);
          if (effects.length > 0) {
            this.view.dispatch({ effects });
          }
        });
      }

      destroy(): void {
        this.destroyed = true;
        views.delete(this.view);
        pendingEffects.delete(this.view);
      }
    }
  );

  return {
    extension,
    dispatchEffects(effects: readonly StateEffect<unknown>[]): void {
      if (effects.length === 0) return;
      for (const view of Array.from(views)) {
        if (!view.dom.isConnected) {
          queuePending(view, effects);
          continue;
        }
        const queued = takePending(view);
        view.dispatch({ effects: queued.length > 0 ? [...queued, ...effects] : effects });
      }
    },
    clear(): void {
      views.clear();
      pendingEffects.clear();
    },
  };
}

/**
 * Resolves the deduplicated CodeMirror StateEffects for the requested refresh scopes.
 * Defaults to all scopes when `scopes` is omitted.
 */
export function buildScopedRefreshEffects(
  effectByScope: Readonly<Record<EditorRefreshScope, StateEffectType<null>>>,
  scopes?: readonly EditorRefreshScope[]
): StateEffect<null>[] {
  const targetScopes = scopes ?? ALL_EDITOR_REFRESH_SCOPES;
  const seen = new Set<EditorRefreshScope>();
  const effects: StateEffect<null>[] = [];

  for (const scope of targetScopes) {
    if (seen.has(scope)) continue;
    seen.add(scope);
    effects.push(effectByScope[scope].of(null));
  }

  return effects;
}

/**
 * Creates a FIFO async queue that serializes overlapping operations while preserving
 * per-call resolution/rejection and recovering cleanly after individual failures.
 */
export function createSerialAsyncQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
}
