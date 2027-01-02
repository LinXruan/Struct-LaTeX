import { ChangeSet, EditorState, Extension, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { buildMathTree } from "../parser/builder";
import { isPosInRawSlot } from "../parser/lexicalSeam";
import { MathTree } from "../parser/types";
import { CaretStop, collectCaretStops, findExactCaretStopIndex } from "../visual/caretModel";
import { isImeComposingEvent, VisualSourceRange } from "./editorRefresh";
import { AnalyzedMathBlock, getAnalyzedMathBlock } from "./mathRegion";
import {
  clearTabstopsEffect,
  getActiveTabstops,
  hasActiveTabstops,
  mapTabstopEntries,
  TabstopEntry,
  tabstopField,
} from "./tabstopModel";

export {
  buildTabstopEntries,
  clearTabstopsEffect,
  consumeTabstopEffect,
  getActiveTabstops,
  hasActiveTabstops,
  mapSessionThroughChanges,
  mapTabstopEntries,
  mergeOrReplaceTabstops,
  pruneStopsAtCursor,
  setTabstopsEffect,
  tabstopField,
  updateTabstopSession,
} from "./tabstopModel";
export type { SetTabstopsPayload, TabstopEntry, TabstopSession } from "./tabstopModel";

export interface VisualTabstopTarget {
  readonly anchor: number;
  readonly enterSourceRange?: VisualSourceRange;
}

export interface ResolvedTabstopNext {
  readonly anchor: number;
  readonly remaining: TabstopEntry[];
  readonly enterSourceRange?: VisualSourceRange;
}

export type TabstopConsumePlan =
  | { readonly kind: "none" }
  | { readonly kind: "expired" }
  | {
      readonly kind: "consume";
      readonly anchor: number;
      readonly remaining: TabstopEntry[];
      readonly enterSourceRange?: VisualSourceRange;
    };

/**
 * Resolves the next reachable tabstop from `head`, skipping stops already passed
 * (for forward stops) or collapsing onto `head`, while preserving explicit backward jumps.
 */
export function resolveNextTabstop(
  stops: readonly TabstopEntry[],
  head: number,
  alignTarget?: (pos: number) => VisualTabstopTarget
): ResolvedTabstopNext | null {
  for (let i = 0; i < stops.length; i++) {
    const entry = stops[i];
    if (entry.pos === head || (entry.expectForward && entry.pos <= head)) continue;
    const target = alignTarget ? alignTarget(entry.pos) : { anchor: entry.pos };
    if (
      !target.enterSourceRange &&
      (target.anchor === head || (entry.expectForward && target.anchor <= head))
    ) {
      continue;
    }
    return {
      anchor: target.anchor,
      remaining: stops.slice(i + 1),
      ...(target.enterSourceRange ? { enterSourceRange: target.enterSourceRange } : {}),
    };
  }
  return null;
}

function alignVisualTabstopTarget(
  tree: MathTree,
  contentFrom: number,
  contentTo: number,
  blockFrom: number,
  blockTo: number,
  absPos: number,
  caretStops: readonly CaretStop[]
): VisualTabstopTarget {
  if (absPos < contentFrom || absPos > contentTo) return { anchor: absPos };
  const relPos = absPos - contentFrom;
  if (isPosInRawSlot(tree, relPos)) {
    return { anchor: absPos, enterSourceRange: { from: blockFrom, to: blockTo } };
  }
  const exactIdx = findExactCaretStopIndex(caretStops, relPos);
  if (exactIdx === -1) {
    return { anchor: absPos, enterSourceRange: { from: blockFrom, to: blockTo } };
  }
  return { anchor: contentFrom + caretStops[exactIdx].offset };
}

function createVisualStopAligner(
  state: EditorState,
  head: number,
  parseAmbiguousBars: boolean
): ((pos: number) => VisualTabstopTarget) | undefined {
  const analyzed = getAnalyzedMathBlock(state, head, { parseAmbiguousBars });
  if (!analyzed) return undefined;
  let cachedStops: CaretStop[] | null = null;
  return (pos: number) => {
    if (pos < analyzed.region.contentFrom || pos > analyzed.region.contentTo) {
      return { anchor: pos };
    }
    if (!cachedStops) cachedStops = collectCaretStops(analyzed.tree);
    return alignVisualTabstopTarget(
      analyzed.tree,
      analyzed.region.contentFrom,
      analyzed.region.contentTo,
      analyzed.region.blockFrom,
      analyzed.region.blockTo,
      pos,
      cachedStops
    );
  };
}

/**
 * Purely plans the next tabstop consumption from `state` without dispatching any transaction,
 * letting callers combine expired-session cleanup with fallback jumps in a single transaction.
 */
export function planTabstopConsume(
  state: EditorState,
  parseAmbiguousBars: boolean,
  visualMode: boolean
): TabstopConsumePlan {
  const session = getActiveTabstops(state);
  if (!session) return { kind: "none" };

  const head = state.selection.main.head;
  const alignTarget = visualMode
    ? createVisualStopAligner(state, head, parseAmbiguousBars)
    : undefined;
  const next = resolveNextTabstop(session.stops, head, alignTarget);
  if (!next) return { kind: "expired" };
  return {
    kind: "consume",
    anchor: next.anchor,
    remaining: next.remaining,
    ...(next.enterSourceRange ? { enterSourceRange: next.enterSourceRange } : {}),
  };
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
): ResolvedTabstopNext | null {
  const session = getActiveTabstops(state);
  if (!session) return null;

  const change = ChangeSet.of(
    { from: trigFrom, to: trigTo, insert: unmatchedPrefix },
    state.doc.length
  );
  const mappedStops = mapTabstopEntries(session.stops, change);
  if (mappedStops.length === 0) return null;

  const cleanHead = trigFrom + unmatchedPrefix.length;
  let alignTarget: ((pos: number) => VisualTabstopTarget) | undefined;
  if (visualMode) {
    const contentFrom = analyzed.region.contentFrom;
    const mathSource = analyzed.tree.source;
    const cleanSource =
      mathSource.slice(0, trigFrom - contentFrom) +
      unmatchedPrefix +
      mathSource.slice(trigTo - contentFrom);
    const cleanTree = buildMathTree(cleanSource, { parseAmbiguousBars });
    const caretStops = collectCaretStops(cleanTree);
    const cleanContentTo = contentFrom + cleanSource.length;
    const cleanBlockTo = analyzed.region.blockTo + (unmatchedPrefix.length - (trigTo - trigFrom));
    alignTarget = (pos) =>
      alignVisualTabstopTarget(
        cleanTree,
        contentFrom,
        cleanContentTo,
        analyzed.region.blockFrom,
        cleanBlockTo,
        pos,
        caretStops
      );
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
