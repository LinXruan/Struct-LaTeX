import { cursorLineDown, cursorLineUp, isolateHistory, redo, selectAll, undo } from "@codemirror/commands";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { matchesKeyEventCombo } from "../../input/keybindUtils";
import {
  isPosInTextOrRawSlot,
  normalizeBracelessScriptsInText,
} from "../../visual/bracelessNormalizer";
import { CaretStop, findCaretStopIndex, resolveVisualJumpTarget } from "../../visual/caretModel";
import {
  resolveShiftHomeEnd,
  resolveVisualSelectAll,
  stepStructuralSelection,
} from "../../visual/selectionCommands";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import {
  extractSelectionLatex,
  resolveSelectionDeleteSpan,
  resolveSelectionReplaceSpan,
} from "../../visual/selectionOps";
import { analyzeMathRegion, findMathRegion, MathRegion } from "../mathRegion";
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
  isMobile?: boolean;
  isSmartJumpTriggerDisabled?: () => boolean;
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

/**
 * Copies `text` to the system clipboard via the standard Clipboard API.
 */
export async function writeClipboardText(text: string): Promise<boolean> {
  if (!text || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads plain text from the system clipboard (used by the mobile action pill and desktop
 * right-click Paste action; `Ctrl/Cmd+V` uses the native DOM `paste` event directly).
 */
export async function readClipboardText(): Promise<string> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.readText) return "";
  try {
    return (await navigator.clipboard.readText()) ?? "";
  } catch {
    return "";
  }
}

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

function dispatchSelection(view: EditorView, anchor: number, head: number): void {
  view.dispatch({
    selection: { anchor, head },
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

function isSelectionInsideRegion(
  state: EditorState,
  region: MathRegion
): { anchor: number; head: number; from: number; to: number } | null {
  if (state.selection.ranges.length !== 1) return null;
  const sel = state.selection.main;
  if (sel.empty) return null;
  if (sel.from < region.contentFrom || sel.to > region.contentTo) return null;
  return {
    anchor: sel.anchor - region.contentFrom,
    head: sel.head - region.contentFrom,
    from: sel.from - region.contentFrom,
    to: sel.to - region.contentFrom,
  };
}

/**
 * Deletes the currently selected range inside `region` atomically (with dangling-separator
 * absorption). Returns true if a non-empty visual selection was deleted.
 */
export function executeVisualDeleteSelection(
  view: EditorView,
  region: MathRegion,
  parseAmbiguousBars: boolean
): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const relSel = isSelectionInsideRegion(state, region);
  if (!relSel) return false;

  const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
  const span = resolveSelectionDeleteSpan(tree, relSel.from, relSel.to) ?? {
    from: relSel.from,
    to: relSel.to,
  };
  const absFrom = region.contentFrom + span.from;
  const absTo = region.contentFrom + span.to;

  view.dispatch({
    changes: { from: absFrom, to: absTo, insert: "" },
    selection: { anchor: absFrom },
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: "delete.struct-latex",
  });
  return true;
}

/**
 * Convenience entry for editor commands (e.g. Mobile Toolbar delete button) when
 * a non-empty selection sits inside an active visual math formula.
 */
export function executeVisualDeleteSelectionIfInsideMath(
  view: EditorView,
  parseAmbiguousBars: boolean
): boolean {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length !== 1) return false;
  const sel = state.selection.main;
  if (sel.empty) return false;
  const region = findMathRegion(state, sel.from);
  if (!region || !region.isClosed || sel.to > region.contentTo) return false;
  return executeVisualDeleteSelection(view, region, parseAmbiguousBars);
}

function replaceVisualSelection(
  view: EditorView,
  region: MathRegion,
  text: string,
  parseAmbiguousBars: boolean,
  isPaste: boolean
): boolean {
  const { state } = view;
  const relSel = isSelectionInsideRegion(state, region);
  if (!relSel) return false;

  const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
  const span = resolveSelectionReplaceSpan(tree, relSel.from, relSel.to) ?? {
    from: relSel.from,
    to: relSel.to,
  };
  const inTextOrRaw = isPosInTextOrRawSlot(tree, span.from);
  const insertText =
    (isPaste || text.length > 2) && !inTextOrRaw
      ? normalizeBracelessScriptsInText(text, parseAmbiguousBars)
      : text;

  const absFrom = region.contentFrom + span.from;
  const absTo = region.contentFrom + span.to;
  view.dispatch({
    changes: { from: absFrom, to: absTo, insert: insertText },
    selection: { anchor: absFrom + insertText.length },
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: isPaste ? "input.paste" : "input.type",
  });
  return true;
}

export function getVisualSelectionCopyText(
  view: EditorView,
  active: VisualActiveContext,
  config: VisualBridgeConfig
): string | null {
  const relSel = isSelectionInsideRegion(view.state, active.region);
  if (!relSel) return null;
  const tree = analyzeMathRegion(view.state, active.region, {
    parseAmbiguousBars: config.getParseAmbiguousBars(),
  }).tree;
  return extractSelectionLatex(tree, relSel.from, relSel.to);
}

export function executeVisualCut(
  view: EditorView,
  active: VisualActiveContext,
  config: VisualBridgeConfig
): string | null {
  const copied = getVisualSelectionCopyText(view, active, config);
  if (copied === null) return null;
  executeVisualDeleteSelection(view, active.region, config.getParseAmbiguousBars());
  return copied;
}

export function executeVisualSelectAll(
  view: EditorView,
  active: VisualActiveContext,
  config: VisualBridgeConfig,
  returnFocus: () => void
): void {
  const { state } = view;
  if (state.selection.ranges.length > 1) return;
  const sel = state.selection.main;
  if (active.region.contentFrom === active.region.contentTo) {
    returnFocus();
    selectAll(view);
    return;
  }

  const tree = analyzeMathRegion(state, active.region, {
    parseAmbiguousBars: config.getParseAmbiguousBars(),
  }).tree;
  const relFrom = Math.max(0, sel.from - active.region.contentFrom);
  const relTo = Math.max(0, sel.to - active.region.contentFrom);
  const decision = resolveVisualSelectAll(tree, relFrom, relTo);

  if (decision.kind === "document") {
    returnFocus();
    selectAll(view);
    return;
  }

  dispatchSelection(
    view,
    active.region.contentFrom + decision.from,
    active.region.contentFrom + decision.to
  );
}

export function executeVisualEnter(
  view: EditorView,
  active: VisualActiveContext,
  config?: VisualBridgeConfig
): void {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return;
  const sel = state.selection.main;
  const insert = active.region.isBlock ? "\\\\\n" : "\\\\";
  if (!sel.empty) {
    replaceVisualSelection(
      view,
      active.region,
      insert,
      config?.getParseAmbiguousBars() ?? true,
      false
    );
    return;
  }
  dispatchPlainInsert(view, sel.head, insert);
}

export function executeVisualBackspace(
  view: EditorView,
  config: VisualBridgeConfig,
  region?: MathRegion
): void {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return;
  const sel = state.selection.main;
  const parseBars = config.getParseAmbiguousBars();

  if (!sel.empty) {
    const targetRegion = region ?? findMathRegion(state, sel.from);
    if (targetRegion && executeVisualDeleteSelection(view, targetRegion, parseBars)) return;
    return;
  }

  if (config.smartBackspace.isEnabled?.() ?? true) {
    if (executeSmartBackspace(view, parseBars, true)) return;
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
 * replacing any active visual selection atomically or running the trigger -> delete -> smartInput
 * pipeline when collapsed.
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
  const parseBars = config.getParseAmbiguousBars();

  if (!sel.empty) {
    replaceVisualSelection(view, active.region, text, parseBars, isPaste);
    return;
  }

  if (isPaste || text.length > 2) {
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
  if (!config.isSmartJumpTriggerDisabled?.()) {
    for (const jumpOpt of config.smartJumps) {
      if (tryExecuteSmartJumpTrigger(view, sel.head, text, jumpOpt, true)) return;
    }
  }

  // 2. Delete input triggers
  if (tryExecuteSmartBackspaceTrigger(view, sel.head, text, config.smartBackspace, true)) return;

  // 3. Smart input auto rules (including `$` -> `$$`, `/`, `;a`, `js-cmd-space`)
  if (tryExecuteSmartInputAuto(view, sel.head, text, config.smartInput)) return;

  // 4. Fallback plain character insertion
  dispatchPlainInsert(view, sel.head, text);
}

function resolveVisualHorizontalStep(
  state: EditorState,
  region: MathRegion,
  relPos: number,
  stops: readonly CaretStop[],
  parseAmbiguousBars: boolean,
  dir: -1 | 1
): number | null {
  if (region.contentFrom === region.contentTo) return null;
  const analyzed = analyzeMathRegion(state, region, { parseAmbiguousBars });
  return resolveVisualJumpTarget(
    analyzed.tree,
    relPos,
    stops,
    analyzed.jumpSegments,
    dir === -1 ? "leftSingle" : "rightSingle"
  );
}

/**
 * Returns true when a block math region spans full line(s) and is replaced as a CM6 block widget.
 */
export function isStandaloneBlockMath(doc: Text, region: MathRegion): boolean {
  if (!region.isBlock) return false;
  const startLine = doc.lineAt(region.blockFrom);
  const endLine = doc.lineAt(region.blockTo);
  return region.blockFrom === startLine.from && region.blockTo === endLine.to;
}

/**
 * Resolves the outer cursor destination when skipping over a rendered math region
 * via `ArrowLeft` / `ArrowRight` while arrow-key entry is disabled.
 */
export function resolveArrowSkipTarget(
  doc: Text,
  region: MathRegion,
  dir: -1 | 1
): number {
  if (isStandaloneBlockMath(doc, region)) {
    if (dir === 1) {
      const endLine = doc.lineAt(region.blockTo);
      return endLine.number < doc.lines ? doc.line(endLine.number + 1).from : region.blockTo;
    }
    const startLine = doc.lineAt(region.blockFrom);
    return startLine.number > 1 ? doc.line(startLine.number - 1).to : region.blockFrom;
  }
  return dir === 1 ? region.blockTo : region.blockFrom;
}

function exitMathHorizontally(
  view: EditorView,
  region: MathRegion,
  dir: -1 | 1,
  returnFocus: () => void
): void {
  const { doc } = view.state;
  if (isStandaloneBlockMath(doc, region)) {
    const startLine = doc.lineAt(region.blockFrom);
    const endLine = doc.lineAt(region.blockTo);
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
  dispatchCursor(view, dir === -1 ? region.blockFrom : region.blockTo);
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
  dispatchCursor(view, region.contentFrom + stops[targetIdx].offset);
}

function handleShiftNavigationKey(
  event: KeyboardEvent,
  view: EditorView,
  active: VisualActiveContext,
  geom: MeasuredGeometry | null,
  parseBars: boolean
): boolean {
  if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  const key = event.key;
  if (
    key !== "ArrowLeft" &&
    key !== "ArrowRight" &&
    key !== "ArrowUp" &&
    key !== "ArrowDown" &&
    key !== "Home" &&
    key !== "End"
  ) {
    return false;
  }

  event.preventDefault();
  event.stopPropagation();
  if (active.region.contentFrom === active.region.contentTo) return true;

  const sel = view.state.selection.main;
  const contentFrom = active.region.contentFrom;
  const relAnchor = sel.anchor - contentFrom;
  const relHead = sel.head - contentFrom;
  const tree = analyzeMathRegion(view.state, active.region, { parseAmbiguousBars: parseBars }).tree;

  if (key === "ArrowLeft" || key === "ArrowRight") {
    const next = stepStructuralSelection(tree, relAnchor, relHead, key === "ArrowLeft" ? -1 : 1);
    if (next) dispatchSelection(view, contentFrom + next.anchor, contentFrom + next.head);
    return true;
  }

  if (key === "Home" || key === "End") {
    const next = resolveShiftHomeEnd(tree, active.stops, relAnchor, relHead, key === "End");
    if (next) dispatchSelection(view, contentFrom + next.anchor, contentFrom + next.head);
    return true;
  }

  // Shift+ArrowUp / Shift+ArrowDown: geometric vertical target + LCA structural normalization
  if (!geom) return true;
  const curIdx = findCaretStopIndex(active.stops, relHead);
  const targetIdx = findVerticalCaretStop(active.stops, curIdx, geom, key === "ArrowUp" ? -1 : 1);
  if (targetIdx === null) return true;

  const targetOffset = active.stops[targetIdx].offset;
  if (targetOffset === relAnchor) {
    dispatchCursor(view, contentFrom + relAnchor);
  } else {
    const norm = resolveStructuralSelection(tree, relAnchor, targetOffset);
    if (norm) dispatchSelection(view, contentFrom + norm.anchor, contentFrom + norm.head);
  }
  return true;
}

/**
 * Handles keyboard events originating from the visual proxy textarea for both collapsed carets
 * and active in-formula visual selections.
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

  const isMac = Boolean(config.isMac);
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const keyLower = event.key.toLowerCase();

  // Undo / Redo (works for both collapsed and selected states)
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

  // Progressive 3-level Select All (`Ctrl/Cmd+A`)
  if (mod && !event.altKey && !event.shiftKey && keyLower === "a") {
    event.preventDefault();
    event.stopPropagation();
    executeVisualSelectAll(view, active, config, returnFocus);
    return;
  }

  const sel = state.selection.main;

  // Direct Copy / Cut (`Ctrl/Cmd+C`, `Ctrl/Cmd+X`) since proxyEl stays an invisible 1px sentinel
  if (mod && !event.altKey && !event.shiftKey && !sel.empty && (keyLower === "c" || keyLower === "x")) {
    event.preventDefault();
    event.stopPropagation();
    const copied =
      keyLower === "x"
        ? executeVisualCut(view, active, config)
        : getVisualSelectionCopyText(view, active, config);
    if (copied !== null) {
      void writeClipboardText(copied);
    }
    return;
  }

  const parseBars = config.getParseAmbiguousBars();

  // Shift + navigation keys (structural selection)
  if (handleShiftNavigationKey(event, view, active, geom, parseBars)) {
    return;
  }

  // Non-empty visual selection keyboard handling
  if (!sel.empty) {
    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      event.stopPropagation();
      executeVisualDeleteSelection(view, active.region, parseBars);
      return;
    }
    if (config.smartBackspace.isEnabled?.() ?? true) {
      const bsKeybind = config.smartBackspace.getKeybind?.() ?? "Backspace";
      if (matchesKeyEventCombo(event, bsKeybind, "Backspace", isMac)) {
        event.preventDefault();
        event.stopPropagation();
        executeVisualDeleteSelection(view, active.region, parseBars);
        return;
      }
    }
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      executeVisualEnter(view, active, config);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dispatchCursor(view, sel.head);
      return;
    }
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!config.isSmartJumpTriggerDisabled?.()) {
        dispatchCursor(view, event.shiftKey ? sel.from : sel.to);
      }
      return;
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        dispatchCursor(view, sel.from);
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        dispatchCursor(view, sel.to);
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        const dir: -1 | 1 = event.key === "ArrowUp" ? -1 : 1;
        const edgeRel = (dir === -1 ? sel.from : sel.to) - active.region.contentFrom;
        const edgeIdx = findCaretStopIndex(active.stops, edgeRel);
        const targetIdx = geom ? findVerticalCaretStop(active.stops, edgeIdx, geom, dir) : null;
        if (targetIdx !== null) {
          dispatchCursor(view, active.region.contentFrom + active.stops[targetIdx].offset);
        } else {
          exitMathVertically(view, active.region, dir, returnFocus);
        }
        return;
      }
      if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        const edgeRel = (event.key === "Home" ? sel.from : sel.to) - active.region.contentFrom;
        handleHomeEnd(view, active, findCaretStopIndex(active.stops, edgeRel), event.key === "End");
        return;
      }
    }
    return;
  }

  const relPos = sel.head - active.region.contentFrom;
  const curIdx = findCaretStopIndex(active.stops, relPos);

  // 1. Four-way Smart Jump keybinds (Tab, Shift+Tab, custom)
  if (!config.isSmartJumpTriggerDisabled?.()) {
    for (const jumpOpt of config.smartJumps) {
      if (!(jumpOpt.isEnabled?.() ?? true)) continue;
      const keybind = jumpOpt.getKeybind?.() ?? jumpOpt.defaultKeybind ?? "Tab";
      if (!matchesKeyEventCombo(event, keybind, jumpOpt.defaultKeybind ?? "Tab", isMac)) continue;

      event.preventDefault();
      event.stopPropagation();
      const mode = jumpOpt.mode ?? "rightSingle";
      executeSmartJump(view, parseBars, mode, true);
      const afterHead = view.state.selection.main.head;
      if (afterHead < active.region.contentFrom || afterHead > active.region.contentTo) {
        returnFocus();
      }
      return;
    }
  }

  // 2. Smart Backspace keybind
  if (config.smartBackspace.isEnabled?.() ?? true) {
    const bsKeybind = config.smartBackspace.getKeybind?.() ?? "Backspace";
    if (matchesKeyEventCombo(event, bsKeybind, "Backspace", isMac)) {
      event.preventDefault();
      event.stopPropagation();
      executeVisualBackspace(view, config, active.region);
      return;
    }
  }

  // 3. Smart Input hotkeys, confirm keys, and chords
  if (tryExecuteSmartInputKeydown(event, view, config.smartInput)) {
    return;
  }

  // Never let unhandled Tab / Shift+Tab escape the hidden proxy textarea to UI chrome
  if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }

  // 4. Plain navigation & editing keys (unmodified)
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;

  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    event.stopPropagation();
    const dir: -1 | 1 = event.key === "ArrowLeft" ? -1 : 1;
    const targetRelPos = resolveVisualHorizontalStep(
      state,
      active.region,
      relPos,
      active.stops,
      parseBars,
      dir
    );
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
      dispatchCursor(view, active.region.contentFrom + active.stops[targetIdx].offset);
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
    executeVisualEnter(view, active, config);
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
