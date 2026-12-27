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

function findUnitBoundaryIdx(
  units: readonly SelectableUnit[],
  boundaries: readonly number[],
  offset: number
): number {
  for (let i = 0; i < boundaries.length; i++) {
    if (boundaries[i] === offset) return i;
  }
  if (units.length > 0) {
    if (offset < units[0].from) return 0;
    if (offset > units[units.length - 1].to) return units.length;
    for (let i = 0; i < units.length; i++) {
      if (offset >= units[i].coreTo && offset <= units[i].to) return i + 1;
    }
  }
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < boundaries.length; i++) {
    const dist = Math.abs(boundaries[i] - offset);
    if (dist < bestDist) { bestDist = dist; best = i; }
  }
  return best;
}

function isSeparatorOnlySpan(units: readonly SelectableUnit[], firstIdx: number, lastIdx: number): boolean {
  for (let i = firstIdx; i <= lastIdx; i++) {
    if (!units[i].isSeparator) return false;
  }
  return true;
}

function findEnclosingCellSpan(
  container: ContainerInfo,
  selFrom: number,
  selTo: number
): { from: number; to: number } | null {
  if (!container.units.some((u) => u.isSeparator)) return null;
  let cellStart = -1;
  let cellEnd = -1;
  const matchesPartial = (): boolean =>
    cellStart !== -1 && selFrom >= cellStart && selTo <= cellEnd && (selFrom > cellStart || selTo < cellEnd);

  for (const u of container.units) {
    if (u.isSeparator) {
      if (matchesPartial()) return { from: cellStart, to: cellEnd };
      cellStart = -1;
      cellEnd = -1;
      continue;
    }
    if (cellStart === -1) cellStart = u.from;
    cellEnd = u.to;
  }
  return matchesPartial() ? { from: cellStart, to: cellEnd } : null;
}

function findLogicalCellUnitRange(
  container: ContainerInfo,
  relPos: number
): { startIdx: number; endIdx: number } | null {
  const { units } = container;
  let cellOffsetStart = container.bodyFrom;
  let unitStart = 0;

  for (let i = 0; i <= units.length; i++) {
    const sep = i < units.length && units[i].isSeparator ? units[i] : undefined;
    if (!sep && i < units.length) continue;

    const cellOffsetEnd = sep ? sep.from : container.bodyTo;
    const unitEnd = i - 1;
    if (relPos >= cellOffsetStart && relPos <= cellOffsetEnd) {
      return unitStart <= unitEnd ? { startIdx: unitStart, endIdx: unitEnd } : null;
    }
    if (sep) {
      if (relPos > sep.from && relPos < sep.to) return null;
      cellOffsetStart = sep.to;
      unitStart = i + 1;
    }
  }
  return null;
}

const isDigitUnit = (unit: SelectableUnit): boolean =>
  unit.objects[0]?.kind === "atom" && /^[0-9]$/.test(unit.objects[0].text);

const hasNoTrailingGap = (unit: SelectableUnit): boolean => {
  const last = unit.objects[unit.objects.length - 1];
  return last !== undefined && last.coreTo === last.to;
};

const isTextWordChar = (source: string, unit: SelectableUnit): boolean =>
  unit.spaceOffset === undefined && !unit.bracket && /[a-zA-Z0-9_\u4e00-\u9fff]/.test(source.slice(unit.from, unit.to));

export function stepStructuralSelection(
  tree: MathTree,
  anchor: number,
  head: number,
  dir: -1 | 1
): { anchor: number; head: number; lifted?: boolean } | null {
  const model = new VisualSelectionModel(tree);
  const resolved = anchor === head ? null : model.resolveContainerSpan(anchor, head);
  const container = resolved ? resolved.container : model.findContainerPath(head).slice(-1)[0].container;

  const boundaries = getUnitBoundaries(container.units);
  if (boundaries.length > 0) {
    const curBoundaryIdx = findUnitBoundaryIdx(container.units, boundaries, head);
    const effectiveAnchor = anchor === head ? boundaries[curBoundaryIdx] : anchor;
    let nextIdx = curBoundaryIdx + dir;
    while (nextIdx >= 0 && nextIdx < boundaries.length) {
      const nextHead = boundaries[nextIdx];
      if (nextHead === effectiveAnchor) return { anchor: effectiveAnchor, head: effectiveAnchor };
      const nextSpan = model.resolveContainerSpan(effectiveAnchor, nextHead);
      if (!nextSpan) return { anchor: effectiveAnchor, head: effectiveAnchor };
      if (isSeparatorOnlySpan(nextSpan.container.units, nextSpan.firstIdx, nextSpan.lastIdx)) {
        nextIdx += dir;
        continue;
      }
      const from = nextSpan.container.units[nextSpan.firstIdx].from;
      const to = nextSpan.container.units[nextSpan.lastIdx].to;
      const nextAnchor = nextSpan.forward ? from : to;
      const resolvedHead = nextSpan.forward ? to : from;
      if (nextAnchor !== effectiveAnchor || resolvedHead !== head) {
        return { anchor: nextAnchor, head: resolvedHead };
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
    return dir === 1 ? { anchor: pb.coreFrom, head: pb.to, lifted: true } : { anchor: pb.to, head: pb.coreFrom, lifted: true };
  }
  return null;
}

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
    for (let i = curIdx; i < stops.length; i++) if (stops[i].slotKey === slotKey) slotEdgeIdx = i;
  } else {
    for (let i = curIdx; i >= 0; i--) if (stops[i].slotKey === slotKey) slotEdgeIdx = i;
  }

  const curOffset = stops[curIdx].offset;
  const effectiveAnchor = anchor === head ? curOffset : anchor;
  const edgeOffset = stops[slotEdgeIdx].offset;
  const formulaEdge = isEnd ? stops[stops.length - 1].offset : stops[0].offset;
  const candidates = edgeOffset !== curOffset ? [edgeOffset, formulaEdge] : [formulaEdge];
  const model = new VisualSelectionModel(tree);

  for (const targetOffset of candidates) {
    if (targetOffset === curOffset) continue;
    if (targetOffset === effectiveAnchor) return { anchor: effectiveAnchor, head: effectiveAnchor };
    const span = model.resolveContainerSpan(effectiveAnchor, targetOffset);
    if (!span || isSeparatorOnlySpan(span.container.units, span.firstIdx, span.lastIdx)) continue;
    const from = span.container.units[span.firstIdx].from;
    const to = span.container.units[span.lastIdx].to;
    return { anchor: span.forward ? from : to, head: span.forward ? to : from };
  }
  return null;
}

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
    if (c.units.length === 0 || isSeparatorOnlySpan(c.units, 0, c.units.length - 1)) continue;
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

export function resolveObjectSelectionAtOffset(
  tree: MathTree,
  relPos: number
): VisualSelectionRange | null {
  const model = new VisualSelectionModel(tree);
  const path = model.findContainerPath(relPos);
  const container = path[path.length - 1].container;
  const { units } = container;
  if (units.length === 0) {
    return container.parentBracket
      ? model.resolveStructuralSelection(container.parentBracket.coreFrom, container.parentBracket.to)
      : null;
  }

  let rangeStart = 0;
  let rangeEnd = units.length - 1;
  if (units.some((u) => u.isSeparator)) {
    const cellRange = findLogicalCellUnitRange(container, relPos);
    if (!cellRange) return null;
    rangeStart = cellRange.startIdx;
    rangeEnd = cellRange.endIdx;
  }

  let idx = -1;
  for (let i = rangeStart; i <= rangeEnd; i++) {
    if (relPos >= units[i].from && relPos < units[i].to) { idx = i; break; }
  }
  if (idx === -1) idx = relPos >= units[rangeEnd].to ? rangeEnd : rangeStart;

  let start = idx;
  let end = idx;
  if (container.textMode && isTextWordChar(tree.source, units[idx])) {
    while (start > rangeStart && isTextWordChar(tree.source, units[start - 1])) start--;
    while (end < rangeEnd && isTextWordChar(tree.source, units[end + 1])) end++;
  } else if (!container.textMode && isDigitUnit(units[idx])) {
    while (start > rangeStart && isDigitUnit(units[start - 1]) && hasNoTrailingGap(units[start - 1])) start--;
    while (end < rangeEnd && hasNoTrailingGap(units[end]) && isDigitUnit(units[end + 1])) end++;
  }

  start = Math.max(rangeStart, expandStartToHost(units, start));
  const from = units[start].from;
  const to = units[end].to;
  return { anchor: from, head: to, from, to, slotKey: container.slotKey };
}
