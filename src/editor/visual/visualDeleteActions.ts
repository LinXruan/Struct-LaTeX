import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import {
  resolveDeleteBoundarySeparator,
  resolveForwardStructuralDelete,
  resolveStructuralDeleteEdit,
} from "../../parser/deleteResolver";
import {
  analyzeMathRegion,
  findEmptyMathBlockDeleteSpan,
  MathRegion,
} from "../mathRegion";
import { executeSmartBackspace, SmartBackspaceOptions } from "../smartBackspace";
import {
  executeVisualDeleteSelection,
  nextCodePointPos,
  prevCodePointPos,
} from "./visualSelectionActions";

/**
 * Deletes an empty closed math region (`$|$`, `$$|$$`, or whitespace-only `$$...$$`) atomically.
 */
export function deleteEmptyVisualRegion(view: EditorView, region: MathRegion): boolean {
  if (!region.isClosed) return false;
  const emptySpan =
    region.contentFrom === region.contentTo
      ? { from: region.blockFrom, to: region.blockTo }
      : findEmptyMathBlockDeleteSpan(view.state, view.state.selection.main.head);
  if (!emptySpan) return false;
  view.dispatch({
    changes: { from: emptySpan.from, to: emptySpan.to, insert: "" },
    selection: { anchor: emptySpan.from },
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: "delete.struct-latex",
  });
  return true;
}

/**
 * Fallback single-unit backward delete inside an active visual formula, preserving
 * surrogate pairs and control-word seam boundaries (`\sum x` never fuses into `\sumx`).
 */
export function executeVisualDeleteBackwardFallback(
  view: EditorView,
  region: MathRegion,
  parseAmbiguousBars: boolean
): void {
  if (deleteEmptyVisualRegion(view, region)) return;
  const { state } = view;
  const head = state.selection.main.head;
  if (head <= region.contentFrom) return;
  const from = Math.max(region.contentFrom, prevCodePointPos(state.doc, head));
  if (from >= head) return;

  if (region.contentFrom < region.contentTo) {
    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
    const relFrom = from - region.contentFrom;
    const relTo = head - region.contentFrom;
    const sep = resolveDeleteBoundarySeparator(tree, { from: relFrom, to: relTo });
    if (sep === " ") {
      if (state.doc.sliceString(from, head) === " ") {
        const structEdit = resolveStructuralDeleteEdit(tree, relTo, {
          promotePostfixModifiers: true,
        });
        if (!structEdit) return;
        const absFrom = region.contentFrom + structEdit.from;
        view.dispatch({
          changes: { from: absFrom, to: region.contentFrom + structEdit.to, insert: structEdit.insert },
          selection: { anchor: absFrom },
          scrollIntoView: true,
          annotations: [isolateHistory.of("full")],
          userEvent: "delete.struct-latex",
        });
        return;
      }
      view.dispatch({
        changes: { from, to: head, insert: " " },
        selection: { anchor: from },
        scrollIntoView: true,
        userEvent: "delete.backward",
      });
      return;
    }
  }

  view.dispatch({
    changes: { from, to: head, insert: "" },
    selection: { anchor: from },
    scrollIntoView: true,
    userEvent: "delete.backward",
  });
}

/**
 * Fallback forward delete inside an active visual formula, respecting structural forward
 * delete boundaries and astral code-point alignment.
 */
export function executeVisualDeleteForwardFallback(
  view: EditorView,
  region: MathRegion,
  parseAmbiguousBars: boolean
): void {
  if (deleteEmptyVisualRegion(view, region)) return;
  const { state } = view;
  const head = state.selection.main.head;
  if (head >= region.contentTo) return;

  if (region.contentFrom < region.contentTo) {
    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
    const forward = resolveForwardStructuralDelete(tree, head - region.contentFrom);
    if (forward.kind === "block") return;
    if (forward.kind === "delete") {
      const absFrom = region.contentFrom + forward.span.from;
      const absTo = region.contentFrom + forward.span.to;
      if (absTo > absFrom) {
        const sep = resolveDeleteBoundarySeparator(tree, forward.span);
        view.dispatch({
          changes: { from: absFrom, to: absTo, insert: sep },
          selection: { anchor: absFrom },
          scrollIntoView: true,
          annotations: [isolateHistory.of("full")],
          userEvent: "delete.struct-latex",
        });
        return;
      }
    }
  }

  const to = Math.min(region.contentTo, nextCodePointPos(state.doc, head));
  if (to <= head) return;
  view.dispatch({
    changes: { from: head, to, insert: "" },
    selection: { anchor: head },
    scrollIntoView: true,
    userEvent: "delete.forward",
  });
}

/**
 * Unified backspace entry for visual math: deletes non-empty selections first, then attempts
 * smart structural backspace when enabled, and falls back to seam-safe backward deletion.
 */
export function executeVisualBackspace(
  view: EditorView,
  region: MathRegion,
  parseAmbiguousBars: boolean,
  smartBackspace: SmartBackspaceOptions
): void {
  const { state } = view;
  if (state.readOnly || state.selection.ranges.length > 1) return;
  if (!state.selection.main.empty) {
    executeVisualDeleteSelection(view, region, parseAmbiguousBars);
    return;
  }
  if (smartBackspace.isEnabled?.() ?? true) {
    if (executeSmartBackspace(view, parseAmbiguousBars, true)) return;
  }
  executeVisualDeleteBackwardFallback(view, region, parseAmbiguousBars);
}
