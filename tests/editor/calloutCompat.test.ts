import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState, Text, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import {
  extractBlockquotePrefix,
  flattenMultilineInsertForBlockquote,
  getBlockquoteDepth,
  isLineInCallout,
  isPosInCallout,
  maskContinuationQuotePrefixes,
  stripBlockquotePrefix,
} from "../../src/editor/blockquoteContext";
import { resolveInlineMathPreviewTarget } from "../../src/editor/inlineMathPreviewState";
import {
  analyzeMathRegion,
  collectVisibleMathRegions,
  findEmptyBlockPairRegion,
  findEmptyInlinePairRegion,
  findEmptyMathBlockDeleteSpan,
  findMathRegion,
} from "../../src/editor/mathRegion";
import { executeSmartBackspace } from "../../src/editor/smartBackspace";
import { SmartInputProvider, tryExecuteSmartInputAuto } from "../../src/editor/smartInput";
import {
  executeSmartJump,
  resolveMathBlockExit,
  resolveMathBlockLeftExit,
} from "../../src/editor/smartJump";
import { VisualBridgeConfig, VisualEditSession } from "../../src/editor/visual/visualEditSession";
import {
  findActiveVisualRegion,
  findAdjacentClosedMathRegion,
  resolveRegionFromClickedMathEl,
} from "../../src/editor/visual/visualRegionLocator";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops } from "../../src/visual/caretModel";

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
        const restAfter = line.slice(pos + 2);
        const sameLineEnd = restAfter.indexOf("$$");
        if (sameLineEnd !== -1) {
          spans.push({ typeId: 4, from: offset + pos, to: offset + pos + 2 });
          if (sameLineEnd > 0) {
            spans.push({ typeId: 5, from: offset + pos + 2, to: offset + pos + 2 + sameLineEnd });
          }
          spans.push({
            typeId: 6,
            from: offset + pos + 2 + sameLineEnd,
            to: offset + pos + 4 + sameLineEnd,
          });
          pos += 4 + sameLineEnd;
          continue;
        }
        const trimmedLine = line.slice(prefix.length).trim();
        if (trimmedLine === "$$") {
          spans.push({ typeId: 4, from: offset + pos, to: offset + pos + 2 });
          inBlockMath = true;
          pos += 2;
          continue;
        }
      }

      if (line[pos] === "$" && line[pos - 1] !== "\\" && line[pos + 1] !== "$") {
        const endIdx = line.indexOf("$", pos + 1);
        if (endIdx !== -1 && endIdx > pos + 1) {
          spans.push({ typeId: 7, from: offset + pos, to: offset + pos + 1 });
          spans.push({ typeId: 8, from: offset + pos + 1, to: offset + endIdx });
          spans.push({ typeId: 9, from: offset + endIdx, to: offset + endIdx + 1 });
          pos = endIdx + 1;
          continue;
        }
      }

      const nextDollar = line.indexOf("$", pos + 1);
      const runEnd = nextDollar === -1 ? line.length : nextDollar;
      if (prefix.length > 0 && line.slice(pos, runEnd).trim().length > 0) {
        spans.push({ typeId: 3, from: offset + pos, to: offset + runEnd });
      }
      pos = runEnd;
    }

    offset += line.length + 1;
  }

  return spans;
}

class MockHyperMdParser extends Parser {
  createParse(input: Input): PartialParse {
    const spans = tokenizeHyperMd(input.read(0, input.length));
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

const mockHyperMdLang = new Language(defineLanguageFacet(), new MockHyperMdParser());

function makeState(doc: string, pos = 0): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.single(pos),
    extensions: [language.of(mockHyperMdLang)],
  });
}

function makeMockView(doc: string, pos: number) {
  let state = makeState(doc, pos);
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

describe("Callout & Blockquote Compatibility (PLAN 64)", () => {
  it("extracts prefixes, detects single/nested/lazy callouts, and distinguishes plain quotes", () => {
    assert.equal(extractBlockquotePrefix("> $$"), "> ");
    assert.equal(extractBlockquotePrefix("> > $x$"), "> > ");
    assert.equal(extractBlockquotePrefix(">>x"), ">>");
    assert.equal(extractBlockquotePrefix("  > [!note]"), "  > ");
    assert.equal(extractBlockquotePrefix("plain"), "");
    assert.equal(stripBlockquotePrefix("> > \\frac{a}{b}"), "\\frac{a}{b}");
    assert.equal(getBlockquoteDepth("> > $x$"), 2);

    const doc = Text.of([
      "> [!note]+ 电路符号相关", // 1: callout title
      "> $x + y$", // 2: callout body
      "> > Plain nested quote inside callout", // 3: nested quote inside callout
      "> > $z$", // 4: still inside outer callout
      "lazy continuation line", // 5: lazy continuation of callout
      "", // 6: blank separator
      "> Plain outer quote", // 7: plain quote
      "> > [!tip] Inner callout", // 8: nested callout title
      "> > $a$", // 9: nested callout body
      "> $b$", // 10: outer plain quote after inner callout
      "# Heading breaks lazy continuation", // 11
      "$c$", // 12
    ]);

    assert.equal(isLineInCallout(doc, 1), true);
    assert.equal(isLineInCallout(doc, 2), true);
    assert.equal(isLineInCallout(doc, 3), true);
    assert.equal(isLineInCallout(doc, 4), true);
    assert.equal(isLineInCallout(doc, 5), true);
    assert.equal(isLineInCallout(doc, 6), false);
    assert.equal(isLineInCallout(doc, 7), false);
    assert.equal(isLineInCallout(doc, 8), true);
    assert.equal(isLineInCallout(doc, 9), true);
    assert.equal(isLineInCallout(doc, 10), false);
    assert.equal(isLineInCallout(doc, 11), false);
    assert.equal(isLineInCallout(doc, 12), false);
  });

  it("masks continuation blockquote prefixes 1:1 while preserving math > operators", () => {
    const raw = "\n> \\frac{a}{b}\n> x > y\n> > z\n> ";
    const masked = maskContinuationQuotePrefixes(raw, 1);
    assert.equal(masked.length, raw.length);
    assert.equal(masked, "\n  \\frac{a}{b}\n  x > y\n  > z\n  ");

    const nestedRaw = "\n> > a\n> > > b\n> > ";
    const nestedMasked = maskContinuationQuotePrefixes(nestedRaw, 2);
    assert.equal(nestedMasked.length, nestedRaw.length);
    assert.equal(nestedMasked, "\n    a\n    > b\n    ");

    assert.equal(maskContinuationQuotePrefixes("\n> x\n> y", 0), "\n> x\n> y");

    const flattenedDelim = flattenMultilineInsertForBlockquote("$$\n\n$$", 3);
    assert.deepEqual(flattenedDelim, { insert: "$$$$", cursorOffset: 2 });

    const flattenedMatb = flattenMultilineInsertForBlockquote("\\begin{bmatrix}\n\n\\end{bmatrix}", 16);
    assert.deepEqual(flattenedMatb, {
      insert: "\\begin{bmatrix}  \\end{bmatrix}",
      cursorOffset: 16,
    });

    const flattenedMb22 = flattenMultilineInsertForBlockquote(
      "\\begin{bmatrix}\n   &  \\\\\n   & \n\\end{bmatrix}",
      18
    );
    assert.deepEqual(flattenedMb22, {
      insert: "\\begin{bmatrix}  &  \\\\ &  \\end{bmatrix}",
      cursorOffset: 16,
    });

    const eye3Src = "\\begin{bmatrix}\n  1 & 0 & 0 \\\\\n  0 & 1 & 0 \\\\\n  0 & 0 & 1\n\\end{bmatrix}";
    const flattenedEye3 = flattenMultilineInsertForBlockquote(eye3Src, eye3Src.length);
    assert.deepEqual(flattenedEye3, {
      insert: "\\begin{bmatrix} 1 & 0 & 0 \\\\ 0 & 1 & 0 \\\\ 0 & 0 & 1 \\end{bmatrix}",
      cursorOffset: "\\begin{bmatrix} 1 & 0 & 0 \\\\ 0 & 1 & 0 \\\\ 0 & 0 & 1 \\end{bmatrix}".length,
    });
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

    // Non-math quoted prose still separates distinct math blocks
    const twoBlocks = "> $a$\n> plain text\n> $b$";
    const sTwo = makeState(twoBlocks, twoBlocks.indexOf("b"));
    const regB = findMathRegion(sTwo, twoBlocks.indexOf("b"));
    assert.ok(regB);
    assert.equal(twoBlocks.slice(regB.blockFrom, regB.blockTo), "$b$");
  });

  it("handles quoted blank lines inside block math and empty block Backspace cleanup", () => {
    const emptyBlock = "> [!note]+ Title\n> $$\n> \n> $$";
    const caretPos = emptyBlock.indexOf("> \n> $$") + 2;
    const state = makeState(emptyBlock, caretPos);

    const region = findMathRegion(state, caretPos);
    assert.ok(region);
    assert.equal(region.isBlock, true);
    assert.equal(region.isClosed, true);

    const delSpan = findEmptyMathBlockDeleteSpan(state, caretPos);
    assert.deepEqual(delSpan, { from: region.blockFrom, to: region.blockTo });
    const afterDel = emptyBlock.slice(0, delSpan!.from) + emptyBlock.slice(delSpan!.to);
    assert.equal(afterDel, "> [!note]+ Title\n> ");

    // Standalone `> $$|` deletes just `$$`, preserving `> `
    const standalone = "> [!note]+ Title\n> $$";
    const sStandalone = makeState(standalone, standalone.length);
    assert.deepEqual(findEmptyMathBlockDeleteSpan(sStandalone, standalone.length), {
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

    // Fresh empty `$|$` inside a Callout is still recognized for `$$` upgrade & Backspace
    const fresh = "> [!note]+ Title\n> $$";
    const freshMid = fresh.length - 1;
    const freshRegion = findEmptyInlinePairRegion(makeState(fresh, freshMid), freshMid);
    assert.deepEqual(freshRegion, {
      blockFrom: freshMid - 1,
      blockTo: freshMid + 1,
      contentFrom: freshMid,
      contentTo: freshMid,
      isBlock: false,
      isClosed: true,
    });

    // Empty single-line block pair `> $$|$$` is recognized and deleted atomically
    const emptySingle = "> [!note]+ Title\n> $$$$";
    const emptyMid = emptySingle.length - 2;
    const emptySingleState = makeState(emptySingle, emptyMid);
    const expectedBlock = {
      blockFrom: emptyMid - 2,
      blockTo: emptyMid + 2,
      contentFrom: emptyMid,
      contentTo: emptyMid,
      isBlock: true,
      isClosed: true,
    };
    assert.deepEqual(findEmptyBlockPairRegion(emptySingleState, emptyMid), expectedBlock);
    assert.deepEqual(findMathRegion(emptySingleState, emptyMid), expectedBlock);
    assert.deepEqual(findEmptyMathBlockDeleteSpan(emptySingleState, emptyMid), {
      from: emptyMid - 2,
      to: emptyMid + 2,
    });

    // Adjacent closed non-empty block math `$$x$$|$$y$$` must NOT trigger empty block pair
    const adjacent = "$$x$$$$y$$";
    const betweenPos = 5;
    assert.equal(findEmptyBlockPairRegion(makeState(adjacent, betweenPos), betweenPos), null);
    assert.equal(findMathRegion(makeState(adjacent, betweenPos), betweenPos), null);
  });

  it("flattens $->$$ upgrade and matrix rules to single line inside Callouts and prevents >= eating >", () => {
    const compiled = compileRules(createDefaultRules("zh"));
    const provider: SmartInputProvider = {
      isEnabled: () => true,
      getCompiledRules: () => compiled,
      getDialect: () => "latex",
      getParseAmbiguousBars: () => true,
    };

    // 1st `$` on `> |` -> `> $|$`
    const step1 = makeMockView("> [!note]+ 电路符号相关\n> ", "> [!note]+ 电路符号相关\n> ".length);
    assert.equal(tryExecuteSmartInputAuto(step1.view, step1.getState().selection.main.head, "$", provider), true);
    assert.equal(step1.getState().doc.toString(), "> [!note]+ 电路符号相关\n> $$");
    assert.equal(step1.getState().selection.main.head, "> [!note]+ 电路符号相关\n> $".length);

    // 2nd `$` on `> $|$` -> `> $$|$$` (single-line block math avoids Obsidian `>>` bug)
    assert.equal(tryExecuteSmartInputAuto(step1.view, step1.getState().selection.main.head, "$", provider), true);
    assert.equal(step1.getState().doc.toString(), "> [!note]+ 电路符号相关\n> $$$$");
    assert.equal(step1.getState().selection.main.head, "> [!note]+ 电路符号相关\n> $$".length);

    // 3rd `$` inside `> $$|$$` does NOT re-trigger math delimiter rule
    assert.equal(tryExecuteSmartInputAuto(step1.view, step1.getState().selection.main.head, "$", provider), false);

    // Multiline matrix rule `matb` inside Callout single-line block math flattens cleanly
    const matDoc = "> [!note]\n> $$mat$$";
    const matPos = matDoc.indexOf("mat") + 3;
    const matView = makeMockView(matDoc, matPos);
    assert.equal(tryExecuteSmartInputAuto(matView.view, matPos, "b", provider), true);
    assert.equal(
      matView.getState().doc.toString(),
      "> [!note]\n> $$\\begin{bmatrix}  \\end{bmatrix}$$"
    );
    assert.equal(
      matView.getState().selection.main.head,
      "> [!note]\n> $$\\begin{bmatrix} ".length
    );

    // Parameterized `mb22` inside Callout flattens to single line and preserves `" & "` after cursor
    const mbDoc = "> [!note]\n> $$mb2$$";
    const mbPos = mbDoc.indexOf("mb2") + 3;
    const mbView = makeMockView(mbDoc, mbPos);
    assert.equal(tryExecuteSmartInputAuto(mbView.view, mbPos, "2", provider), true);
    assert.equal(
      mbView.getState().doc.toString(),
      "> [!note]\n> $$\\begin{bmatrix}  &  \\\\ &  \\end{bmatrix}$$"
    );
    assert.equal(
      mbView.getState().selection.main.head,
      "> [!note]\n> $$\\begin{bmatrix} ".length
    );

    // Nested callout `> > $|$` upgrades to `> > $$|$$`
    const nested = makeMockView("> [!note]\n> > [!tip]\n> > $$", "> [!note]\n> > [!tip]\n> > $".length);
    assert.equal(tryExecuteSmartInputAuto(nested.view, nested.getState().selection.main.head, "$", provider), true);
    assert.equal(nested.getState().doc.toString(), "> [!note]\n> > [!tip]\n> > $$$$");
    assert.equal(nested.getState().selection.main.head, "> [!note]\n> > [!tip]\n> > $$".length);

    // Typing `=` immediately after `>` (no space) inside quoted block math never triggers `>=` -> `\ge`
    const tightQuote = "> [!note]\n> $$\n>\n> $$";
    const afterTightGt = tightQuote.indexOf("\n>\n") + 2;
    const tightView = makeMockView(tightQuote, afterTightGt);
    assert.equal(tryExecuteSmartInputAuto(tightView.view, afterTightGt, "=", provider), false);
  });

  it("performs structural delete and jump cleanly inside Callout block math and preserves prefixes on exit", () => {
    // Structural backspace of `\frac{a}{b}` inside Callout block math
    const delDoc = "> [!note]\n> $$\n> \\frac{a}{b}\n> $$";
    const delView = makeMockView(delDoc, delDoc.indexOf("{b}") + 3);
    assert.equal(executeSmartBackspace(delView.view, true), true);
    assert.equal(delView.getState().doc.toString(), "> [!note]\n> $$\n> \n> $$");

    // Backspace at `> |` after `\\` deletes `\\\n> ` atomically without breaking Callout
    const brDoc = "> [!note]\n> $$\n> \\sin\\\\\n> \n> $$";
    const brPos = brDoc.indexOf("> \n> $$") + 2;
    const brView = makeMockView(brDoc, brPos);
    assert.equal(executeSmartBackspace(brView.view, true), true);
    assert.equal(brView.getState().doc.toString(), "> [!note]\n> $$\n> \\sin\n> $$");

    // Smart jump right exit at EOF inserts `\n> `, and onto next quoted line lands after `> `
    const exitEofDoc = "> [!note]\n> $$\n> x\n> $$";
    const exitEofView = makeMockView(exitEofDoc, exitEofDoc.indexOf("x") + 1);
    assert.equal(executeSmartJump(exitEofView.view, true, "rightSingle"), true);
    assert.equal(exitEofView.getState().doc.toString(), "> [!note]\n> $$\n> x\n> $$\n> ");
    assert.equal(exitEofView.getState().selection.main.head, exitEofView.getState().doc.length);

    const exitNextDoc = "> [!note]\n> $$\n> x\n> $$\n> next";
    const exitNextState = makeState(exitNextDoc, exitNextDoc.indexOf("x"));
    const exitNextRegion = findMathRegion(exitNextState, exitNextDoc.indexOf("x"))!;
    assert.deepEqual(resolveMathBlockExit(exitNextState, exitNextRegion), {
      kind: "move",
      anchor: exitNextDoc.indexOf("next"),
    });

    // Left exit from `> $$` jumps to previous line end (does not split `> ` and `$$`)
    assert.deepEqual(resolveMathBlockLeftExit(exitNextState, exitNextRegion), {
      kind: "move",
      anchor: "> [!note]".length,
    });

    // Left exit from inline `> $x$` lands after `> `, not between `>` and space
    const inlineQuote = "> $x$";
    const inlineState = makeState(inlineQuote, 3);
    const inlineRegion = findMathRegion(inlineState, 3)!;
    assert.deepEqual(resolveMathBlockLeftExit(inlineState, inlineRegion), {
      kind: "move",
      anchor: 2,
    });
  });

  it("suppresses Visual Math inside Callouts & multiline quotes, while keeping Inline Preview and single-line plain quotes", () => {
    const calloutInline = "> [!note]+ Title\n> $x + y$";
    const posInCallout = calloutInline.indexOf("x");
    const calloutState = makeState(calloutInline, posInCallout);
    assert.equal(isPosInCallout(calloutState, posInCallout), true);
    assert.equal(findActiveVisualRegion(calloutState, posInCallout), null);
    assert.equal(findAdjacentClosedMathRegion(calloutState, calloutInline.indexOf("$"), 1), null);

    // Inline math preview still works cleanly inside Callouts
    const preview = resolveInlineMathPreviewTarget(calloutState, "below");
    assert.ok(preview);
    assert.equal(preview.tex, "x + y");

    // Empty `$|$` and `$$|$$` inside Callout do NOT activate Visual Math (prevents Callout collapse)
    const calloutEmpty = "> [!note]+ Title\n> $$";
    assert.equal(findActiveVisualRegion(makeState(calloutEmpty, calloutEmpty.length - 1), calloutEmpty.length - 1), null);
    const calloutEmptyBlock = "> [!note]+ Title\n> $$$$";
    assert.equal(
      findActiveVisualRegion(makeState(calloutEmptyBlock, calloutEmptyBlock.length - 2), calloutEmptyBlock.length - 2),
      null
    );

    // Plain single-line blockquote `> $x$`, `> $$x$$`, and `> $$|$$` still allow Visual Math
    const plainInline = "> $x$";
    assert.ok(findActiveVisualRegion(makeState(plainInline, 3), 3));
    const plainBlock = "> $$x$$";
    assert.ok(findActiveVisualRegion(makeState(plainBlock, 4), 4));
    const plainEmptyBlock = "> $$$$";
    assert.ok(findActiveVisualRegion(makeState(plainEmptyBlock, 4), 4));

    // Plain multiline blockquote `> $$\n> x\n> $$` gracefully falls back from Visual Math
    const plainMultiline = "> $$\n> x\n> $$";
    assert.equal(findActiveVisualRegion(makeState(plainMultiline, plainMultiline.indexOf("x")), plainMultiline.indexOf("x")), null);

    // Click inside rendered `.cm-callout` is ignored by visual click resolver
    const mockCalloutMath = {
      closest(sel: string) {
        return sel === ".cm-callout" ? {} : null;
      },
    } as unknown as Element;
    const mockView = {
      state: makeState("$x$", 1),
      posAtDOM: () => 1,
      posAtCoords: () => 1,
    } as unknown as EditorView;
    assert.equal(resolveRegionFromClickedMathEl(mockView, mockCalloutMath, 10, 10), null);

    // Visual Enter inside single-line quoted block math stays single-line (`\\` without `\n> `)
    const vDoc = "> $$x$$";
    const vView = makeMockView(vDoc, 5);
    const vRegion = findMathRegion(vView.getState(), 5)!;
    const cfg: VisualBridgeConfig = {
      getParseAmbiguousBars: () => true,
      smartInput: {
        isEnabled: () => false,
        getCompiledRules: () => compileRules([]),
        getDialect: () => "latex",
      },
      smartJumps: [],
      smartBackspace: { isEnabled: () => false },
    };
    new VisualEditSession(
      vView.view,
      { region: vRegion, source: "x", stops: collectCaretStops(buildMathTree("x")) },
      cfg
    ).insertEnter();
    assert.equal(vView.getState().doc.toString(), "> $$x\\\\$$");
  });
});
