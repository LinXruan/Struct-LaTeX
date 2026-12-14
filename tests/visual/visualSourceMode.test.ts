import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import {
  isRegionCoveredBySourceRange,
  isSelectionInsideSourceRange,
  mapVisualSourceRange,
  resolveMathBlockFromEditButton,
  resolveSourceEntryPos,
} from "../../src/editor/visual/visualRegionLocator";

interface SpanSpec {
  typeId: number;
  from: number;
  to: number;
}

const NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting-math-begin" }),
  NodeType.define({ id: 3, name: "math" }),
  NodeType.define({ id: 4, name: "formatting-math-end" }),
]);

function tokenizeMath(text: string): SpanSpec[] {
  const spans: SpanSpec[] = [];
  let i = 0;

  while (i < text.length) {
    if (text.startsWith("$$", i)) {
      const end = text.indexOf("$$", i + 2);
      if (end !== -1) {
        spans.push({ typeId: 2, from: i, to: i + 2 });
        if (end > i + 2) spans.push({ typeId: 3, from: i + 2, to: end });
        spans.push({ typeId: 4, from: end, to: end + 2 });
        i = end + 2;
        continue;
      }
    }
    if (text[i] === "$" && text[i - 1] !== "\\") {
      const end = text.indexOf("$", i + 1);
      if (end !== -1) {
        spans.push({ typeId: 2, from: i, to: i + 1 });
        if (end > i + 1) spans.push({ typeId: 3, from: i + 1, to: end });
        spans.push({ typeId: 4, from: end, to: end + 1 });
        i = end + 1;
        continue;
      }
    }
    i++;
  }

  return spans;
}

class MockMathParser extends Parser {
  createParse(input: Input): PartialParse {
    const spans = tokenizeMath(input.read(0, input.length));
    const buffer: number[] = [];
    for (const s of spans) {
      buffer.push(s.typeId, s.from, s.to, 4);
    }
    const tree = Tree.build({
      buffer,
      nodeSet: NODE_SET,
      topID: 1,
      length: input.length,
    });
    return {
      parsedPos: input.length,
      stoppedAt: null,
      stopAt() {},
      advance: () => tree,
    };
  }
}

const mockLang = new Language(defineLanguageFacet(), new MockMathParser());

function makeState(doc: string, selection: number | EditorSelection = 0): EditorState {
  const sel = typeof selection === "number" ? EditorSelection.single(selection) : selection;
  return EditorState.create({
    doc,
    selection: sel,
    extensions: [language.of(mockLang), EditorState.allowMultipleSelections.of(true)],
  });
}

interface MockDomNode {
  classes: Set<string>;
  parent: MockDomNode | null;
  closest: (selector: string) => MockDomNode | null;
}

function makeMockDomNode(classNames: string[], parent: MockDomNode | null = null): MockDomNode {
  const classes = new Set(classNames);
  const node: MockDomNode = {
    classes,
    parent,
    closest(selector: string) {
      const targets = selector
        .split(",")
        .map((s) => s.trim().replace(/^\./, ""))
        .filter(Boolean);
      let cur: MockDomNode | null = node;
      while (cur) {
        if (targets.some((cls) => cur?.classes.has(cls))) return cur;
        cur = cur.parent;
      }
      return null;
    },
  };
  return node;
}

describe("Visual Math Temporary Source Mode", () => {
  it("maps sourceRange across inside edits, outer boundaries, and full deletion", () => {
    const state = makeState("ab $x+y$ cd");
    const range = { from: 3, to: 8 };

    // Typing inside the formula expands `to` while preserving `from`
    const insideInsert = state.update({ changes: { from: 5, to: 5, insert: "^2" } });
    assert.deepEqual(mapVisualSourceRange(range, insideInsert.changes), { from: 3, to: 10 });

    // Inserting right before `$` shifts `from` right (does not swallow outer text)
    const beforeInsert = state.update({ changes: { from: 3, to: 3, insert: "Z" } });
    assert.deepEqual(mapVisualSourceRange(range, beforeInsert.changes), { from: 4, to: 9 });

    // Appending right after closing `$` keeps `to` fixed so the caret exits source mode
    const afterInsert = state.update({ changes: { from: 8, to: 8, insert: "Z" } });
    assert.deepEqual(mapVisualSourceRange(range, afterInsert.changes), { from: 3, to: 8 });

    // Deleting the entire math span collapses sourceRange to null
    const fullDelete = state.update({ changes: { from: 3, to: 8, insert: "" } });
    assert.equal(mapVisualSourceRange(range, fullDelete.changes), null);
  });

  it("exits source mode iff selection leaves [from, to] (including multi-cursor)", () => {
    const range = { from: 3, to: 8 };
    assert.equal(isSelectionInsideSourceRange(EditorSelection.single(3), range), true);
    assert.equal(isSelectionInsideSourceRange(EditorSelection.single(5), range), true);
    assert.equal(isSelectionInsideSourceRange(EditorSelection.single(8), range), true);
    assert.equal(isSelectionInsideSourceRange(EditorSelection.single(2), range), false);
    assert.equal(isSelectionInsideSourceRange(EditorSelection.single(9), range), false);
    assert.equal(isSelectionInsideSourceRange(EditorSelection.single(2, 6), range), false);
    assert.equal(
      isSelectionInsideSourceRange(
        EditorSelection.create([EditorSelection.range(4, 5), EditorSelection.range(6, 7)]),
        range
      ),
      true
    );
    assert.equal(
      isSelectionInsideSourceRange(
        EditorSelection.create([EditorSelection.range(4, 5), EditorSelection.range(9, 10)]),
        range
      ),
      false
    );
  });

  it("checks region coverage and resolves source entry pos for multiline and single-line blocks", () => {
    const multilineDoc = "$$\n\\sum_{1+2}\n$$";
    const multilineState = makeState(multilineDoc);
    const multilineRegion = {
      blockFrom: 0,
      blockTo: multilineDoc.length,
      contentFrom: 2,
      contentTo: multilineDoc.length - 2,
      isBlock: true,
      isClosed: true,
    };
    assert.equal(resolveSourceEntryPos(multilineState.doc, multilineRegion), 3);
    assert.equal(
      isRegionCoveredBySourceRange(multilineRegion, { from: 0, to: multilineDoc.length }),
      true
    );
    assert.equal(
      isRegionCoveredBySourceRange(multilineRegion, { from: 20, to: 30 }),
      false
    );

    const singleState = makeState("$$\\sum_{1+2}$$");
    assert.equal(
      resolveSourceEntryPos(singleState.doc, {
        blockFrom: 0,
        blockTo: 14,
        contentFrom: 2,
        contentTo: 12,
        isBlock: true,
        isClosed: true,
      }),
      2
    );

    const emptyMultilineState = makeState("$$\n\n$$");
    assert.equal(
      resolveSourceEntryPos(emptyMultilineState.doc, {
        blockFrom: 0,
        blockTo: 6,
        contentFrom: 2,
        contentTo: 4,
        isBlock: true,
        isClosed: true,
      }),
      3
    );

    const emptySingleState = makeState("$$$$");
    assert.equal(
      resolveSourceEntryPos(emptySingleState.doc, {
        blockFrom: 0,
        blockTo: 4,
        contentFrom: 2,
        contentTo: 2,
        isBlock: true,
        isClosed: true,
      }),
      2
    );
  });

  it("resolves block MathRegion only for math .edit-block-button and ignores callouts or inline math", () => {
    const block = "$$\n\\sum_{1+2}\n$$";
    const doc = `${block}\n\n$x$`;
    const state = makeState(doc);

    const mathEmbedEl = makeMockDomNode(["cm-embed-block", "math", "math-block"]);
    const mathEditBtn = makeMockDomNode(["edit-block-button"], mathEmbedEl);
    const mathEditSvg = makeMockDomNode(["svg-icon"], mathEditBtn);

    const calloutEmbedEl = makeMockDomNode(["cm-embed-block", "cm-callout"]);
    const calloutEditBtn = makeMockDomNode(["edit-block-button"], calloutEmbedEl);

    const inlineMathEl = makeMockDomNode(["math"]);
    const inlineBtn = makeMockDomNode(["edit-block-button"], inlineMathEl);

    const mockView = {
      state,
      posAtDOM(el: unknown) {
        if (el === mathEmbedEl) return 0;
        if (el === inlineMathEl) return doc.indexOf("$x$");
        return -1;
      },
      posAtCoords: () => null,
    } as unknown as EditorView;

    const hit = resolveMathBlockFromEditButton(
      mockView,
      mathEditSvg as unknown as Element,
      100,
      50
    );
    assert.deepEqual(hit, {
      blockFrom: 0,
      blockTo: block.length,
      contentFrom: 2,
      contentTo: block.length - 2,
      isBlock: true,
      isClosed: true,
    });

    assert.equal(
      resolveMathBlockFromEditButton(mockView, calloutEditBtn as unknown as Element, 100, 50),
      null
    );
    assert.equal(
      resolveMathBlockFromEditButton(mockView, inlineBtn as unknown as Element, 100, 50),
      null
    );
  });
});
