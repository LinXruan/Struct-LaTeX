import { isolateHistory } from "@codemirror/commands";
import { ChangeSpec, EditorState, Extension, Prec, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { resolvePureStructuralJumpWithTrigger } from "../input/triggerEngine";
import { CompiledTriggerRule, TriggerJsErrorReporter } from "../input/triggerTypes";
import { InputRuleHelpers } from "../input/types";
import { buildMathTree } from "../parser/builder";
import { resolveStructuralJump } from "../parser/jumpResolver";
import { StructuralJumpMode } from "../parser/types";
import { collectCaretStops, resolveVisualJumpTarget } from "../visual/caretModel";
import { getLineBlockquoteInfo, isPosInMarkdownTable } from "./blockquoteContext";
import { enterVisualSourceModeEffect } from "./editorRefresh";
import { createKeybindHijackExtension } from "./keybindHijack";
import { AnalyzedMathBlock, getAnalyzedMathBlock, MathRegion } from "./mathRegion";
import {
  extractComposeCommit,
  isComposeStateStillValid,
  runMathInputTriggers,
  runPostCommitMathTriggers,
} from "./mathTriggerRunner";
import {
  clearTabstopsEffect,
  consumeTabstopEffect,
  hasActiveTabstops,
  planTabstopConsume,
  tryResolveTabstopAfterTrigger,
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

export type JumpAction =
  | { kind: "move"; anchor: number }
  | { kind: "insert"; pos: number; text: string; anchor: number };

function isLeftJumpMode(mode: StructuralJumpMode): boolean {
  return mode === "leftSingle" || mode === "leftMulti";
}

export function resolveMathBlockLeftExit(state: EditorState, region: MathRegion): JumpAction | null {
  const doc = state.doc;
  const exitPos = region.blockFrom;
  const startLine = doc.lineAt(exitPos);
  const quoteInfo = getLineBlockquoteInfo(startLine.text);
  const contentStart = startLine.from + quoteInfo.prefixLen;
  const effectiveLineStart = exitPos >= contentStart ? contentStart : startLine.from;
  const beforeOnLine = doc.sliceString(effectiveLineStart, exitPos);

  if (region.isBlock && !isPosInMarkdownTable(state, region.blockFrom)) {
    if (beforeOnLine.trim().length === 0) {
      if (startLine.number > 1) {
        return { kind: "move", anchor: doc.line(startLine.number - 1).to };
      }
      return {
        kind: "insert",
        pos: contentStart,
        text: `\n${quoteInfo.continuationPrefix}`,
        anchor: contentStart,
      };
    }
    return {
      kind: "insert",
      pos: exitPos,
      text: `\n${quoteInfo.continuationPrefix}`,
      anchor: exitPos,
    };
  }

  let beforeSpace = exitPos;
  while (beforeSpace > effectiveLineStart) {
    const ch = doc.sliceString(beforeSpace - 1, beforeSpace);
    if (ch === " " || ch === "\t") {
      beforeSpace--;
    } else {
      break;
    }
  }

  if (beforeSpace === effectiveLineStart) {
    return { kind: "move", anchor: effectiveLineStart };
  }
  if (beforeSpace < exitPos) {
    return { kind: "move", anchor: beforeSpace };
  }
  return { kind: "insert", pos: exitPos, text: " ", anchor: exitPos };
}

export function resolveMathBlockExit(state: EditorState, region: MathRegion): JumpAction | null {
  if (!region.isClosed) return null;

  const doc = state.doc;
  const exitPos = region.blockTo;

  if (
    region.isBlock &&
    !isPosInMarkdownTable(state, region.blockFrom) &&
    !isPosInMarkdownTable(state, region.blockTo)
  ) {
    const endLine = doc.lineAt(exitPos);
    const quoteInfo = getLineBlockquoteInfo(endLine.text);
    const restOfLine = doc.sliceString(exitPos, endLine.to);
    if (restOfLine.trim().length === 0) {
      if (endLine.number < doc.lines) {
        const nextLine = doc.line(endLine.number + 1);
        const nextPrefixLen =
          quoteInfo.prefixLen > 0 ? getLineBlockquoteInfo(nextLine.text).prefixLen : 0;
        return { kind: "move", anchor: nextLine.from + nextPrefixLen };
      }
      return {
        kind: "insert",
        pos: endLine.to,
        text: `\n${quoteInfo.continuationPrefix}`,
        anchor: endLine.to + 1 + quoteInfo.continuationPrefix.length,
      };
    }
    return {
      kind: "insert",
      pos: exitPos,
      text: `\n${quoteInfo.continuationPrefix}`,
      anchor: exitPos + 1 + quoteInfo.continuationPrefix.length,
    };
  }

  let afterSpace = exitPos;
  while (afterSpace < doc.length) {
    const ch = doc.sliceString(afterSpace, afterSpace + 1);
    if (ch === " " || ch === "\t") {
      afterSpace++;
    } else {
      break;
    }
  }

  if (afterSpace > exitPos) {
    return { kind: "move", anchor: afterSpace };
  }
  return { kind: "insert", pos: exitPos, text: " ", anchor: exitPos + 1 };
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
  if (state.readOnly || view.composing) return false;
  if (state.selection.ranges.length > 1) return false;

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
  const pos = sel.head;
  const analyzed = getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  if (!analyzed) {
    if (clearOnFallback) view.dispatch({ effects: clearTabstopsEffect.of(null) });
    return false;
  }

  const relPos = pos - analyzed.region.contentFrom;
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

function tryDispatchTriggerJump(
  view: EditorView,
  analyzed: AnalyzedMathBlock,
  pos: number,
  docDeleteBefore: number,
  docDeleteAfter: number,
  unmatchedPrefix: string,
  parseAmbiguousBars: boolean,
  mode: StructuralJumpMode,
  visualMode = false
): boolean {
  const { state } = view;
  if (docDeleteBefore === 0 && docDeleteAfter === 0 && unmatchedPrefix.length === 0) {
    return executeSmartJump(view, parseAmbiguousBars, mode, visualMode);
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
      ? resolveVisualJumpTarget(
          cleanTree,
          cleanRelPos,
          collectCaretStops(cleanTree),
          undefined,
          mode
        )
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
    tryDispatchTriggerJump(
      view,
      ctx.analyzed,
      pos,
      ctx.docDeleteBefore,
      ctx.docDeleteAfter,
      ctx.unmatchedPrefix,
      ctx.parseAmbiguousBars,
      mode,
      visualMode
    )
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
          tryDispatchTriggerJump(
            update.view,
            ctx.analyzed,
            endPos,
            ctx.docDeleteBefore,
            ctx.docDeleteAfter,
            ctx.unmatchedPrefix,
            ctx.parseAmbiguousBars,
            mode
          )
      );
    });
  });

  return [keybindExt, inputTriggerExt, composeFallbackExt];
}
