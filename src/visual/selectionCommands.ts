import { MathTree } from "../parser/types";
import { CaretStop, findCaretStopIndex } from "./caretModel";
import {
  ContainerInfo,
  expandStartToHost,
  SelectableUnit,
  VisualSelectionModel,
  VisualSelectionRange,
} from "./selectionModel";

export type VisualSelectAllDecision =
  | { kind: "range"; from: number; to: number }
  | { kind: "document" };

function getUnitBoundaries(units: readonly SelectableUnit[]): number[] {
  if (units.length === 0) return [];
  const out = [units[0].from];
  for (const u of units) out.push(u.to);
  return out;
}

function findNearestBoundaryIdx(boundaries: readonly number[], offset: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < boundaries.length; i++) {
    const dist = Math.abs(boundaries[i] - offset);
    if (dist === 0) return i;
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

function findEnclosingCellSpan(
  container: ContainerInfo,
  selFrom: number,
  selTo: number
): { from: number; to: number } | null {
  if (!container.units.some((u) => u.isSeparator)) return null;

  let cellStart = -1;
  let cellEnd = -1;
  const matchesPartialCell = (): boolean =>
    cellStart !== -1 &&
    selFrom >= cellStart &&
    selTo <= cellEnd &&
    (selFrom > cellStart || selTo < cellEnd);

  for (const u of container.units) {
    if (u.isSeparator) {
      if (matchesPartialCell()) return { from: cellStart, to: cellEnd };
      cellStart = -1;
      cellEnd = -1;
      continue;
    }
    if (cellStart === -1) cellStart = u.from;
    cellEnd = u.to;
  }

  return matchesPartialCell() ? { from: cellStart, to: cellEnd } : null;
}

function isDigitUnit(unit: SelectableUnit): boolean {
  const first = unit.objects[0];
  return first?.kind === "atom" && /^[0-9]$/.test(first.text);
}

function isTextWordChar(source: string, unit: SelectableUnit): boolean {
  if (unit.spaceOffset !== undefined || unit.bracket) return false;
  return /[a-zA-Z0-9_\u4e00-\u9fff]/.test(source.slice(unit.from, unit.to));
}

/**
 * Steps a keyboard selection (`Shift+ArrowLeft` / `Shift+ArrowRight`) by one sibling unit,
 * jumping over nested brackets as single units and lifting up to the parent bracket at slot edges.
 * Stays inside the formula at the root boundaries (returns `null`).
 */
export function stepStructuralSelection(
  tree: MathTree,
  anchor: number,
  head: number,
  dir: -1 | 1
): { anchor: number; head: number; lifted?: boolean } | null {
  const model = new VisualSelectionModel(tree);
  const resolved = anchor === head ? null : model.resolveContainerSpan(anchor, head);
  const container = resolved
    ? resolved.container
    : model.findContainerPath(head).slice(-1)[0].container;

  const boundaries = getUnitBoundaries(container.units);
  if (boundaries.length > 0) {
    let nextIdx = findNearestBoundaryIdx(boundaries, head) + dir;
    while (nextIdx >= 0 && nextIdx < boundaries.length) {
      const nextHead = boundaries[nextIdx];
      if (nextHead === anchor) return { anchor, head: anchor };
      const next = model.resolveStructuralSelection(anchor, nextHead);
      if (!next) return { anchor, head: anchor };
      if (next.anchor !== anchor || next.head !== head) {
        return { anchor: next.anchor, head: next.head };
      }
      nextIdx += dir;
    }
  }

  if (container.parentBracket) {
    const pb = container.parentBracket;
    const lifted = model.resolveStructuralSelection(
      dir === 1 ? pb.coreFrom : pb.to,
      dir === 1 ? pb.to : pb.coreFrom
    );
    if (lifted) return { anchor: lifted.anchor, head: lifted.head, lifted: true };
    return dir === 1
      ? { anchor: pb.coreFrom, head: pb.to, lifted: true }
      : { anchor: pb.to, head: pb.coreFrom, lifted: true };
  }

  return null;
}

/**
 * Computes `Shift+Home` / `Shift+End` selection: extends to active slot/cell edge first,
 * then to the entire formula edge while preserving structural validity.
 */
export function resolveShiftHomeEnd(
  tree: MathTree,
  stops: readonly CaretStop[],
  anchor: number,
  head: number,
  isEnd: boolean
): { anchor: number; head: number } | null {
  if (stops.length === 0) return null;
  const curIdx = findCaretStopIndex(stops, head);
  if (curIdx < 0) return null;

  const slotKey = stops[curIdx].slotKey;
  let slotEdgeIdx = curIdx;
  if (isEnd) {
    for (let i = curIdx; i < stops.length; i++) {
      if (stops[i].slotKey === slotKey) slotEdgeIdx = i;
    }
  } else {
    for (let i = curIdx; i >= 0; i--) {
      if (stops[i].slotKey === slotKey) slotEdgeIdx = i;
    }
  }

  const edgeOffset = stops[slotEdgeIdx].offset;
  const targetOffset =
    edgeOffset !== head
      ? edgeOffset
      : isEnd
        ? stops[stops.length - 1].offset
        : stops[0].offset;

  if (targetOffset === head) return null;
  if (targetOffset === anchor) return { anchor, head: anchor };

  const resolved = new VisualSelectionModel(tree).resolveStructuralSelection(anchor, targetOffset);
  return resolved ? { anchor: resolved.anchor, head: resolved.head } : null;
}

/**
 * Progressive `Ctrl/Cmd+A` resolution:
 * current cell -> enclosing slot -> entire formula -> Obsidian full document.
 */
export function resolveVisualSelectAll(
  tree: MathTree,
  selFrom: number,
  selTo: number
): VisualSelectAllDecision {
  const model = new VisualSelectionModel(tree);
  const rootSpan = model.getFormulaSelectableSpan();
  if (!rootSpan) return { kind: "document" };
  if (selFrom <= rootSpan.from && selTo >= rootSpan.to) return { kind: "document" };

  const probePos = selFrom === selTo ? selFrom : Math.min(selFrom, selTo);
  const path = model.findContainerPath(probePos);

  for (let d = path.length - 1; d >= 0; d--) {
    const c = path[d].container;
    if (c.units.length === 0) continue;
    const cFrom = c.units[0].from;
    const cTo = c.units[c.units.length - 1].to;

    if (selFrom >= cFrom && selTo <= cTo) {
      const cellSpan = findEnclosingCellSpan(c, selFrom, selTo);
      if (cellSpan) return { kind: "range", from: cellSpan.from, to: cellSpan.to };
      if (selFrom > cFrom || selTo < cTo) return { kind: "range", from: cFrom, to: cTo };
    }
  }

  return { kind: "range", from: rootSpan.from, to: rootSpan.to };
}

/**
 * Resolves semantic object selection at `relPos` (double-click / mobile long-press).
 */
export function resolveObjectSelectionAtOffset(
  tree: MathTree,
  relPos: number
): VisualSelectionRange | null {
  const model = new VisualSelectionModel(tree);
  const path = model.findContainerPath(relPos);
  const container = path[path.length - 1].container;
  const { units } = container;
  if (units.length === 0) {
    if (!container.parentBracket) return null;
    return model.resolveStructuralSelection(container.parentBracket.coreFrom, container.parentBracket.to);
  }

  let idx = units.findIndex((u) => relPos >= u.from && relPos < u.to);
  if (idx === -1) idx = relPos >= units[units.length - 1].to ? units.length - 1 : 0;
  if (units[idx].isSeparator) {
    if (idx > 0 && !units[idx - 1].isSeparator) idx--;
    else if (idx + 1 < units.length && !units[idx + 1].isSeparator) idx++;
  }

  let start = idx;
  let end = idx;
  if (container.textMode && isTextWordChar(tree.source, units[idx])) {
    while (start > 0 && isTextWordChar(tree.source, units[start - 1])) start--;
    while (end + 1 < units.length && isTextWordChar(tree.source, units[end + 1])) end++;
  } else if (!container.textMode && isDigitUnit(units[idx])) {
    while (start > 0 && isDigitUnit(units[start - 1])) start--;
    while (end + 1 < units.length && isDigitUnit(units[end + 1])) end++;
  }

  start = expandStartToHost(units, start);
  const from = units[start].from;
  const to = units[end].to;
  return { anchor: from, head: to, from, to, slotKey: container.slotKey };
}
