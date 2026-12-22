import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { findMathRegion } from "../../src/editor/mathRegion";
import { VisualBridgeConfig, VisualEditSession } from "../../src/editor/visual/visualEditSession";
import { VisualKeyboardController } from "../../src/editor/visual/visualKeyboardController";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";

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

function createSingleMathLanguage(isBlock: boolean): Language {
  const parser = new (class extends Parser {
    createParse(input: Input): PartialParse {
      const text = input.read(0, input.length);
      const delimLen = isBlock ? 2 : 1;
      const beginId = isBlock ? 2 : 5;
      const bodyId = isBlock ? 3 : 6;
      const endId = isBlock ? 4 : 7;
      const buffer: number[] = [];
      if (text.length >= delimLen * 2) {
        buffer.push(beginId, 0, delimLen, 4);
        if (text.length > delimLen * 2) {
          buffer.push(bodyId, delimLen, text.length - delimLen, 4);
        }
        buffer.push(endId, text.length - delimLen, text.length, 4);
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

function createSessionHarness(doc: string, cursor: number, isBlock = false) {
  let state = EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [language.of(createSingleMathLanguage(isBlock))],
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

  const region = findMathRegion(state, cursor);
  assert.ok(region, "Expected cursor to be inside a math region");

  const compiled = compileRules(createDefaultRules("zh"));
  const config: VisualBridgeConfig = {
    getParseAmbiguousBars: () => true,
    isMac: false,
    isMobile: false,
    smartInput: {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
      getParseAmbiguousBars: () => true,
      isMac: false,
    },
    smartJumps: [],
    smartBackspace: {
      isEnabled: () => true,
      getParseAmbiguousBars: () => true,
      getTriggerRules: () => [],
      isMac: false,
    },
  };

  const session = new VisualEditSession(
    view,
    { region, source: state.doc.sliceString(region.contentFrom, region.contentTo), stops: [] },
    config
  );
  return { session, region, getState: () => state };
}

describe("VisualEditSession — Inline Math Closing Dollar Exit", () => {
  it("exits inline visual math cleanly when typing '$' at the end of a non-empty formula", () => {
    const h = createSessionHarness("$x$", 2);
    h.session.commitTextInput("$", false);
    assert.equal(h.getState().doc.toString(), "$x$");
    assert.equal(h.getState().selection.main.head, 3);
  });

  it("inserts literal '$' when preceded by an odd number of backslashes", () => {
    const h = createSessionHarness("$x\\$", 3);
    h.session.commitTextInput("$", false);
    assert.equal(h.getState().doc.toString(), "$x\\$$");
    assert.equal(h.getState().selection.main.head, 4);
  });

  it("still exits when preceded by an even number of backslashes", () => {
    const h = createSessionHarness("$x\\\\$", 4);
    h.session.commitTextInput("$", false);
    assert.equal(h.getState().doc.toString(), "$x\\\\$");
    assert.equal(h.getState().selection.main.head, 5);
  });

  it("keeps empty inline math upgrade to block math when typing '$'", () => {
    const h = createSessionHarness("$$", 1);
    h.session.commitTextInput("$", false);
    assert.equal(h.getState().doc.toString(), "$$\n\n$$");
  });

  it("does not exit on '$' in the middle of inline math, on paste, or in block math", () => {
    const mid = createSessionHarness("$xy$", 2);
    mid.session.commitTextInput("$", false);
    assert.equal(mid.getState().doc.toString(), "$x$y$");

    const pasted = createSessionHarness("$x$", 2);
    pasted.session.commitTextInput("$", true);
    assert.equal(pasted.getState().doc.toString(), "$x$$");

    const block = createSessionHarness("$$\nx\n$$", 4, true);
    block.session.commitTextInput("$", false);
    assert.equal(block.getState().doc.toString(), "$$\nx$\n$$");
  });

  it("expands Space-confirmed rules on IME whole-word commits in visual math mode", () => {
    const rules = [
      {
        id: "confirm-space-alpha",
        name: "Space confirm alpha",
        group: "test",
        type: "text" as const,
        enabled: true,
        scope: "math" as const,
        triggerMode: "confirm" as const,
        confirmKey: "Space",
        trigger: "alp",
        replacement: "\\alpha",
      },
      ...createDefaultRules("zh"),
    ];
    let state = EditorState.create({
      doc: "$x + $",
      selection: { anchor: 5 },
      extensions: [language.of(createSingleMathLanguage(false))],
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

    const region = findMathRegion(state, 5);
    assert.ok(region);
    const compiled = compileRules(rules);
    const session = new VisualEditSession(
      view,
      { region, source: state.doc.sliceString(region.contentFrom, region.contentTo), stops: [] },
      {
        getParseAmbiguousBars: () => true,
        smartInput: {
          isEnabled: () => true,
          getCompiledRules: () => compiled,
          getDialect: () => "latex",
        },
        smartJumps: [],
        smartBackspace: { isEnabled: () => true, getTriggerRules: () => [] },
      }
    );

    session.commitTextInput("alp ", false);
    assert.equal(state.doc.toString(), "$x + \\alpha$");
  });

  it("prioritizes Tab confirm rules ahead of smartJump in VisualKeyboardController, then falls through", () => {
    const rules = [
      {
        id: "confirm-tab-alpha",
        name: "Tab confirm alpha",
        group: "test",
        type: "text" as const,
        enabled: true,
        scope: "math" as const,
        triggerMode: "confirm" as const,
        confirmKey: "Tab",
        trigger: "alp",
        replacement: "\\alpha",
      },
    ];
    let state = EditorState.create({
      doc: "$alp$",
      selection: { anchor: 4 },
      extensions: [language.of(createSingleMathLanguage(false))],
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

    const region = findMathRegion(state, 4);
    assert.ok(region);
    const compiled = compileRules(rules);
    let returnedFocus = false;
    const controller = new VisualKeyboardController(
      view,
      { region, source: state.doc.sliceString(region.contentFrom, region.contentTo), stops: [] },
      null,
      {
        getParseAmbiguousBars: () => true,
        smartInput: {
          isEnabled: () => true,
          getCompiledRules: () => compiled,
          getDialect: () => "latex",
        },
        smartJumps: [
          {
            mode: "rightSingle",
            defaultKeybind: "Tab",
            isEnabled: () => true,
            getKeybind: () => "Tab",
            getParseAmbiguousBars: () => true,
          },
        ],
        smartBackspace: { isEnabled: () => true, getTriggerRules: () => [] },
      },
      () => {
        returnedFocus = true;
      }
    );

    const makeTab = (key = "Tab") =>
      ({
        key,
        code: "Tab",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault() {},
        stopPropagation() {},
      }) as unknown as KeyboardEvent;

    // 1st Tab expands `alp` -> `\alpha` without jumping out
    controller.handleKeydown(makeTab("Tab"));
    assert.equal(state.doc.toString(), "$\\alpha$");
    assert.equal(returnedFocus, false);

    // 2nd Tab (Android `Unidentified` + code="Tab") has no confirm match -> jumps out & returns focus
    controller.handleKeydown(makeTab("Unidentified"));
    assert.equal(returnedFocus, true);
    assert.equal(state.selection.main.head, 9);
  });
});
