import { isolateHistory } from "@codemirror/commands";
import { EditorState, Extension, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { buildRuleContext } from "../input/contextBuilder";
import { expandPlatformComboVariants, keyboardEventToCombo } from "../input/keybindUtils";
import { CompiledRuleSet } from "../input/ruleCompiler";
import { evaluateAutoInput, evaluateConfirmKey, evaluateHotkey } from "../input/ruleEngine";
import { InputRule, OutputDialect, ResolvedRuleAction } from "../input/types";
import {
  flattenMultilineInsertForBlockquote,
  getLineBlockquoteInfo,
  isPosInBlockquote,
} from "./blockquoteContext";
import { getAnalyzedMathBlock, isInCodeOrFrontmatter } from "./mathRegion";

const CHORD_TIMEOUT_MS = 1200;

export interface SmartInputProvider {
  isEnabled: () => boolean;
  getCompiledRules: () => CompiledRuleSet;
  getDialect: () => OutputDialect;
  getParseAmbiguousBars?: () => boolean;
  isMac?: boolean;
  onJsError?: (rule: InputRule, message: string) => void;
}

interface PendingChord {
  prefix: string;
  expiresAt: number;
}

function buildContextPair(state: EditorState, pos: number, key: string, parseAmbiguousBars: boolean) {
  const inCode = isInCodeOrFrontmatter(state, pos);
  const analyzed = inCode ? null : getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  const line = state.doc.lineAt(pos);
  const lineBefore = state.doc.sliceString(line.from, pos);
  const lineAfter = state.doc.sliceString(pos, line.to);

  const mathCtx = analyzed
    ? buildRuleContext({
        key,
        before: analyzed.tree.source.slice(0, pos - analyzed.region.contentFrom),
        after: analyzed.tree.source.slice(pos - analyzed.region.contentFrom),
        inMath: true,
        inBlockMath: analyzed.region.isBlock,
        inCode: false,
        tree: analyzed.tree,
        relPos: pos - analyzed.region.contentFrom,
      })
    : null;

  const lineCtx = buildRuleContext({
    key,
    before: lineBefore,
    after: lineAfter,
    inMath: Boolean(analyzed),
    inBlockMath: analyzed?.region.isBlock ?? false,
    inCode,
    tree: analyzed?.tree ?? null,
    relPos: analyzed ? pos - analyzed.region.contentFrom : 0,
  });

  return { math: mathCtx, line: lineCtx };
}

function dispatchInputAction(
  view: EditorView,
  pos: number,
  pendingKeyLength: number,
  action: ResolvedRuleAction
): void {
  const docDeleteBefore = Math.max(0, action.replaceLength - pendingKeyLength);
  const from = Math.max(0, pos - docDeleteBefore);
  const to = Math.min(view.state.doc.length, pos + action.deleteAfter);
  const fromLine = view.state.doc.lineAt(from);
  const quotePrefixLen = getLineBlockquoteInfo(fromLine.text).prefixLen;
  const inBlockquoteContent =
    (quotePrefixLen > 0 && from >= fromLine.from + quotePrefixLen) ||
    (quotePrefixLen === 0 && isPosInBlockquote(view.state, from));
  const effective = inBlockquoteContent
    ? flattenMultilineInsertForBlockquote(action.insert, action.cursorOffset)
    : { insert: action.insert, cursorOffset: action.cursorOffset };
  const anchor = from + effective.cursorOffset;

  view.dispatch({
    changes: { from, to, insert: effective.insert },
    selection: { anchor },
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: "struct-latex.input",
  });
}

const sharedPendingChords = new WeakMap<EditorView, PendingChord>();

/**
 * Evaluates auto-trigger smart input rules at `pos` for incoming `text` and dispatches
 * the matched atomic rewrite. Shared by CM6 `inputHandler` and visual math input proxy.
 */
export function tryExecuteSmartInputAuto(
  view: EditorView,
  pos: number,
  text: string,
  provider: SmartInputProvider
): boolean {
  if (!provider.isEnabled()) return false;
  const { state } = view;
  if (state.readOnly || view.composing) return false;
  if (state.selection.ranges.length > 1) return false;
  if (text.length === 0 || text.length > 2) return false;

  const ctxPair = buildContextPair(state, pos, text, provider.getParseAmbiguousBars?.() ?? true);
  const match = evaluateAutoInput(
    provider.getCompiledRules(),
    ctxPair,
    provider.getDialect(),
    provider.onJsError
  );
  if (!match) return false;

  dispatchInputAction(view, pos, text.length, match.action);
  return true;
}

/**
 * Evaluates hotkey, confirm-key, and chord smart input rules for `event`.
 * Shared by CM6 `domEventHandlers` and visual math input proxy.
 */
export function tryExecuteSmartInputKeydown(
  event: KeyboardEvent,
  view: EditorView,
  provider: SmartInputProvider
): boolean {
  if (!provider.isEnabled()) return false;
  const { state } = view;
  if (state.readOnly || view.composing || event.isComposing) return false;
  if (state.selection.ranges.length > 1) return false;

  const sel = state.selection.main;
  if (!sel.empty) return false;

  const combo = keyboardEventToCombo(event, provider.isMac);
  if (!combo) return false;
  const comboVariants = expandPlatformComboVariants(combo, provider.isMac);

  const compiled = provider.getCompiledRules();
  const dialect = provider.getDialect();
  const now = Date.now();
  const pending = sharedPendingChords.get(view);

  if (pending) {
    sharedPendingChords.delete(view);
    if (combo === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    if (now <= pending.expiresAt) {
      const prefixVariants = expandPlatformComboVariants(pending.prefix, provider.isMac);
      const ctxPair = buildContextPair(
        state,
        sel.head,
        "",
        provider.getParseAmbiguousBars?.() ?? true
      );
      for (const prefix of prefixVariants) {
        for (const step of comboVariants) {
          const chordMatch = evaluateHotkey(
            compiled,
            ctxPair,
            `${prefix} ${step}`,
            dialect,
            provider.onJsError
          );
          if (chordMatch) {
            event.preventDefault();
            event.stopPropagation();
            dispatchInputAction(view, sel.head, 0, chordMatch.action);
            return true;
          }
        }
      }
    }
  }

  const singleHotkeyKeys = comboVariants.filter((c) => compiled.hotkeyRules.has(c));
  const confirmKeys = comboVariants.filter((c) => compiled.confirmRulesByKey.has(c));
  const isChordPrefix = comboVariants.some((c) => compiled.chordPrefixes.has(c));

  if (singleHotkeyKeys.length === 0 && confirmKeys.length === 0 && !isChordPrefix) {
    return false;
  }

  const ctxPair = buildContextPair(
    state,
    sel.head,
    "",
    provider.getParseAmbiguousBars?.() ?? true
  );

  for (const key of singleHotkeyKeys) {
    const hotkeyMatch = evaluateHotkey(compiled, ctxPair, key, dialect, provider.onJsError);
    if (hotkeyMatch) {
      event.preventDefault();
      event.stopPropagation();
      dispatchInputAction(view, sel.head, 0, hotkeyMatch.action);
      return true;
    }
  }

  for (const key of confirmKeys) {
    const confirmMatch = evaluateConfirmKey(compiled, ctxPair, key, dialect, provider.onJsError);
    if (confirmMatch) {
      event.preventDefault();
      event.stopPropagation();
      dispatchInputAction(view, sel.head, 0, confirmMatch.action);
      return true;
    }
  }

  if (isChordPrefix) {
    sharedPendingChords.set(view, { prefix: combo, expiresAt: now + CHORD_TIMEOUT_MS });
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return false;
}

export function createSmartInputExtension(provider: SmartInputProvider): Extension {
  const autoInputHandler = Prec.highest(
    EditorView.inputHandler.of((view, from, to, text) => {
      if (from !== to) return false;
      return tryExecuteSmartInputAuto(view, from, text, provider);
    })
  );

  const keydownHandler = Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        return tryExecuteSmartInputKeydown(event, view, provider);
      },
    })
  );

  return [autoInputHandler, keydownHandler];
}
