import assert from "node:assert/strict";
import test from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import { collectJumpSegments, resolveStructuralJump } from "../../src/parser/jumpResolver";
import {
  isPosInTextOrRawSlot,
  normalizeBracelessScriptsInText,
  planBracelessScriptNormalization,
} from "../../src/visual/bracelessNormalizer";
import { collectCaretStops, findCaretStopIndex, resolveVisualJumpTarget } from "../../src/visual/caretModel";
import { buildAnnotatedRenderTex } from "../../src/visual/renderTexBuilder";

function applyEdits(source: string, edits: readonly { from: number; to: number; insert: string }[]): string {
  let out = "";
  let cursor = 0;
  for (const e of edits) {
    out += source.slice(cursor, e.from) + e.insert;
    cursor = e.to;
  }
  out += source.slice(cursor);
  return out;
}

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

test("caret stops align symmetrically with JumpSegment leftSingle/rightSingle after normalization", () => {
  const raw = "x^{(k)} = [x_1^{(k)}, x_2^{(k)}, x_3^{(k)}]^T + \\frac{a+b}{c}";
  const normalized = normalizeBracelessScriptsInText(raw);
  assert.equal(
    normalized,
    "x^{(k)} = [x_{1}^{(k)}, x_{2}^{(k)}, x_{3}^{(k)}]^{T} + \\frac{a+b}{c}"
  );

  const tree = buildMathTree(normalized);
  const segs = collectJumpSegments(tree);
  const stops = collectCaretStops(tree);

  const rightOffsets: number[] = [0];
  let cur = 0;
  while (true) {
    const next = resolveStructuralJump(tree, cur, segs, "rightSingle");
    if (next === null) break;
    rightOffsets.push(next);
    cur = next;
  }

  const leftOffsets: number[] = [normalized.length];
  cur = normalized.length;
  while (true) {
    const prev = resolveStructuralJump(tree, cur, segs, "leftSingle");
    if (prev === null) break;
    leftOffsets.push(prev);
    cur = prev;
  }
  leftOffsets.reverse();

  assert.deepEqual(rightOffsets, leftOffsets);
  assert.deepEqual(
    stops.map((s) => s.offset),
    rightOffsets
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

test("planBracelessScriptNormalization maps cursor offsets precisely before, inside, and after scripts", () => {
  const src = "x_1^2";
  const tree = buildMathTree(src);

  const cases: Array<[number, number]> = [
    [0, 0], // |x_1^2 -> |x_{1}^{2}
    [1, 1], // x|_1^2 -> x|_{1}^{2}
    [2, 3], // x_|1^2 -> x_{|1}^{2}
    [3, 5], // x_1|^2 -> x_{1}|^{2}
    [4, 7], // x_1^|2 -> x_{1}^{|2}
    [5, 9], // x_1^2| -> x_{1}^{2}|
  ];

  for (const [relPos, expectedMapped] of cases) {
    const plan = planBracelessScriptNormalization(tree, relPos);
    assert.ok(plan);
    assert.equal(applyEdits(src, plan.edits), "x_{1}^{2}");
    assert.equal(plan.mappedRelPos, expectedMapped);
  }
});

test("planBracelessScriptNormalization preserves trailing whitespace and handles commands, spaces, and nesting", () => {
  const src = "\\frac{x_\\alpha + y_ 1}{z_3^T} + a_n";
  const tree = buildMathTree(src);
  const plan = planBracelessScriptNormalization(tree, src.length);
  assert.ok(plan);
  assert.equal(applyEdits(src, plan.edits), "\\frac{x_{\\alpha} + y_{1}}{z_{3}^{T}} + a_{n}");
  assert.equal(plan.mappedRelPos, "\\frac{x_{\\alpha} + y_{1}}{z_{3}^{T}} + a_{n}".length);

  // Nested braceless scripts inside a braceless command script normalize in a single idempotent pass
  const nested = "x_\\frac{a_1}{b^2}";
  const nestedPlan = planBracelessScriptNormalization(buildMathTree(nested), 11);
  assert.ok(nestedPlan);
  const normalizedNested = applyEdits(nested, nestedPlan.edits);
  assert.equal(normalizedNested, "x_{\\frac{a_{1}}{b^{2}}}");
  assert.equal(nestedPlan.mappedRelPos, 14); // x_{\frac{a_{1}|}{b^{2}}}
  assert.equal(planBracelessScriptNormalization(buildMathTree(normalizedNested), nestedPlan.mappedRelPos), null);
});

test("planBracelessScriptNormalization skips text slots, raw color slots, dangerous bare tokens, and incomplete commands", () => {
  assert.equal(planBracelessScriptNormalization(buildMathTree("\\text{a_1 + b^2}"), 0), null);
  assert.equal(planBracelessScriptNormalization(buildMathTree("\\textcolor{my_1}{x}"), 0), null);
  assert.equal(planBracelessScriptNormalization(buildMathTree("x_\\"), 3), null);
  assert.equal(planBracelessScriptNormalization(buildMathTree("x_\\frac"), 7), null);
  assert.equal(planBracelessScriptNormalization(buildMathTree("x_\\left"), 7), null);
  assert.equal(planBracelessScriptNormalization(buildMathTree("x_{1}"), 5), null);
});

test("deferUnknownCommandAtCursor avoids wrapping half-typed command while still normalizing finished commands", () => {
  const partial = buildMathTree("x_\\al");
  assert.equal(
    planBracelessScriptNormalization(partial, 5, { deferUnknownCommandAtCursor: true }),
    null
  );
  // Existing custom macro when entering (not actively typing) still normalizes
  const enterPlan = planBracelessScriptNormalization(partial, 5, {
    deferUnknownCommandAtCursor: false,
  });
  assert.ok(enterPlan);
  assert.equal(applyEdits("x_\\al", enterPlan.edits), "x_{\\al}");

  // Known command normalizes even while typing at cursor
  const finished = buildMathTree("x_\\alpha");
  const finishedPlan = planBracelessScriptNormalization(finished, 8, {
    deferUnknownCommandAtCursor: true,
  });
  assert.ok(finishedPlan);
  assert.equal(applyEdits("x_\\alpha", finishedPlan.edits), "x_{\\alpha}");
});

test("isPosInTextOrRawSlot distinguishes text/raw slots from normal math slots", () => {
  const tree = buildMathTree("\\text{a b} + \\textcolor{red}{x}");
  assert.equal(isPosInTextOrRawSlot(tree, 0), false);
  assert.equal(isPosInTextOrRawSlot(tree, 7), true); // inside \text{a| b}
  assert.equal(isPosInTextOrRawSlot(tree, 25), true); // inside \textcolor{r|ed}{x}
  assert.equal(isPosInTextOrRawSlot(tree, 29), false); // inside \textcolor{red}{|x}
});

test("findCaretStopIndex matches exact offset and snaps non-stop offsets to nearest stop", () => {
  const stops = collectCaretStops(buildMathTree("x_{1}"));
  assert.deepEqual(
    stops.map((s) => s.offset),
    [0, 1, 3, 4, 5]
  );
  assert.equal(findCaretStopIndex(stops, 3), 2);
  assert.equal(findCaretStopIndex(stops, 4), 3);
  assert.equal(findCaretStopIndex(stops, 5), 4);
  assert.equal(findCaretStopIndex(stops, 2), 1);
});

test("text mode slots preserve individual space stops inside \\text{a b}", () => {
  const src = "\\text{a b}";
  const stops = collectCaretStops(buildMathTree(src));
  assert.deepEqual(
    stops.map((s) => s.offset),
    [0, 6, 7, 8, 9, 10]
  );
});

test("invisible postfix \\limits does not create a ghost zero-width caret stop", () => {
  const src = "\\sum\\limits_{i}^{n}";
  const stops = collectCaretStops(buildMathTree(src));
  assert.equal(stops[0].offset, 0);
  assert.equal(stops[1].offset, 11);
  assert.equal(stops[2].offset, 13);
  assert.equal(stops[3].offset, 14);
  assert.equal(stops[4].offset, 15);
  assert.equal(stops[5].offset, 17);
  assert.equal(stops[6].offset, 18);
  assert.equal(stops[7].offset, 19);
});

test("\\textcolor skips raw color name slot 0 and enters visible body slot 1", () => {
  const src = "\\textcolor{red}{x}";
  const stops = collectCaretStops(buildMathTree(src));
  assert.deepEqual(
    stops.map((s) => s.offset),
    [0, 16, 17, 18]
  );
});

test("raw-only and multi-raw commands stay atomic for caret stops and protected from braceless normalization", () => {
  const hspaceSrc = "a\\hspace{2em}b";
  assert.deepEqual(
    collectCaretStops(buildMathTree(hspaceSrc)).map((s) => s.offset),
    [0, 1, 13, 14]
  );

  const fboxSrc = "\\fcolorbox{red}{yellow}{x}";
  assert.deepEqual(
    collectCaretStops(buildMathTree(fboxSrc)).map((s) => s.offset),
    [0, 24, 25, 26]
  );

  const rawScripts = "\\label{eq_1} + \\href{https://a.com/x_y}{z_2} + \\color{red_1} w_3";
  const rawTree = buildMathTree(rawScripts);
  assert.equal(isPosInTextOrRawSlot(rawTree, rawScripts.indexOf("eq_1")), true);
  assert.equal(isPosInTextOrRawSlot(rawTree, rawScripts.indexOf("x_y")), true);
  assert.equal(isPosInTextOrRawSlot(rawTree, rawScripts.indexOf("red_1")), true);
  assert.equal(isPosInTextOrRawSlot(rawTree, rawScripts.indexOf("z_2")), false);
  const plan = planBracelessScriptNormalization(rawTree, rawScripts.length);
  assert.ok(plan);
  assert.equal(
    applyEdits(rawScripts, plan.edits),
    "\\label{eq_1} + \\href{https://a.com/x_y}{z_{2}} + \\color{red_1} w_{3}"
  );
});

test("empty matrix and cases cells emit placeholder stops aligned with structural jumps", () => {
  const src = "\\begin{bmatrix}\n   &  \\\\\n   & \n\\end{bmatrix}";
  const tree = buildMathTree(src);
  const segs = collectJumpSegments(tree);
  const stops = collectCaretStops(tree);

  const placeholderStops = stops.filter((s) => s.placeholderMarker !== undefined);
  assert.equal(placeholderStops.length, 4);
  assert.deepEqual(
    placeholderStops.map((s) => s.placeholderMarker),
    ["mjx-sl-ph-1-0-c0", "mjx-sl-ph-1-0-c1", "mjx-sl-ph-1-0-c2", "mjx-sl-ph-1-0-c3"]
  );

  // Structural rightSingle & leftSingle traverse every empty cell stop symmetrically
  const rightOffsets: number[] = [0];
  let cur = 0;
  while (true) {
    const next = resolveStructuralJump(tree, cur, segs, "rightSingle");
    if (next === null) break;
    rightOffsets.push(next);
    cur = next;
  }
  const leftOffsets: number[] = [src.length];
  cur = src.length;
  while (true) {
    const prev = resolveStructuralJump(tree, cur, segs, "leftSingle");
    if (prev === null) break;
    leftOffsets.push(prev);
    cur = prev;
  }
  leftOffsets.reverse();

  assert.deepEqual(rightOffsets, leftOffsets);
  assert.deepEqual(
    stops.map((s) => s.offset),
    rightOffsets
  );
});

test("partially filled cases and trailing \\hline arrays emit placeholders only for true empty cells", () => {
  const casesStops = collectCaretStops(
    buildMathTree("\\begin{cases}\n  x & x > 0 \\\\\n   & \n\\end{cases}")
  );
  assert.deepEqual(
    casesStops.filter((s) => s.placeholderMarker).map((s) => s.placeholderMarker),
    ["mjx-sl-ph-1-0-c2", "mjx-sl-ph-1-0-c3"]
  );

  const arrayStops = collectCaretStops(
    buildMathTree("\\begin{array}{cc}\n\\hline\na & b \\\\\n\\hline\n\\end{array}")
  );
  assert.equal(
    arrayStops.some((s) => s.placeholderMarker !== undefined),
    false
  );
});

test("display math trailing align break mounts interior newline so line-2 placeholder aligns with Enter offset", () => {
  const src = "\n\\sin\\\\\n\n";
  const tree = buildMathTree(src);
  const segs = collectJumpSegments(tree);
  const stops = collectCaretStops(tree);

  assert.deepEqual(
    stops.map((s) => s.offset),
    [1, 5, 8]
  );
  assert.equal(stops[2].placeholderMarker, "mjx-sl-ph-root-c1");
  assert.equal(resolveStructuralJump(tree, 5, segs, "rightSingle"), 8);
  assert.equal(resolveStructuralJump(tree, 8, segs, "leftSingle"), 5);
});

test("resolveVisualJumpTarget skips invisible \\limits and raw \\textcolor slots symmetrically", () => {
  const limSrc = "\\lim\\limits_{x→x_{0}}";
  const limTree = buildMathTree(limSrc);
  const limSegs = collectJumpSegments(limTree);
  const limStops = collectCaretStops(limTree);

  // Never stalls at invisible offset 4 (`\lim|\limits`)
  assert.equal(resolveVisualJumpTarget(limTree, 0, limStops, limSegs, "rightSingle"), 11);
  assert.equal(resolveVisualJumpTarget(limTree, 11, limStops, limSegs, "leftSingle"), 0);
  assert.equal(resolveVisualJumpTarget(limTree, 0, limStops, limSegs, "rightMulti"), 11);
  assert.equal(resolveVisualJumpTarget(limTree, 11, limStops, limSegs, "leftMulti"), 0);

  const forward: number[] = [0];
  let cur = 0;
  while (true) {
    const next = resolveVisualJumpTarget(limTree, cur, limStops, limSegs, "rightSingle");
    if (next === null) break;
    forward.push(next);
    cur = next;
  }
  const backward: number[] = [limSrc.length];
  cur = limSrc.length;
  while (true) {
    const prev = resolveVisualJumpTarget(limTree, cur, limStops, limSegs, "leftSingle");
    if (prev === null) break;
    backward.push(prev);
    cur = prev;
  }
  backward.reverse();
  assert.deepEqual(forward, limStops.map((s) => s.offset));
  assert.deepEqual(backward, forward);

  // Also skips raw color argument slot in `\textcolor{red}{x}`
  const colorTree = buildMathTree("\\textcolor{red}{x}");
  const colorSegs = collectJumpSegments(colorTree);
  const colorStops = collectCaretStops(colorTree);
  assert.equal(resolveVisualJumpTarget(colorTree, 0, colorStops, colorSegs, "rightSingle"), 16);
  assert.equal(resolveVisualJumpTarget(colorTree, 16, colorStops, colorSegs, "leftSingle"), 0);
});

test("plain paired delimiters assign distinct open/close markers for start, end, and attached scripts", () => {
  const src = "[a+b]^{T}";
  const stops = collectCaretStops(buildMathTree(src));
  const beforeOpen = stops.find((s) => s.offset === 0);
  const afterClose = stops.find((s) => s.offset === 5);
  const afterSup = stops.find((s) => s.offset === src.length);

  assert.equal(beforeOpen?.rightMarker, "mjx-sl-do-1");
  assert.deepEqual(afterClose?.leftMarkers, ["mjx-sl-dc-1"]);
  assert.equal(afterSup?.hostMarker, "mjx-sl-dc-1");
  assert.ok(afterSup?.leftMarkers.includes("mjx-sl-dc-1"));
});

test("attached primes receive distinct markers in CaretStop and preserve host height", () => {
  const stops = collectCaretStops(buildMathTree("f'(x)"));
  const beforePrime = stops.find((s) => s.offset === 1);
  const afterPrime = stops.find((s) => s.offset === 2);

  assert.deepEqual(beforePrime?.leftMarkers, ["mjx-sl-id-1"]);
  assert.equal(beforePrime?.rightMarker, "mjx-sl-id-2");
  assert.deepEqual(afterPrime?.leftMarkers, ["mjx-sl-id-1", "mjx-sl-id-2"]);
  assert.equal(afterPrime?.hostMarker, "mjx-sl-id-1");
  assert.equal(afterPrime?.rightMarker, "mjx-sl-do-3");

  const dblStops = collectCaretStops(buildMathTree("f''(x)"));
  const betweenPrimes = dblStops.find((s) => s.offset === 2);
  const afterSecond = dblStops.find((s) => s.offset === 3);
  assert.deepEqual(betweenPrimes?.leftMarkers, ["mjx-sl-id-1", "mjx-sl-id-2"]);
  assert.equal(betweenPrimes?.rightMarker, "mjx-sl-id-3");
  assert.deepEqual(afterSecond?.leftMarkers, ["mjx-sl-id-1", "mjx-sl-id-2", "mjx-sl-id-3"]);
  assert.equal(afterSecond?.hostMarker, "mjx-sl-id-1");
});

test("\\middle| separates left/right stop markers, \\color switches skip raw slots, and braceless command scripts normalize cleanly", () => {
  const midStops = collectCaretStops(buildMathTree("\\left( a \\middle| b \\right)"));
  const beforeMid = midStops.find((s) => s.offset === 9);
  const afterMid = midStops.find((s) => s.offset === 18);
  assert.deepEqual(beforeMid?.leftMarkers, ["mjx-sl-id-2"]);
  assert.equal(beforeMid?.rightMarker, undefined);
  assert.deepEqual(afterMid?.leftMarkers, []);
  assert.equal(afterMid?.rightMarker, "mjx-sl-id-4");

  const colorStops = collectCaretStops(buildMathTree("\\color{red} x"));
  assert.deepEqual(
    colorStops.map((s) => s.offset),
    [12, 13]
  );

  const src = "a_\\mathbb{R} + e^\\frac{1}{2}";
  const tree = buildMathTree(src);
  const stops = collectCaretStops(tree);
  for (let i = 1; i < stops.length; i++) {
    assert.ok(stops[i].offset > stops[i - 1].offset, "braceless command script stops must be strictly monotonic");
  }
  const plan = planBracelessScriptNormalization(tree, src.length, {
    deferUnknownCommandAtCursor: true,
  });
  assert.ok(plan);
  assert.equal(applyEdits(src, plan.edits), "a_{\\mathbb{R}} + e^{\\frac{1}{2}}");
});

function extractRenderedMarkers(tex: string): Set<string> {
  const markers = new Set<string>();
  for (const m of tex.matchAll(/\\class\{([^}]+)\}/g)) {
    for (const cls of m[1].trim().split(/\s+/)) {
      markers.add(cls);
    }
  }
  return markers;
}

function assertAllStopMarkersRendered(src: string): ReturnType<typeof collectCaretStops> {
  const tree = buildMathTree(src);
  const rendered = buildAnnotatedRenderTex(tree);
  assert.equal(rendered.ok, true, `Expected ok render for ${src}`);
  const markers = extractRenderedMarkers(rendered.tex);
  const stops = collectCaretStops(tree);

  for (const stop of stops) {
    for (const m of stop.leftMarkers) {
      assert.ok(markers.has(m), `${src}: missing leftMarker ${m} in rendered TeX: ${rendered.tex}`);
    }
    if (stop.hostMarker) {
      assert.ok(
        markers.has(stop.hostMarker),
        `${src}: missing hostMarker ${stop.hostMarker} in rendered TeX: ${rendered.tex}`
      );
    }
    if (stop.rightMarker) {
      assert.ok(
        markers.has(stop.rightMarker),
        `${src}: missing rightMarker ${stop.rightMarker} in rendered TeX: ${rendered.tex}`
      );
    }
    if (stop.placeholderMarker) {
      assert.ok(
        markers.has(stop.placeholderMarker),
        `${src}: missing placeholderMarker ${stop.placeholderMarker} in rendered TeX: ${rendered.tex}`
      );
    }
  }
  return stops;
}

test("[3.3] dependents attached to marker-less hosts emit only rendered DOM markers and preserve dependent clusters", () => {
  const markerlessHostCases = [
    "\\begin{cases} a & ^2 \\end{cases}",
    "\\color{red}^2",
    "a \\\\ ^2",
    "\\left( a \\middle| ^2 \\right)",
    "\\displaystyle^2",
    "\\color{red}'",
    "\\begin{cases} a & ' \\end{cases}",
    "_{1}^{2}",
    "_1^2",
  ];
  for (const src of markerlessHostCases) {
    const stops = assertAllStopMarkersRendered(src);
    if (!src.startsWith("_")) {
      for (const stop of stops) {
        assert.equal(stop.hostMarker, undefined, `${src}: marker-less host must not set hostMarker`);
      }
    }
  }

  // Consecutive dependents on the same marker-less host stay clustered together with hostMarker: undefined
  const clusteredStops = assertAllStopMarkersRendered("\\color{red}_1^2");
  const endStop = clusteredStops[clusteredStops.length - 1];
  assert.equal(endStop.hostMarker, undefined);
  assert.equal(endStop.leftMarkers.length, 2);
  assert.ok(endStop.leftMarkers.every((m) => m.startsWith("mjx-sl-sc-")));
});

test("[3.5] braceless command scripts with trailing whitespace keep caret stops and jumps 100% symmetric", () => {
  const cases = [
    "x_\\frac{1}{2} + y",
    "a_\\frac{1}{b_\\frac{2}{3} } + y",
  ];
  for (const src of cases) {
    const tree = buildMathTree(src);
    const segs = collectJumpSegments(tree);
    const stops = collectCaretStops(tree);
    const stopOffsets = stops.map((s) => s.offset);

    const stepAll = (
      fn: (pos: number) => number | null,
      start: number
    ): number[] => {
      const out = [start];
      let cur = start;
      while (true) {
        const next = fn(cur);
        if (next === null) break;
        out.push(next);
        cur = next;
      }
      return out;
    };

    const structFwd = stepAll((p) => resolveStructuralJump(tree, p, segs, "rightSingle"), 0);
    const structBwd = stepAll((p) => resolveStructuralJump(tree, p, segs, "leftSingle"), src.length).reverse();
    const visFwd = stepAll((p) => resolveVisualJumpTarget(tree, p, stops, segs, "rightSingle"), 0);
    const visBwd = stepAll((p) => resolveVisualJumpTarget(tree, p, stops, segs, "leftSingle"), src.length).reverse();

    assert.deepEqual(structFwd, stopOffsets, `${src}: structural rightSingle mismatch`);
    assert.deepEqual(structBwd, stopOffsets, `${src}: structural leftSingle mismatch`);
    assert.deepEqual(visFwd, stopOffsets, `${src}: visual rightSingle mismatch`);
    assert.deepEqual(visBwd, stopOffsets, `${src}: visual leftSingle mismatch`);
  }

  // Also verify raw-slot braceless command script with trailing space stays symmetric visually
  const rawSrc = "x_\\hspace{2em} + y";
  const rawTree = buildMathTree(rawSrc);
  const rawSegs = collectJumpSegments(rawTree);
  const rawStops = collectCaretStops(rawTree);
  const rawFwd: number[] = [0];
  let cur = 0;
  while (true) {
    const next = resolveVisualJumpTarget(rawTree, cur, rawStops, rawSegs, "rightSingle");
    if (next === null) break;
    rawFwd.push(next);
    cur = next;
  }
  const rawBwd: number[] = [rawSrc.length];
  cur = rawSrc.length;
  while (true) {
    const prev = resolveVisualJumpTarget(rawTree, cur, rawStops, rawSegs, "leftSingle");
    if (prev === null) break;
    rawBwd.push(prev);
    cur = prev;
  }
  rawBwd.reverse();
  assert.deepEqual(rawFwd, rawStops.map((s) => s.offset));
  assert.deepEqual(rawBwd, rawFwd);
});

test("[BUG 6 / VM-04, VM-05, VM-06, VM-12] eliminates ghost/dangling stops and coalesces CRLF in text slots", () => {
  // VM-04: \color{red} in \text{} creates no ghost stop and all markers exist in rendered TeX
  const textColorStops = assertAllStopMarkersRendered("\\text{\\color{red}hi}");
  assert.deepEqual(
    textColorStops.map((s) => s.offset),
    [0, 17, 18, 19, 20]
  );

  // VM-05: modifier-only math slots emit placeholder stops matching rendered TeX
  for (const src of [
    "\\frac{\\color{red}}{b}",
    "\\frac{\\displaystyle}{b}",
    "x_{\\color{red}}",
    "\\color{red}",
    "\\begin{aligned}\\hline\\end{aligned}",
  ]) {
    const stops = assertAllStopMarkersRendered(src);
    assert.ok(
      stops.some((s) => s.placeholderMarker !== undefined),
      `Expected placeholder stop for ${src}`
    );
  }

  // VM-06: trailing / consecutive \middle| never emit zero-marker dangling stops
  for (const src of [
    "\\left(a\\middle|\\right)",
    "\\left(a\\middle|\\middle|b\\right)",
    "\\left(\\middle|a\\right)",
    "\\left(\\middle|\\right)",
    "a \\middle| b",
  ]) {
    const stops = assertAllStopMarkersRendered(src);
    for (const stop of stops) {
      assert.ok(
        stop.leftMarkers.length > 0 || stop.rightMarker !== undefined || stop.placeholderMarker !== undefined,
        `${src}: stop at ${stop.offset} must have at least one marker`
      );
    }
  }

  // VM-12: CRLF inside \text{} is coalesced into a single space stop (never splits \r and \n)
  const crlfStops = assertAllStopMarkersRendered("\\text{a\r\nb}");
  assert.equal(
    crlfStops.some((s) => s.offset === 8),
    false,
    `Must not emit caret stop between \\r and \\n: ${JSON.stringify(crlfStops.map((s) => s.offset))}`
  );
  assert.deepEqual(
    crlfStops.map((s) => s.offset),
    [0, 6, 7, 9, 10, 11]
  );
});

test("[PLAN 115 / BUG-79] \\tag/\\tag* emit no ghost stops in math mode and stay atomic inside \\text{}", () => {
  for (const src of ["x = 1 \\tag{1}", "x = 1 \\tag*{*}"]) {
    const stops = assertAllStopMarkersRendered(src);
    assert.equal(stops[stops.length - 1].offset, src.length);
    assert.equal(
      stops.some((s) => s.offset > src.indexOf("\\tag") && s.offset < src.length),
      false,
      `Must not emit interior stops inside ${src}`
    );
  }

  const textTagStops = assertAllStopMarkersRendered("\\text{\\tag{1}}");
  assert.deepEqual(
    textTagStops.map((s) => s.offset),
    [0, 6, 13, 14]
  );
});

test("[PLAN 101] CaretStop equivalence ranges resolve trailing/leading whitespace, invisible modifiers, and comments without left-bias", () => {
  const assertStopMatches = (
    src: string,
    relPos: number,
    expected: { offset?: number; hasLeft?: boolean; isPlaceholder?: boolean; rightMarker?: string }
  ): void => {
    const stops = collectCaretStops(buildMathTree(src));
    const idx = findCaretStopIndex(stops, relPos);
    const stop = stops[idx];
    assert.ok(stop, `${JSON.stringify(src)}@${relPos}: expected valid stop`);
    if (expected.offset !== undefined) {
      assert.equal(stop.offset, expected.offset, `${JSON.stringify(src)}@${relPos}: wrong stop offset`);
    }
    if (expected.hasLeft !== undefined) {
      assert.equal(
        stop.leftMarkers.length > 0,
        expected.hasLeft,
        `${JSON.stringify(src)}@${relPos}: leftMarkers=${JSON.stringify(stop.leftMarkers)}`
      );
    }
    if (expected.isPlaceholder !== undefined) {
      assert.equal(
        stop.placeholderMarker !== undefined,
        expected.isPlaceholder,
        `${JSON.stringify(src)}@${relPos}: placeholderMarker=${stop.placeholderMarker}`
      );
    }
    if (expected.rightMarker !== undefined) {
      assert.equal(stop.rightMarker, expected.rightMarker, `${JSON.stringify(src)}@${relPos}: wrong rightMarker`);
    }
  };

  // Block & inline cases / align / multi-whitespace cases
  assertStopMatches("\\begin{cases}\nc\n\\end{cases}", "\\begin{cases}\nc".length, { offset: 15, hasLeft: true });
  assertStopMatches("\\begin{cases}\nabc\n\\end{cases}", "\\begin{cases}\nabc".length, { offset: 17, hasLeft: true });
  assertStopMatches("\\begin{cases}\n\n\\end{cases}", "\\begin{cases}\n".length, { offset: 14, isPlaceholder: true });
  assertStopMatches("\\begin{cases} c \\end{cases}", "\\begin{cases} c".length, { offset: 16, hasLeft: true });
  assertStopMatches("\\begin{cases}\nc  \n\\end{cases}", "\\begin{cases}\nc".length, { offset: 17, hasLeft: true });
  assertStopMatches("\\begin{align}\n&12345678\n\\end{align}", "\\begin{align}\n&12345678".length, {
    offset: 23,
    hasLeft: true,
  });

  // Matrix grid, limit, spaced delimiters, and selection-replace trailing space
  assertStopMatches("\\begin{bmatrix}\n   &  \\\\\n   & \n\\end{bmatrix}", "\\begin{bmatrix}\n  ".length, {
    offset: 19,
    isPlaceholder: true,
  });
  assertStopMatches("\\begin{bmatrix}\n  c &  \\\\\n   & \n\\end{bmatrix}", "\\begin{bmatrix}\n  c".length, {
    offset: 20,
    hasLeft: true,
  });
  assertStopMatches("\\lim\\limits_{x \\to }", "\\lim\\limits_{x".length, { offset: 15, hasLeft: true });
  assertStopMatches("\\langle x \\rangle", "\\langle x".length, { offset: 10, hasLeft: true });
  assertStopMatches("a + y", 1, { offset: 2, hasLeft: true });

  // Leading whitespace inside brackets/slots never escapes outward
  assertStopMatches("(  )", 1, { offset: 3, isPlaceholder: true });
  assertStopMatches("\\frac{a}{   }", "\\frac{a}{".length, { offset: 12, isPlaceholder: true });

  // Root trailing extra whitespace/newline, invisible modifiers, and comments
  assertStopMatches("\na\n\n", 2, { offset: 3, hasLeft: true });
  assertStopMatches("\na \n", 2, { offset: 3, hasLeft: true });
  assertStopMatches("\\sum\\limits_{i}^{n}", 4, { offset: 11, hasLeft: true });
  assertStopMatches("a % c\n b", 7, { offset: 2, hasLeft: true });
  assertStopMatches("\\text{a\\color{red}b}", 7, { offset: 18, hasLeft: true });
});

test("PLAN 118 / BUG-18: isPosInTextOrRawSlot detects unclosed \\text{, \\href{, and \\textcolor[RGB]{ scopes", () => {
  assert.equal(isPosInTextOrRawSlot(buildMathTree("\\text{a"), 7), true);
  assert.equal(isPosInTextOrRawSlot(buildMathTree("\\href{http://x"), 14), true);
  assert.equal(isPosInTextOrRawSlot(buildMathTree("\\textcolor[RGB]{1,0"), 19), true);
  assert.equal(isPosInTextOrRawSlot(buildMathTree("\\frac{a"), 7), false);
});
