import { cursorLineDown, cursorLineUp, redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { matchesKeyEventCombo } from "../../input/keybindUtils";
import { resolveStructuralJump } from "../../parser/jumpResolver";
import {
  isPosInTextOrRawSlot,
  normalizeBracelessScriptsInText,
} from "../../visual/bracelessNormalizer";
import { CaretStop, findCaretStopIndex } from "../../visual/caretModel";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import {
  executeSmartBackspace,
  SmartBackspaceOptions,
  tryExecuteSmartBackspaceTrigger,
} from "../smartBackspace";
import {
  SmartInputProvider,
  tryExecuteSmartInputAuto,
  tryExecuteSmartInputKeydown,
} from "../smartInput";
import {
  executeSmartJump,
  SmartJumpOptions,
  tryExecuteSmartJumpTrigger,
} from "../smartJump";
import { findVerticalCaretStop, MeasuredGeometry } from "./geometryMap";

export interface VisualActiveContext {
  region: MathRegion;
  source: string;
  stops: readonly CaretStop[];
}

export interface VisualBridgeConfig {
  getParseAmbiguousBars: () => boolean;
  isMac?: boolean;
  smartInput: SmartInputProvider;
  smartJumps: readonly SmartJumpOptions[];
  smartBackspace: SmartBackspaceOptions;
}

export const PROXY_SENTINEL = "\u200B";

export type ProxyActionKind = "backspace" | "enter";

export type ProxyBeforeInputDecision =
  | { kind: "none" }
  | { kind: "handle"; action: ProxyActionKind; suppressInput: ProxyActionKind };

export type ProxyInputDecision =
  | { kind: "ignore" }
  | { kind: "backspace" }
  | { kind: "enter" }
  | { kind: "text"; text: string };

export function resetProxyTextarea(textarea: HTMLTextAreaElement): void {
  textarea.value = PROXY_SENTINEL;
  try {
    textarea.setSelectionRange(1, 1);
  } catch {
    // Ignore selection range errors when detached
  }
}

export function stripProxySentinel(raw: string): string {
  return raw.replace(/\u200B/g, "");
}

/**
 * Decides whether a proxy `beforeinput` event should be handled immediately.
 * Only cancelable events are handled here; non-cancelable events (common on Android IME)
 * defer to the ensuing `input` event to prevent double-backspace / double-enter.
 */
export function classifyProxyBeforeInput(
  inputType: string,
  cancelable: boolean,
  composing: boolean
): ProxyBeforeInputDecision {
  if (composing || !cancelable) return { kind: "none" };
  if (inputType === "deleteContentBackward") {
    return { kind: "handle", action: "backspace", suppressInput: "backspace" };
  }
  if (inputType === "insertLineBreak" || inputType === "insertParagraph") {
    return { kind: "handle", action: "enter", suppressInput: "enter" };
  }
  return { kind: "none" };
}

/**
 * Classifies a proxy `input` event after sentinel stripping, deduplicating against
 * any action already executed during the corresponding `beforeinput` event.
 */
export function classifyProxyInput(
  rawValue: string,
  inputType: string,
  composing: boolean,
  suppressedKind: ProxyActionKind | null
): ProxyInputDecision {
  if (composing) return { kind: "ignore" };

  if (rawValue.length === 0 || inputType === "deleteContentBackward") {
    return suppressedKind === "backspace" ? { kind: "ignore" } : { kind: "backspace" };
  }

  const text = stripProxySentinel(rawValue);
  if (
    inputType === "insertLineBreak" ||
    inputType === "insertParagraph" ||
    text === "\n" ||
    text === "\r\n" ||
    text === "\r"
  ) {
    return suppressedKind === "enter" ? { kind: "ignore" } : { kind: "enter" };
  }

  return text ? { kind: "text", text } : { kind: "ignore" };
}

function dispatchCursor(view: EditorView, pos: number): void {
  view.dispatch({
    selection: { anchor: pos },
    scrollIntoView: true,
    userEvent: "select.struct-latex",
  });
}

function dispatchPlainInsert(
  view: EditorView,
  pos: number,
  text: string,
  userEvent = "input.type"
): void {
  view.dispatch({
    changes: { from: pos, to: pos, insert: text },
    selection: { anchor: pos + text.length },
    scrollIntoView: true,
    userEvent,
  });
}

export function executeVisualEnter(view: EditorView, active: VisualActiveContext): void {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return;
  const sel = state.selection.main;
  if (!sel.empty) return;
  const insert = active.region.isBlock ? "\\\\\n" : "\\\\";
  dispatchPlainInsert(view, sel.head, insert);
}

export function executeVisualBackspace(view: EditorView, config: VisualBridgeConfig): void {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return;
  const sel = state.selection.main;
  if (!sel.empty) return;

  const parseBars = config.getParseAmbiguousBars();
  if (config.smartBackspace.isEnabled?.() ?? true) {
    if (executeSmartBackspace(view, parseBars)) return;
  }

  if (sel.head <= 0) return;
  view.dispatch({
    changes: { from: sel.head - 1, to: sel.head, insert: "" },
    selection: { anchor: sel.head - 1 },
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
}

/**
 * Processes text committed via the visual proxy textarea (typing, IME commit, or paste),
 * preserving the plugin's trigger -> delete -> smartInput priority pipeline and normalizing
 * pasted brace-less scripts inline so undo stays atomic.
 */
export function handleVisualTextInput(
  view: EditorView,
  text: string,
  active: VisualActiveContext,
  config: VisualBridgeConfig,
  isPaste = false
): void {
  if (!text) return;
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return;
  const sel = state.selection.main;
  if (!sel.empty) return;

  if (isPaste || text.length > 2) {
    const parseBars = config.getParseAmbiguousBars();
    const relPos = sel.head - active.region.contentFrom;
    const inTextOrRaw =
      active.region.contentFrom < active.region.contentTo &&
      isPosInTextOrRawSlot(
        analyzeMathRegion(state, active.region, { parseAmbiguousBars: parseBars }).tree,
        relPos
      );
    const insertText = inTextOrRaw ? text : normalizeBracelessScriptsInText(text, parseBars);
    dispatchPlainInsert(view, sel.head, insertText, isPaste ? "input.paste" : "input.type");
    return;
  }

  // 1. Four-way jump input triggers
  for (const jumpOpt of config.smartJumps) {
    if (tryExecuteSmartJumpTrigger(view, sel.head, text, jumpOpt)) return;
  }

  // 2. Delete input triggers
  if (tryExecuteSmartBackspaceTrigger(view, sel.head, text, config.smartBackspace)) return;

  // 3. Smart input auto rules (including `$` -> `$$`, `/`, `;a`, `js-cmd-space`)
  if (tryExecuteSmartInputAuto(view, sel.head, text, config.smartInput)) return;

  // 4. Fallback plain character insertion
  dispatchPlainInsert(view, sel.head, text);
}

function resolveVisualHorizontalStep(
  state: EditorState,
  region: MathRegion,
  relPos: number,
  parseAmbiguousBars: boolean,
  dir: -1 | 1
): number | null {
  if (region.contentFrom === region.contentTo) return null;
  const analyzed = analyzeMathRegion(state, region, { parseAmbiguousBars });
  return resolveStructuralJump(
    analyzed.tree,
    relPos,
    analyzed.jumpSegments,
    dir === -1 ? "leftSingle" : "rightSingle"
  );
}

function exitMathHorizontally(
  view: EditorView,
  region: MathRegion,
  dir: -1 | 1,
  returnFocus: () => void
): void {
  const { doc } = view.state;
  if (region.isBlock) {
    const startLine = doc.lineAt(region.blockFrom);
    const endLine = doc.lineAt(region.blockTo);
    if (region.blockFrom === startLine.from && region.blockTo === endLine.to) {
      if (dir === -1) {
        const target = startLine.number > 1 ? doc.line(startLine.number - 1).to : 0;
        dispatchCursor(view, target);
      } else {
        const target = endLine.number < doc.lines ? doc.line(endLine.number + 1).from : doc.length;
        dispatchCursor(view, target);
      }
      returnFocus();
      return;
    }
  }
  const target = dir === -1 ? region.blockFrom : region.blockTo;
  dispatchCursor(view, target);
  returnFocus();
}

function exitMathVertically(
  view: EditorView,
  region: MathRegion,
  dir: -1 | 1,
  returnFocus: () => void
): void {
  const { doc } = view.state;
  if (region.isBlock) {
    if (dir === -1) {
      const startLine = doc.lineAt(region.blockFrom);
      const target = startLine.number > 1 ? doc.line(startLine.number - 1).to : 0;
      dispatchCursor(view, target);
    } else {
      const endLine = doc.lineAt(region.blockTo);
      const target = endLine.number < doc.lines ? doc.line(endLine.number + 1).from : doc.length;
      dispatchCursor(view, target);
    }
    returnFocus();
    return;
  }

  dispatchCursor(view, dir === -1 ? region.blockFrom : region.blockTo);
  returnFocus();
  if (dir === -1) cursorLineUp(view);
  else cursorLineDown(view);
}

function handleHomeEnd(
  view: EditorView,
  active: VisualActiveContext,
  curIdx: number,
  isEnd: boolean
): void {
  const { stops, region } = active;
  if (stops.length === 0 || curIdx < 0) return;

  const slotKey = stops[curIdx].slotKey;
  let slotEdge = curIdx;
  if (isEnd) {
    for (let i = curIdx; i < stops.length; i++) {
      if (stops[i].slotKey === slotKey) slotEdge = i;
    }
  } else {
    for (let i = curIdx; i >= 0; i--) {
      if (stops[i].slotKey === slotKey) slotEdge = i;
    }
  }

  const targetIdx = slotEdge !== curIdx ? slotEdge : isEnd ? stops.length - 1 : 0;
  const target = stops[targetIdx];
  dispatchCursor(view, region.contentFrom + target.offset);
}

/**
 * Handles keyboard events originating from the visual proxy textarea.
 * Routes navigation (reusing structural single-entity jumps for Left/Right),
 * undo/redo, Enter, Backspace, Delete, jump keybinds, and smartInput hotkeys.
 */
export function handleVisualKeydown(
  event: KeyboardEvent,
  view: EditorView,
  active: VisualActiveContext,
  geom: MeasuredGeometry | null,
  config: VisualBridgeConfig,
  returnFocus: () => void
): void {
  if (event.isComposing || event.key === "Process") return;
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return;
  const sel = state.selection.main;
  if (!sel.empty) return;

  const isMac = Boolean(config.isMac);
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const keyLower = event.key.toLowerCase();

  // Undo / Redo forwarded to CM6 history instead of the proxy textarea
  if (mod && !event.altKey && keyLower === "z") {
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) redo(view);
    else undo(view);
    return;
  }
  if (!isMac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && keyLower === "y") {
    event.preventDefault();
    event.stopPropagation();
    redo(view);
    return;
  }

  const relPos = sel.head - active.region.contentFrom;
  const curIdx = findCaretStopIndex(active.stops, relPos);
  const parseBars = config.getParseAmbiguousBars();

  // 1. Four-way Smart Jump keybinds (Tab, Shift+Tab, custom)
  for (const jumpOpt of config.smartJumps) {
    if (!(jumpOpt.isEnabled?.() ?? true)) continue;
    const keybind = jumpOpt.getKeybind?.() ?? jumpOpt.defaultKeybind ?? "Tab";
    if (!matchesKeyEventCombo(event, keybind, jumpOpt.defaultKeybind ?? "Tab", isMac)) continue;

    event.preventDefault();
    event.stopPropagation();
    const mode = jumpOpt.mode ?? "rightSingle";
    executeSmartJump(view, parseBars, mode);
    const afterHead = view.state.selection.main.head;
    if (afterHead < active.region.contentFrom || afterHead > active.region.contentTo) {
      returnFocus();
    }
    return;
  }

  // 2. Smart Backspace keybind
  if (config.smartBackspace.isEnabled?.() ?? true) {
    const bsKeybind = config.smartBackspace.getKeybind?.() ?? "Backspace";
    if (matchesKeyEventCombo(event, bsKeybind, "Backspace", isMac)) {
      event.preventDefault();
      event.stopPropagation();
      executeVisualBackspace(view, config);
      return;
    }
  }

  // 3. Smart Input hotkeys, confirm keys, and chords
  if (tryExecuteSmartInputKeydown(event, view, config.smartInput)) {
    return;
  }

  // 4. Plain navigation & editing keys (unmodified)
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;

  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    event.stopPropagation();
    const dir: -1 | 1 = event.key === "ArrowLeft" ? -1 : 1;
    const targetRelPos = resolveVisualHorizontalStep(state, active.region, relPos, parseBars, dir);
    if (targetRelPos !== null) {
      dispatchCursor(view, active.region.contentFrom + targetRelPos);
    } else {
      exitMathHorizontally(view, active.region, dir, returnFocus);
    }
    return;
  }

  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault();
    event.stopPropagation();
    const dir: -1 | 1 = event.key === "ArrowUp" ? -1 : 1;
    const targetIdx = geom ? findVerticalCaretStop(active.stops, curIdx, geom, dir) : null;
    if (targetIdx !== null) {
      const target = active.stops[targetIdx];
      dispatchCursor(view, active.region.contentFrom + target.offset);
    } else {
      exitMathVertically(view, active.region, dir, returnFocus);
    }
    return;
  }

  if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    event.stopPropagation();
    handleHomeEnd(view, active, curIdx, event.key === "End");
    return;
  }

  if (event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    executeVisualEnter(view, active);
    return;
  }

  if (event.key === "Backspace") {
    event.preventDefault();
    event.stopPropagation();
    if (sel.head > 0) {
      view.dispatch({
        changes: { from: sel.head - 1, to: sel.head, insert: "" },
        selection: { anchor: sel.head - 1 },
        scrollIntoView: true,
        userEvent: "delete.backward",
      });
    }
    return;
  }

  if (event.key === "Delete") {
    event.preventDefault();
    event.stopPropagation();
    if (sel.head < state.doc.length) {
      view.dispatch({
        changes: { from: sel.head, to: sel.head + 1, insert: "" },
        selection: { anchor: sel.head },
        scrollIntoView: true,
        userEvent: "delete.forward",
      });
    }
  }
}
