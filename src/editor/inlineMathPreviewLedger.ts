export interface AboveScrollCompensationResult {
  scrollDelta: number;
  nextApplied: number;
}

export interface InlinePreviewScrollHost {
  getScrollTop(): number;
  /** Writes `scrollTop` and returns the browser-clamped post-write `scrollTop`. */
  setScrollTop(nextScrollTop: number): number;
  setReserveCssPx(px: number | null): void;
  requestEditorMeasure(): void;
}

export interface StrutApplySample {
  readonly occupyLine: boolean;
  readonly position: "above" | "below";
  /** Pocket clearance in editor local CSS px (tooltip height + gap + trailing margin). */
  readonly pocketCssPx: number;
  /** Actual CSS margin-top/margin-bottom written to `--struct-latex-inline-preview-reserve`. */
  readonly strutMarginCssPx: number;
  /** Formula start top relative to host scroller top, in editor local CSS px. */
  readonly startRelTopCss: number | null;
  /** Un-strutted half-leading in editor local CSS px (`max(0, (lineHeight - anchorHeight) / 2)`). */
  readonly halfLeadingCss: number;
  /** Host scroller `scrollTop` at measurement time. */
  readonly scrollTop: number;
}

export interface StrutApplyOutcome {
  readonly shouldReveal: boolean;
  readonly needsReposition: boolean;
}

interface PendingAboveVerification {
  readonly targetRelTopCss: number;
  readonly scrollTopAfter: number;
  readonly requiredTopRoomCss: number;
}

const MANUAL_SCROLL_TOLERANCE_PX = 4;
const SHIFT_EPSILON_PX = 0.5;

/**
 * Computes safe scrollTop compensation from a vertical shift `actualShiftPx` of the edited
 * line in `"above"` line-occupancy mode, keeping the line visually pinned when viewport room
 * permits without ever pushing the preview pocket above the viewport top.
 */
export function computeAboveScrollCompensation(
  actualShiftPx: number,
  requiredTopRoomPx: number,
  roomAboveBeforeShift: number,
  appliedCompensation: number,
  currentScrollTop: number
): AboveScrollCompensationResult {
  if (actualShiftPx > SHIFT_EPSILON_PX) {
    const maxSafeScroll = Math.max(0, roomAboveBeforeShift + actualShiftPx - requiredTopRoomPx);
    const scrollDelta = Math.min(actualShiftPx, maxSafeScroll);
    return { scrollDelta, nextApplied: appliedCompensation + scrollDelta };
  }
  if (actualShiftPx < -SHIFT_EPSILON_PX) {
    const revert = Math.min(appliedCompensation, -actualShiftPx, Math.max(0, currentScrollTop));
    return { scrollDelta: -revert, nextApplied: appliedCompensation - revert };
  }
  return { scrollDelta: 0, nextApplied: appliedCompensation };
}

/**
 * Conserved strut & `"above"` scrollTop compensation ledger:
 * 1. Records only browser-clamped actual scroll deltas (`after - before`), preventing
 *    overshoot when shrinking or exiting near the bottom of a document.
 * 2. Applies grow-before-scroll on strut expansion (same-frame compensation so bottom-of-viewport
 *    lines never get pushed past `visible.bottom`) and scroll-before-shrink on contraction/exit.
 * 3. Rebases cleanly on manual user scroll and conserves total scroll across formula switches
 *    and offscreen suspension.
 */
export class InlinePreviewScrollLedger {
  private appliedReservePx = 0;
  private appliedPocketPx = 0;
  private appliedAboveCompPx = 0;
  private lastCompensatedScrollTop: number | null = null;
  private pendingVerification: PendingAboveVerification | null = null;

  constructor(private readonly host: InlinePreviewScrollHost) {}

  getAppliedReservePx(): number {
    return this.appliedReservePx;
  }

  getAppliedAboveCompensationPx(): number {
    return this.appliedAboveCompPx;
  }

  applyMeasurement(sample: StrutApplySample): StrutApplyOutcome {
    if (!sample.occupyLine) {
      this.clear(false);
      return { shouldReveal: true, needsReposition: false };
    }

    this.rebaseIfManuallyScrolled(sample.scrollTop);

    // Frame 2 residual verification for `"above"` mode after same-frame compensation.
    if (this.pendingVerification && sample.position === "above") {
      const check = this.pendingVerification;
      this.pendingVerification = null;
      if (
        sample.startRelTopCss !== null &&
        Math.abs(sample.scrollTop - check.scrollTopAfter) <= MANUAL_SCROLL_TOLERANCE_PX
      ) {
        const residual = sample.startRelTopCss - check.targetRelTopCss;
        if (Math.abs(residual) > SHIFT_EPSILON_PX) {
          const comp = computeAboveScrollCompensation(
            residual,
            check.requiredTopRoomCss,
            sample.startRelTopCss - residual,
            this.appliedAboveCompPx,
            sample.scrollTop
          );
          if (Math.abs(comp.scrollDelta) > SHIFT_EPSILON_PX) {
            const actual = this.applyScrollDelta(comp.scrollDelta);
            if (Math.abs(actual) > SHIFT_EPSILON_PX) {
              return { shouldReveal: false, needsReposition: true };
            }
          }
        }
      }
    }

    if (sample.strutMarginCssPx === this.appliedReservePx) {
      return { shouldReveal: true, needsReposition: false };
    }

    const prevReserve = this.appliedReservePx;
    const prevPocket = this.appliedPocketPx;
    const nextReserve = sample.strutMarginCssPx;
    const nextPocket = sample.pocketCssPx;

    if (sample.position === "below") {
      this.appliedReservePx = nextReserve;
      this.appliedPocketPx = nextPocket;
      this.host.setReserveCssPx(nextReserve > 0 ? nextReserve : null);
      return { shouldReveal: true, needsReposition: true };
    }

    // `"above"` line-occupancy mode.
    if (nextReserve > prevReserve) {
      // Grow-before-scroll: expand strut first so browser allows scrollTop increase at doc bottom.
      this.appliedReservePx = nextReserve;
      this.appliedPocketPx = nextPocket;
      this.host.setReserveCssPx(nextReserve);

      if (sample.startRelTopCss !== null) {
        const predictedShift =
          prevReserve === 0
            ? Math.max(0, nextPocket - sample.halfLeadingCss)
            : nextPocket - prevPocket;
        const comp = computeAboveScrollCompensation(
          predictedShift,
          nextPocket,
          sample.startRelTopCss,
          this.appliedAboveCompPx,
          sample.scrollTop
        );
        if (Math.abs(comp.scrollDelta) > SHIFT_EPSILON_PX) {
          this.applyScrollDelta(comp.scrollDelta);
        }
        const scrollTopAfter = this.host.getScrollTop();
        this.pendingVerification = {
          targetRelTopCss: Math.max(sample.startRelTopCss, nextPocket),
          scrollTopAfter,
          requiredTopRoomCss: nextPocket,
        };
      }
      return { shouldReveal: prevReserve > 0, needsReposition: true };
    }

    // Shrinking `"above"` strut: scroll-before-shrink avoids double-clamp at document bottom.
    if (sample.startRelTopCss !== null && this.appliedAboveCompPx > 0) {
      const shrinkShift = nextPocket - prevPocket; // negative
      const comp = computeAboveScrollCompensation(
        shrinkShift,
        nextPocket,
        sample.startRelTopCss,
        this.appliedAboveCompPx,
        sample.scrollTop
      );
      if (Math.abs(comp.scrollDelta) > SHIFT_EPSILON_PX) {
        this.applyScrollDelta(comp.scrollDelta);
      }
    }
    this.appliedReservePx = nextReserve;
    this.appliedPocketPx = nextPocket;
    this.host.setReserveCssPx(nextReserve > 0 ? nextReserve : null);
    if (sample.startRelTopCss !== null && nextReserve > 0) {
      this.pendingVerification = {
        targetRelTopCss: Math.max(sample.startRelTopCss, nextPocket),
        scrollTopAfter: this.host.getScrollTop(),
        requiredTopRoomCss: nextPocket,
      };
    } else {
      this.pendingVerification = null;
    }
    return { shouldReveal: true, needsReposition: true };
  }

  /** Conserved cleanup when switching from Formula A to Formula B on a reused TooltipView. */
  resetForFormulaSwitch(): void {
    this.clear(true);
  }

  /** Suspends active strut when the anchor line scrolls out of the visible viewport. */
  suspendOffscreen(): void {
    if (this.appliedReservePx === 0 && this.appliedAboveCompPx === 0) return;
    this.clear(true);
  }

  /** Reverts borrowed scrollTop (scroll-before-shrink) and removes the strut CSS variable. */
  clear(revertAboveScroll: boolean): void {
    const hadReserve = this.appliedReservePx > 0;
    if (
      revertAboveScroll &&
      this.appliedAboveCompPx > 0 &&
      this.lastCompensatedScrollTop !== null
    ) {
      const curTop = this.host.getScrollTop();
      if (Math.abs(curTop - this.lastCompensatedScrollTop) <= MANUAL_SCROLL_TOLERANCE_PX) {
        this.applyScrollDelta(-this.appliedAboveCompPx);
      }
    }
    this.appliedReservePx = 0;
    this.appliedPocketPx = 0;
    this.appliedAboveCompPx = 0;
    this.lastCompensatedScrollTop = null;
    this.pendingVerification = null;
    if (hadReserve) {
      this.host.setReserveCssPx(null);
      this.host.requestEditorMeasure();
    }
  }

  private rebaseIfManuallyScrolled(measuredScrollTop: number): void {
    if (
      this.lastCompensatedScrollTop !== null &&
      Math.abs(measuredScrollTop - this.lastCompensatedScrollTop) > MANUAL_SCROLL_TOLERANCE_PX
    ) {
      this.appliedAboveCompPx = 0;
      this.lastCompensatedScrollTop = null;
      this.pendingVerification = null;
    }
  }

  private applyScrollDelta(delta: number): number {
    const before = this.host.getScrollTop();
    const target = Math.max(0, before + delta);
    const after = this.host.setScrollTop(target);
    const actualDelta = after - before;
    this.appliedAboveCompPx = Math.max(0, this.appliedAboveCompPx + actualDelta);
    this.lastCompensatedScrollTop = after;
    return actualDelta;
  }
}
