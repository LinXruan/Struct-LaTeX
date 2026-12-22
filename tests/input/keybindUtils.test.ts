import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { tryExecuteSmartInputKeydown } from "../../src/editor/smartInput";
import {
  expandPlatformComboVariants,
  isValidConfirmKey,
  KeyEventLike,
  matchesKeyEventCombo,
  normalizeComboForPlatform,
  normalizeHotkey,
  normalizeKeyCombo,
  resolveFeatureKeybind,
  textCharToConfirmKey,
} from "../../src/input/keybindUtils";
import { compileRules } from "../../src/input/ruleCompiler";
import { InputRule } from "../../src/input/types";

function makeKeyEvent(
  key: string,
  mods: Partial<Pick<KeyEventLike, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code">> = {}
): KeyboardEvent {
  let prevented = false;
  let stopped = false;
  return {
    key,
    code: mods.code ?? "",
    ctrlKey: mods.ctrlKey ?? false,
    metaKey: mods.metaKey ?? false,
    altKey: mods.altKey ?? false,
    shiftKey: mods.shiftKey ?? false,
    isComposing: false,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    get propagationStopped() {
      return stopped;
    },
  } as unknown as KeyboardEvent;
}

function makeMockView(doc: string, cursor: number): {
  view: EditorView;
  getState: () => EditorState;
} {
  let state = EditorState.create({ doc, selection: { anchor: cursor } });
  const view = {
    get state() {
      return state;
    },
    composing: false,
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  return { view, getState: () => state };
}

describe("Keybind Utils — Plus Key & Cross-Platform Ctrl/Mod Matching", () => {
  it("parses literal '+' as main key while rejecting malformed plus combos", () => {
    assert.equal(normalizeKeyCombo("+"), "+");
    assert.equal(normalizeKeyCombo(" + "), "+");
    assert.equal(normalizeKeyCombo("Ctrl++"), "Ctrl++");
    assert.equal(normalizeKeyCombo("mod+shift++"), "Mod+Shift++");
    assert.equal(normalizeKeyCombo("++"), null);
    assert.equal(normalizeKeyCombo("Ctrl+"), null);
    assert.equal(normalizeKeyCombo("Mod+++"), null);
  });

  it("normalizes Ctrl to Mod on non-macOS while keeping Ctrl distinct on macOS", () => {
    assert.equal(normalizeComboForPlatform("Ctrl+E", false), "Mod+E");
    assert.equal(normalizeComboForPlatform("Ctrl+Shift+Space", false), "Mod+Shift+Space");
    assert.equal(normalizeComboForPlatform("Ctrl++", false), "Mod++");
    assert.equal(normalizeComboForPlatform("Ctrl+E", true), "Ctrl+E");
    assert.equal(normalizeComboForPlatform("Mod+E", true), "Mod+E");

    assert.deepEqual(expandPlatformComboVariants("Mod+E", false), ["Mod+E", "Ctrl+E"]);
    assert.deepEqual(expandPlatformComboVariants("Mod+E", true), ["Mod+E"]);
    assert.deepEqual(expandPlatformComboVariants("Alt+E", false), ["Alt+E"]);
  });

  it("matches Ctrl+ feature keybinds on Windows/Linux and distinguishes Cmd vs Ctrl on macOS", () => {
    const winCtrlE = makeKeyEvent("e", { ctrlKey: true });
    assert.equal(matchesKeyEventCombo(winCtrlE, "Ctrl+E", "Tab", false), true);
    assert.equal(matchesKeyEventCombo(winCtrlE, "Mod+E", "Tab", false), true);

    const winCtrlSpace = makeKeyEvent(" ", { code: "Space", ctrlKey: true });
    assert.equal(matchesKeyEventCombo(winCtrlSpace, "Ctrl+Space", "Tab", false), true);

    const winCtrlPlus = makeKeyEvent("+", { ctrlKey: true });
    assert.equal(matchesKeyEventCombo(winCtrlPlus, "Ctrl++", "Tab", false), true);

    const macCtrlE = makeKeyEvent("e", { ctrlKey: true });
    const macCmdE = makeKeyEvent("e", { metaKey: true });
    assert.equal(matchesKeyEventCombo(macCtrlE, "Ctrl+E", "Tab", true), true);
    assert.equal(matchesKeyEventCombo(macCmdE, "Ctrl+E", "Tab", true), false);
    assert.equal(matchesKeyEventCombo(macCmdE, "Mod+E", "Tab", true), true);
  });

  it("dispatches Ctrl+ hotkey, confirm-key, and 2-step chord rules on Windows", () => {
    const rules: InputRule[] = [
      {
        id: "hk-ctrl-e",
        name: "Ctrl+E hotkey",
        group: "test",
        type: "text",
        enabled: true,
        scope: "any",
        triggerMode: "hotkey",
        hotkey: "Ctrl+E",
        trigger: "",
        replacement: "\\epsilon",
      },
      {
        id: "confirm-ctrl-space",
        name: "Ctrl+Space confirm",
        group: "test",
        type: "text",
        enabled: true,
        scope: "any",
        triggerMode: "confirm",
        confirmKey: "Ctrl+Space",
        trigger: "al",
        replacement: "\\alpha",
      },
      {
        id: "chord-ctrl-k-ctrl-f",
        name: "Ctrl+K Ctrl+F chord",
        group: "test",
        type: "text",
        enabled: true,
        scope: "any",
        triggerMode: "hotkey",
        hotkey: "Ctrl+K Ctrl+F",
        trigger: "",
        replacement: "\\frac{$0}{}",
      },
    ];
    const compiled = compileRules(rules);
    const provider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex" as const,
      isMac: false,
    };

    // Single hotkey: Ctrl+E
    const hk = makeMockView("$|$".replace("|", ""), 1);
    assert.equal(tryExecuteSmartInputKeydown(makeKeyEvent("e", { ctrlKey: true }), hk.view, provider), true);
    assert.equal(hk.getState().doc.toString(), "$\\epsilon$");

    // Confirm key: `al` + Ctrl+Space
    const cf = makeMockView("$al$", 3);
    assert.equal(
      tryExecuteSmartInputKeydown(makeKeyEvent(" ", { code: "Space", ctrlKey: true }), cf.view, provider),
      true
    );
    assert.equal(cf.getState().doc.toString(), "$\\alpha$");

    // 2-step chord: Ctrl+K then Ctrl+F
    const ch = makeMockView("$$", 1);
    assert.equal(tryExecuteSmartInputKeydown(makeKeyEvent("k", { ctrlKey: true }), ch.view, provider), true);
    assert.equal(tryExecuteSmartInputKeydown(makeKeyEvent("f", { ctrlKey: true }), ch.view, provider), true);
    assert.equal(ch.getState().doc.toString(), "$\\frac{}{}$");

    // On macOS, Cmd+E must NOT trigger a Ctrl+E rule
    const mac = makeMockView("$$", 1);
    assert.equal(
      tryExecuteSmartInputKeydown(makeKeyEvent("e", { metaKey: true }), mac.view, {
        ...provider,
        isMac: true,
      }),
      false
    );
  });

  it("falls back to physical event.code when event.key is Unidentified (Android external keyboard)", () => {
    assert.equal(matchesKeyEventCombo(makeKeyEvent("Unidentified", { code: "Tab" }), "Tab", "Tab"), true);
    assert.equal(matchesKeyEventCombo(makeKeyEvent("Unidentified", { code: "Space" }), "Space", "Tab"), true);
    assert.equal(matchesKeyEventCombo(makeKeyEvent("Unidentified", { code: "Enter" }), "Enter", "Tab"), true);
    assert.equal(matchesKeyEventCombo(makeKeyEvent("Unidentified", { code: "NumpadEnter" }), "Enter", "Tab"), true);
    assert.equal(
      matchesKeyEventCombo(makeKeyEvent("Unidentified", { code: "Tab", shiftKey: true }), "Shift+Tab", "Tab"),
      true
    );
    // Non-control keys under Unidentified remain ignored
    assert.equal(matchesKeyEventCombo(makeKeyEvent("Unidentified", { code: "KeyA" }), "A", "Tab"), false);
  });

  it("maps committed text characters to canonical confirm-key names", () => {
    assert.equal(textCharToConfirmKey(" "), "Space");
    assert.equal(textCharToConfirmKey("\n"), "Enter");
    assert.equal(textCharToConfirmKey("\r"), "Enter");
    assert.equal(textCharToConfirmKey("\t"), "Tab");
    assert.equal(textCharToConfirmKey(";"), ";");
    assert.equal(textCharToConfirmKey("a"), "A");
    assert.equal(textCharToConfirmKey(""), null);
    assert.equal(textCharToConfirmKey("ab"), null);
  });

  it("normalizes single space key ' ' to 'Space' while rejecting empty or multi-whitespace strings (Bug 2.14)", () => {
    assert.equal(normalizeKeyCombo(" "), "Space");
    assert.equal(normalizeHotkey(" "), "Space");
    assert.equal(isValidConfirmKey(" "), true);
    assert.equal(resolveFeatureKeybind(" ", "Tab"), "Space");

    for (const blank of ["", "   ", "\t", "\n"]) {
      assert.equal(normalizeKeyCombo(blank), null);
      assert.equal(normalizeHotkey(blank), null);
      assert.equal(isValidConfirmKey(blank), false);
      assert.equal(resolveFeatureKeybind(blank, "Tab"), "Tab");
    }
  });
});
