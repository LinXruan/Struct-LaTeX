import { SIZED_DELIM_PREFIXES } from "./commandTable";
import { AtomObject, BracketObject, LatexObject, MathTree, WordObject } from "./types";

export type AutoDelimDirection = "expand" | "shrink" | "both";

export interface AutoDelimEdit {
  from: number;
  to: number;
  insert: string;
}

const TALL_WORD_COMMANDS = new Set([
  "\\sum",
  "\\prod",
  "\\coprod",
  "\\int",
  "\\iint",
  "\\iiint",
  "\\iiiint",
  "\\oint",
  "\\oiint",
  "\\oiiint",
  "\\bigcup",
  "\\bigcap",
  "\\bigoplus",
  "\\bigotimes",
  "\\bigsqcup",
  "\\bigvee",
  "\\bigwedge",
  "\\biguplus",
  "\\bigodot",
  "∑",
  "∏",
  "∫",
  "∬",
  "∭",
  "∮",
]);

const TALL_CMD_BRACKETS = new Set([
  "\\frac",
  "\\dfrac",
  "\\tfrac",
  "\\cfrac",
  "\\binom",
  "\\dbinom",
  "\\tbinom",
  "\\overset",
  "\\underset",
  "\\stackrel",
  "\\substack",
  "\\overbrace",
  "\\underbrace",
]);

interface AutoDelimPair {
  readonly plainOpen: string;
  readonly plainClose: string;
  readonly leftDelim: string;
  readonly rightDelim: string;
}

const NORM_PAIR: AutoDelimPair = {
  plainOpen: "\\|",
  plainClose: "\\|",
  leftDelim: "\\|",
  rightDelim: "\\|",
};

const AUTO_DELIM_PAIRS: readonly AutoDelimPair[] = [
  { plainOpen: "(", plainClose: ")", leftDelim: "(", rightDelim: ")" },
  { plainOpen: "|", plainClose: "|", leftDelim: "|", rightDelim: "|" },
  NORM_PAIR,
];

interface MatchedAutoDelim {
  state: "plain" | "sized";
  pair: AutoDelimPair;
}

function isMiddleWord(obj: WordObject | AtomObject): boolean {
  if (obj.kind !== "word") return false;
  if (obj.text === "\\middle") return true;
  return obj.text.startsWith("\\middle") && !/[a-zA-Z]/.test(obj.text[7]);
}

function isSizedDelimWord(obj: WordObject | AtomObject): boolean {
  if (obj.kind !== "word" || !obj.text.startsWith("\\")) return false;
  let end = 1;
  while (end < obj.text.length && /[a-zA-Z]/.test(obj.text[end])) end++;
  return end > 1 && end < obj.text.length && SIZED_DELIM_PREFIXES.has(obj.text.slice(0, end));
}

function isTallLeaf(obj: WordObject | AtomObject): boolean {
  if (
    TALL_WORD_COMMANDS.has(obj.text) ||
    TALL_CMD_BRACKETS.has(obj.text) ||
    isMiddleWord(obj) ||
    isSizedDelimWord(obj)
  ) {
    return true;
  }
  return obj.dependents.some((dep) => dep.kind === "word" && dep.text === "\\limits");
}

function stripDelimPrefix(raw: string, prefix: "\\left" | "\\right"): string | null {
  if (!raw.startsWith(prefix)) return null;
  return raw.slice(prefix.length).replace(/^\s+/, "");
}

function matchAutoDelim(obj: BracketObject, source: string): MatchedAutoDelim | null {
  if (obj.subtype !== "delim" || obj.slots.length !== 1) return null;
  const slot = obj.slots[0];
  if (slot.mode !== "math") return null;

  const openText = source.slice(slot.openFrom, slot.openCoreTo);
  const closeText = source.slice(slot.bodyTo, slot.closeTo);

  if (openText === "∥" && closeText === "∥") {
    return { state: "plain", pair: NORM_PAIR };
  }

  for (const pair of AUTO_DELIM_PAIRS) {
    if (openText === pair.plainOpen && closeText === pair.plainClose) {
      return { state: "plain", pair };
    }
  }

  const leftDelim = stripDelimPrefix(openText, "\\left");
  const rightDelim = stripDelimPrefix(closeText, "\\right");
  if (leftDelim !== null && rightDelim !== null) {
    for (const pair of AUTO_DELIM_PAIRS) {
      if (leftDelim === pair.leftDelim && rightDelim === pair.rightDelim) {
        return { state: "sized", pair };
      }
    }
  }

  return null;
}

/**
 * Checks iteratively whether a list of sibling objects inside a delimiter contains any tall
 * operator/structure (including brace-less tall commands and sized delimiters) or nested visible
 * delimiter, bridging transparently through non-tall commands, bare groups, and scripts while
 * skipping non-math (`text`/`raw`) slots.
 */
export function hasTallOrNestedContent(children: readonly LatexObject[]): boolean {
  const stack: Array<readonly LatexObject[]> = [children];

  while (stack.length > 0) {
    const list = stack.pop()!;
    for (const child of list) {
      if (child.kind === "word" || child.kind === "atom") {
        if (isTallLeaf(child)) return true;
        continue;
      }

      if (child.subtype === "delim" || child.subtype === "env") {
        return true;
      }

      if (child.subtype === "cmd" && TALL_CMD_BRACKETS.has(child.name ?? "")) {
        return true;
      }

      for (const slot of child.slots) {
        if (slot.mode !== "math" || slot.children.length === 0) continue;
        stack.push(slot.children);
      }
    }
  }

  return false;
}

/**
 * Resolves auto-sizing edits for symmetric `(...)`, `|...|`, `\|...\|` (and legacy `∥...∥`
 * on expand) delimiters around `relPos`, returning edits sorted in ascending offset order.
 */
export function resolveAutoDelimSizing(
  tree: MathTree,
  relPos: number,
  direction: AutoDelimDirection = "both"
): AutoDelimEdit[] {
  if (relPos <= 0 || relPos > tree.source.length) return [];

  const allowExpand = direction === "expand" || direction === "both";
  const allowShrink = direction === "shrink" || direction === "both";
  const edits: AutoDelimEdit[] = [];
  const stack: Array<{ list: readonly LatexObject[]; forceSubtree: boolean }> = [
    { list: tree.roots, forceSubtree: false },
  ];

  while (stack.length > 0) {
    const { list, forceSubtree } = stack.pop()!;

    for (let i = 0; i < list.length; i++) {
      const obj = list[i];
      if (obj.kind !== "bracket") continue;

      const coversCursor = obj.coreFrom < relPos && relPos <= obj.coreTo;
      if (!forceSubtree && !coversCursor) continue;

      const matched = matchAutoDelim(obj, tree.source);
      if (matched) {
        const slot = obj.slots[0];
        if (matched.state === "plain" && allowExpand) {
          if (hasTallOrNestedContent(slot.children)) {
            edits.push({ from: slot.openFrom, to: slot.openCoreTo, insert: `\\left${matched.pair.leftDelim}` });
            edits.push({ from: slot.bodyTo, to: slot.closeTo, insert: `\\right${matched.pair.rightDelim}` });
          }
        } else if (matched.state === "sized" && allowShrink && coversCursor) {
          const cursorInsideDelim =
            (relPos > slot.openFrom && relPos < slot.openCoreTo) ||
            (relPos > slot.bodyTo && relPos < slot.closeTo);
          if (!cursorInsideDelim && !hasTallOrNestedContent(slot.children)) {
            edits.push({ from: slot.openFrom, to: slot.openCoreTo, insert: matched.pair.plainOpen });
            edits.push({ from: slot.bodyTo, to: slot.closeTo, insert: matched.pair.plainClose });
          }
        }
      }

      const nextForce = forceSubtree || (allowExpand && matched !== null && coversCursor);
      for (let s = obj.slots.length - 1; s >= 0; s--) {
        const slot = obj.slots[s];
        if (slot.mode !== "math" || slot.children.length === 0) continue;
        stack.push({ list: slot.children, forceSubtree: nextForce });
      }
    }
  }

  if (edits.length === 0) return [];
  edits.sort((a, b) => a.from - b.from);
  return edits;
}

/**
 * Maps a math-block-relative cursor offset across sorted non-overlapping `AutoDelimEdit`s.
 */
export function applyAutoDelimEditsToCursor(
  edits: readonly AutoDelimEdit[],
  relPos: number
): number {
  let shift = 0;
  for (const edit of edits) {
    if (edit.to <= relPos) {
      shift += edit.insert.length - (edit.to - edit.from);
    } else if (edit.from < relPos) {
      return edit.from + shift + edit.insert.length;
    }
  }
  return relPos + shift;
}

/**
 * Applies sorted `AutoDelimEdit`s to a math source string (used by unit tests).
 */
export function applyAutoDelimEditsToString(
  source: string,
  edits: readonly AutoDelimEdit[]
): string {
  if (edits.length === 0) return source;
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    out += source.slice(cursor, edit.from) + edit.insert;
    cursor = edit.to;
  }
  out += source.slice(cursor);
  return out;
}
