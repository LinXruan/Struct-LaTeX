import { POSTFIX_MODIFIER_COMMANDS } from "../parser/commandTable";
import { BracketObject, LatexObject, MathTree, Slot, WordObject } from "../parser/types";

export interface VirtualScriptInfo {
  wordFrom: number;
  wordTo: number;
  op: "_" | "^";
  bodyFrom: number;
  bodyTo: number;
  objId: number;
}

export interface CaretStop {
  /** Source offset relative to math block content start */
  offset: number;
  /** CM6 selection assoc: -1 inside brace-less script end, 1 normal/outside */
  assoc: -1 | 1;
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
  /** Present when standing inside a brace-less script (`_2`, `^n`, `_\alpha`) */
  virtualScript?: VirtualScriptInfo;
}

export interface BracelessUpgradeEdit {
  from: number;
  to: number;
  insert: string;
  anchor: number;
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

/** Commands whose first mandatory slot is a raw argument (e.g. color name), not visual math. */
export const RAW_FIRST_SLOT_COMMANDS: ReadonlySet<string> = new Set([
  "\\textcolor",
  "\\color",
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

/**
 * Parses a brace-less single-token script WordObject (`_2`, `^n`, `_\alpha`)
 * into its virtual slot coordinates.
 */
export function parseBracelessScript(obj: LatexObject): VirtualScriptInfo | null {
  if (obj.kind !== "word") return null;
  if (obj.text.length < 2) return null;
  const op = obj.text[0];
  if (op !== "_" && op !== "^") return null;

  let bodyOffset = 1;
  while (bodyOffset < obj.text.length && /\s/.test(obj.text[bodyOffset])) {
    bodyOffset++;
  }
  if (bodyOffset >= obj.text.length) return null;

  return {
    wordFrom: obj.coreFrom,
    wordTo: obj.coreTo,
    op,
    bodyFrom: obj.coreFrom + bodyOffset,
    bodyTo: obj.coreTo,
    objId: obj.id,
  };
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

function collectTextModeStops(
  slot: Slot,
  slotKey: string,
  out: CaretStop[]
): void {
  const children = slot.children;
  if (slot.bodyFrom === slot.bodyTo) {
    out.push({
      offset: slot.bodyFrom,
      assoc: 1,
      slotKey,
      leftMarkers: [],
      placeholderMarker: placeholderMarker(slotKey),
    });
    return;
  }

  // Interleave child objects and individual whitespace characters inside text slots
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
        assoc: 1,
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
      assoc: 1,
      slotKey,
      leftMarkers: [item.marker],
      rightMarker: next?.marker,
    });
  }
}

function collectBracketInnerStops(node: BracketObject, out: CaretStop[]): void {
  const skipFirst = node.subtype === "cmd" && node.name !== undefined && RAW_FIRST_SLOT_COMMANDS.has(node.name);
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
      assoc: 1,
      slotKey,
      leftMarkers: [],
      placeholderMarker: placeholderMarker(slotKey),
    });
    return;
  }

  let clusterHost: LatexObject | undefined;
  let clusterMarkers: string[] = [];

  out.push({
    offset: objects[0].coreFrom,
    assoc: 1,
    slotKey,
    leftMarkers: [],
    rightMarker: findNextVisibleMarker(objects, 0, inEnv),
  });

  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];

    // Environment separators (`&`, `\\`) bridge adjacent cells without emitting inner stops
    if (isEnvSeparator(obj, inEnv)) {
      clusterHost = undefined;
      clusterMarkers = [];
      const nextRight = findNextVisibleMarker(objects, i + 1, inEnv);
      out.push({
        offset: obj.to,
        assoc: 1,
        slotKey,
        leftMarkers: [],
        rightMarker: nextRight,
      });
      continue;
    }

    // Invisible modifiers (`\limits`, `\displaystyle`, ...) advance the previous stop offset cleanly
    if (isInvisibleModifier(obj)) {
      const last = out[out.length - 1];
      if (last && last.slotKey === slotKey) {
        last.offset = obj.to;
        last.rightMarker = findNextVisibleMarker(objects, i + 1, inEnv);
      }
      continue;
    }

    const vscript = parseBracelessScript(obj);
    if (vscript) {
      const vSlotKey = `v${obj.id}`;
      const bodyMarker = objectMarker(obj.id);
      out.push({
        offset: vscript.bodyFrom,
        assoc: 1,
        slotKey: vSlotKey,
        leftMarkers: [],
        rightMarker: bodyMarker,
        virtualScript: vscript,
      });
      out.push({
        offset: vscript.bodyTo,
        assoc: -1,
        slotKey: vSlotKey,
        leftMarkers: [bodyMarker],
        virtualScript: vscript,
      });

      const scMarker = scriptMarker(obj.id);
      if (obj.host && clusterHost === obj.host) {
        clusterMarkers = [...clusterMarkers, scMarker];
      } else {
        clusterHost = obj.host;
        clusterMarkers = obj.host ? [objectMarker(obj.host.id), scMarker] : [scMarker];
      }

      out.push({
        offset: obj.to,
        assoc: 1,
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
        assoc: 1,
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
        assoc: 1,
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
      assoc: 1,
      slotKey,
      leftMarkers: [marker],
      rightMarker: findNextVisibleMarker(objects, i + 1, inEnv),
    });
  }
}

/**
 * Generates the ordered sequence of visual caret stops for `tree` in pre-order.
 * Every normal stop aligns with `JumpSegment` boundaries; brace-less scripts (`x_2`)
 * expand into virtual inner stops distinguished by CM6 `assoc` (-1 vs 1).
 */
export function collectCaretStops(tree: MathTree): CaretStop[] {
  const stops: CaretStop[] = [];
  const emptyOffset = resolveEmptyRootOffset(tree.source);
  collectListStops(tree.roots, "root", emptyOffset, false, stops);
  return stops;
}

/**
 * Finds the best matching caret stop index for a `(relPos, assoc)` cursor position.
 * Exact `(offset, assoc)` match wins; otherwise exact offset prefers `assoc: 1`,
 * and non-stop offsets snap to the nearest stop.
 */
export function findCaretStopIndex(
  stops: readonly CaretStop[],
  relPos: number,
  assoc = 1
): number {
  if (stops.length === 0) return -1;

  const normAssoc: -1 | 1 = assoc < 0 ? -1 : 1;
  let sameOffsetIdx = -1;
  let bestIdx = 0;
  let bestDist = Infinity;

  for (let i = 0; i < stops.length; i++) {
    const s = stops[i];
    if (s.offset === relPos) {
      if (s.assoc === normAssoc) return i;
      if (sameOffsetIdx === -1 || s.assoc === 1) sameOffsetIdx = i;
    }
    const dist = Math.abs(s.offset - relPos);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }

  return sameOffsetIdx !== -1 ? sameOffsetIdx : bestIdx;
}

/**
 * Steps one stop left (`-1`) or right (`1`) from `(relPos, assoc)`.
 * Returns `null` when stepping past the first or last stop (signaling math-block exit).
 */
export function stepCaretStop(
  stops: readonly CaretStop[],
  relPos: number,
  assoc: number,
  dir: -1 | 1
): CaretStop | null {
  const idx = findCaretStopIndex(stops, relPos, assoc);
  if (idx === -1) return null;
  const next = idx + dir;
  if (next < 0 || next >= stops.length) return null;
  return stops[next];
}

/**
 * Plans an atomic brace-upgrade edit when inserting text inside a brace-less script
 * virtual slot (e.g. `x_2|` + `"3"` -> `x_{23|}`, `x_|2` + `"a"` -> `x_{a|2}`).
 */
export function planBracelessScriptUpgrade(
  source: string,
  stop: CaretStop,
  insertText: string,
  cursorOffsetInInsert = insertText.length
): BracelessUpgradeEdit | null {
  const vs = stop.virtualScript;
  if (!vs) return null;

  const body = source.slice(vs.bodyFrom, vs.bodyTo);
  const relInBody = Math.max(0, Math.min(body.length, stop.offset - vs.bodyFrom));
  const nextBody = body.slice(0, relInBody) + insertText + body.slice(relInBody);
  const replacement = `${vs.op}{${nextBody}}`;
  const anchor = vs.wordFrom + 2 + relInBody + cursorOffsetInInsert;

  return {
    from: vs.wordFrom,
    to: vs.wordTo,
    insert: replacement,
    anchor,
  };
}
