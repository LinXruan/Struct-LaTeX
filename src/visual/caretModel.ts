import { POSTFIX_MODIFIER_COMMANDS } from "../parser/commandTable";
import { resolveStructuralJump } from "../parser/jumpResolver";
import {
  BracketObject,
  JumpSegment,
  LatexObject,
  MathTree,
  Slot,
  StructuralJumpMode,
  WordObject,
} from "../parser/types";
import { parseBracelessScript, RAW_FIRST_SLOT_COMMANDS } from "./bracelessNormalizer";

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

/** Style/layout commands that carry no independent glyph box and are emitted unwrapped. */
export const INVISIBLE_MODIFIER_COMMANDS: ReadonlySet<string> = new Set([
  ...POSTFIX_MODIFIER_COMMANDS,
  "\\displaystyle",
  "\\textstyle",
  "\\scriptstyle",
  "\\scriptscriptstyle",
  "\\rm",
  "\\bf",
  "\\it",
  "\\sf",
  "\\tt",
  "\\cal",
  "\\mit",
  "\\oldstyle",
  "\\hline",
  "\\hdashline",
]);

export function objectMarker(id: number): string {
  return `mjx-sl-id-${id}`;
}

export function scriptMarker(id: number): string {
  return `mjx-sl-sc-${id}`;
}

export function placeholderMarker(slotKey: string): string {
  return `mjx-sl-ph-${slotKey.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

export function textSpaceMarker(slotKey: string, offset: number): string {
  return `mjx-sl-sp-${slotKey.replace(/[^a-zA-Z0-9_-]/g, "-")}-${offset}`;
}

export interface EnvCell {
  index: number;
  objects: LatexObject[];
  startOffset: number;
  separatorAfter?: LatexObject;
  isTrailingTableRule: boolean;
  isVisuallyEmpty: boolean;
}

export function isAlignBreakWord(obj: LatexObject): obj is WordObject {
  return obj.kind === "word" && obj.text.startsWith("\\\\");
}

export function isEnvSeparator(obj: LatexObject, inEnv: boolean): boolean {
  if (isAlignBreakWord(obj)) return true;
  return inEnv && obj.kind === "atom" && obj.text === "&";
}

export function isInvisibleModifier(obj: LatexObject): boolean {
  return obj.kind === "word" && INVISIBLE_MODIFIER_COMMANDS.has(obj.text);
}

function isTableRuleModifier(obj: LatexObject): boolean {
  return obj.kind === "word" && (obj.text === "\\hline" || obj.text === "\\hdashline");
}

/**
 * Splits a list containing `&` / `\\` separators into logical cells, flagging visually empty
 * cells that require a placeholder while excluding trailing `\hline`/`\hdashline`-only rows.
 */
export function splitSeparatedCells(
  objects: readonly LatexObject[],
  slotBodyFrom: number,
  inEnv: boolean
): EnvCell[] {
  const cells: EnvCell[] = [];
  let curObjects: LatexObject[] = [];
  let curStart = slotBodyFrom;
  let index = 0;

  const pushCell = (separatorAfter?: LatexObject): void => {
    const hasVisible = curObjects.some((o) => !isInvisibleModifier(o));
    const isTrailingTableRule =
      separatorAfter === undefined &&
      curObjects.length > 0 &&
      curObjects.every(isTableRuleModifier);
    cells.push({
      index: index++,
      objects: curObjects,
      startOffset: curStart,
      separatorAfter,
      isTrailingTableRule,
      isVisuallyEmpty: !hasVisible && !isTrailingTableRule,
    });
  };

  for (const obj of objects) {
    if (isEnvSeparator(obj, inEnv)) {
      pushCell(obj);
      curObjects = [];
      curStart = obj.to;
    } else {
      curObjects.push(obj);
    }
  }
  pushCell(undefined);

  return cells;
}

function getObjectPrimaryMarker(obj: LatexObject, inEnv: boolean): string | undefined {
  if (isInvisibleModifier(obj) || isEnvSeparator(obj, inEnv)) return undefined;
  if (obj.kind === "atom" && obj.text === "'" && obj.host) return undefined;
  if (obj.kind === "bracket" && obj.subtype === "script") return scriptMarker(obj.id);
  if (parseBracelessScript(obj)) return scriptMarker(obj.id);
  return objectMarker(obj.id);
}

function findNextVisibleMarker(
  objects: readonly LatexObject[],
  startIdx: number,
  inEnv: boolean
): string | undefined {
  for (let i = startIdx; i < objects.length; i++) {
    const obj = objects[i];
    if (isEnvSeparator(obj, inEnv)) return undefined;
    const m = getObjectPrimaryMarker(obj, inEnv);
    if (m) return m;
  }
  return undefined;
}

function resolveEmptyRootOffset(source: string): number {
  const nl = source.indexOf("\n");
  if (nl !== -1) return nl + 1;
  return 0;
}

function collectTextModeStops(slot: Slot, slotKey: string, out: CaretStop[]): void {
  const children = slot.children;
  if (slot.bodyFrom === slot.bodyTo) {
    out.push({
      offset: slot.bodyFrom,
      slotKey,
      leftMarkers: [],
      placeholderMarker: placeholderMarker(slotKey),
    });
    return;
  }

  interface TextItem {
    from: number;
    to: number;
    marker: string;
    bracket?: BracketObject;
  }
  const items: TextItem[] = [];
  let cursor = slot.bodyFrom;

  const pushSpaces = (from: number, to: number): void => {
    for (let pos = from; pos < to; pos++) {
      items.push({ from: pos, to: pos + 1, marker: textSpaceMarker(slotKey, pos) });
    }
  };

  for (const child of children) {
    if (child.coreFrom > cursor) pushSpaces(cursor, child.coreFrom);
    items.push({
      from: child.coreFrom,
      to: child.to,
      marker: objectMarker(child.id),
      bracket: child.kind === "bracket" ? child : undefined,
    });
    cursor = child.to;
  }
  if (slot.bodyTo > cursor) pushSpaces(cursor, slot.bodyTo);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (i === 0) {
      out.push({
        offset: item.from,
        slotKey,
        leftMarkers: [],
        rightMarker: item.marker,
      });
    }
    if (item.bracket) {
      collectBracketInnerStops(item.bracket, out);
    }
    const next = items[i + 1];
    out.push({
      offset: item.to,
      slotKey,
      leftMarkers: [item.marker],
      rightMarker: next?.marker,
    });
  }
}

function collectBracketInnerStops(node: BracketObject, out: CaretStop[]): void {
  const skipFirst =
    node.subtype === "cmd" && node.name !== undefined && RAW_FIRST_SLOT_COMMANDS.has(node.name);
  const inEnv = node.subtype === "env";

  for (let s = 0; s < node.slots.length; s++) {
    if (skipFirst && s === 0) continue;
    const slot = node.slots[s];
    const slotKey = `${node.id}:${s}`;
    if (slot.textMode) {
      collectTextModeStops(slot, slotKey, out);
    } else {
      collectListStops(slot.children, slotKey, slot.bodyFrom, inEnv, out);
    }
  }
}

function collectListStops(
  objects: readonly LatexObject[],
  slotKey: string,
  emptyOffset: number,
  inEnv: boolean,
  out: CaretStop[]
): void {
  if (objects.length === 0) {
    out.push({
      offset: emptyOffset,
      slotKey,
      leftMarkers: [],
      placeholderMarker: placeholderMarker(slotKey),
    });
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
        out.push({
          offset,
          slotKey: cellSlotKey,
          leftMarkers: [],
          placeholderMarker: placeholderMarker(cellSlotKey),
        });
        continue;
      }
      collectListStops(cell.objects, cellSlotKey, cell.startOffset, false, out);
    }
    return;
  }

  let clusterHost: LatexObject | undefined;
  let clusterMarkers: string[] = [];

  out.push({
    offset: objects[0].coreFrom,
    slotKey,
    leftMarkers: [],
    rightMarker: findNextVisibleMarker(objects, 0, inEnv),
  });

  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];

    // Invisible modifiers (`\limits`, `\displaystyle`, ...) advance the previous stop offset cleanly
    if (isInvisibleModifier(obj)) {
      const last = out[out.length - 1];
      if (last && last.slotKey === slotKey) {
        last.offset = obj.to;
        last.rightMarker = findNextVisibleMarker(objects, i + 1, inEnv);
      }
      continue;
    }

    // Transient brace-less script (e.g. immediately after undo): single solid object stop
    if (parseBracelessScript(obj)) {
      const scMarker = scriptMarker(obj.id);
      if (obj.host && clusterHost === obj.host) {
        clusterMarkers = [...clusterMarkers, scMarker];
      } else {
        clusterHost = obj.host;
        clusterMarkers = obj.host ? [objectMarker(obj.host.id), scMarker] : [scMarker];
      }
      out.push({
        offset: obj.to,
        slotKey,
        leftMarkers: [...clusterMarkers],
        hostMarker: clusterHost ? objectMarker(clusterHost.id) : undefined,
        rightMarker: findNextVisibleMarker(objects, i + 1, inEnv),
      });
      continue;
    }

    if (obj.kind === "bracket") {
      collectBracketInnerStops(obj, out);
      const marker = obj.subtype === "script" ? scriptMarker(obj.id) : objectMarker(obj.id);
      if (obj.host && clusterHost === obj.host) {
        clusterMarkers = [...clusterMarkers, marker];
      } else if (obj.host) {
        clusterHost = obj.host;
        clusterMarkers = [objectMarker(obj.host.id), marker];
      } else {
        clusterHost = obj;
        clusterMarkers = [marker];
      }
      out.push({
        offset: obj.to,
        slotKey,
        leftMarkers: [...clusterMarkers],
        hostMarker: obj.host ? objectMarker(obj.host.id) : undefined,
        rightMarker: findNextVisibleMarker(objects, i + 1, inEnv),
      });
      continue;
    }

    // Prime (`'`) attaches to its host visually without its own marker
    if (obj.kind === "atom" && obj.text === "'" && obj.host) {
      out.push({
        offset: obj.to,
        slotKey,
        leftMarkers: [...clusterMarkers],
        hostMarker: objectMarker(obj.host.id),
        rightMarker: findNextVisibleMarker(objects, i + 1, inEnv),
      });
      continue;
    }

    const marker = objectMarker(obj.id);
    clusterHost = obj;
    clusterMarkers = [marker];
    out.push({
      offset: obj.to,
      slotKey,
      leftMarkers: [marker],
      rightMarker: findNextVisibleMarker(objects, i + 1, inEnv),
    });
  }
}

/**
 * Generates the ordered sequence of visual caret geometry stops for `tree` in pre-order.
 */
export function collectCaretStops(tree: MathTree): CaretStop[] {
  const stops: CaretStop[] = [];
  const emptyOffset = resolveEmptyRootOffset(tree.source);
  collectListStops(tree.roots, "root", emptyOffset, false, stops);
  return stops;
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
