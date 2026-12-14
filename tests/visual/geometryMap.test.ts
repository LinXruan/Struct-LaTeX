import assert from "node:assert/strict";
import test from "node:test";
import {
  computeCaretRect,
  findVerticalCaretStop,
  hitTestCaretStop,
  MeasuredGeometry,
  RelativeRect,
} from "../../src/editor/visual/geometryMap";
import {
  computeActionPillPosition,
  computeHandleLayerOffset,
  computeSelectionOverlay,
  resolveNonOverlappingRowRects,
} from "../../src/editor/visual/selectionGeometry";
import { buildMathTree } from "../../src/parser/builder";
import { CaretStop, collectCaretStops } from "../../src/visual/caretModel";
import { collectSelectedVisualRuns } from "../../src/visual/selectionOps";

function mkRect(
  left: number,
  top: number,
  width: number,
  height: number,
  fontPx: number
): RelativeRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    fontPx,
  };
}

test("caret height and width scale down proportionally in level-1 and level-2 subscripts/fractions", () => {
  const baseFontPx = 16;
  const geom: MeasuredGeometry = {
    baseFontPx,
    contentRect: mkRect(0, 0, 80, 24, baseFontPx),
    rects: new Map([
      // Main-line host `x`
      ["mjx-sl-id-1", mkRect(0, 4, 10, 8, 16)],
      // Level-1 subscript `1` (70.7% of 16px = 11.3px)
      ["mjx-sl-sc-2", mkRect(10, 10, 12, 10, 11.3)],
      ["mjx-sl-id-3", mkRect(10, 11, 6, 7.5, 11.3)],
      // Level-2 nested subscript `a` (50% of 16px = 8px)
      ["mjx-sl-id-4", mkRect(16, 14, 5, 4.5, 8)],
      // Empty subscript placeholder `x_{}`
      ["mjx-sl-ph-2-0", mkRect(10, 11, 7, 8, 11.3)],
    ]),
  };

  // Main-line before `x`
  const mainStop: CaretStop = { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-1" };
  const mainRect = computeCaretRect(mainStop, geom);
  assert.equal(mainRect.height, 16);
  assert.equal(mainRect.width, 1.5);

  // Inside level-1 subscript `x_{1|}`
  const sub1Stop: CaretStop = { offset: 4, slotKey: "2:0", leftMarkers: ["mjx-sl-id-3"] };
  const sub1Rect = computeCaretRect(sub1Stop, geom);
  assert.equal(sub1Rect.height, 11.3);
  assert.equal(sub1Rect.width, 1.2);

  // Inside level-2 subscript `x_{a_{1|}}`
  const sub2Stop: CaretStop = { offset: 8, slotKey: "3:0", leftMarkers: ["mjx-sl-id-4"] };
  const sub2Rect = computeCaretRect(sub2Stop, geom);
  assert.equal(sub2Rect.height, 8);
  assert.equal(sub2Rect.width, 1.2);

  // Empty subscript placeholder `x_{|}`
  const emptySubStop: CaretStop = {
    offset: 3,
    slotKey: "2:0",
    leftMarkers: [],
    placeholderMarker: "mjx-sl-ph-2-0",
  };
  const emptySubRect = computeCaretRect(emptySubStop, geom);
  assert.equal(emptySubRect.height, 11.3);
  assert.equal(emptySubRect.width, 1.2);

  // Outside `x_{1}|` restores full main-line caret height & width via hostMarker
  const afterClusterStop: CaretStop = {
    offset: 5,
    slotKey: "root",
    leftMarkers: ["mjx-sl-id-1", "mjx-sl-sc-2"],
    hostMarker: "mjx-sl-id-1",
  };
  const afterClusterRect = computeCaretRect(afterClusterStop, geom);
  assert.equal(afterClusterRect.height, 16);
  assert.equal(afterClusterRect.width, 1.5);
  assert.equal(afterClusterRect.left, 22);
});

test("tall structures still stretch caret while short operators do not over-adopt giant neighbors", () => {
  const baseFontPx = 16;
  const geom: MeasuredGeometry = {
    baseFontPx,
    contentRect: mkRect(0, 0, 120, 48, baseFontPx),
    rects: new Map([
      ["mjx-sl-id-1", mkRect(0, 21, 10, 4, 16)], // `=`
      ["mjx-sl-id-2", mkRect(16, 4, 40, 40, 16)], // tall matrix / fraction
      ["mjx-sl-id-3", mkRect(24, 8, 8, 7, 11.3)], // inline fraction numerator `a`
    ]),
  };

  // Between `=` and giant matrix: stays normal 16px height
  const eqStop: CaretStop = {
    offset: 2,
    slotKey: "root",
    leftMarkers: ["mjx-sl-id-1"],
    rightMarker: "mjx-sl-id-2",
  };
  const eqRect = computeCaretRect(eqStop, geom);
  assert.equal(eqRect.height, 16);
  assert.equal(eqRect.width, 1.5);

  // Immediately after tall matrix: stretches to 40px
  const afterMatrixStop: CaretStop = {
    offset: 20,
    slotKey: "root",
    leftMarkers: ["mjx-sl-id-2"],
  };
  const afterMatrixRect = computeCaretRect(afterMatrixStop, geom);
  assert.equal(afterMatrixRect.height, 40);
  assert.equal(afterMatrixRect.width, 1.5);

  // Inside inline fraction numerator: shrinks to 11.3px
  const fracNumStop: CaretStop = {
    offset: 8,
    slotKey: "2:0",
    leftMarkers: ["mjx-sl-id-3"],
  };
  const fracNumRect = computeCaretRect(fracNumStop, geom);
  assert.equal(fracNumRect.height, 11.3);
  assert.equal(fracNumRect.width, 1.2);
});

test("computeSelectionOverlay builds per-row highlight rects, handle anchors, and prime fallback", () => {
  const baseFontPx = 16;
  const geom: MeasuredGeometry = {
    baseFontPx,
    contentRect: mkRect(0, 0, 120, 48, baseFontPx),
    rects: new Map([
      ["mjx-sl-id-1", mkRect(10, 4, 10, 12, 16)], // row 1 `a`
      ["mjx-sl-id-2", mkRect(26, 9, 10, 3, 16)], // row 1 `=` (short operator)
      ["mjx-sl-id-3", mkRect(10, 28, 12, 12, 16)], // row 2 `b`
    ]),
  };
  const stops: CaretStop[] = [
    { offset: 0, slotKey: "root-c0", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
    { offset: 2, slotKey: "root-c0", leftMarkers: ["mjx-sl-id-1"], rightMarker: "mjx-sl-id-2" },
    { offset: 4, slotKey: "root-c0", leftMarkers: ["mjx-sl-id-2"] },
    { offset: 7, slotKey: "root-c1", leftMarkers: [], rightMarker: "mjx-sl-id-3" },
    { offset: 8, slotKey: "root-c1", leftMarkers: ["mjx-sl-id-3"] },
  ];

  const multiLine = computeSelectionOverlay(
    [
      { startOffset: 0, endOffset: 4, markers: ["mjx-sl-id-1", "mjx-sl-id-2"] },
      { startOffset: 7, endOffset: 8, markers: ["mjx-sl-id-3"] },
    ],
    stops,
    0,
    8,
    geom
  );
  assert.ok(multiLine);
  assert.equal(multiLine.rects.length, 2);
  assert.equal(multiLine.rects[0].height, 16); // meets local fontPx floor
  assert.ok(multiLine.rects[1].top > multiLine.rects[0].top);
  assert.equal(multiLine.startAnchor.x, multiLine.rects[0].left);
  assert.equal(multiLine.startAnchor.y, multiLine.rects[0].top + multiLine.rects[0].height);
  assert.equal(multiLine.endAnchor.x, multiLine.rects[1].left + multiLine.rects[1].width);
  assert.equal(multiLine.endAnchor.y, multiLine.rects[1].top + multiLine.rects[1].height);

  // Marker-less run fallback (e.g. bare prime or separator)
  const fallback = computeSelectionOverlay(
    [{ startOffset: 2, endOffset: 4, markers: [] }],
    stops,
    2,
    4,
    geom
  );
  assert.ok(fallback);
  assert.equal(fallback.rects.length, 1);
  assert.ok(fallback.rects[0].width >= 6);
});

test("resolveNonOverlappingRowRects eliminates vertical double-alpha overlap seams", () => {
  const clamped = resolveNonOverlappingRowRects([
    { left: 0, top: 0, width: 100, height: 22 },
    { left: 0, top: 18, width: 100, height: 22 },
    { left: 0, top: 38, width: 100, height: 20 },
  ]);
  assert.equal(clamped.length, 3);
  assert.equal(clamped[0].top + clamped[0].height, clamped[1].top);
  assert.equal(clamped[1].top + clamped[1].height, clamped[2].top);
});

test("computeActionPillPosition prefers above, flips below near top edge, and clamps horizontally", () => {
  const above = computeActionPillPosition(
    { left: 100, right: 200, top: 120, bottom: 150 },
    160,
    38,
    390,
    844
  );
  assert.equal(above.placement, "above");
  assert.equal(above.left, 70);
  assert.equal(above.top, 72);

  // Near top edge -> flips below anchor clearing enlarged handles (`belowGap = 30`)
  const below = computeActionPillPosition(
    { left: 5, right: 30, top: 10, bottom: 32 },
    180,
    32,
    390,
    844
  );
  assert.equal(below.placement, "below");
  assert.equal(below.left, 8);
  assert.equal(below.top, 62);

  // Near right edge -> clamps within viewport
  const rightClamped = computeActionPillPosition(
    { left: 360, right: 385, top: 200, bottom: 224 },
    180,
    38,
    390,
    844
  );
  assert.equal(rightClamped.left, 202);
});

test("computeHandleLayerOffset maps root coordinates into scrollDOM content space", () => {
  const off = computeHandleLayerOffset(
    { left: 32, top: 170 },
    { left: 10, top: 50, clientLeft: 2, clientTop: 1, scrollLeft: 15, scrollTop: 300 }
  );
  assert.deepEqual(off, { x: 35, y: 419 });

  // Vertical scroll invariance: rootRect.top decreases by delta while scrollTop increases by delta
  const scrolled = computeHandleLayerOffset(
    { left: 32, top: 70 },
    { left: 10, top: 50, clientLeft: 2, clientTop: 1, scrollLeft: 15, scrollTop: 400 }
  );
  assert.deepEqual(scrolled, off);
});

test("soft-wrapped inline selection splits cleanly across visual lines with negative Line-2 X offsets and preserves \\sum limits as one row", () => {
  // Simulate `(a+b+c)` starting mid-line at viewport x=220 (origin) and wrapping `+c)` to viewport x=20 (relX=-200)
  const tree = buildMathTree("(a+b+c)");
  const stops = collectCaretStops(tree);
  const runs = collectSelectedVisualRuns(tree, 0, tree.source.length);
  assert.equal(runs.length, 1);

  const geom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(-200, 0, 260, 42, 16),
    rects: new Map([
      // Line 1 (relative to first-line origin at viewport x=220, y=100)
      ["mjx-sl-do-1", mkRect(0, 0, 6, 16, 16)], // `(`
      ["mjx-sl-id-2", mkRect(7, 2, 10, 14, 16)], // `a`
      ["mjx-sl-id-3", mkRect(20, 4, 10, 10, 16)], // `+`
      ["mjx-sl-id-4", mkRect(33, 2, 10, 14, 16)], // `b`
      // Line 2 wrapped back to left margin (viewport x=20 => relLeft = -200, y=126 => relTop = 26)
      ["mjx-sl-id-5", mkRect(-200, 28, 10, 10, 16)], // `+`
      ["mjx-sl-id-6", mkRect(-187, 26, 10, 14, 16)], // `c`
      ["mjx-sl-dc-1", mkRect(-176, 26, 6, 16, 16)], // `)`
    ]),
  };

  const overlay = computeSelectionOverlay(runs, stops, 0, tree.source.length, geom);
  assert.ok(overlay);
  assert.equal(overlay.rects.length, 2);
  // Line 1 spans `(`..`b`
  assert.equal(overlay.rects[0].left, -1);
  assert.equal(overlay.rects[0].left + overlay.rects[0].width, 44);
  // Line 2 spans `+`..`)`
  assert.equal(overlay.rects[1].left, -201);
  assert.equal(overlay.rects[1].left + overlay.rects[1].width, -169);
  // Teardrop handles sit at Line-1 start and Line-2 end
  assert.equal(overlay.startAnchor.x, overlay.rects[0].left);
  assert.equal(overlay.endAnchor.x, overlay.rects[1].left + overlay.rects[1].width);

  // Hit-testing Line 2 using first-line origin (220, 100) hits stop after `)` accurately
  const originRect = { left: 220, top: 100, right: 220, bottom: 100, width: 0, height: 0 } as DOMRect;
  const hitIdx = hitTestCaretStop(stops, geom, originRect, 50, 134);
  assert.equal(stops[hitIdx].offset, tree.source.length);

  // Display `\sum_{i=1}^{n} x` must NEVER split its stacked `_{i=1}` under-limit into a false 2nd row
  const sumTree = buildMathTree("\\sum_{i=1}^{n} x");
  const sumStops = collectCaretStops(sumTree);
  const sumRuns = collectSelectedVisualRuns(sumTree, 0, sumTree.source.length);
  const sumGeom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(0, 0, 60, 48, 16),
    rects: new Map([
      ["mjx-sl-id-1", mkRect(4, 14, 20, 20, 16)], // `\sum`
      ["mjx-sl-sc-2", mkRect(2, 36, 24, 10, 11)], // `_{i=1}` directly below `\sum`
      ["mjx-sl-sc-6", mkRect(10, 0, 8, 10, 11)], // `^{n}` directly above `\sum`
      ["mjx-sl-id-8", mkRect(30, 16, 10, 14, 16)], // `x`
    ]),
  };
  const sumOverlay = computeSelectionOverlay(sumRuns, sumStops, 0, sumTree.source.length, sumGeom);
  assert.ok(sumOverlay);
  assert.equal(sumOverlay.rects.length, 1);
});

test("places f'|(x) caret strictly after prime with host height, hits Line-2 start on wrap, and supports small-font vertical steps", () => {
  // 1. `f'(x)` distinct caret positions before and after `'`
  const primeStops = collectCaretStops(buildMathTree("f'(x)"));
  const primeGeom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(0, 0, 44, 18, 16),
    rects: new Map([
      ["mjx-sl-id-1", mkRect(0, 0, 10, 18, 16)], // `f`
      ["mjx-sl-id-2", mkRect(11, -2, 4, 8, 11)], // `'`
      ["mjx-sl-do-3", mkRect(16, 0, 6, 18, 16)], // `(`
      ["mjx-sl-id-4", mkRect(22, 4, 10, 12, 16)], // `x`
      ["mjx-sl-dc-3", mkRect(32, 0, 6, 18, 16)], // `)`
    ]),
  };
  const beforePrimeRect = computeCaretRect(primeStops.find((s) => s.offset === 1)!, primeGeom);
  const afterPrimeRect = computeCaretRect(primeStops.find((s) => s.offset === 2)!, primeGeom);
  assert.ok(beforePrimeRect.left <= 11, "f|'(x) should sit before prime");
  assert.ok(afterPrimeRect.left >= 15, "f'|(x) should sit strictly after prime");
  assert.equal(afterPrimeRect.height, 18);

  // 2. Clicking the left edge of Line 2's first symbol in soft-wrapped inline math hits the break stop
  const wrapTree = buildMathTree("a+b+c");
  const wrapStops = collectCaretStops(wrapTree);
  const wrapGeom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(-100, 0, 140, 42, 16),
    rects: new Map([
      ["mjx-sl-id-1", mkRect(0, 0, 10, 16, 16)], // `a` (Line 1)
      ["mjx-sl-id-2", mkRect(12, 2, 10, 12, 16)], // `+` (Line 1)
      ["mjx-sl-id-3", mkRect(-100, 26, 12, 16, 16)], // `b` (Line 2)
      ["mjx-sl-id-4", mkRect(-86, 28, 10, 12, 16)], // `+` (Line 2)
      ["mjx-sl-id-5", mkRect(-74, 26, 10, 16, 16)], // `c` (Line 2)
    ]),
  };
  const originRect = { left: 120, top: 100, right: 120, bottom: 100, width: 0, height: 0 } as DOMRect;
  // Click left edge of `b` on Line 2 (viewport x = 21 => relX = -99, viewport y = 134 => relY = 34)
  const line2StartHit = hitTestCaretStop(wrapStops, wrapGeom, originRect, 21, 134);
  assert.equal(wrapStops[line2StartHit].offset, 2); // `a+|b+c` (before `b`, NOT after `b`)

  // 3. Small-font nested superscript (`signedDy ≈ -3.8px`) still navigates up via scaled threshold
  const smallStops: CaretStop[] = [
    { offset: 0, slotKey: "1:0", leftMarkers: [], rightMarker: "mjx-sl-id-1" },
    { offset: 1, slotKey: "1:0", leftMarkers: ["mjx-sl-id-1"], rightMarker: "mjx-sl-sc-2" },
    { offset: 3, slotKey: "2:0", leftMarkers: [], rightMarker: "mjx-sl-id-3" },
  ];
  const smallGeom: MeasuredGeometry = {
    baseFontPx: 14,
    contentRect: mkRect(0, 0, 30, 16, 14),
    rects: new Map([
      ["mjx-sl-id-1", mkRect(0, 6, 8, 10, 10)], // `x` inside fraction numerator (midY = 11)
      ["mjx-sl-sc-2", mkRect(8, 3, 6, 8, 7)],
      ["mjx-sl-id-3", mkRect(8, 3.2, 6, 8, 7)], // `2` superscript (midY = 7.2, dy = -3.8px)
    ]),
  };
  assert.equal(findVerticalCaretStop(smallStops, 0, smallGeom, -1), 2);
});
