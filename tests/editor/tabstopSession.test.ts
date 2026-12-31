import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { history, redo, undo } from "@codemirror/commands";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { adaptTopLevelBlockMathInsert } from "../../src/editor/blockMathContainer";
import { flattenMultilineInsert } from "../../src/editor/blockquoteContext";
import {
  SmartInputProvider,
  tryExecuteSmartInputText,
} from "../../src/editor/smartInput";
import {
  executeSmartJump,
  SmartJumpOptions,
  tryExecuteSmartJumpTrigger,
} from "../../src/editor/smartJump";
import {
  clearTabstopsEffect,
  createTabstopExtension,
  getActiveTabstops,
  hasActiveTabstops,
} from "../../src/editor/tabstopField";
import { createVimModeExtension, setVimModeEffect } from "../../src/editor/vimMode";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";
import { compileTriggerRules } from "../../src/input/triggerEngine";
import { InputRule } from "../../src/input/types";
import { resolveAutoDelimSizing, applyAutoDelimEditsToCursor } from "../../src/parser/autoDelimResolver";
import { getAnalyzedMathBlock } from "../../src/editor/mathRegion";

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
    extensions: [
      history({ minDepth: 100 }),
      language.of(createMathLanguage()),
      createVimModeExtension(),
      createTabstopExtension(),
    ],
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
    redo: () => redo({ get state() { return state; }, dispatch }),
  };
}

function makeProvider(extraRules: readonly InputRule[]): SmartInputProvider {
  const compiled = compileRules([...extraRules, ...createDefaultRules("zh")]);
  return {
    isEnabled: () => true,
    getCompiledRules: () => compiled,
    getDialect: () => "latex",
    getParseAmbiguousBars: () => true,
  };
}

function typeChars(view: EditorView, text: string, provider: SmartInputProvider): void {
  for (const ch of text) {
    const pos = view.state.selection.main.head;
    if (!tryExecuteSmartInputText(view, pos, ch, provider)) {
      view.dispatch({
        changes: { from: pos, to: pos, insert: ch },
        selection: { anchor: pos + ch.length },
        userEvent: "input.type",
      });
    }
  }
}

const MULTI_STOP_RULES: InputRule[] = [
  {
    id: "test-msu",
    name: "sum multi",
    group: "test",
    type: "text",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: "msu",
    replacement: "\\sum_{$0=${1}}^{${2}}${3}",
  },
  {
    id: "test-mfr",
    name: "frac multi",
    group: "test",
    type: "text",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: "mfr",
    replacement: "\\frac{$0}{${1}}${2}",
  },
  {
    id: "test-eval",
    name: "eval bar regex",
    group: "test",
    type: "regex",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: "ev([a-zA-Z0-9])([a-zA-Z0-9])",
    replacement: "\\left.$0\\right|_{$1}^{$2}${1}",
  },
  {
    id: "test-back",
    name: "backward order",
    group: "test",
    type: "text",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: "bfr",
    replacement: "\\frac{${2}}{${1}}${3}",
  },
  {
    id: "test-paren",
    name: "paren multi",
    group: "test",
    type: "text",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: "mp(",
    replacement: "($0)${1}",
  },
  {
    id: "test-link",
    name: "prose link",
    group: "test",
    type: "text",
    enabled: true,
    scope: "text",
    triggerMode: "auto",
    trigger: "mklink",
    replacement: "[$0](${1})${2}",
  },
];

describe("Tabstop Session — Ephemeral Runtime Jump Overlay", () => {
  it("steps through multi-stop template sequentially and falls back to smartJump after exit", () => {
    const { view, getState } = makeMockView("$$", 1);
    const provider = makeProvider(MULTI_STOP_RULES);

    typeChars(view, "msu", provider);
    assert.equal(getState().doc.toString(), "$\\sum_{=}^{}$");
    assert.equal(getState().selection.main.head, 7);
    assert.equal(hasActiveTabstops(getState()), true);

    typeChars(view, "i", provider);
    assert.equal(executeSmartJump(view, true, "rightSingle"), true);
    assert.equal(getState().selection.main.head, 9); // after `=`

    typeChars(view, "1", provider);
    assert.equal(executeSmartJump(view, true, "rightSingle"), true);
    assert.equal(getState().selection.main.head, 13); // inside `^{|}`

    typeChars(view, "n", provider);
    assert.equal(executeSmartJump(view, true, "rightSingle"), true);
    assert.equal(getState().selection.main.head, 15); // after `}`
    assert.equal(hasActiveTabstops(getState()), false);

    // Next Tab seamlessly falls back to smartJump math-block exit
    assert.equal(executeSmartJump(view, true, "rightSingle"), true);
    assert.equal(getState().doc.toString(), "$\\sum_{i=1}^{n}$ ");
    assert.equal(getState().selection.main.head, getState().doc.length);
  });

  it("skips trailing constant suffixes in regex rules with capture groups in a single Tab", () => {
    const { view, getState } = makeMockView("$$", 1);
    const provider = makeProvider(MULTI_STOP_RULES);

    typeChars(view, "ev01", provider);
    assert.equal(getState().doc.toString(), "$\\left.\\right|_{0}^{1}$");
    assert.equal(getState().selection.main.head, 7);

    typeChars(view, "x", provider);
    assert.equal(executeSmartJump(view, true, "rightSingle"), true);
    // Skips `\right|_{0}^{1}` in ONE jump straight to end of expression
    assert.equal(getState().selection.main.head, "$\\left.x\\right|_{0}^{1}".length);
    assert.equal(hasActiveTabstops(getState()), false);
  });

  it("preserves outer tabstop queue when ordinary single-stop input rules trigger inside $0", () => {
    const { view, getState } = makeMockView("$$", 1);
    const provider = makeProvider(MULTI_STOP_RULES);

    typeChars(view, "msu", provider);
    // Trigger ordinary `;a` -> `\alpha` (no follow-up stops) inside `$0`
    typeChars(view, ";a", provider);
    assert.equal(getState().doc.toString(), "$\\sum_{\\alpha=}^{}$");
    assert.equal(hasActiveTabstops(getState()), true);

    assert.equal(executeSmartJump(view, true, "rightSingle"), true);
    assert.equal(getState().selection.main.head, "$\\sum_{\\alpha=".length);
    typeChars(view, "0", provider);

    assert.equal(executeSmartJump(view, true, "rightSingle"), true);
    assert.equal(getState().selection.main.head, "$\\sum_{\\alpha=0}^{".length);
  });

  it("prepends nested multi-stop template stops inside the outer bounding box", () => {
    const { view, getState } = makeMockView("$$", 1);
    const provider = makeProvider(MULTI_STOP_RULES);

    typeChars(view, "msu", provider);
    typeChars(view, "i", provider);
    assert.equal(executeSmartJump(view, true, "rightSingle"), true); // land on `${1}` after `=`

    // Expand nested `mfr` inside `${1}`
    typeChars(view, "mfr", provider);
    assert.equal(getState().doc.toString(), "$\\sum_{i=\\frac{}{}}^{}$");
    assert.equal(getState().selection.main.head, "$\\sum_{i=\\frac{".length);

    typeChars(view, "1", provider);
    assert.equal(executeSmartJump(view, true, "rightSingle"), true); // inner denominator
    assert.equal(getState().selection.main.head, "$\\sum_{i=\\frac{1}{".length);

    typeChars(view, "2", provider);
    assert.equal(executeSmartJump(view, true, "rightSingle"), true); // inner exit
    assert.equal(getState().selection.main.head, "$\\sum_{i=\\frac{1}{2}".length);

    assert.equal(executeSmartJump(view, true, "rightSingle"), true); // outer superscript `${2}`
    assert.equal(getState().selection.main.head, "$\\sum_{i=\\frac{1}{2}}^{".length);

    typeChars(view, "n", provider);
    assert.equal(executeSmartJump(view, true, "rightSingle"), true); // outer exit `${3}`
    assert.equal(getState().selection.main.head, "$\\sum_{i=\\frac{1}{2}}^{n}".length);
    assert.equal(hasActiveTabstops(getState()), false);
  });

  it("supports intentional out-of-order backward stops while skipping manually passed forward stops", () => {
    const provider = makeProvider(MULTI_STOP_RULES);

    // 1. Intentional backward stop: `\frac{${2}}{${1}}${3}` starts in denominator, jumps back to numerator
    const back = makeMockView("$$", 1);
    typeChars(back.view, "bfr", provider);
    assert.equal(back.getState().selection.main.head, "$\\frac{}{".length);
    typeChars(back.view, "y", provider);

    assert.equal(executeSmartJump(back.view, true, "rightSingle"), true);
    assert.equal(back.getState().selection.main.head, "$\\frac{".length);
    typeChars(back.view, "x", provider);

    assert.equal(executeSmartJump(back.view, true, "rightSingle"), true);
    assert.equal(back.getState().selection.main.head, "$\\frac{x}{y}".length);

    // 2. Manual ArrowRight walking past forward `${1}` skips `${1}` instead of yanking backwards
    const fwd = makeMockView("$$", 1);
    typeChars(fwd.view, "msu", provider);
    typeChars(fwd.view, "i", provider);
    // Simulate ArrowRight past `=` and typing `1`
    fwd.view.dispatch({ selection: { anchor: "$\\sum_{i=".length }, userEvent: "select" });
    typeChars(fwd.view, "1", provider);

    assert.equal(executeSmartJump(fwd.view, true, "rightSingle"), true);
    assert.equal(fwd.getState().selection.main.head, "$\\sum_{i=1}^{".length);
  });

  it("clears session on escape, pointer click, out-of-scope move, selection, undo, Vim command mode, and full deletion", () => {
    const provider = makeProvider(MULTI_STOP_RULES);

    // Escape / clear effect
    const esc = makeMockView("$$", 1);
    typeChars(esc.view, "msu", provider);
    assert.equal(hasActiveTabstops(esc.getState()), true);
    esc.view.dispatch({ effects: clearTabstopsEffect.of(null) });
    assert.equal(hasActiveTabstops(esc.getState()), false);

    // Pointer click inside scope clears session
    const ptr = makeMockView("$$", 1);
    typeChars(ptr.view, "msu", provider);
    ptr.view.dispatch({ selection: { anchor: 8 }, userEvent: "select.pointer" });
    assert.equal(hasActiveTabstops(ptr.getState()), false);

    // Moving cursor outside [scopeFrom, scopeTo] clears session
    const oob = makeMockView("$a+$", 3);
    typeChars(oob.view, "msu", provider);
    assert.equal(hasActiveTabstops(oob.getState()), true);
    oob.view.dispatch({ selection: { anchor: 1 }, userEvent: "select" });
    assert.equal(hasActiveTabstops(oob.getState()), false);

    // Non-empty selection clears session
    const sel = makeMockView("$$", 1);
    typeChars(sel.view, "msu", provider);
    sel.view.dispatch({ selection: { anchor: 7, head: 8 }, userEvent: "select" });
    assert.equal(hasActiveTabstops(sel.getState()), false);

    // Undo clears session (and redo stays cleared)
    const hist = makeMockView("$$", 1);
    typeChars(hist.view, "msu", provider);
    assert.equal(hasActiveTabstops(hist.getState()), true);
    hist.undo();
    assert.equal(hasActiveTabstops(hist.getState()), false);
    hist.redo();
    assert.equal(hasActiveTabstops(hist.getState()), false);

    // Vim command mode clears session
    const vim = makeMockView("$$", 1);
    typeChars(vim.view, "msu", provider);
    assert.equal(hasActiveTabstops(vim.getState()), true);
    vim.view.dispatch({ effects: setVimModeEffect.of("command") });
    assert.equal(hasActiveTabstops(vim.getState()), false);

    // Deleting across a stop prunes that stop; deleting entire template clears session
    const del = makeMockView("$$", 1);
    typeChars(del.view, "msu", provider);
    const s0 = getActiveTabstops(del.getState())!;
    assert.equal(s0.stops.length, 3);
    // Delete `=}^{}` (7..12) strictly crossing stops[0] (8) and stops[1] (11), leaving trailing stop (12)
    del.view.dispatch({ changes: { from: 7, to: 12, insert: "" }, selection: { anchor: 7 } });
    assert.equal(getActiveTabstops(del.getState())?.stops.length, 1);
    // Delete remaining template content
    const cur = getActiveTabstops(del.getState())!;
    del.view.dispatch({
      changes: { from: cur.scopeFrom, to: cur.scopeTo, insert: "" },
      selection: { anchor: cur.scopeFrom },
    });
    assert.equal(hasActiveTabstops(del.getState()), false);
  });

  it("tracks autoDelim expansion accurately and supports VisualMath caret alignment, trigger jumps, and non-rightSingle modes", () => {
    const provider = makeProvider(MULTI_STOP_RULES);

    // 1. autoDelim expanding `(...)` -> `\left(...\right)` preserves trailing `${1}` right after `\right)`
    const ad = makeMockView("$$", 1);
    typeChars(ad.view, "mp(", provider);
    assert.equal(ad.getState().doc.toString(), "$()$");
    typeChars(ad.view, "/", provider); // `(\frac{}{})`
    const analyzed = getAnalyzedMathBlock(ad.getState(), ad.getState().selection.main.head, {
      parseAmbiguousBars: true,
    })!;
    const relPos = ad.getState().selection.main.head - analyzed.region.contentFrom;
    const edits = resolveAutoDelimSizing(analyzed.tree, relPos, "expand");
    assert.ok(edits.length > 0);
    const nextRel = applyAutoDelimEditsToCursor(edits, relPos);
    ad.view.dispatch({
      changes: edits.map((e) => ({
        from: analyzed.region.contentFrom + e.from,
        to: analyzed.region.contentFrom + e.to,
        insert: e.insert,
      })),
      selection: { anchor: analyzed.region.contentFrom + nextRel },
      userEvent: "struct-latex.auto-delim",
    });
    assert.equal(ad.getState().doc.toString(), "$\\left(\\frac{}{}\\right)$");
    assert.equal(executeSmartJump(ad.view, true, "rightSingle"), true);
    assert.equal(ad.getState().selection.main.head, "$\\left(\\frac{}{}\\right)".length);

    // 2. VisualMath mode (`visualMode = true`) aligns cleanly to visual CaretStops
    const vis = makeMockView("$$", 1);
    typeChars(vis.view, "msu", provider);
    typeChars(vis.view, "i", provider);
    assert.equal(executeSmartJump(vis.view, true, "rightSingle", true), true);
    assert.equal(vis.getState().selection.main.head, "$\\sum_{i=".length);
    typeChars(vis.view, "1", provider);
    assert.equal(executeSmartJump(vis.view, true, "rightSingle", true), true);
    assert.equal(vis.getState().selection.main.head, "$\\sum_{i=1}^{".length);
    assert.equal(executeSmartJump(vis.view, true, "rightSingle", true), true);
    assert.equal(vis.getState().selection.main.head, "$\\sum_{i=1}^{}".length);
    assert.equal(hasActiveTabstops(vis.getState()), false);

    // 3. Input-trigger jump (`jj`) in `rightSingle` mode consumes active tabstop atomically
    const trig = makeMockView("$$", 1);
    const jumpOpts: SmartJumpOptions = {
      mode: "rightSingle",
      getTriggerRules: () =>
        compileTriggerRules([
          { id: "jj", name: "jj", group: "g", type: "text", enabled: true, trigger: "jj" },
        ]),
      getParseAmbiguousBars: () => true,
    };
    typeChars(trig.view, "ev01", provider);
    typeChars(trig.view, "xj", provider);
    const consumed = tryExecuteSmartJumpTrigger(
      trig.view,
      trig.getState().selection.main.head,
      "j",
      jumpOpts
    );
    assert.equal(consumed, true);
    assert.equal(trig.getState().doc.toString(), "$\\left.x\\right|_{0}^{1}$");
    assert.equal(trig.getState().selection.main.head, "$\\left.x\\right|_{0}^{1}".length);
    assert.equal(hasActiveTabstops(trig.getState()), false);

    // 4. `rightMulti` does not steal tabstops; leaving scope clears session
    const rm = makeMockView("$$", 1);
    typeChars(rm.view, "msu", provider);
    typeChars(rm.view, "ij", provider);
    assert.equal(executeSmartJump(rm.view, true, "rightMulti"), true);
    // `rightMulti` jumped over `=` inside scope; remaining forward stop `${1}` was passed so next Tab lands on `^{}`
    assert.equal(executeSmartJump(rm.view, true, "rightSingle"), true);
    assert.equal(rm.getState().selection.main.head, "$\\sum_{ij=}^{".length);
  });

  it("works for prose text-scope rules and preserves offsets through multiline flattening & block adaptation", () => {
    const provider = makeProvider(MULTI_STOP_RULES);

    // Prose rule `mklink` -> `[$0](${1})${2}` outside math
    const prose = makeMockView("", 0);
    typeChars(prose.view, "mklink", provider);
    assert.equal(prose.getState().doc.toString(), "[]()");
    assert.equal(prose.getState().selection.main.head, 1);

    typeChars(prose.view, "doc", provider);
    assert.equal(executeSmartJump(prose.view, true, "rightSingle"), true);
    assert.equal(prose.getState().selection.main.head, "[doc](".length);

    typeChars(prose.view, "url", provider);
    assert.equal(executeSmartJump(prose.view, true, "rightSingle"), true);
    assert.equal(prose.getState().selection.main.head, "[doc](url)".length);
    assert.equal(hasActiveTabstops(prose.getState()), false);
    // Subsequent Tab outside math returns false so native indentation works
    assert.equal(executeSmartJump(prose.view, true, "rightSingle"), false);

    // Multiline flatten remaps extraOffsets accurately
    const src = "\\begin{cases}\n  a & b\n\\end{cases}";
    const flat = flattenMultilineInsert(src, src.indexOf("a"), [src.indexOf("b"), src.length]);
    assert.equal(flat.insert, "\\begin{cases} a & b \\end{cases}");
    assert.equal(flat.cursorOffset, flat.insert.indexOf("a"));
    assert.deepEqual(flat.extraOffsets, [flat.insert.indexOf("b"), flat.insert.length]);

    // Top-level block math adaptation shifts extraOffsets when prepending newline
    const state = EditorState.create({ doc: "text ", selection: { anchor: 5 } });
    const adapted = adaptTopLevelBlockMathInsert(state, 5, 5, 5, "$$\n+\n$$", 3, [4, 7]);
    assert.equal(adapted.insert, "\n$$\n+\n$$");
    assert.equal(adapted.cursorOffset, 4);
    assert.deepEqual(adapted.extraOffsets, [5, 8]);
  });
});
