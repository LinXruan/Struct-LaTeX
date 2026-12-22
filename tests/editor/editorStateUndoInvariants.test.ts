import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorSelection, Facet } from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { clearPendingChord } from "../../src/editor/smartInput";
import { createDefaultRules } from "../../src/input/defaultRules";
import { TriggerRule } from "../../src/input/triggerTypes";
import { InputRule } from "../../src/input/types";
import { createEditorHarness } from "../helpers/editorHarness";
import { createRng } from "../helpers/fuzzGenerator";

function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

describe("PLAN 76 — CM6 Multi-Step State & Undo/Redo Invariants", () => {
  it("completes write -> auto-pair -> auto-delim expand -> jump -> structural delete -> shrink -> full Undo/Redo", () => {
    const h = createEditorHarness({ doc: "", cursor: 0 });
    assert.equal(h.undoDepth(), 0);

    // 1. `$` auto-pairs to `$|$`
    h.typeText("$");
    assert.equal(h.getDoc(), "$$");
    assert.equal(h.getCursor(), 1);

    // 2. `;(` auto-pairs to `$(|)$`
    h.typeText(";");
    h.typeText("(");
    assert.equal(h.getDoc(), "$()$");
    assert.equal(h.getCursor(), 2);

    // 3. `/` expands to `\frac{}{}` and autoDelim expands `(...)` -> `\left(...\right)`
    h.typeText("/");
    assert.equal(h.getDoc(), "$\\left(\\frac{}{}\\right)$");
    assert.equal(h.getCursor(), "$\\left(\\frac{".length);
    const depthAfterExpand = h.undoDepth();

    // 4. Undo once reverts ONLY autoDelim expansion, leaving plain `(\frac{}{})`
    assert.equal(h.undo(), true);
    assert.equal(h.getDoc(), "$(\\frac{}{})$");
    assert.equal(h.undoDepth(), depthAfterExpand - 1);
    assert.equal(h.redo(), true);
    assert.equal(h.getDoc(), "$\\left(\\frac{}{}\\right)$");

    // 5. Type numerator `a`, Tab jump to denominator (pure jump MUST NOT increase undoDepth!)
    h.typeText("a");
    const depthBeforeJump1 = h.undoDepth();
    const jump1 = h.pressKey("Tab");
    assert.equal(jump1.handledByPlugin, true);
    assert.equal(h.undoDepth(), depthBeforeJump1);
    assert.equal(h.getCursor(), "$\\left(\\frac{a}{".length);

    // 6. Type denominator `b`, Tab jump past `\frac{a}{b}` (pure jump MUST NOT increase undoDepth!)
    h.typeText("b");
    const depthBeforeJump2 = h.undoDepth();
    const jump2 = h.pressKey("Tab");
    assert.equal(jump2.handledByPlugin, true);
    assert.equal(h.undoDepth(), depthBeforeJump2);
    assert.equal(h.getCursor(), "$\\left(\\frac{a}{b}".length);

    // 7. Smart Backspace deletes `\frac{a}{b}` atomically, and autoDelim shrinks `\left(\right)` -> `()`
    const delRes = h.pressKey("Backspace");
    assert.equal(delRes.handledByPlugin, true);
    assert.equal(h.getDoc(), "$()$");
    assert.equal(h.getCursor(), 2);

    // 8. Undo once reverts shrink (`\left(\right)`), undo again restores `\frac{a}{b}`!
    assert.equal(h.undo(), true);
    assert.equal(h.getDoc(), "$\\left(\\right)$");
    assert.equal(h.undo(), true);
    assert.equal(h.getDoc(), "$\\left(\\frac{a}{b}\\right)$");

    // 9. Redo forward back to `$()$` then unwind all the way to `""` and replay forward
    while (h.redo()) {
      // replay to tip
    }
    assert.equal(h.getDoc(), "$()$");
    const finalDoc = h.getDoc();

    let undoSteps = 0;
    while (h.undo()) {
      undoSteps++;
      assert.ok(undoSteps < 50, "Undo loop should terminate");
    }
    assert.equal(h.getDoc(), "");
    assert.equal(h.undoDepth(), 0);

    let redoSteps = 0;
    while (h.redo()) {
      redoSteps++;
      assert.ok(redoSteps < 50, "Redo loop should terminate");
    }
    assert.equal(h.getDoc(), finalDoc);
    assert.equal(h.redoDepth(), 0);
  });

  it("enforces undo-stack purity across all 4 jump modes and both move/insert math exits", () => {
    const h = createEditorHarness({ doc: "lead $a + \\left(\\frac{x+y}{z+w}\\right) + b$ tail", cursor: 6 });
    // Create 2 isolated undoable edits so after 1 undo both undoDepth > 0 and redoDepth > 0
    h.typeText(";");
    h.typeText("a"); // isolated: `\alpha`
    h.typeText(";");
    h.typeText("b"); // isolated: `\beta`
    assert.equal(h.undo(), true);
    const baseUndo = h.undoDepth();
    const baseRedo = h.redoDepth();
    assert.ok(baseUndo > 0 && baseRedo > 0);

    // Pure jumps across all 4 directions never touch undoDepth or wipe redoDepth
    assert.equal(h.pressKey("Tab").handledByPlugin, true);
    assert.equal(h.pressKey("Tab", { ctrlKey: true }).handledByPlugin, true);
    assert.equal(h.pressKey("Tab", { shiftKey: true }).handledByPlugin, true);
    assert.equal(h.pressKey("Tab", { ctrlKey: true, shiftKey: true }).handledByPlugin, true);
    assert.equal(h.undoDepth(), baseUndo);
    assert.equal(h.redoDepth(), baseRedo);

    // Non-inserting right exit (space already exists before `tail`) preserves undoDepth & redoDepth
    h.setCursor(h.getDoc().indexOf("$ tail"));
    assert.equal(h.pressKey("Tab").handledByPlugin, true);
    assert.equal(h.getCursor(), h.getDoc().indexOf("tail"));
    assert.equal(h.undoDepth(), baseUndo);
    assert.equal(h.redoDepth(), baseRedo);

    // Inserting right exit (tight inline math at EOF) adds exactly 1 isolated undo step
    const tight = createEditorHarness({ doc: "$x$", cursor: 2 });
    assert.equal(tight.undoDepth(), 0);
    assert.equal(tight.pressKey("Tab").handledByPlugin, true);
    assert.equal(tight.getDoc(), "$x$ ");
    assert.equal(tight.getCursor(), 4);
    assert.equal(tight.undoDepth(), 1);
    assert.equal(tight.undo(), true);
    assert.equal(tight.getDoc(), "$x$");
    assert.equal(tight.getCursor(), 2);

    // Inserting line-1 left exit on block math is a single isolated undo step
    const blockLeft = createEditorHarness({ doc: "$$\nx\n$$", cursor: 3 });
    assert.equal(blockLeft.pressKey("Tab", { shiftKey: true }).handledByPlugin, true);
    assert.equal(blockLeft.getDoc(), "\n$$\nx\n$$");
    assert.equal(blockLeft.getCursor(), 0);
    assert.equal(blockLeft.undoDepth(), 1);
    assert.equal(blockLeft.undo(), true);
    assert.equal(blockLeft.getDoc(), "$$\nx\n$$");

    // autoDelim direction modes (`expand`, `shrink`, `off`) isolate expand vs shrink cleanly
    const expandOnly = createEditorHarness({ doc: "$()$", cursor: 2, autoSizeParens: "expand" });
    expandOnly.typeText("/");
    assert.equal(expandOnly.getDoc(), "$\\left(\\frac{}{}\\right)$");
    expandOnly.setCursor(expandOnly.getDoc().indexOf("\\right)"));
    expandOnly.pressKey("Backspace");
    assert.equal(expandOnly.getDoc(), "$\\left(\\right)$");

    const shrinkOnly = createEditorHarness({ doc: "$()$", cursor: 2, autoSizeParens: "shrink" });
    shrinkOnly.typeText("/");
    assert.equal(shrinkOnly.getDoc(), "$(\\frac{}{})$");

    const offMode = createEditorHarness({ doc: "$()$", cursor: 2, autoSizeParens: "off" });
    offMode.typeText("/");
    assert.equal(offMode.getDoc(), "$(\\frac{}{})$");
  });

  it("commits jump and delete triggers as single atomic isolated undo steps", () => {
    const jumpRight: TriggerRule = {
      id: "trig-jk",
      name: "jk jump",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "jk",
    };
    const jumpLeft: TriggerRule = {
      id: "trig-hj",
      name: "hj left",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "hj",
    };
    const delTrig: TriggerRule = {
      id: "trig-dd",
      name: "dd delete",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "dd",
    };

    // 1. Trigger jump exiting tight inline math: deletes trigger char + inserts trailing space in 1 step
    const hExit = createEditorHarness({
      doc: "$xj$",
      cursor: 3,
      jumpTriggers: { rightSingle: [jumpRight], leftSingle: [jumpLeft] },
    });
    assert.equal(hExit.typeText("k").handledByPlugin, true);
    assert.equal(hExit.getDoc(), "$x$ ");
    assert.equal(hExit.getCursor(), 4);
    assert.equal(hExit.undoDepth(), 1);
    assert.equal(hExit.undo(), true);
    assert.equal(hExit.getDoc(), "$xj$");
    assert.equal(hExit.getCursor(), 3);

    // 2. Left trigger jump exiting tight inline math `foo$h$` + `j`
    const hLeft = createEditorHarness({
      doc: "foo$h$",
      cursor: 5,
      jumpTriggers: { leftSingle: [jumpLeft] },
    });
    assert.equal(hLeft.typeText("j").handledByPlugin, true);
    assert.equal(hLeft.getDoc(), "foo $$");
    assert.equal(hLeft.getCursor(), 3);
    assert.equal(hLeft.undoDepth(), 1);
    assert.equal(hLeft.undo(), true);
    assert.equal(hLeft.getDoc(), "foo$h$");

    // 3. Delete trigger on structural fraction + last-token full-block cleanup
    const hDel = createEditorHarness({
      doc: "$\\frac{a}{b}d$",
      cursor: 13,
      deleteTriggers: [delTrig],
    });
    assert.equal(hDel.typeText("d").handledByPlugin, true);
    assert.equal(hDel.getDoc(), "$$");
    assert.equal(hDel.undoDepth(), 1);
    assert.equal(hDel.undo(), true);
    assert.equal(hDel.getDoc(), "$\\frac{a}{b}d$");

    const hClean = createEditorHarness({
      doc: "$d$",
      cursor: 2,
      deleteTriggers: [delTrig],
    });
    assert.equal(hClean.typeText("d").handledByPlugin, true);
    assert.equal(hClean.getDoc(), "");
    assert.equal(hClean.undoDepth(), 1);
    assert.equal(hClean.undo(), true);
    assert.equal(hClean.getDoc(), "$d$");
  });

  it("handles IME compose commit fallback cleanly and never lets expired chords swallow Escape", async () => {
    const chordAndConfirmRules: InputRule[] = [
      {
        id: "chord-ctrl-k-f",
        name: "Chord frac",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Ctrl+K F",
        trigger: "",
        replacement: "\\frac{$0}{}",
      },
      {
        id: "confirm-space-alpha",
        name: "Space alpha",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        confirmKey: "Space",
        trigger: "alp",
        replacement: "\\alpha",
      },
      ...createDefaultRules("zh"),
    ];

    const h = createEditorHarness({ doc: "$(x + )$", cursor: 6, rules: chordAndConfirmRules });

    // 1. IME compose commit `"sum"` expands via microtask AND triggers autoDelim expand
    await h.commitCompose("sum");
    assert.equal(h.getDoc(), "$\\left(x + \\sum\\right)$");
    assert.equal(h.undo(), true); // reverts autoDelim
    assert.equal(h.getDoc(), "$(x + \\sum)$");
    assert.equal(h.undo(), true); // reverts microtask smartInput rewrite
    assert.equal(h.getDoc(), "$(x + sum)$");
    assert.equal(h.undo(), true); // reverts raw compose commit
    assert.equal(h.getDoc(), "$(x + )$");

    // 1b. IME compose commit `"alp "` triggers Space confirm rule via microtask
    await h.commitCompose("alp ");
    assert.equal(h.getDoc(), "$(x + \\alpha)$");
    assert.equal(h.undo(), true);
    assert.equal(h.getDoc(), "$(x + alp )$");
    assert.equal(h.undo(), true);
    assert.equal(h.getDoc(), "$(x + )$");

    // 2. Active chord executes cleanly (`Ctrl+K` then `F`) and also cancels on `Escape`
    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    assert.equal(h.pressKey("f").handledByPlugin, true);
    assert.equal(h.getDoc(), "$\\left(x + \\frac{}{}\\right)$");
    assert.equal(h.undo(), true); // reverts autoDelim
    assert.equal(h.undo(), true); // reverts chord insertion
    assert.equal(h.getDoc(), "$(x + )$");

    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    const activeEsc = h.pressKey("Escape");
    assert.equal(activeEsc.handledByPlugin, true);
    assert.equal(activeEsc.defaultPrevented, true);

    // 3. Expired chord prefix MUST NOT swallow Escape (PLAN 76 bugfix regression)
    const origNow = Date.now;
    let fakeNow = 100_000;
    Date.now = () => fakeNow;
    try {
      assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
      fakeNow += 5_000; // exceeds CHORD_TIMEOUT_MS (1200ms)
      const expiredEsc = h.pressKey("Escape");
      assert.equal(expiredEsc.handledByPlugin, false);
      assert.equal(expiredEsc.defaultPrevented, false);
    } finally {
      Date.now = origNow;
    }
  });

  it("preserves cursor bounds, surrogate safety, jump purity, and full undo/redo invertibility under randomized editing walks", () => {
    const rng = createRng(0x7601);
    const jumpTrig: TriggerRule = {
      id: "rz-jk",
      name: "jk",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "jk",
    };
    const delTrig: TriggerRule = {
      id: "rz-dd",
      name: "dd",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "dd",
    };
    const initialDocs = [
      "",
      "$x$",
      "$(a+b)$",
      "$$\n\\frac{x}{y}\n$$",
      "> [!note]\n> $(x)$",
      "| Col |\n| --- |\n| $x$ |",
    ];
    const inputs = [
      "$",
      ";",
      "(",
      "|",
      "/",
      "^",
      "_",
      "a",
      "x",
      " ",
      "s",
      "u",
      "m",
      "j",
      "k",
      "d",
      "α",
      "ℝ",
    ];

    for (let session = 0; session < 60; session++) {
      const startDoc = rng.pick(initialDocs);
      const startCursor = rng.int(0, startDoc.length);
      const h = createEditorHarness({
        doc: startDoc,
        cursor: startCursor,
        nested: rng.chance(0.5),
        autoSizeParens: rng.pick(["both", "expand", "shrink", "off"] as const),
        dialect: rng.pick(["latex", "unicode", "raw"] as const),
        jumpTriggers: { rightSingle: [jumpTrig] },
        deleteTriggers: [delTrig],
      });

      for (let step = 0; step < 30; step++) {
        const roll = rng.int(0, 9);
        const docBefore = h.getDoc();
        const depthBefore = h.undoDepth();

        if (roll <= 4) {
          h.typeText(rng.pick(inputs));
        } else if (roll === 5) {
          h.pressKey("Backspace");
        } else if (roll === 6 || roll === 7) {
          const modeRoll = rng.int(0, 3);
          const keyOpts =
            modeRoll === 0
              ? {}
              : modeRoll === 1
                ? { ctrlKey: true }
                : modeRoll === 2
                  ? { shiftKey: true }
                  : { ctrlKey: true, shiftKey: true };
          h.pressKey("Tab", keyOpts);
          if (h.getDoc() === docBefore) {
            assert.equal(h.undoDepth(), depthBefore, `Pure jump polluted undoDepth in session ${session}`);
          }
        } else if (roll === 8) {
          const curDoc = h.getDoc();
          let pos = rng.int(0, curDoc.length);
          // Avoid placing cursor inside a surrogate pair
          if (pos > 0 && pos < curDoc.length) {
            const prev = curDoc.charCodeAt(pos - 1);
            if (prev >= 0xd800 && prev <= 0xdbff) pos++;
          }
          h.setCursor(pos);
        } else {
          if (rng.chance(0.5)) h.undo();
          else h.redo();
        }

        const docAfter = h.getDoc();
        const cursorAfter = h.getCursor();
        assert.ok(cursorAfter >= 0 && cursorAfter <= docAfter.length, "Cursor out of bounds");
        assert.equal(hasLoneSurrogate(docAfter), false, "Corrupted UTF-16 surrogate pair");
      }

      // Full history unwind/replay invariant: every transaction sequence is cleanly invertible
      while (h.redo()) {
        // advance to tip
      }
      const tipDoc = h.getDoc();
      let safety = 0;
      while (h.undo()) {
        safety++;
        assert.ok(safety < 200, "Undo unwind did not terminate");
      }
      assert.equal(h.getDoc(), startDoc, `Full undo failed to restore initial doc in session ${session}`);
      while (h.redo()) {
        safety--;
        assert.ok(safety >= -200, "Redo replay did not terminate");
      }
      assert.equal(h.getDoc(), tipDoc, `Full redo failed to restore tip doc in session ${session}`);
    }
  });

  it("clears pending chords on cursor/doc change, state early-returns, blur, and clearPendingChord without breaking modifier chords (BUG 4.4)", () => {
    const chordRules: InputRule[] = [
      {
        id: "chord-k-f",
        name: "Chord Ctrl+K F",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Ctrl+K F",
        trigger: "",
        replacement: "\\frac{$0}{}",
      },
      {
        id: "chord-k-ctrl-g",
        name: "Chord Ctrl+K Ctrl+G",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Ctrl+K Ctrl+G",
        trigger: "",
        replacement: "\\gamma",
      },
    ];

    const h = createEditorHarness({ doc: "$a + b$", cursor: 6, rules: chordRules });

    // 1. Lone modifier key (`Control`) between chord steps MUST preserve pending chord
    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    assert.equal(h.pressKey("Control", { ctrlKey: true }).handledByPlugin, false);
    assert.equal(h.pressKey("g", { ctrlKey: true }).handledByPlugin, true);
    assert.equal(h.getDoc(), "$a + b\\gamma$");
    assert.equal(h.undo(), true);
    assert.equal(h.getDoc(), "$a + b$");

    // 2. Cursor move invalidates pending chord (Escape is not swallowed and F does not fire)
    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    h.setCursor(2);
    assert.equal(h.pressKey("f").handledByPlugin, false);
    assert.equal(h.getDoc(), "$a + b$");

    // 3. Doc edit invalidates pending chord
    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    h.typeText("z");
    assert.equal(h.pressKey("f").handledByPlugin, false);
    assert.equal(h.getDoc(), "$az + b$");
    assert.equal(h.undo(), true);

    // 4. readOnly early-return clears pending chord even after readOnly is lifted
    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    h.setReadOnly(true);
    assert.equal(h.pressKey("f").handledByPlugin, false);
    h.setReadOnly(false);
    assert.equal(h.pressKey("f").handledByPlugin, false);
    assert.equal(h.getDoc(), "$a + b$");

    // 5. view.composing & event.isComposing early-returns clear pending chord
    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    h.setComposing(true);
    assert.equal(h.pressKey("f").handledByPlugin, false);
    h.setComposing(false);
    assert.equal(h.pressKey("f").handledByPlugin, false);

    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    assert.equal(h.pressKey("f", { isComposing: true }).handledByPlugin, false);
    assert.equal(h.pressKey("f").handledByPlugin, false);

    // 6. Non-empty selection & multi-cursor clear pending chord
    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    h.setSelection(EditorSelection.single(1, 3));
    assert.equal(h.pressKey("f").handledByPlugin, false);
    h.setCursor(2);
    assert.equal(h.pressKey("f").handledByPlugin, false);

    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    h.setSelection(EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(5)]));
    assert.equal(h.pressKey("f").handledByPlugin, false);
    h.setCursor(2);
    assert.equal(h.pressKey("f").handledByPlugin, false);

    // 7. Explicit `clearPendingChord(view)` clears pending chord immediately
    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    clearPendingChord(h.view);
    assert.equal(h.pressKey("Escape").handledByPlugin, false);
    assert.equal(h.pressKey("f").handledByPlugin, false);
    assert.equal(h.getDoc(), "$a + b$");

    // 8. DOM `blur` handler and focus-loss `updateListener` both clear pending chord
    type BlurEntry = { plugin: { domEventHandlers?: { blur?: (ev: FocusEvent, v: EditorView) => void } } };
    const pluginFacet = (
      EditorView.domEventHandlers({}) as unknown as {
        extension: Array<{ facet: Facet<unknown, readonly BlurEntry[]> }>;
      }
    ).extension[0].facet;

    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    for (const entry of h.getState().facet(pluginFacet)) {
      entry.plugin.domEventHandlers?.blur?.({} as FocusEvent, h.view);
    }
    assert.equal(h.pressKey("Escape").handledByPlugin, false);
    assert.equal(h.pressKey("f").handledByPlugin, false);

    assert.equal(h.pressKey("k", { ctrlKey: true }).handledByPlugin, true);
    const focusLossUpdate = {
      view: h.view,
      state: h.getState(),
      startState: h.getState(),
      transactions: [],
      docChanged: false,
      selectionSet: false,
      focusChanged: true,
    } as unknown as ViewUpdate;
    for (const listener of h.getState().facet(EditorView.updateListener)) {
      listener(focusLossUpdate);
    }
    assert.equal(h.pressKey("Escape").handledByPlugin, false);
    assert.equal(h.pressKey("f").handledByPlugin, false);
    assert.equal(h.getDoc(), "$a + b$");
  });

  it("supports multi-char triggers (>2 chars, prefixed batches) and IME compose fallback for jump/delete triggers (BUG 4.7)", async () => {
    const trigJk: TriggerRule = {
      id: "t-jk",
      name: "jk",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "jk",
    };
    const trigJjk: TriggerRule = {
      id: "t-jjk",
      name: "jjk",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "jjk",
    };
    const trigDd: TriggerRule = {
      id: "t-dd",
      name: "dd",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "dd",
    };
    const trigDdd: TriggerRule = {
      id: "t-ddd",
      name: "ddd",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "ddd",
    };

    // 1. Direct inputHandler >2-char triggers & prefixed multi-char batches
    const hBatch = createEditorHarness({
      doc: "$\\frac{x}{b}$",
      cursor: 8, // after `x`, before `}`
      jumpTriggers: { rightSingle: [trigJjk, trigJk] },
      deleteTriggers: [trigDdd, trigDd],
    });
    assert.equal(hBatch.typeText("jjk").handledByPlugin, true);
    assert.equal(hBatch.getDoc(), "$\\frac{x}{b}$");
    assert.equal(hBatch.getCursor(), "$\\frac{x}{".length);

    // Prefixed jump batch `"yjk"` preserves `"y"` and jumps to denominator
    hBatch.setCursor(8);
    assert.equal(hBatch.typeText("yjk").handledByPlugin, true);
    assert.equal(hBatch.getDoc(), "$\\frac{xy}{b}$");
    assert.equal(hBatch.getCursor(), "$\\frac{xy}{".length);
    assert.equal(hBatch.undo(), true);
    assert.equal(hBatch.getDoc(), "$\\frac{x}{b}$");

    // Prefixed jump batch exiting tight inline math preserves `"y"` and appends exit space
    const hExitBatch = createEditorHarness({
      doc: "$x$",
      cursor: 2,
      jumpTriggers: { rightSingle: [trigJk] },
    });
    assert.equal(hExitBatch.typeText("yjk").handledByPlugin, true);
    assert.equal(hExitBatch.getDoc(), "$xy$ ");
    assert.equal(hExitBatch.getCursor(), 5);
    assert.equal(hExitBatch.undo(), true);
    assert.equal(hExitBatch.getDoc(), "$x$");

    // Prefixed delete batch `"x\\frac{1}{2}dd"` preserves `"x"` and structurally deletes `\\frac{1}{2}`,
    // while `" dd"` attaches space and deletes `\\frac{a}{b}`, and `"ddd"` deletes `\\frac{a}{b}`
    const hDelBatch = createEditorHarness({
      doc: "$\\frac{a}{b}$",
      cursor: 12,
      deleteTriggers: [trigDdd, trigDd],
    });
    assert.equal(hDelBatch.typeText("x\\frac{1}{2}dd").handledByPlugin, true);
    assert.equal(hDelBatch.getDoc(), "$\\frac{a}{b}x$");
    assert.equal(hDelBatch.getCursor(), 13);
    assert.equal(hDelBatch.undo(), true);
    assert.equal(hDelBatch.getDoc(), "$\\frac{a}{b}$");

    assert.equal(hDelBatch.typeText(" dd").handledByPlugin, true);
    assert.equal(hDelBatch.getDoc(), "$$");
    assert.equal(hDelBatch.undo(), true);
    assert.equal(hDelBatch.getDoc(), "$\\frac{a}{b}$");

    assert.equal(hDelBatch.typeText("ddd").handledByPlugin, true);
    assert.equal(hDelBatch.getDoc(), "$$");
    assert.equal(hDelBatch.undo(), true);
    assert.equal(hDelBatch.getDoc(), "$\\frac{a}{b}$");

    // Multi-char trigger crossing `\text{...}` boundary respects excludeInTextMode
    const hTextBoundary = createEditorHarness({
      doc: "$\\text{hi}$",
      cursor: 9, // before `}`
      jumpTriggers: { rightSingle: [trigJk] },
    });
    assert.equal(hTextBoundary.typeText("} jk").handledByPlugin, true);
    assert.equal(hTextBoundary.getDoc(), "$\\text{hi} }$");
    assert.equal(hTextBoundary.getCursor(), "$\\text{hi} }".length);

    const hEnterText = createEditorHarness({
      doc: "$a + $",
      cursor: 5,
      jumpTriggers: { rightSingle: [trigJk] },
    });
    assert.equal(hEnterText.typeText("\\text{jk").handledByPlugin, false);
    assert.equal(hEnterText.getDoc(), "$a + \\text{jk$");

    // 2. IME compose commit fallback executes jump & delete triggers (2-char, 3-char, and prefixed)
    const hComposeJump = createEditorHarness({
      doc: "$\\frac{a}{b}$",
      cursor: 8,
      jumpTriggers: { rightSingle: [trigJjk, trigJk] },
      deleteTriggers: [trigDdd, trigDd],
    });
    await hComposeJump.commitCompose("jk");
    assert.equal(hComposeJump.getDoc(), "$\\frac{a}{b}$");
    assert.equal(hComposeJump.getCursor(), "$\\frac{a}{".length);

    hComposeJump.setCursor(8);
    await hComposeJump.commitCompose("jjk");
    assert.equal(hComposeJump.getDoc(), "$\\frac{a}{b}$");
    assert.equal(hComposeJump.getCursor(), "$\\frac{a}{".length);

    hComposeJump.setCursor(8);
    await hComposeJump.commitCompose("yjk");
    assert.equal(hComposeJump.getDoc(), "$\\frac{ay}{b}$");
    assert.equal(hComposeJump.getCursor(), "$\\frac{ay}{".length);

    // IME compose commit delete triggers
    const hComposeDel = createEditorHarness({
      doc: "$\\frac{a}{b}$",
      cursor: 12,
      deleteTriggers: [trigDdd, trigDd],
    });
    await hComposeDel.commitCompose("dd");
    assert.equal(hComposeDel.getDoc(), "$$");

    const hComposeDel3 = createEditorHarness({
      doc: "$\\frac{a}{b}$",
      cursor: 12,
      deleteTriggers: [trigDdd],
    });
    await hComposeDel3.commitCompose("ddd");
    assert.equal(hComposeDel3.getDoc(), "$$");

    // 3. Selection-only JS jump trigger during compose commit MUST prevent smartInput double-firing
    const jsZeroDeleteJump: TriggerRule = {
      id: "t-js-zero",
      name: "Zero delete jump",
      group: "test",
      type: "js",
      enabled: true,
      code: 'return ctx.text.endsWith("zz") ? { replaceLength: 0, deleteAfter: 0 } : null;',
    };
    const competingInputRules: InputRule[] = [
      {
        id: "in-zz",
        name: "Input zz",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "zz",
        replacement: "\\zeta",
      },
    ];
    const hPriority = createEditorHarness({
      doc: "$\\frac{a}{b}$",
      cursor: 8,
      jumpTriggers: { rightSingle: [jsZeroDeleteJump] },
      rules: competingInputRules,
    });
    await hPriority.commitCompose("zz");
    // Jump moved cursor to `{b}` with doc `"$\\frac{azz}{b}$"`; smartInput MUST NOT replace `zz` with `\zeta`
    assert.equal(hPriority.getDoc(), "$\\frac{azz}{b}$");
    assert.equal(hPriority.getCursor(), "$\\frac{azz}{".length);
  });
});
