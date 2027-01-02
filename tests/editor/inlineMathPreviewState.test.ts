import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState, Text } from "@codemirror/state";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import {
  computeAboveScrollCompensation,
  computeHostVisibleClipRect,
  computeInlineMathPreviewAnchorRect,
  computeInlinePreviewReservePx,
  isAnchorIntersectingClip,
  isMultiLinePreviewSpan,
  resolveInlineMathPreviewTarget,
  resolveInlinePreviewStrutRange,
} from "../../src/editor/inlineMathPreviewState";
import { InlineMathPreviewConfig } from "../../src/input/types";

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
]);

function tokenizeMarkdownMath(text: string): SpanSpec[] {
  const spans: SpanSpec[] = [];
  let i = 0;

  while (i < text.length) {
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        spans.push({ typeId: 5, from: i, to: end + 1 });
        i = end + 1;
        continue;
      }
    }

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

    if (text.startsWith("\\(", i)) {
      const end = text.indexOf("\\)", i + 2);
      if (end !== -1) {
        spans.push({ typeId: 2, from: i, to: i + 2 });
        if (end > i + 2) spans.push({ typeId: 3, from: i + 2, to: end });
        spans.push({ typeId: 4, from: end, to: end + 2 });
        i = end + 2;
        continue;
      }
    }

    i++;
  }

  return spans;
}

class MockMathParser extends Parser {
  createParse(input: Input): PartialParse {
    const docText = input.read(0, input.length);
    const spans = tokenizeMarkdownMath(docText);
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

const mockMathLanguage = new Language(defineLanguageFacet(), new MockMathParser());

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
      language.of(mockMathLanguage),
      EditorState.readOnly.of(readOnly),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
}

function makeConfig(overrides: Partial<InlineMathPreviewConfig> = {}): InlineMathPreviewConfig {
  return {
    inlineMathPreview: "below",
    inlineMathPreviewOccupyLine: true,
    inlineMathPreviewAlign: "center",
    ...overrides,
  };
}

describe("Inline Math Preview State Resolver", () => {
  it("resolves anchor span, options, and normalized TeX for $...$ and \\(...\\)", () => {
    const doc = "Before $x^2 + \\frac{1}{2}$ after";
    const cursorInside = doc.indexOf("x^2") + 1;

    const below = resolveInlineMathPreviewTarget(makeState(doc, cursorInside), makeConfig());
    assert.deepEqual(below, {
      blockFrom: 7,
      blockTo: 26,
      contentFrom: 8,
      contentTo: 25,
      tex: "x^2 + \\frac{1}{2}",
      position: "below",
      occupyLine: true,
      align: "center",
      cursorEnabled: true,
      tokenCaretMode: "dim-boundary",
      parseAmbiguousBars: true,
    });

    const above = resolveInlineMathPreviewTarget(
      makeState(doc, cursorInside),
      makeConfig({ inlineMathPreview: "above", inlineMathPreviewOccupyLine: false, inlineMathPreviewAlign: "left" })
    );
    assert.equal(above?.position, "above");
    assert.equal(above?.occupyLine, false);
    assert.equal(above?.align, "left");
    assert.equal(above?.tex, "x^2 + \\frac{1}{2}");

    const parenDoc = "Test \\(a + b\\) end";
    const parenTarget = resolveInlineMathPreviewTarget(
      makeState(parenDoc, parenDoc.indexOf("a + b") + 2),
      makeConfig()
    );
    assert.deepEqual(parenTarget, {
      blockFrom: 5,
      blockTo: 14,
      contentFrom: 7,
      contentTo: 12,
      tex: "a + b",
      position: "below",
      occupyLine: true,
      align: "center",
      cursorEnabled: true,
      tokenCaretMode: "dim-boundary",
      parseAmbiguousBars: true,
    });
  });

  it("normalizes Unicode math symbols for MathJax while preserving raw ∑/∏ limit semantics", () => {
    const doc = "$α + ∑_{k=1}^{n} k$";
    const target = resolveInlineMathPreviewTarget(makeState(doc, 3), makeConfig());
    assert.equal(target?.tex, "\\alpha + ∑_{k=1}^{n} k");
  });

  it("keeps preview visible during non-empty selections inside or covering an inline formula", () => {
    const doc = "A $x^2 + y^2$ B";
    const blockFrom = doc.indexOf("$");
    const blockTo = doc.lastIndexOf("$") + 1;
    const innerStart = doc.indexOf("x^2");

    // Partial inner selection (forward & backward)
    const innerSel = resolveInlineMathPreviewTarget(
      makeState(doc, EditorSelection.single(innerStart, innerStart + 3)),
      makeConfig()
    );
    assert.equal(innerSel?.tex, "x^2 + y^2");

    const innerReverse = resolveInlineMathPreviewTarget(
      makeState(doc, EditorSelection.single(innerStart + 3, innerStart)),
      makeConfig()
    );
    assert.equal(innerReverse?.tex, "x^2 + y^2");

    // Full formula selection including outer `$` delimiters (both directions)
    assert.equal(
      resolveInlineMathPreviewTarget(
        makeState(doc, EditorSelection.single(blockFrom, blockTo)),
        makeConfig()
      )?.tex,
      "x^2 + y^2"
    );
    assert.equal(
      resolveInlineMathPreviewTarget(
        makeState(doc, EditorSelection.single(blockTo, blockFrom)),
        makeConfig()
      )?.tex,
      "x^2 + y^2"
    );

    // Full `\(...\)` selection including 2-char delimiters
    const parenDoc = "Test \\(a + b\\) end";
    const pFrom = parenDoc.indexOf("\\(");
    const pTo = parenDoc.indexOf("\\)") + 2;
    assert.equal(
      resolveInlineMathPreviewTarget(
        makeState(parenDoc, EditorSelection.single(pFrom, pTo)),
        makeConfig()
      )?.tex,
      "a + b"
    );

    // Dragging from outside prose into the formula (head inside formula)
    assert.equal(
      resolveInlineMathPreviewTarget(
        makeState(doc, EditorSelection.single(0, innerStart + 2)),
        makeConfig()
      )?.tex,
      "x^2 + y^2"
    );

    // Whole-document selection (`Ctrl+A`) does not falsely trigger preview
    assert.equal(
      resolveInlineMathPreviewTarget(
        makeState(doc, EditorSelection.single(0, doc.length)),
        makeConfig()
      ),
      null
    );
  });

  it("returns null for off setting, readOnly, and multiple cursors", () => {
    const doc = "A $x^2 + y^2$ B";
    const start = doc.indexOf("x^2");

    assert.equal(
      resolveInlineMathPreviewTarget(makeState(doc, start), makeConfig({ inlineMathPreview: "off" })),
      null
    );
    assert.equal(resolveInlineMathPreviewTarget(makeState(doc, start, true), makeConfig()), null);
    assert.equal(
      resolveInlineMathPreviewTarget(
        makeState(
          doc,
          EditorSelection.create([EditorSelection.cursor(start), EditorSelection.cursor(start + 4)])
        ),
        makeConfig()
      ),
      null
    );
  });

  it("returns null for block math, empty inline math, plain text, and inline code", () => {
    const blockDoc = "$$x^2 + 1$$";
    assert.equal(resolveInlineMathPreviewTarget(makeState(blockDoc, 4), makeConfig()), null);

    const emptyDoc = "a $   $ b";
    assert.equal(resolveInlineMathPreviewTarget(makeState(emptyDoc, 4), makeConfig()), null);

    const plainDoc = "plain $x$ text";
    assert.equal(resolveInlineMathPreviewTarget(makeState(plainDoc, 2), makeConfig()), null);

    const codeDoc = "`$x^2$`";
    assert.equal(resolveInlineMathPreviewTarget(makeState(codeDoc, 3), makeConfig()), null);
  });

  it("centers single-line previews with container clamping and aligns left when configured", () => {
    const lineStart = { left: 100, right: 100, top: 100, bottom: 124 };
    const start = { left: 300, right: 300, top: 100, bottom: 124 };
    const end = { left: 420, right: 420, top: 100, bottom: 124 };
    const clampBounds = { left: 100, right: 700 };
    const viewport = { left: 0, right: 1200 };

    // Centered: midpoint = 360, width = 80 -> left = 320
    assert.deepEqual(
      computeInlineMathPreviewAnchorRect({
        startCoords: start,
        endCoords: end,
        firstLineStartCoords: lineStart,
        lastLineStartCoords: lineStart,
        position: "below",
        align: "center",
        tooltipWidth: 80,
        clampBounds,
        fallbackClampBounds: viewport,
      }),
      { left: 320, right: 420, top: 100, bottom: 124 }
    );

    // Near left margin: short formula `$x$` at [100, 120], tooltip width 60 -> clamped to 100
    const leftEdgeRect = computeInlineMathPreviewAnchorRect({
      startCoords: { left: 100, right: 100, top: 100, bottom: 124 },
      endCoords: { left: 120, right: 120, top: 100, bottom: 124 },
      firstLineStartCoords: lineStart,
      lastLineStartCoords: lineStart,
      position: "below",
      align: "center",
      tooltipWidth: 60,
      clampBounds,
      fallbackClampBounds: viewport,
    });
    assert.equal(leftEdgeRect?.left, 100);
    assert.equal(leftEdgeRect?.right, 160);

    // Near right margin: [670, 700], tooltip width 80 -> clamped to 700 - 80 = 620
    const rightEdgeRect = computeInlineMathPreviewAnchorRect({
      startCoords: { left: 670, right: 670, top: 100, bottom: 124 },
      endCoords: { left: 700, right: 700, top: 100, bottom: 124 },
      firstLineStartCoords: lineStart,
      lastLineStartCoords: lineStart,
      position: "below",
      align: "center",
      tooltipWidth: 80,
      clampBounds,
      fallbackClampBounds: viewport,
    });
    assert.equal(rightEdgeRect?.left, 620);

    // Narrow table cell (`clampBounds` narrower than tooltip): falls back to viewport bounds
    const narrowCellRect = computeInlineMathPreviewAnchorRect({
      startCoords: { left: 310, right: 310, top: 100, bottom: 124 },
      endCoords: { left: 390, right: 390, top: 100, bottom: 124 },
      firstLineStartCoords: { left: 300, right: 300, top: 100, bottom: 124 },
      lastLineStartCoords: { left: 300, right: 300, top: 100, bottom: 124 },
      position: "below",
      align: "center",
      tooltipWidth: 160,
      clampBounds: { left: 300, right: 400 },
      fallbackClampBounds: viewport,
    });
    assert.equal(narrowCellRect?.left, 270);

    // Explicit left alignment stays anchored at start.left
    const leftAligned = computeInlineMathPreviewAnchorRect({
      startCoords: start,
      endCoords: end,
      firstLineStartCoords: lineStart,
      lastLineStartCoords: lineStart,
      position: "below",
      align: "left",
      tooltipWidth: 80,
      clampBounds,
      fallbackClampBounds: viewport,
    });
    assert.equal(leftAligned?.left, 300);
  });

  it("flushes wrapped multiline previews to the left edge for both below and above", () => {
    const line1Start = { left: 40, right: 40, top: 100, bottom: 124 };
    const start = { left: 260, right: 268, top: 100, bottom: 124 };
    const line2Start = { left: 56, right: 56, top: 124, bottom: 148 };
    const end = { left: 180, right: 188, top: 124, bottom: 148 };

    assert.equal(isMultiLinePreviewSpan(start, end), true);

    const below = computeInlineMathPreviewAnchorRect({
      startCoords: start,
      endCoords: end,
      firstLineStartCoords: line1Start,
      lastLineStartCoords: line2Start,
      position: "below",
      align: "center",
      tooltipWidth: 140,
      clampBounds: { left: 40, right: 600 },
    });
    assert.deepEqual(below, { left: 56, right: 268, top: 100, bottom: 148 });

    const above = computeInlineMathPreviewAnchorRect({
      startCoords: start,
      endCoords: end,
      firstLineStartCoords: line1Start,
      lastLineStartCoords: line2Start,
      position: "above",
      align: "center",
      tooltipWidth: 140,
      clampBounds: { left: 40, right: 600 },
    });
    assert.deepEqual(above, { left: 40, right: 268, top: 100, bottom: 148 });
  });

  it("handles partially off-viewport anchors cleanly", () => {
    const line2Start = { left: 40, right: 48, top: 124, bottom: 148 };
    const line2End = { left: 180, right: 188, top: 124, bottom: 148 };
    const line1Start = { left: 40, right: 48, top: 100, bottom: 124 };
    const formulaStart = { left: 260, right: 268, top: 100, bottom: 124 };

    assert.deepEqual(
      computeInlineMathPreviewAnchorRect({
        startCoords: null,
        endCoords: line2End,
        firstLineStartCoords: null,
        lastLineStartCoords: line2Start,
        position: "below",
        align: "center",
        tooltipWidth: 100,
      }),
      { left: 40, right: 188, top: 124, bottom: 148 }
    );
    assert.equal(
      computeInlineMathPreviewAnchorRect({
        startCoords: null,
        endCoords: line2End,
        firstLineStartCoords: null,
        lastLineStartCoords: line2Start,
        position: "above",
        align: "center",
        tooltipWidth: 100,
      }),
      null
    );
    assert.deepEqual(
      computeInlineMathPreviewAnchorRect({
        startCoords: formulaStart,
        endCoords: null,
        firstLineStartCoords: line1Start,
        lastLineStartCoords: null,
        position: "above",
        align: "center",
        tooltipWidth: 100,
      }),
      { left: 40, right: 268, top: 100, bottom: 124 }
    );
    assert.equal(
      computeInlineMathPreviewAnchorRect({
        startCoords: formulaStart,
        endCoords: null,
        firstLineStartCoords: line1Start,
        lastLineStartCoords: null,
        position: "below",
        align: "center",
        tooltipWidth: 100,
      }),
      null
    );
  });

  it("resolves UTF-16 surrogate-safe strut ranges, reserve metrics, and above scroll compensation", () => {
    const doc = Text.of(["$x^2$"]);
    assert.deepEqual(
      resolveInlinePreviewStrutRange(doc, {
        blockFrom: 0,
        blockTo: 5,
        position: "below",
        occupyLine: true,
      }),
      { from: 4, to: 5, side: "below" }
    );
    assert.deepEqual(
      resolveInlinePreviewStrutRange(doc, {
        blockFrom: 0,
        blockTo: 5,
        position: "above",
        occupyLine: true,
      }),
      { from: 0, to: 1, side: "above" }
    );
    assert.equal(
      resolveInlinePreviewStrutRange(doc, {
        blockFrom: 0,
        blockTo: 5,
        position: "below",
        occupyLine: false,
      }),
      null
    );

    // Unclosed formula ending with an astral Unicode symbol (UTF-16 surrogate pair)
    const astralDoc = Text.of(["$𝕏"]);
    assert.deepEqual(
      resolveInlinePreviewStrutRange(astralDoc, {
        blockFrom: 0,
        blockTo: astralDoc.length,
        position: "below",
        occupyLine: true,
      }),
      { from: 1, to: 3, side: "below" }
    );

    assert.equal(computeInlinePreviewReservePx(35.2, 4, 4), 44);
    assert.equal(computeInlinePreviewReservePx(0, 4, 4), 0);

    // Above scroll compensation: full pin in mid-viewport from exact measured line shift
    assert.deepEqual(computeAboveScrollCompensation(37.4, 44, 200, 0, 500), {
      scrollDelta: 37.4,
      nextApplied: 37.4,
    });
    // Near top of viewport (only 10px room above): scroll only what keeps pocket visible
    assert.deepEqual(computeAboveScrollCompensation(37.4, 44, 10, 0, 10), {
      scrollDelta: 3.3999999999999986,
      nextApplied: 3.3999999999999986,
    });
    // Very top of viewport (0px room above): do not scroll pocket offscreen
    assert.deepEqual(computeAboveScrollCompensation(37.4, 44, 0, 0, 0), {
      scrollDelta: 0,
      nextApplied: 0,
    });
    // Shrinking reverts up to applied compensation and available scrollTop
    assert.deepEqual(computeAboveScrollCompensation(-14, 30, 100, 37.4, 537.4), {
      scrollDelta: -14,
      nextApplied: 23.4,
    });
    assert.deepEqual(computeAboveScrollCompensation(-30, 0, 100, 10, 50), {
      scrollDelta: -10,
      nextApplied: 0,
    });
  });

  it("BUG-11: computes host/table visibility clip rect and detects scrolled-out table cells", () => {
    const hostRect = { left: 100, right: 900, top: 50, bottom: 650 };
    const tableRect = { left: 150, right: 700, top: 100, bottom: 400 };
    const clip = computeHostVisibleClipRect(hostRect, tableRect);
    assert.deepEqual(clip, { left: 150, right: 700, top: 100, bottom: 400 });
    assert.ok(clip);

    // Visible anchor inside clip
    assert.equal(
      isAnchorIntersectingClip(
        { left: 200, right: 260, top: 150, bottom: 174 },
        { left: 260, right: 280, top: 150, bottom: 174 },
        clip
      ),
      true
    );
    // Horizontally scrolled outside table widget
    assert.equal(
      isAnchorIntersectingClip(
        { left: 750, right: 800, top: 150, bottom: 174 },
        { left: 800, right: 830, top: 150, bottom: 174 },
        clip
      ),
      false
    );
    // Vertically scrolled outside host scroller
    assert.equal(
      isAnchorIntersectingClip(
        { left: 200, right: 260, top: 450, bottom: 474 },
        null,
        clip
      ),
      false
    );
    // Disjoint table rect outside host viewport
    assert.equal(
      computeHostVisibleClipRect(hostRect, { left: 150, right: 700, top: 700, bottom: 900 }),
      null
    );
  });
});
