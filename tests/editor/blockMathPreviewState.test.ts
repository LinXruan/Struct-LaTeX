import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { extractBlockquotePrefix } from "../../src/editor/blockquoteContext";
import {
  BlockMathPreviewConfig,
  classifyBlockPreviewTransition,
  resolveBlockMathPreviewTarget,
} from "../../src/editor/blockMathPreviewState";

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
  NodeType.define({ id: 5, name: "inline-code" }),
  NodeType.define({ id: 6, name: "formatting-quote" }),
]);

function tokenizeMarkdownBlockMath(text: string): SpanSpec[] {
  const spans: SpanSpec[] = [];
  const lines = text.split("\n");
  let offset = 0;
  let inBlockMath = false;

  for (const line of lines) {
    const prefix = extractBlockquotePrefix(line);
    let pos = 0;
    if (prefix.length > 0) {
      spans.push({ typeId: 6, from: offset, to: offset + prefix.length });
      pos = prefix.length;
    }

    while (pos < line.length) {
      if (inBlockMath) {
        const endIdx = line.indexOf("$$", pos);
        if (endIdx !== -1) {
          if (endIdx > pos) spans.push({ typeId: 3, from: offset + pos, to: offset + endIdx });
          spans.push({ typeId: 4, from: offset + endIdx, to: offset + endIdx + 2 });
          inBlockMath = false;
          pos = endIdx + 2;
        } else {
          if (pos < line.length) spans.push({ typeId: 3, from: offset + pos, to: offset + line.length });
          pos = line.length;
        }
        continue;
      }

      if (line[pos] === "`") {
        const end = line.indexOf("`", pos + 1);
        if (end !== -1) {
          spans.push({ typeId: 5, from: offset + pos, to: offset + end + 1 });
          pos = end + 1;
          continue;
        }
      }

      if (line.startsWith("$$", pos)) {
        const closeIdx = line.indexOf("$$", pos + 2);
        spans.push({ typeId: 2, from: offset + pos, to: offset + pos + 2 });
        if (closeIdx !== -1) {
          if (closeIdx > pos + 2) spans.push({ typeId: 3, from: offset + pos + 2, to: offset + closeIdx });
          spans.push({ typeId: 4, from: offset + closeIdx, to: offset + closeIdx + 2 });
          pos = closeIdx + 2;
        } else {
          if (pos + 2 < line.length) spans.push({ typeId: 3, from: offset + pos + 2, to: offset + line.length });
          inBlockMath = true;
          pos = line.length;
        }
        continue;
      }

      if (line[pos] === "$") {
        const closeIdx = line.indexOf("$", pos + 1);
        if (closeIdx > pos + 1) {
          spans.push({ typeId: 2, from: offset + pos, to: offset + pos + 1 });
          spans.push({ typeId: 3, from: offset + pos + 1, to: offset + closeIdx });
          spans.push({ typeId: 4, from: offset + closeIdx, to: offset + closeIdx + 1 });
          pos = closeIdx + 1;
          continue;
        }
      }

      pos++;
    }

    offset += line.length + 1;
  }

  return spans;
}

class MockBlockMathParser extends Parser {
  createParse(input: Input): PartialParse {
    const docText = input.read(0, input.length);
    const spans = tokenizeMarkdownBlockMath(docText);
    const buffer: number[] = [];
    for (const s of spans) {
      buffer.push(s.typeId, s.from, s.to, 4);
    }
    const tree = Tree.build({ buffer, nodeSet: NODE_SET, topID: 1, length: input.length });
    return {
      parsedPos: input.length,
      stoppedAt: null,
      stopAt() {},
      advance: () => tree,
    };
  }
}

const mockBlockMathLanguage = new Language(defineLanguageFacet(), new MockBlockMathParser());

function makeState(
  doc: string,
  selection: number | EditorSelection,
  readOnly = false
): EditorState {
  const sel = typeof selection === "number" ? EditorSelection.single(selection) : selection;
  return EditorState.create({
    doc,
    selection: sel,
    extensions: [
      language.of(mockBlockMathLanguage),
      EditorState.readOnly.of(readOnly),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
}

function makeConfig(overrides: Partial<BlockMathPreviewConfig> = {}): BlockMathPreviewConfig {
  return {
    blockPreviewCursorEnabled: true,
    sourcePreviewTokenCaretMode: "dim-boundary",
    parseAmbiguousBars: true,
    ...overrides,
  };
}

describe("Block Math Preview State Resolver", () => {
  it("resolves closed standalone, single-line, and blockquote/callout block math targets", () => {
    const multiline = "Intro\n$$\n\\frac{a}{b} + c\n$$\nOutro";
    const inside = multiline.indexOf("\\frac") + 2;
    const target = resolveBlockMathPreviewTarget(makeState(multiline, inside), makeConfig());

    assert.deepEqual(target, {
      blockFrom: multiline.indexOf("$$"),
      blockTo: multiline.lastIndexOf("$$") + 2,
      contentFrom: multiline.indexOf("$$") + 2,
      contentTo: multiline.lastIndexOf("$$"),
      endLineTo: multiline.lastIndexOf("$$") + 2,
      quoteDepth: 0,
      tex: "\\frac{a}{b} + c",
      tokenCaretMode: "dim-boundary",
      parseAmbiguousBars: true,
    });

    const singleLine = "foo $$x^2 + 1$$ bar";
    const singleTarget = resolveBlockMathPreviewTarget(
      makeState(singleLine, singleLine.indexOf("x^2") + 1),
      makeConfig({ sourcePreviewTokenCaretMode: "hide", parseAmbiguousBars: false })
    );
    assert.ok(singleTarget);
    assert.equal(singleTarget.endLineTo, singleLine.length);
    assert.equal(singleTarget.tex, "x^2 + 1");
    assert.equal(singleTarget.tokenCaretMode, "hide");
    assert.equal(singleTarget.parseAmbiguousBars, false);

    // Callout / blockquote continuation prefixes are masked out cleanly
    const callout = "> [!note]\n> $$\n> α + β\n> $$";
    const calloutTarget = resolveBlockMathPreviewTarget(
      makeState(callout, callout.indexOf("α")),
      makeConfig()
    );
    assert.ok(calloutTarget);
    assert.equal(calloutTarget.quoteDepth, 1);
    assert.equal(calloutTarget.tex, "\\alpha + \\beta");
  });

  it("keeps block preview active across contained and boundary-touching selections while ignoring Ctrl+A", () => {
    const doc = "Lead\n$$\na + b\n$$\nTail";
    const blockFrom = doc.indexOf("$$");
    const blockTo = doc.lastIndexOf("$$") + 2;
    const aPos = doc.indexOf("a + b");

    // Inner partial selection
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(aPos, aPos + 3)), makeConfig())
        ?.tex,
      "a + b"
    );

    // Full block selection including outer `$$` delimiters (forward & backward)
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(blockFrom, blockTo)), makeConfig())
        ?.tex,
      "a + b"
    );
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(blockTo, blockFrom)), makeConfig())
        ?.tex,
      "a + b"
    );

    // Dragging from prose above into block math (head inside block)
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(0, aPos + 2)), makeConfig())?.tex,
      "a + b"
    );

    // Whole-document selection (`Ctrl+A`) does not activate
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(0, doc.length)), makeConfig()),
      null
    );
  });

  it("rejects unclosed blocks, inline math, empty blocks, table cells, disabled setting, readOnly, and multi-cursor", () => {
    const unclosed = "$$\nx^2 + 1\nnext paragraph";
    assert.equal(resolveBlockMathPreviewTarget(makeState(unclosed, 5), makeConfig()), null);

    const inlineDoc = "value $x^2$ end";
    assert.equal(resolveBlockMathPreviewTarget(makeState(inlineDoc, 8), makeConfig()), null);

    const emptyBlock = "$$\n   \n$$";
    assert.equal(resolveBlockMathPreviewTarget(makeState(emptyBlock, 4), makeConfig()), null);

    const tableDoc = "| col1 | col2 |\n| --- | --- |\n| $$x^2$$ | ok |";
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(tableDoc, tableDoc.indexOf("x^2") + 1), makeConfig()),
      null
    );

    const closed = "$$\nx^2\n$$";
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(closed, 4), makeConfig({ blockPreviewCursorEnabled: false })),
      null
    );
    assert.equal(resolveBlockMathPreviewTarget(makeState(closed, 4, true), makeConfig()), null);
    assert.equal(
      resolveBlockMathPreviewTarget(
        makeState(closed, EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(5)])),
        makeConfig()
      ),
      null
    );
  });

  it("classifies block preview transitions cleanly across Live Preview, Visual Math, and readOnly", () => {
    const base = {
      docChanged: false,
      selectionChanged: false,
      syntaxTreeChanged: false,
      relevantEffect: false,
      prevLivePreview: true,
      nextLivePreview: true,
      prevVisual: false,
      nextVisual: false,
      prevReadOnly: false,
      nextReadOnly: false,
    };

    assert.equal(classifyBlockPreviewTransition(base), "keep");
    assert.equal(classifyBlockPreviewTransition({ ...base, selectionChanged: true }), "recompute");
    assert.equal(classifyBlockPreviewTransition({ ...base, syntaxTreeChanged: true }), "recompute");
    assert.equal(classifyBlockPreviewTransition({ ...base, nextVisual: true }), "clear");
    assert.equal(classifyBlockPreviewTransition({ ...base, nextLivePreview: false }), "clear");
    assert.equal(classifyBlockPreviewTransition({ ...base, nextReadOnly: true }), "clear");
    assert.equal(
      classifyBlockPreviewTransition({ ...base, prevReadOnly: true, nextReadOnly: false }),
      "recompute"
    );
  });
});
