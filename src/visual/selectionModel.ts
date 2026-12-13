import { BracketObject, LatexObject, MathTree, Slot } from "../parser/types";
import { RAW_FIRST_SLOT_COMMANDS } from "./bracelessNormalizer";
import {
  CaretStop,
  findCaretStopIndex,
  isAlignBreakWord,
  isEnvSeparator,
  isInvisibleModifier,
} from "./caretModel";

export interface VisualSelectionRange {
  /** Normalized selection anchor (relative to math block content start) */
  anchor: number;
  /** Normalized selection head (relative to math block content start) */
  head: number;
  /** Lower bound `Math.min(anchor, head)` */
  from: number;
  /** Upper bound `Math.max(anchor, head)` */
  to: number;
  /** Owning slot key of the normalized selection */
  slotKey: string;
}

export type VisualSelectAllDecision =
  | { kind: "range"; from: number; to: number }
  | { kind: "document" };

export interface SelectableUnit {
  from: number;
  to: number;
  objects: LatexObject[];
  bracket?: BracketObject;
  isSeparator?: boolean;
  isAlignBreak?: boolean;
  spaceOffset?: number;
}

export interface ContainerInfo {
  slotKey: string;
  bodyFrom: number;
  bodyTo: number;
  textMode: boolean;
  inEnv: boolean;
  parentBracket?: BracketObject;
  units: SelectableUnit[];
}

export interface ResolvedContainerSpan {
  container: ContainerInfo;
  firstIdx: number;
  lastIdx: number;
  forward: boolean;
}

interface PathFrame {
  container: ContainerInfo;
  viaUnitIdx?: number;
}

function buildTextUnits(slot: Slot): SelectableUnit[] {
  const units: SelectableUnit[] = [];
  let cursor = slot.bodyFrom;

  const pushSpaces = (from: number, to: number): void => {
    for (let pos = from; pos < to; pos++) {
      units.push({ from: pos, to: pos + 1, objects: [], spaceOffset: pos });
    }
  };

  for (const child of slot.children) {
    if (child.coreFrom > cursor) pushSpaces(cursor, child.coreFrom);
    units.push({
      from: child.coreFrom,
      to: child.to,
      objects: [child],
      bracket: child.kind === "bracket" ? child : undefined,
    });
    cursor = child.to;
  }

  if (slot.bodyTo > cursor) pushSpaces(cursor, slot.bodyTo);
  return units;
}

function buildMathUnits(objects: readonly LatexObject[], inEnv: boolean): SelectableUnit[] {
  const units: SelectableUnit[] = [];
  for (const obj of objects) {
    if (isInvisibleModifier(obj)) {
      if (units.length > 0) {
        const prev = units[units.length - 1];
        prev.objects.push(obj);
        prev.to = obj.to;
      }
      continue;
    }
    units.push({
      from: obj.coreFrom,
      to: obj.to,
      objects: [obj],
      bracket: obj.kind === "bracket" ? obj : undefined,
      isSeparator: isEnvSeparator(obj, inEnv),
      isAlignBreak: isAlignBreakWord(obj),
    });
  }
  return units;
}

function makeRootContainer(tree: MathTree): ContainerInfo {
  const units = buildMathUnits(tree.roots, false);
  return {
    slotKey: "root",
    bodyFrom: units.length > 0 ? units[0].from : 0,
    bodyTo: units.length > 0 ? units[units.length - 1].to : tree.source.length,
    textMode: false,
    inEnv: false,
    units,
  };
}

function makeSlotContainer(bracket: BracketObject, slotIdx: number): ContainerInfo {
  const slot = bracket.slots[slotIdx];
  const inEnv = bracket.subtype === "env";
  const textMode = Boolean(slot.textMode);
  return {
    slotKey: `${bracket.id}:${slotIdx}`,
    bodyFrom: slot.bodyFrom,
    bodyTo: slot.bodyTo,
    textMode,
    inEnv,
    parentBracket: bracket,
    units: textMode ? buildTextUnits(slot) : buildMathUnits(slot.children, inEnv),
  };
}

export function isRawFirstSlot(bracket: BracketObject): boolean {
  return (
    bracket.subtype === "cmd" &&
    bracket.name !== undefined &&
    RAW_FIRST_SLOT_COMMANDS.has(bracket.name)
  );
}

function findContainerPath(tree: MathTree, relPos: number): PathFrame[] {
  const root = makeRootContainer(tree);
  const path: PathFrame[] = [{ container: root }];

  let cur = root;
  while (true) {
    let descended = false;
    for (let i = 0; i < cur.units.length; i++) {
      const bracket = cur.units[i].bracket;
      if (!bracket || relPos < bracket.coreFrom || relPos > bracket.coreTo) continue;

      const skipFirst = isRawFirstSlot(bracket);
      for (let s = 0; s < bracket.slots.length; s++) {
        if (skipFirst && s === 0) continue;
        const slot = bracket.slots[s];
        if (relPos >= slot.bodyFrom && relPos <= slot.bodyTo) {
          const next = makeSlotContainer(bracket, s);
          path.push({ container: next, viaUnitIdx: i });
          cur = next;
          descended = true;
          break;
        }
      }
      if (descended) break;
    }
    if (!descended) break;
  }

  return path;
}

function findOverlappingUnitSpan(
  units: readonly SelectableUnit[],
  lo: number,
  hi: number
): { firstIdx: number; lastIdx: number } | null {
  if (units.length === 0 || hi <= lo) return null;
  let firstIdx = -1;
  let lastIdx = -1;

  for (let i = 0; i < units.length; i++) {
    if (units[i].to > lo && units[i].from < hi) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    }
  }
  return firstIdx === -1 ? null : { firstIdx, lastIdx };
}

function expandStartToHost(units: readonly SelectableUnit[], firstIdx: number): number {
  const host = units[firstIdx]?.objects[0]?.host;
  if (!host) return firstIdx;
  for (let i = firstIdx - 1; i >= 0; i--) {
    if (units[i].objects.includes(host)) return i;
  }
  return firstIdx;
}

export function resolveContainerSpan(
  tree: MathTree,
  rawAnchor: number,
  rawHead: number
): ResolvedContainerSpan | null {
  if (rawAnchor === rawHead) return null;
  const pathA = findContainerPath(tree, rawAnchor);
  const pathH = findContainerPath(tree, rawHead);

  let lcaDepth = 0;
  const maxCommon = Math.min(pathA.length, pathH.length);
  while (
    lcaDepth + 1 < maxCommon &&
    pathA[lcaDepth + 1].container.slotKey === pathH[lcaDepth + 1].container.slotKey
  ) {
    lcaDepth++;
  }

  const lca = pathA[lcaDepth].container;
  if (lca.units.length === 0) return null;

  const aSubIdx = pathA.length > lcaDepth + 1 ? pathA[lcaDepth + 1].viaUnitIdx : undefined;
  const hSubIdx = pathH.length > lcaDepth + 1 ? pathH[lcaDepth + 1].viaUnitIdx : undefined;
  const aFrom = aSubIdx !== undefined ? lca.units[aSubIdx].from : rawAnchor;
  const aTo = aSubIdx !== undefined ? lca.units[aSubIdx].to : rawAnchor;
  const hFrom = hSubIdx !== undefined ? lca.units[hSubIdx].from : rawHead;
  const hTo = hSubIdx !== undefined ? lca.units[hSubIdx].to : rawHead;

  const span = findOverlappingUnitSpan(lca.units, Math.min(aFrom, hFrom), Math.max(aTo, hTo));
  if (!span) return null;

  const firstIdx = expandStartToHost(lca.units, span.firstIdx);
  return { container: lca, firstIdx, lastIdx: span.lastIdx, forward: rawAnchor <= rawHead };
}

/**
 * Normalizes `(rawAnchor, rawHead)` into a structurally valid, balanced LaTeX selection
 * via LCA upward lifting across nested slots.
 */
export function resolveStructuralSelection(
  tree: MathTree,
  rawAnchor: number,
  rawHead: number
): VisualSelectionRange | null {
  const resolved = resolveContainerSpan(tree, rawAnchor, rawHead);
  if (!resolved) return null;
  const from = resolved.container.units[resolved.firstIdx].from;
  const to = resolved.container.units[resolved.lastIdx].to;
  return {
    anchor: resolved.forward ? from : to,
    head: resolved.forward ? to : from,
    from,
    to,
    slotKey: resolved.container.slotKey,
  };
}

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
  const resolved = anchor === head ? null : resolveContainerSpan(tree, anchor, head);
  const container = resolved
    ? resolved.container
    : findContainerPath(tree, head).slice(-1)[0].container;

  const boundaries = getUnitBoundaries(container.units);
  if (boundaries.length > 0) {
    let nextIdx = findNearestBoundaryIdx(boundaries, head) + dir;
    while (nextIdx >= 0 && nextIdx < boundaries.length) {
      const nextHead = boundaries[nextIdx];
      if (nextHead === anchor) return { anchor, head: anchor };
      const next = resolveStructuralSelection(tree, anchor, nextHead);
      if (!next) return { anchor, head: anchor };
      if (next.anchor !== anchor || next.head !== head) {
        return { anchor: next.anchor, head: next.head };
      }
      nextIdx += dir;
    }
  }

  if (container.parentBracket) {
    const pb = container.parentBracket;
    const lifted = resolveStructuralSelection(
      tree,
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

  const resolved = resolveStructuralSelection(tree, anchor, targetOffset);
  return resolved ? { anchor: resolved.anchor, head: resolved.head } : null;
}

export function getFormulaSelectableSpan(tree: MathTree): { from: number; to: number } | null {
  const root = makeRootContainer(tree);
  if (root.units.length === 0) return null;
  return { from: root.units[0].from, to: root.units[root.units.length - 1].to };
}

export function isFullFormulaSelection(tree: MathTree, selFrom: number, selTo: number): boolean {
  const rootSpan = getFormulaSelectableSpan(tree);
  return rootSpan !== null && selFrom <= rootSpan.from && selTo >= rootSpan.to;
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

/**
 * Progressive `Ctrl/Cmd+A` resolution:
 * current cell -> enclosing slot -> entire formula -> Obsidian full document.
 */
export function resolveVisualSelectAll(
  tree: MathTree,
  selFrom: number,
  selTo: number
): VisualSelectAllDecision {
  const rootSpan = getFormulaSelectableSpan(tree);
  if (!rootSpan) return { kind: "document" };
  if (selFrom <= rootSpan.from && selTo >= rootSpan.to) return { kind: "document" };

  const probePos = selFrom === selTo ? selFrom : Math.min(selFrom, selTo);
  const path = findContainerPath(tree, probePos);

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

function isDigitUnit(unit: SelectableUnit): boolean {
  const first = unit.objects[0];
  return first?.kind === "atom" && /^[0-9]$/.test(first.text);
}

function isTextWordChar(source: string, unit: SelectableUnit): boolean {
  if (unit.spaceOffset !== undefined || unit.bracket) return false;
  return /[a-zA-Z0-9_\u4e00-\u9fff]/.test(source.slice(unit.from, unit.to));
}

/**
 * Resolves semantic object selection at `relPos` (double-click / mobile long-press).
 */
export function resolveObjectSelectionAtOffset(
  tree: MathTree,
  relPos: number
): VisualSelectionRange | null {
  const path = findContainerPath(tree, relPos);
  const container = path[path.length - 1].container;
  const { units } = container;
  if (units.length === 0) {
    if (!container.parentBracket) return null;
    return resolveStructuralSelection(tree, container.parentBracket.coreFrom, container.parentBracket.to);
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
