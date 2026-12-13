import { cursorLineDown, cursorLineUp, isolateHistory, redo, undo } from "@codemirror/commands";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { matchesKeyEventCombo } from "../../input/keybindUtils";
import {
  CaretStop,
  findCaretStopIndex,
  planBracelessScriptUpgrade,
  stepCaretStop,
} from "../../visual/caretModel";
import { MathRegion } from "../mathRegion";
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

function dispatchCursor(view: EditorView, pos: number, assoc: -1 | 1 = 1): void {
  view.dispatch({
    selection: EditorSelection.cursor(pos, assoc),
    scrollIntoView: true,
    userEvent: "select.struct-latex",
  });
}

function dispatchPlainInsert(view: EditorView, pos: number, text: string): void {
  view.dispatch({
    changes: { from: pos, to: pos, insert: text },
    selection: EditorSelection.cursor(pos + text.length, 1),
    scrollIntoView: true,
    userEvent: "input.type",
  });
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
    selection: EditorSelection.cursor(sel.head - 1, 1),
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
}

/**
 * Processes text committed via the visual proxy textarea (typing, IME commit, or paste),
 * preserving the plugin's trigger -> delete -> smartInput priority pipeline and atomic
 * brace-less script (`x_2` -> `x_{23}`) upgrades.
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

  const relPos = sel.head - active.region.contentFrom;
  const stopIdx = findCaretStopIndex(active.stops, relPos, sel.assoc);
  const stop = stopIdx >= 0 ? active.stops[stopIdx] : undefined;

  if (isPaste || text.length > 2) {
    if (stop?.virtualScript) {
      const edit = planBracelessScriptUpgrade(active.source, stop, text);
      if (edit) {
        view.dispatch({
          changes: {
            from: active.region.contentFrom + edit.from,
            to: active.region.contentFrom + edit.to,
            insert: edit.insert,
          },
          selection: EditorSelection.cursor(active.region.contentFrom + edit.anchor, 1),
          scrollIntoView: true,
          annotations: [isolateHistory.of("full")],
          userEvent: isPaste ? "input.paste" : "input.type",
        });
        return;
      }
    }
    dispatchPlainInsert(view, sel.head, text);
    return;
  }

  // 1. Four-way jump input triggers
  for (const jumpOpt of config.smartJumps) {
    if (tryExecuteSmartJumpTrigger(view, sel.head, text, jumpOpt)) return;
  }

  // 2. Delete input triggers
  if (tryExecuteSmartBackspaceTrigger(view, sel.head, text, config.smartBackspace)) return;

  // 3. Brace-less script virtual slot upgrade (`x_2` -> `x_{23}`)
  if (stop?.virtualScript) {
    const edit = planBracelessScriptUpgrade(active.source, stop, text);
    if (edit) {
      view.dispatch({
        changes: {
          from: active.region.contentFrom + edit.from,
          to: active.region.contentFrom + edit.to,
          insert: edit.insert,
        },
        selection: EditorSelection.cursor(active.region.contentFrom + edit.anchor, 1),
        scrollIntoView: true,
        annotations: [isolateHistory.of("full")],
        userEvent: "struct-latex.input",
      });
      return;
    }
  }

  // 4. Smart input auto rules (including `$` -> `$$`, `/`, `;a`, `js-cmd-space`)
  if (tryExecuteSmartInputAuto(view, sel.head, text, config.smartInput)) return;

  // 5. Fallback plain character insertion
  dispatchPlainInsert(view, sel.head, text);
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
        dispatchCursor(view, target, 1);
      } else {
        const target = endLine.number < doc.lines ? doc.line(endLine.number + 1).from : doc.length;
        dispatchCursor(view, target, 1);
      }
      returnFocus();
      return;
    }
  }
  const target = dir === -1 ? region.blockFrom : region.blockTo;
  dispatchCursor(view, target, dir);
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
      dispatchCursor(view, target, 1);
    } else {
      const endLine = doc.lineAt(region.blockTo);
      const target = endLine.number < doc.lines ? doc.line(endLine.number + 1).from : doc.length;
      dispatchCursor(view, target, 1);
    }
    returnFocus();
    return;
  }

  dispatchCursor(view, dir === -1 ? region.blockFrom : region.blockTo, dir);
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
  dispatchCursor(view, region.contentFrom + target.offset, target.assoc);
}

/**
 * Handles keyboard events originating from the visual proxy textarea.
 * Routes navigation, undo/redo, Enter, Backspace, Delete, jump keybinds, and smartInput hotkeys.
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
  const curIdx = findCaretStopIndex(active.stops, relPos, sel.assoc);
  const curStop = curIdx >= 0 ? active.stops[curIdx] : undefined;
  const parseBars = config.getParseAmbiguousBars();

  // 1. Four-way Smart Jump keybinds (Tab, Shift+Tab, custom)
  for (const jumpOpt of config.smartJumps) {
    if (!(jumpOpt.isEnabled?.() ?? true)) continue;
    const keybind = jumpOpt.getKeybind?.() ?? jumpOpt.defaultKeybind ?? "Tab";
    if (!matchesKeyEventCombo(event, keybind, jumpOpt.defaultKeybind ?? "Tab", isMac)) continue;

    event.preventDefault();
    event.stopPropagation();
    const mode = jumpOpt.mode ?? "rightSingle";
    if (curStop?.virtualScript && curStop.assoc === -1 && (mode === "rightSingle" || mode === "rightMulti")) {
      const next = active.stops[curIdx + 1];
      if (next) {
        dispatchCursor(view, active.region.contentFrom + next.offset, next.assoc);
        return;
      }
    }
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
    const next = stepCaretStop(active.stops, relPos, sel.assoc, dir);
    if (next) {
      dispatchCursor(view, active.region.contentFrom + next.offset, next.assoc);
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
      dispatchCursor(view, active.region.contentFrom + target.offset, target.assoc);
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
    const insert = active.region.isBlock ? "\\\\\n" : "\\\\";
    dispatchPlainInsert(view, sel.head, insert);
    return;
  }

  if (event.key === "Backspace") {
    event.preventDefault();
    event.stopPropagation();
    if (sel.head > 0) {
      view.dispatch({
        changes: { from: sel.head - 1, to: sel.head, insert: "" },
        selection: EditorSelection.cursor(sel.head - 1, 1),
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
        selection: EditorSelection.cursor(sel.head, 1),
        scrollIntoView: true,
        userEvent: "delete.forward",
      });
    }
  }
}
