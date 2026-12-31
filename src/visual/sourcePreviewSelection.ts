import { MathTree } from "../parser/types";
import { CaretStop } from "./caretModel";
import { resolveObjectSelectionAtOffset, resolveVisualSelectAll } from "./selectionCommands";
import {
  ContainerInfo,
  getFormulaSelectableSpan,
  resolveContainerSpan,
  SelectableUnit,
} from "./selectionModel";
import { resolveSourcePreviewCaret } from "./sourcePreviewModel";

export interface SourcePreviewSelectionSpan {
  readonly anchor: number;
  readonly head: number;
  readonly from: number;
  readonly to: number;
}

function trimMathSpanEnd(
  container: ContainerInfo,
  from: number,
  lastUnit: SelectableUnit
): number {
  if (container.textMode) return lastUnit.to;
  const lastObj = lastUnit.objects[lastUnit.objects.length - 1];
  return lastObj && lastObj.coreTo >= from && lastObj.coreTo < lastUnit.to
    ? lastObj.coreTo
    : lastUnit.to;
}

/**
 * Resolves a structurally balanced LaTeX selection between two source-relative offsets
 * inside `tree`, trimming trailing math-mode whitespace/newlines after the final selected
 * object (while preserving spaces inside `\text{...}` slots) so native CM6 copy, delete,
 * and overwrite edits stay clean in source mode.
 */
export function resolveSourcePreviewSelection(
  tree: MathTree,
  rawAnchor: number,
  rawHead: number
): SourcePreviewSelectionSpan | null {
  const len = tree.source.length;
  const a = Math.max(0, Math.min(len, rawAnchor));
  const h = Math.max(0, Math.min(len, rawHead));
  if (a === h) return null;

  const resolved = resolveContainerSpan(tree, a, h);
  if (!resolved) return null;

  const from = resolved.container.units[resolved.firstIdx].from;
  const to = trimMathSpanEnd(
    resolved.container,
    from,
    resolved.container.units[resolved.lastIdx]
  );
  if (to <= from) return null;

  return {
    anchor: resolved.forward ? from : to,
    head: resolved.forward ? to : from,
    from,
    to,
  };
}

/**
 * Resolves Shift+Click selection extension from a raw source-mode anchor offset to a
 * hit visual caret stop offset, first aligning the anchor to its visual caret stop so
 * cursors sitting inside trailing whitespace or tokens extend cleanly without off-by-one drift.
 */
export function resolveSourcePreviewShiftSelection(
  tree: MathTree,
  stops: readonly CaretStop[],
  rawAnchor: number,
  hitOffset: number
): SourcePreviewSelectionSpan | null {
  const len = tree.source.length;
  const clampedHit = Math.max(0, Math.min(len, hitOffset));
  const clampedAnchor = Math.max(0, Math.min(len, rawAnchor));
  const alignedAnchor =
    resolveSourcePreviewCaret(tree, stops, clampedAnchor, "dim-boundary")?.stop.offset ??
    clampedAnchor;
  if (alignedAnchor === clampedHit) return null;
  return resolveSourcePreviewSelection(tree, alignedAnchor, clampedHit);
}

/**
 * Resolves double-click object selection inside a source preview with math trailing-space trim.
 */
export function resolveSourcePreviewObjectSelection(
  tree: MathTree,
  relPos: number
): SourcePreviewSelectionSpan | null {
  const clamped = Math.max(0, Math.min(tree.source.length, relPos));
  const raw = resolveObjectSelectionAtOffset(tree, clamped);
  if (!raw) return null;
  return resolveSourcePreviewSelection(tree, raw.from, raw.to);
}

/**
 * Resolves triple-click progressive selection (cell -> slot -> full formula) inside a
 * source preview, clamping at the full formula instead of expanding to the entire document.
 */
export function resolveSourcePreviewSelectAll(
  tree: MathTree,
  selFrom: number,
  selTo: number
): SourcePreviewSelectionSpan | null {
  const len = tree.source.length;
  const lo = Math.max(0, Math.min(len, Math.min(selFrom, selTo)));
  const hi = Math.max(0, Math.min(len, Math.max(selFrom, selTo)));

  let decision = resolveVisualSelectAll(tree, lo, hi);
  if (decision.kind === "range") {
    const trimmed = resolveSourcePreviewSelection(tree, decision.from, decision.to);
    if (trimmed && (trimmed.from !== lo || trimmed.to !== hi)) {
      return trimmed;
    }
    if (decision.from !== lo || decision.to !== hi) {
      decision = resolveVisualSelectAll(tree, decision.from, decision.to);
      if (decision.kind === "range") {
        return resolveSourcePreviewSelection(tree, decision.from, decision.to);
      }
    }
  }

  const full = getFormulaSelectableSpan(tree);
  return full ? resolveSourcePreviewSelection(tree, full.from, full.to) : null;
}
