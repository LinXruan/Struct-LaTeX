import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeAboveScrollCompensation,
  InlinePreviewScrollHost,
  InlinePreviewScrollLedger,
} from "../../src/editor/inlineMathPreviewLedger";

function makeMockScrollHost(
  initialScrollTop: number,
  initialMaxScrollTop: number,
  reserveGrowthFn: (reservePx: number) => number = (r) => r
) {
  let scrollTop = initialScrollTop;
  let reservePx = 0;
  let measureCount = 0;
  const ops: string[] = [];

  const host: InlinePreviewScrollHost = {
    getScrollTop: () => scrollTop,
    setScrollTop: (next) => {
      const currentMax = initialMaxScrollTop + reserveGrowthFn(reservePx);
      const clamped = Math.max(0, Math.min(currentMax, next));
      ops.push(`scroll:${scrollTop}->${clamped}(req:${next})`);
      scrollTop = clamped;
      return scrollTop;
    },
    setReserveCssPx: (px) => {
      const next = px ?? 0;
      ops.push(`reserve:${reservePx}->${next}`);
      reservePx = next;
      // Browser auto-clamps scrollTop whenever scrollHeight shrinks below current scrollTop
      const currentMax = initialMaxScrollTop + reserveGrowthFn(reservePx);
      if (scrollTop > currentMax) {
        scrollTop = Math.max(0, currentMax);
      }
    },
    requestEditorMeasure: () => {
      measureCount++;
    },
  };

  return {
    host,
    ops,
    getScrollTop: () => scrollTop,
    setManualScrollTop: (next: number) => {
      scrollTop = next;
    },
    getReservePx: () => reservePx,
    getMeasureCount: () => measureCount,
  };
}

describe("PLAN 117 — InlinePreviewScrollLedger (BUG-05, BUG-06, BUG-07)", () => {
  it("BUG-05: compensates above strut in the same frame (grow-before-scroll) and suspends when scrolled offscreen", () => {
    const mock = makeMockScrollHost(500, 1000);
    const ledger = new InlinePreviewScrollLedger(mock.host);

    // Line sits near bottom of viewport (`startRelTopCss = 560`), pocket = 48px, halfLeading = 4px
    const outcome = ledger.applyMeasurement({
      occupyLine: true,
      position: "above",
      pocketCssPx: 48,
      strutMarginCssPx: 68,
      startRelTopCss: 560,
      halfLeadingCss: 4,
      scrollTop: mock.getScrollTop(),
    });

    assert.equal(outcome.needsReposition, true);
    assert.equal(mock.getReservePx(), 68);
    // Grow-before-scroll order verified: reserve set BEFORE scrollTop increased in the same frame
    assert.equal(mock.ops[0], "reserve:0->68");
    assert.equal(mock.ops[1], "scroll:500->544(req:544)");
    assert.equal(mock.getScrollTop(), 544);
    assert.equal(ledger.getAppliedAboveCompensationPx(), 44);

    // Frame 2 confirms line stayed pinned (residual = 0) -> reveals tooltip cleanly
    const frame2 = ledger.applyMeasurement({
      occupyLine: true,
      position: "above",
      pocketCssPx: 48,
      strutMarginCssPx: 68,
      startRelTopCss: 560,
      halfLeadingCss: 4,
      scrollTop: mock.getScrollTop(),
    });
    assert.deepEqual(frame2, { shouldReveal: true, needsReposition: false });

    // Scrolling formula offscreen suspends reserve without reverting user's manual scroll
    mock.setManualScrollTop(50);
    ledger.suspendOffscreen();
    assert.equal(mock.getReservePx(), 0);
    assert.equal(ledger.getAppliedAboveCompensationPx(), 0);
    assert.equal(mock.getScrollTop(), 50);
    assert.ok(mock.getMeasureCount() >= 1);
  });

  it("BUG-06: conserves scrollTop across tall->short and equal-height formula switches with zero leak on exit", () => {
    const mock = makeMockScrollHost(400, 1200);
    const ledger = new InlinePreviewScrollLedger(mock.host);

    // Formula A (tall: pocket = 80, halfLeading = 4 -> borrowed = 76)
    ledger.applyMeasurement({
      occupyLine: true,
      position: "above",
      pocketCssPx: 80,
      strutMarginCssPx: 100,
      startRelTopCss: 300,
      halfLeadingCss: 4,
      scrollTop: mock.getScrollTop(),
    });
    assert.equal(mock.getScrollTop(), 476);
    assert.equal(ledger.getAppliedAboveCompensationPx(), 76);

    // Switch to Formula B -> conserved reset reverts A's borrowed 76px and clears reserve first
    ledger.resetForFormulaSwitch();
    assert.equal(mock.getScrollTop(), 400);
    assert.equal(mock.getReservePx(), 0);
    assert.equal(ledger.getAppliedAboveCompensationPx(), 0);

    // Formula B (short: pocket = 34, halfLeading = 4 -> borrowed = 30)
    ledger.applyMeasurement({
      occupyLine: true,
      position: "above",
      pocketCssPx: 34,
      strutMarginCssPx: 54,
      startRelTopCss: 220,
      halfLeadingCss: 4,
      scrollTop: mock.getScrollTop(),
    });
    assert.equal(mock.getScrollTop(), 430);

    // Exit Formula B -> exact restoration back to 400 with zero scrollTop leak
    ledger.clear(true);
    assert.equal(mock.getScrollTop(), 400);
    assert.equal(mock.getReservePx(), 0);
    assert.equal(ledger.getAppliedAboveCompensationPx(), 0);
  });

  it("BUG-07: records actual browser-clamped scrollTop near document bottom and prevents upward overshoot", () => {
    // Document bottom (`scrollTop = 500`, `maxScrollTop = 500`): bottom padding absorbs 58px so
    // `reservePx = 68` only adds +10px of real scroll headroom (`max = 510`), not the full +44px!
    const mock = makeMockScrollHost(500, 500, (r) => Math.max(0, r - 58));
    const ledger = new InlinePreviewScrollLedger(mock.host);

    ledger.applyMeasurement({
      occupyLine: true,
      position: "above",
      pocketCssPx: 48,
      strutMarginCssPx: 68,
      startRelTopCss: 500,
      halfLeadingCss: 4,
      scrollTop: mock.getScrollTop(),
    });

    // Browser clamped 544 -> 510; ledger MUST record actual +10, NOT unclamped +44
    assert.equal(mock.getScrollTop(), 510);
    assert.equal(ledger.getAppliedAboveCompensationPx(), 10);

    // Shrinking formula inside doc bottom reverts at most actual 10px (scroll-before-shrink!)
    mock.ops.length = 0;
    ledger.applyMeasurement({
      occupyLine: true,
      position: "above",
      pocketCssPx: 28,
      strutMarginCssPx: 48,
      startRelTopCss: 500,
      halfLeadingCss: 4,
      scrollTop: mock.getScrollTop(),
    });
    assert.equal(mock.ops[0], "scroll:510->500(req:500)");
    assert.equal(mock.ops[1], "reserve:68->48");
    assert.equal(mock.getScrollTop(), 500);
    assert.equal(ledger.getAppliedAboveCompensationPx(), 0);

    // Exiting formula does NOT overshoot above 500
    ledger.clear(true);
    assert.equal(mock.getScrollTop(), 500);
    assert.equal(mock.getReservePx(), 0);
  });

  it("rebases cleanly after manual user scroll and handles pure compensation math edge cases", () => {
    const mock = makeMockScrollHost(300, 1000);
    const ledger = new InlinePreviewScrollLedger(mock.host);

    ledger.applyMeasurement({
      occupyLine: true,
      position: "above",
      pocketCssPx: 44,
      strutMarginCssPx: 64,
      startRelTopCss: 200,
      halfLeadingCss: 4,
      scrollTop: mock.getScrollTop(),
    });
    assert.equal(mock.getScrollTop(), 340);

    // User manually scrolls to 600 -> clearing or shrinking does NOT jump back
    mock.setManualScrollTop(600);
    ledger.clear(true);
    assert.equal(mock.getScrollTop(), 600);
    assert.equal(mock.getReservePx(), 0);

    // Direct pure math sanity check
    assert.deepEqual(computeAboveScrollCompensation(0.2, 44, 200, 10, 500), {
      scrollDelta: 0,
      nextApplied: 10,
    });
  });
});
