import type { EditorView } from "@codemirror/view";
import type { CaretStop } from "../../visual/caretModel";
import type { MathRegion } from "../mathRegion";
import { clearTabstopsEffect, hasActiveTabstops } from "../tabstopField";
import { hitTestCaretStop } from "./caretGeometry";
import type { MeasuredGeometry } from "./geometryMap";
import type { VisualMathRuntime } from "./visualMathRuntime";
import type { PendingClickCoords } from "./visualMathWidget";

export type PendingClickDisposition = "defer" | "discard" | "consume";
export type PendingClickConsumeOutcome = "resolved" | "deferred" | "fallback";

const PENDING_CLICK_MAX_AGE_MS = 5000;

/**
 * Decides whether a pending click-to-enter handoff should wait for geometry (`"defer"`),
 * be dropped as stale or scoped to another formula (`"discard"`), or be consumed (`"consume"`).
 */
export function resolvePendingClickDisposition(
  pending: Pick<PendingClickCoords, "at" | "pointerDown" | "regionBlockFrom">,
  now: number,
  regionBlockFrom: number,
  hasGeom: boolean
): PendingClickDisposition {
  if (!hasGeom) return "defer";
  if (pending.regionBlockFrom !== undefined && pending.regionBlockFrom !== regionBlockFrom) {
    return "discard";
  }
  if (!pending.pointerDown && now - pending.at > PENDING_CLICK_MAX_AGE_MS) {
    return "discard";
  }
  return "consume";
}

/**
 * Single-source predicate returning true when `pending` is an active, unexpired click
 * scoped to `regionBlockFrom` waiting to be resolved into a caret position.
 */
export function isPendingClickActiveForRegion(
  pending: Pick<PendingClickCoords, "at" | "pointerDown" | "regionBlockFrom"> | null,
  now: number,
  regionBlockFrom: number
): boolean {
  if (!pending) return false;
  return resolvePendingClickDisposition(pending, now, regionBlockFrom, true) === "consume";
}

export interface PendingClickConsumerHost {
  view: EditorView;
  runtime: Pick<VisualMathRuntime, "getPendingClick" | "clearPendingClick" | "bridgeConfig">;
  region: MathRegion;
  stops: readonly CaretStop[];
  caretStopIdx: number;
  geom: MeasuredGeometry | null;
  getOriginRect: () => DOMRect;
  positionCaret: () => void;
  revealTouchCaretHandle: () => void;
  startMouseDrag: (
    anchorRel: number,
    downX: number,
    downY: number,
    dragX?: number,
    dragY?: number
  ) => void;
}

/**
 * Resolves and consumes a deferred click-to-enter coordinate once widget geometry is ready,
 * placing the caret at the hit stop before handing off to mobile handles or mouse drag.
 */
export function consumePendingVisualClick(
  host: PendingClickConsumerHost
): PendingClickConsumeOutcome {
  const pending = host.runtime.getPendingClick(host.view);
  if (!pending) return "fallback";

  const disposition = resolvePendingClickDisposition(
    pending,
    Date.now(),
    host.region.blockFrom,
    host.geom !== null
  );
  if (disposition === "defer") return "deferred";
  host.runtime.clearPendingClick(host.view);
  if (disposition === "discard" || !host.geom) return "fallback";

  const idx = hitTestCaretStop(
    host.stops,
    host.geom,
    host.getOriginRect(),
    pending.clientX,
    pending.clientY
  );
  if (idx < 0) return "fallback";

  const stop = host.stops[idx];
  const hasTabstops = hasActiveTabstops(host.view.state);
  if (idx !== host.caretStopIdx) {
    host.view.dispatch({
      selection: { anchor: host.region.contentFrom + stop.offset },
      ...(hasTabstops ? { effects: clearTabstopsEffect.of(null) } : {}),
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  } else {
    if (hasTabstops) {
      host.view.dispatch({
        effects: clearTabstopsEffect.of(null),
        userEvent: "select.pointer",
      });
    }
    host.positionCaret();
  }

  if (host.runtime.bridgeConfig.isMobile) {
    host.revealTouchCaretHandle();
  } else if (pending.pointerDown) {
    host.startMouseDrag(
      stop.offset,
      pending.clientX,
      pending.clientY,
      pending.dragClientX,
      pending.dragClientY
    );
  }
  return "resolved";
}
