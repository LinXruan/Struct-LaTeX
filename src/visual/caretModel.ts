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
  collectTextSlotSegments,
  getRenderedEdgeMarker,
  isEnvSeparator,
  isInvisibleModifier,
  isMiddleDelimWord,
  objectMarker,
  placeholderMarker,
  splitSeparatedCells,
  textSpaceMarker,
} from "./visualTreeModel";

export interface CaretStop {
  /** Source offset relative to math block content start */
  offset: number;
  /** Logical slot owner identifier */
  slotKey: string;
  /** DOM marker classes of objects immediately to the left (for host+dependent cluster right edge) */
  leftMarkers: readonly string[];
  /** DOM marker class of the host object when standing after a host/dependent cluster */
  hostMarker?: string;
  /** DOM marker class of the object immediately to the right in this slot */
  rightMarker?: string;
  /** DOM marker class of the empty-slot placeholder when this slot has no children */
  placeholderMarker?: string;
}

interface HostClusterState {
  host?: LatexObject;
  markers: string[];
}

function findNextVisibleMarker(
  objects: readonly LatexObject[],
  startIdx: number,
  inEnv: boolean,
  source: string
): string | undefined {
  for (let i = startIdx; i < objects.length; i++) {
    const obj = objects[i];
    if (isEnvSeparator(obj, inEnv) || isMiddleDelimWord(obj)) return undefined;
    const marker = getRenderedEdgeMarker(obj, source, "start", inEnv);
    if (marker) return marker;
  }
  return undefined;
}

function resolveEmptyRootOffset(source: string): number {
  const nl = source.indexOf("\n");
  return nl !== -1 ? nl + 1 : 0;
}

/**
 * Traverses a parsed `MathTree` in pre-order to build visual caret stops aligned with
 * MathJax-rendered DOM marker elements and empty-slot/empty-cell placeholders.
 */
export class CaretStopCollector {
  private readonly stops: CaretStop[] = [];

  constructor(private readonly tree: MathTree) {}

  collect(): CaretStop[] {
    const emptyOffset = resolveEmptyRootOffset(this.tree.source);
    this.collectList(this.tree.roots, "root", emptyOffset, false);
    return this.stops;
  }

  private pushPlaceholder(offset: number, slotKey: string): void {
    this.stops.push({
      offset,
      slotKey,
      leftMarkers: [],
      placeholderMarker: placeholderMarker(slotKey),
    });
  }

  private collectTextSlot(slot: Slot, slotKey: string): void {
    if (slot.bodyFrom === slot.bodyTo) {
      this.pushPlaceholder(slot.bodyFrom, slotKey);
      return;
    }

    const source = this.tree.source;
    const items = collectTextSlotSegments(slot).map((seg) =>
      seg.kind === "space"
        ? {
            from: seg.offset,
            to: seg.offset + 1,
            startMarker: textSpaceMarker(slotKey, seg.offset),
            endMarker: textSpaceMarker(slotKey, seg.offset),
            bracket: undefined as BracketObject | undefined,
          }
        : {
            from: seg.child.coreFrom,
            to: seg.child.to,
            startMarker:
              getRenderedEdgeMarker(seg.child, source, "start", false) ?? objectMarker(seg.child.id),
            endMarker:
              getRenderedEdgeMarker(seg.child, source, "end", false) ?? objectMarker(seg.child.id),
            bracket: seg.child.kind === "bracket" ? seg.child : undefined,
          }
    );

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (i === 0) {
        this.stops.push({
          offset: item.from,
          slotKey,
          leftMarkers: [],
          rightMarker: item.startMarker,
        });
      }
      if (item.bracket) {
        this.collectBracketInner(item.bracket);
      }
      this.stops.push({
        offset: item.to,
        slotKey,
        leftMarkers: [item.endMarker],
        rightMarker: items[i + 1]?.startMarker,
      });
    }
  }

  private collectBracketInner(node: BracketObject): void {
    const inEnv = node.subtype === "env";

    for (let s = 0; s < node.slots.length; s++) {
      const slot = node.slots[s];
      if (slot.mode === "raw") continue;
      const slotKey = `${node.id}:${s}`;
      if (slot.mode === "text") {
        this.collectTextSlot(slot, slotKey);
      } else {
        this.collectList(slot.children, slotKey, slot.bodyFrom, inEnv);
      }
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

  private collectList(
    objects: readonly LatexObject[],
    slotKey: string,
    emptyOffset: number,
    inEnv: boolean
  ): void {
    if (objects.length === 0) {
      this.pushPlaceholder(emptyOffset, slotKey);
      return;
    }

    if (objects.some((o) => isEnvSeparator(o, inEnv))) {
      for (const cell of splitSeparatedCells(objects, emptyOffset, inEnv)) {
        if (cell.isTrailingTableRule) continue;
        const cellSlotKey = `${slotKey}-c${cell.index}`;
        if (cell.isVisuallyEmpty) {
          const offset =
            cell.objects.length > 0
              ? cell.objects[cell.objects.length - 1].to
              : cell.startOffset;
          this.pushPlaceholder(offset, cellSlotKey);
          continue;
        }
        this.collectList(cell.objects, cellSlotKey, cell.startOffset, false);
      }
      return;
    }

    const source = this.tree.source;
    const cluster: HostClusterState = { markers: [] };

    this.stops.push({
      offset: objects[0].coreFrom,
      slotKey,
      leftMarkers: [],
      rightMarker: findNextVisibleMarker(objects, 0, inEnv, source),
    });

    for (let i = 0; i < objects.length; i++) {
      const obj = objects[i];
      const rightMarker = findNextVisibleMarker(objects, i + 1, inEnv, source);

      if (isInvisibleModifier(obj)) {
        const last = this.stops[this.stops.length - 1];
        if (last && last.slotKey === slotKey) {
          last.offset = obj.to;
          last.rightMarker = rightMarker;
        }
        continue;
      }

      if (isMiddleDelimWord(obj)) {
        cluster.host = undefined;
        cluster.markers = [];
        this.stops.push({
          offset: obj.to,
          slotKey,
          leftMarkers: [],
          rightMarker,
        });
        continue;
      }

      if (obj.kind === "bracket") {
        this.collectBracketInner(obj);
      }

      const marker = getRenderedEdgeMarker(obj, source, "end", inEnv) ?? objectMarker(obj.id);
      const { leftMarkers, hostMarker } = this.advanceHostCluster(cluster, obj, marker);

      if (obj.kind === "bracket" && this.stops.length > 0) {
        const lastOffset = this.stops[this.stops.length - 1].offset;
        if (lastOffset === obj.to || lastOffset === obj.coreTo) {
          this.stops.pop();
        }
      }

      this.stops.push({
        offset: obj.to,
        slotKey,
        leftMarkers,
        hostMarker,
        rightMarker,
      });
    }
  }
}

/**
 * Generates the ordered sequence of visual caret geometry stops for `tree` in pre-order.
 */
export function collectCaretStops(tree: MathTree): CaretStop[] {
  return new CaretStopCollector(tree).collect();
}

/**
 * Finds the best matching caret stop index for `relPos`.
 * Exact offset match wins; non-stop offsets snap to the nearest stop.
 */
export function findCaretStopIndex(stops: readonly CaretStop[], relPos: number): number {
  if (stops.length === 0) return -1;

  let bestIdx = 0;
  let bestDist = Infinity;

  for (let i = 0; i < stops.length; i++) {
    const dist = Math.abs(stops[i].offset - relPos);
    if (dist === 0) return i;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }

  return bestIdx;
}

/**
 * Steps `resolveStructuralJump` repeatedly in `mode` until landing on a visible `CaretStop`
 * offset (skipping invisible modifiers such as `\limits` and raw slots such as `\textcolor`),
 * or returns `null` when exiting the math block.
 */
export function resolveVisualJumpTarget(
  tree: MathTree,
  relPos: number,
  stops: readonly CaretStop[],
  segments?: readonly JumpSegment[],
  mode: StructuralJumpMode = "rightSingle"
): number | null {
  const stopOffsets = new Set<number>();
  for (const stop of stops) stopOffsets.add(stop.offset);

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
