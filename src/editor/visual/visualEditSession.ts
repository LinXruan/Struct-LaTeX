import { EditorView } from "@codemirror/view";
import { isCommandPrefix, isKnownCommand } from "../../input/commandCatalog";
import {
  applyControlWordSeamSpacing,
  extractLeadingAsciiLetters,
} from "../../parser/lexicalSeam";
import { extractTrailingControlWord } from "../../parser/tokenizer";
import { isPosInTextOrRawSlot } from "../../visual/bracelessNormalizer";
import { CaretStop } from "../../visual/caretModel";
import { planVisualEnterInsert } from "../mathLinePolicy";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import {
  SmartBackspaceOptions,
  tryExecuteSmartBackspaceTrigger,
} from "../smartBackspace";
import { SmartInputProvider, tryExecuteSmartInputText } from "../smartInput";
import { SmartJumpOptions, tryExecuteSmartJumpTrigger } from "../smartJump";
import { writeClipboardText } from "./proxyInputProtocol";
import {
  executeVisualBackspace,
  executeVisualDeleteBackwardFallback,
  executeVisualDeleteForwardFallback,
} from "./visualDeleteActions";
import {
  executeVisualCopyOrCutAsync,
  executeVisualDeleteSelection,
  executeVisualReplaceSelection,
  executeVisualSelectAll,
  extractVisualCopyText,
  prepareVisualCommittedText,
} from "./visualSelectionActions";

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

/**
 * Coordinates document mutations, Enter handling, structural delete fallbacks, and the
 * text/trigger commit pipeline for an active visual math editing context.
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
    return executeVisualReplaceSelection(
      this.view,
      this.active.region,
      text,
      isPaste,
      this.parseBars()
    );
  }

  getCopyText(): string | null {
    return extractVisualCopyText(this.view.state, this.active.region, this.parseBars());
  }

  copyOrCutSelectionAsync(
    mode: "copy" | "cut",
    options?: {
      isDestroyed?: () => boolean;
      isViewDestroyed?: () => boolean;
      onAfterDelete?: () => void;
    }
  ): Promise<boolean> {
    return executeVisualCopyOrCutAsync(
      this.view,
      this.active.region,
      mode,
      this.parseBars(),
      this.config.writeClipboardText ?? writeClipboardText,
      options
    );
  }

  selectAll(returnFocus: () => void): void {
    executeVisualSelectAll(this.view, this.active.region, this.parseBars(), returnFocus);
  }

  insertEnter(): void {
    const { state } = this.view;
    if (state.readOnly || state.selection.ranges.length > 1) return;
    const sel = state.selection.main;
    const insert = planVisualEnterInsert(state, this.active.region, sel.to);
    if (insert === null) return;
    if (!sel.empty) {
      this.replaceSelection(insert, false);
      return;
    }
    this.dispatchPlainInsert(sel.head, insert);
  }

  deleteBackwardFallback(): void {
    executeVisualDeleteBackwardFallback(this.view, this.active.region, this.parseBars());
  }

  deleteForwardFallback(): void {
    executeVisualDeleteForwardFallback(this.view, this.active.region, this.parseBars());
  }

  backspace(): void {
    executeVisualBackspace(
      this.view,
      this.active.region,
      this.parseBars(),
      this.config.smartBackspace
    );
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

    const region = this.active.region;
    const relPos = sel.head - region.contentFrom;

    if (isPaste) {
      const tree =
        region.contentFrom < region.contentTo
          ? analyzeMathRegion(state, region, { parseAmbiguousBars: parseBars }).tree
          : undefined;
      const insertText = prepareVisualCommittedText(
        state,
        region,
        text,
        relPos,
        true,
        parseBars,
        tree
      );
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

    const tree =
      region.contentFrom < region.contentTo
        ? analyzeMathRegion(state, region, { parseAmbiguousBars: parseBars }).tree
        : undefined;
    const insertText = prepareVisualCommittedText(
      state,
      region,
      text,
      relPos,
      text.length > 2,
      parseBars,
      tree
    );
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
