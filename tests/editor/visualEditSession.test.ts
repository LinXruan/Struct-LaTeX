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
import { compileTriggerRules } from "../../src/input/triggerEngine";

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

describe("VisualEditSession — Multiline Sanitization [5.1] & Multi-Char Triggers [4.7]", () => {
  it("flattens interior newlines and strips outer pure-newline lines in inline math", () => {
    const cases: Array<[string, string]> = [
      ["a\nb", "$xa b$"],
      ["a\r\nb", "$xa b$"],
      ["a\rb", "$xa b$"],
      ["a\n  b", "$xa b$"],
      ["\na\nb\n", "$xa b$"],
      ["\n  a\n  b\n", "$xa b$"],
      ["a\n", "$xa$"],
      ["\n", "$x$"],
      [" \r\n \n ", "$x$"],
      ["a_1\nb_2", "$xa_{1} b_{2}$"],
    ];

    for (const [pasted, expected] of cases) {
      const h = createSessionHarness("$x$", 2);
      h.session.commitTextInput(pasted, true);
      assert.equal(h.getState().doc.toString(), expected, `paste ${JSON.stringify(pasted)}`);
    }
  });

  it("sanitizes multiline replacement over a non-empty inline selection without corrupting $...$", () => {
    let state = EditorState.create({
      doc: "$x$",
      selection: { anchor: 1, head: 2 },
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

    const region = findMathRegion(state, 1);
    assert.ok(region);
    const makeSession = () =>
      new VisualEditSession(
        view,
        { region, source: state.doc.sliceString(region.contentFrom, region.contentTo), stops: [] },
        {
          getParseAmbiguousBars: () => true,
          smartInput: {
            isEnabled: () => false,
            getCompiledRules: () => compileRules([]),
            getDialect: () => "latex",
          },
          smartJumps: [],
          smartBackspace: { isEnabled: () => false },
        }
      );

    // Pure-newline paste over selection is skipped without corrupting $x$
    makeSession().commitTextInput("\n", true);
    assert.equal(state.doc.toString(), "$x$");

    // Multiline paste over selection collapses interior newline to space
    makeSession().commitTextInput("a\nb", true);
    assert.equal(state.doc.toString(), "$a b$");
  });

  it("flattens newlines inside inline \\text{} while skipping braceless script normalization", () => {
    const h = createSessionHarness("$\\text{hi}$", 9);
    h.session.commitTextInput("a\nb_1", true);
    assert.equal(h.getState().doc.toString(), "$\\text{hia b_1}$");
  });

  it("preserves multiline newlines in block math while normalizing CRLF and CR to LF", () => {
    const h = createSessionHarness("$$\nx\n$$", 4, true);
    h.session.commitTextInput("a\r\nb\rc\nd", true);
    assert.equal(h.getState().doc.toString(), "$$\nxa\nb\nc\nd\n$$");
  });

  it("executes 3+ char smartJump and smartBackspace triggers on IME commits in visual mode", () => {
    const jumpTriggers = compileTriggerRules([
      { id: "j3", name: "3-char jump", group: "test", type: "text", enabled: true, trigger: "jjk" },
    ]);
    const deleteTriggers = compileTriggerRules([
      { id: "d3", name: "3-char del", group: "test", type: "text", enabled: true, trigger: "ddd" },
    ]);

    const makeHarness = (doc: string, cursor: number) => {
      let state = EditorState.create({
        doc,
        selection: { anchor: cursor },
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
      const region = findMathRegion(state, cursor);
      assert.ok(region);
      const session = new VisualEditSession(
        view,
        { region, source: state.doc.sliceString(region.contentFrom, region.contentTo), stops: [] },
        {
          getParseAmbiguousBars: () => true,
          smartInput: {
            isEnabled: () => false,
            getCompiledRules: () => compileRules([]),
            getDialect: () => "latex",
          },
          smartJumps: [
            {
              mode: "rightSingle",
              isEnabled: () => true,
              getTriggerRules: () => jumpTriggers,
              getParseAmbiguousBars: () => true,
            },
          ],
          smartBackspace: {
            isEnabled: () => true,
            getTriggerRules: () => deleteTriggers,
            getParseAmbiguousBars: () => true,
          },
        }
      );
      return { session, getState: () => state };
    };

    // 3-char jump trigger committed at once (`jjk`) jumps from numerator into denominator
    const j1 = makeHarness("$\\frac{a}{b}$", 8);
    j1.session.commitTextInput("jjk", false);
    assert.equal(j1.getState().doc.toString(), "$\\frac{a}{b}$");
    assert.equal(j1.getState().selection.main.head, 10);

    // 4-char IME commit (`xjjk`) preserves unmatched prefix `x` and jumps into denominator
    const j2 = makeHarness("$\\frac{a}{b}$", 8);
    j2.session.commitTextInput("xjjk", false);
    assert.equal(j2.getState().doc.toString(), "$\\frac{ax}{b}$");
    assert.equal(j2.getState().selection.main.head, 11);

    // 3-char backspace trigger committed at once (`ddd`) deletes `\frac{a}{b}` atomically
    const d1 = makeHarness("$\\frac{a}{b}$", 12);
    d1.session.commitTextInput("ddd", false);
    assert.equal(d1.getState().doc.toString(), "$$");
    assert.equal(d1.getState().selection.main.head, 1);

    // 3-char backspace trigger inside empty inline math `$|$` deletes the empty math delimiters
    const d2 = makeHarness("$$", 1);
    d2.session.commitTextInput("ddd", false);
    assert.equal(d2.getState().doc.toString(), "");

    // Pasting the same trigger text (`isPaste=true`) inserts verbatim instead of triggering
    const pasted = makeHarness("$\\frac{a}{b}$", 8);
    pasted.session.commitTextInput("jjk", true);
    assert.equal(pasted.getState().doc.toString(), "$\\frac{ajjk}{b}$");
  });
});

describe("VisualEditSession — Inline & Block insertEnter() Boundary Guard", () => {
  it("blocks bare '\\\\' at the trailing edge of inline math to prevent Obsidian '\\\\$' unclosed bug", () => {
    const atEnd = createSessionHarness("$\\begin{cases}a\\end{cases}$", 26, false);
    atEnd.session.insertEnter();
    assert.equal(atEnd.getState().doc.toString(), "$\\begin{cases}a\\end{cases}$");
    assert.equal(atEnd.getState().selection.main.head, 26);

    // Inside an inline environment (before `\end{cases}`) still inserts `\\`
    const inEnv = createSessionHarness("$\\begin{cases}a\\end{cases}$", 15, false);
    inEnv.session.insertEnter();
    assert.equal(inEnv.getState().doc.toString(), "$\\begin{cases}a\\\\\\end{cases}$");
    assert.equal(inEnv.getState().selection.main.head, 17);

    // Block math always inserts `\\\n`, keeping `\\` separated from closing `$$`
    const blockEnd = createSessionHarness("$$x$$", 3, true);
    blockEnd.session.insertEnter();
    assert.equal(blockEnd.getState().doc.toString(), "$$x\\\\\n$$");
    assert.equal(blockEnd.getState().selection.main.head, 6);
  });
});

describe("VisualEditSession — Control-Word Boundary Protection (PLAN 107)", () => {
  function makeSelectionHarness(doc: string, anchor: number, head: number) {
    let state = EditorState.create({
      doc,
      selection: { anchor, head },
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
    const region = findMathRegion(state, Math.min(anchor, head));
    assert.ok(region);
    const compiled = compileRules(createDefaultRules("zh"));
    const session = new VisualEditSession(
      view,
      { region, source: state.doc.sliceString(region.contentFrom, region.contentTo), stops: [] },
      {
        getParseAmbiguousBars: () => true,
        smartInput: {
          isEnabled: () => true,
          getCompiledRules: () => compiled,
          getDialect: () => "latex",
          getParseAmbiguousBars: () => true,
        },
        smartJumps: [],
        smartBackspace: {
          isEnabled: () => true,
          getParseAmbiguousBars: () => true,
          getTriggerRules: () => [],
        },
      }
    );
    return { session, getState: () => state };
  }

  it("auto-separates smart input and clipboard paste from adjacent letters in visual mode", () => {
    // Visual typing `sum` at `$a+|x$` -> `$a+\sum| x$`
    const hType = createSessionHarness("$a+x$", 3);
    for (const ch of "sum") hType.session.commitTextInput(ch, false);
    assert.equal(hType.getState().doc.toString(), "$a+\\sum x$");
    assert.equal(hType.getState().selection.main.head, 7);

    // Visual paste `\sum` before `x` -> `$a+\sum| x$`
    const hPasteRight = createSessionHarness("$a+x$", 3);
    hPasteRight.session.commitTextInput("\\sum", true);
    assert.equal(hPasteRight.getState().doc.toString(), "$a+\\sum x$");
    assert.equal(hPasteRight.getState().selection.main.head, 7);

    // Visual paste `x` after `\sum` -> `$\sum x|`
    const hPasteLeft = createSessionHarness("$\\sum$", 5);
    hPasteLeft.session.commitTextInput("x", true);
    assert.equal(hPasteLeft.getState().doc.toString(), "$\\sum x$");
    assert.equal(hPasteLeft.getState().selection.main.head, 7);
  });

  it("protects control-word seams on visual selection replace, delete, backspace, and forward delete", () => {
    // Select `b` in `$a+bx$`, paste `\sum` -> `$a+\sum| x$`
    const hRepRight = makeSelectionHarness("$a+bx$", 3, 4);
    hRepRight.session.commitTextInput("\\sum", true);
    assert.equal(hRepRight.getState().doc.toString(), "$a+\\sum x$");
    assert.equal(hRepRight.getState().selection.main.head, 7);

    // Select `(a)` in `$\sin(a)x$`, type `y` -> `$\sin y|x$`
    const hRepLeft = makeSelectionHarness("$\\sin(a)x$", 5, 8);
    hRepLeft.session.commitTextInput("y", false);
    assert.equal(hRepLeft.getState().doc.toString(), "$\\sin yx$");
    assert.equal(hRepLeft.getState().selection.main.head, 7);

    // Select `\sin` in `$\sin x$`, paste `\cos` -> preserves single space without doubling
    const hRepSpaced = makeSelectionHarness("$\\sin x$", 1, 6);
    hRepSpaced.session.commitTextInput("\\cos", true);
    assert.equal(hRepSpaced.getState().doc.toString(), "$\\cos x$");
    assert.equal(hRepSpaced.getState().selection.main.head, 5);

    // Visual selection delete of `\alpha` in `$\sum\alpha x$` preserves separating space
    const hDelSel = makeSelectionHarness("$\\sum\\alpha x$", 5, 12);
    assert.equal(hDelSel.session.deleteSelection(), true);
    assert.equal(hDelSel.getState().doc.toString(), "$\\sum x$");
    assert.equal(hDelSel.getState().selection.main.head, 5);

    // Visual backspace on `$\sum\alpha| x$` keeps space, 2nd backspace deletes `\sum `
    const hBs = createSessionHarness("$\\sum\\alpha x$", 11);
    hBs.session.backspace();
    assert.equal(hBs.getState().doc.toString(), "$\\sum x$");
    assert.equal(hBs.getState().selection.main.head, 5);
    hBs.session.backspace();
    assert.equal(hBs.getState().doc.toString(), "$x$");
    assert.equal(hBs.getState().selection.main.head, 1);

    // Visual forward delete on `$\sum|\alpha x$` keeps space; 2nd forward delete cleans dangling space
    const hFwd = createSessionHarness("$\\sum\\alpha x$", 5);
    hFwd.session.deleteForwardFallback();
    assert.equal(hFwd.getState().doc.toString(), "$\\sum x$");
    assert.equal(hFwd.getState().selection.main.head, 5);

    const hFwd2 = createSessionHarness("$\\sum x$", 5);
    hFwd2.session.deleteForwardFallback();
    assert.equal(hFwd2.getState().doc.toString(), "$\\sum$");
    assert.equal(hFwd2.getState().selection.main.head, 5);
  });

  it("PLAN 118 — BUG-17, BUG-18, BUG-19, BUG-87 visual non-paste spacing, unclosed text scope, fallback backspace & empty replace", () => {
    // BUG-17: non-paste multi-char / backslash commits separate seams without breaking single-letter command typing
    const hCmd = createSessionHarness("$a+x$", 3);
    hCmd.session.commitTextInput("\\sum", false);
    assert.equal(hCmd.getState().doc.toString(), "$a+\\sum x$");
    assert.equal(hCmd.getState().selection.main.head, 7);

    const hDx = createSessionHarness("$\\sin$", 5);
    hDx.session.commitTextInput("dx", false);
    assert.equal(hDx.getState().doc.toString(), "$\\sin dx$");

    // Single letters and unfinished command prefixes must NEVER get blind leading spaces
    const hSingleL = createSessionHarness("$\\a$", 3);
    hSingleL.session.commitTextInput("l", false);
    assert.equal(hSingleL.getState().doc.toString(), "$\\al$");
    const hSingleH = createSessionHarness("$\\sin$", 5);
    hSingleH.session.commitTextInput("h", false);
    assert.equal(hSingleH.getState().doc.toString(), "$\\sinh$");
    const hPrefix = createSessionHarness("$\\a$", 3);
    hPrefix.session.commitTextInput("lpha", false);
    assert.equal(hPrefix.getState().doc.toString(), "$\\alpha$");

    // BUG-18: unclosed `\text{` skips boundary spacing, script normalization, and `$` exit
    const hUnclosedPaste = createSessionHarness("$\\text{\\sum+x$", 11);
    hUnclosedPaste.session.commitTextInput("y", true);
    assert.equal(hUnclosedPaste.getState().doc.toString(), "$\\text{\\sumy+x$");

    const hUnclosedReplace = makeSelectionHarness("$\\text{\\sum+x$", 11, 12);
    hUnclosedReplace.session.replaceSelection("y", false);
    assert.equal(hUnclosedReplace.getState().doc.toString(), "$\\text{\\sumyx$");

    const hUnclosedScript = createSessionHarness("$\\text{a$", 8);
    hUnclosedScript.session.commitTextInput("x_1", true);
    assert.equal(hUnclosedScript.getState().doc.toString(), "$\\text{ax_1$");

    const hUnclosedDollar = createSessionHarness("$\\text{a$", 8);
    hUnclosedDollar.session.commitTextInput("$", false);
    assert.equal(hUnclosedDollar.getState().doc.toString(), "$\\text{a$$");

    // BUG-19: deleteBackwardFallback protects `\sum+|x`, `$$\n\sum\n|x\n$$`, and `\sum |x`
    const hFbPlus = createSessionHarness("$\\sum+x$", 6);
    hFbPlus.session.deleteBackwardFallback();
    assert.equal(hFbPlus.getState().doc.toString(), "$\\sum x$");
    assert.equal(hFbPlus.getState().selection.main.head, 5);

    const hFbNewline = createSessionHarness("$$\n\\sum\nx\n$$", 8, true);
    hFbNewline.session.deleteBackwardFallback();
    assert.equal(hFbNewline.getState().doc.toString(), "$$\n\\sum x\n$$");
    assert.equal(hFbNewline.getState().selection.main.head, 7);

    const hFbSpace = createSessionHarness("$\\sum x$", 6);
    hFbSpace.session.deleteBackwardFallback();
    assert.equal(hFbSpace.getState().doc.toString(), "$x$");
    assert.equal(hFbSpace.getState().selection.main.head, 1);

    // BUG-87: replaceSelection("", false) still preserves boundary space
    const hEmptyRep = makeSelectionHarness("$\\sum\\alpha x$", 5, 11);
    hEmptyRep.session.replaceSelection("", false);
    assert.equal(hEmptyRep.getState().doc.toString(), "$\\sum x$");
    assert.equal(hEmptyRep.getState().selection.main.head, 5);
  });
});
