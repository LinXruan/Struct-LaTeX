import { EditorView } from "@codemirror/view";
import { buildRuleContext } from "../input/contextBuilder";
import { evaluateTriggerRules } from "../input/triggerEngine";
import {
  CompiledTriggerRule,
  TriggerJsErrorReporter,
} from "../input/triggerTypes";
import {
  AnalyzedMathBlock,
  getAnalyzedMathBlock,
  isInCodeOrFrontmatter,
} from "./mathRegion";

export interface MathTriggerEvaluationOptions {
  isEnabled?: () => boolean;
  getTriggerRules?: () => readonly CompiledTriggerRule[];
  getParseAmbiguousBars?: () => boolean;
  onJsError?: TriggerJsErrorReporter;
}

export interface TriggerDispatchContext {
  analyzed: AnalyzedMathBlock;
  docDeleteBefore: number;
  docDeleteAfter: number;
  parseAmbiguousBars: boolean;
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
  if (!(options.isEnabled?.() ?? true)) return false;
  const compiled = options.getTriggerRules?.() ?? [];
  if (compiled.length === 0) return false;

  const { state } = view;
  if (state.readOnly || view.composing) return false;
  if (state.selection.ranges.length > 1 || !state.selection.main.empty) return false;
  if (text.length === 0 || text.length > 2) return false;
  if (isInCodeOrFrontmatter(state, pos)) return false;

  const parseAmbiguousBars = options.getParseAmbiguousBars?.() ?? true;
  const analyzed = getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  if (!analyzed) return false;

  const relPos = pos - analyzed.region.contentFrom;
  const ctx = buildRuleContext({
    key: text,
    before: analyzed.tree.source.slice(0, relPos),
    after: analyzed.tree.source.slice(relPos),
    inMath: true,
    inBlockMath: analyzed.region.isBlock,
    inCode: false,
    tree: analyzed.tree,
    relPos,
  });

  const matches = evaluateTriggerRules(compiled, ctx, options.onJsError);
  for (const match of matches) {
    const docDeleteBefore = Math.max(0, match.action.replaceLength - text.length);
    const docDeleteAfter = Math.max(0, match.action.deleteAfter);
    if (tryDispatch({ analyzed, docDeleteBefore, docDeleteAfter, parseAmbiguousBars })) {
      return true;
    }
  }
  return false;
}
