import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState, Text, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import {
  extractBlockquotePrefix,
  getBlockquoteDepth,
  getLineBlockquoteInfo,
  isLineInBlockquote,
  isPosInBlockquote,
  isQuotePrefixNode,
  maskContinuationQuotePrefixes,
  stripBlockquotePrefix,
} from "../../src/editor/blockquoteContext";
import { resolveInlineMathPreviewTarget } from "../../src/editor/inlineMathPreviewState";
import { isPosInMarkdownTable } from "../../src/editor/markdownTable";
import {
  resolveMathBlockExit,
  resolveMathBlockLeftExit,
} from "../../src/editor/mathBlockExit";
import {
  analyzeMathRegion,
  collectVisibleMathRegions,
  findEmptyBlockPairRegion,
  findEmptyInlinePairRegion,
  findEmptyMathBlockDeleteSpan,
  findMathRegion,
} from "../../src/editor/mathRegion";
import { executeSmartBackspace } from "../../src/editor/smartBackspace";
import { SmartInputProvider, tryExecuteSmartInputText } from "../../src/editor/smartInput";
import { executeSmartJump } from "../../src/editor/smartJump";
import { flattenMultilineInsert } from "../../src/editor/textLineSanitizer";
import {
  findActiveVisualRegion,
  findAdjacentClosedMathRegion,
  isVisualEligibleRegion,
  resolveRegionFromClickedMathEl,
} from "../../src/editor/visual/visualRegionLocator";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";

interface SpanSpec {
  typeId: number;
  from: number;
  to: number;
}

const NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting_formatting-quote_formatting-quote-1_quote_quote-1" }),
  NodeType.define({ id: 3, name: "quote_quote-1" }),
  NodeType.define({ id: 4, name: "formatting_formatting-math_formatting-math-begin_math_math-block" }),
  NodeType.define({ id: 5, name: "math_math-block" }),
  NodeType.define({ id: 6, name: "formatting_formatting-math_formatting-math-end_math_math-block" }),
  NodeType.define({ id: 7, name: "formatting-math-begin" }),
  NodeType.define({ id: 8, name: "math" }),
  NodeType.define({ id: 9, name: "formatting-math-end" }),
]);

/**
 * Emulates Obsidian HyperMD's flat token stream across lines, emitting separate
 * `formatting-quote` tokens at the start of every blockquote/callout line (even inside
 * multiline `$$...$$` math blocks) and `quote` tokens for non-math quoted prose.
 */
function tokenizeHyperMd(text: string): SpanSpec[] {
  const spans: SpanSpec[] = [];
  const lines = text.split("\n");
  let offset = 0;
  let inBlockMath = false;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const prefix = extractBlockquotePrefix(line);
    let pos = 0;

    if (prefix.length > 0) {
      spans.push({ typeId: 2, from: offset, to: offset + prefix.length });
      pos = prefix.length;
    }

    while (pos < line.length) {
      if (inBlockMath) {
        const endIdx = line.indexOf("$$", pos);
        if (endIdx !== -1) {
          if (endIdx > pos) {
            spans.push({ typeId: 5, from: offset + pos, to: offset + endIdx });
          }
          spans.push({ typeId: 6, from: offset + endIdx, to: offset + endIdx + 2 });
          inBlockMath = false;
          pos = endIdx + 2;
        } else {
          spans.push({ typeId: 5, from: offset + pos, to: offset + line.length });
          pos = line.length;
        }
        continue;
      }

      if (line.startsWith("$$", pos)) {
        const closeIdx = line.indexOf("$$", pos + 2);
        if (closeIdx !== -1) {
          if (closeIdx === pos + 2) {
            pos += 4;
            continue;
          }
          spans.push({ typeId: 4, from: offset + pos, to: offset + pos + 2 });
          spans.push({ typeId: 5, from: offset + pos + 2, to: offset + closeIdx });
          spans.push({ typeId: 6, from: offset + closeIdx, to: offset + closeIdx + 2 });
          pos = closeIdx + 2;
          continue;
        }
        spans.push({ typeId: 4, from: offset + pos, to: offset + pos + 2 });
        inBlockMath = true;
        pos += 2;
        continue;
      }

      if (line[pos] === "$") {
        const closeIdx = line.indexOf("$", pos + 1);
        if (closeIdx > pos + 1) {
          spans.push({ typeId: 7, from: offset + pos, to: offset + pos + 1 });
          spans.push({ typeId: 8, from: offset + pos + 1, to: offset + closeIdx });
          spans.push({ typeId: 9, from: offset + closeIdx, to: offset + closeIdx + 1 });
          pos = closeIdx + 1;
          continue;
        }
      }

      const nextDollar = line.indexOf("$", pos);
      const end = nextDollar === -1 ? line.length : nextDollar;
      if (end > pos) {
        if (prefix.length > 0 && line.slice(pos, end).trim().length > 0) {
          spans.push({ typeId: 3, from: offset + pos, to: offset + end });
        }
      }
      pos = end === pos ? pos + 1 : end;
    }

    offset += line.length + 1;
  }

  return spans;
}

function buildHyperMdTree(docText: string): Tree {
  const spans = tokenizeHyperMd(docText);
  const buffer: number[] = [];
  for (const s of spans) {
    buffer.push(s.typeId, s.from, s.to, 4);
  }
  return Tree.build({
    buffer,
    nodeSet: NODE_SET,
    topID: 1,
    length: docText.length,
  });
}

class FakeHyperMdParser extends Parser {
  createParse(input: Input): PartialParse {
    const text = input.read(0, input.length);
    return {
      parsedPos: input.length,
      stoppedAt: null,
      advance: () => buildHyperMdTree(text),
      stopAt: () => undefined,
    };
  }
}

const HYPER_MD_LANG = new Language(defineLanguageFacet(), new FakeHyperMdParser(), [], "hypermd");

function makeState(doc: string, cursor = 0): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [HYPER_MD_LANG, language.of(HYPER_MD_LANG)],
  });
}

function makeMockView(doc: string, cursor: number): { view: EditorView; getState: () => EditorState } {
  let state = makeState(doc, cursor);
  const view = {
    composing: false,
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  return { view, getState: () => state };
}

describe("Callout, Blockquote & Non-Standalone Block Math Compatibility (PLAN 65)", () => {
  it("parses single, nested, indented, and list-nested blockquote prefixes uniformly", () => {
    assert.deepEqual(getLineBlockquoteInfo("> $$"), {
      prefixLen: 2,
      continuationPrefix: "> ",
      depth: 1,
    });
    assert.deepEqual(getLineBlockquoteInfo("> > $x$"), {
      prefixLen: 4,
      continuationPrefix: "> > ",
      depth: 2,
    });
    assert.deepEqual(getLineBlockquoteInfo("  > [!note]"), {
      prefixLen: 4,
      continuationPrefix: "  > ",
      depth: 1,
    });
    assert.deepEqual(getLineBlockquoteInfo("- > $$x$$"), {
      prefixLen: 4,
      continuationPrefix: "  > ",
      depth: 1,
    });
    assert.deepEqual(getLineBlockquoteInfo("1. > > $x$"), {
      prefixLen: 7,
      continuationPrefix: "   > > ",
      depth: 2,
    });
    assert.deepEqual(getLineBlockquoteInfo("- plain list item"), {
      prefixLen: 0,
      continuationPrefix: "",
      depth: 0,
    });

    assert.equal(extractBlockquotePrefix(">>x"), ">>");
    assert.equal(stripBlockquotePrefix("> > \\frac{a}{b}"), "\\frac{a}{b}");
    assert.equal(getBlockquoteDepth("1. > > $x$"), 2);
  });

  it("detects blockquotes/callouts of any length, no-space headers, list-nested quotes, and strict lazy continuations", () => {
    const lines: string[] = [
      "> [!note]+电路符号相关", // 1: no-space callout header
      "> $x + y$", // 2: body
      "lazy continuation line", // 3: true lazy continuation
      ">", // 4: blank quote line
      "NOT lazy after blank quote line", // 5: CommonMark new paragraph
      "", // 6: blank separator
      "- > [!tip] List-nested callout", // 7: list-nested callout
      "  > $a$", // 8: indented quote continuation
      "# Heading breaks lazy continuation", // 9
      "plain after heading", // 10
      "> quote before fence", // 11
      "```", // 12: fence breaks lazy continuation
      "plain inside fence", // 13
      "> quote before list", // 14
      "- list item breaks lazy continuation", // 15
      "> quote before hr", // 16
      "---", // 17: thematic break breaks lazy continuation
      "plain after hr", // 18
      "> quote before plain math", // 19
      "> $$", // 20
      "> x", // 21
      "> $$", // 22
    ];
    const doc = Text.of(lines);

    assert.equal(isLineInBlockquote(doc, 1), true);
    assert.equal(isLineInBlockquote(doc, 2), true);
    assert.equal(isLineInBlockquote(doc, 3), true);
    assert.equal(isLineInBlockquote(doc, 4), true);
    assert.equal(isLineInBlockquote(doc, 5), false);
    assert.equal(isLineInBlockquote(doc, 6), false);
    assert.equal(isLineInBlockquote(doc, 7), true);
    assert.equal(isLineInBlockquote(doc, 8), true);
    assert.equal(isLineInBlockquote(doc, 9), false);
    assert.equal(isLineInBlockquote(doc, 10), false);
    assert.equal(isLineInBlockquote(doc, 11), true);
    assert.equal(isLineInBlockquote(doc, 12), false);
    assert.equal(isLineInBlockquote(doc, 14), true);
    assert.equal(isLineInBlockquote(doc, 15), false);
    assert.equal(isLineInBlockquote(doc, 16), true);
    assert.equal(isLineInBlockquote(doc, 17), false);
    assert.equal(isLineInBlockquote(doc, 18), false);
    assert.equal(isLineInBlockquote(doc, 22), true);

    // >500-line Callout still recognized immediately (O(1) on quoted lines)
    const longCallout = Text.of(["> [!note] Long", ...Array.from({ length: 600 }, () => "> body")]);
    assert.equal(isLineInBlockquote(longCallout, 601), true);
  });

  it("masks continuation prefixes 1:1 and flattens multiline insertions symmetrically", () => {
    const raw = "\n> \\frac{a}{b}\n> x > y\n> > z\n> ";
    const masked = maskContinuationQuotePrefixes(raw, 1);
    assert.equal(masked.length, raw.length);
    assert.equal(masked, "\n  \\frac{a}{b}\n  x > y\n  > z\n  ");

    const nestedRaw = "\n> > a\n> > > b\n> > ";
    const nestedMasked = maskContinuationQuotePrefixes(nestedRaw, 2);
    assert.equal(nestedMasked.length, nestedRaw.length);
    assert.equal(nestedMasked, "\n    a\n    > b\n    ");

    assert.equal(maskContinuationQuotePrefixes("\n> x\n> y", 0), "\n> x\n> y");

    // Symmetric trimming inside outer `$$...$$` regardless of cursorOffset
    assert.deepEqual(flattenMultilineInsert("$$\n\n$$", 3), {
      insert: "$$$$",
      cursorOffset: 2,
    });
    assert.deepEqual(flattenMultilineInsert("$$\nx\n$$", 0), {
      insert: "$$x$$",
      cursorOffset: 0,
    });
    assert.deepEqual(flattenMultilineInsert("$$\nx\n$$", 7), {
      insert: "$$x$$",
      cursorOffset: 5,
    });
    assert.deepEqual(flattenMultilineInsert("$$\nx\n$$", 4), {
      insert: "$$x$$",
      cursorOffset: 3,
    });
    assert.deepEqual(flattenMultilineInsert("$$\n  x  \n$$", 5), {
      insert: "$$x$$",
      cursorOffset: 2,
    });

    const flattenedMatb = flattenMultilineInsert("\\begin{bmatrix}\n\n\\end{bmatrix}", 16);
    assert.deepEqual(flattenedMatb, {
      insert: "\\begin{bmatrix}  \\end{bmatrix}",
      cursorOffset: 16,
    });

    const flattenedMb22 = flattenMultilineInsert(
      "\\begin{bmatrix}\n   &  \\\\\n   & \n\\end{bmatrix}",
      18
    );
    assert.deepEqual(flattenedMb22, {
      insert: "\\begin{bmatrix}  &  \\\\ & \\end{bmatrix}",
      cursorOffset: 16,
    });
  });

  it("enforces quote depth floor in isQuotePrefixNode and exact depth match on blank lines", () => {
    const nestedDoc = Text.of(["> > $$", "> > x", "> outer", "> $$"]);
    const outerLine = nestedDoc.line(3);
    assert.equal(isQuotePrefixNode(nestedDoc, outerLine.from, outerLine.from + 2, "formatting-quote", 2), false);

    const innerLine = nestedDoc.line(2);
    assert.equal(isQuotePrefixNode(nestedDoc, innerLine.from, innerLine.from + 4, "formatting-quote", 2), true);
    assert.equal(isQuotePrefixNode(nestedDoc, innerLine.from, innerLine.from + 5, "formatting-quote", 2), false);

    // Unclosed inner `> > $$` must NOT merge with outer `> outer` line
    const unclosedNested = "> > $$\n> > x\n> outer\n> $$";
    const sNested = makeState(unclosedNested, unclosedNested.indexOf("x"));
    const regNested = findMathRegion(sNested, unclosedNested.indexOf("x"));
    assert.ok(regNested);
    assert.equal(regNested.isClosed, false);

    // Blank line with mismatched quote depth must NOT inherit math state across depths
    const mismatch1 = "$$\na\n\n> ";
    assert.equal(findMathRegion(makeState(mismatch1, mismatch1.length), mismatch1.length), null);

    const mismatch2 = "> > $$\n> > a\n> ";
    assert.equal(findMathRegion(makeState(mismatch2, mismatch2.length), mismatch2.length), null);
  });

  it("locates and analyzes multiline block math inside Callouts across HyperMD quote tokens", () => {
    const doc = "> [!note]+ Title\n> $$\n> \\frac{a}{b}\n> + c\n> $$";
    const fracPos = doc.indexOf("a");
    const state = makeState(doc, fracPos);

    const region = findMathRegion(state, fracPos);
    assert.ok(region);
    assert.equal(region.isBlock, true);
    assert.equal(region.isClosed, true);
    assert.equal(doc.slice(region.blockFrom, region.blockTo), "$$\n> \\frac{a}{b}\n> + c\n> $$");

    // Cursor strictly before `>` on a continuation line is outside math content
    const beforeQuotePos = doc.indexOf("> \\frac");
    assert.equal(findMathRegion(state, beforeQuotePos), null);

    // Analyzed tree masks continuation `>` so no bogus `>` atoms appear
    const analyzed = analyzeMathRegion(state, region);
    assert.equal(analyzed.tree.source.includes(">"), false);
    assert.equal(analyzed.tree.roots.length, 3); // \frac{a}{b}, +, c

    // Visible range scanner also finds the full quoted block math
    const visible = collectVisibleMathRegions(state, [{ from: 0, to: doc.length }]);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].blockFrom, region.blockFrom);
    assert.equal(visible[0].blockTo, region.blockTo);
  });

  it("fixes empty block delete span Case 2 so closed block opening $$ is never partially deleted", () => {
    // Non-empty closed multiline block at opening `> $$|`: must return null
    const nonEmptyClosed = "> [!note]+ Title\n> $$\n> x\n> $$";
    const nonEmptyOpenEnd = nonEmptyClosed.indexOf("$$") + 2;
    assert.equal(
      findEmptyMathBlockDeleteSpan(makeState(nonEmptyClosed, nonEmptyOpenEnd), nonEmptyOpenEnd),
      null
    );

    // Empty closed multiline block at opening `> $$|`: Case 3 deletes ENTIRE block (no orphan closing $$)
    const emptyClosed = "> [!note]+ Title\n> $$\n> \n> $$";
    const emptyOpenEnd = emptyClosed.indexOf("$$") + 2;
    const emptyState = makeState(emptyClosed, emptyOpenEnd);
    const fullSpan = findEmptyMathBlockDeleteSpan(emptyState, emptyOpenEnd);
    assert.ok(fullSpan);
    assert.equal(
      emptyClosed.slice(0, fullSpan.from) + emptyClosed.slice(fullSpan.to),
      "> [!note]+ Title\n> "
    );

    // Empty quoted blank line inside block math: deletes full block
    const caretPos = emptyClosed.indexOf("> \n> $$") + 2;
    const caretState = makeState(emptyClosed, caretPos);
    const caretSpan = findEmptyMathBlockDeleteSpan(caretState, caretPos);
    assert.ok(caretSpan);
    assert.equal(
      emptyClosed.slice(0, caretSpan.from) + emptyClosed.slice(caretSpan.to),
      "> [!note]+ Title\n> "
    );

    // Standalone unclosed `> $$|` deletes just `$$`, preserving `> `
    const standalone = "> [!note]+ Title\n> $$";
    assert.deepEqual(findEmptyMathBlockDeleteSpan(makeState(standalone, standalone.length), standalone.length), {
      from: standalone.length - 2,
      to: standalone.length,
    });
  });

  it("never mis-identifies closed block $$ delimiters as empty inline $|$ pairs", () => {
    const doc = "> [!note]+ Title\n> $$\n> afafaf\n> $$";
    const openMid = doc.indexOf("$$") + 1;
    const closeMid = doc.lastIndexOf("$$") + 1;

    assert.equal(findEmptyInlinePairRegion(makeState(doc, openMid), openMid), null);
    assert.equal(findMathRegion(makeState(doc, openMid), openMid), null);
    assert.equal(findEmptyInlinePairRegion(makeState(doc, closeMid), closeMid), null);
    assert.equal(findMathRegion(makeState(doc, closeMid), closeMid), null);

    // Empty single-line block pair `> $$|$$` is recognized and deleted atomically
    const emptySingle = "> [!note]+ Title\n> $$$$";
    const emptyMid = emptySingle.length - 2;
    const emptySingleState = makeState(emptySingle, emptyMid);
    assert.deepEqual(findEmptyBlockPairRegion(emptySingleState, emptyMid), {
      blockFrom: emptyMid - 2,
      blockTo: emptyMid + 2,
      contentFrom: emptyMid,
      contentTo: emptyMid,
      isBlock: true,
      isClosed: true,
    });

    // Adjacent closed non-empty block math `$$x$$|$$y$$` must NOT trigger empty block pair
    const adjacent = "$$x$$$$y$$";
    assert.equal(findEmptyBlockPairRegion(makeState(adjacent, 5), 5), null);
  });

  it("flattens smart input and preserves prefixes (including list-nested quotes) on jump/delete", () => {
    const compiled = compileRules(createDefaultRules("zh"));
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
      getParseAmbiguousBars: () => true,
    };

    // 1st `$` -> `> $|$`, 2nd `$` -> `> $$|$$`, 3rd `$` ignored
    const step1 = makeMockView("> [!note]\n> ", "> [!note]\n> ".length);
    assert.equal(tryExecuteSmartInputText(step1.view, step1.getState().selection.main.head, "$", provider), true);
    assert.equal(step1.getState().doc.toString(), "> [!note]\n> $$");
    assert.equal(tryExecuteSmartInputText(step1.view, step1.getState().selection.main.head, "$", provider), true);
    assert.equal(step1.getState().doc.toString(), "> [!note]\n> $$$$");
    assert.equal(tryExecuteSmartInputText(step1.view, step1.getState().selection.main.head, "$", provider), false);

    // List-nested quote `- > $|$` upgrades to `- > $$|$$`
    const listStep = makeMockView("- > $$", "- > $".length);
    assert.equal(tryExecuteSmartInputText(listStep.view, listStep.getState().selection.main.head, "$", provider), true);
    assert.equal(listStep.getState().doc.toString(), "- > $$$$");

    // Multiline matrix `mb22` inside quote flattens cleanly
    const mbDoc = "> [!note]\n> $$mb2$$";
    const mbPos = mbDoc.indexOf("mb2") + 3;
    const mbView = makeMockView(mbDoc, mbPos);
    assert.equal(tryExecuteSmartInputText(mbView.view, mbPos, "2", provider), true);
    assert.equal(mbView.getState().doc.toString(), "> [!note]\n> $$\\begin{bmatrix}  &  \\\\ & \\end{bmatrix}$$");

    // Structural delete and jump inside Callout
    const delDoc = "> [!note]\n> $$\n> \\frac{a}{b}\n> $$";
    const delView = makeMockView(delDoc, delDoc.indexOf("{b}") + 3);
    assert.equal(executeSmartBackspace(delView.view, true), true);
    assert.equal(delView.getState().doc.toString(), "> [!note]\n> $$\n> \n> $$");

    const exitEofDoc = "> [!note]\n> $$\n> x\n> $$";
    const exitEofView = makeMockView(exitEofDoc, exitEofDoc.indexOf("x") + 1);
    assert.equal(executeSmartJump(exitEofView.view, true, "rightSingle"), true);
    assert.equal(exitEofView.getState().doc.toString(), "> [!note]\n> $$\n> x\n> $$\n> ");

    // List-nested quote left exit (line 1) & right exit (EOF) keep space-aligned `  > ` continuation
    const listBlockDoc = "- > $$x$$";
    const listState = makeState(listBlockDoc, listBlockDoc.indexOf("x"));
    const listRegion = findMathRegion(listState, listBlockDoc.indexOf("x"))!;
    assert.deepEqual(resolveMathBlockLeftExit(listState, listRegion), {
      kind: "insert",
      pos: 4,
      text: "\n  > ",
      anchor: 4,
    });
    assert.deepEqual(resolveMathBlockExit(listState, listRegion), {
      kind: "insert",
      pos: listBlockDoc.length,
      text: "\n  > ",
      anchor: listBlockDoc.length + 5,
    });

    // Inline left exit in `> $x$` lands after `> `
    const inlineQuote = "> $x$";
    const inlineState = makeState(inlineQuote, 3);
    const inlineRegion = findMathRegion(inlineState, 3)!;
    assert.deepEqual(resolveMathBlockLeftExit(inlineState, inlineRegion), {
      kind: "move",
      anchor: 2,
    });
  });

  it("blocks Visual Math (active & passive) in ALL blockquotes/callouts and non-standalone block math (fixes double render)", () => {
    const blockedSamples: Array<{ doc: string; inside: number; edge: number; label: string }> = [
      {
        label: "screenshot regression: plain single-line blockquote display math",
        doc: "> $$\\sin\\left(x+1\\sum\\right)$$",
        inside: 10,
        edge: 2,
      },
      { label: "plain single-line blockquote inline math", doc: "> $x$", inside: 3, edge: 2 },
      { label: "plain blockquote empty $$|$$", doc: "> $$$$", inside: 4, edge: 2 },
      { label: "plain multiline blockquote block math", doc: "> $$\n> x\n> $$", inside: 8, edge: 2 },
      { label: "callout inline math", doc: "> [!note]+ Title\n> $x + y$", inside: 21, edge: 19 },
      { label: "list-nested callout inline math", doc: "- > [!note]\n  > $x$", inside: 17, edge: 16 },
      { label: "lazy blockquote indented block math", doc: "> quote\n  $$x$$", inside: 12, edge: 10 },
      { label: "list-item non-standalone block math", doc: "- $$x$$", inside: 4, edge: 2 },
      { label: "mid-line non-standalone block math", doc: "foo $$x$$", inside: 6, edge: 4 },
      { label: "trailing-prose non-standalone block math", doc: "$$x$$ bar", inside: 2, edge: 0 },
    ];

    for (const s of blockedSamples) {
      const state = makeState(s.doc, s.inside);
      assert.equal(findActiveVisualRegion(state, s.inside), null, `active should be null: ${s.label}`);
      assert.equal(findAdjacentClosedMathRegion(state, s.edge, 1), null, `adjacent should be null: ${s.label}`);
    }

    // Inline math preview still works cleanly inside Callouts & blockquotes
    const calloutInline = "> [!note]+ Title\n> $x + y$";
    const calloutState = makeState(calloutInline, calloutInline.indexOf("x"));
    assert.equal(isPosInBlockquote(calloutState, calloutInline.indexOf("x")), true);
    const preview = resolveInlineMathPreviewTarget(calloutState, {
      inlineMathPreview: "below",
      inlineMathPreviewOccupyLine: true,
      inlineMathPreviewAlign: "center",
    });
    assert.ok(preview);
    assert.equal(preview.tex, "x + y");

    // Top-level inline math and standalone block math (including whitespace-only margins) remain eligible
    const topInline = "$x$";
    assert.ok(findActiveVisualRegion(makeState(topInline, 1), 1));
    assert.ok(findAdjacentClosedMathRegion(makeState(topInline, 0), 0, 1));

    const topStandalone = "$$\nx\n$$";
    assert.ok(findActiveVisualRegion(makeState(topStandalone, 3), 3));
    assert.ok(findAdjacentClosedMathRegion(makeState(topStandalone, 0), 0, 1));

    const indentedStandalone = "   $$x$$";
    assert.ok(findActiveVisualRegion(makeState(indentedStandalone, 5), 5));
    assert.ok(findAdjacentClosedMathRegion(makeState(indentedStandalone, 3), 3, 1));

    const listIndentedStandalone = "1. item\n   $$x$$";
    assert.ok(findActiveVisualRegion(makeState(listIndentedStandalone, 13), 13));
    assert.ok(findAdjacentClosedMathRegion(makeState(listIndentedStandalone, 11), 11, 1));

    const topEmptyBlock = "$$$$";
    assert.ok(findActiveVisualRegion(makeState(topEmptyBlock, 2), 2));
    assert.equal(isVisualEligibleRegion(makeState("  $$$$", 4), findMathRegion(makeState("  $$$$", 4), 4)), true);
    assert.equal(isVisualEligibleRegion(makeState("- $$$$", 4), findMathRegion(makeState("- $$$$", 4), 4)), false);

    // Click inside rendered `.cm-callout` or plain blockquote `.math-block` is ignored
    const calloutEl = {
      closest: (sel: string) => (sel === ".cm-callout" ? {} : null),
    } as unknown as Element;
    const mockCalloutView = {
      state: makeState("$x$", 1),
      posAtDOM: () => 1,
      posAtCoords: () => 1,
    } as unknown as EditorView;
    assert.equal(resolveRegionFromClickedMathEl(mockCalloutView, calloutEl, 10, 10), null);

    const quoteDoc = "> $$\\sin\\left(x+1\\sum\\right)$$";
    const quoteEl = { closest: () => null } as unknown as Element;
    const mockQuoteView = {
      state: makeState(quoteDoc, 10),
      posAtDOM: () => 2,
      posAtCoords: () => 2,
    } as unknown as EditorView;
    assert.equal(resolveRegionFromClickedMathEl(mockQuoteView, quoteEl, 10, 10), null);
  });
});

const NESTED_NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "HyperMD-callout_HyperMD-quote_HyperMD-quote-1" }),
  NodeType.define({ id: 3, name: "HyperMD-quote_HyperMD-quote-1_HyperMD-quote-lazy" }),
  NodeType.define({ id: 4, name: "HyperMD-quote_HyperMD-quote-2_HyperMD-quote-lazy" }),
  NodeType.define({ id: 5, name: "HyperMD-math" }),
  NodeType.define({ id: 6, name: "formatting_formatting-quote_formatting-quote-1_quote_quote-1" }),
  NodeType.define({ id: 7, name: "formatting_formatting-math_formatting-math-begin_keyword_math_math-block" }),
  NodeType.define({ id: 8, name: "formatting_formatting-math_formatting-math-end_keyword_math_math-" }),
  NodeType.define({ id: 9, name: "math" }),
  NodeType.define({ id: 10, name: "math_tag" }),
  NodeType.define({ id: 11, name: "bracket_math" }),
  NodeType.define({ id: 12, name: "quote_quote-1" }),
]);

/**
 * Emulates real Obsidian HyperMD's nested Lezer tree where each blockquote/callout/math
 * line is wrapped in a non-leaf `HyperMD-*` container node whose children are leaf tokens.
 */
function buildNestedHyperMdTree(docText: string): Tree {
  const buffer: number[] = [];
  const lines = docText.split("\n");
  let offset = 0;
  let inBlockMath = false;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const lineFrom = offset;
    const lineTo = offset + line.length;
    const info = getLineBlockquoteInfo(line);
    const children: SpanSpec[] = [];
    let pos = 0;

    if (info.prefixLen > 0) {
      // Real Obsidian tokenizes continuation `> ` inside multiline `$$...$$` as `math`
      children.push({
        typeId: inBlockMath ? 9 : 6,
        from: lineFrom,
        to: lineFrom + info.prefixLen,
      });
      pos = info.prefixLen;
    }

    while (pos < line.length) {
      if (inBlockMath) {
        const endIdx = line.indexOf("$$", pos);
        if (endIdx !== -1) {
          if (endIdx > pos) {
            children.push({ typeId: 9, from: lineFrom + pos, to: lineFrom + endIdx });
          }
          children.push({ typeId: 8, from: lineFrom + endIdx, to: lineFrom + endIdx + 2 });
          inBlockMath = false;
          pos = endIdx + 2;
        } else {
          children.push({ typeId: 9, from: lineFrom + pos, to: lineTo });
          pos = line.length;
        }
        continue;
      }

      if (line.startsWith("$$", pos)) {
        const closeIdx = line.indexOf("$$", pos + 2);
        if (closeIdx !== -1) {
          children.push({ typeId: 7, from: lineFrom + pos, to: lineFrom + pos + 2 });
          if (closeIdx > pos + 2) {
            children.push({ typeId: 9, from: lineFrom + pos + 2, to: lineFrom + closeIdx });
          }
          children.push({ typeId: 8, from: lineFrom + closeIdx, to: lineFrom + closeIdx + 2 });
          pos = closeIdx + 2;
          continue;
        }
        children.push({ typeId: 7, from: lineFrom + pos, to: lineFrom + pos + 2 });
        inBlockMath = true;
        pos += 2;
        continue;
      }

      if (info.prefixLen > 0 && line.slice(pos).trim().length > 0) {
        children.push({ typeId: 12, from: lineFrom + pos, to: lineTo });
      }
      pos = line.length;
    }

    if (children.length > 0) {
      const isCalloutHeader = info.depth === 1 && /^\s*\[!/.test(line.slice(info.prefixLen));
      const wrapperTypeId = isCalloutHeader
        ? 2
        : info.depth >= 2
          ? 4
          : info.depth === 1
            ? 3
            : 5;
      for (const c of children) {
        buffer.push(c.typeId, c.from, c.to, 4);
      }
      buffer.push(wrapperTypeId, lineFrom, lineTo, 4 + children.length * 4);
    }

    offset = lineTo + 1;
  }

  return Tree.build({
    buffer,
    nodeSet: NESTED_NODE_SET,
    topID: 1,
    length: docText.length,
  });
}

class FakeNestedHyperMdParser extends Parser {
  createParse(input: Input): PartialParse {
    const text = input.read(0, input.length);
    return {
      parsedPos: input.length,
      stoppedAt: null,
      advance: () => buildNestedHyperMdTree(text),
      stopAt: () => undefined,
    };
  }
}

const NESTED_HYPER_MD_LANG = new Language(
  defineLanguageFacet(),
  new FakeNestedHyperMdParser(),
  [],
  "hypermd-nested"
);

function makeNestedState(doc: string, cursor = 0): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [NESTED_HYPER_MD_LANG, language.of(NESTED_HYPER_MD_LANG)],
  });
}

function makeNestedMockView(
  doc: string,
  cursor: number
): { view: EditorView; getState: () => EditorState } {
  let state = makeNestedState(doc, cursor);
  const view = {
    composing: false,
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  return { view, getState: () => state };
}

describe("Real Obsidian Nested HyperMD Container & Lazy Continuation Regression (PLAN 67)", () => {
  it("recognizes multiline Callout & nested blockquote math inside HyperMD line-wrapper containers", () => {
    const doc = "> [!note] Title\n> $$\n> \\frac{a}{b}\n> $$";
    const fracPos = doc.indexOf("\\frac");
    const fracEnd = doc.indexOf("{b}") + 3;
    const closeLinePos = doc.lastIndexOf("$$");

    for (const pos of [doc.indexOf("$$") + 2, fracPos, fracEnd, closeLinePos]) {
      const state = makeNestedState(doc, pos);
      const region = findMathRegion(state, pos);
      assert.ok(region, `findMathRegion should match at pos ${pos}`);
      assert.equal(region.isBlock, true);
      assert.equal(region.blockFrom, doc.indexOf("$$"));
      assert.equal(region.blockTo, doc.length);
      assert.equal(region.contentFrom, doc.indexOf("$$") + 2);
      assert.equal(region.contentTo, closeLinePos);
    }

    const visible = collectVisibleMathRegions(makeNestedState(doc, fracPos), [{ from: 0, to: doc.length }]);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].blockFrom, doc.indexOf("$$"));
    assert.equal(visible[0].blockTo, doc.length);

    // Nested blockquote `> > $$ ... > > $$`
    const nested = "> > $$\n> > \\frac{a}{b}\n> > $$";
    const nestedPos = nested.indexOf("\\frac");
    const nestedState = makeNestedState(nested, nestedPos);
    const nestedRegion = findMathRegion(nestedState, nestedPos);
    assert.ok(nestedRegion);
    assert.equal(nestedRegion.blockFrom, nested.indexOf("$$"));
    assert.equal(nestedRegion.blockTo, nested.length);
    assert.equal(collectVisibleMathRegions(nestedState, [{ from: 0, to: nested.length }]).length, 1);
  });

  it("handles smartJump exit and smartBackspace structural/empty-block cleanup in nested HyperMD Callouts", () => {
    // 1. Tab on closing line `> |$$` exits to `\n> `
    const doc = "> [!note] Title\n> $$\n> \\frac{a}{b}\n> $$";
    const closePos = doc.lastIndexOf("$$");
    const jumpView = makeNestedMockView(doc, closePos);
    assert.equal(executeSmartJump(jumpView.view, true, "rightSingle"), true);
    assert.equal(jumpView.getState().doc.toString(), "> [!note] Title\n> $$\n> \\frac{a}{b}\n> $$\n> ");

    // 2. Backspace on `> \frac{a}{b}|` structurally deletes `\frac{a}{b}`
    const delView = makeNestedMockView(doc, doc.indexOf("{b}") + 3);
    assert.equal(executeSmartBackspace(delView.view, true), true);
    assert.equal(delView.getState().doc.toString(), "> [!note] Title\n> $$\n> \n> $$");

    // 3. Backspace on empty multiline block `> $$\n> |\n> $$` removes entire block cleanly
    const emptyDoc = "> [!note] Title\n> $$\n> \n> $$";
    const emptyCursor = emptyDoc.indexOf("> \n> $$") + 2;
    const emptyView = makeNestedMockView(emptyDoc, emptyCursor);
    assert.equal(executeSmartBackspace(emptyView.view, true), true);
    assert.equal(emptyView.getState().doc.toString(), "> [!note] Title\n> ");
    assert.equal(emptyView.getState().selection.main.head, "> [!note] Title\n> ".length);
  });

  it("flattens smartInput rules on Callout lazy continuation lines without splitting the Callout", () => {
    const compiled = compileRules(createDefaultRules("zh"));
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
      getParseAmbiguousBars: () => true,
    };

    // Lazy continuation line: 1st `$` -> `$|$`, 2nd `$` -> `$$|$$` (single-line, no `\n\n` split)
    const lazyDoc = "> [!note] Title\n> first line\n";
    const lazyView = makeMockView(lazyDoc, lazyDoc.length);
    assert.equal(tryExecuteSmartInputText(lazyView.view, lazyView.getState().selection.main.head, "$", provider), true);
    assert.equal(lazyView.getState().doc.toString(), "> [!note] Title\n> first line\n$$");
    assert.equal(tryExecuteSmartInputText(lazyView.view, lazyView.getState().selection.main.head, "$", provider), true);
    assert.equal(lazyView.getState().doc.toString(), "> [!note] Title\n> first line\n$$$$");

    // Multiline matrix `mb22` on lazy continuation line flattens cleanly
    const mbLazyDoc = "> [!note] Title\n> first line\n$$mb2$$";
    const mbLazyPos = mbLazyDoc.indexOf("mb2") + 3;
    const mbLazyView = makeMockView(mbLazyDoc, mbLazyPos);
    assert.equal(tryExecuteSmartInputText(mbLazyView.view, mbLazyPos, "2", provider), true);
    assert.equal(
      mbLazyView.getState().doc.toString(),
      "> [!note] Title\n> first line\n$$\\begin{bmatrix}  &  \\\\ & \\end{bmatrix}$$"
    );
  });

  it("recognizes >50-row blockquote tables without leaking across quote depth boundaries (BUG 4.5)", () => {
    const lines = ["> | H1 | H2 |", "> | --- | --- |"];
    for (let r = 3; r <= 65; r++) {
      lines.push(`> | R${r} | $x_${r}$ |`);
    }
    lines.push("Let $|x| = 1$ outside quote.");
    const state = makeState(lines.join("\n"), 0);

    for (const row of [1, 2, 10, 60, 65]) {
      assert.equal(isPosInMarkdownTable(state, state.doc.line(row).from + 4), true);
    }
    // Unquoted line with `|` directly below blockquote table must NOT inherit table state
    assert.equal(isPosInMarkdownTable(state, state.doc.line(66).from + 5), false);
  });
});
