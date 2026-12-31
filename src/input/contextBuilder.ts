import { isInsideUnclosedNonMathScope, tokenizeMath } from "../parser/tokenizer";
import { LatexObject, MathTree, Slot } from "../parser/types";
import { isCommandPrefix, isKnownCommand } from "./commandCatalog";
import { ExpandedTemplate, InputRuleContext, InputRuleHelpers } from "./types";

/**
 * Splits `text` into `{ before, key }` where `key` is the final Unicode code point
 * (preserving a trailing UTF-16 surrogate pair as a single 2-unit `key`).
 */
export function splitLastCodePoint(text: string): { before: string; key: string } {
  const len = text.length;
  if (len === 0) return { before: "", key: "" };
  if (len >= 2) {
    const hi = text.charCodeAt(len - 2);
    const lo = text.charCodeAt(len - 1);
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
      return { before: text.slice(0, len - 2), key: text.slice(len - 2) };
    }
  }
  return { before: text.slice(0, len - 1), key: text.slice(len - 1) };
}

const MAX_TABSTOP_DIGITS = 6;

function hasEvenPrecedingBackslashes(str: string, index: number): boolean {
  let backslashes = 0;
  for (let j = index - 1; j >= 0 && str[j] === "\\"; j--) backslashes++;
  return backslashes % 2 === 0;
}

/**
 * Parses an unescaped tabstop placeholder at `str[index] === "$"`:
 * - `$0` -> `{ stopIndex: 0, end: index + 2 }`
 * - `${N}` (non-negative integer up to 6 digits) -> `{ stopIndex: N, end: closeBrace + 1 }`
 * Escaped forms (`\$0`, `\${1}`) or non-numeric braces (`${foo}`) return `null`.
 */
export function parseTabstopMarker(
  str: string,
  index: number
): { stopIndex: number; end: number } | null {
  if (str[index] !== "$" || index + 1 >= str.length) return null;
  if (!hasEvenPrecedingBackslashes(str, index)) return null;

  const next = str[index + 1];
  if (next === "0") {
    return { stopIndex: 0, end: index + 2 };
  }
  if (next === "{") {
    let end = index + 2;
    while (
      end < str.length &&
      end - (index + 2) < MAX_TABSTOP_DIGITS &&
      str[end] >= "0" &&
      str[end] <= "9"
    ) {
      end++;
    }
    if (end > index + 2 && str[end] === "}") {
      return { stopIndex: Number(str.slice(index + 2, end)), end: end + 1 };
    }
  }
  return null;
}

/**
 * Finalizes an expanded template string and numeric stop map into `{ insert, cursorOffset, nextCursorOffsets? }`.
 * Stops are ordered ascending by index (`0 < 1 < 2 < ...`); consecutive duplicate offsets are deduplicated,
 * and `nextCursorOffsets` is omitted when only zero or one distinct stop exists.
 */
export function finalizeExpandedStops(
  insert: string,
  stops: ReadonlyMap<number, number>
): ExpandedTemplate {
  if (stops.size === 0) {
    return { insert, cursorOffset: insert.length };
  }
  const orderedKeys = Array.from(stops.keys()).sort((a, b) => a - b);
  const cursorOffset = stops.get(orderedKeys[0])!;
  if (orderedKeys.length === 1) {
    return { insert, cursorOffset };
  }

  const nextCursorOffsets: number[] = [];
  let prev = cursorOffset;
  for (let k = 1; k < orderedKeys.length; k++) {
    const pos = stops.get(orderedKeys[k])!;
    if (pos !== prev) {
      nextCursorOffsets.push(pos);
      prev = pos;
    }
  }

  return nextCursorOffsets.length > 0
    ? { insert, cursorOffset, nextCursorOffsets }
    : { insert, cursorOffset };
}

/**
 * Expands unescaped `$0` and `${N}` (`N >= 0`) caret/tabstop placeholders inside a replacement template.
 * Escaped `\$0` / `\${N}` remain literal; repeated indices keep only their first occurrence.
 */
export function expandTemplate(tpl: string): ExpandedTemplate {
  let out = "";
  const stops = new Map<number, number>();
  let i = 0;

  while (i < tpl.length) {
    if (tpl[i] === "$" && i + 1 < tpl.length) {
      const marker = parseTabstopMarker(tpl, i);
      if (marker) {
        if (!stops.has(marker.stopIndex)) stops.set(marker.stopIndex, out.length);
        i = marker.end;
        continue;
      }
    }
    out += tpl[i];
    i++;
  }

  return finalizeExpandedStops(out, stops);
}

const DEFAULT_HELPERS: InputRuleHelpers = {
  isKnownCommand,
  isCommandPrefix,
  expandTemplate,
};

function findDeepestSlot(objects: readonly LatexObject[], relPos: number): Slot | null {
  let list = objects;
  let deepest: Slot | null = null;

  while (true) {
    let descended = false;
    for (const obj of list) {
      if (obj.kind !== "bracket") continue;
      if (relPos < obj.coreFrom || relPos > obj.coreTo) continue;

      for (const slot of obj.slots) {
        const slotStart = slot.mode === "math" ? slot.openCoreTo : slot.bodyFrom;
        if (relPos >= slotStart && relPos <= slot.bodyTo) {
          deepest = slot;
          list = slot.children;
          descended = true;
          break;
        }
      }
      if (descended) break;
    }
    if (!descended) break;
  }

  return deepest;
}

function findPrevObject(list: readonly LatexObject[], relPos: number): LatexObject | null {
  let prev: LatexObject | null = null;
  for (const obj of list) {
    if (obj.to <= relPos || obj.coreTo <= relPos) {
      prev = obj;
    } else if (obj.coreFrom >= relPos) {
      break;
    }
  }
  return prev;
}

function isInNonMathSlot(before: string, tree: MathTree | null, relPos: number): boolean {
  if (tree) {
    for (const obj of tree.allObjects) {
      if (obj.kind !== "bracket") continue;
      for (const slot of obj.slots) {
        if (slot.mode !== "math" && relPos >= slot.bodyFrom && relPos <= slot.bodyTo) {
          return true;
        }
      }
    }
  }
  return isInsideUnclosedNonMathScope(before);
}

const UNESCAPED_CMD_TAIL_RE = /(?:^|[^\\])(?:\\\\)*\\([a-zA-Z]*)$/;

function isTypingEnvName(before: string): boolean {
  return /\\(?:begin|end)\s*\{[a-zA-Z0-9*]*$/.test(before);
}

function isTypingCommand(before: string, key: string): boolean {
  const match = UNESCAPED_CMD_TAIL_RE.exec(before);
  if (!match) return false;
  const letters = match[1];
  // Bare unescaped `\`: any typed character begins `\cmd` or a control symbol (`\_`, `\^`, `\/`).
  if (letters.length === 0) return key.length > 0;
  // Inside `\[a-zA-Z]+`: only letters extend the command name; operators like `_`, `^`, `/` end it.
  if (/^[a-zA-Z]/.test(key)) return true;
  // `\left/` and `\right/` form single delimiter tokens in `tokenizeMath`.
  if (key === "/" && (letters === "left" || letters === "right")) return true;
  return false;
}

/**
 * Returns true when `matchStart` falls strictly inside an existing backslash-prefixed
 * token (e.g. `\sm`, `\;`, `\|`, `\left|`) in `before`, which would slice off the `\` prefix.
 */
export function slicesBackslashToken(before: string, matchStart: number): boolean {
  if (matchStart <= 0 || matchStart >= before.length) return false;
  const lineStart = before.lastIndexOf("\n", matchStart - 1) + 1;
  const relStart = matchStart - lineStart;
  const tokens = tokenizeMath(before.slice(lineStart));
  for (const tok of tokens) {
    if (tok.from >= relStart) break;
    if (tok.to > relStart && tok.text.startsWith("\\")) {
      return true;
    }
  }
  return false;
}

export interface ContextBuildParams {
  key: string;
  before: string;
  after: string;
  inMath: boolean;
  inBlockMath: boolean;
  inCode: boolean;
  tree: MathTree | null;
  relPos: number;
  helpers?: InputRuleHelpers | null;
}

/**
 * Builds the read-only `InputRuleContext` shared uniformly by text, regex, and JS rules.
 */
export function buildRuleContext(params: ContextBuildParams): InputRuleContext {
  const { key, before, after, inMath, inBlockMath, inCode, tree, relPos, helpers } = params;
  const currentSlot = tree ? findDeepestSlot(tree.roots, relPos) : null;
  const containerList = currentSlot ? currentSlot.children : tree?.roots ?? [];
  const prevObject = tree ? findPrevObject(containerList, relPos) : null;

  return {
    key,
    before,
    text: before + key,
    after,
    inMath,
    inBlockMath,
    inCode,
    inTextMode: inMath ? isInNonMathSlot(before, tree, relPos) : false,
    inCommandTyping: inMath ? isTypingCommand(before, key) : false,
    inEnvName: inMath ? isTypingEnvName(before) : false,
    tree,
    relPos,
    prevObject,
    currentSlot,
    helpers: helpers ?? DEFAULT_HELPERS,
  };
}
