import { StateEffect, StateEffectType } from "@codemirror/state";

export type EditorRefreshScope =
  | "oddBars"
  | "rainbowBrackets"
  | "inlineMathPreview"
  | "visualMath";

export const ALL_EDITOR_REFRESH_SCOPES: readonly EditorRefreshScope[] = [
  "oddBars",
  "rainbowBrackets",
  "inlineMathPreview",
  "visualMath",
];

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
