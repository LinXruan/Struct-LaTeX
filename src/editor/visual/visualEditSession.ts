import { isolateHistory, selectAll } from "@codemirror/commands";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Notice } from "obsidian";
import { t } from "../../i18n";
import { isCommandPrefix, isKnownCommand } from "../../input/commandCatalog";
import {
  resolveDeleteBoundarySeparator,
  resolveForwardStructuralDelete,
  resolveStructuralDeleteEdit,
} from "../../parser/deleteResolver";
import {
  applyControlWordSeamSpacing,
  extractLeadingAsciiLetters,
} from "../../parser/lexicalSeam";
import { extractTrailingControlWord } from "../../parser/tokenizer";
import { MathTree } from "../../parser/types";
import {
  isPosInTextOrRawSlot,
  normalizeBracelessScriptsInText,
} from "../../visual/bracelessNormalizer";
import { CaretStop } from "../../visual/caretModel";
import { resolveVisualSelectAll } from "../../visual/selectionCommands";
import {
  extractSelectionLatex,
  resolveSelectionDeleteSpan,
  resolveSelectionReplaceSpan,
} from "../../visual/selectionOps";
import { isPosInMarkdownTable } from "../blockquoteContext";
import {
  analyzeMathRegion,
  findEmptyMathBlockDeleteSpan,
  findMathRegion,
  MathRegion,
} from "../mathRegion";
import {
  executeSmartBackspace,
  SmartBackspaceOptions,
  tryExecuteSmartBackspaceTrigger,
} from "../smartBackspace";
import { SmartInputProvider, tryExecuteSmartInputText } from "../smartInput";
import { SmartJumpOptions, tryExecuteSmartJumpTrigger } from "../smartJump";
import { canCommitAsyncVisualCut, writeClipboardText } from "./proxyInputProtocol";
import { isVisualProxyComposing } from "./visualMathRuntime";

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
  writeClipboardText?: (text: string) => Promise<boolean>;
  smartInput: SmartInputProvider;
  smartJumps: readonly SmartJumpOptions[];
  smartBackspace: SmartBackspaceOptions;
}

export interface RelativeSelectionSpan {
  anchor: number;
  head: number;
  from: number;
  to: number;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Returns the code-point-aligned offset immediately before `pos` so fallback single-unit
 * deletion never splits an astral Unicode symbol (e.g. `ℝ`, `𝒜`, or text emoji).
 */
export function prevCodePointPos(doc: Text, pos: number): number {
  if (pos <= 0) return 0;
  if (pos >= 2) {
    const pair = doc.sliceString(pos - 2, pos);
    if (isHighSurrogate(pair.charCodeAt(0)) && isLowSurrogate(pair.charCodeAt(1))) {
      return pos - 2;
    }
  }
  return pos - 1;
}

/**
 * Returns the code-point-aligned offset immediately after `pos`.
 */
export function nextCodePointPos(doc: Text, pos: number): number {
  if (pos >= doc.length) return doc.length;
  if (pos + 2 <= doc.length) {
    const pair = doc.sliceString(pos, pos + 2);
    if (isHighSurrogate(pair.charCodeAt(0)) && isLowSurrogate(pair.charCodeAt(1))) {
      return pos + 2;
    }
  }
  return pos + 1;
}

/**
 * Sanitizes text before inserting into a visual math region:
 * - Block `$$...$$`: normalizes `\r\n` / bare `\r` to `\n`, preserving multiline content.
 * - Inline `$...$`: strips outer pure-newline lines (avoiding leading/trailing spaces
 *   that break Obsidian inline delimiters) and collapses interior line breaks to a single space.
 */
export function sanitizeVisualInsertText(text: string, isBlock: boolean): string {
  if (!text.includes("\r") && !text.includes("\n")) return text;
  if (isBlock) {
    return text.replace(/\r\n|\r/g, "\n");
  }
  const trimmed = text
    .replace(/^(?:[ \t]*(?:\r\n|\r|\n)+)+[ \t]*/, "")
    .replace(/(?:[ \t]*(?:\r\n|\r|\n)+)+[ \t]*$/, "");
  if (!trimmed) return "";
  return trimmed.replace(/(?:[ \t]*(?:\r\n|\r|\n)+)+[ \t]*/g, " ");
}

function getRelativeSelectionInsideRegion(
  state: EditorState,
  region: MathRegion
): RelativeSelectionSpan | null {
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
  const relSel = getRelativeSelectionInsideRegion(state, region);
  if (!relSel) return false;

  const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
  const span = resolveSelectionDeleteSpan(tree, relSel.from, relSel.to) ?? {
    from: relSel.from,
    to: relSel.to,
  };
  const sep = resolveDeleteBoundarySeparator(tree, span);
  const absFrom = region.contentFrom + span.from;
  const absTo = region.contentFrom + span.to;

  view.dispatch({
    changes: { from: absFrom, to: absTo, insert: sep },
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
 * Encapsulates document mutations, selection edits, clipboard extraction, and text/trigger
 * commits for an active visual math editing context.
 */
export class VisualEditSession {
  constructor(
    private readonly view: EditorView,
    private readonly active: VisualActiveContext,
    private readonly config: VisualBridgeConfig
  ) {}

  private parseBars(): boolean {
    return this.config.getParseAmbiguousBars();
  }

  private prepareCommittedText(
    text: string,
    relPos: number,
    normalizeScripts: boolean,
    existingTree?: MathTree
  ): string {
    const region = this.active.region;
    const allowNewlines =
      region.isBlock && !isPosInMarkdownTable(this.view.state, region.blockFrom);
    const sanitized = sanitizeVisualInsertText(text, allowNewlines);
    if (!sanitized || !normalizeScripts) return sanitized;
    const parseBars = this.parseBars();
    const inTextOrRaw =
      region.contentFrom < region.contentTo &&
      isPosInTextOrRawSlot(
        existingTree ??
          analyzeMathRegion(this.view.state, region, { parseAmbiguousBars: parseBars }).tree,
        relPos
      );
    return inTextOrRaw ? sanitized : normalizeBracelessScriptsInText(sanitized, parseBars);
  }

  private dispatchPlainInsert(
    pos: number,
    text: string,
    userEvent = "input.type",
    cursorOffset = text.length
  ): void {
    this.view.dispatch({
      changes: { from: pos, to: pos, insert: text },
      selection: { anchor: pos + cursorOffset },
      scrollIntoView: true,
      userEvent,
    });
  }

  deleteSelection(): boolean {
    return executeVisualDeleteSelection(this.view, this.active.region, this.parseBars());
  }

  replaceSelection(text: string, isPaste: boolean): boolean {
    const { state } = this.view;
    const region = this.active.region;
    const relSel = getRelativeSelectionInsideRegion(state, region);
    if (!relSel) return false;

    const parseBars = this.parseBars();
    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars: parseBars }).tree;
    const span = resolveSelectionReplaceSpan(tree, relSel.from, relSel.to) ?? {
      from: relSel.from,
      to: relSel.to,
    };
    const insertText = this.prepareCommittedText(
      text,
      span.from,
      isPaste || text.length > 2,
      tree
    );
    if (text.length > 0 && insertText.length === 0) return false;

    const inTextOrRaw = isPosInTextOrRawSlot(tree, span.from);
    const spaced = applyControlWordSeamSpacing(
      tree.source.slice(0, span.from),
      tree.source.slice(span.to),
      insertText,
      { skip: inTextOrRaw }
    );

    const absFrom = region.contentFrom + span.from;
    const absTo = region.contentFrom + span.to;
    this.view.dispatch({
      changes: { from: absFrom, to: absTo, insert: spaced.insert },
      selection: { anchor: absFrom + spaced.cursorOffset },
      scrollIntoView: true,
      annotations: [isolateHistory.of("full")],
      userEvent: isPaste ? "input.paste" : "input.type",
    });
    return true;
  }

  getCopyText(): string | null {
    const relSel = getRelativeSelectionInsideRegion(this.view.state, this.active.region);
    if (!relSel) return null;
    const tree = analyzeMathRegion(this.view.state, this.active.region, {
      parseAmbiguousBars: this.parseBars(),
    }).tree;
    return extractSelectionLatex(tree, relSel.from, relSel.to);
  }

  copyOrCutSelectionAsync(
    mode: "copy" | "cut",
    options?: {
      isDestroyed?: () => boolean;
      isViewDestroyed?: () => boolean;
      onAfterDelete?: () => void;
    }
  ): Promise<boolean> {
    const copied = this.getCopyText();
    if (copied === null) return Promise.resolve(false);
    const expectedDoc = this.view.state.doc;
    const expectedSelection = this.view.state.selection;
    const writeFn = this.config.writeClipboardText ?? writeClipboardText;

    return writeFn(copied).then((ok) => {
      if (!ok) {
        new Notice(
          t(mode === "cut" ? "notice.clipboardCutFailed" : "notice.clipboardCopyFailed")
        );
        return false;
      }
      if (mode === "copy") return true;
      if (
        !canCommitAsyncVisualCut({
          destroyed: Boolean(options?.isDestroyed?.()),
          readOnly: this.view.state.readOnly,
          doc: this.view.state.doc,
          expectedDoc,
          selection: this.view.state.selection,
          expectedSelection,
          viewDestroyed: Boolean(options?.isViewDestroyed?.()),
        })
      ) {
        return false;
      }
      const deleted = this.deleteSelection();
      if (deleted) options?.onAfterDelete?.();
      return deleted;
    });
  }

  selectAll(returnFocus: () => void): void {
    const { state } = this.view;
    if (state.selection.ranges.length > 1) return;
    const sel = state.selection.main;
    const { region } = this.active;

    if (region.contentFrom === region.contentTo) {
      returnFocus();
      selectAll(this.view);
      return;
    }

    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars: this.parseBars() }).tree;
    const relFrom = Math.max(0, sel.from - region.contentFrom);
    const relTo = Math.max(0, sel.to - region.contentFrom);
    const decision = resolveVisualSelectAll(tree, relFrom, relTo);

    if (decision.kind === "document") {
      returnFocus();
      selectAll(this.view);
      return;
    }

    this.view.dispatch({
      selection: {
        anchor: region.contentFrom + decision.from,
        head: region.contentFrom + decision.to,
      },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  insertEnter(): void {
    const { state } = this.view;
    if (state.readOnly || state.selection.ranges.length > 1) return;
    const sel = state.selection.main;
    const { region } = this.active;
    const allowNewlines = region.isBlock && !isPosInMarkdownTable(state, region.blockFrom);
    if (!region.isBlock) {
      // Obsidian treats `\\$` as an escaped closing delimiter and forbids trailing spaces before `$`.
      if (state.doc.sliceString(sel.to, region.contentTo).trim().length === 0) return;
    }
    let blockIndent = "";
    if (allowNewlines) {
      const startLine = state.doc.lineAt(region.blockFrom);
      const beforeBlock = state.doc.sliceString(startLine.from, region.blockFrom);
      if (/^[ \t]*$/.test(beforeBlock)) blockIndent = beforeBlock;
    }
    const insert = allowNewlines ? `\\\\\n${blockIndent}` : "\\\\";
    if (!sel.empty) {
      this.replaceSelection(insert, false);
      return;
    }
    this.dispatchPlainInsert(sel.head, insert);
  }

  private deleteEmptyRegionIfApplicable(): boolean {
    const { state } = this.view;
    const { region } = this.active;
    if (!region.isClosed) return false;
    const emptySpan =
      region.contentFrom === region.contentTo
        ? { from: region.blockFrom, to: region.blockTo }
        : findEmptyMathBlockDeleteSpan(state, state.selection.main.head);
    if (!emptySpan) return false;
    this.view.dispatch({
      changes: { from: emptySpan.from, to: emptySpan.to, insert: "" },
      selection: { anchor: emptySpan.from },
      scrollIntoView: true,
      annotations: [isolateHistory.of("full")],
      userEvent: "delete.struct-latex",
    });
    return true;
  }

  deleteBackwardFallback(): void {
    if (this.deleteEmptyRegionIfApplicable()) return;
    const { state } = this.view;
    const head = state.selection.main.head;
    const { region } = this.active;
    const minPos = region.contentFrom;
    if (head <= minPos) return;
    const from = Math.max(minPos, prevCodePointPos(state.doc, head));
    if (from >= head) return;

    if (region.contentFrom < region.contentTo) {
      const tree = analyzeMathRegion(state, region, {
        parseAmbiguousBars: this.parseBars(),
      }).tree;
      const relFrom = from - region.contentFrom;
      const relTo = head - region.contentFrom;
      const sep = resolveDeleteBoundarySeparator(tree, { from: relFrom, to: relTo });
      if (sep === " ") {
        const deletedText = state.doc.sliceString(from, head);
        if (deletedText === " ") {
          const structEdit = resolveStructuralDeleteEdit(tree, relTo, {
            promotePostfixModifiers: true,
          });
          if (!structEdit) return;
          const absFrom = region.contentFrom + structEdit.from;
          const absTo = region.contentFrom + structEdit.to;
          this.view.dispatch({
            changes: { from: absFrom, to: absTo, insert: structEdit.insert },
            selection: { anchor: absFrom },
            scrollIntoView: true,
            annotations: [isolateHistory.of("full")],
            userEvent: "delete.struct-latex",
          });
          return;
        }
        this.view.dispatch({
          changes: { from, to: head, insert: " " },
          selection: { anchor: from },
          scrollIntoView: true,
          userEvent: "delete.backward",
        });
        return;
      }
    }

    this.view.dispatch({
      changes: { from, to: head, insert: "" },
      selection: { anchor: from },
      scrollIntoView: true,
      userEvent: "delete.backward",
    });
  }

  deleteForwardFallback(): void {
    if (this.deleteEmptyRegionIfApplicable()) return;
    const { state } = this.view;
    const head = state.selection.main.head;
    const { region } = this.active;
    if (head >= region.contentTo) return;

    if (region.contentFrom < region.contentTo) {
      const tree = analyzeMathRegion(state, region, {
        parseAmbiguousBars: this.parseBars(),
      }).tree;
      const forward = resolveForwardStructuralDelete(tree, head - region.contentFrom);
      if (forward.kind === "block") return;
      if (forward.kind === "delete") {
        const absFrom = region.contentFrom + forward.span.from;
        const absTo = region.contentFrom + forward.span.to;
        if (absTo > absFrom) {
          const sep = resolveDeleteBoundarySeparator(tree, forward.span);
          this.view.dispatch({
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
    this.view.dispatch({
      changes: { from: head, to, insert: "" },
      selection: { anchor: head },
      scrollIntoView: true,
      userEvent: "delete.forward",
    });
  }

  backspace(): void {
    const { state } = this.view;
    if (state.readOnly || state.selection.ranges.length > 1) return;
    const sel = state.selection.main;
    if (!sel.empty) {
      this.deleteSelection();
      return;
    }
    if (this.config.smartBackspace.isEnabled?.() ?? true) {
      if (executeSmartBackspace(this.view, this.parseBars(), true)) return;
    }
    this.deleteBackwardFallback();
  }

  /**
   * Processes text committed via the visual proxy textarea (typing, IME commit, or paste),
   * replacing any active visual selection atomically or running the trigger -> delete -> smartInput
   * pipeline when collapsed.
   */
  commitTextInput(text: string, isPaste = false): void {
    if (!text) return;
    const { state } = this.view;
    if (state.readOnly || state.selection.ranges.length > 1) return;
    const sel = state.selection.main;
    const parseBars = this.parseBars();

    if (!sel.empty) {
      this.replaceSelection(text, isPaste);
      return;
    }

    const relPos = sel.head - this.active.region.contentFrom;

    if (isPaste) {
      const region = this.active.region;
      const tree =
        region.contentFrom < region.contentTo
          ? analyzeMathRegion(state, region, { parseAmbiguousBars: parseBars }).tree
          : undefined;
      const insertText = this.prepareCommittedText(text, relPos, true, tree);
      if (!insertText) return;
      const inTextOrRaw = tree ? isPosInTextOrRawSlot(tree, relPos) : false;
      const spaced = tree
        ? applyControlWordSeamSpacing(
            tree.source.slice(0, relPos),
            tree.source.slice(relPos),
            insertText,
            { skip: inTextOrRaw }
          )
        : { insert: insertText, cursorOffset: insertText.length };
      this.dispatchPlainInsert(sel.head, spaced.insert, "input.paste", spaced.cursorOffset);
      return;
    }

    if (!this.config.isSmartJumpTriggerDisabled?.()) {
      for (const jumpOpt of this.config.smartJumps) {
        if (tryExecuteSmartJumpTrigger(this.view, sel.head, text, jumpOpt, true)) return;
      }
    }

    if (tryExecuteSmartBackspaceTrigger(this.view, sel.head, text, this.config.smartBackspace, true)) {
      return;
    }

    if (tryExecuteSmartInputText(this.view, sel.head, text, this.config.smartInput)) return;

    if (text === "$" && this.tryExitInlineMathOnDollar(sel.head, parseBars)) return;

    const region = this.active.region;
    const tree =
      region.contentFrom < region.contentTo
        ? analyzeMathRegion(state, region, { parseAmbiguousBars: parseBars }).tree
        : undefined;
    const insertText = this.prepareCommittedText(text, relPos, text.length > 2, tree);
    if (!insertText) return;

    if (tree && (insertText.length > 1 || insertText.includes("\\"))) {
      const left = tree.source.slice(0, relPos);
      const right = tree.source.slice(relPos);
      const cmd = extractTrailingControlWord(left);
      const lead = extractLeadingAsciiLetters(insertText);
      const helpers = this.config.smartInput.getCompiledRules().helpers;
      const isKnown = (c: string): boolean => (helpers ? helpers.isKnownCommand(c) : isKnownCommand(c));
      const isPrefix = (c: string): boolean => (helpers ? helpers.isCommandPrefix(c) : isCommandPrefix(c));
      const allowLeftSpace = !(cmd && lead && !isKnown(cmd) && isPrefix(cmd + lead));
      const spaced = applyControlWordSeamSpacing(left, right, insertText, {
        allowLeftSpace,
        skip: isPosInTextOrRawSlot(tree, relPos),
      });
      this.dispatchPlainInsert(sel.head, spaced.insert, "input.type", spaced.cursorOffset);
      return;
    }

    this.dispatchPlainInsert(sel.head, insertText, "input.type");
  }

  /**
   * Typing `$` right before the closing delimiter of a non-empty inline formula exits the
   * formula cleanly instead of inserting a raw `$` that corrupts the math delimiters.
   */
  private tryExitInlineMathOnDollar(head: number, parseBars: boolean): boolean {
    const { region } = this.active;
    if (region.isBlock || !region.isClosed) return false;
    if (region.contentFrom >= region.contentTo || head !== region.contentTo) return false;

    const contentBefore = this.view.state.doc.sliceString(region.contentFrom, head);
    let backslashes = 0;
    for (let i = contentBefore.length - 1; i >= 0 && contentBefore[i] === "\\"; i--) {
      backslashes++;
    }
    if (backslashes % 2 === 1) return false;

    const tree = analyzeMathRegion(this.view.state, region, {
      parseAmbiguousBars: parseBars,
    }).tree;
    if (isPosInTextOrRawSlot(tree, head - region.contentFrom)) return false;

    this.view.dispatch({
      selection: { anchor: region.blockTo },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
    return true;
  }
}
