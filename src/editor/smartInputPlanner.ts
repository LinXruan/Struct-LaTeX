import { EditorState } from "@codemirror/state";
import {
  buildRuleContext,
  DEFAULT_HELPERS,
  isTypingEnvName,
  splitLastCodePoint,
} from "../input/contextBuilder";
import { textCharToConfirmKey } from "../input/keybindUtils";
import { CompiledRuleSet } from "../input/ruleCompiler";
import { evaluateAutoInput, evaluateConfirmKey } from "../input/ruleEngine";
import { InputRule, InputRuleHelpers, OutputDialect, ResolvedRuleAction } from "../input/types";
import { buildMathTree } from "../parser/builder";
import {
  applyControlWordSeamSpacing,
  extractLeadingAsciiLetters,
  isEndingInMathComment,
  isPosInNonMathScope,
} from "../parser/lexicalSeam";
import { extractTrailingControlWord } from "../parser/tokenizer";
import { adaptMathInsertForContainer } from "./mathLinePolicy";
import { AnalyzedMathBlock, getAnalyzedMathBlock, isExcludedMarkdownRegion } from "./mathRegion";

export interface SmartInputProvider {
  isEnabled: () => boolean;
  getCompiledRules: () => CompiledRuleSet;
  getDialect: () => OutputDialect;
  getParseAmbiguousBars?: () => boolean;
  isMac?: boolean;
  onJsError?: (rule: InputRule, message: string) => void;
}

export interface SmartInputEdit {
  from: number;
  to: number;
  insert: string;
  anchor: number;
  tabstopScopeFrom?: number;
  tabstopScopeTo?: number;
  nextAnchors?: readonly number[];
}

export interface ResolvedTextMatch {
  pendingText: string;
  action: ResolvedRuleAction;
  analyzed: AnalyzedMathBlock | null;
}

/**
 * Builds the dual rule-evaluation context (`math` when inside math, plus enclosing `line`)
 * for a smart-input trigger at `pos`, optionally incorporating multi-character `extraBefore`.
 */
export function buildSmartInputContextPair(
  state: EditorState,
  pos: number,
  key: string,
  parseAmbiguousBars: boolean,
  extraBefore = ""
) {
  const inCode = isExcludedMarkdownRegion(state, pos);
  const analyzed = inCode ? null : getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  const line = state.doc.lineAt(pos);
  const lineBefore = state.doc.sliceString(line.from, pos) + extraBefore;
  const lineAfter = state.doc.sliceString(pos, line.to);

  const baseRelPos = analyzed ? pos - analyzed.region.contentFrom : 0;
  let effectiveTree = analyzed?.tree ?? null;
  let effectiveRelPos = baseRelPos;
  let mathCtx = null;

  if (analyzed) {
    const mathBefore = analyzed.tree.source.slice(0, baseRelPos) + extraBefore;
    const mathAfter = analyzed.tree.source.slice(baseRelPos);
    if (extraBefore.length > 0) {
      effectiveTree = buildMathTree(mathBefore + mathAfter, { parseAmbiguousBars });
      effectiveRelPos = mathBefore.length;
    }
    mathCtx = buildRuleContext({
      key,
      before: mathBefore,
      after: mathAfter,
      inMath: true,
      inBlockMath: analyzed.region.isBlock,
      inCode: false,
      tree: effectiveTree,
      relPos: effectiveRelPos,
    });
  }

  const lineCtx = buildRuleContext({
    key,
    before: lineBefore,
    after: lineAfter,
    inMath: Boolean(analyzed),
    inBlockMath: analyzed?.region.isBlock ?? false,
    inCode,
    tree: effectiveTree,
    relPos: effectiveRelPos,
  });

  return { math: mathCtx, line: lineCtx, analyzed };
}

/**
 * Computes the final container-adapted atomic edit for a matched smart-input rule action.
 */
export function computeSmartInputEdit(
  baseState: EditorState,
  pos: number,
  pendingText: string,
  action: ResolvedRuleAction,
  analyzed: AnalyzedMathBlock | null,
  alreadyInDocLen = 0,
  targetDocLength = baseState.doc.length
): SmartInputEdit {
  const pendingLen = pendingText.length;
  const docDeleteBefore = Math.max(0, action.replaceLength - pendingLen);
  const unmatchedPrefix =
    action.replaceLength < pendingLen ? pendingText.slice(0, pendingLen - action.replaceLength) : "";

  const from = Math.max(0, pos - docDeleteBefore);
  const baseTo = Math.min(baseState.doc.length, pos + action.deleteAfter);
  const to = Math.min(targetDocLength, pos + alreadyInDocLen + action.deleteAfter);

  const rawInsert = unmatchedPrefix + action.insert;
  const rawCursor = unmatchedPrefix.length + action.cursorOffset;
  const rawNext =
    action.nextCursorOffsets && action.nextCursorOffsets.length > 0
      ? action.nextCursorOffsets.map((offset) => unmatchedPrefix.length + offset)
      : undefined;

  const adapted = adaptMathInsertForContainer({
    baseState,
    from,
    baseTo,
    targetTo: to,
    insert: rawInsert,
    cursorOffset: rawCursor,
    extraOffsets: rawNext,
    region: analyzed?.region ?? null,
  });
  const anchor = adapted.from + adapted.cursorOffset;
  const nextAnchors = adapted.extraOffsets?.map((offset) => adapted.from + offset);

  return nextAnchors && nextAnchors.length > 0
    ? {
        from: adapted.from,
        to: adapted.to,
        insert: adapted.insert,
        anchor,
        tabstopScopeFrom: adapted.from,
        tabstopScopeTo: adapted.from + adapted.insert.length,
        nextAnchors,
      }
    : {
        from: adapted.from,
        to: adapted.to,
        insert: adapted.insert,
        anchor,
      };
}

function shouldPrependSpaceForMultiCharCommit(
  state: EditorState,
  pos: number,
  extraBefore: string,
  key: string,
  helpers: InputRuleHelpers,
  parseAmbiguousBars: boolean
): AnalyzedMathBlock | null {
  if (extraBefore.length === 0) return null;
  if (isExcludedMarkdownRegion(state, pos)) return null;
  const analyzed = getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  if (!analyzed) return null;
  const relPos = pos - analyzed.region.contentFrom;
  if (isPosInNonMathScope(analyzed.tree, relPos)) return null;
  const docBefore = analyzed.tree.source.slice(0, relPos);
  if (isTypingEnvName(docBefore) || isEndingInMathComment(docBefore)) return null;
  const cmd = extractTrailingControlWord(docBefore);
  const lead = extractLeadingAsciiLetters(extraBefore + key);
  if (!cmd || !lead) return null;
  if (!helpers.isKnownCommand(cmd) || helpers.isCommandPrefix(cmd + lead)) return null;
  return analyzed;
}

/**
 * Purely evaluates incoming text (single char, confirm char, or IME whole-word commit)
 * against character confirm-key rules first (unless suppressed), then auto-trigger rules.
 */
export function resolveSmartInputText(
  state: EditorState,
  pos: number,
  text: string,
  provider: SmartInputProvider,
  options?: { skipConfirm?: boolean }
): ResolvedTextMatch | null {
  if (!provider.isEnabled() || text.length === 0) return null;
  if (state.readOnly || state.selection.ranges.length > 1) return null;

  const compiled = provider.getCompiledRules();
  const dialect = provider.getDialect();
  const parseBars = provider.getParseAmbiguousBars?.() ?? true;

  const { before: extraBefore, key } = splitLastCodePoint(text);
  const helpers = compiled.helpers ?? DEFAULT_HELPERS;
  const multiCharAnalyzed = shouldPrependSpaceForMultiCharCommit(
    state,
    pos,
    extraBefore,
    key,
    helpers,
    parseBars
  );
  const effectiveExtraBefore = multiCharAnalyzed ? " " + extraBefore : extraBefore;
  const effectivePendingText = multiCharAnalyzed ? " " + text : text;

  if (!options?.skipConfirm) {
    const confirmKey = textCharToConfirmKey(key);
    if (confirmKey && compiled.confirmRulesByKey.has(confirmKey)) {
      const ctxPair = buildSmartInputContextPair(state, pos, "", parseBars, effectiveExtraBefore);
      const confirmMatch = evaluateConfirmKey(
        compiled,
        ctxPair,
        confirmKey,
        dialect,
        provider.onJsError
      );
      if (confirmMatch) {
        return {
          pendingText: effectivePendingText,
          analyzed: ctxPair.analyzed,
          action: {
            ...confirmMatch.action,
            replaceLength: confirmMatch.action.replaceLength + 1,
          },
        };
      }
    }
  }

  const ctxPair = buildSmartInputContextPair(state, pos, key, parseBars, effectiveExtraBefore);
  const autoMatch = evaluateAutoInput(compiled, ctxPair, dialect, provider.onJsError);
  if (autoMatch) {
    return {
      pendingText: effectivePendingText,
      analyzed: ctxPair.analyzed,
      action: autoMatch.action,
    };
  }

  if (multiCharAnalyzed) {
    const relPos = pos - multiCharAnalyzed.region.contentFrom;
    const spaced = applyControlWordSeamSpacing(
      multiCharAnalyzed.tree.source.slice(0, relPos),
      multiCharAnalyzed.tree.source.slice(relPos),
      effectivePendingText,
      { allowLeftSpace: false }
    );
    return {
      pendingText: effectivePendingText,
      analyzed: multiCharAnalyzed,
      action: {
        replaceLength: effectivePendingText.length,
        deleteAfter: 0,
        insert: spaced.insert,
        cursorOffset: spaced.cursorOffset,
      },
    };
  }

  return null;
}
