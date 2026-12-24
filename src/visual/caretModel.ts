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
    this.collectMathList(this.tree.roots, "root", resolveEmptyRootOffset(this.tree.source), ROOT_SLOT_CONTEXT);
    return this.stops;
  }

  private pushPlaceholder(offset: number, slotKey: string, marker: string): void {
    this.stops.push({ offset, slotKey, leftMarkers: [], placeholderMarker: marker });
  }

  private advanceInvisibleStop(slotKey: string, endOffset: number, rightMarker?: string): void {
    const last = this.stops[this.stops.length - 1];
    if (last && last.slotKey === slotKey) {
      last.offset = endOffset;
      last.rightMarker = rightMarker;
    }
  }

  private collectTextSlot(slot: Slot, slotKey: string): void {
    const plan = planVisualTextSlot(slot, slotKey, this.tree.source);
    if (plan.isVisuallyEmpty && plan.placeholderMarker) {
      this.pushPlaceholder(plan.emptyOffset, slotKey, plan.placeholderMarker);
      return;
    }

    const firstVisibleIdx = plan.items.findIndex((it) => it.kind !== "invisible");
    if (firstVisibleIdx >= 0) {
      const rightMarker = findNextVisibleTextMarker(plan.items, firstVisibleIdx);
      if (rightMarker) {
        this.stops.push({
          offset: getTextItemStartOffset(plan.items[firstVisibleIdx]),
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
        this.advanceInvisibleStop(slotKey, item.obj.to, rightMarker);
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
      else this.collectMathList(slot.children, slotKey, slot.bodyFrom, childCtx);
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

  private collectMathItems(items: readonly VisualMathItem[], slotKey: string): void {
    const cluster: HostClusterState = { markers: [] };
    const firstRight = findNextVisibleMathMarker(items, 0);
    if (firstRight !== undefined && items.length > 0) {
      this.stops.push({ offset: items[0].obj.coreFrom, slotKey, leftMarkers: [], rightMarker: firstRight });
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const rightMarker = findNextVisibleMathMarker(items, i + 1);

      if (item.kind === "invisible") {
        this.advanceInvisibleStop(slotKey, item.obj.to, rightMarker);
        continue;
      }
      if (item.kind === "middle") {
        cluster.host = undefined;
        cluster.markers = [];
        if (rightMarker !== undefined) {
          this.stops.push({ offset: item.obj.to, slotKey, leftMarkers: [], rightMarker });
        }
        continue;
      }

      const obj = item.obj;
      if (obj.kind === "bracket" && !item.isRawLiteral) this.collectBracketInner(obj);
      const { leftMarkers, hostMarker } = this.advanceHostCluster(cluster, obj, item.endMarker);
      if (obj.kind === "bracket" && !item.isRawLiteral && this.stops.length > 0) {
        const lastOffset = this.stops[this.stops.length - 1].offset;
        if (lastOffset === obj.to || lastOffset === obj.coreTo) this.stops.pop();
      }
      this.stops.push({ offset: obj.to, slotKey, leftMarkers, hostMarker, rightMarker });
    }
  }

  private collectMathList(
    objects: readonly LatexObject[],
    slotKey: string,
    emptyOffset: number,
    ctx: VisualSlotContext
  ): void {
    const plan = planVisualMathList(objects, slotKey, emptyOffset, ctx, this.tree.source);
    for (const cell of plan.cells) {
      if (cell.isTrailingTableRule) continue;
      if (cell.isVisuallyEmpty && cell.placeholderMarker) {
        this.pushPlaceholder(cell.emptyOffset, cell.slotKey, cell.placeholderMarker);
      } else {
        this.collectMathItems(cell.items, cell.slotKey);
      }
    }
  }
}

export function collectCaretStops(tree: MathTree): CaretStop[] {
  return new CaretStopCollector(tree).collect();
}

export function findCaretStopIndex(stops: readonly CaretStop[], relPos: number): number {
  if (stops.length === 0) return -1;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < stops.length; i++) {
    const dist = Math.abs(stops[i].offset - relPos);
    if (dist === 0) return i;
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
