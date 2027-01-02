import { redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { matchesKeyEventCombo } from "../../input/keybindUtils";
import { findCaretStopIndex } from "../../visual/caretModel";
import { isImeComposingEvent } from "../editorRefresh";
import { tryExecuteSmartInputKeydown } from "../smartInput";
import { executeSmartJump } from "../smartJump";
import { clearTabstopsEffect, hasActiveTabstops } from "../tabstopField";
import {
  isVimInsertExitKeyEvent,
  resolveEffectiveVimMode,
  tryExitVimInsertFromVisualProxy,
} from "../vimMode";
import { MeasuredGeometry } from "./geometryMap";
import {
  VisualActiveContext,
  VisualBridgeConfig,
  VisualEditSession,
} from "./visualEditSession";
import { VisualNavigator } from "./visualNavigation";
import { isVisualMathActive } from "./visualRegionLocator";

export type UnhandledModifierDecision = "allow" | "paste" | "block";

const PURE_MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Meta",
  "Alt",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "OS",
]);

const MOD_ONLY_GLOBAL_KEYS = new Set([
  "p",
  "o",
  "f",
  "h",
  "g",
  "n",
  "t",
  "w",
  "s",
  ",",
  "q",
  "e",
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "=",
  "+",
  "-",
]);

const MOD_SHIFT_GLOBAL_KEYS = new Set(["f", "t", "i", "+", "="]);
const MOD_ALT_GLOBAL_KEYS = new Set(["arrowleft", "arrowright", "i"]);
const FUNCTION_KEY_RE = /^F([1-9]|1[0-2])$/;

/**
 * Classifies an unconsumed keydown event carrying Ctrl/Meta/Alt modifiers while the
 * visual math proxy holds focus:
 * - `"allow"`: pure modifiers, F1-F12, international AltGr / macOS Option character input,
 *   and whitelisted Obsidian/workspace global shortcuts.
 * - `"paste"`: `Mod+V` / `Mod+Shift+V` — stop propagation to the outer editor while
 *   preserving default behavior so the proxy textarea receives the native `paste` event.
 * - `"block"`: prevent default and stop propagation so unhandled editor hotkeys cannot
 *   mutate the hidden LaTeX source through the focus bridge.
 */
export function classifyUnhandledModifierKey(
  event: KeyboardEvent,
  isMac: boolean
): UnhandledModifierDecision {
  if (PURE_MODIFIER_KEYS.has(event.key) || FUNCTION_KEY_RE.test(event.key)) {
    return "allow";
  }

  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    return "allow";
  }

  const isCharOrDead = event.key.length === 1 || event.key === "Dead";
  const isAltGr =
    (event.ctrlKey && event.altKey && !event.metaKey) ||
    (typeof event.getModifierState === "function" && event.getModifierState("AltGraph"));
  if (isAltGr && isCharOrDead) return "allow";
  if (isMac && event.altKey && !event.ctrlKey && !event.metaKey && isCharOrDead) return "allow";

  const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const keyLower = event.key.toLowerCase();

  if (mod && !event.altKey && keyLower === "v") return "paste";

  if (keyLower === "tab" && !event.altKey && ((event.ctrlKey && !event.metaKey) || mod)) {
    return "allow";
  }
  if (mod && !event.altKey && !event.shiftKey && MOD_ONLY_GLOBAL_KEYS.has(keyLower)) {
    return "allow";
  }
  if (mod && event.shiftKey && !event.altKey && MOD_SHIFT_GLOBAL_KEYS.has(keyLower)) {
    return "allow";
  }
  if (mod && event.altKey && !event.shiftKey && MOD_ALT_GLOBAL_KEYS.has(keyLower)) {
    return "allow";
  }

  return "block";
}

/**
 * Returns true when Obsidian's capture-phase root `Scope` hotkey manager should be bypassed
 * while `.sl-visual-proxy` holds focus so the keydown reaches `VisualKeyboardController`
 * cleanly (letting whitelisted global shortcuts and F1-F12 continue to `app.scope`).
 */
export function shouldBypassObsidianRootScope(event: KeyboardEvent, isMac: boolean): boolean {
  if (isImeComposingEvent(event)) return false;
  if (PURE_MODIFIER_KEYS.has(event.key) || FUNCTION_KEY_RE.test(event.key)) return false;
  if (!event.ctrlKey && !event.metaKey && !event.altKey) return true;
  return classifyUnhandledModifierKey(event, isMac) !== "allow";
}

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
    private readonly returnFocus: () => void,
    private readonly isDestroyed?: () => boolean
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

  handleKeydown(event: KeyboardEvent, proxyComposing = false): void {
    if (isImeComposingEvent(event, this.view, proxyComposing)) return;
    const { state } = this.view;
    if (state.readOnly || state.selection.ranges.length > 1) return;

    const isMac = Boolean(this.config.isMac);
    if (this.handleGlobalShortcut(event, isMac)) return;
    if (this.navigator.handleShiftNavigation(event)) return;

    if (!state.selection.main.empty) {
      if (!this.handleSelectedKey(event, isMac)) {
        this.applyModifierKeyGuard(event, isMac);
      }
      return;
    }

    if (this.handleCollapsedTriggerKey(event, isMac)) return;
    if (this.handleCollapsedEditingKey(event)) return;
    this.applyModifierKeyGuard(event, isMac);
  }

  private consume(event: KeyboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  private applyModifierKeyGuard(event: KeyboardEvent, isMac: boolean): void {
    const decision = classifyUnhandledModifierKey(event, isMac);
    if (decision === "paste") {
      event.stopPropagation();
    } else if (decision === "block") {
      this.consume(event);
    }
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
      void this.session.copyOrCutSelectionAsync(keyLower === "x" ? "cut" : "copy", {
        isDestroyed: this.isDestroyed,
      });
      return true;
    }

    return false;
  }

  private handleSelectedKey(event: KeyboardEvent, isMac: boolean): boolean {
    const sel = this.view.state.selection.main;

    if (event.key === "Backspace" || event.key === "Delete") {
      this.consume(event);
      this.session.deleteSelection();
      return true;
    }
    if (this.config.smartBackspace.isEnabled?.() ?? true) {
      const bsKeybind = this.config.smartBackspace.getKeybind?.() ?? "Backspace";
      if (matchesKeyEventCombo(event, bsKeybind, "Backspace", isMac)) {
        this.consume(event);
        this.session.deleteSelection();
        return true;
      }
    }
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.consume(event);
      this.session.insertEnter();
      return true;
    }
    if (
      event.key === "Escape" ||
      (resolveEffectiveVimMode(this.view) === "insert" && isVimInsertExitKeyEvent(event))
    ) {
      this.consume(event);
      this.navigator.dispatchCursor(sel.head);
      return true;
    }
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.consume(event);
      if (!this.config.isSmartJumpTriggerDisabled?.()) {
        this.navigator.dispatchCursor(event.shiftKey ? sel.from : sel.to);
      }
      return true;
    }

    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;

    if (event.key === "ArrowLeft") {
      this.consume(event);
      this.navigator.dispatchCursor(sel.from);
      return true;
    }
    if (event.key === "ArrowRight") {
      this.consume(event);
      this.navigator.dispatchCursor(sel.to);
      return true;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      this.consume(event);
      const dir: -1 | 1 = event.key === "ArrowUp" ? -1 : 1;
      const edgeRel = (dir === -1 ? sel.from : sel.to) - this.active.region.contentFrom;
      this.navigator.moveVerticalFromIndex(findCaretStopIndex(this.active.stops, edgeRel), dir);
      return true;
    }
    if (event.key === "Home" || event.key === "End") {
      this.consume(event);
      const edgeRel = (event.key === "Home" ? sel.from : sel.to) - this.active.region.contentFrom;
      this.navigator.moveHomeEnd(
        findCaretStopIndex(this.active.stops, edgeRel),
        event.key === "End"
      );
      return true;
    }
    return false;
  }

  private handleCollapsedTriggerKey(event: KeyboardEvent, isMac: boolean): boolean {
    const parseBars = this.config.getParseAmbiguousBars();

    // SmartInput (hotkey / chord / confirm key) takes precedence over structural jump
    // when a rule matches the current context; unmatched keys fall through to jump/backspace.
    if (tryExecuteSmartInputKeydown(event, this.view, this.config.smartInput)) {
      return true;
    }

    if (tryExitVimInsertFromVisualProxy(event, this.view, this.returnFocus)) {
      return true;
    }

    if (
      event.key === "Escape" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      hasActiveTabstops(this.view.state)
    ) {
      this.consume(event);
      this.view.dispatch({ effects: clearTabstopsEffect.of(null) });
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
        if (
          afterHead < this.active.region.contentFrom ||
          afterHead > this.active.region.contentTo ||
          !isVisualMathActive(this.view.state)
        ) {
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

  private handleCollapsedEditingKey(event: KeyboardEvent): boolean {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    const relPos = this.view.state.selection.main.head - this.active.region.contentFrom;
    const curIdx = findCaretStopIndex(this.active.stops, relPos);

    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      this.consume(event);
      this.navigator.moveHorizontal(relPos, event.key === "ArrowLeft" ? -1 : 1);
      return true;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      this.consume(event);
      this.navigator.moveVerticalFromIndex(curIdx, event.key === "ArrowUp" ? -1 : 1);
      return true;
    }
    if (event.key === "Home" || event.key === "End") {
      this.consume(event);
      this.navigator.moveHomeEnd(curIdx, event.key === "End");
      return true;
    }
    if (event.key === "Enter") {
      this.consume(event);
      this.session.insertEnter();
      return true;
    }
    if (event.key === "Backspace") {
      this.consume(event);
      this.session.deleteBackwardFallback();
      return true;
    }
    if (event.key === "Delete") {
      this.consume(event);
      this.session.deleteForwardFallback();
      return true;
    }
    return false;
  }
}
