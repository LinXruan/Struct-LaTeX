import { LatexObject, MathTree, Slot } from "../parser/types";
import { parseBracelessScript } from "./bracelessNormalizer";
import { resolveContainerSpan } from "./selectionModel";
import {
  getChildSlotContext,
  planVisualMathList,
  planVisualTextSlot,
  VisualSlotContext,
} from "./visualProjection";
import {
  delimCloseMarker,
  delimOpenMarker,
  isEnvSeparator,
  isInvisibleModifier,
  isMiddleDelimWord,
  isPlainSplitDelim,
  isTextModeCompatibleBracket,
  objectMarker,
  scriptMarker,
  textSpaceMarker,
} from "./visualTreeModel";

export interface VisualSelectionRun {
  startOffset: number;
  endOffset: number;
  markers: string[];
  markerGroups?: string[][];
}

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
    if (prevLast && prevLast.coreTo < prevLast.to) from = prevLast.coreTo;
  }
  return { from, to };
}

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
    if (lastObj && lastObj.coreTo >= from && lastObj.coreTo < to) to = lastObj.coreTo;
  }
  return { from, to };
}

export function extractSelectionLatex(tree: MathTree, selFrom: number, selTo: number): string {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return tree.source.slice(Math.min(selFrom, selTo), Math.max(selFrom, selTo));
  const raw = tree.source.slice(
    resolved.container.units[resolved.firstIdx].from,
    resolved.container.units[resolved.lastIdx].to
  );
  return resolved.container.textMode ? raw : raw.replace(/\s+$/, "");
}

function collectObjectTreeMarkers(
  obj: LatexObject,
  ctx: VisualSlotContext,
  inTextMode: boolean,
  source: string,
  out: string[]
): void {
  if (isInvisibleModifier(obj) || isEnvSeparator(obj, ctx.inEnv)) return;
  if (isMiddleDelimWord(obj)) {
    if (!ctx.inLeftRight) out.push(objectMarker(obj.id));
    return;
  }
  if (obj.kind === "bracket") {
    if (inTextMode && !isTextModeCompatibleBracket(obj, source)) {
      out.push(objectMarker(obj.id));
      return;
    }
    const childCtx = getChildSlotContext(obj, source);
    if (isPlainSplitDelim(obj, source)) {
      out.push(delimOpenMarker(obj.id));
      collectSlotTreeMarkers(obj.slots[0], `${obj.id}:0`, childCtx, source, out);
      out.push(delimCloseMarker(obj.id));
      return;
    }
    out.push(obj.subtype === "script" ? scriptMarker(obj.id) : objectMarker(obj.id));
    for (let s = 0; s < obj.slots.length; s++) {
      if (obj.slots[s].mode !== "raw") {
        collectSlotTreeMarkers(obj.slots[s], `${obj.id}:${s}`, childCtx, source, out);
      }
    }
    return;
  }
  out.push(parseBracelessScript(obj) ? scriptMarker(obj.id) : objectMarker(obj.id));
}

function collectSlotTreeMarkers(
  slot: Slot,
  slotKey: string,
  ctx: VisualSlotContext,
  source: string,
  out: string[]
): void {
  if (slot.mode === "text") {
    const plan = planVisualTextSlot(slot, slotKey, source);
    if (plan.isVisuallyEmpty && plan.placeholderMarker) { out.push(plan.placeholderMarker); return; }
    for (const item of plan.items) {
      if (item.kind === "space" || item.kind === "atom_or_word") out.push(item.marker);
      else if (item.kind === "bracket") collectObjectTreeMarkers(item.node, ctx, true, source, out);
    }
    return;
  }
  const plan = planVisualMathList(slot.children, slotKey, slot.bodyFrom, ctx, source);
  for (const cell of plan.cells) {
    if (cell.isVisuallyEmpty && cell.placeholderMarker) out.push(cell.placeholderMarker);
    for (const item of cell.items) {
      if (item.kind !== "visible") continue;
      if (item.isRawLiteral) out.push(item.startMarker);
      else collectObjectTreeMarkers(item.obj, ctx, false, source, out);
    }
  }
}

export function collectUnitMarkerGroups(
  objects: readonly LatexObject[],
  ctx: VisualSlotContext,
  inTextMode: boolean,
  source: string,
  outGroups: string[][]
): void {
  if (objects.length === 0) return;
  const first = objects[0];
  if (
    first.kind === "bracket" &&
    isPlainSplitDelim(first, source) &&
    (!inTextMode || isTextModeCompatibleBracket(first, source))
  ) {
    outGroups.push([delimOpenMarker(first.id)]);
    collectSlotBreakableGroups(first.slots[0], `${first.id}:0`, getChildSlotContext(first, source), source, outGroups);
    const closeGroup: string[] = [delimCloseMarker(first.id)];
    for (let i = 1; i < objects.length; i++) collectObjectTreeMarkers(objects[i], ctx, inTextMode, source, closeGroup);
    outGroups.push(closeGroup);
    return;
  }
  const group: string[] = [];
  for (const obj of objects) collectObjectTreeMarkers(obj, ctx, inTextMode, source, group);
  if (group.length > 0) outGroups.push(group);
}

function collectSlotBreakableGroups(
  slot: Slot,
  slotKey: string,
  ctx: VisualSlotContext,
  source: string,
  outGroups: string[][]
): void {
  if (slot.mode === "text") {
    const plan = planVisualTextSlot(slot, slotKey, source);
    if (plan.isVisuallyEmpty && plan.placeholderMarker) { outGroups.push([plan.placeholderMarker]); return; }
    for (const item of plan.items) {
      if (item.kind === "space" || item.kind === "atom_or_word") outGroups.push([item.marker]);
      else if (item.kind === "bracket") collectUnitMarkerGroups([item.node], ctx, true, source, outGroups);
    }
    return;
  }
  const plan = planVisualMathList(slot.children, slotKey, slot.bodyFrom, ctx, source);
  if (plan.hasSeparators) {
    const group: string[] = [];
    collectSlotTreeMarkers(slot, slotKey, ctx, source, group);
    if (group.length > 0) outGroups.push(group);
    return;
  }
  const cell = plan.cells[0];
  if (cell.isVisuallyEmpty && cell.placeholderMarker) { outGroups.push([cell.placeholderMarker]); return; }

  let cluster: LatexObject[] = [];
  let clusterHost: LatexObject | undefined;
  const flushCluster = (): void => {
    if (cluster.length === 0) return;
    collectUnitMarkerGroups(cluster, ctx, false, source, outGroups);
    cluster = [];
    clusterHost = undefined;
  };
  for (const item of cell.items) {
    if (item.kind !== "visible") continue;
    const child = item.obj;
    if (child.host && clusterHost && child.host === clusterHost) cluster.push(child);
    else { flushCluster(); cluster = [child]; clusterHost = child.host ?? child; }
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
  const ctx: VisualSlotContext = { inEnv: container.inEnv, inLeftRight: container.inLeftRight };
  const runs: VisualSelectionRun[] = [];
  let curStart = -1;
  let curEnd = -1;
  let curGroups: string[][] = [];
  let pendingObjs: LatexObject[] = [];
  let pendingHost: LatexObject | undefined;

  const flushPending = (): void => {
    if (pendingObjs.length === 0) return;
    collectUnitMarkerGroups(pendingObjs, ctx, container.textMode, tree.source, curGroups);
    pendingObjs = [];
    pendingHost = undefined;
  };
  const flush = (): void => {
    flushPending();
    if (curStart !== -1 && curEnd > curStart) {
      runs.push({ startOffset: curStart, endOffset: curEnd, markers: curGroups.flat(), markerGroups: curGroups });
    }
    curStart = -1; curEnd = -1; curGroups = [];
  };

  for (let i = firstIdx; i <= lastIdx; i++) {
    const unit = container.units[i];
    if (unit.isAlignBreak) { flush(); continue; }
    if (curStart === -1) curStart = unit.from;
    curEnd = unit.to;
    if (unit.spaceOffset !== undefined) {
      flushPending();
      curGroups.push([textSpaceMarker(container.slotKey, unit.spaceOffset)]);
      continue;
    }
    const unitFirst = unit.objects[0];
    if (unitFirst && unitFirst.host && pendingHost && unitFirst.host === pendingHost) {
      pendingObjs.push(...unit.objects);
    } else {
      flushPending();
      pendingObjs = [...unit.objects];
      pendingHost = unitFirst ? (unitFirst.host ?? unitFirst) : undefined;
    }
  }
  flush();

  return runs.length > 0
    ? runs
    : [{ startOffset: container.units[firstIdx].from, endOffset: container.units[lastIdx].to, markers: [], markerGroups: [] }];
}
