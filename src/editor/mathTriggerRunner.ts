import { EditorState } from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { buildRuleContext, splitLastCodePoint } from "../input/contextBuilder";
import { evaluateTriggerRules } from "../input/triggerEngine";
import {
  CompiledTriggerRule,
  TriggerJsErrorReporter,
  TriggerMatchResult,
} from "../input/triggerTypes";
import { InputRuleHelpers } from "../input/types";
import { buildMathTree } from "../parser/builder";
import {
  AnalyzedMathBlock,
  getAnalyzedMathBlock,
  isExcludedMarkdownRegion,
} from "./mathRegion";

export interface MathTriggerEvaluationOptions {
  isEnabled?: () => boolean;
  getTriggerRules?: () => readonly CompiledTriggerRule[];
  getHelpers?: () => InputRuleHelpers | null;
  getParseAmbiguousBars?: () => boolean;
  onJsError?: TriggerJsErrorReporter;
}

export interface TriggerDispatchContext {
  analyzed: AnalyzedMathBlock;
  docDeleteBefore: number;
  docDeleteAfter: number;
  unmatchedPrefix: string;
  parseAmbiguousBars: boolean;
}

export interface ComposeCommitInfo {
  insertFrom: number;
  replaceTo: number;
  inserted: string;
  preCommitState: EditorState;
}

interface EvaluatedMathTriggers {
  analyzed: AnalyzedMathBlock;
  matches: TriggerMatchResult[];
  parseAmbiguousBars: boolean;
}

function evaluateMathTriggersForState(
  state: EditorState,
  pos: number,
  text: string,
  options: MathTriggerEvaluationOptions
): EvaluatedMathTriggers | null {
  if (!(options.isEnabled?.() ?? true)) return null;
  const compiled = options.getTriggerRules?.() ?? [];
  if (compiled.length === 0 || text.length === 0) return null;
  if (isExcludedMarkdownRegion(state, pos)) return null;

  const parseAmbiguousBars = options.getParseAmbiguousBars?.() ?? true;
  const analyzed = getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  if (!analyzed) return null;

  const { before: extraBefore, key } = splitLastCodePoint(text);
  const baseRelPos = pos - analyzed.region.contentFrom;
  const mathBefore = analyzed.tree.source.slice(0, baseRelPos) + extraBefore;
  const mathAfter = analyzed.tree.source.slice(baseRelPos);
  const effectiveTree =
    extraBefore.length > 0
      ? buildMathTree(mathBefore + mathAfter, { parseAmbiguousBars })
      : analyzed.tree;
  const effectiveRelPos = extraBefore.length > 0 ? mathBefore.length : baseRelPos;

  const ctx = buildRuleContext({
    key,
    before: mathBefore,
    after: mathAfter,
    inMath: true,
    inBlockMath: analyzed.region.isBlock,
    inCode: false,
    tree: effectiveTree,
    relPos: effectiveRelPos,
    helpers: options.getHelpers?.() ?? null,
  });

  const matches = evaluateTriggerRules(compiled, ctx, options.onJsError);
  return { analyzed, matches, parseAmbiguousBars };
}

/**
 * Extracts a single IME composition commit (pure insert or preedit replacement `fromA <= toA`)
 * from a CM6 `ViewUpdate`, excluding plugin-generated transactions to prevent re-trigger loops.
 */
export function extractComposeCommit(update: ViewUpdate): ComposeCommitInfo | null {
  if (!update.docChanged || update.view.composing || update.state.readOnly) return null;
  if (update.state.selection.ranges.length > 1 || !update.state.selection.main.empty) return null;

  const hasPluginEdit = update.transactions.some(
    (tr) =>
      tr.isUserEvent("struct-latex.input") ||
      tr.isUserEvent("struct-latex.jump") ||
      tr.isUserEvent("delete.struct-latex")
  );
  if (hasPluginEdit) return null;

  const isComposeCommit = update.transactions.some((tr) => tr.isUserEvent("input.type.compose"));
  if (!isComposeCommit) return null;

  let insertFrom = -1;
  let replaceTo = -1;
  let inserted = "";
  let changeCount = 0;
  update.changes.iterChanges((fromA, toA, _fromB, _toB, ins) => {
    changeCount++;
    if (fromA <= toA) {
      insertFrom = fromA;
      replaceTo = toA;
      inserted = ins.toString();
    }
  });

  if (changeCount !== 1 || insertFrom < 0 || inserted.length === 0) return null;
  if (update.state.selection.main.head !== insertFrom + inserted.length) return null;

  const preCommitState =
    replaceTo > insertFrom
      ? update.startState.update({
          changes: { from: insertFrom, to: replaceTo, insert: "" },
          selection: { anchor: insertFrom },
        }).state
      : update.startState;

  return { insertFrom, replaceTo, inserted, preCommitState };
}

/**
 * Returns true when a deferred compose-commit microtask still observes the same document
 * and selection as the triggering update, tolerating unrelated `StateEffect`s dispatched
 * by other extensions (e.g. syntax-tree refreshes or focus/preview syncs).
 */
export function isComposeStateStillValid(
  current: EditorState,
  expected: EditorState
): boolean {
  return (
    !current.readOnly &&
    current.doc === expected.doc &&
    current.selection.eq(expected.selection)
  );
}

/**
 * Shared math-mode input-trigger evaluation loop used by both `smartJump` and `smartBackspace`.
 * Runs safety guards, builds the `InputRuleContext`, evaluates compiled trigger rules, and
 * invokes `tryDispatch` until one match succeeds.
 */
export function runMathInputTriggers(
  view: EditorView,
  pos: number,
  text: string,
  options: MathTriggerEvaluationOptions,
  tryDispatch: (ctx: TriggerDispatchContext) => boolean
): boolean {
  const { state } = view;
  if (state.readOnly || view.composing) return false;
  if (state.selection.ranges.length > 1 || !state.selection.main.empty) return false;

  const evaluated = evaluateMathTriggersForState(state, pos, text, options);
  if (!evaluated) return false;

  for (const match of evaluated.matches) {
    const docDeleteBefore = Math.max(0, match.action.replaceLength - text.length);
    const docDeleteAfter = Math.max(0, match.action.deleteAfter);
    const unmatchedPrefix =
      match.action.replaceLength < text.length
        ? text.slice(0, text.length - match.action.replaceLength)
        : "";
    if (
      tryDispatch({
        analyzed: evaluated.analyzed,
        docDeleteBefore,
        docDeleteAfter,
        unmatchedPrefix,
        parseAmbiguousBars: evaluated.parseAmbiguousBars,
      })
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Post-commit counterpart of `runMathInputTriggers` for IME `input.type.compose` fallback:
 * evaluates triggers against `startState` at `insertFrom`, then resolves the post-commit
 * math region on `view.state` at `insertFrom + inserted.length` and dispatches with full
 * `replaceLength` deletion (leaving any unmatched prefix already in the document intact).
 */
export function runPostCommitMathTriggers(
  view: EditorView,
  startState: EditorState,
  insertFrom: number,
  inserted: string,
  options: MathTriggerEvaluationOptions,
  tryDispatch: (ctx: TriggerDispatchContext) => boolean
): boolean {
  const { state } = view;
  if (state.readOnly || view.composing) return false;
  if (state.selection.ranges.length > 1 || !state.selection.main.empty) return false;

  const evaluated = evaluateMathTriggersForState(startState, insertFrom, inserted, options);
  if (!evaluated || evaluated.matches.length === 0) return false;

  const endPos = insertFrom + inserted.length;
  if (endPos > state.doc.length || isExcludedMarkdownRegion(state, endPos)) return false;

  const postAnalyzed = getAnalyzedMathBlock(state, endPos, {
    parseAmbiguousBars: evaluated.parseAmbiguousBars,
  });
  if (!postAnalyzed) return false;

  for (const match of evaluated.matches) {
    const docDeleteBefore = Math.max(0, match.action.replaceLength);
    const docDeleteAfter = Math.max(0, match.action.deleteAfter);
    if (
      tryDispatch({
        analyzed: postAnalyzed,
        docDeleteBefore,
        docDeleteAfter,
        unmatchedPrefix: "",
        parseAmbiguousBars: evaluated.parseAmbiguousBars,
      })
    ) {
      return true;
    }
  }
  return false;
}
