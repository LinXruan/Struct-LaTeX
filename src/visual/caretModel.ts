import { resolveStructuralJump } from "../parser/jumpResolver";
import {
  BracketObject,
  JumpSegment,
  LatexObject,
  MathTree,
  Slot,
  StructuralJumpMode,
} from "../parser/types";
import {
  getChildSlotContext,
  planVisualMathList,
  planVisualTextSlot,
  ROOT_SLOT_CONTEXT,
  VisualMathItem,
  VisualSlotContext,
  VisualTextItem,
} from "./visualProjection";
import { getRenderedEdgeMarker } from "./visualTreeModel";

export interface CaretStop {
  offset: number;
  /**
   * Inclusive source-offset range visually represented by this stop (e.g. trailing
   * math whitespace, slot leading whitespace, or invisible modifiers). Defaults to `[offset, offset]`.
   */
  rangeFrom?: number;
  rangeTo?: number;
  slotKey: string;
  leftMarkers: readonly string[];
  hostMarker?: string;
  rightMarker?: string;
  placeholderMarker?: string;
}

interface HostClusterState {
  host?: LatexObject;
  markers: string[];
}

function findNextVisibleMathMarker(items: readonly VisualMathItem[], startIdx: number): string | undefined {
  for (let i = startIdx; i < items.length; i++) {
    if (items[i].kind === "middle") return undefined;
    if (items[i].kind === "visible") return (items[i] as Extract<VisualMathItem, { kind: "visible" }>).startMarker;
  }
  return undefined;
}

function findNextVisibleTextMarker(items: readonly VisualTextItem[], startIdx: number): string | undefined {
  for (let i = startIdx; i < items.length; i++) {
    const item = items[i];
    if (item.kind === "space" || item.kind === "atom_or_word") return item.marker;
    if (item.kind === "bracket") return item.startMarker;
  }
  return undefined;
}

function getTextItemStartOffset(item: VisualTextItem): number {
  return item.kind === "space" ? item.from : item.kind === "bracket" ? item.node.coreFrom : item.obj.coreFrom;
}

function resolveEmptyRootOffset(source: string): number {
  const nl = source.indexOf("\n");
  return nl !== -1 ? nl + 1 : 0;
}

/**
 * Traverses a parsed `MathTree` via the single visual projection layer (`visualProjection.ts`)
 * to build visual caret stops aligned 1:1 with rendered DOM markers and placeholders.
 */
export class CaretStopCollector {
  private readonly stops: CaretStop[] = [];

  constructor(private readonly tree: MathTree) {}

  collect(): CaretStop[] {
    this.collectMathList(
      this.tree.roots,
      "root",
      resolveEmptyRootOffset(this.tree.source),
      ROOT_SLOT_CONTEXT,
      0,
      this.tree.source.length
    );
    return this.stops;
  }

  private pushPlaceholder(offset: number, slotKey: string, marker: string, rangeFrom = offset, rangeTo = offset): void {
    this.stops.push({
      offset,
      rangeFrom: Math.min(rangeFrom, offset),
      rangeTo: Math.max(rangeTo, offset),
      slotKey,
      leftMarkers: [],
      placeholderMarker: marker,
    });
  }

  private advanceInvisibleStop(slotKey: string, endOffset: number, rangeTo: number, rightMarker?: string): void {
    const last = this.stops[this.stops.length - 1];
    if (last && last.slotKey === slotKey) {
      if (last.rangeFrom === undefined) last.rangeFrom = last.offset;
      last.offset = Math.max(last.offset, endOffset);
      last.rangeTo = Math.max(last.rangeTo ?? endOffset, rangeTo);
      last.rightMarker = rightMarker;
    }
  }

  private collectTextSlot(slot: Slot, slotKey: string): void {
    const plan = planVisualTextSlot(slot, slotKey, this.tree.source);
    if (plan.isVisuallyEmpty && plan.placeholderMarker) {
      this.pushPlaceholder(plan.emptyOffset, slotKey, plan.placeholderMarker, slot.openCoreTo, slot.bodyTo);
      return;
    }

    const firstVisibleIdx = plan.items.findIndex((it) => it.kind !== "invisible");
    if (firstVisibleIdx >= 0) {
      const rightMarker = findNextVisibleTextMarker(plan.items, firstVisibleIdx);
      if (rightMarker) {
        const firstOffset = getTextItemStartOffset(plan.items[firstVisibleIdx]);
        this.stops.push({
          offset: firstOffset,
          rangeFrom: firstVisibleIdx > 0 ? Math.min(slot.openCoreTo, firstOffset) : firstOffset,
          rangeTo: firstOffset,
          slotKey,
          leftMarkers: [],
          rightMarker,
        });
      }
    }

    for (let i = 0; i < plan.items.length; i++) {
      const item = plan.items[i];
      const rightMarker = findNextVisibleTextMarker(plan.items, i + 1);
      if (item.kind === "invisible") {
        this.advanceInvisibleStop(slotKey, item.obj.to, item.obj.to, rightMarker);
      } else if (item.kind === "space") {
        this.stops.push({ offset: item.to, slotKey, leftMarkers: [item.marker], rightMarker });
      } else if (item.kind === "bracket") {
        this.collectBracketInner(item.node);
        this.stops.push({ offset: item.node.to, slotKey, leftMarkers: [item.endMarker], rightMarker });
      } else {
        this.stops.push({ offset: item.obj.to, slotKey, leftMarkers: [item.marker], rightMarker });
      }
    }
  }

  private collectBracketInner(node: BracketObject): void {
    const childCtx = getChildSlotContext(node, this.tree.source);
    for (let s = 0; s < node.slots.length; s++) {
      const slot = node.slots[s];
      if (slot.mode === "raw") continue;
      const slotKey = `${node.id}:${s}`;
      if (slot.mode === "text") this.collectTextSlot(slot, slotKey);
      else this.collectMathList(slot.children, slotKey, slot.bodyFrom, childCtx, slot.openCoreTo, slot.bodyTo);
    }
  }

  private advanceHostCluster(
    cluster: HostClusterState,
    obj: LatexObject,
    marker: string
  ): { leftMarkers: string[]; hostMarker?: string } {
    const host = obj.host;
    if (!host) {
      cluster.host = obj;
      cluster.markers = [marker];
      return { leftMarkers: [marker], hostMarker: undefined };
    }
    const hostMarker = getRenderedEdgeMarker(host, this.tree.source, "end");
    if (cluster.host === host) {
      cluster.markers = [...cluster.markers, marker];
    } else {
      cluster.host = host;
      cluster.markers = hostMarker ? [hostMarker, marker] : [marker];
    }
    return { leftMarkers: [...cluster.markers], hostMarker };
  }

  private collectMathItems(
    items: readonly VisualMathItem[],
    slotKey: string,
    leadRangeFrom: number,
    tailRangeTo: number
  ): void {
    const cluster: HostClusterState = { markers: [] };
    const firstRight = findNextVisibleMathMarker(items, 0);
    if (firstRight !== undefined && items.length > 0) {
      const firstOffset = items[0].obj.coreFrom;
      this.stops.push({
        offset: firstOffset,
        rangeFrom: Math.min(leadRangeFrom, firstOffset),
        rangeTo: firstOffset,
        slotKey, leftMarkers: [], rightMarker: firstRight,
      });
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const rightMarker = findNextVisibleMathMarker(items, i + 1);
      const nextRangeLimit = i + 1 < items.length ? items[i + 1].obj.coreFrom : tailRangeTo;

      if (item.kind === "invisible") {
        this.advanceInvisibleStop(slotKey, item.obj.to, Math.max(item.obj.to, nextRangeLimit), rightMarker);
        continue;
      }
      if (item.kind === "middle") {
        cluster.host = undefined;
        cluster.markers = [];
        if (rightMarker !== undefined) {
          this.stops.push({
            offset: item.obj.to, rangeFrom: item.obj.coreTo, rangeTo: Math.max(item.obj.to, nextRangeLimit),
            slotKey, leftMarkers: [], rightMarker,
          });
        }
        continue;
      }

      const obj = item.obj;
      if (obj.kind === "bracket" && !item.isRawLiteral) this.collectBracketInner(obj);
      const { leftMarkers, hostMarker } = this.advanceHostCluster(cluster, obj, item.endMarker);
      let rangeFrom = obj.coreTo;
      if (obj.kind === "bracket" && !item.isRawLiteral && this.stops.length > 0) {
        const last = this.stops[this.stops.length - 1];
        if (last.offset === obj.to || last.offset === obj.coreTo) {
          rangeFrom = Math.min(rangeFrom, last.rangeFrom ?? last.offset);
          this.stops.pop();
        }
      }
      this.stops.push({
        offset: obj.to, rangeFrom, rangeTo: Math.max(obj.to, nextRangeLimit),
        slotKey, leftMarkers, hostMarker, rightMarker,
      });
    }
  }

  private collectMathList(
    objects: readonly LatexObject[],
    slotKey: string,
    emptyOffset: number,
    ctx: VisualSlotContext,
    leadRangeFrom = emptyOffset,
    tailRangeTo = emptyOffset
  ): void {
    const plan = planVisualMathList(objects, slotKey, emptyOffset, ctx, this.tree.source);
    let prevSepCoreTo: number | undefined;
    for (let c = 0; c < plan.cells.length; c++) {
      const cell = plan.cells[c];
      const cellLeadFrom = c === 0 ? leadRangeFrom : (prevSepCoreTo ?? cell.emptyOffset);
      const cellTailTo = cell.separatorAfter ? cell.separatorAfter.coreFrom : tailRangeTo;
      prevSepCoreTo = cell.separatorAfter?.coreTo;

      if (cell.isTrailingTableRule) continue;
      if (cell.isVisuallyEmpty && cell.placeholderMarker) {
        this.pushPlaceholder(cell.emptyOffset, cell.slotKey, cell.placeholderMarker, cellLeadFrom, cellTailTo);
      } else {
        this.collectMathItems(cell.items, cell.slotKey, cellLeadFrom, cellTailTo);
      }
    }
  }
}

export function collectCaretStops(tree: MathTree): CaretStop[] {
  return new CaretStopCollector(tree).collect();
}

/**
 * Returns the index of the caret stop exactly matching `relPos` (or whose visual
 * whitespace/modifier equivalence interval `[rangeFrom, rangeTo]` contains `relPos`),
 * or `-1` when `relPos` lies strictly inside a syntax token, delimiter, or raw slot.
 */
export function findExactCaretStopIndex(stops: readonly CaretStop[], relPos: number): number {
  let rangeMatch = -1;
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    if (stop.offset === relPos) return i;
    const lo = stop.rangeFrom ?? stop.offset;
    const hi = stop.rangeTo ?? stop.offset;
    if (relPos >= lo && relPos <= hi) rangeMatch = i;
  }
  return rangeMatch;
}

export function findCaretStopIndex(stops: readonly CaretStop[], relPos: number): number {
  if (stops.length === 0) return -1;
  const exact = findExactCaretStopIndex(stops, relPos);
  if (exact !== -1) return exact;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < stops.length; i++) {
    const dist = Math.abs(stops[i].offset - relPos);
    if (dist < bestDist) { bestDist = dist; bestIdx = i; }
  }
  return bestIdx;
}

export function resolveVisualJumpTarget(
  tree: MathTree,
  relPos: number,
  stops: readonly CaretStop[],
  segments?: readonly JumpSegment[],
  mode: StructuralJumpMode = "rightSingle"
): number | null {
  const stopOffsets = new Set<number>(stops.map((s) => s.offset));
  let cur = relPos;
  const maxSteps = (segments?.length ?? tree.allObjects.length * 4) + 4;
  for (let step = 0; step < maxSteps; step++) {
    const next = resolveStructuralJump(tree, cur, segments, mode);
    if (next === null || next === cur) return null;
    if (stopOffsets.has(next)) return next;
    cur = next;
  }
  return null;
}
