import { BracketObject, LatexObject, MathTree, Slot } from "../parser/types";
import { collectUnitMarkerGroups, VisualSelectionRun } from "./selectionOps";
import {
  getChildSlotContext,
  planVisualMathList,
  planVisualTextSlot,
  ROOT_SLOT_CONTEXT,
  VisualMathItem,
  VisualSlotContext,
} from "./visualProjection";
import { isAlignBreakWord } from "./visualTreeModel";

export {
  isPosInsideHiddenSyntax,
  resolveSourcePreviewCaret,
} from "./sourcePreviewCaret";
export type {
  SourcePreviewCaretResolution,
  SourcePreviewTokenCaretMode,
} from "./sourcePreviewCaret";

function hasLaterCoveredVisibleItem(
  items: readonly VisualMathItem[],
  startIdx: number,
  lo: number,
  hi: number
): boolean {
  for (let j = startIdx; j < items.length; j++) {
    const next = items[j];
    if (next.kind === "visible" && lo <= next.obj.coreFrom && hi >= next.obj.coreTo) {
      return true;
    }
  }
  return false;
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
    for (let i = 0; i < cell.items.length; i++) {
      const item = cell.items[i];
      if (item.kind === "invisible") continue;

      if (item.kind === "middle") {
        const obj = item.obj;
        if (lo <= obj.coreFrom && hi >= obj.coreTo) {
          const hasVisibleInRun =
            curStart !== -1 && (curGroups.length > 0 || pendingObjs.length > 0);
          if (hasVisibleInRun && hasLaterCoveredVisibleItem(cell.items, i + 1, lo, hi)) {
            flushPending();
            curEnd = Math.max(curEnd, obj.coreTo);
          } else {
            flushRun();
            runs.push({
              startOffset: obj.coreFrom,
              endOffset: obj.coreTo,
              markers: [],
              markerGroups: [],
            });
          }
        } else {
          flushRun();
        }
        continue;
      }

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
