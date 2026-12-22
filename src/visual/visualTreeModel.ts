import { POSTFIX_MODIFIER_COMMANDS } from "../parser/commandTable";
import { BracketObject, LatexObject, Slot, WordObject } from "../parser/types";
import { parseBracelessScript } from "./bracelessNormalizer";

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

export function delimOpenMarker(id: number): string {
  return `mjx-sl-do-${id}`;
}

export function delimCloseMarker(id: number): string {
  return `mjx-sl-dc-${id}`;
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
 * Returns true when `node` is a plain paired delimiter (`(...)`, `[...]`, `|...|`) without
 * `\left` / `\right`, allowing its opening and closing glyphs to carry separate DOM markers
 * and wrap cleanly across soft-wrapped inline math lines.
 */
export function isPlainSplitDelim(node: BracketObject, source: string): boolean {
  if (node.subtype !== "delim" || node.slots.length === 0) return false;
  const slot = node.slots[0];
  const openRaw = source.slice(slot.openFrom, slot.openCoreTo);
  const closeRaw = source.slice(slot.bodyTo, slot.closeTo);
  return !openRaw.startsWith("\\left") && !closeRaw.startsWith("\\right");
}

export function isAlignBreakWord(obj: LatexObject): obj is WordObject {
  return obj.kind === "word" && obj.text.startsWith("\\\\");
}

export function isEnvSeparator(obj: LatexObject, inEnv: boolean): boolean {
  if (isAlignBreakWord(obj)) return true;
  return inEnv && obj.kind === "atom" && obj.text === "&";
}

export function isColorSwitchBracket(obj: LatexObject): boolean {
  return obj.kind === "bracket" && obj.subtype === "cmd" && obj.name === "\\color";
}

export function isInvisibleModifier(obj: LatexObject): boolean {
  return isColorSwitchBracket(obj) || (obj.kind === "word" && INVISIBLE_MODIFIER_COMMANDS.has(obj.text));
}

export function isMiddleDelimWord(obj: LatexObject): boolean {
  return obj.kind === "word" && obj.text.startsWith("\\middle") && obj.text.length > "\\middle".length;
}

export function isAttachedPrime(obj: LatexObject): boolean {
  return obj.kind === "atom" && obj.text === "'" && Boolean(obj.host);
}

/**
 * Returns the DOM marker class rendered for `obj` at its `start` or `end` edge, or
 * `undefined` when `obj` emits no standalone marker element (invisible modifiers,
 * environment separators, and `\middle` delimiters).
 */
export function getRenderedEdgeMarker(
  obj: LatexObject,
  source: string,
  edge: "start" | "end",
  inEnv: boolean = obj.parent?.subtype === "env"
): string | undefined {
  if (isInvisibleModifier(obj) || isEnvSeparator(obj, inEnv) || isMiddleDelimWord(obj)) {
    return undefined;
  }
  if (obj.kind === "bracket") {
    if (obj.subtype === "script") return scriptMarker(obj.id);
    if (isPlainSplitDelim(obj, source)) {
      return edge === "start" ? delimOpenMarker(obj.id) : delimCloseMarker(obj.id);
    }
    return objectMarker(obj.id);
  }
  if (parseBracelessScript(obj)) return scriptMarker(obj.id);
  return objectMarker(obj.id);
}

function isTableRuleModifier(obj: LatexObject): boolean {
  return obj.kind === "word" && (obj.text === "\\hline" || obj.text === "\\hdashline");
}

export interface EnvCell {
  index: number;
  objects: LatexObject[];
  startOffset: number;
  separatorAfter?: LatexObject;
  isTrailingTableRule: boolean;
  isVisuallyEmpty: boolean;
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

export type TextSlotSegment =
  | { kind: "space"; offset: number }
  | { kind: "child"; child: LatexObject };

/**
 * Enumerates a text-mode slot (`\text{...}`) as strictly ordered single-character spaces
 * interleaved with its child syntax objects.
 */
export function collectTextSlotSegments(slot: Slot): TextSlotSegment[] {
  const segments: TextSlotSegment[] = [];
  let cursor = slot.bodyFrom;

  const pushSpaces = (from: number, to: number): void => {
    for (let pos = from; pos < to; pos++) {
      segments.push({ kind: "space", offset: pos });
    }
  };

  for (const child of slot.children) {
    if (child.coreFrom > cursor) pushSpaces(cursor, child.coreFrom);
    segments.push({ kind: "child", child });
    cursor = child.to;
  }

  if (slot.bodyTo > cursor) pushSpaces(cursor, slot.bodyTo);
  return segments;
}
