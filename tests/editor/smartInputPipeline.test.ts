import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { history, undo } from "@codemirror/commands";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorState, StateEffect, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { isPosInMarkdownTable } from "../../src/editor/blockquoteContext";
import { isComposeStateStillValid } from "../../src/editor/mathTriggerRunner";
import {
  SmartInputProvider,
  tryExecuteSmartInputKeydown,
  tryExecuteSmartInputText,
} from "../../src/editor/smartInput";
import {
  executeSmartBackspace,
  tryExecuteSmartBackspaceTrigger,
} from "../../src/editor/smartBackspace";
import { executeSmartJump } from "../../src/editor/smartJump";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";
import { compileTriggerRules } from "../../src/input/triggerEngine";
import { InputRule } from "../../src/input/types";

const MATH_NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting_formatting-math_formatting-math-begin_math_math-block" }),
  NodeType.define({ id: 3, name: "math_math-block" }),
  NodeType.define({ id: 4, name: "formatting_formatting-math_formatting-math-end_math_math-block" }),
  NodeType.define({ id: 5, name: "formatting-math-begin" }),
  NodeType.define({ id: 6, name: "math" }),
  NodeType.define({ id: 7, name: "formatting-math-end" }),
]);

/**
 * Lightweight mock math parser recognizing `$...$` and `$$...$$` pairs across the document.
 */
function createMathLanguage(): Language {
  const parser = new (class extends Parser {
    createParse(input: Input): PartialParse {
      const text = input.read(0, input.length);
      const buffer: number[] = [];
      let i = 0;
      while (i < text.length) {
        if (text[i] === "$" && text[i + 1] === "$") {
          const close = text.indexOf("$$", i + 2);
          if (close >= 0) {
            buffer.push(2, i, i + 2, 4);
            if (close > i + 2) buffer.push(3, i + 2, close, 4);
            buffer.push(4, close, close + 2, 4);
            i = close + 2;
            continue;
          }
        } else if (text[i] === "$") {
          const close = text.indexOf("$", i + 1);
          if (close >= 0) {
            buffer.push(5, i, i + 1, 4);
            if (close > i + 1) buffer.push(6, i + 1, close, 4);
            buffer.push(7, close, close + 1, 4);
            i = close + 1;
            continue;
          }
        }
        i++;
      }
      const tree = Tree.build({ buffer, nodeSet: MATH_NODE_SET, topID: 1, length: text.length });
      return {
        parsedPos: text.length,
        stoppedAt: null,
        stopAt() {},
        advance() {
          return tree;
        },
      };
    }
  })();
  return new Language(defineLanguageFacet({}), parser, [], "mock-math");
}

function makeMockView(doc: string, cursor: number) {
  let state = EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [history({ minDepth: 100 }), language.of(createMathLanguage())],
  });
  const dispatch = (spec: TransactionSpec) => {
    state = state.update(spec).state;
  };
  const view = {
    get state() {
      return state;
    },
    composing: false,
    dispatch,
  } as unknown as EditorView;
  return {
    view,
    getState: () => state,
    undo: () => undo({ get state() { return state; }, dispatch }),
  };
}

function makeKeyEvent(key: string, code = ""): KeyboardEvent {
  return {
    key,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    preventDefault() {},
    stopPropagation() {},
  } as unknown as KeyboardEvent;
}

function typeText(view: EditorView, text: string, provider: SmartInputProvider): void {
  const pos = view.state.selection.main.head;
  if (!tryExecuteSmartInputText(view, pos, text, provider)) {
    view.dispatch({
      changes: { from: pos, to: pos, insert: text },
      selection: { anchor: pos + text.length },
    });
  }
}

describe("PLAN 73 — Unified Input Pipeline, Single-Line Containers & Dual-Source Command Catalog", () => {
  it("runs Tab confirm rules before smartJump, and falls through to smartJump when unmatched", () => {
    const rules: InputRule[] = [
      {
        id: "confirm-tab-alpha",
        name: "Tab confirm alpha",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        confirmKey: "Tab",
        trigger: "alp",
        replacement: "\\alpha",
      },
    ];
    const compiled = compileRules(rules);
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    const h = makeMockView("$alp$", 4);
    const tabEv = makeKeyEvent("Tab", "Tab");

    // 1st Tab: confirm rule matches `alp` -> expands to `\alpha` instead of jumping out
    const handledByInput = tryExecuteSmartInputKeydown(tabEv, h.view, provider);
    assert.equal(handledByInput, true);
    assert.equal(h.getState().doc.toString(), "$\\alpha$");
    assert.equal(h.getState().selection.main.head, 7);

    // 2nd Tab (even with Android `Unidentified` + code="Tab"): no confirm match -> falls through to smartJump
    const androidTabEv = makeKeyEvent("Unidentified", "Tab");
    assert.equal(tryExecuteSmartInputKeydown(androidTabEv, h.view, provider), false);
    assert.equal(executeSmartJump(h.view, true, "rightSingle"), true);
    assert.equal(h.getState().selection.main.head, 9); // exited `$...$ `
  });

  it("handles Space confirm rules via text commit and Android IME whole-word commits", () => {
    const rules: InputRule[] = [
      {
        id: "confirm-space-alpha",
        name: "Space confirm alpha",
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
    const compiled = compileRules(rules);
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    // Case 1: `alp` already in doc, Android commits `" "` via text channel
    const h1 = makeMockView("$alp$", 4);
    assert.equal(tryExecuteSmartInputText(h1.view, 4, " ", provider), true);
    assert.equal(h1.getState().doc.toString(), "$\\alpha$");

    // Case 2: Android IME commits whole word `"alp "` in one batch
    const h2 = makeMockView("$x + $", 5);
    assert.equal(tryExecuteSmartInputText(h2.view, 5, "alp ", provider), true);
    assert.equal(h2.getState().doc.toString(), "$x + \\alpha$");

    // Case 3: Android IME commits prefixed batch `"y+alp "` (R < L preserves `"y+"`)
    const h3 = makeMockView("$ $", 1);
    assert.equal(tryExecuteSmartInputText(h3.view, 1, "y+alp ", provider), true);
    assert.equal(h3.getState().doc.toString(), "$y+\\alpha $");
    assert.equal(h3.getState().selection.main.head, 9);

    // Case 4: Android IME commits whole auto-trigger word `"cases"` inside inline math
    const h4 = makeMockView("$ $", 1);
    assert.equal(tryExecuteSmartInputText(h4.view, 1, "cases", provider), true);
    assert.equal(h4.getState().doc.toString(), "$\\begin{cases}  \\end{cases} $");
    assert.equal(h4.getState().doc.toString().includes("\n"), false);
  });

  it("flattens multiline matrix inserts inside inline math while keeping block math multiline and $|$ upgrade intact", () => {
    const compiled = compileRules(createDefaultRules("zh"));
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    // Inline math `$mb1|$` + `2` -> single-line bmatrix, no newline tearing `$...$`
    const inlineH = makeMockView("$mb1$", 4);
    assert.equal(tryExecuteSmartInputText(inlineH.view, 4, "2", provider), true);
    const inlineOut = inlineH.getState().doc.toString();
    assert.equal(inlineOut.includes("\n"), false);
    assert.equal(inlineOut, "$\\begin{bmatrix}  &  \\end{bmatrix}$");

    // Block math `$$\nmb1|\n$$` + `2` -> stays multiline
    const blockH = makeMockView("$$\nmb1\n$$", 6);
    assert.equal(tryExecuteSmartInputText(blockH.view, 6, "2", provider), true);
    assert.equal(blockH.getState().doc.toString().includes("\n  "), true);

    // Empty inline `$|$` + `$` -> upgrades to multiline `$$\n\n$$` (spans outer delimiters, unaffected)
    const upgradeH = makeMockView("$$", 1);
    assert.equal(tryExecuteSmartInputText(upgradeH.view, 1, "$", provider), true);
    assert.equal(upgradeH.getState().doc.toString(), "$$\n\n$$");
  });

  it("detects GFM Markdown table rows without false positives on inline |$x$| and flattens inserts in tables", () => {
    const compiled = compileRules(createDefaultRules("zh"));
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    const tableDoc = "| Item | Formula |\n| --- | --- |\n| A | $$mb1$$ |";
    const posInTable = tableDoc.indexOf("mb1") + 3;
    const tableH = makeMockView(tableDoc, posInTable);
    assert.equal(isPosInMarkdownTable(tableH.getState(), posInTable), true);
    assert.equal(tryExecuteSmartInputText(tableH.view, posInTable, "2", provider), true);
    const resultLines = tableH.getState().doc.toString().split("\n");
    assert.equal(resultLines.length, 3);
    assert.equal(resultLines[2], "| A | $$\\begin{bmatrix}  &  \\end{bmatrix}$$ |");

    // Ordinary paragraph with `$|x|$` must NOT be misclassified as a Markdown table
    const proseDoc = "Let $|x| = 1$ be positive.\nNext line.";
    const proseH = makeMockView(proseDoc, 6);
    assert.equal(isPosInMarkdownTable(proseH.getState(), 6), false);
  });

  it("auto-spaces after \\displaystyle (and sibling style commands) so trailing 'int' expands to \\int", () => {
    const compiled = compileRules(createDefaultRules("zh"));
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    const h = makeMockView("$\\displaystyle$", 14);
    for (const ch of "int") {
      typeText(h.view, ch, provider);
    }
    assert.equal(h.getState().doc.toString(), "$\\displaystyle \\int$");

    // Sibling style command `\textstyle` + `sum`
    const h2 = makeMockView("$\\textstyle$", 11);
    for (const ch of "sum") {
      typeText(h2.view, ch, provider);
    }
    assert.equal(h2.getState().doc.toString(), "$\\textstyle \\sum$");
  });

  it("auto-harvests custom macro commands from user rules into CompiledRuleSet.helpers", () => {
    const rules: InputRule[] = [
      {
        id: "custom-macro",
        name: "Custom macro",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "myop",
        replacement: "\\myCustomOp",
      },
      ...createDefaultRules("zh"),
    ];
    const compiled = compileRules(rules);
    assert.ok(compiled.helpers);
    assert.equal(compiled.helpers.isKnownCommand("\\myCustomOp"), true);

    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    const h = makeMockView("$\\myCustomOp$", 12);
    for (const ch of "int") {
      typeText(h.view, ch, provider);
    }
    assert.equal(h.getState().doc.toString(), "$\\myCustomOp \\int$");
  });

  it("recognizes GFM Markdown table rows past 50 rows (65 and 200 rows) and caches per document (BUG 4.5)", () => {
    const compiled = compileRules(createDefaultRules("zh"));
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    const makeLongTable = (totalRows: number): string => {
      const lines = ["| Col A | Formula |", "| --- | --- |"];
      for (let r = 3; r <= totalRows; r++) {
        lines.push(`| R${r} | $$mb2$$ |`);
      }
      return lines.join("\n");
    };

    // 65-row table: row 1, row 2, row 10, row 60, row 65 all recognized
    const doc65 = makeLongTable(65);
    const h65 = makeMockView(doc65, 0);
    const s65 = h65.getState();
    for (const row of [1, 2, 10, 60, 65]) {
      assert.equal(
        isPosInMarkdownTable(s65, s65.doc.line(row).from + 2),
        true,
        `65-row table should recognize row ${row}`
      );
    }

    // Multiline matrix at row 60 flattens cleanly without splitting the table
    const row60Line = s65.doc.line(60);
    const pos60 = row60Line.from + row60Line.text.indexOf("mb2") + 3;
    const h60Edit = makeMockView(doc65, pos60);
    assert.equal(tryExecuteSmartInputText(h60Edit.view, pos60, "2", provider), true);
    assert.equal(h60Edit.getState().doc.lines, 65);
    assert.equal(
      h60Edit.getState().doc.line(60).text,
      "| R60 | $$\\begin{bmatrix}  &  \\\\ &  \\end{bmatrix}$$ |"
    );

    // 200-row table queried bottom-up (warming block cache) and top-down
    const doc200 = makeLongTable(200);
    const h200 = makeMockView(doc200, 0);
    const s200 = h200.getState();
    for (const row of [200, 60, 10, 2, 1, 150, 200]) {
      assert.equal(
        isPosInMarkdownTable(s200, s200.doc.line(row).from + 1),
        true,
        `200-row table should recognize row ${row}`
      );
    }

    // Prose containing `$|x|$` right above a table header row is NOT a table row
    const proseAboveTable = "Let $|x| = 1$.\n| H1 | H2 |\n| --- | --- |\n| a | b |";
    const hProse = makeMockView(proseAboveTable, 5);
    const sProse = hProse.getState();
    assert.equal(isPosInMarkdownTable(sProse, sProse.doc.line(1).from + 5), false);
    assert.equal(isPosInMarkdownTable(sProse, sProse.doc.line(2).from + 2), true);
    assert.equal(isPosInMarkdownTable(sProse, sProse.doc.line(4).from + 2), true);
  });

  it("rebuilds math tree and advances relPos for multi-char IME commits crossing slot boundaries (BUG 4.3)", () => {
    let observed: {
      relPos: number;
      inTextMode: boolean;
      hasCurrentSlot: boolean;
      prevKind: string | null;
      prevText: string | null;
    } | null = null;

    const rules: InputRule[] = [
      {
        id: "probe-multichar-ctx",
        name: "Probe multi-char ctx",
        group: "test",
        type: "js",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        code: `
          if (ctx.key !== "x") return null;
          return {
            replaceLength: 1,
            insert: JSON.stringify({
              relPos: ctx.relPos,
              inTextMode: ctx.inTextMode,
              hasCurrentSlot: ctx.currentSlot !== null,
              prevKind: ctx.prevObject ? ctx.prevObject.kind : null,
              prevText: ctx.prevObject ? ctx.tree.source.slice(ctx.prevObject.from, ctx.prevObject.to) : null,
            }),
          };
        `,
      },
      {
        id: "confirm-space-alpha",
        name: "Space confirm alpha",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        confirmKey: "Space",
        trigger: "alp",
        replacement: "\\alpha",
      },
    ];
    const compiled = compileRules(rules);
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    // `$\text{hi}$` with cursor at pos=9 (before `}`) receiving multi-char `"} x"`
    const h = makeMockView("$\\text{hi}$", 9);
    assert.equal(tryExecuteSmartInputText(h.view, 9, "} x", provider), true);
    const outDoc = h.getState().doc.toString();
    const jsonStart = outDoc.indexOf("{", outDoc.indexOf("} ") + 2);
    const jsonEnd = outDoc.lastIndexOf("}$");
    observed = JSON.parse(outDoc.slice(jsonStart, jsonEnd)) as typeof observed;
    assert.deepEqual(observed, {
      relPos: 10,
      inTextMode: false,
      hasCurrentSlot: false,
      prevKind: "bracket",
      prevText: "\\text{hi} ",
    });

    // Multi-char Space confirm commit exiting `\text{hi}` passes default excludeInTextMode guard
    const hConfirm = makeMockView("$\\text{hi}$", 9);
    assert.equal(tryExecuteSmartInputText(hConfirm.view, 9, "} alp ", provider), true);
    assert.equal(hConfirm.getState().doc.toString(), "$\\text{hi} \\alpha}$");

    // Trailing astral surrogate pair in multi-char batch splits cleanly without lone surrogates
    const astralRules: InputRule[] = [
      {
        id: "astral-key",
        name: "Astral key",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "ℝ",
        replacement: "\\mathbb{R}",
      },
    ];
    const astralProvider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compileRules(astralRules),
      getDialect: () => "latex",
    };
    const hAstral = makeMockView("$x+$", 3);
    assert.equal(tryExecuteSmartInputText(hAstral.view, 3, "aℝ", astralProvider), true);
    assert.equal(hAstral.getState().doc.toString(), "$x+a\\mathbb{R}$");
  });

  it("isComposeStateStillValid tolerates unrelated StateEffects while rejecting doc/selection/readOnly drift", () => {
    const noopEffect = StateEffect.define<number>();
    const expected = EditorState.create({ doc: "你好￥", selection: { anchor: 3 } });

    // Unrelated StateEffect (e.g. preview focus sync / syntax refresh) keeps compose commit valid
    const withEffect = expected.update({ effects: noopEffect.of(1) }).state;
    assert.notEqual(withEffect, expected);
    assert.equal(isComposeStateStillValid(withEffect, expected), true);

    // Selection drift rejects
    const movedSelection = expected.update({ selection: { anchor: 2 } }).state;
    assert.equal(isComposeStateStillValid(movedSelection, expected), false);

    // Document edit rejects
    const editedDoc = expected.update({ changes: { from: 3, to: 3, insert: "x" } }).state;
    assert.equal(isComposeStateStillValid(editedDoc, expected), false);

    // Switching to readOnly rejects
    const readOnlyState = EditorState.create({
      doc: expected.doc,
      selection: expected.selection,
      extensions: EditorState.readOnly.of(true),
    });
    assert.equal(isComposeStateStillValid(readOnlyState, expected), false);
  });

  it("adapts $|$ -> $$ block upgrades onto standalone lines on top-level prose and flattens in list items (PLAN 100)", () => {
    const compiled = compileRules(createDefaultRules("zh"));
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    // Screenshot 1 repro: prose + inline math + comma + `$$` upgrades onto standalone lines and supports 1-step undo
    const proseSeed = "设 $y_2 = -w_2$ ，";
    const hProse = makeMockView(proseSeed, proseSeed.length);
    assert.equal(tryExecuteSmartInputText(hProse.view, proseSeed.length, "$", provider), true);
    assert.equal(hProse.getState().doc.toString(), "设 $y_2 = -w_2$ ， $$");
    assert.equal(
      tryExecuteSmartInputText(hProse.view, hProse.getState().selection.main.head, "$", provider),
      true
    );
    assert.equal(hProse.getState().doc.toString(), "设 $y_2 = -w_2$ ，\n$$\n\n$$");
    assert.equal(hProse.getState().selection.main.head, proseSeed.length + 4);
    assert.equal(hProse.undo(), true);
    assert.equal(hProse.getState().doc.toString(), "设 $y_2 = -w_2$ ， $$");

    // Trailing prose and surrounding prose both break cleanly onto standalone lines
    const hTrail = makeMockView("$$ 后文", 1);
    assert.equal(tryExecuteSmartInputText(hTrail.view, 1, "$", provider), true);
    assert.equal(hTrail.getState().doc.toString(), "$$\n\n$$\n后文");
    assert.equal(hTrail.getState().selection.main.head, 3);

    const hBoth = makeMockView("前文 $$ 后文", 4);
    assert.equal(tryExecuteSmartInputText(hBoth.view, 4, "$", provider), true);
    assert.equal(hBoth.getState().doc.toString(), "前文\n$$\n\n$$\n后文");
    assert.equal(hBoth.getState().selection.main.head, 6);

    // Stray single leading space and trailing spaces are stripped cleanly
    const hSpaces = makeMockView(" $$   ", 2);
    assert.equal(tryExecuteSmartInputText(hSpaces.view, 2, "$", provider), true);
    assert.equal(hSpaces.getState().doc.toString(), "$$\n\n$$");
    assert.equal(hSpaces.getState().selection.main.head, 3);

    // List items flatten `$|$` -> `$$|$$` without breaking the bullet/numbering
    for (const [doc, expected] of [
      ["- $$", "- $$$$"],
      ["1. $$", "1. $$$$"],
      ["- [ ] $$", "- [ ] $$$$"],
      ["- item $$", "- item $$$$"],
    ]) {
      const cursor = doc.length - 1;
      const hList = makeMockView(doc, cursor);
      assert.equal(tryExecuteSmartInputText(hList.view, cursor, "$", provider), true);
      assert.equal(hList.getState().doc.toString(), expected);
      assert.equal(hList.getState().selection.main.head, expected.length - 2);
    }
  });

  it("prevents \\cmd + letter adhesion in smart input, chained/extended typing, IME, undo, and delete (PLAN 107)", () => {
    const rules: InputRule[] = [
      {
        id: "confirm-space-alpha",
        name: "Space confirm alpha",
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
    const compiled = compileRules(rules);
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
    };

    // Core repro: `$a+|x$` + `sum` -> `$a+\sum| x$`
    const hSum = makeMockView("$a+x$", 3);
    for (const ch of "sum") typeText(hSum.view, ch, provider);
    assert.equal(hSum.getState().doc.toString(), "$a+\\sum x$");
    assert.equal(hSum.getState().selection.main.head, 7); // before the inserted space

    // Typing `_` right after yields clean `$a+\sum_{|} x$`
    typeText(hSum.view, "_", provider);
    assert.equal(hSum.getState().doc.toString(), "$a+\\sum_{} x$");
    assert.equal(hSum.getState().selection.main.head, 9);

    // Single-step undo + single Backspace deletes `\sum ` cleanly back to `$a+|x$`
    assert.equal(hSum.undo(), true);
    assert.equal(hSum.getState().doc.toString(), "$a+\\sum x$");
    assert.equal(executeSmartBackspace(hSum.view, true), true);
    assert.equal(hSum.getState().doc.toString(), "$a+x$");
    assert.equal(hSum.getState().selection.main.head, 3);

    // Chained arrow `<=>` and hyperbolic `sinh` still work seamlessly before `x`
    const hChain = makeMockView("$a+x$", 3);
    for (const ch of "<=>") typeText(hChain.view, ch, provider);
    assert.equal(hChain.getState().doc.toString(), "$a+\\Leftrightarrow x$");
    assert.equal(hChain.getState().selection.main.head, 3 + "\\Leftrightarrow".length);

    const hSinh = makeMockView("$a+x$", 3);
    for (const ch of "sinh") typeText(hSinh.view, ch, provider);
    assert.equal(hSinh.getState().doc.toString(), "$a+\\sinh x$");
    assert.equal(hSinh.getState().selection.main.head, 3 + "\\sinh".length);

    // Interior `$0` delimiter rule `lra` keeps cursor inside brackets and separates `\right\rangle x`
    const hLra = makeMockView("$a+x$", 3);
    for (const ch of "lra") typeText(hLra.view, ch, provider);
    assert.equal(hLra.getState().doc.toString(), "$a+\\left\\langle\\right\\rangle x$");
    assert.equal(hLra.getState().selection.main.head, 3 + "\\left\\langle".length);

    // IME whole-word commit `"sum"` and Space-confirm `" "` before `x`
    const hIme = makeMockView("$a+x$", 3);
    assert.equal(tryExecuteSmartInputText(hIme.view, 3, "sum", provider), true);
    assert.equal(hIme.getState().doc.toString(), "$a+\\sum x$");
    assert.equal(hIme.getState().selection.main.head, 7);

    const hConfirm = makeMockView("$a+alpx$", 6);
    assert.equal(tryExecuteSmartInputText(hConfirm.view, 6, " ", provider), true);
    assert.equal(hConfirm.getState().doc.toString(), "$a+\\alpha x$");
    assert.equal(hConfirm.getState().selection.main.head, 9);

    // Structural delete: `sum` -> `;a` -> `x` -> Backspace deletes `\alpha` without gluing `\sumx`
    const hDel = makeMockView("$\\sum\\alpha x$", 11);
    assert.equal(executeSmartBackspace(hDel.view, true), true);
    assert.equal(hDel.getState().doc.toString(), "$\\sum x$");
    assert.equal(hDel.getState().selection.main.head, 5);
    assert.equal(executeSmartBackspace(hDel.view, true), true);
    assert.equal(hDel.getState().doc.toString(), "$x$");
    assert.equal(hDel.getState().selection.main.head, 1);

    // Single non-letter separator delete `$\sum+|x$` preserves space -> `$\sum| x$`
    const hPlus = makeMockView("$\\sum+x$", 6);
    assert.equal(executeSmartBackspace(hPlus.view, true), true);
    assert.equal(hPlus.getState().doc.toString(), "$\\sum x$");
    assert.equal(hPlus.getState().selection.main.head, 5);
  });

  it("PLAN 118 — BUG-67 (multi-char IME/dictation spacing) & BUG-38/66 (trigger delete seam spacing)", () => {
    const rules: InputRule[] = [
      {
        id: "dd-dy",
        name: "dd to dy",
        group: "test",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "dd",
        replacement: "dy",
      },
      ...createDefaultRules("zh"),
    ];
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compileRules(rules),
      getDialect: () => "latex",
    };

    // BUG-67: `$\sin|$` + IME/batch `"dx"` -> `$\sin dx$`
    const hDx = makeMockView("$\\sin$", 5);
    assert.equal(tryExecuteSmartInputText(hDx.view, 5, "dx", provider), true);
    assert.equal(hDx.getState().doc.toString(), "$\\sin dx$");
    assert.equal(hDx.getState().selection.main.head, 8);

    // BUG-67: `$\sin|$` + `"sum"` -> `$\sin \sum$`
    const hSinSum = makeMockView("$\\sin$", 5);
    assert.equal(tryExecuteSmartInputText(hSinSum.view, 5, "sum", provider), true);
    assert.equal(hSinSum.getState().doc.toString(), "$\\sin \\sum$");

    // BUG-67: `$\sin|$` + `"xdd"` (`dd -> dy`) -> `$\sin xdy$` (space BEFORE `x`, not `$\sinx dy$`)
    const hXdd = makeMockView("$\\sin$", 5);
    assert.equal(tryExecuteSmartInputText(hXdd.view, 5, "xdd", provider), true);
    assert.equal(hXdd.getState().doc.toString(), "$\\sin xdy$");

    // BUG-67 guard: `\a|` + `"lpha"` and `\sin|` + `"h "` stay unbroken
    const hAlpha = makeMockView("$\\a$", 3);
    assert.equal(tryExecuteSmartInputText(hAlpha.view, 3, "lpha", provider), false);
    const hSinh = makeMockView("$\\sin$", 5);
    assert.equal(tryExecuteSmartInputText(hSinh.view, 5, "h ", provider), false);

    // BUG-38 & BUG-66: trigger delete `jj` protects left & right seams with unmatchedPrefix
    const delTriggers = compileTriggerRules([
      { id: "del-jj", name: "jj", group: "test", type: "text", enabled: true, trigger: "jj" },
    ]);
    const bsOpts = { isEnabled: () => true, getTriggerRules: () => delTriggers };

    // `$\sum+|x$` + `jj` -> `$\sum| x$`
    const hTrigPlus = makeMockView("$\\sum+x$", 6);
    assert.equal(tryExecuteSmartBackspaceTrigger(hTrigPlus.view, 6, "jj", bsOpts), true);
    assert.equal(hTrigPlus.getState().doc.toString(), "$\\sum x$");
    assert.equal(hTrigPlus.getState().selection.main.head, 5);

    // `$\sum x$` at pos 6 committing `"\\alpha()jj"` -> `$\sum \alpha| x$` (right seam!)
    const hTrigRight = makeMockView("$\\sum x$", 6);
    assert.equal(tryExecuteSmartBackspaceTrigger(hTrigRight.view, 6, "\\alpha()jj", bsOpts), true);
    assert.equal(hTrigRight.getState().doc.toString(), "$\\sum \\alpha x$");
    assert.equal(hTrigRight.getState().selection.main.head, 12);

    // `$\sum$` at pos 5 committing `"a()jj"` -> `$\sum a|$` (left seam + anchor shifted!)
    const hTrigLeft = makeMockView("$\\sum$", 5);
    assert.equal(tryExecuteSmartBackspaceTrigger(hTrigLeft.view, 5, "a()jj", bsOpts), true);
    assert.equal(hTrigLeft.getState().doc.toString(), "$\\sum a$");
    assert.equal(hTrigLeft.getState().selection.main.head, 7);

    // `$\sum|x$` committing `"+jj"` -> `$\sum| x$`
    const hTrigEmpty = makeMockView("$\\sumx$", 5);
    assert.equal(tryExecuteSmartBackspaceTrigger(hTrigEmpty.view, 5, "+jj", bsOpts), true);
    assert.equal(hTrigEmpty.getState().doc.toString(), "$\\sum x$");
    assert.equal(hTrigEmpty.getState().selection.main.head, 5);
  });
});
