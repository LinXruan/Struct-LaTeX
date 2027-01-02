import { isolateHistory } from "@codemirror/commands";
import { ChangeSpec, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { resolvePureStructuralJumpWithTrigger } from "../input/triggerEngine";
import { buildMathTree } from "../parser/builder";
import { resolveStructuralJump } from "../parser/jumpResolver";
import { StructuralJumpMode } from "../parser/types";
import { collectCaretStops, resolveVisualJumpTarget } from "../visual/caretModel";
import { enterVisualSourceModeEffect } from "./editorRefresh";
import { resolveMathBlockExit, resolveMathBlockLeftExit } from "./mathBlockExit";
import { AnalyzedMathBlock } from "./mathRegion";
import {
  clearTabstopsEffect,
  consumeTabstopEffect,
  hasActiveTabstops,
  tryResolveTabstopAfterTrigger,
} from "./tabstopField";

function isLeftJumpMode(mode: StructuralJumpMode): boolean {
  return mode === "leftSingle" || mode === "leftMulti";
}

export interface TriggerJumpDispatchParams {
  readonly view: EditorView;
  readonly analyzed: AnalyzedMathBlock;
  readonly pos: number;
  readonly docDeleteBefore: number;
  readonly docDeleteAfter: number;
  readonly unmatchedPrefix: string;
  readonly parseAmbiguousBars: boolean;
  readonly mode: StructuralJumpMode;
  readonly visualMode?: boolean;
  readonly executeFallbackJump: () => boolean;
}

/**
 * Dispatches an input-triggered structural jump atomically (deleting the trigger text,
 * preserving any unmatched prefix, consuming tabstops when active, or exiting the block).
 */
export function tryDispatchTriggerJump(params: TriggerJumpDispatchParams): boolean {
  const {
    view,
    analyzed,
    pos,
    docDeleteBefore,
    docDeleteAfter,
    unmatchedPrefix,
    parseAmbiguousBars,
    mode,
    visualMode = false,
    executeFallbackJump,
  } = params;

  const { state } = view;
  if (docDeleteBefore === 0 && docDeleteAfter === 0 && unmatchedPrefix.length === 0) {
    return executeFallbackJump();
  }

  const contentFrom = analyzed.region.contentFrom;
  const contentTo = analyzed.region.contentTo;
  const trigFrom = Math.max(contentFrom, pos - docDeleteBefore);
  const trigTo = Math.min(contentTo, pos + docDeleteAfter);
  const removedLen = trigTo - trigFrom;

  let clearTabstopsOnDispatch = false;
  if (mode === "rightSingle" && hasActiveTabstops(state)) {
    const tabstopNext = tryResolveTabstopAfterTrigger(
      state,
      analyzed,
      trigFrom,
      trigTo,
      unmatchedPrefix,
      parseAmbiguousBars,
      visualMode
    );
    if (tabstopNext) {
      const effects: StateEffect<unknown>[] = [
        tabstopNext.remaining.length > 0
          ? consumeTabstopEffect.of(tabstopNext.remaining)
          : clearTabstopsEffect.of(null),
      ];
      if (tabstopNext.enterSourceRange) {
        effects.push(enterVisualSourceModeEffect.of(tabstopNext.enterSourceRange));
      }
      view.dispatch({
        changes: { from: trigFrom, to: trigTo, insert: unmatchedPrefix },
        selection: { anchor: tabstopNext.anchor },
        scrollIntoView: true,
        effects,
        annotations: [isolateHistory.of("full")],
        userEvent: "struct-latex.jump",
      });
      return true;
    }
    clearTabstopsOnDispatch = true;
  }

  const mathSource = analyzed.tree.source;
  const relTrigFrom = trigFrom - contentFrom;
  const relTrigTo = trigTo - contentFrom;
  const cleanRelPos = relTrigFrom + unmatchedPrefix.length;

  let targetCleanRelPos: number | null;
  if (unmatchedPrefix.length === 0 && !visualMode) {
    targetCleanRelPos = resolvePureStructuralJumpWithTrigger(
      mathSource,
      relTrigFrom,
      relTrigTo,
      parseAmbiguousBars,
      mode
    ).targetCleanRelPos;
  } else {
    const cleanSource =
      mathSource.slice(0, relTrigFrom) + unmatchedPrefix + mathSource.slice(relTrigTo);
    const cleanTree = buildMathTree(cleanSource, { parseAmbiguousBars });
    targetCleanRelPos = visualMode
      ? resolveVisualJumpTarget(cleanTree, cleanRelPos, collectCaretStops(cleanTree), undefined, mode)
      : resolveStructuralJump(cleanTree, cleanRelPos, undefined, mode);
  }

  if (targetCleanRelPos !== null) {
    view.dispatch({
      changes: { from: trigFrom, to: trigTo, insert: unmatchedPrefix },
      selection: { anchor: contentFrom + targetCleanRelPos },
      ...(clearTabstopsOnDispatch ? { effects: clearTabstopsEffect.of(null) } : {}),
      scrollIntoView: true,
      annotations: [isolateHistory.of("full")],
      userEvent: "struct-latex.jump",
    });
    return true;
  }

  const exitAction = isLeftJumpMode(mode)
    ? resolveMathBlockLeftExit(state, analyzed.region)
    : resolveMathBlockExit(state, analyzed.region);
  if (!exitAction) return false;

  const replaceSpec: ChangeSpec = { from: trigFrom, to: trigTo, insert: unmatchedPrefix };
  const delta = unmatchedPrefix.length - removedLen;
  const changes: ChangeSpec[] =
    exitAction.kind === "insert"
      ? exitAction.pos <= trigFrom
        ? [{ from: exitAction.pos, to: exitAction.pos, insert: exitAction.text }, replaceSpec]
        : [replaceSpec, { from: exitAction.pos, to: exitAction.pos, insert: exitAction.text }]
      : [replaceSpec];
  const finalAnchor =
    exitAction.anchor <= trigFrom ? exitAction.anchor : exitAction.anchor + delta;

  view.dispatch({
    changes,
    selection: { anchor: finalAnchor },
    ...(clearTabstopsOnDispatch ? { effects: clearTabstopsEffect.of(null) } : {}),
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: "struct-latex.jump",
  });
  return true;
}
