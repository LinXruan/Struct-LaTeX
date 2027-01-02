import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops, findExactCaretStopIndex } from "../../src/visual/caretModel";
import {
  collectStrictSourceSelectionRuns,
  isPosInsideHiddenSyntax,
  resolveSourcePreviewCaret,
} from "../../src/visual/sourcePreviewModel";
import {
  resolveSourcePreviewObjectSelection,
  resolveSourcePreviewSelectAll,
  resolveSourcePreviewSelection,
  resolveSourcePreviewShiftSelection,
} from "../../src/visual/sourcePreviewSelection";
import {
  delimCloseMarker,
  delimOpenMarker,
  objectMarker,
  scriptMarker,
} from "../../src/visual/visualTreeModel";

describe("Source Preview Model — Caret Resolution (dim-boundary & hide modes)", () => {
  it("matches exact stops and whitespace equivalence intervals with approx=false", () => {
    const src = "a   + \\frac{b}{c}";
    const tree = buildMathTree(src);
    const stops = collectCaretStops(tree);

    // Start of formula, inside trailing whitespace after `a`, numerator start/end, denominator start/end, end of fraction
    const bPos = src.indexOf("{b}") + 1;
    const cPos = src.indexOf("{c}") + 1;
    const exactPositions = [0, 1, 2, 3, 4, bPos, bPos + 1, cPos, cPos + 1, src.length];
    for (const pos of exactPositions) {
      assert.notEqual(findExactCaretStopIndex(stops, pos), -1, `expected exact stop at ${pos}`);
      const dimRes = resolveSourcePreviewCaret(tree, stops, pos, "dim-boundary");
      const hideRes = resolveSourcePreviewCaret(tree, stops, pos, "hide");
      assert.ok(dimRes && !dimRes.approx, `expected non-approx dim result at ${pos}`);
      assert.deepEqual(hideRes, dimRes);
    }
  });

  it("never jumps into child slots when cursor sits inside command heads, delimiters, or raw slots", () => {
    const fracSrc = "x + \\frac{a}{b}";
    const fracTree = buildMathTree(fracSrc);
    const fracStops = collectCaretStops(fracTree);
    const fracObj = fracTree.roots[2];
    const beforeFracStop = fracStops[findExactCaretStopIndex(fracStops, fracObj.coreFrom)];
    const afterAStop = fracStops[findExactCaretStopIndex(fracStops, fracSrc.indexOf("{a}") + 2)];

    // Cursor inside `\fra|c{a}{b}` -> hide returns null; dim-boundary snaps BEFORE `\frac` (never into `|a`)
    const inHeadPos = fracSrc.indexOf("frac") + 3;
    assert.equal(resolveSourcePreviewCaret(fracTree, fracStops, inHeadPos, "hide"), null);
    const headDim = resolveSourcePreviewCaret(fracTree, fracStops, inHeadPos, "dim-boundary");
    assert.ok(headDim);
    assert.equal(headDim.approx, true);
    assert.equal(headDim.stop.offset, beforeFracStop.offset);
    assert.equal(headDim.stop.slotKey, "root");

    // Cursor strictly between slots `\frac{a}|{b}` -> dim-boundary snaps to end of numerator (`a|`)
    const betweenSlotsPos = fracSrc.indexOf("}{") + 1;
    assert.equal(resolveSourcePreviewCaret(fracTree, fracStops, betweenSlotsPos, "hide"), null);
    const betweenDim = resolveSourcePreviewCaret(
      fracTree,
      fracStops,
      betweenSlotsPos,
      "dim-boundary"
    );
    assert.ok(betweenDim);
    assert.equal(betweenDim.approx, true);
    assert.equal(betweenDim.stop.offset, afterAStop.offset);

    // Cursor inside `\le|ft(` vs `\rig|ht)` snaps to outer left/right edge
    const lrSrc = "a + \\left(x\\right) + b";
    const lrTree = buildMathTree(lrSrc);
    const lrStops = collectCaretStops(lrTree);
    const lrObj = lrTree.roots[2];

    const inLeftDelim = lrSrc.indexOf("left") + 2;
    const leftDim = resolveSourcePreviewCaret(lrTree, lrStops, inLeftDelim, "dim-boundary");
    assert.equal(leftDim?.approx, true);
    assert.equal(leftDim?.stop.offset, lrObj.coreFrom);
    assert.equal(resolveSourcePreviewCaret(lrTree, lrStops, inLeftDelim, "hide"), null);

    const inRightDelim = lrSrc.indexOf("right") + 3;
    const rightDim = resolveSourcePreviewCaret(lrTree, lrStops, inRightDelim, "dim-boundary");
    assert.equal(rightDim?.approx, true);
    assert.equal(rightDim?.stop.offset, lrObj.to);
    assert.equal(resolveSourcePreviewCaret(lrTree, lrStops, inRightDelim, "hide"), null);

    // Cursor inside raw slot `\textcolor{r|ed}{x}` or gap `\textcolor{red}|{x}` snaps before `\textcolor`
    const rawSrc = "a + \\textcolor{red}{x}";
    const rawTree = buildMathTree(rawSrc);
    const rawStops = collectCaretStops(rawTree);
    const rawObj = rawTree.roots[2];

    for (const pos of [rawSrc.indexOf("red") + 1, rawSrc.indexOf("}{") + 1]) {
      assert.equal(resolveSourcePreviewCaret(rawTree, rawStops, pos, "hide"), null);
      const rawDim = resolveSourcePreviewCaret(rawTree, rawStops, pos, "dim-boundary");
      assert.equal(rawDim?.approx, true);
      assert.equal(rawDim?.stop.offset, rawObj.coreFrom);
      assert.equal(rawDim?.stop.slotKey, "root");
    }
  });

  it("handles mid-word, strict braceless script, and raw bracket inside \\text{...} consistently", () => {
    // `\al|pha`
    const wordSrc = "a + \\alpha + b";
    const wordTree = buildMathTree(wordSrc);
    const wordStops = collectCaretStops(wordTree);
    const alphaObj = wordTree.roots[2];
    const midAlpha = wordSrc.indexOf("alpha") + 2;
    assert.equal(resolveSourcePreviewCaret(wordTree, wordStops, midAlpha, "hide"), null);
    const alphaDim = resolveSourcePreviewCaret(wordTree, wordStops, midAlpha, "dim-boundary");
    assert.equal(alphaDim?.approx, true);
    assert.equal(alphaDim?.stop.offset, alphaObj.coreFrom);

    // Strict braceless script `x_|1` treated uniformly as inside WordObject `_1`
    const scriptSrc = "x_1 + y";
    const scriptTree = buildMathTree(scriptSrc);
    const scriptStops = collectCaretStops(scriptTree);
    assert.equal(resolveSourcePreviewCaret(scriptTree, scriptStops, 2, "hide"), null);
    const scriptDim = resolveSourcePreviewCaret(scriptTree, scriptStops, 2, "dim-boundary");
    assert.equal(scriptDim?.approx, true);
    assert.equal(scriptDim?.stop.offset, 1);

    // Math-only bracket inside `\text{...}` (rendered as raw literal) does not descend into missing inner stops
    const textSrc = "\\text{a \\frac{1}{2} b}";
    const textTree = buildMathTree(textSrc);
    const textStops = collectCaretStops(textTree);
    const insideRawFrac = textSrc.indexOf("1");
    assert.equal(resolveSourcePreviewCaret(textTree, textStops, insideRawFrac, "hide"), null);
    const textDim = resolveSourcePreviewCaret(textTree, textStops, insideRawFrac, "dim-boundary");
    assert.equal(textDim?.approx, true);
    assert.equal(textDim?.stop.offset, textSrc.indexOf("\\frac"));
  });
});

describe("Source Preview Model — Strict Complete-Object Selection", () => {
  it("highlights WordObjects only when completely covered by source selection", () => {
    const src = "\\alpha + \\beta";
    const tree = buildMathTree(src);
    const [alpha, plus, beta] = tree.roots;

    // Partial `\al` or missing leading backslash `alpha` -> empty
    assert.deepEqual(collectStrictSourceSelectionRuns(tree, 0, 3), []);
    assert.deepEqual(collectStrictSourceSelectionRuns(tree, 1, 6), []);

    // Exact `\alpha` -> highlights `\alpha`
    const exactAlpha = collectStrictSourceSelectionRuns(tree, 0, 6);
    assert.equal(exactAlpha.length, 1);
    assert.deepEqual(exactAlpha[0].markers, [objectMarker(alpha.id)]);

    // `\alpha + \be` -> highlights `\alpha` and `+`, omits partial `\beta`
    const alphaPlusPartialBeta = collectStrictSourceSelectionRuns(tree, 0, src.indexOf("be") + 2);
    assert.equal(alphaPlusPartialBeta.length, 1);
    assert.deepEqual(alphaPlusPartialBeta[0].markers, [
      objectMarker(alpha.id),
      objectMarker(plus.id),
    ]);

    // Full `\alpha + \beta`
    const all = collectStrictSourceSelectionRuns(tree, 0, src.length);
    assert.equal(all.length, 1);
    assert.deepEqual(all[0].markers, [
      objectMarker(alpha.id),
      objectMarker(plus.id),
      objectMarker(beta.id),
    ]);
  });

  it("enforces strict BracketObject completeness for plain parens and \\left...\\right", () => {
    // Plain `(a + b)`: selecting `(a + b` omits `(` and highlights only `a, +, b`
    const plainSrc = "(a + b)";
    const plainTree = buildMathTree(plainSrc);
    const parenNode = plainTree.roots[0];
    assert.equal(parenNode.kind, "bracket");
    const [a, plus, b] = parenNode.slots[0].children;

    assert.deepEqual(collectStrictSourceSelectionRuns(plainTree, 0, 1), []);
    const partialParen = collectStrictSourceSelectionRuns(plainTree, 0, plainSrc.length - 1);
    assert.equal(partialParen.length, 1);
    assert.deepEqual(partialParen[0].markers, [
      objectMarker(a.id),
      objectMarker(plus.id),
      objectMarker(b.id),
    ]);

    const fullParen = collectStrictSourceSelectionRuns(plainTree, 0, plainSrc.length);
    assert.equal(fullParen.length, 1);
    assert.deepEqual(fullParen[0].markers, [
      delimOpenMarker(parenNode.id),
      objectMarker(a.id),
      objectMarker(plus.id),
      objectMarker(b.id),
      delimCloseMarker(parenNode.id),
    ]);

    // `\left(a + b\right)` follows identical strict semantics
    const lrSrc = "\\left(a + b\\right)";
    const lrTree = buildMathTree(lrSrc);
    const lrNode = lrTree.roots[0];
    assert.equal(lrNode.kind, "bracket");
    const lrChildren = lrNode.slots[0].children;

    const partialLr = collectStrictSourceSelectionRuns(lrTree, 0, lrSrc.indexOf("\\right"));
    assert.equal(partialLr.length, 1);
    assert.deepEqual(
      partialLr[0].markers,
      lrChildren.map((c) => objectMarker(c.id))
    );

    const fullLr = collectStrictSourceSelectionRuns(lrTree, 0, lrSrc.length);
    assert.equal(fullLr.length, 1);
    assert.ok(fullLr[0].markers.includes(objectMarker(lrNode.id)));
  });

  it("enforces strict braceless script selection and avoids expanding dependents to unselected hosts", () => {
    // Braceless `x_1`: selecting `1` alone or `_` alone yields []; `_1` highlights script only; `x_1` merges host + script
    const bracelessSrc = "x_1";
    const bracelessTree = buildMathTree(bracelessSrc);
    const [xObj, subObj] = bracelessTree.roots;

    assert.deepEqual(collectStrictSourceSelectionRuns(bracelessTree, 2, 3), []);
    assert.deepEqual(collectStrictSourceSelectionRuns(bracelessTree, 1, 2), []);

    const subOnly = collectStrictSourceSelectionRuns(bracelessTree, 1, 3);
    assert.equal(subOnly.length, 1);
    assert.deepEqual(subOnly[0].markers, [scriptMarker(subObj.id)]);

    const hostAndSub = collectStrictSourceSelectionRuns(bracelessTree, 0, 3);
    assert.equal(hostAndSub.length, 1);
    assert.deepEqual(hostAndSub[0].markerGroups, [[objectMarker(xObj.id), scriptMarker(subObj.id)]]);

    // Display `\sum_{i=1}^{n}`: selecting `_{i=1}^{n}` WITHOUT `\sum` keeps sub and sup in SEPARATE runs
    const sumSrc = "\\sum_{i=1}^{n}";
    const sumTree = buildMathTree(sumSrc);
    const [sumObj, lowerObj, upperObj] = sumTree.roots;

    const scriptsOnly = collectStrictSourceSelectionRuns(sumTree, sumSrc.indexOf("_"), sumSrc.length);
    assert.equal(scriptsOnly.length, 2);
    assert.equal(scriptsOnly[0].markers.includes(objectMarker(sumObj.id)), false);
    assert.equal(scriptsOnly[1].markers.includes(objectMarker(sumObj.id)), false);
    assert.ok(scriptsOnly[0].markers.includes(scriptMarker(lowerObj.id)));
    assert.ok(scriptsOnly[1].markers.includes(scriptMarker(upperObj.id)));

    // Selecting full `\sum_{i=1}^{n}` merges host + both scripts into one unified marker group
    const fullSum = collectStrictSourceSelectionRuns(sumTree, 0, sumSrc.length);
    assert.equal(fullSum.length, 1);
    assert.equal(fullSum[0].markerGroups?.length, 1);
    assert.ok(fullSum[0].markers.includes(objectMarker(sumObj.id)));
    assert.ok(fullSum[0].markers.includes(scriptMarker(lowerObj.id)));
    assert.ok(fullSum[0].markers.includes(scriptMarker(upperObj.id)));
  });

  it("splits cross-slot partial bracket selections, matrices at \\\\, text spaces, and skips raw slots", () => {
    // Fraction `\frac{a+b}{c+d}` selecting `\frac{a+b}{c` -> 2 separate runs (numerator `a+b` & denominator `c`), NO frac shell
    const fracSrc = "\\frac{a+b}{c+d}";
    const fracTree = buildMathTree(fracSrc);
    const fracNode = fracTree.roots[0];
    assert.equal(fracNode.kind, "bracket");

    const partialFrac = collectStrictSourceSelectionRuns(
      fracTree,
      0,
      fracSrc.indexOf("{c+d}") + 2
    );
    assert.equal(partialFrac.length, 2);
    assert.equal(
      partialFrac.some((r) => r.markers.includes(objectMarker(fracNode.id))),
      false
    );
    assert.deepEqual(
      partialFrac[0].markers,
      fracNode.slots[0].children.map((o) => objectMarker(o.id))
    );
    assert.deepEqual(partialFrac[1].markers, [objectMarker(fracNode.slots[1].children[0].id)]);

    // Full fraction -> 1 run containing fraction shell marker
    const fullFrac = collectStrictSourceSelectionRuns(fracTree, 0, fracSrc.length);
    assert.equal(fullFrac.length, 1);
    assert.ok(fullFrac[0].markers.includes(objectMarker(fracNode.id)));

    // Superscript `x^{ab} + y` selecting `b} + y` -> 2 separate runs (`b` in sup, `+, y` on baseline)
    const crossSrc = "x^{ab} + y";
    const crossTree = buildMathTree(crossSrc);
    const crossRuns = collectStrictSourceSelectionRuns(crossTree, crossSrc.indexOf("b"), crossSrc.length);
    assert.equal(crossRuns.length, 2);
    assert.equal(crossRuns[0].markers.length, 1);
    assert.equal(crossRuns[1].markers.length, 2);

    // Matrix `a & b \\ c & d` selecting `a & b \\ c` -> 2 runs split at `\\`
    const matSrc = "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}";
    const matTree = buildMathTree(matSrc);
    const matRuns = collectStrictSourceSelectionRuns(
      matTree,
      matSrc.indexOf("a"),
      matSrc.indexOf("c") + 1
    );
    assert.equal(matRuns.length, 2);
    assert.equal(matRuns[0].markers.length, 2); // a, b
    assert.equal(matRuns[1].markers.length, 1); // c

    // Text slot `\text{hi (ok)}` selecting `i (o` -> 2 runs (`i` + space, and `o`, excluding unselected `(`)
    const textSrc = "\\text{hi (ok)}";
    const textTree = buildMathTree(textSrc);
    const textRuns = collectStrictSourceSelectionRuns(
      textTree,
      textSrc.indexOf("i"),
      textSrc.indexOf("o") + 1
    );
    assert.equal(textRuns.length, 2);
    assert.equal(textRuns[0].markers.length, 2); // `i`, ` `
    assert.equal(textRuns[1].markers.length, 1); // `o`

    // Raw slot `\textcolor{red}{a+b}`: selecting `red` yields []; clamping out-of-range selects whole node
    const rawSrc = "\\textcolor{red}{a+b}";
    const rawTree = buildMathTree(rawSrc);
    assert.deepEqual(
      collectStrictSourceSelectionRuns(rawTree, rawSrc.indexOf("red"), rawSrc.indexOf("red") + 3),
      []
    );
    const clampedAll = collectStrictSourceSelectionRuns(rawTree, -5, rawSrc.length + 10);
    assert.equal(clampedAll.length, 1);
    assert.ok(clampedAll[0].markers.includes(objectMarker(rawTree.roots[0].id)));
  });
});

describe("Source Preview Selection — Interactive Click/Drag/Shift/Double/Triple Mapping", () => {
  it("trims trailing math whitespace and newlines while preserving text-slot spaces", () => {
    const inlineSrc = "a + b";
    const inlineTree = buildMathTree(inlineSrc);
    const forwardA = resolveSourcePreviewSelection(inlineTree, 0, 2);
    assert.deepEqual(forwardA, { anchor: 0, head: 1, from: 0, to: 1 });
    assert.equal(inlineSrc.slice(forwardA.from, forwardA.to), "a");

    const backwardA = resolveSourcePreviewSelection(inlineTree, 2, 0);
    assert.deepEqual(backwardA, { anchor: 1, head: 0, from: 0, to: 1 });
    assert.equal(collectStrictSourceSelectionRuns(inlineTree, backwardA.from, backwardA.to).length, 1);

    // Multiline block formula: selecting `b` before `\n+ c` must not consume the newline
    const blockSrc = "\na + b\n+ c\n";
    const blockTree = buildMathTree(blockSrc);
    const bStart = blockSrc.indexOf("b");
    const cPlusStart = blockSrc.indexOf("+ c");
    const selB = resolveSourcePreviewSelection(blockTree, bStart, cPlusStart);
    assert.ok(selB);
    assert.equal(blockSrc.slice(selB.from, selB.to), "b");

    // Blockquote-masked continuation line: selecting `b` never eats `\n  `
    const quotedSrc = "\n  a + b\n  + c\n  ";
    const quotedTree = buildMathTree(quotedSrc);
    const qbStart = quotedSrc.indexOf("b");
    const qcStart = quotedSrc.indexOf("+ c");
    const selQuotedB = resolveSourcePreviewSelection(quotedTree, qbStart, qcStart);
    assert.ok(selQuotedB);
    assert.equal(quotedSrc.slice(selQuotedB.from, selQuotedB.to), "b");

    // `\text{hi ok}` keeps intentional trailing space inside text mode
    const textSrc = "\\text{hi ok}";
    const textTree = buildMathTree(textSrc);
    const hiStart = textSrc.indexOf("hi");
    const okStart = textSrc.indexOf("ok");
    const selHiSpace = resolveSourcePreviewSelection(textTree, hiStart, okStart);
    assert.ok(selHiSpace);
    assert.equal(textSrc.slice(selHiSpace.from, selHiSpace.to), "hi ");
  });

  it("lifts cross-slot drags via LCA and expands dependent scripts to host", () => {
    const src = "a + \\frac{x + y}{z} + b";
    const tree = buildMathTree(src);
    const xPos = src.indexOf("x");
    const endPos = src.length;
    const lifted = resolveSourcePreviewSelection(tree, xPos, endPos);
    assert.ok(lifted);
    assert.equal(src.slice(lifted.from, lifted.to), "\\frac{x + y}{z} + b");
    const runs = collectStrictSourceSelectionRuns(tree, lifted.from, lifted.to);
    assert.equal(runs.length, 1);
    assert.ok(runs[0].markers.includes(objectMarker(tree.roots[2].id)));

    const scriptSrc = "x_{i}^{2} + y";
    const scriptTree = buildMathTree(scriptSrc);
    const subStart = scriptSrc.indexOf("_");
    const afterSup = scriptSrc.indexOf(" +");
    const expanded = resolveSourcePreviewSelection(scriptTree, subStart, afterSup);
    assert.ok(expanded);
    assert.equal(scriptSrc.slice(expanded.from, expanded.to), "x_{i}^{2}");
  });

  it("aligns Shift+Click source anchors inside trailing whitespace or tokens", () => {
    const src = "a + b";
    const tree = buildMathTree(src);
    const stops = collectCaretStops(tree);

    // Cursor at `a| + b` (offset 1, inside stop 1's [1, 2] interval):
    // - Shift+Click same stop (offset 2) collapses (returns null)
    assert.equal(resolveSourcePreviewShiftSelection(tree, stops, 1, 2), null);
    // - Shift+Click after `+` (offset 4) selects ONLY `+` (not `a +`)
    const plusSel = resolveSourcePreviewShiftSelection(tree, stops, 1, 4);
    assert.ok(plusSel);
    assert.equal(src.slice(plusSel.from, plusSel.to), "+");
    // - Shift+Click before `a` (offset 0) selects `a` backwards
    const backA = resolveSourcePreviewShiftSelection(tree, stops, 1, 0);
    assert.deepEqual(backA, { anchor: 1, head: 0, from: 0, to: 1 });

    // Cursor inside `\al|pha + b` aligns to before `\alpha` and extends through `+`
    const wordSrc = "\\alpha + b";
    const wordTree = buildMathTree(wordSrc);
    const wordStops = collectCaretStops(wordTree);
    const midAlpha = 3;
    const afterPlus = wordSrc.indexOf("b");
    const wordSel = resolveSourcePreviewShiftSelection(wordTree, wordStops, midAlpha, afterPlus);
    assert.ok(wordSel);
    assert.equal(wordSrc.slice(wordSel.from, wordSel.to), "\\alpha +");
  });

  it("supports double-click object selection and progressive triple-click selection without escaping formula", () => {
    const numSrc = "123 + \\alpha";
    const numTree = buildMathTree(numSrc);
    const dblNum = resolveSourcePreviewObjectSelection(numTree, 1);
    assert.ok(dblNum);
    assert.equal(numSrc.slice(dblNum.from, dblNum.to), "123");

    // Trailing space inside numerator must not trap progressive triple-click selection
    const fracSrc = "\\frac{a + b }{c}";
    const fracTree = buildMathTree(fracSrc);
    const aPos = fracSrc.indexOf("{a") + 1;
    const dblA = resolveSourcePreviewObjectSelection(fracTree, aPos);
    assert.ok(dblA);
    assert.equal(fracSrc.slice(dblA.from, dblA.to), "a");

    const triNum = resolveSourcePreviewSelectAll(fracTree, dblA.from, dblA.to);
    assert.ok(triNum);
    assert.equal(fracSrc.slice(triNum.from, triNum.to), "a + b");

    const quadFull = resolveSourcePreviewSelectAll(fracTree, triNum.from, triNum.to);
    assert.ok(quadFull);
    assert.equal(fracSrc.slice(quadFull.from, quadFull.to), fracSrc);

    // Further clicks stay clamped at the full formula
    const fifthFull = resolveSourcePreviewSelectAll(fracTree, quadFull.from, quadFull.to);
    assert.deepEqual(fifthFull, quadFull);

    // Matrix progressive selection: cell -> full matrix slot -> full matrix
    const matSrc = "\\begin{pmatrix} a + b & c \\\\ d & e \\end{pmatrix}";
    const matTree = buildMathTree(matSrc);
    const mAPos = matSrc.indexOf("a + b");
    const mCell = resolveSourcePreviewSelectAll(matTree, mAPos, mAPos + 1);
    assert.ok(mCell);
    assert.equal(matSrc.slice(mCell.from, mCell.to), "a + b");

    const mSlot = resolveSourcePreviewSelectAll(matTree, mCell.from, mCell.to);
    assert.ok(mSlot);
    assert.equal(matSrc.slice(mSlot.from, mSlot.to), "a + b & c \\\\ d & e");
  });
});

describe("PLAN 115 — Hidden Syntax, Trailing Table Rules & \\middle| Selection (BUG-33, 34, 59, 77, 79)", () => {
  it("[BUG-33] treats math % comments, invisible modifiers, \\tag, and empty-cell \\middle as hidden syntax", () => {
    // Math `%` comments: strictly inside `(commentFrom, commentTo]` is hidden; before `%` and after `\n` are exact
    const commentSrc = "a % note\n b";
    const commentTree = buildMathTree(commentSrc);
    const commentStops = collectCaretStops(commentTree);
    const pctPos = commentSrc.indexOf("%");
    const nlPos = commentSrc.indexOf("\n");

    assert.equal(isPosInsideHiddenSyntax(commentTree, pctPos), false);
    assert.equal(resolveSourcePreviewCaret(commentTree, commentStops, pctPos, "hide")?.approx, false);

    for (const pos of [pctPos + 1, pctPos + 4, nlPos]) {
      assert.equal(isPosInsideHiddenSyntax(commentTree, pos), true, `expected hidden at ${pos}`);
      assert.equal(resolveSourcePreviewCaret(commentTree, commentStops, pos, "hide"), null);
      const dim = resolveSourcePreviewCaret(commentTree, commentStops, pos, "dim-boundary");
      assert.ok(dim && dim.approx, `expected approx dim caret at ${pos}`);
    }

    assert.equal(isPosInsideHiddenSyntax(commentTree, nlPos + 1), false);
    assert.equal(resolveSourcePreviewCaret(commentTree, commentStops, nlPos + 1, "hide")?.approx, false);

    // Comment right after env open header and trailing comment at end of math
    const envCommentSrc = "\\begin{aligned} % note\n a \\end{aligned}";
    const envCommentTree = buildMathTree(envCommentSrc);
    const envCommentStops = collectCaretStops(envCommentTree);
    const inEnvComment = envCommentSrc.indexOf("note") + 2;
    assert.equal(isPosInsideHiddenSyntax(envCommentTree, inEnvComment), true);
    assert.equal(resolveSourcePreviewCaret(envCommentTree, envCommentStops, inEnvComment, "hide"), null);
    assert.equal(resolveSourcePreviewCaret(envCommentTree, envCommentStops, inEnvComment, "dim-boundary")?.approx, true);

    // Escaped `\%` and `%` inside `\text{...}` are NOT comments
    const escapedPctTree = buildMathTree("a \\% b");
    assert.equal(isPosInsideHiddenSyntax(escapedPctTree, 4), false);
    const textPctSrc = "\\text{100% ok}";
    const textPctTree = buildMathTree(textPctSrc);
    assert.equal(isPosInsideHiddenSyntax(textPctTree, textPctSrc.indexOf("%") + 1), false);

    // Invisible modifiers & `\tag`/`\tag*` in math, text, and modifier-only slots
    const hiddenCases: Array<[string, number]> = [
      ["\\sum\\limits_{i}^{n}", "\\sum\\lim".length],
      ["\\color{red} x", "\\color{r".length],
      ["\\text{a \\color{red} b}", "\\text{a \\color{r".length],
      ["\\frac{\\color{red}}{b}", "\\frac{\\color{r".length],
      ["x = 1 \\tag{1}", "x = 1 \\ta".length],
      ["x = 1 \\tag*{*}", "x = 1 \\tag*{".length],
    ];
    for (const [src, pos] of hiddenCases) {
      const tree = buildMathTree(src);
      const stops = collectCaretStops(tree);
      assert.equal(isPosInsideHiddenSyntax(tree, pos), true, `expected hidden in ${src} @ ${pos}`);
      assert.equal(resolveSourcePreviewCaret(tree, stops, pos, "hide"), null, `expected hide=null in ${src}`);
      const dim = resolveSourcePreviewCaret(tree, stops, pos, "dim-boundary");
      assert.ok(dim && dim.approx, `expected approx dim caret in ${src}`);
    }

    // Visually empty `\left( \middle| \right)`: before/inside `\middle|` is hidden, after `\middle|` is exact
    const emptyMidSrc = "\\left( \\middle| \\right)";
    const emptyMidTree = buildMathTree(emptyMidSrc);
    const emptyMidStops = collectCaretStops(emptyMidTree);
    const midStart = emptyMidSrc.indexOf("\\middle|");
    const midEnd = midStart + "\\middle|".length;
    for (const pos of [emptyMidSrc.indexOf("(") + 1, midStart, midStart + 3]) {
      assert.equal(isPosInsideHiddenSyntax(emptyMidTree, pos), true, `expected hidden at ${pos}`);
      assert.equal(resolveSourcePreviewCaret(emptyMidTree, emptyMidStops, pos, "hide"), null);
      assert.equal(resolveSourcePreviewCaret(emptyMidTree, emptyMidStops, pos, "dim-boundary")?.approx, true);
    }
    assert.equal(isPosInsideHiddenSyntax(emptyMidTree, midEnd), false);
    assert.equal(resolveSourcePreviewCaret(emptyMidTree, emptyMidStops, midEnd + 1, "hide")?.approx, false);
  });

  it("[BUG-34 & BUG-77] snaps trailing \\hline/\\hdashline and trailing \\middle| gaps cleanly without null or jump-to-0", () => {
    for (const rule of ["\\hline", "\\hdashline"]) {
      const envSrc = `\\begin{array}{c} a \\\\ ${rule}   \\end{array}`;
      const envTree = buildMathTree(envSrc);
      const envStops = collectCaretStops(envTree);
      const afterBreak = envSrc.indexOf("\\\\") + 2;
      const inRule = envSrc.indexOf(rule) + 3;
      const afterRule = envSrc.indexOf(rule) + rule.length;
      const trailingSpace = envSrc.indexOf("\\end{array}") - 1;
      const beforeEnd = envSrc.indexOf("\\end{array}");

      for (const pos of [afterBreak, inRule, afterRule, trailingSpace, beforeEnd]) {
        assert.equal(resolveSourcePreviewCaret(envTree, envStops, pos, "hide"), null, `${rule}@${pos}`);
        const dim = resolveSourcePreviewCaret(envTree, envStops, pos, "dim-boundary");
        assert.ok(dim, `expected non-null dim caret for ${rule}@${pos}`);
        assert.equal(dim.approx, true);
        assert.equal(dim.stop.offset, envSrc.length, `${rule}@${pos} must snap to env end, never 0`);
      }

      // Shift+Click from trailing space after `\hline` to end of env must collapse (not select [0, envSrc.length])
      assert.equal(
        resolveSourcePreviewShiftSelection(envTree, envStops, trailingSpace, envSrc.length),
        null
      );
    }

    // Root-level trailing `\hline` snaps to preceding `\\` `coreFrom`
    const rootRuleSrc = "a \\\\ \\hline  ";
    const rootRuleTree = buildMathTree(rootRuleSrc);
    const rootRuleStops = collectCaretStops(rootRuleTree);
    const rootDim = resolveSourcePreviewCaret(rootRuleTree, rootRuleStops, rootRuleSrc.length - 1, "dim-boundary");
    assert.ok(rootDim && rootDim.approx);
    assert.equal(rootDim.stop.offset, rootRuleSrc.indexOf("\\\\"));

    // Trailing `\middle|` gap inside `\left( a \middle| |\right)` snaps to `obj.coreTo` (never `0`)
    const trailMidSrc = "\\left( a \\middle| \\right)";
    const trailMidTree = buildMathTree(trailMidSrc);
    const trailMidStops = collectCaretStops(trailMidTree);
    const afterMidSpace = trailMidSrc.indexOf("\\right)");
    assert.equal(resolveSourcePreviewCaret(trailMidTree, trailMidStops, afterMidSpace, "hide"), null);
    const trailDim = resolveSourcePreviewCaret(trailMidTree, trailMidStops, afterMidSpace, "dim-boundary");
    assert.ok(trailDim && trailDim.approx);
    assert.equal(trailDim.stop.offset, trailMidSrc.length);

    // Leading/consecutive `\middle|` inside `\left(...\right)` also resolves cleanly in dim-boundary
    const leadMidSrc = "\\left( \\middle| b \\right)";
    const leadMidTree = buildMathTree(leadMidSrc);
    const leadMidStops = collectCaretStops(leadMidTree);
    const leadDim = resolveSourcePreviewCaret(
      leadMidTree,
      leadMidStops,
      leadMidSrc.indexOf("middle") + 2,
      "dim-boundary"
    );
    assert.ok(leadDim && leadDim.approx);
    assert.equal(leadDim.stop.offset, 0);
  });

  it("[BUG-59] emits marker-less fallback run for isolated/boundary \\middle| selection and merges across covered siblings", () => {
    const src = "\\left( a \\middle| b \\right)";
    const tree = buildMathTree(src);
    const lr = tree.roots[0];
    assert.equal(lr.kind, "bracket");
    const [aObj, midObj, bObj] = lr.slots[0].children;

    // Partial `\mid` -> empty
    assert.deepEqual(
      collectStrictSourceSelectionRuns(tree, midObj.coreFrom, midObj.coreFrom + 4),
      []
    );

    // Exact `\middle|` -> 1 marker-less fallback run
    const exactMid = collectStrictSourceSelectionRuns(tree, midObj.coreFrom, midObj.coreTo);
    assert.deepEqual(exactMid, [
      { startOffset: midObj.coreFrom, endOffset: midObj.coreTo, markers: [], markerGroups: [] },
    ]);

    // `a \middle| b` -> single unified run with both visible markers
    const spanning = collectStrictSourceSelectionRuns(tree, aObj.coreFrom, bObj.coreTo);
    assert.equal(spanning.length, 1);
    assert.equal(spanning[0].startOffset, aObj.coreFrom);
    assert.equal(spanning[0].endOffset, bObj.coreTo);
    assert.deepEqual(spanning[0].markers, [objectMarker(aObj.id), objectMarker(bObj.id)]);

    // `a \middle|` (without `b`) -> 2 runs (`a` + marker-less `\middle|`)
    const leftEdge = collectStrictSourceSelectionRuns(tree, aObj.coreFrom, midObj.coreTo);
    assert.equal(leftEdge.length, 2);
    assert.deepEqual(leftEdge[0].markers, [objectMarker(aObj.id)]);
    assert.deepEqual(leftEdge[1], {
      startOffset: midObj.coreFrom,
      endOffset: midObj.coreTo,
      markers: [],
      markerGroups: [],
    });

    // `\middle| b` (without `a`) -> 2 runs (marker-less `\middle|` + `b`)
    const rightEdge = collectStrictSourceSelectionRuns(tree, midObj.coreFrom, bObj.coreTo);
    assert.equal(rightEdge.length, 2);
    assert.deepEqual(rightEdge[0], {
      startOffset: midObj.coreFrom,
      endOffset: midObj.coreTo,
      markers: [],
      markerGroups: [],
    });
    assert.deepEqual(rightEdge[1].markers, [objectMarker(bObj.id)]);
  });
});
