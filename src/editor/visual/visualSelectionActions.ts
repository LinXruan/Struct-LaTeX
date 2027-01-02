import { isolateHistory, selectAll } from "@codemirror/commands";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Notice } from "obsidian";
import { t } from "../../i18n";
import { resolveDeleteBoundarySeparator } from "../../parser/deleteResolver";
import { applyControlWordSeamSpacing } from "../../parser/lexicalSeam";
import { MathTree } from "../../parser/types";
import {
  isPosInTextOrRawSlot,
  normalizeBracelessScriptsInText,
} from "../../visual/bracelessNormalizer";
import { resolveVisualSelectAll } from "../../visual/selectionCommands";
import {
  extractSelectionLatex,
  resolveSelectionDeleteSpan,
  resolveSelectionReplaceSpan,
} from "../../visual/selectionOps";
import { canMathRegionUseNewlines } from "../mathLinePolicy";
import { analyzeMathRegion, findMathRegion, MathRegion } from "../mathRegion";
import { sanitizeMathInsertText } from "../textLineSanitizer";
import { canCommitAsyncVisualCut, writeClipboardText } from "./proxyInputProtocol";
import { isVisualProxyComposing } from "./visualMathRuntime";

export interface RelativeSelectionSpan {
  anchor: number;
  head: number;
  from: number;
  to: number;
}

function isSurrogatePair(pair: string): boolean {
  const hi = pair.charCodeAt(0);
  const lo = pair.charCodeAt(1);
  return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff;
}

/**
 * Returns the code-point-aligned offset immediately before `pos` so fallback single-unit
 * deletion never splits an astral Unicode symbol (e.g. `ℝ`, `𝒜`, or text emoji).
 */
export function prevCodePointPos(doc: Text, pos: number): number {
  if (pos <= 0) return 0;
  if (pos >= 2 && isSurrogatePair(doc.sliceString(pos - 2, pos))) return pos - 2;
  return pos - 1;
}

/**
 * Returns the code-point-aligned offset immediately after `pos`.
 */
export function nextCodePointPos(doc: Text, pos: number): number {
  if (pos >= doc.length) return doc.length;
  if (pos + 2 <= doc.length && isSurrogatePair(doc.sliceString(pos, pos + 2))) return pos + 2;
  return pos + 1;
}

export function getRelativeSelectionInsideRegion(
  state: EditorState,
  region: MathRegion
): RelativeSelectionSpan | null {
  if (state.selection.ranges.length !== 1) return null;
  const sel = state.selection.main;
  if (sel.empty || sel.from < region.contentFrom || sel.to > region.contentTo) return null;
  return {
    anchor: sel.anchor - region.contentFrom,
    head: sel.head - region.contentFrom,
    from: sel.from - region.contentFrom,
    to: sel.to - region.contentFrom,
  };
}

/**
 * Sanitizes incoming text against the container's newline policy (`canMathRegionUseNewlines`)
 * and optionally normalizes braceless scripts outside text/raw slots.
 */
export function prepareVisualCommittedText(
  state: EditorState,
  region: MathRegion,
  text: string,
  relPos: number,
  normalizeScripts: boolean,
  parseAmbiguousBars: boolean,
  existingTree?: MathTree
): string {
  const sanitized = sanitizeMathInsertText(text, canMathRegionUseNewlines(state, region));
  if (!sanitized || !normalizeScripts) return sanitized;
  const inTextOrRaw =
    region.contentFrom < region.contentTo &&
    isPosInTextOrRawSlot(
      existingTree ?? analyzeMathRegion(state, region, { parseAmbiguousBars }).tree,
      relPos
    );
  return inTextOrRaw ? sanitized : normalizeBracelessScriptsInText(sanitized, parseAmbiguousBars);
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
  const relSel = getRelativeSelectionInsideRegion(state, region);
  if (!relSel) return false;

  const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
  const span = resolveSelectionDeleteSpan(tree, relSel.from, relSel.to) ?? {
    from: relSel.from,
    to: relSel.to,
  };
  const sep = resolveDeleteBoundarySeparator(tree, span);
  const absFrom = region.contentFrom + span.from;
  view.dispatch({
    changes: { from: absFrom, to: region.contentFrom + span.to, insert: sep },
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
  parseAmbiguousBars: boolean,
  proxyComposing = false
): boolean {
  const { state } = view;
  if (
    state.readOnly ||
    view.composing ||
    proxyComposing ||
    isVisualProxyComposing(view) ||
    state.selection.ranges.length !== 1
  ) {
    return false;
  }
  const sel = state.selection.main;
  if (sel.empty) return false;
  const region = findMathRegion(state, sel.from);
  if (!region || !region.isClosed || sel.to > region.contentTo) return false;
  return executeVisualDeleteSelection(view, region, parseAmbiguousBars);
}

/**
 * Atomically replaces the currently selected range inside `region` with container-sanitized,
 * control-word-seam-protected text.
 */
export function executeVisualReplaceSelection(
  view: EditorView,
  region: MathRegion,
  text: string,
  isPaste: boolean,
  parseAmbiguousBars: boolean
): boolean {
  const { state } = view;
  const relSel = getRelativeSelectionInsideRegion(state, region);
  if (!relSel) return false;

  const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
  const span = resolveSelectionReplaceSpan(tree, relSel.from, relSel.to) ?? {
    from: relSel.from,
    to: relSel.to,
  };
  const insertText = prepareVisualCommittedText(
    state,
    region,
    text,
    span.from,
    isPaste || text.length > 2,
    parseAmbiguousBars,
    tree
  );
  if (text.length > 0 && insertText.length === 0) return false;

  const spaced = applyControlWordSeamSpacing(
    tree.source.slice(0, span.from),
    tree.source.slice(span.to),
    insertText,
    { skip: isPosInTextOrRawSlot(tree, span.from) }
  );
  const absFrom = region.contentFrom + span.from;
  view.dispatch({
    changes: { from: absFrom, to: region.contentFrom + span.to, insert: spaced.insert },
    selection: { anchor: absFrom + spaced.cursorOffset },
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: isPaste ? "input.paste" : "input.type",
  });
  return true;
}

export function extractVisualCopyText(
  state: EditorState,
  region: MathRegion,
  parseAmbiguousBars: boolean
): string | null {
  const relSel = getRelativeSelectionInsideRegion(state, region);
  if (!relSel) return null;
  const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
  return extractSelectionLatex(tree, relSel.from, relSel.to);
}

export function executeVisualCopyOrCutAsync(
  view: EditorView,
  region: MathRegion,
  mode: "copy" | "cut",
  parseAmbiguousBars: boolean,
  writeFn: (text: string) => Promise<boolean> = writeClipboardText,
  options?: {
    isDestroyed?: () => boolean;
    isViewDestroyed?: () => boolean;
    onAfterDelete?: () => void;
  }
): Promise<boolean> {
  const copied = extractVisualCopyText(view.state, region, parseAmbiguousBars);
  if (copied === null) return Promise.resolve(false);
  const expectedDoc = view.state.doc;
  const expectedSelection = view.state.selection;

  return writeFn(copied).then((ok) => {
    if (!ok) {
      new Notice(t(mode === "cut" ? "notice.clipboardCutFailed" : "notice.clipboardCopyFailed"));
      return false;
    }
    if (mode === "copy") return true;
    if (
      !canCommitAsyncVisualCut({
        destroyed: Boolean(options?.isDestroyed?.()),
        readOnly: view.state.readOnly,
        doc: view.state.doc,
        expectedDoc,
        selection: view.state.selection,
        expectedSelection,
        viewDestroyed: Boolean(options?.isViewDestroyed?.()),
      })
    ) {
      return false;
    }
    const deleted = executeVisualDeleteSelection(view, region, parseAmbiguousBars);
    if (deleted) options?.onAfterDelete?.();
    return deleted;
  });
}

export function executeVisualSelectAll(
  view: EditorView,
  region: MathRegion,
  parseAmbiguousBars: boolean,
  returnFocus: () => void
): void {
  const { state } = view;
  if (state.selection.ranges.length > 1) return;
  const sel = state.selection.main;

  if (region.contentFrom === region.contentTo) {
    returnFocus();
    selectAll(view);
    return;
  }

  const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
  const decision = resolveVisualSelectAll(
    tree,
    Math.max(0, sel.from - region.contentFrom),
    Math.max(0, sel.to - region.contentFrom)
  );
  if (decision.kind === "document") {
    returnFocus();
    selectAll(view);
    return;
  }

  view.dispatch({
    selection: {
      anchor: region.contentFrom + decision.from,
      head: region.contentFrom + decision.to,
    },
    scrollIntoView: true,
    userEvent: "select.struct-latex",
  });
}
