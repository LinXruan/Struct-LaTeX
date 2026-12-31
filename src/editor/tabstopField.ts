import {
  ChangeDesc,
  ChangeSet,
  EditorState,
  Extension,
  MapMode,
  Prec,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { buildMathTree } from "../parser/builder";
import { CaretStop, collectCaretStops, findCaretStopIndex } from "../visual/caretModel";
import { isImeComposingEvent } from "./editorRefresh";
import { AnalyzedMathBlock, getAnalyzedMathBlock } from "./mathRegion";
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

function mergeOrReplaceTabstops(
  prev: TabstopSession | null,
  incoming: SetTabstopsPayload
): TabstopSession | null {
  if (incoming.stops.length === 0 || incoming.scopeFrom >= incoming.scopeTo) return null;

  if (prev && incoming.scopeFrom >= prev.scopeFrom && incoming.scopeTo <= prev.scopeTo) {
    const innerLast = incoming.stops[incoming.stops.length - 1];
    const outerTail: TabstopEntry[] = [];
    for (let i = 0; i < prev.stops.length; i++) {
      const stop = prev.stops[i];
      if (i === 0) {
        if (stop.pos === innerLast.pos) continue;
        outerTail.push({ pos: stop.pos, expectForward: stop.pos > innerLast.pos });
      } else {
        outerTail.push(stop);
      }
    }
    return {
      scopeFrom: prev.scopeFrom,
      scopeTo: prev.scopeTo,
      stops: [...incoming.stops, ...outerTail].slice(0, MAX_ACTIVE_TABSTOPS),
    };
  }

  return {
    scopeFrom: incoming.scopeFrom,
    scopeTo: incoming.scopeTo,
    stops: incoming.stops.slice(0, MAX_ACTIVE_TABSTOPS),
  };
}

function updateTabstopSession(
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

  let current = prev;
  if (current && tr.docChanged) {
    const scopeFrom = tr.changes.mapPos(current.scopeFrom, -1);
    const scopeTo = tr.changes.mapPos(current.scopeTo, 1);
    if (scopeFrom >= scopeTo) {
      current = null;
    } else {
      const stops = mapTabstopEntries(current.stops, tr.changes);
      current = stops.length > 0 ? { scopeFrom, scopeTo, stops } : null;
    }
  }

  if (setPayload) {
    current = mergeOrReplaceTabstops(current, setPayload);
  } else if (consumedRemaining !== null) {
    if (!current || consumedRemaining.length === 0) return null;
    current = { scopeFrom: current.scopeFrom, scopeTo: current.scopeTo, stops: consumedRemaining };
  }

  if (!current || current.stops.length === 0) return null;
  const head = state.selection.main.head;
  return head >= current.scopeFrom && head <= current.scopeTo ? current : null;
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

/**
 * Resolves the next reachable tabstop from `head`, skipping stops already passed
 * (for forward stops) or collapsing onto `head`, while preserving explicit backward jumps.
 */
export function resolveNextTabstop(
  stops: readonly TabstopEntry[],
  head: number,
  alignTarget?: (pos: number) => number
): { anchor: number; remaining: TabstopEntry[] } | null {
  for (let i = 0; i < stops.length; i++) {
    const entry = stops[i];
    if (entry.pos === head || (entry.expectForward && entry.pos <= head)) continue;
    const anchor = alignTarget ? alignTarget(entry.pos) : entry.pos;
    if (anchor === head || (entry.expectForward && anchor <= head)) continue;
    return { anchor, remaining: stops.slice(i + 1) };
  }
  return null;
}

function alignPosToVisualCaretStops(
  pos: number,
  contentFrom: number,
  contentTo: number,
  caretStops: readonly CaretStop[]
): number {
  if (pos < contentFrom || pos > contentTo || caretStops.length === 0) return pos;
  const idx = findCaretStopIndex(caretStops, pos - contentFrom);
  return idx >= 0 ? contentFrom + caretStops[idx].offset : pos;
}

function createVisualStopAligner(
  state: EditorState,
  head: number,
  parseAmbiguousBars: boolean
): ((pos: number) => number) | undefined {
  const analyzed = getAnalyzedMathBlock(state, head, { parseAmbiguousBars });
  if (!analyzed) return undefined;
  let cachedStops: CaretStop[] | null = null;
  return (pos: number) => {
    if (pos < analyzed.region.contentFrom || pos > analyzed.region.contentTo) return pos;
    if (!cachedStops) cachedStops = collectCaretStops(analyzed.tree);
    return alignPosToVisualCaretStops(
      pos,
      analyzed.region.contentFrom,
      analyzed.region.contentTo,
      cachedStops
    );
  };
}

/**
 * Attempts to consume the next active tabstop via a pure cursor move.
 * Clears expired sessions automatically and returns `false` so callers fall back to `smartJump`.
 */
export function tryConsumeTabstop(
  view: EditorView,
  parseAmbiguousBars: boolean,
  visualMode: boolean
): boolean {
  const { state } = view;
  const session = getActiveTabstops(state);
  if (!session) return false;

  const head = state.selection.main.head;
  const alignTarget = visualMode
    ? createVisualStopAligner(state, head, parseAmbiguousBars)
    : undefined;
  const next = resolveNextTabstop(session.stops, head, alignTarget);
  if (!next) {
    view.dispatch({ effects: clearTabstopsEffect.of(null) });
    return false;
  }

  view.dispatch({
    selection: { anchor: next.anchor },
    scrollIntoView: true,
    effects:
      next.remaining.length > 0
        ? consumeTabstopEffect.of(next.remaining)
        : clearTabstopsEffect.of(null),
    userEvent: "select.struct-latex",
  });
  return true;
}

/**
 * Attempts to consume the next active tabstop alongside an atomic trigger-word removal.
 */
export function tryResolveTabstopAfterTrigger(
  state: EditorState,
  analyzed: AnalyzedMathBlock,
  trigFrom: number,
  trigTo: number,
  unmatchedPrefix: string,
  parseAmbiguousBars: boolean,
  visualMode: boolean
): { anchor: number; remaining: TabstopEntry[] } | null {
  const session = getActiveTabstops(state);
  if (!session) return null;

  const change = ChangeSet.of(
    { from: trigFrom, to: trigTo, insert: unmatchedPrefix },
    state.doc.length
  );
  const mappedStops = mapTabstopEntries(session.stops, change);
  if (mappedStops.length === 0) return null;

  const cleanHead = trigFrom + unmatchedPrefix.length;
  let alignTarget: ((pos: number) => number) | undefined;
  if (visualMode) {
    const contentFrom = analyzed.region.contentFrom;
    const mathSource = analyzed.tree.source;
    const cleanSource =
      mathSource.slice(0, trigFrom - contentFrom) +
      unmatchedPrefix +
      mathSource.slice(trigTo - contentFrom);
    const caretStops = collectCaretStops(buildMathTree(cleanSource, { parseAmbiguousBars }));
    const cleanContentTo = contentFrom + cleanSource.length;
    alignTarget = (pos) => alignPosToVisualCaretStops(pos, contentFrom, cleanContentTo, caretStops);
  }
  return resolveNextTabstop(mappedStops, cleanHead, alignTarget);
}

/** Registers the ephemeral tabstop `StateField` and high-precedence non-blocking `Escape` clear. */
export function createTabstopExtension(): Extension {
  const escapeListener = Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (
          event.key === "Escape" &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !isImeComposingEvent(event, view) &&
          hasActiveTabstops(view.state)
        ) {
          view.dispatch({ effects: clearTabstopsEffect.of(null) });
        }
        return false;
      },
    })
  );
  return [tabstopField, escapeListener];
}
