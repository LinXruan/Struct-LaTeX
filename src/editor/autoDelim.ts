import { isolateHistory } from "@codemirror/commands";
import { Extension } from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { AutoSizeParensMode } from "../input/types";
import {
  applyAutoDelimEditsToCursor,
  AutoDelimDirection,
  resolveAutoDelimSizing,
} from "../parser/autoDelimResolver";
import { getAnalyzedMathBlock, isExcludedMarkdownRegion } from "./mathRegion";

export const AUTO_DELIM_USER_EVENT = "struct-latex.auto-delim";

export interface AutoParenSizeOptions {
  getMode: () => AutoSizeParensMode;
  getParseAmbiguousBars?: () => boolean;
}

function resolveUpdateDirection(
  update: ViewUpdate,
  mode: AutoSizeParensMode
): AutoDelimDirection | null {
  if (mode === "off") return null;
  if (!update.docChanged || update.view.composing || update.state.readOnly) return null;

  const { selection } = update.state;
  if (selection.ranges.length !== 1 || !selection.main.empty) return null;

  let hasInput = false;
  let hasDelete = false;
  for (const tr of update.transactions) {
    if (tr.isUserEvent(AUTO_DELIM_USER_EVENT) || tr.isUserEvent("input.type.compose")) {
      return null;
    }
    if (!tr.docChanged) continue;
    if (tr.isUserEvent("struct-latex.input") || tr.isUserEvent("input")) {
      hasInput = true;
    } else if (tr.isUserEvent("delete")) {
      hasDelete = true;
    }
  }

  const canExpand = hasInput && (mode === "both" || mode === "expand");
  const canShrink = hasDelete && (mode === "both" || mode === "shrink");
  if (!canExpand && !canShrink) return null;
  if (canExpand && canShrink) return "both";
  return canExpand ? "expand" : "shrink";
}

/**
 * Automatically expands plain `(...)`, `|...|`, `\|...\|` to `\left...\right` on input
 * transactions and shrinks them back on delete transactions in a dedicated isolated history step.
 */
export function createAutoParenSizeExtension(options: AutoParenSizeOptions): Extension {
  return EditorView.updateListener.of((update) => {
    const direction = resolveUpdateDirection(update, options.getMode());
    if (!direction) return;

    const { state, view } = update;
    const pos = state.selection.main.head;
    if (isExcludedMarkdownRegion(state, pos)) return;

    const parseAmbiguousBars = options.getParseAmbiguousBars?.() ?? true;
    const analyzed = getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
    if (!analyzed) return;

    const contentFrom = analyzed.region.contentFrom;
    const relPos = pos - contentFrom;
    const edits = resolveAutoDelimSizing(analyzed.tree, relPos, direction);
    if (edits.length === 0) return;

    const changes = edits.map((edit) => ({
      from: contentFrom + edit.from,
      to: contentFrom + edit.to,
      insert: edit.insert,
    }));
    const nextRelPos = applyAutoDelimEditsToCursor(edits, relPos);

    view.dispatch({
      changes,
      selection: { anchor: contentFrom + nextRelPos },
      scrollIntoView: true,
      annotations: [isolateHistory.of("full")],
      userEvent: AUTO_DELIM_USER_EVENT,
    });
  });
}
