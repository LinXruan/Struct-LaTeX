import { BracketObject, LatexObject, MathTree, Slot } from "../parser/types";
import { CaretStop, findExactCaretStopIndex } from "./caretModel";
import { collectUnitMarkerGroups, VisualSelectionRun } from "./selectionOps";
import {
  getChildSlotContext,
  planVisualMathList,
  planVisualTextSlot,
  ROOT_SLOT_CONTEXT,
  VisualSlotContext,
} from "./visualProjection";
import { isAlignBreakWord, isTextModeCompatibleBracket } from "./visualTreeModel";

export type SourcePreviewTokenCaretMode = "dim-boundary" | "hide";

export interface SourcePreviewCaretResolution {
  readonly stop: CaretStop;
  /** True when the source cursor sits inside a token/header/delimiter and snapped to a boundary. */
  readonly approx: boolean;
}

function resolveEnclosingBoundaryOffset(
  objects: readonly LatexObject[],
  relPos: number,
  source: string,
  inTextMode: boolean
): number | null {
  for (const obj of objects) {
    if (relPos < obj.coreFrom || relPos > obj.coreTo) continue;
    if (obj.kind !== "bracket") return obj.coreFrom;
    if (inTextMode && !isTextModeCompatibleBracket(obj, source)) return obj.coreFrom;

    const slots = obj.slots;
    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s];
      if (slot.mode === "raw") {
        if (relPos >= slot.openFrom && relPos <= slot.closeTo) return obj.coreFrom;
        continue;
      }
      const slotStart = slot.mode === "math" ? slot.openCoreTo : slot.bodyFrom;
      if (relPos >= slotStart && relPos <= slot.bodyTo) {
        const nested = resolveEnclosingBoundaryOffset(
          slot.children,
          relPos,
          source,
          slot.mode === "text"
        );
        return nested ?? obj.coreFrom;
      }
      if (s + 1 < slots.length) {
        const nextSlot = slots[s + 1];
        const nextStart = nextSlot.mode === "math" ? nextSlot.openCoreTo : nextSlot.bodyFrom;
        if (relPos > slot.bodyTo && relPos < nextStart) {
          return slot.bodyTo;
        }
      }
    }

    const lastSlot = slots[slots.length - 1];
    if (lastSlot && relPos > lastSlot.bodyTo) return obj.coreTo;
    return obj.coreFrom;
  }
  return null;
}

/**
 * Maps an arbitrary raw source offset `relPos` inside `tree` to a visual `CaretStop`:
 * - Exact stop / whitespace-interval matches return `{ stop, approx: false }`.
 * - Positions strictly inside tokens, command headers, delimiters, or raw slots either
 *   return `null` (`mode === "hide"`) or snap structurally to the enclosing object's outer
 *   boundary / preceding slot end (`mode === "dim-boundary"`, never jumping into child slots).
 */
export function resolveSourcePreviewCaret(
  tree: MathTree,
  stops: readonly CaretStop[],
  relPos: number,
  mode: SourcePreviewTokenCaretMode
): SourcePreviewCaretResolution | null {
  if (stops.length === 0) return null;

  const clamped = Math.max(0, Math.min(tree.source.length, relPos));
  const exactIdx = findExactCaretStopIndex(stops, clamped);
  if (exactIdx !== -1) {
    return { stop: stops[exactIdx], approx: false };
  }
  if (mode === "hide") return null;

  const boundaryOffset = resolveEnclosingBoundaryOffset(tree.roots, clamped, tree.source, false);
  if (boundaryOffset === null) return null;

  const snappedIdx = findExactCaretStopIndex(stops, boundaryOffset);
  return snappedIdx !== -1 ? { stop: stops[snappedIdx], approx: true } : null;
}

function collectStrictBracketSlots(
  node: BracketObject,
  source: string,
  lo: number,
  hi: number,
  runs: VisualSelectionRun[]
): void {
  const childCtx = getChildSlotContext(node, source);
  for (let s = 0; s < node.slots.length; s++) {
    const slot = node.slots[s];
    if (slot.mode === "raw") continue;
    const slotStart = slot.mode === "math" ? slot.openCoreTo : slot.bodyFrom;
    if (slot.bodyTo <= lo || slotStart >= hi) continue;

    const slotKey = `${node.id}:${s}`;
    if (slot.mode === "text") {
      collectStrictTextSlot(slot, slotKey, childCtx, source, lo, hi, runs);
    } else {
      collectStrictMathList(slot.children, slotKey, slot.bodyFrom, childCtx, source, lo, hi, runs);
    }
  }
}

function collectStrictTextSlot(
  slot: Slot,
  slotKey: string,
  ctx: VisualSlotContext,
  source: string,
  lo: number,
  hi: number,
  runs: VisualSelectionRun[]
): void {
  const plan = planVisualTextSlot(slot, slotKey, source);
  let curStart = -1;
  let curEnd = -1;
  let curGroups: string[][] = [];

  const flushRun = (): void => {
    if (curStart !== -1 && curEnd > curStart && curGroups.length > 0) {
      runs.push({
        startOffset: curStart,
        endOffset: curEnd,
        markers: curGroups.flat(),
        markerGroups: curGroups,
      });
    }
    curStart = -1;
    curEnd = -1;
    curGroups = [];
  };

  for (const item of plan.items) {
    if (item.kind === "invisible") continue;

    if (item.kind === "space") {
      if (lo <= item.from && hi >= item.to) {
        if (curStart === -1) curStart = item.from;
        curEnd = Math.max(curEnd, item.to);
        curGroups.push([item.marker]);
      } else {
        flushRun();
      }
      continue;
    }

    if (item.kind === "atom_or_word") {
      const obj = item.obj;
      if (lo <= obj.coreFrom && hi >= obj.coreTo) {
        if (curStart === -1) curStart = obj.coreFrom;
        curEnd = Math.max(curEnd, obj.coreTo);
        curGroups.push([item.marker]);
      } else {
        flushRun();
      }
      continue;
    }

    const node = item.node;
    if (node.coreTo <= lo || node.coreFrom >= hi) {
      flushRun();
      continue;
    }
    if (lo <= node.coreFrom && hi >= node.coreTo) {
      if (curStart === -1) curStart = node.coreFrom;
      curEnd = Math.max(curEnd, node.coreTo);
      collectUnitMarkerGroups([node], ctx, true, source, curGroups);
      continue;
    }

    flushRun();
    collectStrictBracketSlots(node, source, lo, hi, runs);
  }

  flushRun();
}

function collectStrictMathList(
  objects: readonly LatexObject[],
  slotKey: string,
  emptyOffset: number,
  ctx: VisualSlotContext,
  source: string,
  lo: number,
  hi: number,
  runs: VisualSelectionRun[]
): void {
  const plan = planVisualMathList(objects, slotKey, emptyOffset, ctx, source);
  let curStart = -1;
  let curEnd = -1;
  let curGroups: string[][] = [];
  let pendingObjs: LatexObject[] = [];

  const flushPending = (): void => {
    if (pendingObjs.length === 0) return;
    collectUnitMarkerGroups(pendingObjs, ctx, false, source, curGroups);
    pendingObjs = [];
  };

  const flushRun = (): void => {
    flushPending();
    if (curStart !== -1 && curEnd > curStart && curGroups.length > 0) {
      runs.push({
        startOffset: curStart,
        endOffset: curEnd,
        markers: curGroups.flat(),
        markerGroups: curGroups,
      });
    }
    curStart = -1;
    curEnd = -1;
    curGroups = [];
  };

  for (const cell of plan.cells) {
    for (const item of cell.items) {
      if (item.kind !== "visible") continue;
      const obj = item.obj;

      if (obj.coreTo <= lo || obj.coreFrom >= hi) {
        flushRun();
        continue;
      }

      if (lo <= obj.coreFrom && hi >= obj.coreTo) {
        if (obj.host) {
          if (pendingObjs.length > 0 && pendingObjs[0] === obj.host) {
            pendingObjs.push(obj);
            curEnd = Math.max(curEnd, obj.coreTo);
          } else {
            // Keep detached dependents isolated so e.g. `_{i=1}^{n}` never bridges across an unselected `\sum`.
            flushRun();
            curStart = obj.coreFrom;
            curEnd = obj.coreTo;
            pendingObjs = [obj];
            flushRun();
          }
        } else {
          flushPending();
          if (curStart === -1) curStart = obj.coreFrom;
          curEnd = Math.max(curEnd, obj.coreTo);
          pendingObjs = [obj];
        }
        continue;
      }

      flushRun();
      if (obj.kind === "bracket" && !item.isRawLiteral) {
        collectStrictBracketSlots(obj, source, lo, hi, runs);
      }
    }

    if (cell.separatorAfter && isAlignBreakWord(cell.separatorAfter)) {
      flushRun();
    }
  }

  flushRun();
}

/**
 * Collects visual selection highlight runs under strict source-completeness semantics:
 * an object (`AtomObject` / `WordObject` / `BracketObject`) is highlighted only when
 * `[selFrom, selTo]` completely covers `[obj.coreFrom, obj.coreTo]`. Partially overlapped
 * `BracketObject`s descend into their non-raw slots in separate runs so unselected shells
 * (fraction bars, radicals, delimiters) are never falsely highlighted.
 */
export function collectStrictSourceSelectionRuns(
  tree: MathTree,
  selFrom: number,
  selTo: number
): VisualSelectionRun[] {
  const lo = Math.max(0, Math.min(selFrom, selTo));
  const hi = Math.min(tree.source.length, Math.max(selFrom, selTo));
  if (hi <= lo) return [];

  const runs: VisualSelectionRun[] = [];
  collectStrictMathList(tree.roots, "root", 0, ROOT_SLOT_CONTEXT, tree.source, lo, hi, runs);
  return runs;
}
