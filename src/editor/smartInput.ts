import { isolateHistory } from "@codemirror/commands";
import { Extension, Prec, Text } from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import {
  expandPlatformComboVariants,
  hasModifierInCombo,
  keyboardEventToCombo,
} from "../input/keybindUtils";
import {
  evaluateConfirmKey,
  evaluateHotkey,
  hasEligibleChordPrefix,
} from "../input/ruleEngine";
import { isImeComposingEvent } from "./editorRefresh";
import { extractComposeCommit, isComposeStateStillValid } from "./mathTriggerRunner";
import {
  buildSmartInputContextPair,
  computeSmartInputEdit,
  resolveSmartInputText,
  SmartInputEdit,
  SmartInputProvider,
} from "./smartInputPlanner";
import { buildTabstopEntries, setTabstopsEffect } from "./tabstopField";
import { isVimCommandModeView } from "./vimMode";

export { resolveSmartInputText };
export type { SmartInputEdit, SmartInputProvider };

const CHORD_TIMEOUT_MS = 1200;

interface PendingChord {
  prefix: string;
  expiresAt: number;
  doc: Text;
  head: number;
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
    if (suppressedConfirmByView.get(view) === token) suppressedConfirmByView.delete(view);
  });
}

function dispatchSmartInputEdit(view: EditorView, edit: SmartInputEdit): void {
  const stops = edit.nextAnchors ? buildTabstopEntries(edit.anchor, edit.nextAnchors) : [];
  const tabstopEffect =
    stops.length > 0 &&
    edit.tabstopScopeFrom !== undefined &&
    edit.tabstopScopeTo !== undefined &&
    edit.tabstopScopeTo > edit.tabstopScopeFrom
      ? setTabstopsEffect.of({ scopeFrom: edit.tabstopScopeFrom, scopeTo: edit.tabstopScopeTo, stops })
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

function consumeAndDispatchKeydown(
  event: KeyboardEvent,
  view: EditorView,
  head: number,
  action: Parameters<typeof computeSmartInputEdit>[3],
  analyzed: Parameters<typeof computeSmartInputEdit>[4]
): true {
  event.preventDefault();
  event.stopPropagation();
  dispatchSmartInputEdit(view, computeSmartInputEdit(view.state, head, "", action, analyzed));
  return true;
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

  dispatchSmartInputEdit(
    view,
    computeSmartInputEdit(view.state, pos, resolved.pendingText, resolved.action, resolved.analyzed)
  );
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
    if (hasModifierInCombo(combo)) recordSuppressedConfirm(view, state.doc, sel.head);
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
      const ctxPair = buildSmartInputContextPair(state, sel.head, "", parseBars);
      for (const prefix of prefixVariants) {
        for (const step of comboVariants) {
          const chordMatch = evaluateHotkey(compiled, ctxPair, `${prefix} ${step}`, dialect, provider.onJsError);
          if (chordMatch) {
            return consumeAndDispatchKeydown(event, view, sel.head, chordMatch.action, ctxPair.analyzed);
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

  const ctxPair = buildSmartInputContextPair(state, sel.head, "", parseBars);

  for (const key of singleHotkeyKeys) {
    const hotkeyMatch = evaluateHotkey(compiled, ctxPair, key, dialect, provider.onJsError);
    if (hotkeyMatch) {
      return consumeAndDispatchKeydown(event, view, sel.head, hotkeyMatch.action, ctxPair.analyzed);
    }
  }

  for (const key of confirmKeys) {
    const confirmMatch = evaluateConfirmKey(compiled, ctxPair, key, dialect, provider.onJsError);
    if (confirmMatch) {
      return consumeAndDispatchKeydown(event, view, sel.head, confirmMatch.action, ctxPair.analyzed);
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

  const resolved = resolveSmartInputText(commit.preCommitState, commit.insertFrom, commit.inserted, provider);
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
    if (update.docChanged || update.selectionSet || (update.focusChanged && !update.view.hasFocus)) {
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
