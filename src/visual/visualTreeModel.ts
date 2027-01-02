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

/** Command brackets that are valid inside MathJax text mode (`\text{...}`). */
export const TEXT_MODE_COMPATIBLE_COMMANDS: ReadonlySet<string> = new Set([
  "\\text",
  "\\textrm",
  "\\textbf",
  "\\textit",
  "\\textsf",
  "\\texttt",
  "\\textup",
  "\\textnormal",
  "\\emph",
  "\\mbox",
  "\\hbox",
  "\\textcolor",
  "\\colorbox",
  "\\fcolorbox",
  "\\class",
  "\\style",
  "\\cssId",
  "\\href",
  "\\phantom",
  "\\hphantom",
  "\\vphantom",
  "\\smash",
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

/**
 * Returns true when `node` can be structurally rendered and descended inside a text slot (`\text{...}`).
 * Math-only structures (`\frac`, `\left...\right`, environments, scripts, sized delimiters) return false
 * so all visual layers treat them uniformly as raw literal objects.
 */
export function isTextModeCompatibleBracket(node: BracketObject, source: string): boolean {
  if (node.subtype === "group") return true;
  if (node.subtype === "delim") {
    if (!isPlainSplitDelim(node, source)) return false;
    const openRaw = source.slice(node.slots[0].openFrom, node.slots[0].openCoreTo);
    return !/^\\[bB]ig/.test(openRaw);
  }
  if (node.subtype === "cmd") {
    return node.name !== undefined && TEXT_MODE_COMPATIBLE_COMMANDS.has(node.name);
  }
  return false;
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

export function isTagCommandBracket(obj: LatexObject): boolean {
  return (
    obj.kind === "bracket" &&
    obj.subtype === "cmd" &&
    (obj.name === "\\tag" || obj.name === "\\tag*")
  );
}

export function isInvisibleModifier(obj: LatexObject): boolean {
  return (
    isColorSwitchBracket(obj) ||
    isTagCommandBracket(obj) ||
    (obj.kind === "word" && INVISIBLE_MODIFIER_COMMANDS.has(obj.text))
  );
}

export function isMiddleDelimWord(obj: LatexObject): boolean {
  return obj.kind === "word" && obj.text.startsWith("\\middle") && obj.text.length > "\\middle".length;
}

export function isAttachedPrime(obj: LatexObject): boolean {
  return obj.kind === "atom" && obj.text === "'" && Boolean(obj.host);
}

/**
 * Returns the DOM marker class rendered for a visible `obj` at its `start` or `end` edge.
 */
export function getVisibleEdgeMarker(
  obj: LatexObject,
  source: string,
  edge: "start" | "end"
): string {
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

/**
 * Returns the DOM marker class rendered for `obj` at its `start` or `end` edge, or
 * `undefined` when `obj` emits no standalone marker element (invisible modifiers,
 * environment separators, and `\middle` delimiters inside `\left...\right`).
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
  return getVisibleEdgeMarker(obj, source, edge);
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
 * cells that require a placeholder while excluding trailing `\hline`/`\hdashline`-only rows
 * that follow a prior row (`index > 0`).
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
    const cellIdx = index++;
    const hasVisible = curObjects.some((o) => !isInvisibleModifier(o) && !isMiddleDelimWord(o));
    const isTrailingTableRule =
      cellIdx > 0 &&
      separatorAfter === undefined &&
      curObjects.length > 0 &&
      curObjects.every(isTableRuleModifier);
    cells.push({
      index: cellIdx,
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
  | { kind: "space"; offset: number; endOffset: number }
  | { kind: "child"; child: LatexObject };

/**
 * Enumerates a text-mode slot (`\text{...}`) as strictly ordered whitespace segments
 * (coalescing `\r\n` into a single segment) interleaved with its child syntax objects.
 */
export function collectTextSlotSegments(slot: Slot, source?: string): TextSlotSegment[] {
  const segments: TextSlotSegment[] = [];
  let cursor = slot.bodyFrom;

  const pushSpaces = (from: number, to: number): void => {
    for (let pos = from; pos < to; pos++) {
      if (source && source[pos] === "\r" && pos + 1 < to && source[pos + 1] === "\n") {
        segments.push({ kind: "space", offset: pos, endOffset: pos + 2 });
        pos++;
      } else {
        segments.push({ kind: "space", offset: pos, endOffset: pos + 1 });
      }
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
