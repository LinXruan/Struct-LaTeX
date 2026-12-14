import { LatexObject, MathTree, Slot } from "../parser/types";
import { parseBracelessScript } from "./bracelessNormalizer";
import { resolveContainerSpan } from "./selectionModel";
import {
  collectTextSlotSegments,
  delimCloseMarker,
  delimOpenMarker,
  isEnvSeparator,
  isInvisibleModifier,
  isMiddleDelimWord,
  isPlainSplitDelim,
  isRawFirstSlotCommand,
  objectMarker,
  placeholderMarker,
  scriptMarker,
  splitSeparatedCells,
  textSpaceMarker,
} from "./visualTreeModel";

export interface VisualSelectionRun {
  startOffset: number;
  endOffset: number;
  markers: string[];
  /** Unbreakable visual marker clusters in reading order (for soft-wrapped inline splitting). */
  markerGroups?: string[][];
}

/**
 * Resolves the exact deletion span for a visual selection `[selFrom, selTo]`, absorbing any
 * dangling trailing separator whitespace owned by the immediate preceding sibling when the
 * selection removes through the end of its container (preventing `$a + $` inline breakage).
 */
export function resolveSelectionDeleteSpan(
  tree: MathTree,
  selFrom: number,
  selTo: number
): { from: number; to: number } | null {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return null;

  const { container, firstIdx, lastIdx } = resolved;
  let from = container.units[firstIdx].from;
  const to = container.units[lastIdx].to;

  if (!container.textMode && lastIdx === container.units.length - 1 && firstIdx > 0) {
    const prevObjs = container.units[firstIdx - 1].objects;
    const prevLast = prevObjs[prevObjs.length - 1];
    if (prevLast && prevLast.coreTo < prevLast.to) {
      from = prevLast.coreTo;
    }
  }

  return { from, to };
}

/**
 * Resolves the exact replacement span for typing/pasting over a visual selection:
 * in math mode preserves the final unit's trailing separator whitespace so replacing
 * `\sin` in `\sin x` with `\cos` produces `\cos x` instead of `\cosx`.
 */
export function resolveSelectionReplaceSpan(
  tree: MathTree,
  selFrom: number,
  selTo: number
): { from: number; to: number } | null {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return null;

  const { container, firstIdx, lastIdx } = resolved;
  const from = container.units[firstIdx].from;
  let to = container.units[lastIdx].to;

  if (!container.textMode) {
    const lastObjs = container.units[lastIdx].objects;
    const lastObj = lastObjs[lastObjs.length - 1];
    if (lastObj && lastObj.coreTo >= from && lastObj.coreTo < to) {
      to = lastObj.coreTo;
    }
  }

  return { from, to };
}

/**
 * Extracts clean LaTeX source text for clipboard copy/cut from a normalized visual selection.
 */
export function extractSelectionLatex(tree: MathTree, selFrom: number, selTo: number): string {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return tree.source.slice(Math.min(selFrom, selTo), Math.max(selFrom, selTo));

  const from = resolved.container.units[resolved.firstIdx].from;
  const to = resolved.container.units[resolved.lastIdx].to;
  const raw = tree.source.slice(from, to);
  return resolved.container.textMode ? raw : raw.replace(/[ \t]+$/, "");
}

function collectObjectTreeMarkers(
  obj: LatexObject,
  inEnv: boolean,
  source: string,
  out: string[]
): void {
  if (isInvisibleModifier(obj) || isEnvSeparator(obj, inEnv) || isMiddleDelimWord(obj)) return;

  if (obj.kind === "bracket") {
    if (isPlainSplitDelim(obj, source)) {
      out.push(delimOpenMarker(obj.id));
      collectSlotTreeMarkers(obj.slots[0], `${obj.id}:0`, false, source, out);
      out.push(delimCloseMarker(obj.id));
      return;
    }
    out.push(obj.subtype === "script" ? scriptMarker(obj.id) : objectMarker(obj.id));
    const skipFirst = isRawFirstSlotCommand(obj);
    const childInEnv = obj.subtype === "env";
    for (let s = 0; s < obj.slots.length; s++) {
      if (skipFirst && s === 0) continue;
      collectSlotTreeMarkers(obj.slots[s], `${obj.id}:${s}`, childInEnv, source, out);
    }
    return;
  }

  if (parseBracelessScript(obj)) {
    out.push(scriptMarker(obj.id));
    return;
  }

  out.push(objectMarker(obj.id));
}

function collectSlotTreeMarkers(
  slot: Slot,
  slotKey: string,
  inEnv: boolean,
  source: string,
  out: string[]
): void {
  if (slot.textMode) {
    if (slot.bodyFrom === slot.bodyTo) {
      out.push(placeholderMarker(slotKey));
      return;
    }
    for (const seg of collectTextSlotSegments(slot)) {
      if (seg.kind === "space") out.push(textSpaceMarker(slotKey, seg.offset));
      else collectObjectTreeMarkers(seg.child, false, source, out);
    }
    return;
  }

  if (slot.children.length === 0) {
    out.push(placeholderMarker(slotKey));
    return;
  }

  if (slot.children.some((o) => isEnvSeparator(o, inEnv))) {
    for (const cell of splitSeparatedCells(slot.children, slot.bodyFrom, inEnv)) {
      if (cell.isVisuallyEmpty) {
        out.push(placeholderMarker(`${slotKey}-c${cell.index}`));
      }
      for (const child of cell.objects) {
        collectObjectTreeMarkers(child, false, source, out);
      }
    }
    return;
  }

  for (const child of slot.children) {
    collectObjectTreeMarkers(child, false, source, out);
  }
}

function collectUnitMarkerGroups(
  objects: readonly LatexObject[],
  inEnv: boolean,
  source: string,
  outGroups: string[][]
): void {
  if (objects.length === 0) return;

  const first = objects[0];
  if (first.kind === "bracket" && isPlainSplitDelim(first, source)) {
    outGroups.push([delimOpenMarker(first.id)]);
    collectSlotBreakableGroups(first.slots[0], `${first.id}:0`, false, source, outGroups);
    const closeGroup: string[] = [delimCloseMarker(first.id)];
    for (let i = 1; i < objects.length; i++) {
      collectObjectTreeMarkers(objects[i], inEnv, source, closeGroup);
    }
    outGroups.push(closeGroup);
    return;
  }

  const group: string[] = [];
  for (const obj of objects) {
    collectObjectTreeMarkers(obj, inEnv, source, group);
  }
  if (group.length > 0) outGroups.push(group);
}

function collectSlotBreakableGroups(
  slot: Slot,
  slotKey: string,
  inEnv: boolean,
  source: string,
  outGroups: string[][]
): void {
  if (slot.textMode) {
    if (slot.bodyFrom === slot.bodyTo) {
      outGroups.push([placeholderMarker(slotKey)]);
      return;
    }
    for (const seg of collectTextSlotSegments(slot)) {
      if (seg.kind === "space") outGroups.push([textSpaceMarker(slotKey, seg.offset)]);
      else collectUnitMarkerGroups([seg.child], false, source, outGroups);
    }
    return;
  }

  if (slot.children.length === 0) {
    outGroups.push([placeholderMarker(slotKey)]);
    return;
  }

  if (slot.children.some((o) => isEnvSeparator(o, inEnv))) {
    const group: string[] = [];
    collectSlotTreeMarkers(slot, slotKey, inEnv, source, group);
    if (group.length > 0) outGroups.push(group);
    return;
  }

  // Group each non-dependent sibling with its immediately attached dependents (scripts/primes)
  let cluster: LatexObject[] = [];
  let clusterHost: LatexObject | undefined;
  const flushCluster = (): void => {
    if (cluster.length > 0) {
      collectUnitMarkerGroups(cluster, false, source, outGroups);
      cluster = [];
      clusterHost = undefined;
    }
  };

  for (const child of slot.children) {
    if (child.host && clusterHost && child.host === clusterHost) {
      cluster.push(child);
    } else {
      flushCluster();
      cluster = [child];
      clusterHost = child.host ?? child;
    }
  }
  flushCluster();
}

/**
 * Splits a normalized visual selection into visual row runs (broken at `\\`) and collects
 * all annotated DOM marker classes and unbreakable visual marker groups for tight highlight rendering.
 */
export function collectSelectedVisualRuns(
  tree: MathTree,
  selFrom: number,
  selTo: number
): VisualSelectionRun[] {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return [];

  const { container, firstIdx, lastIdx } = resolved;
  const source = tree.source;
  const runs: VisualSelectionRun[] = [];
  let curStart = -1;
  let curEnd = -1;
  let curGroups: string[][] = [];
  let pendingObjs: LatexObject[] = [];
  let pendingHost: LatexObject | undefined;

  const flushPendingCluster = (): void => {
    if (pendingObjs.length > 0) {
      collectUnitMarkerGroups(pendingObjs, container.inEnv, source, curGroups);
      pendingObjs = [];
      pendingHost = undefined;
    }
  };

  const flush = (): void => {
    flushPendingCluster();
    if (curStart !== -1 && curEnd > curStart) {
      const markers: string[] = [];
      for (const group of curGroups) {
        for (const m of group) markers.push(m);
      }
      runs.push({ startOffset: curStart, endOffset: curEnd, markers, markerGroups: curGroups });
    }
    curStart = -1;
    curEnd = -1;
    curGroups = [];
  };

  for (let i = firstIdx; i <= lastIdx; i++) {
    const unit = container.units[i];
    if (unit.isAlignBreak) {
      flush();
      continue;
    }
    if (curStart === -1) curStart = unit.from;
    curEnd = unit.to;

    if (unit.spaceOffset !== undefined) {
      flushPendingCluster();
      curGroups.push([textSpaceMarker(container.slotKey, unit.spaceOffset)]);
      continue;
    }

    const unitFirst = unit.objects[0];
    if (unitFirst && unitFirst.host && pendingHost && unitFirst.host === pendingHost) {
      for (const obj of unit.objects) pendingObjs.push(obj);
    } else {
      flushPendingCluster();
      pendingObjs = [...unit.objects];
      pendingHost = unitFirst ? (unitFirst.host ?? unitFirst) : undefined;
    }
  }
  flush();

  if (runs.length === 0) {
    runs.push({
      startOffset: container.units[firstIdx].from,
      endOffset: container.units[lastIdx].to,
      markers: [],
      markerGroups: [],
    });
  }

  return runs;
}
