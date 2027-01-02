import { isolateHistory } from "@codemirror/commands";
import { EditorState, Extension, Prec, Text } from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import {
  buildRuleContext,
  DEFAULT_HELPERS,
  isTypingEnvName,
  splitLastCodePoint,
} from "../input/contextBuilder";
import {
  expandPlatformComboVariants,
  hasModifierInCombo,
  keyboardEventToCombo,
  textCharToConfirmKey,
} from "../input/keybindUtils";
import { CompiledRuleSet } from "../input/ruleCompiler";
import {
  evaluateAutoInput,
  evaluateConfirmKey,
  evaluateHotkey,
  hasEligibleChordPrefix,
} from "../input/ruleEngine";
import { InputRule, InputRuleHelpers, OutputDialect, ResolvedRuleAction } from "../input/types";
import { buildMathTree } from "../parser/builder";
import {
  applyControlWordSeamSpacing,
  extractLeadingAsciiLetters,
  isEndingInMathComment,
  isPosInNonMathScope,
} from "../parser/lexicalSeam";
import { extractTrailingControlWord } from "../parser/tokenizer";
import {
  adaptTopLevelBlockMathInsert,
  isPosInMarkdownListItem,
} from "./blockMathContainer";
import {
  flattenMultilineInsert,
  getLineBlockquoteInfo,
  isPosInBlockquote,
  isPosInMarkdownTable,
} from "./blockquoteContext";
import { isImeComposingEvent } from "./editorRefresh";
import { AnalyzedMathBlock, getAnalyzedMathBlock, isExcludedMarkdownRegion } from "./mathRegion";
import { extractComposeCommit, isComposeStateStillValid } from "./mathTriggerRunner";
import { buildTabstopEntries, setTabstopsEffect } from "./tabstopField";
import { isVimCommandModeView } from "./vimMode";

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
  doc: Text;
  head: number;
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

interface ResolvedTextMatch {
  pendingText: string;
  action: ResolvedRuleAction;
  analyzed: AnalyzedMathBlock | null;
}

function buildContextPair(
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
 * Returns true when `[from, to]` stays strictly inside a single-line constrained container:
 * inline `$...$` math content, a Markdown blockquote/callout, a Markdown table row,
 * or a Markdown list item. Delimiter-spanning upgrades (e.g. `$|$` -> `$$\n\n$$`) cross
 * `contentFrom`/`contentTo` and remain unaffected on top-level prose lines.
 */
export function mustStaySingleLine(
  state: EditorState,
  from: number,
  to: number,
  analyzed: AnalyzedMathBlock | null
): boolean {
  if (
    analyzed &&
    !analyzed.region.isBlock &&
    from >= analyzed.region.contentFrom &&
    to <= analyzed.region.contentTo
  ) {
    return true;
  }

  const fromLine = state.doc.lineAt(from);
  const quotePrefixLen = getLineBlockquoteInfo(fromLine.text).prefixLen;
  if (
    (quotePrefixLen > 0 && from >= fromLine.from + quotePrefixLen) ||
    (quotePrefixLen === 0 && isPosInBlockquote(state, from))
  ) {
    return true;
  }

  if (isPosInMarkdownTable(state, from)) return true;
  return isPosInMarkdownListItem(state, from);
}

function computeSmartInputEdit(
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

  if (mustStaySingleLine(baseState, from, baseTo, analyzed)) {
    const flattened = flattenMultilineInsert(rawInsert, rawCursor, rawNext);
    const anchor = from + flattened.cursorOffset;
    const nextAnchors = flattened.extraOffsets?.map((offset) => from + offset);
    return nextAnchors && nextAnchors.length > 0
      ? {
          from,
          to,
          insert: flattened.insert,
          anchor,
          tabstopScopeFrom: from,
          tabstopScopeTo: from + flattened.insert.length,
          nextAnchors,
        }
      : {
          from,
          to,
          insert: flattened.insert,
          anchor,
        };
  }

  const adapted = adaptTopLevelBlockMathInsert(
    baseState,
    from,
    baseTo,
    to,
    rawInsert,
    rawCursor,
    rawNext
  );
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

function dispatchSmartInputEdit(view: EditorView, edit: SmartInputEdit): void {
  const stops = edit.nextAnchors ? buildTabstopEntries(edit.anchor, edit.nextAnchors) : [];
  const tabstopEffect =
    stops.length > 0 &&
    edit.tabstopScopeFrom !== undefined &&
    edit.tabstopScopeTo !== undefined &&
    edit.tabstopScopeTo > edit.tabstopScopeFrom
      ? setTabstopsEffect.of({
          scopeFrom: edit.tabstopScopeFrom,
          scopeTo: edit.tabstopScopeTo,
          stops,
        })
      : undefined;

  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: { anchor: edit.anchor },
    ...(tabstopEffect ? { effects: tabstopEffect } : {}),
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: "struct-latex.input",
  });
}

interface SuppressedConfirmState {
  doc: Text;
  head: number;
}

const sharedPendingChords = new WeakMap<EditorView, PendingChord>();
const suppressedConfirmByView = new WeakMap<EditorView, SuppressedConfirmState>();

export function clearPendingChord(view: EditorView): void {
  sharedPendingChords.delete(view);
  suppressedConfirmByView.delete(view);
}

function recordSuppressedConfirm(view: EditorView, doc: Text, head: number): void {
  const token: SuppressedConfirmState = { doc, head };
  suppressedConfirmByView.set(view, token);
  queueMicrotask(() => {
    if (suppressedConfirmByView.get(view) === token) {
      suppressedConfirmByView.delete(view);
    }
  });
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
      const ctxPair = buildContextPair(state, pos, "", parseBars, effectiveExtraBefore);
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

  const ctxPair = buildContextPair(state, pos, key, parseBars, effectiveExtraBefore);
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

/**
 * Evaluates incoming text against confirm-key and auto-trigger smart input rules at `pos`
 * and dispatches the matched atomic rewrite. Shared by CM6 `inputHandler` and visual math proxy.
 */
export function tryExecuteSmartInputText(
  view: EditorView,
  pos: number,
  text: string,
  provider: SmartInputProvider
): boolean {
  if (view.composing || !view.state.selection.main.empty) return false;
  const suppressed = suppressedConfirmByView.get(view);
  let skipConfirm = false;
  if (suppressed) {
    suppressedConfirmByView.delete(view);
    skipConfirm = suppressed.doc === view.state.doc && suppressed.head === pos;
  }
  const resolved = resolveSmartInputText(view.state, pos, text, provider, { skipConfirm });
  if (!resolved) return false;

  const edit = computeSmartInputEdit(
    view.state,
    pos,
    resolved.pendingText,
    resolved.action,
    resolved.analyzed
  );
  dispatchSmartInputEdit(view, edit);
  return true;
}

/**
 * Evaluates hotkey, confirm-key, and chord smart input rules for `event`.
 * Shared by CM6 `domEventHandlers` and visual math keyboard controller.
 */
export function tryExecuteSmartInputKeydown(
  event: KeyboardEvent,
  view: EditorView,
  provider: SmartInputProvider
): boolean {
  const { state } = view;
  const sel = state.selection.main;
  suppressedConfirmByView.delete(view);
  if (
    !provider.isEnabled() ||
    state.readOnly ||
    isImeComposingEvent(event, view) ||
    isVimCommandModeView(view) ||
    state.selection.ranges.length > 1 ||
    !sel.empty
  ) {
    sharedPendingChords.delete(view);
    return false;
  }

  const combo = keyboardEventToCombo(event, provider.isMac);
  if (!combo) return false;
  const comboVariants = expandPlatformComboVariants(combo, provider.isMac);

  const passThrough = (): false => {
    if (hasModifierInCombo(combo)) {
      recordSuppressedConfirm(view, state.doc, sel.head);
    }
    return false;
  };

  const compiled = provider.getCompiledRules();
  const dialect = provider.getDialect();
  const parseBars = provider.getParseAmbiguousBars?.() ?? true;
  const now = Date.now();
  const pending = sharedPendingChords.get(view);

  if (pending) {
    sharedPendingChords.delete(view);
    if (now <= pending.expiresAt && pending.doc === state.doc && pending.head === sel.head) {
      if (combo === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
      const prefixVariants = expandPlatformComboVariants(pending.prefix, provider.isMac);
      const ctxPair = buildContextPair(state, sel.head, "", parseBars);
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
            dispatchSmartInputEdit(
              view,
              computeSmartInputEdit(state, sel.head, "", chordMatch.action, ctxPair.analyzed)
            );
            return true;
          }
        }
      }
    }
  }

  const singleHotkeyKeys = comboVariants.filter((c) => compiled.hotkeyRules.has(c));
  const confirmKeys = comboVariants.filter((c) => compiled.confirmRulesByKey.has(c));
  const chordPrefixKeys = comboVariants.filter((c) => compiled.chordPrefixes.has(c));

  if (singleHotkeyKeys.length === 0 && confirmKeys.length === 0 && chordPrefixKeys.length === 0) {
    return passThrough();
  }

  const ctxPair = buildContextPair(state, sel.head, "", parseBars);

  for (const key of singleHotkeyKeys) {
    const hotkeyMatch = evaluateHotkey(compiled, ctxPair, key, dialect, provider.onJsError);
    if (hotkeyMatch) {
      event.preventDefault();
      event.stopPropagation();
      dispatchSmartInputEdit(
        view,
        computeSmartInputEdit(state, sel.head, "", hotkeyMatch.action, ctxPair.analyzed)
      );
      return true;
    }
  }

  for (const key of confirmKeys) {
    const confirmMatch = evaluateConfirmKey(compiled, ctxPair, key, dialect, provider.onJsError);
    if (confirmMatch) {
      event.preventDefault();
      event.stopPropagation();
      dispatchSmartInputEdit(
        view,
        computeSmartInputEdit(state, sel.head, "", confirmMatch.action, ctxPair.analyzed)
      );
      return true;
    }
  }

  if (chordPrefixKeys.some((key) => hasEligibleChordPrefix(compiled, ctxPair, key))) {
    sharedPendingChords.set(view, {
      prefix: combo,
      expiresAt: now + CHORD_TIMEOUT_MS,
      doc: state.doc,
      head: sel.head,
    });
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return passThrough();
}

function handleComposeCommitUpdate(update: ViewUpdate, provider: SmartInputProvider): void {
  if (!provider.isEnabled() || isVimCommandModeView(update.view)) return;
  const commit = extractComposeCommit(update);
  if (!commit) return;

  const resolved = resolveSmartInputText(
    commit.preCommitState,
    commit.insertFrom,
    commit.inserted,
    provider
  );
  if (!resolved) return;

  const expectedState = update.state;
  const edit = computeSmartInputEdit(
    commit.preCommitState,
    commit.insertFrom,
    resolved.pendingText,
    resolved.action,
    resolved.analyzed,
    commit.inserted.length,
    expectedState.doc.length
  );

  queueMicrotask(() => {
    if (!isComposeStateStillValid(update.view.state, expectedState)) return;
    dispatchSmartInputEdit(update.view, edit);
  });
}

export function createSmartInputKeydownExtension(provider: SmartInputProvider): Extension {
  const domHandlers = Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        return tryExecuteSmartInputKeydown(event, view, provider);
      },
      blur(_event, view) {
        clearPendingChord(view);
      },
    })
  );

  const cleanupListener = EditorView.updateListener.of((update) => {
    if (
      update.docChanged ||
      update.selectionSet ||
      (update.focusChanged && !update.view.hasFocus)
    ) {
      clearPendingChord(update.view);
    }
  });

  return [domHandlers, cleanupListener];
}

export function createSmartInputTextExtension(provider: SmartInputProvider): Extension {
  const inputExt = Prec.highest(
    EditorView.inputHandler.of((view, from, to, text) => {
      if (from !== to || isVimCommandModeView(view)) return false;
      return tryExecuteSmartInputText(view, from, text, provider);
    })
  );

  const composeFallbackExt = EditorView.updateListener.of((update) => {
    handleComposeCommitUpdate(update, provider);
  });

  return [inputExt, composeFallbackExt];
}

export function createSmartInputExtension(provider: SmartInputProvider): Extension {
  return [createSmartInputKeydownExtension(provider), createSmartInputTextExtension(provider)];
}
