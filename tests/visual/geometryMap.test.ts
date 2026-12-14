import assert from "node:assert/strict";
import test from "node:test";
import { computeCaretRect, MeasuredGeometry, RelativeRect } from "../../src/editor/visual/geometryMap";
import {
  computeActionPillPosition,
  computeHandleLayerOffset,
  computeSelectionOverlay,
  resolveNonOverlappingRowRects,
} from "../../src/editor/visual/selectionGeometry";
import { CaretStop } from "../../src/visual/caretModel";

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
