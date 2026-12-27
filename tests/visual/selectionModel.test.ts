import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import { collectCaretStops } from "../../src/visual/caretModel";
import {
  resolveObjectSelectionAtOffset,
  resolveShiftHomeEnd,
  resolveVisualSelectAll,
  stepStructuralSelection,
} from "../../src/visual/selectionCommands";
import {
  getFormulaSelectableSpan,
  isFullFormulaSelection,
  resolveStructuralSelection,
} from "../../src/visual/selectionModel";
import {
  collectSelectedVisualRuns,
  extractSelectionLatex,
  resolveSelectionDeleteSpan,
  resolveSelectionReplaceSpan,
} from "../../src/visual/selectionOps";

describe("Visual structural selection model (LCA normalization & stepping)", () => {
  it("keeps same-slot sibling selections aligned and preserves direction", () => {
    const src = "a + b + c";
    const tree = buildMathTree(src);

    // Select `a + `
    const fwd = resolveStructuralSelection(tree, 0, 4);
    assert.ok(fwd);
    assert.equal(src.slice(fwd.from, fwd.to), "a + ");
    assert.equal(fwd.anchor, 0);
    assert.equal(fwd.head, 4);

    // Backward selection `+ b`
    const bwd = resolveStructuralSelection(tree, 6, 2);
    assert.ok(bwd);
    assert.equal(src.slice(bwd.from, bwd.to), "+ b ");
    assert.equal(bwd.anchor, bwd.to);
    assert.equal(bwd.head, bwd.from);
  });

  it("lifts cross-slot selections via LCA to enclose the whole parent bracket", () => {
    const src = "a + \\frac{1+2}{3+4} + b";
    const tree = buildMathTree(src);
    const numMid = src.indexOf("+2");
    const denMid = src.indexOf("+4");

    // Numerator -> denominator lifts to entire `\frac{1+2}{3+4}`
    const crossSlots = resolveStructuralSelection(tree, numMid, denMid);
    assert.ok(crossSlots);
    assert.equal(extractSelectionLatex(tree, crossSlots.from, crossSlots.to), "\\frac{1+2}{3+4}");

    // Numerator -> outside `+ b` lifts fraction and extends to `b`
    const crossOut = resolveStructuralSelection(tree, numMid, src.length);
    assert.ok(crossOut);
    assert.equal(extractSelectionLatex(tree, crossOut.from, crossOut.to), "\\frac{1+2}{3+4} + b");
  });

  it("treats host and scripts as independent siblings (Option A) and steps cleanly", () => {
    const src = "x_{1}^{2} + y";
    const tree = buildMathTree(src);

    // Step 1: `x` alone
    const s1 = stepStructuralSelection(tree, 0, 0, 1);
    assert.ok(s1);
    assert.equal(src.slice(s1.anchor, s1.head), "x");

    // Step 2: `x_{1}` (jumps over `_{1}` bracket without descending inside)
    const s2 = stepStructuralSelection(tree, s1.anchor, s1.head, 1);
    assert.ok(s2);
    assert.equal(src.slice(s2.anchor, s2.head), "x_{1}");

    // Step 3: `x_{1}^{2}`
    const s3 = stepStructuralSelection(tree, s2.anchor, s2.head, 1);
    assert.ok(s3);
    assert.equal(extractSelectionLatex(tree, s3.anchor, s3.head), "x_{1}^{2}");

    // Shrinking back collapses cleanly
    const back1 = stepStructuralSelection(tree, s2.anchor, s2.head, -1);
    assert.ok(back1);
    assert.equal(src.slice(back1.anchor, back1.head), "x");
    const back0 = stepStructuralSelection(tree, back1.anchor, back1.head, -1);
    assert.deepEqual(back0, { anchor: 0, head: 0 });
  });

  it("lifts to parent bracket at slot edge and stays inside formula at root boundary", () => {
    const src = "a + \\frac{1+2}{3}";
    const tree = buildMathTree(src);
    const numPlus = src.indexOf("+2");

    // Inside numerator: select `+`, then `+2`, then lift to whole `\frac{1+2}{3}`, then stop at root end
    const st1 = stepStructuralSelection(tree, numPlus, numPlus, 1);
    assert.ok(st1);
    assert.equal(src.slice(st1.anchor, st1.head), "+");

    const st2 = stepStructuralSelection(tree, st1.anchor, st1.head, 1);
    assert.ok(st2);
    assert.equal(src.slice(st2.anchor, st2.head), "+2");

    const st3 = stepStructuralSelection(tree, st2.anchor, st2.head, 1);
    assert.ok(st3);
    assert.equal(st3.lifted, true);
    assert.equal(src.slice(st3.anchor, st3.head), "\\frac{1+2}{3}");

    // At root right edge: stays inside formula (returns null)
    const st4 = stepStructuralSelection(tree, st3.anchor, st3.head, 1);
    assert.equal(st4, null);

    // At root left edge: stays inside formula (returns null)
    assert.equal(stepStructuralSelection(tree, 0, 0, -1), null);
  });

  it("keeps invisible modifiers like \\limits attached to their host unit", () => {
    const src = "\\sum\\limits_{i=1}^{n} x";
    const tree = buildMathTree(src);

    const s1 = stepStructuralSelection(tree, 0, 0, 1);
    assert.ok(s1);
    assert.equal(src.slice(s1.anchor, s1.head), "\\sum\\limits");
  });

  it("supports Shift+Home / Shift+End slot-first then formula-edge expansion", () => {
    const src = "a + \\frac{1+2}{3} + b";
    const tree = buildMathTree(src);
    const stops = collectCaretStops(tree);
    const numPlus = src.indexOf("+2");

    // 1st Shift+End -> end of numerator
    const r1 = resolveShiftHomeEnd(tree, stops, numPlus, numPlus, true);
    assert.ok(r1);
    assert.equal(src.slice(r1.anchor, r1.head), "+2");

    // 2nd Shift+End -> lifts to end of formula
    const r2 = resolveShiftHomeEnd(tree, stops, r1.anchor, r1.head, true);
    assert.ok(r2);
    assert.equal(src.slice(r2.anchor, r2.head), "\\frac{1+2}{3} + b");
  });

  it("resolves progressive 3-level Select All (cell -> slot -> formula -> document)", () => {
    const src = "A = \\begin{bmatrix} 1+2 & 3 \\\\ 4 & 5 \\end{bmatrix}";
    const tree = buildMathTree(src);
    const pos = src.indexOf("+2");

    // Level 1: current matrix cell `1+2`
    const lv1 = resolveVisualSelectAll(tree, pos, pos);
    assert.equal(lv1.kind, "range");
    assert.equal(extractSelectionLatex(tree, lv1.from, lv1.to), "1+2");

    // Level 2: whole matrix body slot
    const lv2 = resolveVisualSelectAll(tree, lv1.from, lv1.to);
    assert.equal(lv2.kind, "range");
    assert.equal(extractSelectionLatex(tree, lv2.from, lv2.to), "1+2 & 3 \\\\ 4 & 5");

    // Level 3: entire formula
    const lv3 = resolveVisualSelectAll(tree, lv2.from, lv2.to);
    assert.equal(lv3.kind, "range");
    assert.equal(isFullFormulaSelection(tree, lv3.from, lv3.to), true);

    // Level 4: hand off to Obsidian full-document Select All
    const lv4 = resolveVisualSelectAll(tree, lv3.from, lv3.to);
    assert.deepEqual(lv4, { kind: "document" });

    // Empty formula hands off directly to document
    const emptyTree = buildMathTree("");
    assert.deepEqual(resolveVisualSelectAll(emptyTree, 0, 0), { kind: "document" });
  });

  it("selects semantic words in \\text{} and digit runs in math on double-click / long-press", () => {
    const mathSrc = "x + 1234 + \\sin y";
    const mathTree = buildMathTree(mathSrc);
    const digitSel = resolveObjectSelectionAtOffset(mathTree, mathSrc.indexOf("2"));
    assert.ok(digitSel);
    assert.equal(extractSelectionLatex(mathTree, digitSel.from, digitSel.to), "1234");

    const cmdSel = resolveObjectSelectionAtOffset(mathTree, mathSrc.indexOf("\\sin"));
    assert.ok(cmdSel);
    assert.equal(extractSelectionLatex(mathTree, cmdSel.from, cmdSel.to), "\\sin");

    const textSrc = "\\text{hello world}";
    const textTree = buildMathTree(textSrc);
    const wordSel = resolveObjectSelectionAtOffset(textTree, textSrc.indexOf("llo"));
    assert.ok(wordSel);
    assert.equal(textSrc.slice(wordSel.from, wordSel.to), "hello");
  });

  it("binds dependent scripts to their host on cross-slot/sibling selection (\\lim\\limits regression)", () => {
    const src = "\\lim\\limits_{x→x_{0}}\\frac{f}{g}=\\lim\\limits_{x→x_{0}}\\frac{f'}{g'}";
    const tree = buildMathTree(src);
    const insideFirstSub = src.indexOf("x→");
    const firstSubStart = src.indexOf("_{x→");

    // Dragging leftward from formula end into `_{x→x_{0}}` includes `\lim\limits` cleanly
    const fromInsideSub = resolveStructuralSelection(tree, src.length, insideFirstSub);
    assert.ok(fromInsideSub);
    assert.equal(fromInsideSub.from, 0);
    assert.equal(fromInsideSub.to, src.length);
    assert.equal(extractSelectionLatex(tree, fromInsideSub.from, fromInsideSub.to), src);

    const fromSubStart = resolveStructuralSelection(tree, src.length, firstSubStart);
    assert.ok(fromSubStart);
    assert.equal(extractSelectionLatex(tree, fromSubStart.from, fromSubStart.to), src);

    // Selecting entirely inside the subscript slot stays inside the slot
    const innerOnly = resolveStructuralSelection(tree, insideFirstSub, insideFirstSub + 2);
    assert.ok(innerOnly);
    assert.equal(extractSelectionLatex(tree, innerOnly.from, innerOnly.to), "x→");

    // Double-click / long-press at subscript boundary binds to host `\lim\limits_{x→x_{0}}`
    const objAtSub = resolveObjectSelectionAtOffset(tree, firstSubStart);
    assert.ok(objAtSub);
    assert.equal(
      extractSelectionLatex(tree, objAtSub.from, objAtSub.to),
      "\\lim\\limits_{x→x_{0}}"
    );

    // Backward Shift+Left from end of `x_{1}^{2}` includes host `x`, and Shift+Right shrinks cleanly
    const scriptSrc = "a + x_{1}^{2}";
    const scriptTree = buildMathTree(scriptSrc);
    const end = scriptSrc.length;
    const bwd1 = stepStructuralSelection(scriptTree, end, end, -1);
    assert.ok(bwd1);
    assert.equal(extractSelectionLatex(scriptTree, bwd1.head, bwd1.anchor), "x_{1}^{2}");
    // Shrinking back via Shift+Right does not stall at host expansion and collapses to `end`
    const shrink = stepStructuralSelection(scriptTree, bwd1.anchor, bwd1.head, 1);
    assert.deepEqual(shrink, { anchor: end, head: end });

    // Lifting out of `_{1}` slot lifts to `x_{1}` (never orphan `_{1}`)
    const onePos = scriptSrc.indexOf("1");
    const selOne = stepStructuralSelection(scriptTree, onePos, onePos, 1);
    assert.ok(selOne);
    const lifted = stepStructuralSelection(scriptTree, selOne.anchor, selOne.head, 1);
    assert.ok(lifted);
    assert.equal(lifted.lifted, true);
    assert.equal(extractSelectionLatex(scriptTree, lifted.anchor, lifted.head), "x_{1}");
  });
});

describe("Visual selection operations (delete, replace, clipboard, highlight runs)", () => {
  it("absorbs dangling separator whitespace on end-of-container delete, but preserves it on replace", () => {
    const src = "a + b";
    const tree = buildMathTree(src);
    const bFrom = src.indexOf("b");

    // Delete `b` -> absorbs trailing space of `+` so inline `$a +$` stays renderable
    const delSpan = resolveSelectionDeleteSpan(tree, bFrom, src.length);
    assert.ok(delSpan);
    assert.equal(src.slice(0, delSpan.from) + src.slice(delSpan.to), "a +");

    // Replace `\sin` in `\sin x` with `\cos` -> keeps separator space (`\cos x`)
    const trigSrc = "\\sin x";
    const trigTree = buildMathTree(trigSrc);
    const repSpan = resolveSelectionReplaceSpan(trigTree, 0, 5);
    assert.ok(repSpan);
    assert.equal(
      trigSrc.slice(0, repSpan.from) + "\\cos" + trigSrc.slice(repSpan.to),
      "\\cos x"
    );
  });

  it("preserves exact spaces inside \\text{} slots for copy, delete, and replace", () => {
    const src = "\\text{foo bar}";
    const tree = buildMathTree(src);
    const spacePos = src.indexOf(" ");

    assert.equal(extractSelectionLatex(tree, spacePos - 3, spacePos + 1), "foo ");
    const delSpan = resolveSelectionDeleteSpan(tree, spacePos + 1, spacePos + 4);
    assert.deepEqual(delSpan, { from: spacePos + 1, to: spacePos + 4 });
  });

  it("splits multi-line selections at \\\\ into separate visual highlight runs and includes bracket descendants", () => {
    const src = "a + (\\frac{1}{2}) \\\\ b + c";
    const tree = buildMathTree(src);
    const runs = collectSelectedVisualRuns(tree, 0, src.length);

    assert.equal(runs.length, 2);
    assert.ok(runs[0].markers.length >= 4); // `a`, `+`, `(...)`, `\frac`, `1`, `2`
    assert.ok(runs[1].markers.length >= 3); // `b`, `+`, `c`
  });

  it("includes attached prime markers and text-mode apostrophe/underscore markers in visual selection runs", () => {
    const primeTree = buildMathTree("f''(x)");
    const runs = collectSelectedVisualRuns(primeTree, 0, 3);
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0].markers, ["mjx-sl-id-1", "mjx-sl-id-2", "mjx-sl-id-3"]);

    const textTree = buildMathTree("\\text{don't foo_1}");
    const textRuns = collectSelectedVisualRuns(textTree, 6, 17);
    assert.equal(textRuns.length, 1);
    assert.equal(textRuns[0].markers.some((m) => m.startsWith("mjx-sl-sc-")), false);
    assert.ok(textRuns[0].markers.includes("mjx-sl-id-5")); // apostrophe `'`
  });

  it("[3.6] retains leading and cell-leading invisible modifiers in selectable spans while keeping Shift+ArrowRight clean", () => {
    for (const src of ["\\color{blue} x+y", "\\displaystyle x+y", "\\color{blue} \\displaystyle x+y"]) {
      const tree = buildMathTree(src);
      assert.deepEqual(getFormulaSelectableSpan(tree), { from: 0, to: src.length });
      const xPos = src.indexOf("x");
      const selAll = resolveVisualSelectAll(tree, xPos, xPos);
      assert.deepEqual(selAll, { kind: "range", from: 0, to: src.length });
      assert.equal(extractSelectionLatex(tree, selAll.from, selAll.to), src);
      assert.deepEqual(resolveVisualSelectAll(tree, 0, src.length), { kind: "document" });

      // Shift+ArrowRight from before `x` still selects `x` cleanly
      const step = stepStructuralSelection(tree, xPos, xPos, 1);
      assert.ok(step);
      assert.equal(src.slice(step.anchor, step.head), "x");
    }

    // Standalone invisible modifier formula has non-null span and progressive Select All
    const onlyColor = "\\color{red}";
    const onlyColorTree = buildMathTree(onlyColor);
    assert.deepEqual(getFormulaSelectableSpan(onlyColorTree), { from: 0, to: 11 });
    assert.deepEqual(resolveVisualSelectAll(onlyColorTree, 11, 11), {
      kind: "range",
      from: 0,
      to: 11,
    });
    assert.deepEqual(resolveVisualSelectAll(onlyColorTree, 0, 11), { kind: "document" });

    // Cell-leading invisible modifier is preserved inside cell 1
    const casesSrc = "\\begin{cases} a & \\color{blue} y \\end{cases}";
    const casesTree = buildMathTree(casesSrc);
    const yPos = casesSrc.indexOf("y");
    const cellSel = resolveVisualSelectAll(casesTree, yPos, yPos);
    assert.equal(cellSel.kind, "range");
    assert.equal(extractSelectionLatex(casesTree, cellSel.from, cellSel.to), "\\color{blue} y");
  });

  it("[3.10] strips trailing newlines and whitespace in math extractSelectionLatex while preserving \\text{} verbatim", () => {
    const lfMat = "\\begin{pmatrix}\n a\n & b\n\\end{pmatrix}";
    const lfTree = buildMathTree(lfMat);
    const aPos = lfMat.indexOf("a\n");
    const lfSel = resolveStructuralSelection(lfTree, aPos, aPos + 1);
    assert.ok(lfSel);
    assert.ok(lfMat.slice(lfSel.from, lfSel.to).includes("\n"));
    assert.equal(extractSelectionLatex(lfTree, lfSel.from, lfSel.to), "a");

    const crlfMat = "\\begin{pmatrix}\r\n a\r\n & b\r\n\\end{pmatrix}";
    const crlfTree = buildMathTree(crlfMat);
    const crlfAPos = crlfMat.indexOf("a\r\n");
    const crlfSel = resolveStructuralSelection(crlfTree, crlfAPos, crlfAPos + 1);
    assert.ok(crlfSel);
    assert.ok(crlfMat.slice(crlfSel.from, crlfSel.to).includes("\r\n"));
    assert.equal(extractSelectionLatex(crlfTree, crlfSel.from, crlfSel.to), "a");

    const textWithNewline = "\\text{foo \n}";
    const textTree = buildMathTree(textWithNewline);
    assert.equal(extractSelectionLatex(textTree, 6, 11), "foo \n");
  });

  it("[BUG 6 / VM-02, VM-07, VM-08, VM-12] fixes braceless slot end boundary, empty matrix cells, digit whitespace, and CRLF text selection", () => {
    // VM-02: offset immediately after braceless script `x_\frac{1}{2}` belongs to root, not the script slot
    const bracelessSrc = "x_\\frac{1}{2}+y";
    const bracelessTree = buildMathTree(bracelessSrc);
    const plusPos = bracelessSrc.indexOf("+");
    const stepPlus = stepStructuralSelection(bracelessTree, plusPos, plusPos, 1);
    assert.ok(stepPlus);
    assert.equal(extractSelectionLatex(bracelessTree, stepPlus.anchor, stepPlus.head), "+");

    // VM-07: empty matrix cells never select `&` / `\\` or cross into neighbors
    const emptyMat = "\\begin{bmatrix} & \\\\ \\end{bmatrix}";
    const emptyMatTree = buildMathTree(emptyMat);
    assert.equal(resolveObjectSelectionAtOffset(emptyMatTree, emptyMat.indexOf("&")), null);
    assert.equal(resolveObjectSelectionAtOffset(emptyMatTree, emptyMat.indexOf("\\\\")), null);
    assert.equal(resolveObjectSelectionAtOffset(emptyMatTree, emptyMat.indexOf("\\end")), null);
    const emptyMatAll = resolveVisualSelectAll(emptyMatTree, emptyMat.indexOf("&"), emptyMat.indexOf("&"));
    assert.equal(emptyMatAll.kind, "range");
    assert.equal(extractSelectionLatex(emptyMatTree, emptyMatAll.from, emptyMatAll.to), emptyMat);

    const middleEmptyMat = "\\begin{bmatrix} a &  & b \\end{bmatrix}";
    const middleEmptyTree = buildMathTree(middleEmptyMat);
    const midCellPos = middleEmptyMat.indexOf("&  &") + 2;
    assert.equal(resolveObjectSelectionAtOffset(middleEmptyTree, midCellPos), null);

    // VM-08: digit runs do not merge across spaces or newlines
    const spacedDigits = "12 34";
    const spacedTree = buildMathTree(spacedDigits);
    const leftDigits = resolveObjectSelectionAtOffset(spacedTree, 0);
    assert.ok(leftDigits);
    assert.equal(extractSelectionLatex(spacedTree, leftDigits.from, leftDigits.to), "12");
    const rightDigits = resolveObjectSelectionAtOffset(spacedTree, 3);
    assert.ok(rightDigits);
    assert.equal(extractSelectionLatex(spacedTree, rightDigits.from, rightDigits.to), "34");

    const nlDigits = "1\n2";
    const nlTree = buildMathTree(nlDigits);
    const firstNlDigit = resolveObjectSelectionAtOffset(nlTree, 0);
    assert.ok(firstNlDigit);
    assert.equal(extractSelectionLatex(nlTree, firstNlDigit.from, firstNlDigit.to), "1");

    // VM-12: CRLF in \text{} is treated as a single selectable space unit
    const crlfText = "\\text{a\r\nb}";
    const crlfTree = buildMathTree(crlfText);
    const crlfSel = resolveStructuralSelection(crlfTree, 7, 9);
    assert.ok(crlfSel);
    assert.equal(crlfSel.from, 7);
    assert.equal(crlfSel.to, 9);
  });

  it("[PLAN 101] aligns Shift+Arrow, Shift+Home/End, and selection delete cleanly across trailing/leading whitespace and closing newlines", () => {
    // Inline spaced `cases`: Shift+Left selects only `c` (never lifts whole env or grabs `bc`); Shift+Right lifts cleanly
    const casesSingle = "\\begin{cases} c \\end{cases}";
    const csTree = buildMathTree(casesSingle);
    const csPos = "\\begin{cases} c".length;
    const csLeft = stepStructuralSelection(csTree, csPos, csPos, -1);
    assert.ok(csLeft);
    assert.equal(extractSelectionLatex(csTree, csLeft.head, csLeft.anchor), "c");
    const csRight = stepStructuralSelection(csTree, csPos, csPos, 1);
    assert.ok(csRight?.lifted);
    assert.equal(extractSelectionLatex(csTree, csRight.anchor, csRight.head), casesSingle);

    const casesAbc = "\\begin{cases} abc \\end{cases}";
    const caTree = buildMathTree(casesAbc);
    const caPos = "\\begin{cases} abc".length;
    const caLeft = stepStructuralSelection(caTree, caPos, caPos, -1);
    assert.ok(caLeft);
    assert.equal(extractSelectionLatex(caTree, caLeft.head, caLeft.anchor), "c");

    // Selection-replace state `$a| + y$`: Shift+Left selects `a`, Shift+Right selects `+`, Shift+End selects `+ y`
    const plusTree = buildMathTree("a + y");
    const plusStops = collectCaretStops(plusTree);
    const leftA = stepStructuralSelection(plusTree, 1, 1, -1);
    assert.ok(leftA);
    assert.equal(extractSelectionLatex(plusTree, leftA.head, leftA.anchor), "a");
    const rightPlus = stepStructuralSelection(plusTree, 1, 1, 1);
    assert.ok(rightPlus);
    assert.equal(extractSelectionLatex(plusTree, rightPlus.anchor, rightPlus.head), "+");
    const shiftEnd = resolveShiftHomeEnd(plusTree, plusStops, 1, 1, true);
    assert.ok(shiftEnd);
    assert.equal(extractSelectionLatex(plusTree, shiftEnd.anchor, shiftEnd.head), "+ y");
    const shiftHome = resolveShiftHomeEnd(plusTree, plusStops, 1, 1, false);
    assert.ok(shiftHome);
    assert.equal(extractSelectionLatex(plusTree, shiftHome.head, shiftHome.anchor), "a");

    // Leading whitespace inside empty matrix cell stays inside matrix slot
    const mb22 = "\\begin{bmatrix}\n   &  \\\\\n   & \n\\end{bmatrix}";
    const mbTree = buildMathTree(mb22);
    const cell0Pos = "\\begin{bmatrix}\n  ".length;
    const mbRight = stepStructuralSelection(mbTree, cell0Pos, cell0Pos, 1);
    assert.ok(mbRight?.lifted);

    // Issue #5: deleting selected trailing digit inside `\begin{align}` preserves `\n\end{align}`
    const alignSrc = "\\begin{align}\n&123456789\n\\end{align}";
    const alignTree = buildMathTree(alignSrc);
    const ninePos = alignSrc.indexOf("9");
    const delSpan = resolveSelectionDeleteSpan(alignTree, ninePos, ninePos + 1);
    assert.ok(delSpan);
    assert.equal(
      alignSrc.slice(0, delSpan.from) + alignSrc.slice(delSpan.to),
      "\\begin{align}\n&12345678\n\\end{align}"
    );
  });
});
