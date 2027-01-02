import { isolateHistory } from "@codemirror/commands";
import { Extension, Prec, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { CompiledTriggerRule, TriggerJsErrorReporter } from "../input/triggerTypes";
import { InputRuleHelpers } from "../input/types";
import { resolveStructuralJump } from "../parser/jumpResolver";
import { StructuralJumpMode } from "../parser/types";
import { collectCaretStops, resolveVisualJumpTarget } from "../visual/caretModel";
import { enterVisualSourceModeEffect } from "./editorRefresh";
import { createKeybindHijackExtension } from "./keybindHijack";
import { JumpAction, resolveMathBlockExit, resolveMathBlockLeftExit } from "./mathBlockExit";
import { getAnalyzedMathBlock } from "./mathRegion";
import {
  extractComposeCommit,
  isComposeStateStillValid,
  runMathInputTriggers,
  runPostCommitMathTriggers,
} from "./mathTriggerRunner";
import { tryDispatchTriggerJump } from "./smartJumpTrigger";
import {
  clearTabstopsEffect,
  consumeTabstopEffect,
  planTabstopConsume,
} from "./tabstopField";
import { isVimCommandModeView } from "./vimMode";

export { resolvePureStructuralJumpWithTrigger } from "../input/triggerEngine";

export interface SmartJumpOptions {
  mode?: StructuralJumpMode;
  defaultKeybind?: string;
  isEnabled?: () => boolean;
  getKeybind?: () => string;
  getTriggerRules?: () => readonly CompiledTriggerRule[];
  getHelpers?: () => InputRuleHelpers | null;
  getParseAmbiguousBars?: () => boolean;
  isMac?: boolean;
  onJsError?: TriggerJsErrorReporter;
}

function isLeftJumpMode(mode: StructuralJumpMode): boolean {
  return mode === "leftSingle" || mode === "leftMulti";
}

export function dispatchJumpAction(
  view: EditorView,
  action: JumpAction,
  extraEffects?: readonly StateEffect<unknown>[]
): boolean {
  const effectsSpec = extraEffects && extraEffects.length > 0 ? { effects: extraEffects } : {};
  if (action.kind === "move") {
    view.dispatch({
      selection: { anchor: action.anchor },
      ...effectsSpec,
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
    return true;
  }

  view.dispatch({
    changes: { from: action.pos, to: action.pos, insert: action.text },
    selection: { anchor: action.anchor },
    ...effectsSpec,
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: "struct-latex.jump",
  });
  return true;
}

export function executeSmartJump(
  view: EditorView,
  parseAmbiguousBars: boolean,
  mode: StructuralJumpMode = "rightSingle",
  visualMode = false
): boolean {
  const { state } = view;
  if (state.readOnly || view.composing || state.selection.ranges.length > 1) return false;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  let clearOnFallback = false;
  if (mode === "rightSingle") {
    const plan = planTabstopConsume(state, parseAmbiguousBars, visualMode);
    if (plan.kind === "consume") {
      const effects: StateEffect<unknown>[] = [
        plan.remaining.length > 0
          ? consumeTabstopEffect.of(plan.remaining)
          : clearTabstopsEffect.of(null),
      ];
      if (plan.enterSourceRange) {
        effects.push(enterVisualSourceModeEffect.of(plan.enterSourceRange));
      }
      view.dispatch({
        selection: { anchor: plan.anchor },
        effects,
        scrollIntoView: true,
        userEvent: "select.struct-latex",
      });
      return true;
    }
    clearOnFallback = plan.kind === "expired";
  }

  const clearEffects = clearOnFallback ? [clearTabstopsEffect.of(null)] : undefined;
  const analyzed = getAnalyzedMathBlock(state, sel.head, { parseAmbiguousBars });
  if (!analyzed) {
    if (clearOnFallback) view.dispatch({ effects: clearTabstopsEffect.of(null) });
    return false;
  }

  const relPos = sel.head - analyzed.region.contentFrom;
  const targetRelPos = visualMode
    ? resolveVisualJumpTarget(
        analyzed.tree,
        relPos,
        collectCaretStops(analyzed.tree),
        analyzed.jumpSegments,
        mode
      )
    : resolveStructuralJump(analyzed.tree, relPos, analyzed.jumpSegments, mode);

  if (targetRelPos !== null) {
    return dispatchJumpAction(
      view,
      { kind: "move", anchor: analyzed.region.contentFrom + targetRelPos },
      clearEffects
    );
  }

  const exitAction = isLeftJumpMode(mode)
    ? resolveMathBlockLeftExit(state, analyzed.region)
    : resolveMathBlockExit(state, analyzed.region);
  if (!exitAction) {
    if (clearOnFallback) view.dispatch({ effects: clearTabstopsEffect.of(null) });
    return false;
  }
  return dispatchJumpAction(view, exitAction, clearEffects);
}

/**
 * Evaluates input-trigger jump rules at `pos` for incoming `text` and dispatches
 * the matched jump action. Shared by CM6 `inputHandler` and visual math input proxy.
 */
export function tryExecuteSmartJumpTrigger(
  view: EditorView,
  pos: number,
  text: string,
  options: SmartJumpOptions,
  visualMode = false
): boolean {
  const mode = options.mode ?? "rightSingle";
  return runMathInputTriggers(view, pos, text, options, (ctx) =>
    tryDispatchTriggerJump({
      view,
      analyzed: ctx.analyzed,
      pos,
      docDeleteBefore: ctx.docDeleteBefore,
      docDeleteAfter: ctx.docDeleteAfter,
      unmatchedPrefix: ctx.unmatchedPrefix,
      parseAmbiguousBars: ctx.parseAmbiguousBars,
      mode,
      visualMode,
      executeFallbackJump: () => executeSmartJump(view, ctx.parseAmbiguousBars, mode, visualMode),
    })
  );
}

export function createSmartJumpExtension(options: SmartJumpOptions = {}): Extension {
  const mode = options.mode ?? "rightSingle";
  const defaultKeybind = options.defaultKeybind ?? "Tab";
  const isEnabled = options.isEnabled ?? (() => true);
  const getBars = () => options.getParseAmbiguousBars?.() ?? true;

  const keybindExt = createKeybindHijackExtension({
    isEnabled,
    getKeybind: options.getKeybind ?? (() => defaultKeybind),
    defaultKeybind,
    isMac: options.isMac,
    run: (view) => executeSmartJump(view, getBars(), mode),
  });

  const inputTriggerExt = Prec.highest(
    EditorView.inputHandler.of((view, from, to, text) => {
      if (from !== to || isVimCommandModeView(view)) return false;
      return tryExecuteSmartJumpTrigger(view, from, text, options);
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
          tryDispatchTriggerJump({
            view: update.view,
            analyzed: ctx.analyzed,
            pos: endPos,
            docDeleteBefore: ctx.docDeleteBefore,
            docDeleteAfter: ctx.docDeleteAfter,
            unmatchedPrefix: ctx.unmatchedPrefix,
            parseAmbiguousBars: ctx.parseAmbiguousBars,
            mode,
            executeFallbackJump: () => executeSmartJump(update.view, ctx.parseAmbiguousBars, mode),
          })
      );
    });
  });

  return [keybindExt, inputTriggerExt, composeFallbackExt];
}
