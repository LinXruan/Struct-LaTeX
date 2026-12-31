import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops, findExactCaretStopIndex } from "../../src/visual/caretModel";
import {
  collectStrictSourceSelectionRuns,
  resolveSourcePreviewCaret,
} from "../../src/visual/sourcePreviewModel";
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
