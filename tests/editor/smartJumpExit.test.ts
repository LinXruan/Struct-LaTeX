import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EditorState } from "@codemirror/state";
import {
  setTableCellEditorEffect,
  tableCellEditorField,
} from "../../src/editor/editorHostContext";
import { analyzeMathRegion, MathRegion } from "../../src/editor/mathRegion";
import { resolveMathBlockExit, resolveMathBlockLeftExit } from "../../src/editor/mathBlockExit";

function inlineRegion(blockFrom: number, blockTo: number): MathRegion {
  return {
    blockFrom,
    blockTo,
    contentFrom: blockFrom + 1,
    contentTo: blockTo - 1,
    isBlock: false,
    isClosed: true,
  };
}

function blockRegion(blockFrom: number, blockTo: number): MathRegion {
  return {
    blockFrom,
    blockTo,
    contentFrom: blockFrom + 2,
    contentTo: blockTo - 2,
    isBlock: true,
    isClosed: true,
  };
}

describe("Smart Jump — Left Math-Block Exit", () => {
  it("handles inline math left exit for tight text, existing space, and line start", () => {
    // Tight preceding text: inserts space and lands before it (`hello| $x$`)
    const sTight = EditorState.create({ doc: "hello$x$" });
    assert.deepEqual(resolveMathBlockLeftExit(sTight, inlineRegion(5, 8)), {
      kind: "insert",
      pos: 5,
      text: " ",
      anchor: 5,
    });

    // Existing horizontal space after preceding text: moves before space (`hello| $x$`)
    const sSpaced = EditorState.create({ doc: "hello  $x$" });
    assert.deepEqual(resolveMathBlockLeftExit(sSpaced, inlineRegion(7, 10)), {
      kind: "move",
      anchor: 5,
    });

    // Line start or indentation only: pure move to line start without inserting leading space
    const sStart = EditorState.create({ doc: "$x$" });
    assert.deepEqual(resolveMathBlockLeftExit(sStart, inlineRegion(0, 3)), {
      kind: "move",
      anchor: 0,
    });

    const sIndented = EditorState.create({ doc: "line1\n  $x$" });
    assert.deepEqual(resolveMathBlockLeftExit(sIndented, inlineRegion(8, 11)), {
      kind: "move",
      anchor: 6,
    });
  });

  it("handles block math left exit across previous line, first line, and inline-before-block text", () => {
    // Preceded by previous line: moves to end of previous line
    const sPrevLine = EditorState.create({ doc: "intro\n$$\nx\n$$" });
    assert.deepEqual(resolveMathBlockLeftExit(sPrevLine, blockRegion(6, 12)), {
      kind: "move",
      anchor: 5,
    });

    // At first line: inserts newline above $$ and lands at 0
    const sFirstLine = EditorState.create({ doc: "$$\nx\n$$" });
    assert.deepEqual(resolveMathBlockLeftExit(sFirstLine, blockRegion(0, 7)), {
      kind: "insert",
      pos: 0,
      text: "\n",
      anchor: 0,
    });

    // Preceded by non-whitespace text on same line: splits block onto next line
    const sSameLine = EditorState.create({ doc: "foo$$\nx\n$$" });
    assert.deepEqual(resolveMathBlockLeftExit(sSameLine, blockRegion(3, 10)), {
      kind: "insert",
      pos: 3,
      text: "\n",
      anchor: 3,
    });
  });

  it("caches analyzed math blocks independently per parseAmbiguousBars option on the same document", () => {
    const state = EditorState.create({ doc: "$|x|$" });
    const reg = inlineRegion(0, 5);
    const withBars = analyzeMathRegion(state, reg, { parseAmbiguousBars: true });
    const withoutBars = analyzeMathRegion(state, reg, { parseAmbiguousBars: false });

    assert.equal(withBars.tree.roots[0].kind, "bracket");
    assert.equal(withoutBars.tree.roots[0].kind, "atom");
    // Querying with both options keeps both entries cached without evicting each other
    assert.equal(analyzeMathRegion(state, reg, { parseAmbiguousBars: true }), withBars);
    assert.equal(analyzeMathRegion(state, reg, { parseAmbiguousBars: false }), withoutBars);
  });

  it("BUG-10: never inserts newlines on block-math left/right exit inside Live Preview cells, GFM tables, or blockquote tables", () => {
    const makeCellState = (doc: string) =>
      EditorState.create({ doc, extensions: [tableCellEditorField] }).update({
        effects: setTableCellEditorEffect.of(true),
      }).state;

    // Live Preview table cell `$$y^2$$` and `text $$y^2$$`
    const cellOnly = makeCellState("$$y^2$$");
    assert.deepEqual(resolveMathBlockLeftExit(cellOnly, blockRegion(0, 7)), {
      kind: "move",
      anchor: 0,
    });
    assert.deepEqual(resolveMathBlockExit(cellOnly, blockRegion(0, 7)), {
      kind: "insert",
      pos: 7,
      text: " ",
      anchor: 8,
    });

    const cellWithText = makeCellState("text $$y^2$$");
    assert.deepEqual(resolveMathBlockLeftExit(cellWithText, blockRegion(5, 12)), {
      kind: "move",
      anchor: 4,
    });

    const cellTight = makeCellState("text$$y^2$$");
    assert.deepEqual(resolveMathBlockLeftExit(cellTight, blockRegion(4, 11)), {
      kind: "insert",
      pos: 4,
      text: " ",
      anchor: 4,
    });

    // Source GFM table row `| $$y^2$$ |` and tight `|$$y^2$$|`
    const gfmDoc = "| H |\n| --- |\n| $$y^2$$ |";
    const gfmFrom = gfmDoc.indexOf("$$");
    const gfmState = EditorState.create({ doc: gfmDoc });
    const gfmLeft = resolveMathBlockLeftExit(gfmState, blockRegion(gfmFrom, gfmFrom + 7));
    const gfmRight = resolveMathBlockExit(gfmState, blockRegion(gfmFrom, gfmFrom + 7));
    assert.equal(gfmLeft?.kind === "insert" && gfmLeft.text.includes("\n"), false);
    assert.equal(gfmRight?.kind === "insert" && gfmRight.text.includes("\n"), false);

    // Blockquote GFM table row `> | $$y^2$$ |`
    const quoteGfmDoc = "> | H |\n> | --- |\n> | $$y^2$$ |";
    const quoteFrom = quoteGfmDoc.indexOf("$$");
    const quoteGfmState = EditorState.create({ doc: quoteGfmDoc });
    const qLeft = resolveMathBlockLeftExit(quoteGfmState, blockRegion(quoteFrom, quoteFrom + 7));
    const qRight = resolveMathBlockExit(quoteGfmState, blockRegion(quoteFrom, quoteFrom + 7));
    assert.equal(qLeft?.kind === "insert" && qLeft.text.includes("\n"), false);
    assert.equal(qRight?.kind === "insert" && qRight.text.includes("\n"), false);
  });
});
