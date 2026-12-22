import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { isPosInMarkdownTable } from "../../src/editor/blockquoteContext";
import {
  SmartInputProvider,
  tryExecuteSmartInputKeydown,
  tryExecuteSmartInputText,
} from "../../src/editor/smartInput";
import { executeSmartJump } from "../../src/editor/smartJump";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";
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
    extensions: [language.of(createMathLanguage())],
  });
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
});
