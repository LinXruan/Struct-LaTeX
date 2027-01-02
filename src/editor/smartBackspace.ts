import { isolateHistory } from "@codemirror/commands";
import { Extension, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { resolvePureStructuralDeleteWithTrigger } from "../input/triggerEngine";
import { CompiledTriggerRule, TriggerJsErrorReporter } from "../input/triggerTypes";
import { InputRuleHelpers } from "../input/types";
import { buildMathTree } from "../parser/builder";
import {
  resolveDeleteBoundarySeparator,
  resolveStructuralDeleteEdit,
} from "../parser/deleteResolver";
import { applyControlWordSeamSpacing, isPosInNonMathScope } from "../parser/lexicalSeam";
import { createKeybindHijackExtension } from "./keybindHijack";
import {
  AnalyzedMathBlock,
  findEmptyMathBlockDeleteSpan,
  getAnalyzedMathBlock,
} from "./mathRegion";
import {
  extractComposeCommit,
  isComposeStateStillValid,
  runMathInputTriggers,
  runPostCommitMathTriggers,
} from "./mathTriggerRunner";
import { isVimCommandModeView } from "./vimMode";

export { resolvePureStructuralDeleteWithTrigger } from "../input/triggerEngine";

export interface SmartBackspaceOptions {
  isEnabled?: () => boolean;
  getKeybind?: () => string;
  getTriggerRules?: () => readonly CompiledTriggerRule[];
  getHelpers?: () => InputRuleHelpers | null;
  getParseAmbiguousBars?: () => boolean;
  isMac?: boolean;
  onJsError?: TriggerJsErrorReporter;
}

function dispatchAtomicDelete(
  view: EditorView,
  from: number,
  to: number,
  insert: "" | " " = ""
): boolean {
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from },
    annotations: [isolateHistory.of("full")],
    userEvent: "delete.struct-latex",
  });
  return true;
}

export function executeSmartBackspace(
  view: EditorView,
  parseAmbiguousBars: boolean,
  visualMode = false
): boolean {
  const { state } = view;
  if (state.readOnly || view.composing) return false;
  if (state.selection.ranges.length > 1) return false;

  const sel = state.selection.main;
  if (!sel.empty) return false;

  const pos = sel.head;

  // 1. Empty math block boundary cleanup (`$|$`, `$$|`, `$$\n|\n$$`)
  const emptySpan = findEmptyMathBlockDeleteSpan(state, pos);
  if (emptySpan) {
    return dispatchAtomicDelete(view, emptySpan.from, emptySpan.to);
  }

  // 2. Single-math-block object tree lookup & transitive delete closure
  const analyzed = getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  if (!analyzed) return false;

  const relPos = pos - analyzed.region.contentFrom;
  const relEdit = resolveStructuralDeleteEdit(analyzed.tree, relPos, {
    promotePostfixModifiers: visualMode,
  });
  if (!relEdit) return false;

  return dispatchAtomicDelete(
    view,
    analyzed.region.contentFrom + relEdit.from,
    analyzed.region.contentFrom + relEdit.to,
    relEdit.insert
  );
}

function tryDispatchTriggerDelete(
  view: EditorView,
  analyzed: AnalyzedMathBlock,
  pos: number,
  docDeleteBefore: number,
  docDeleteAfter: number,
  unmatchedPrefix: string,
  parseAmbiguousBars: boolean,
  visualMode = false
): boolean {
  if (docDeleteBefore === 0 && docDeleteAfter === 0 && unmatchedPrefix.length === 0) {
    return executeSmartBackspace(view, parseAmbiguousBars, visualMode);
  }

  const contentFrom = analyzed.region.contentFrom;
  const contentTo = analyzed.region.contentTo;
  const trigFrom = Math.max(contentFrom, pos - docDeleteBefore);
  const trigTo = Math.min(contentTo, pos + docDeleteAfter);

  const mathSource = analyzed.tree.source;
  const relTrigFrom = trigFrom - contentFrom;
  const relTrigTo = trigTo - contentFrom;
  const cleanSource =
    mathSource.slice(0, relTrigFrom) + unmatchedPrefix + mathSource.slice(relTrigTo);

  if (cleanSource.trim().length === 0 && analyzed.region.isClosed) {
    return dispatchAtomicDelete(view, analyzed.region.blockFrom, analyzed.region.blockTo);
  }

  if (unmatchedPrefix.length === 0) {
    const mergedRelSpan = resolvePureStructuralDeleteWithTrigger(
      mathSource,
      relTrigFrom,
      relTrigTo,
      parseAmbiguousBars,
      visualMode
    );
    if (!mergedRelSpan) return false;

    const sep = resolveDeleteBoundarySeparator(analyzed.tree, mergedRelSpan);
    return dispatchAtomicDelete(
      view,
      contentFrom + mergedRelSpan.from,
      contentFrom + mergedRelSpan.to,
      sep
    );
  }

  const cleanRelPos = relTrigFrom + unmatchedPrefix.length;
  const cleanTree = buildMathTree(cleanSource, { parseAmbiguousBars });
  const relEdit = resolveStructuralDeleteEdit(cleanTree, cleanRelPos, {
    promotePostfixModifiers: visualMode,
  });
  if (!relEdit) return false;

  const cleanFrom = Math.min(relEdit.from, relTrigFrom);
  const cleanTo = Math.max(relEdit.to, cleanRelPos);
  const mathTo = relTrigTo + (cleanTo - cleanRelPos);
  const rawInsert =
    cleanSource.slice(cleanFrom, relEdit.from) +
    relEdit.insert +
    cleanSource.slice(relEdit.to, cleanTo);
  const rawCursor = relEdit.from - cleanFrom;
  const spaced = applyControlWordSeamSpacing(
    mathSource.slice(0, cleanFrom),
    mathSource.slice(mathTo),
    rawInsert,
    { cursorOffset: rawCursor, skip: isPosInNonMathScope(analyzed.tree, cleanFrom) }
  );
  const absFrom = contentFrom + cleanFrom;
  const absTo = contentFrom + mathTo;
  const anchor = absFrom + spaced.cursorOffset;

  if (absFrom === absTo && spaced.insert.length === 0 && anchor === pos) {
    return true;
  }

  view.dispatch({
    changes: { from: absFrom, to: absTo, insert: spaced.insert },
    selection: { anchor },
    annotations: [isolateHistory.of("full")],
    userEvent: "delete.struct-latex",
  });
  return true;
}

/**
 * Evaluates input-trigger delete rules at `pos` for incoming `text` and dispatches
 * the matched atomic deletion. Shared by CM6 `inputHandler` and visual math input proxy.
 */
export function tryExecuteSmartBackspaceTrigger(
  view: EditorView,
  pos: number,
  text: string,
  options: SmartBackspaceOptions,
  visualMode = false
): boolean {
  return runMathInputTriggers(view, pos, text, options, (ctx) =>
    tryDispatchTriggerDelete(
      view,
      ctx.analyzed,
      pos,
      ctx.docDeleteBefore,
      ctx.docDeleteAfter,
      ctx.unmatchedPrefix,
      ctx.parseAmbiguousBars,
      visualMode
    )
  );
}

export function createSmartBackspaceExtension(options: SmartBackspaceOptions = {}): Extension {
  const isEnabled = options.isEnabled ?? (() => true);
  const getBars = () => options.getParseAmbiguousBars?.() ?? true;

  const keybindExt = createKeybindHijackExtension({
    isEnabled,
    getKeybind: options.getKeybind ?? (() => "Backspace"),
    defaultKeybind: "Backspace",
    isMac: options.isMac,
    run: (view) => executeSmartBackspace(view, getBars()),
  });

  const inputTriggerExt = Prec.highest(
    EditorView.inputHandler.of((view, from, to, text) => {
      if (from !== to || isVimCommandModeView(view)) return false;
      return tryExecuteSmartBackspaceTrigger(view, from, text, options);
    })
  );

  const composeFallbackExt = EditorView.updateListener.of((update) => {
    if (
      !isEnabled() ||
      isVimCommandModeView(update.view) ||
      (options.getTriggerRules?.() ?? []).length === 0
    ) {
      return;
    }
    const commit = extractComposeCommit(update);
    if (!commit) return;

    const expectedState = update.state;
    const preCommitState = commit.preCommitState;
    const endPos = commit.insertFrom + commit.inserted.length;
    queueMicrotask(() => {
      if (!isComposeStateStillValid(update.view.state, expectedState)) return;
      runPostCommitMathTriggers(
        update.view,
        preCommitState,
        commit.insertFrom,
        commit.inserted,
        options,
        (ctx) =>
          tryDispatchTriggerDelete(
            update.view,
            ctx.analyzed,
            endPos,
            ctx.docDeleteBefore,
            ctx.docDeleteAfter,
            ctx.unmatchedPrefix,
            ctx.parseAmbiguousBars
          )
      );
    });
  });

  return [keybindExt, inputTriggerExt, composeFallbackExt];
}
