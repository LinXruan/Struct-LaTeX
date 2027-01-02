import assert from "node:assert/strict";
import test from "node:test";
import {
  computeCaretRect,
  findVerticalCaretStop,
  hitTestCaretStop,
  resolveCaretRects,
} from "../../src/editor/visual/caretGeometry";
import {
  MeasuredGeometry,
  measureVisualGeometry,
  RelativeRect,
  translateMeasuredGeometry,
} from "../../src/editor/visual/geometryMap";
import {
  computeActionPillPosition,
  computeHandleLayerOffset,
  computeInlineFrameRects,
  computeSelectionOverlay,
  isPointInSelectionOverlay,
  resolveNonOverlappingRowRects,
} from "../../src/editor/visual/selectionGeometry";
import {
  isPendingClickActiveForRegion,
  resolvePendingClickDisposition,
} from "../../src/editor/visual/visualPendingClick";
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

test("computeInlineFrameRects adapts to tall inline matrices, splits soft-wrapped lines cleanly, and handles empty/short fallback", () => {
  // 1. Single-line `A = pmatrix`: wraps full 75px matrix height in ONE rounded frame
  const matrixGeom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(0, -28, 140, 75, 16),
    rects: new Map(),
    atomicBoxes: [
      mkRect(0, 2, 12, 16, 16), // `A`
      mkRect(16, 6, 10, 8, 16), // `=`
      mkRect(30, -28, 110, 75, 16), // 3x3 `pmatrix` mjx-mrow
    ],
  };
  const matrixFrames = computeInlineFrameRects(matrixGeom);
  assert.equal(matrixFrames.length, 1);
  assert.equal(matrixFrames[0].left, -3);
  assert.equal(matrixFrames[0].top, -30);
  assert.equal(matrixFrames[0].width, 146);
  assert.equal(matrixFrames[0].height, 79);

  // 2. Multi-line soft-wrapped inline math where tall Line 2 slightly touches Line 1 vertically
  const wrappedGeom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(-80, 0, 200, 90, 16),
    rects: new Map(),
    atomicBoxes: [
      mkRect(0, 0, 50, 24, 16), // Line 1: `a + b` (bottom = 24)
      mkRect(54, 4, 66, 18, 16), // Line 1: `+ c =`
      mkRect(-80, 22, 110, 68, 16), // Line 2: tall matrix (top = 22, touches Line 1 by 2px!)
    ],
  };
  const wrappedFrames = computeInlineFrameRects(wrappedGeom);
  assert.equal(wrappedFrames.length, 2);
  // Line 1 stays compact around its 24px content; Line 2 wraps the full tall matrix
  assert.ok(wrappedFrames[0].height < 35);
  assert.ok(wrappedFrames[1].height > 60);
  // Adjacent frames maintain >= 2px separation so 1px outer box-shadows never collide
  assert.ok(wrappedFrames[1].top - (wrappedFrames[0].top + wrappedFrames[0].height) >= 1.99);

  // 3. Short symbol `$-$` enforces readable baseFontPx height; empty `atomicBoxes` falls back to contentRect
  const minusGeom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(0, 7, 10, 2, 16),
    rects: new Map(),
  };
  const minusFrames = computeInlineFrameRects(minusGeom);
  assert.equal(minusFrames.length, 1);
  assert.equal(minusFrames[0].height, 20); // 16 minH + 2*2 padY
  assert.equal(minusFrames[0].width, 16); // 10 + 2*3 padX
});

test("measureVisualGeometry collects atomic MathJax boxes across breakable containers while skipping breaks", () => {
  type FakeNode = {
    tagName: string;
    attrs: Record<string, string>;
    children: FakeNode[];
    classList: string[];
    rect: DOMRect;
    hasAttribute: (name: string) => boolean;
    getBoundingClientRect: () => DOMRect;
  };
  const mkDomRect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect;
  const mkEl = (
    tagName: string,
    rect: DOMRect,
    children: FakeNode[] = [],
    attrs: Record<string, string> = {}
  ): FakeNode => ({
    tagName,
    attrs,
    children,
    classList: [],
    rect,
    hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attrs, name),
    getBoundingClientRect: () => rect,
  });

  // Simulates `<mjx-container><mjx-math breakable><mjx-mstyle inline-breaks><mjx-mi/><mjx-break/><mjx-mrow (matrix)/></mjx-mstyle><mjx-assistive-mml/></mjx-math></mjx-container>`
  const mi = mkEl("MJX-MI", mkDomRect(100, 50, 12, 16));
  const brk = mkEl("MJX-BREAK", mkDomRect(112, 50, 4, 16));
  const matrixRow = mkEl("MJX-MROW", mkDomRect(120, 20, 90, 76), [
    mkEl("MJX-MN", mkDomRect(130, 25, 10, 14)),
    mkEl("MJX-MN", mkDomRect(130, 75, 10, 14)),
  ]);
  const mstyle = mkEl("MJX-MSTYLE", mkDomRect(100, 20, 110, 76), [mi, brk, matrixRow], {
    "inline-breaks": "true",
  });
  const assistive = mkEl("MJX-ASSISTIVE-MML", mkDomRect(100, 50, 1, 1));
  const math = mkEl("MJX-MATH", mkDomRect(100, 20, 110, 76), [mstyle, assistive], {
    breakable: "true",
  });
  const container = mkEl("MJX-CONTAINER", mkDomRect(100, 20, 110, 76), [math]);

  const originEl = {
    getBoundingClientRect: () => mkDomRect(100, 50, 0, 0),
  } as unknown as HTMLElement;
  const rootEl = {
    ownerDocument: { defaultView: null },
    getBoundingClientRect: () => mkDomRect(100, 20, 110, 76),
  } as unknown as HTMLElement;
  const mathHost = {
    querySelector: (sel: string) => (sel === "mjx-container" ? container : null),
    querySelectorAll: () => [],
    getBoundingClientRect: () => mkDomRect(100, 20, 110, 76),
  } as unknown as HTMLElement;

  const measured = measureVisualGeometry(rootEl, mathHost, originEl);
  assert.ok(measured.atomicBoxes);
  // Only `mi` and outer `matrixRow` (NOT `mjx-break`, NOT `mjx-assistive-mml`, NOT inner matrix cells)
  assert.equal(measured.atomicBoxes.length, 2);
  assert.equal(measured.atomicBoxes[0].width, 12);
  assert.equal(measured.atomicBoxes[1].height, 76);
  assert.equal(measured.atomicBoxes[1].top, -30);
});

test("findVerticalCaretStop navigates across fraction rows without jumping to outer tall wrappers or same-band operators", () => {
  // Real MathJax display geometry measured in Obsidian for `y = \frac{a+b}{c+d}`
  const stops: CaretStop[] = [
    { offset: 0, slotKey: "root", leftMarkers: [], rightMarker: "mjx-sl-id-y" },
    { offset: 2, slotKey: "root", leftMarkers: ["mjx-sl-id-eq"], rightMarker: "mjx-sl-id-frac" },
    { offset: 9, slotKey: "frac:0", leftMarkers: ["mjx-sl-id-a"], rightMarker: "mjx-sl-id-plus1" },
    { offset: 11, slotKey: "frac:0", leftMarkers: ["mjx-sl-id-b"] },
    { offset: 13, slotKey: "frac:1", leftMarkers: [], rightMarker: "mjx-sl-id-c" },
    { offset: 14, slotKey: "frac:1", leftMarkers: ["mjx-sl-id-c"], rightMarker: "mjx-sl-id-plus2" },
    { offset: 16, slotKey: "frac:1", leftMarkers: ["mjx-sl-id-d"] },
    { offset: 17, slotKey: "root", leftMarkers: ["mjx-sl-id-frac"] },
  ];
  const geom: MeasuredGeometry = {
    baseFontPx: 23,
    contentRect: mkRect(0, 23, 120, 50, 23),
    rects: new Map([
      ["mjx-sl-id-y", mkRect(0, 36, 12, 23, 23)],
      ["mjx-sl-id-eq", mkRect(18, 40, 16, 15, 23)],
      ["mjx-sl-id-frac", mkRect(42, 23, 60, 49.4, 23)], // outer wrapper spans both rows
      ["mjx-sl-id-a", mkRect(47, 28.8, 12, 10.4, 23)],
      ["mjx-sl-id-plus1", mkRect(64, 25.5, 18, 15.3, 23)],
      ["mjx-sl-id-b", mkRect(87, 23, 10, 16.2, 23)],
      ["mjx-sl-id-c", mkRect(47, 60.3, 10, 10.4, 23)],
      ["mjx-sl-id-plus2", mkRect(62, 57.1, 18, 15.3, 23)],
      ["mjx-sl-id-d", mkRect(85, 54.6, 12, 16.2, 23)],
    ]),
  };

  // Down from numerator (`a|+b`) must land in denominator (`c|+d`), NOT outer `\frac` or `=`
  assert.equal(findVerticalCaretStop(stops, 2, geom, 1), 5);
  // Down from right edge of numerator (`a+b|`) must land at right edge of denominator (`c+d|`)
  assert.equal(findVerticalCaretStop(stops, 3, geom, 1), 6);
  // Up from denominator (`c|+d`) must return to numerator (`a|+b`), NOT outer `\frac` or `=`
  assert.equal(findVerticalCaretStop(stops, 5, geom, -1), 2);
});

test("soft-wrap break shares one caret model between computeCaretRect and hitTestCaretStop while preserving \\sum under-limits", () => {
  // 1. Soft-wrapped inline break: `a+` on Line 1, `b+c` on Line 2
  const wrapTree = buildMathTree("a+b+c");
  const wrapStops = collectCaretStops(wrapTree);
  const wrapGeom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(-100, 0, 140, 42, 16),
    rects: new Map([
      ["mjx-sl-id-1", mkRect(0, 0, 10, 16, 16)], // `a` (Line 1)
      ["mjx-sl-id-2", mkRect(12, 2, 10, 12, 16)], // `+` (Line 1, right = 22)
      ["mjx-sl-id-3", mkRect(-100, 26, 12, 16, 16)], // `b` (Line 2, left = -100, top = 26)
      ["mjx-sl-id-4", mkRect(-86, 28, 10, 12, 16)], // `+` (Line 2)
      ["mjx-sl-id-5", mkRect(-74, 26, 12, 16, 16)], // `c` (Line 2)
    ]),
  };
  const originRect = { left: 120, top: 100, right: 120, bottom: 100, width: 0, height: 0 } as DOMRect;

  // Clicking Line-2 start hits the break stop (`a+|b+c`) AND computeCaretRect renders on Line-2 start
  const line2StartHit = hitTestCaretStop(wrapStops, wrapGeom, originRect, 21, 134);
  assert.equal(wrapStops[line2StartHit].offset, 2);
  const breakRect = computeCaretRect(wrapStops[line2StartHit], wrapGeom);
  assert.equal(breakRect.left, -100);
  assert.equal(breakRect.top, 26);
  assert.equal(breakRect.height, 16);

  // Clicking past Line-1 end still hits the same break stop via its secondary Line-1 trailing rect
  const line1EndHit = hitTestCaretStop(wrapStops, wrapGeom, originRect, 170, 108);
  assert.equal(wrapStops[line1EndHit].offset, 2);

  // Vertical navigation sees the break stop on Line 2 (ArrowUp moves back onto Line 1)
  const upIdx = findVerticalCaretStop(wrapStops, line2StartHit, wrapGeom, -1);
  assert.notEqual(upIdx, null);
  assert.ok(computeCaretRect(wrapStops[upIdx!], wrapGeom).top < breakRect.top);

  // 2. Display `\sum_{i=1}` under-limit (`mjx-sl-sc-*`) must NEVER be misclassified as a soft wrap
  const sumStop: CaretStop = {
    offset: 4,
    slotKey: "root",
    leftMarkers: ["mjx-sl-id-1"],
    hostMarker: "mjx-sl-id-1",
    rightMarker: "mjx-sl-sc-2",
  };
  const sumGeom: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(0, 0, 40, 48, 16),
    rects: new Map([
      ["mjx-sl-id-1", mkRect(4, 10, 20, 20, 16)], // `\sum` (right = 24, bottom = 30)
      ["mjx-sl-sc-2", mkRect(2, 34, 24, 10, 11)], // `_{i=1}` directly underneath (left = 2 < 23, top = 34 > 28)
    ]),
  };
  const sumResolved = resolveCaretRects(sumStop, sumGeom);
  assert.equal(sumResolved.secondary, undefined);
  assert.equal(sumResolved.primary.left, 24);
  assert.equal(sumResolved.primary.top, 10);
});

test("resolvePendingClickDisposition defers without geometry, discards stale/mismatched regions, and allows cold-start & active drags", () => {
  assert.equal(
    resolvePendingClickDisposition({ at: 1000, regionBlockFrom: 10, pointerDown: false }, 9000, 99, false),
    "defer"
  );
  assert.equal(
    resolvePendingClickDisposition({ at: 1000, regionBlockFrom: 10, pointerDown: false }, 1200, 25, true),
    "discard"
  );
  // Cold-start MathJax > 400ms (e.g. 2500ms) still consumes cleanly
  assert.equal(
    resolvePendingClickDisposition({ at: 1000, regionBlockFrom: 10, pointerDown: false }, 3500, 10, true),
    "consume"
  );
  // Released click older than 5000ms is discarded
  assert.equal(
    resolvePendingClickDisposition({ at: 1000, regionBlockFrom: 10, pointerDown: false }, 6001, 10, true),
    "discard"
  );
  // Held mouse button never expires while pointerDown is true
  assert.equal(
    resolvePendingClickDisposition({ at: 1000, regionBlockFrom: 10, pointerDown: true }, 9000, 10, true),
    "consume"
  );
  // Legacy pending click without regionBlockFrom still consumes within window
  assert.equal(
    resolvePendingClickDisposition({ at: 1000, pointerDown: false }, 4500, 10, true),
    "consume"
  );

  // Single-source active-click predicate
  assert.equal(isPendingClickActiveForRegion(null, 2000, 10), false);
  assert.equal(
    isPendingClickActiveForRegion({ at: 1000, regionBlockFrom: 10, pointerDown: false }, 2000, 10),
    true
  );
  assert.equal(
    isPendingClickActiveForRegion({ at: 1000, regionBlockFrom: 10, pointerDown: false }, 2000, 25),
    false
  );
  assert.equal(
    isPendingClickActiveForRegion({ at: 1000, regionBlockFrom: 10, pointerDown: false }, 6001, 10),
    false
  );
  assert.equal(
    isPendingClickActiveForRegion({ at: 1000, regionBlockFrom: 10, pointerDown: true }, 9000, 10),
    true
  );
});

test("translateMeasuredGeometry shifts coordinates in pure arithmetic and measureVisualGeometry skips atomicBoxes when disabled", () => {
  const original: MeasuredGeometry = {
    baseFontPx: 16,
    contentRect: mkRect(10, 20, 100, 30, 16),
    rects: new Map([["mjx-sl-id-1", mkRect(15, 22, 12, 16, 16)]]),
    atomicBoxes: [mkRect(15, 22, 12, 16, 16)],
  };

  assert.equal(translateMeasuredGeometry(original, 0, 0), original);

  const shifted = translateMeasuredGeometry(original, -30, 5);
  assert.notEqual(shifted, original);
  assert.equal(shifted.contentRect.left, -20);
  assert.equal(shifted.contentRect.right, 80);
  assert.equal(shifted.contentRect.top, 25);
  assert.equal(shifted.contentRect.bottom, 55);
  assert.equal(shifted.rects.get("mjx-sl-id-1")?.left, -15);
  assert.equal(shifted.rects.get("mjx-sl-id-1")?.right, -3);
  assert.equal(shifted.rects.get("mjx-sl-id-1")?.top, 27);
  assert.equal(shifted.atomicBoxes?.[0].left, -15);
  assert.equal(shifted.atomicBoxes?.[0].top, 27);
  // Original geometry remains immutable
  assert.equal(original.contentRect.left, 10);
  assert.equal(original.rects.get("mjx-sl-id-1")?.left, 15);

  const mkDomRect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect;
  let atomicRectCalls = 0;
  const mi = {
    tagName: "MJX-MI",
    children: [],
    classList: [],
    hasAttribute: () => false,
    getBoundingClientRect: () => {
      atomicRectCalls++;
      return mkDomRect(10, 10, 12, 16);
    },
  };
  const container = {
    tagName: "MJX-CONTAINER",
    children: [mi],
    classList: [],
    hasAttribute: () => false,
    getBoundingClientRect: () => mkDomRect(0, 0, 100, 20),
  };
  const rootEl = {
    ownerDocument: { defaultView: null },
    getBoundingClientRect: () => mkDomRect(0, 0, 100, 20),
  } as unknown as HTMLElement;
  const mathHost = {
    querySelector: (sel: string) => (sel === "mjx-container" ? container : null),
    querySelectorAll: () => [],
    getBoundingClientRect: () => mkDomRect(0, 0, 100, 20),
  } as unknown as HTMLElement;

  const blockGeom = measureVisualGeometry(rootEl, mathHost, rootEl, { includeAtomicBoxes: false });
  assert.equal(blockGeom.atomicBoxes, undefined);
  assert.equal(atomicRectCalls, 0);
});

test("isPointInSelectionOverlay distinguishes points inside row rects vs outside/unselected wrapped gaps", () => {
  const origin = { left: 100, top: 50 };
  const overlay = {
    rects: [
      { left: 60, top: 0, width: 40, height: 16 }, // Line 1 right segment: viewport x=160..200, y=50..66
      { left: 0, top: 26, width: 40, height: 16 }, // Line 2 left segment: viewport x=100..140, y=76..92
    ],
    startAnchor: { x: 60, y: 16 },
    endAnchor: { x: 40, y: 42 },
    bounds: { left: 0, top: 0, width: 100, height: 42 },
  };

  assert.equal(isPointInSelectionOverlay(null, origin, 170, 58), false);
  assert.equal(isPointInSelectionOverlay(overlay, origin, 175, 58), true);
  // Within default 2px slop
  assert.equal(isPointInSelectionOverlay(overlay, origin, 158, 58), true);
  // Outside slop on Line 1 left (inside union bounds, but NOT inside any selected row rect!)
  assert.equal(isPointInSelectionOverlay(overlay, origin, 120, 58), false);
  // Inside Line 2 selected rect
  assert.equal(isPointInSelectionOverlay(overlay, origin, 120, 84), true);
  // Outside Line 2 right
  assert.equal(isPointInSelectionOverlay(overlay, origin, 175, 84), false);
});

test("[PLAN 115 / BUG-80] measureVisualGeometry memoizes parent fontSize across pure mjx-sl-* siblings while respecting style/custom classes", () => {
  const mkDomRect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect;

  const styleReads = new Map<unknown, number>();
  const fontByEl = new Map<unknown, string>();

  const parentRow = { tagName: "MJX-MROW" };
  const scriptParent = { tagName: "MJX-SCRIPT" };
  fontByEl.set(parentRow, "16px");
  fontByEl.set(scriptParent, "11.3px");

  const mkToken = (
    id: number,
    parentElement: unknown,
    classes: string[],
    styleAttr: string | null = null,
    ownFont?: string
  ) => {
    const el = {
      tagName: "MJX-MROW",
      parentElement,
      classList: classes,
      getAttribute: (name: string) => (name === "style" ? styleAttr : null),
      getBoundingClientRect: () => mkDomRect(id * 10, 0, 8, 12),
    };
    if (ownFont) fontByEl.set(el, ownFont);
    return el;
  };

  // 6 sibling pure `mjx-sl-*` nodes sharing `parentRow`, 3 sharing `scriptParent`,
  // 1 with inline `style`, and 1 with a non-`mjx-sl-*` class
  const styledEl = mkToken(10, parentRow, ["mjx-sl-o", "mjx-sl-id-10"], "font-size: 20px", "20px");
  const customClsEl = mkToken(11, parentRow, ["mjx-sl-o", "mjx-sl-id-11", "mjx-user-big"], null, "24px");
  const nodes = [
    mkToken(1, parentRow, ["mjx-sl-o", "mjx-sl-id-1"]),
    mkToken(2, parentRow, ["mjx-sl-o", "mjx-sl-id-2"]),
    mkToken(3, parentRow, ["mjx-sl-o", "mjx-sl-id-3"]),
    mkToken(4, parentRow, ["mjx-sl-o", "mjx-sl-id-4"]),
    mkToken(5, parentRow, ["mjx-sl-o", "mjx-sl-id-5"]),
    mkToken(6, parentRow, ["mjx-sl-o", "mjx-sl-id-6"]),
    mkToken(7, scriptParent, ["mjx-sl-o", "mjx-sl-id-7"]),
    mkToken(8, scriptParent, ["mjx-sl-o", "mjx-sl-id-8"]),
    mkToken(9, scriptParent, ["mjx-sl-o", "mjx-sl-id-9"]),
    styledEl,
    customClsEl,
  ];

  const container = {
    tagName: "MJX-CONTAINER",
    children: [],
    classList: [],
    hasAttribute: () => false,
    getBoundingClientRect: () => mkDomRect(0, 0, 200, 24),
  };
  const win = {
    getComputedStyle: (el: unknown) => {
      styleReads.set(el, (styleReads.get(el) ?? 0) + 1);
      return { fontSize: fontByEl.get(el) ?? "16px", display: "block" };
    },
  };
  const rootEl = {
    ownerDocument: { defaultView: win },
    offsetWidth: 200,
    offsetHeight: 24,
    getBoundingClientRect: () => mkDomRect(0, 0, 200, 24),
  } as unknown as HTMLElement;
  const mathHost = {
    querySelector: (sel: string) => (sel === "mjx-container" ? container : null),
    querySelectorAll: () => nodes,
    getBoundingClientRect: () => mkDomRect(0, 0, 200, 24),
  } as unknown as HTMLElement;

  const geom = measureVisualGeometry(rootEl, mathHost, rootEl, { includeAtomicBoxes: false });
  assert.equal(geom.rects.get("mjx-sl-id-1")?.fontPx, 16);
  assert.equal(geom.rects.get("mjx-sl-id-6")?.fontPx, 16);
  assert.equal(geom.rects.get("mjx-sl-id-7")?.fontPx, 11.3);
  assert.equal(geom.rects.get("mjx-sl-id-9")?.fontPx, 11.3);
  assert.equal(geom.rects.get("mjx-sl-id-10")?.fontPx, 20);
  assert.equal(geom.rects.get("mjx-sl-id-11")?.fontPx, 24);

  // Each shared parent was computed ONCE; none of the pure `mjx-sl-*` tokens were read individually
  assert.equal(styleReads.get(parentRow), 1);
  assert.equal(styleReads.get(scriptParent), 1);
  assert.equal(styleReads.get(nodes[0]), undefined);
  assert.equal(styleReads.get(nodes[5]), undefined);
  assert.equal(styleReads.get(nodes[6]), undefined);
  assert.equal(styleReads.get(styledEl), 1);
  assert.equal(styleReads.get(customClsEl), 1);
});
