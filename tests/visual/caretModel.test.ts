import assert from "node:assert/strict";
import test from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import { collectJumpSegments, resolveStructuralJump } from "../../src/parser/jumpResolver";
import {
  collectCaretStops,
  findCaretStopIndex,
  planBracelessScriptUpgrade,
  stepCaretStop,
} from "../../src/visual/caretModel";

test("empty inline and multiline block formulas produce a single root placeholder stop", () => {
  const emptyInline = collectCaretStops(buildMathTree(""));
  assert.equal(emptyInline.length, 1);
  assert.equal(emptyInline[0].offset, 0);
  assert.equal(emptyInline[0].placeholderMarker, "mjx-sl-ph-root");

  const emptyBlock = collectCaretStops(buildMathTree("\n\n"));
  assert.equal(emptyBlock.length, 1);
  assert.equal(emptyBlock[0].offset, 1);
  assert.equal(emptyBlock[0].placeholderMarker, "mjx-sl-ph-root");
});

test("caret stops align with JumpSegment rightSingle sequence for nested fractions and brackets", () => {
  const src = "\\frac{a+b}{c} + \\left(x\\right)";
  const tree = buildMathTree(src);
  const segs = collectJumpSegments(tree);
  const stops = collectCaretStops(tree);

  const jumpOffsets: number[] = [0];
  let cur = 0;
  while (true) {
    const next = resolveStructuralJump(tree, cur, segs, "rightSingle");
    if (next === null) break;
    jumpOffsets.push(next);
    cur = next;
  }

  assert.deepEqual(
    stops.map((s) => s.offset),
    jumpOffsets
  );
});

test("empty slots inside commands receive placeholder stops", () => {
  const tree = buildMathTree("\\frac{}{}");
  const stops = collectCaretStops(tree);
  assert.deepEqual(
    stops.map((s) => s.offset),
    [0, 6, 8, 9]
  );
  assert.ok(stops[1].placeholderMarker?.startsWith("mjx-sl-ph-"));
  assert.ok(stops[2].placeholderMarker?.startsWith("mjx-sl-ph-"));
});

test("brace-less script x_2 distinguishes inner end (assoc=-1) from outer end (assoc=1)", () => {
  const src = "x_2";
  const stops = collectCaretStops(buildMathTree(src));

  assert.deepEqual(
    stops.map((s) => [s.offset, s.assoc, Boolean(s.virtualScript)]),
    [
      [0, 1, false], // |x_2
      [1, 1, false], // x|_2
      [2, 1, true],  // x_|2 (inside virtual slot start)
      [3, -1, true], // x_2| (inside virtual slot end, short caret)
      [3, 1, false], // x_2| (outside script, tall caret)
    ]
  );

  assert.equal(findCaretStopIndex(stops, 3, -1), 3);
  assert.equal(findCaretStopIndex(stops, 3, 1), 4);

  const steppedOut = stepCaretStop(stops, 3, -1, 1);
  assert.deepEqual([steppedOut?.offset, steppedOut?.assoc], [3, 1]);

  const steppedBackIn = stepCaretStop(stops, 3, 1, -1);
  assert.deepEqual([steppedBackIn?.offset, steppedBackIn?.assoc], [3, -1]);

  const exitRight = stepCaretStop(stops, 3, 1, 1);
  assert.equal(exitRight, null);
});

test("planBracelessScriptUpgrade atomically wraps _2 into _{23} or _{a2}", () => {
  const src = "x_2 + y";
  const stops = collectCaretStops(buildMathTree(src));

  const startInSub = stops.find((s) => s.virtualScript && s.offset === 2)!;
  const insertBefore = planBracelessScriptUpgrade(src, startInSub, "a");
  assert.deepEqual(insertBefore, {
    from: 1,
    to: 3,
    insert: "_{a2}",
    anchor: 4,
  });

  const endInSub = stops.find((s) => s.virtualScript && s.assoc === -1)!;
  const insertAfter = planBracelessScriptUpgrade(src, endInSub, "3");
  assert.deepEqual(insertAfter, {
    from: 1,
    to: 3,
    insert: "_{23}",
    anchor: 5,
  });
});

test("text mode slots preserve individual space stops inside \\text{hello world}", () => {
  const src = "\\text{a b}";
  const stops = collectCaretStops(buildMathTree(src));
  // |\\text{a b}, \\text{|a b}, \\text{a| b}, \\text{a |b}, \\text{a b|}, \\text{a b}|
  assert.deepEqual(
    stops.map((s) => s.offset),
    [0, 6, 7, 8, 9, 10]
  );
});

test("invisible postfix \\limits does not create a ghost zero-width caret stop", () => {
  const src = "\\sum\\limits_{i}^{n}";
  const stops = collectCaretStops(buildMathTree(src));
  // After \sum\limits is offset 11, directly before _{i}
  assert.equal(stops[0].offset, 0);
  assert.equal(stops[1].offset, 11);
  assert.equal(stops[2].offset, 13); // inside _{|i}
  assert.equal(stops[3].offset, 14); // inside _{i|}
  assert.equal(stops[4].offset, 15); // after _{i}| before ^{n}
  assert.equal(stops[5].offset, 17); // inside ^{|n}
  assert.equal(stops[6].offset, 18); // inside ^{n|}
  assert.equal(stops[7].offset, 19); // after ^{n}|
});

test("\\textcolor skips raw color name slot 0 and enters visible body slot 1", () => {
  const src = "\\textcolor{red}{x}";
  const stops = collectCaretStops(buildMathTree(src));
  assert.deepEqual(
    stops.map((s) => s.offset),
    [0, 16, 17, 18]
  );
});
