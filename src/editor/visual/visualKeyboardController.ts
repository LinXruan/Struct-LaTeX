import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { matchesKeyEventCombo } from "../../input/keybindUtils";
import { findCaretStopIndex } from "../../visual/caretModel";
import { tryExecuteSmartInputKeydown } from "../smartInput";
import { executeSmartJump } from "../smartJump";
import { MeasuredGeometry } from "./geometryMap";
import { writeClipboardText } from "./proxyInputProtocol";
import {
  VisualActiveContext,
  VisualBridgeConfig,
  VisualEditSession,
} from "./visualEditSession";
import { VisualNavigator } from "./visualNavigation";

/**
 * Coordinates keyboard events originating from the visual proxy textarea across global shortcuts,
 * non-empty structural selections, smart jump/backspace/input triggers, and plain caret navigation.
 */
export class VisualKeyboardController {
  private readonly session: VisualEditSession;
  private readonly navigator: VisualNavigator;

  constructor(
    private readonly view: EditorView,
    private readonly active: VisualActiveContext,
    geom: MeasuredGeometry | null,
    private readonly config: VisualBridgeConfig,
    private readonly returnFocus: () => void
  ) {
    this.session = new VisualEditSession(view, active, config);
    this.navigator = new VisualNavigator(
      view,
      active,
      geom,
      config.getParseAmbiguousBars(),
      returnFocus
    );
  }

  handleKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.key === "Process") return;
    const { state } = this.view;
    if (state.readOnly || state.selection.ranges.length > 1) return;

    const isMac = Boolean(this.config.isMac);
    if (this.handleGlobalShortcut(event, isMac)) return;
    if (this.navigator.handleShiftNavigation(event)) return;

    if (!state.selection.main.empty) {
      this.handleSelectedKey(event, isMac);
      return;
    }

    if (this.handleCollapsedTriggerKey(event, isMac)) return;
    this.handleCollapsedEditingKey(event);
  }

  private consume(event: KeyboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  private handleGlobalShortcut(event: KeyboardEvent, isMac: boolean): boolean {
    const mod = isMac ? event.metaKey : event.ctrlKey;
    const keyLower = event.key.toLowerCase();

    if (mod && !event.altKey && keyLower === "z") {
      this.consume(event);
      if (event.shiftKey) redo(this.view);
      else undo(this.view);
      return true;
    }
    if (
      !isMac &&
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      keyLower === "y"
    ) {
      this.consume(event);
      redo(this.view);
      return true;
    }
    if (mod && !event.altKey && !event.shiftKey && keyLower === "a") {
      this.consume(event);
      this.session.selectAll(this.returnFocus);
      return true;
    }

    const sel = this.view.state.selection.main;
    if (
      mod &&
      !event.altKey &&
      !event.shiftKey &&
      !sel.empty &&
      (keyLower === "c" || keyLower === "x")
    ) {
      this.consume(event);
      const copied =
        keyLower === "x" ? this.session.cutSelection() : this.session.getCopyText();
      if (copied !== null) void writeClipboardText(copied);
      return true;
    }

    return false;
  }

  private handleSelectedKey(event: KeyboardEvent, isMac: boolean): void {
    const sel = this.view.state.selection.main;

    if (event.key === "Backspace" || event.key === "Delete") {
      this.consume(event);
      this.session.deleteSelection();
      return;
    }
    if (this.config.smartBackspace.isEnabled?.() ?? true) {
      const bsKeybind = this.config.smartBackspace.getKeybind?.() ?? "Backspace";
      if (matchesKeyEventCombo(event, bsKeybind, "Backspace", isMac)) {
        this.consume(event);
        this.session.deleteSelection();
        return;
      }
    }
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.consume(event);
      this.session.insertEnter();
      return;
    }
    if (event.key === "Escape") {
      this.consume(event);
      this.navigator.dispatchCursor(sel.head);
      return;
    }
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.consume(event);
      if (!this.config.isSmartJumpTriggerDisabled?.()) {
        this.navigator.dispatchCursor(event.shiftKey ? sel.from : sel.to);
      }
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;

    if (event.key === "ArrowLeft") {
      this.consume(event);
      this.navigator.dispatchCursor(sel.from);
    } else if (event.key === "ArrowRight") {
      this.consume(event);
      this.navigator.dispatchCursor(sel.to);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      this.consume(event);
      const dir: -1 | 1 = event.key === "ArrowUp" ? -1 : 1;
      const edgeRel = (dir === -1 ? sel.from : sel.to) - this.active.region.contentFrom;
      this.navigator.moveVerticalFromIndex(findCaretStopIndex(this.active.stops, edgeRel), dir);
    } else if (event.key === "Home" || event.key === "End") {
      this.consume(event);
      const edgeRel = (event.key === "Home" ? sel.from : sel.to) - this.active.region.contentFrom;
      this.navigator.moveHomeEnd(
        findCaretStopIndex(this.active.stops, edgeRel),
        event.key === "End"
      );
    }
  }

  private handleCollapsedTriggerKey(event: KeyboardEvent, isMac: boolean): boolean {
    const parseBars = this.config.getParseAmbiguousBars();

    // SmartInput (hotkey / chord / confirm key) takes precedence over structural jump
    // when a rule matches the current context; unmatched keys fall through to jump/backspace.
    if (tryExecuteSmartInputKeydown(event, this.view, this.config.smartInput)) {
      return true;
    }

    if (!this.config.isSmartJumpTriggerDisabled?.()) {
      for (const jumpOpt of this.config.smartJumps) {
        if (!(jumpOpt.isEnabled?.() ?? true)) continue;
        const defaultKb = jumpOpt.defaultKeybind ?? "Tab";
        const keybind = jumpOpt.getKeybind?.() ?? defaultKb;
        if (!matchesKeyEventCombo(event, keybind, defaultKb, isMac)) continue;

        this.consume(event);
        executeSmartJump(this.view, parseBars, jumpOpt.mode ?? "rightSingle", true);
        const afterHead = this.view.state.selection.main.head;
        if (afterHead < this.active.region.contentFrom || afterHead > this.active.region.contentTo) {
          this.returnFocus();
        }
        return true;
      }
    }

    if (this.config.smartBackspace.isEnabled?.() ?? true) {
      const bsKeybind = this.config.smartBackspace.getKeybind?.() ?? "Backspace";
      if (matchesKeyEventCombo(event, bsKeybind, "Backspace", isMac)) {
        this.consume(event);
        this.session.backspace();
        return true;
      }
    }

    // Never let unhandled Tab / Shift+Tab escape the hidden proxy textarea to UI chrome
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.consume(event);
      return true;
    }

    return false;
  }

  private handleCollapsedEditingKey(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const relPos = this.view.state.selection.main.head - this.active.region.contentFrom;
    const curIdx = findCaretStopIndex(this.active.stops, relPos);

    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      this.consume(event);
      this.navigator.moveHorizontal(relPos, event.key === "ArrowLeft" ? -1 : 1);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      this.consume(event);
      this.navigator.moveVerticalFromIndex(curIdx, event.key === "ArrowUp" ? -1 : 1);
    } else if (event.key === "Home" || event.key === "End") {
      this.consume(event);
      this.navigator.moveHomeEnd(curIdx, event.key === "End");
    } else if (event.key === "Enter") {
      this.consume(event);
      this.session.insertEnter();
    } else if (event.key === "Backspace") {
      this.consume(event);
      this.session.deleteBackwardFallback();
    } else if (event.key === "Delete") {
      this.consume(event);
      this.session.deleteForwardFallback();
    }
  }
}
