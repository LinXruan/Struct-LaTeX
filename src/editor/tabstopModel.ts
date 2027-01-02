import {
  ChangeDesc,
  EditorState,
  MapMode,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { isVimCommandModeState } from "./vimMode";

const MAX_ACTIVE_TABSTOPS = 32;

export interface TabstopEntry {
  readonly pos: number;
  /** True when this stop lay strictly to the right of its preceding stop at expansion time. */
  readonly expectForward: boolean;
}

export interface TabstopSession {
  readonly scopeFrom: number;
  readonly scopeTo: number;
  readonly allowLeftEdge: boolean;
  readonly allowRightEdge: boolean;
  readonly stops: readonly TabstopEntry[];
}

export interface SetTabstopsPayload {
  readonly scopeFrom: number;
  readonly scopeTo: number;
  readonly stops: readonly TabstopEntry[];
}

export const setTabstopsEffect = StateEffect.define<SetTabstopsPayload>();
export const consumeTabstopEffect = StateEffect.define<readonly TabstopEntry[]>();
export const clearTabstopsEffect = StateEffect.define<null>();

/**
 * Builds ordered `TabstopEntry` items from the initial caret anchor and absolute
 * follow-up positions, tagging forward vs intentional backward transitions.
 */
export function buildTabstopEntries(
  initialAnchor: number,
  nextPositions: readonly number[]
): TabstopEntry[] {
  const entries: TabstopEntry[] = [];
  let prev = initialAnchor;
  for (const pos of nextPositions) {
    if (pos === prev) continue;
    entries.push({ pos, expectForward: pos > prev });
    prev = pos;
  }
  return entries;
}

/**
 * Maps active tabstop entries through a CM6 change set, pruning entries strictly
 * deleted across (`MapMode.TrackDel`) and collapsing consecutive duplicate positions.
 */
export function mapTabstopEntries(
  entries: readonly TabstopEntry[],
  changes: ChangeDesc
): TabstopEntry[] {
  const mapped: TabstopEntry[] = [];
  for (const entry of entries) {
    const nextPos = changes.mapPos(entry.pos, 1, MapMode.TrackDel);
    if (nextPos === null) continue;
    if (mapped.length > 0 && mapped[mapped.length - 1].pos === nextPos) continue;
    mapped.push({ pos: nextPos, expectForward: entry.expectForward });
  }
  return mapped;
}

/**
 * Prunes leading stops that have already been reached or passed (for forward stops)
 * as of `cursor`, while preserving intentional backward stops (`expectForward === false`).
 */
export function pruneStopsAtCursor(
  stops: readonly TabstopEntry[],
  cursor: number
): TabstopEntry[] {
  let start = 0;
  while (start < stops.length) {
    const entry = stops[start];
    if (entry.pos === cursor || (entry.expectForward && entry.pos <= cursor)) {
      start++;
    } else {
      break;
    }
  }
  return start === 0 ? [...stops] : stops.slice(start);
}

/**
 * Maps a `TabstopSession` through document changes without swallowing sibling templates
 * inserted just outside `[scopeFrom, scopeTo]`, while still expanding across delimiter
 * replacements overlapping a boundary (e.g. `autoDelim` `(` -> `\left(`) and clearing the
 * session whenever a single change overwrites the entire `[scopeFrom, scopeTo]` span.
 */
export function mapSessionThroughChanges(
  prev: TabstopSession,
  changes: ChangeDesc
): TabstopSession | null {
  let nextFrom = changes.mapPos(prev.scopeFrom, 1);
  let nextTo = changes.mapPos(prev.scopeTo, -1);
  let invalidated = false;

  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (invalidated) return;
    if (fromA <= prev.scopeFrom && toA >= prev.scopeTo) {
      invalidated = true;
      return;
    }
    if (fromA === prev.scopeFrom && toA === prev.scopeFrom) {
      if (prev.allowLeftEdge) {
        nextFrom = Math.min(nextFrom, fromB);
      } else {
        invalidated = true;
        return;
      }
    } else if (fromA <= prev.scopeFrom && toA > prev.scopeFrom) {
      nextFrom = Math.min(nextFrom, fromB);
    }
    if (fromA < prev.scopeTo && toA >= prev.scopeTo) {
      nextTo = Math.max(nextTo, toB);
    }
  });

  if (invalidated || nextFrom >= nextTo) return null;
  const stops = mapTabstopEntries(prev.stops, changes);
  if (stops.length === 0) return null;
  return {
    scopeFrom: nextFrom,
    scopeTo: nextTo,
    allowLeftEdge: prev.allowLeftEdge,
    allowRightEdge: prev.allowRightEdge,
    stops,
  };
}

/**
 * Merges a nested inner expansion into an active outer session (preserving outer `expectForward`
 * flags, pruning stops already passed before the transaction, and deduplicating consecutive
 * duplicate positions across the splice boundary) or starts a fresh session otherwise.
 */
export function mergeOrReplaceTabstops(
  prev: TabstopSession | null,
  incoming: SetTabstopsPayload,
  head: number,
  preHead: number,
  changes?: ChangeDesc
): TabstopSession | null {
  if (incoming.stops.length === 0 || incoming.scopeFrom >= incoming.scopeTo) return null;

  const incomingLeftEdge = head === incoming.scopeFrom;
  const incomingRightEdge = head === incoming.scopeTo;

  if (prev && incoming.scopeFrom >= prev.scopeFrom && incoming.scopeTo <= prev.scopeTo) {
    const prePruned = pruneStopsAtCursor(prev.stops, preHead);
    const mappedOuter = changes ? mapTabstopEntries(prePruned, changes) : prePruned;
    const merged: TabstopEntry[] = [...incoming.stops];
    for (const stop of mappedOuter) {
      if (merged.length > 0 && merged[merged.length - 1].pos === stop.pos) continue;
      merged.push(stop);
    }
    if (mappedOuter.length === 0) {
      return {
        scopeFrom: incoming.scopeFrom,
        scopeTo: incoming.scopeTo,
        allowLeftEdge: incomingLeftEdge,
        allowRightEdge: incomingRightEdge,
        stops: incoming.stops.slice(0, MAX_ACTIVE_TABSTOPS),
      };
    }
    return {
      scopeFrom: prev.scopeFrom,
      scopeTo: prev.scopeTo,
      allowLeftEdge: prev.allowLeftEdge || (incomingLeftEdge && incoming.scopeFrom === prev.scopeFrom),
      allowRightEdge: prev.allowRightEdge || (incomingRightEdge && incoming.scopeTo === prev.scopeTo),
      stops: merged.slice(0, MAX_ACTIVE_TABSTOPS),
    };
  }

  return {
    scopeFrom: incoming.scopeFrom,
    scopeTo: incoming.scopeTo,
    allowLeftEdge: incomingLeftEdge,
    allowRightEdge: incomingRightEdge,
    stops: incoming.stops.slice(0, MAX_ACTIVE_TABSTOPS),
  };
}

function isHeadWithinSessionBounds(session: TabstopSession, head: number): boolean {
  const okLeft = session.allowLeftEdge ? head >= session.scopeFrom : head > session.scopeFrom;
  const okRight = session.allowRightEdge ? head <= session.scopeTo : head < session.scopeTo;
  return okLeft && okRight;
}

export function updateTabstopSession(
  prev: TabstopSession | null,
  tr: Transaction
): TabstopSession | null {
  const { state } = tr;
  if (
    state.readOnly ||
    isVimCommandModeState(state) ||
    state.selection.ranges.length !== 1 ||
    !state.selection.main.empty ||
    tr.isUserEvent("undo") ||
    tr.isUserEvent("redo") ||
    tr.isUserEvent("select.undo") ||
    tr.isUserEvent("select.redo") ||
    tr.isUserEvent("select.pointer")
  ) {
    return null;
  }

  let clearRequested = false;
  let setPayload: SetTabstopsPayload | null = null;
  let consumedRemaining: readonly TabstopEntry[] | null = null;

  for (const effect of tr.effects) {
    if (effect.is(clearTabstopsEffect)) clearRequested = true;
    else if (effect.is(setTabstopsEffect)) setPayload = effect.value;
    else if (effect.is(consumeTabstopEffect)) consumedRemaining = effect.value;
  }
  if (clearRequested) return null;

  const head = state.selection.main.head;
  const preHead = tr.startState.selection.main.head;

  if (setPayload) {
    let mappedOuter: TabstopSession | null = prev;
    if (mappedOuter && tr.docChanged) {
      mappedOuter = mapSessionThroughChanges(mappedOuter, tr.changes);
    }
    const baseOuter =
      mappedOuter && prev
        ? { ...mappedOuter, stops: prev.stops }
        : null;
    const next = mergeOrReplaceTabstops(
      baseOuter,
      setPayload,
      head,
      preHead,
      tr.docChanged ? tr.changes : undefined
    );
    return next && isHeadWithinSessionBounds(next, head) ? next : null;
  }

  let current = prev;
  if (current && tr.docChanged) {
    current = mapSessionThroughChanges(current, tr.changes);
  }

  if (consumedRemaining !== null) {
    if (!current || consumedRemaining.length === 0) return null;
    current = {
      scopeFrom: current.scopeFrom,
      scopeTo: current.scopeTo,
      allowLeftEdge: current.allowLeftEdge || head === current.scopeFrom,
      allowRightEdge: current.allowRightEdge || head === current.scopeTo,
      stops: consumedRemaining,
    };
  }

  if (!current || current.stops.length === 0) return null;
  return isHeadWithinSessionBounds(current, head) ? current : null;
}

/**
 * Ephemeral CM6 `StateField` tracking bounded one-shot multi-stop jump sessions
 * produced by smart-input template expansions without mutating `MathTree`.
 */
export const tabstopField = StateField.define<TabstopSession | null>({
  create: () => null,
  update: updateTabstopSession,
});

export function getActiveTabstops(state: EditorState | null | undefined): TabstopSession | null {
  if (!state || typeof state.field !== "function") return null;
  return state.field(tabstopField, false) ?? null;
}

export function hasActiveTabstops(state: EditorState | null | undefined): boolean {
  return getActiveTabstops(state) !== null;
}
