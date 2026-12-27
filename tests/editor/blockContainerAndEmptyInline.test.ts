import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { history, undo } from "@codemirror/commands";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import {
  emptyInlinePairField,
  findEmptyInlinePairRegion,
  findEmptyMathBlockDeleteSpan,
  findMathRegion,
  getActiveEmptyInlinePairPos,
} from "../../src/editor/mathRegion";
import { executeSmartBackspace } from "../../src/editor/smartBackspace";
import { SmartInputProvider, tryExecuteSmartInputText } from "../../src/editor/smartInput";
import {
  findActiveVisualRegion,
  isVisualEligibleRegion,
} from "../../src/editor/visual/visualRegionLocator";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";
import { createFullHyperMdLanguage } from "../helpers/mockHyperMdLang";

function makeStatefulEditor(doc: string, cursor: number, customLang?: Language) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [
      history({ minDepth: 100 }),
      language.of(customLang ?? createFullHyperMdLanguage(false)),
      emptyInlinePairField,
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
    getDoc: () => state.doc.toString(),
    getCursor: () => state.selection.main.head,
    setCursor: (pos: number) => dispatch({ selection: EditorSelection.cursor(pos) }),
    edit: (from: number, to: number, insert: string, anchor?: number) =>
      dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(anchor ?? from + insert.length),
        userEvent: "input.type",
      }),
    undo: () => undo({ get state() { return state; }, dispatch }),
  };
}

function makeDefaultProvider(): SmartInputProvider {
  const compiled = compileRules(createDefaultRules("zh"));
  return {
    isEnabled: () => true,
    getCompiledRules: () => compiled,
    getDialect: () => "latex",
  };
}

describe("PLAN 100 — HyperMD-empty-line Scan & Empty Inline Pair Disambiguation", () => {
  it("scans through zero-width HyperMD-empty-line leaf nodes inside mid-line empty blocks", () => {
    // Replicates the exact Obsidian 1.16.2 HyperMD token stream observed via CDP on:
    // `设 $y_2 = -w_2$ ， $$\n\n$$`
    const doc = "设 $y_2 = -w_2$ ， $$\n\n$$";
    const openFrom = doc.indexOf("$$");
    const emptyLinePos = openFrom + 3;
    const closeFrom = doc.lastIndexOf("$$");

    const nodeSet = new NodeSet([
      NodeType.none,
      NodeType.define({ id: 1, name: "Document", top: true }),
      NodeType.define({
        id: 2,
        name: "formatting_formatting-math_formatting-math-begin_keyword_math_math-block",
      }),
      NodeType.define({ id: 3, name: "HyperMD-empty-line" }),
      NodeType.define({
        id: 4,
        name: "formatting_formatting-math_formatting-math-end_keyword_math_math-",
      }),
    ]);
    const obsLang = new Language(
      defineLanguageFacet({}),
      new (class extends Parser {
        createParse(input: Input): PartialParse {
          const tree = Tree.build({
            buffer: [
              2, openFrom, openFrom + 2, 4,
              3, emptyLinePos, emptyLinePos, 4,
              4, closeFrom, closeFrom + 2, 4,
            ],
            nodeSet,
            topID: 1,
            length: input.length,
          });
          return { parsedPos: input.length, stoppedAt: null, stopAt() {}, advance: () => tree };
        }
      })(),
      [],
      "obsidian-empty-line"
    );

    const h = makeStatefulEditor(doc, emptyLinePos, obsLang);
    const regionOnLine2 = findMathRegion(h.getState(), emptyLinePos);
    assert.deepEqual(regionOnLine2, {
      blockFrom: openFrom,
      blockTo: closeFrom + 2,
      contentFrom: openFrom + 2,
      contentTo: closeFrom,
      isBlock: true,
      isClosed: true,
    });
    assert.deepEqual(findEmptyMathBlockDeleteSpan(h.getState(), emptyLinePos), {
      from: openFrom,
      to: closeFrom + 2,
    });

    // Moving cursor between the two `$` of opening `$$` must NEVER classify as empty inline $|$
    h.setCursor(openFrom + 1);
    assert.equal(findEmptyInlinePairRegion(h.getState(), openFrom + 1), null);
    assert.equal(findActiveVisualRegion(h.getState(), openFrom + 1), null);
  });

  it("rejects unclosed standalone $$ and fuse-exceeded block $$ as empty inline pairs", () => {
    const unclosed = makeStatefulEditor("$$\nx + 1", 1);
    assert.equal(findEmptyInlinePairRegion(unclosed.getState(), 1), null);
    assert.equal(findActiveVisualRegion(unclosed.getState(), 1), null);

    // Oversized (>200 lines) closed block hits scan fuse on opening `$$`
    const hugeLines = ["$$", ...Array.from({ length: 210 }, (_, i) => `x_${i}`), "$$"].join("\n");
    const huge = makeStatefulEditor(hugeLines, 1);
    assert.equal(findEmptyInlinePairRegion(huge.getState(), 1), null);
    assert.equal(findActiveVisualRegion(huge.getState(), 1), null);
  });

  it("blocks visual mounting on pre-existing empty inline $$ even if HyperMD splits it into two $ tokens", () => {
    const doc = "设 $$";
    const splitNodeSet = new NodeSet([
      NodeType.none,
      NodeType.define({ id: 1, name: "Document", top: true }),
      NodeType.define({ id: 2, name: "formatting-math-begin" }),
      NodeType.define({ id: 3, name: "formatting-math-end" }),
    ]);
    const splitLang = new Language(
      defineLanguageFacet({}),
      new (class extends Parser {
        createParse(input: Input): PartialParse {
          const tree = Tree.build({
            buffer: [2, 2, 3, 4, 3, 3, 4, 4],
            nodeSet: splitNodeSet,
            topID: 1,
            length: input.length,
          });
          return { parsedPos: input.length, stoppedAt: null, stopAt() {}, advance: () => tree };
        }
      })(),
      [],
      "split-empty-inline"
    );

    // Pre-existing `$$` visited by cursor move has emptyInlinePairField === null
    const h = makeStatefulEditor(doc, 0, splitLang);
    h.setCursor(3);
    assert.equal(getActiveEmptyInlinePairPos(h.getState()), null);
    const reg = findMathRegion(h.getState(), 3);
    assert.ok(reg);
    assert.equal(isVisualEligibleRegion(h.getState(), reg), false);
    assert.equal(findActiveVisualRegion(h.getState(), 3), null);
  });

  it("preserves in-flight $|$ above an existing $$...$$ block across smartInput, visual, backspace, upgrade, and undo", () => {
    const provider = makeDefaultProvider();
    const initial = "设 \n$$\nx + 1\n$$";

    // 1. Typing `$` right above an existing `$$...$$` block activates emptyInlinePairField & visual math
    const h = makeStatefulEditor(initial, 2);
    assert.equal(tryExecuteSmartInputText(h.view, 2, "$", provider), true);
    assert.equal(h.getDoc(), "设 $$\n$$\nx + 1\n$$");
    assert.equal(h.getCursor(), 3);
    assert.equal(getActiveEmptyInlinePairPos(h.getState()), 3);

    const active = findActiveVisualRegion(h.getState(), 3);
    assert.deepEqual(active, {
      blockFrom: 2,
      blockTo: 4,
      contentFrom: 3,
      contentTo: 3,
      isBlock: false,
      isClosed: true,
    });

    // 2. Typing `/` immediately inside `$|$` triggers `\frac{}{}` (smartInput sees inMath = true)
    assert.equal(tryExecuteSmartInputText(h.view, 3, "/", provider), true);
    assert.equal(h.getDoc(), "设 $\\frac{}{}$\n$$\nx + 1\n$$");
    assert.equal(getActiveEmptyInlinePairPos(h.getState()), null);

    // 3. Backspacing empty `$|$` above `$$...$$` deletes the pair atomically
    const hBs = makeStatefulEditor(initial, 2);
    assert.equal(tryExecuteSmartInputText(hBs.view, 2, "$", provider), true);
    assert.equal(executeSmartBackspace(hBs.view, true, true), true);
    assert.equal(hBs.getDoc(), initial);
    assert.equal(getActiveEmptyInlinePairPos(hBs.getState()), null);

    // 4. Upgrading `$|$` above `$$...$$` with second `$` creates standalone block and Ctrl+Z restores active $|$
    const hUp = makeStatefulEditor("设\n$$\nx + 1\n$$", 1);
    assert.equal(tryExecuteSmartInputText(hUp.view, 1, "$", provider), true);
    assert.equal(hUp.getDoc(), "设 $$\n$$\nx + 1\n$$");
    assert.equal(tryExecuteSmartInputText(hUp.view, hUp.getCursor(), "$", provider), true);
    assert.equal(hUp.getDoc(), "设\n$$\n\n$$\n$$\nx + 1\n$$");
    assert.equal(getActiveEmptyInlinePairPos(hUp.getState()), null);
    assert.equal(hUp.undo(), true);
    assert.equal(hUp.getDoc(), "设 $$\n$$\nx + 1\n$$");
    assert.equal(getActiveEmptyInlinePairPos(hUp.getState()), 3);
    assert.ok(findActiveVisualRegion(hUp.getState(), 3));

    // 5. Deleting the last char of `$x$` above `$$...$$` keeps $|$ active in visual math
    const hEmpty = makeStatefulEditor("设 $x$\n$$\na + b\n$$", 4);
    hEmpty.edit(3, 4, "", 3);
    assert.equal(hEmpty.getDoc(), "设 $$\n$$\na + b\n$$");
    assert.equal(getActiveEmptyInlinePairPos(hEmpty.getState()), 3);
    assert.ok(findActiveVisualRegion(hEmpty.getState(), 3));

    // Moving away clears emptyInlinePairField so clicking back does NOT pop `[□|]`
    hEmpty.setCursor(0);
    assert.equal(getActiveEmptyInlinePairPos(hEmpty.getState()), null);
    hEmpty.setCursor(3);
    assert.equal(getActiveEmptyInlinePairPos(hEmpty.getState()), null);
    assert.equal(findActiveVisualRegion(hEmpty.getState(), 3), null);
  });

  it("ignores pastes, single-$ adjacency, and excluded code/frontmatter regions in emptyInlinePairField", () => {
    // Pasting `$$` places caret after `$$`
    const hPaste = makeStatefulEditor("foo ", 4);
    hPaste.edit(4, 4, "$$", 6);
    assert.equal(getActiveEmptyInlinePairPos(hPaste.getState()), null);

    // Inserting a single `$` immediately before an existing `$x$`
    const hSingle = makeStatefulEditor("$x$", 0);
    hSingle.edit(0, 0, "$", 1);
    assert.equal(getActiveEmptyInlinePairPos(hSingle.getState()), null);

    // Typing paired `$$` inside fenced code block
    const hCode = makeStatefulEditor("```\n\n```", 4);
    hCode.edit(4, 4, "$$", 5);
    assert.equal(getActiveEmptyInlinePairPos(hCode.getState()), null);

    // Native Obsidian `$` auto-close (`from=0, to=0, insert="$$", anchor=1`) works seamlessly
    const hNative = makeStatefulEditor("设 \n$$\nx\n$$", 2);
    hNative.edit(2, 2, "$$", 3);
    assert.equal(getActiveEmptyInlinePairPos(hNative.getState()), 3);
    assert.ok(findActiveVisualRegion(hNative.getState(), 3));
  });
});
