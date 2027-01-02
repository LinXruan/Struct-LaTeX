import { BracketObject, LatexObject, Slot } from "../parser/types";
import {
  collectTextSlotSegments,
  getVisibleEdgeMarker,
  isEnvSeparator,
  isInvisibleModifier,
  isMiddleDelimWord,
  isPlainSplitDelim,
  isTagCommandBracket,
  isTextModeCompatibleBracket,
  objectMarker,
  placeholderMarker,
  splitSeparatedCells,
  textSpaceMarker,
} from "./visualTreeModel";

export interface VisualSlotContext {
  inEnv: boolean;
  inLeftRight: boolean;
}

export const ROOT_SLOT_CONTEXT: VisualSlotContext = {
  inEnv: false,
  inLeftRight: false,
};

export function getChildSlotContext(node: BracketObject, source: string): VisualSlotContext {
  return {
    inEnv: node.subtype === "env",
    inLeftRight: node.subtype === "delim" && !isPlainSplitDelim(node, source),
  };
}

export type VisualMathItem =
  | { kind: "invisible"; obj: LatexObject }
  | { kind: "middle"; obj: LatexObject }
  | {
      kind: "visible";
      obj: LatexObject;
      startMarker: string;
      endMarker: string;
      isRawLiteral: boolean;
    };

export interface VisualCellPlan {
  slotKey: string;
  items: VisualMathItem[];
  emptyOffset: number;
  separatorAfter?: LatexObject;
  isTrailingTableRule: boolean;
  isVisuallyEmpty: boolean;
  placeholderMarker?: string;
}

export interface VisualMathSlotPlan {
  mode: "math";
  slotKey: string;
  hasSeparators: boolean;
  cells: VisualCellPlan[];
}

export type VisualTextItem =
  | { kind: "space"; from: number; to: number; marker: string }
  | { kind: "invisible"; obj: LatexObject }
  | { kind: "bracket"; node: BracketObject; startMarker: string; endMarker: string }
  | { kind: "atom_or_word"; obj: LatexObject; marker: string; isRawBracket: boolean };

export interface VisualTextSlotPlan {
  mode: "text";
  slotKey: string;
  items: VisualTextItem[];
  emptyOffset: number;
  isVisuallyEmpty: boolean;
  placeholderMarker?: string;
}

function projectMathItems(
  objects: readonly LatexObject[],
  inLeftRight: boolean,
  source: string
): VisualMathItem[] {
  const items: VisualMathItem[] = [];
  for (const obj of objects) {
    if (isInvisibleModifier(obj)) {
      items.push({ kind: "invisible", obj });
      continue;
    }
    if (isMiddleDelimWord(obj)) {
      if (inLeftRight) {
        items.push({ kind: "middle", obj });
      } else {
        const marker = objectMarker(obj.id);
        items.push({
          kind: "visible",
          obj,
          startMarker: marker,
          endMarker: marker,
          isRawLiteral: true,
        });
      }
      continue;
    }
    items.push({
      kind: "visible",
      obj,
      startMarker: getVisibleEdgeMarker(obj, source, "start"),
      endMarker: getVisibleEdgeMarker(obj, source, "end"),
      isRawLiteral: false,
    });
  }
  return items;
}

function buildCellPlan(
  cellSlotKey: string,
  objects: readonly LatexObject[],
  startOffset: number,
  inLeftRight: boolean,
  source: string,
  isTrailingTableRule: boolean,
  separatorAfter?: LatexObject
): VisualCellPlan {
  const items = projectMathItems(objects, inLeftRight, source);
  const hasVisible = items.some((it) => it.kind === "visible");
  const isVisuallyEmpty = !hasVisible && !isTrailingTableRule;
  const emptyOffset = objects.length > 0 ? objects[objects.length - 1].to : startOffset;

  return {
    slotKey: cellSlotKey,
    items,
    emptyOffset,
    separatorAfter,
    isTrailingTableRule,
    isVisuallyEmpty,
    placeholderMarker: isVisuallyEmpty ? placeholderMarker(cellSlotKey) : undefined,
  };
}

/**
 * Single visual projection IR for a math-mode object list (root or slot).
 * Unifies separator cells, invisible modifiers, `\middle` scoping, and empty-slot placeholders
 * so `renderTexBuilder`, `caretModel`, and `selectionOps` emit identical DOM markers.
 */
export function planVisualMathList(
  objects: readonly LatexObject[],
  slotKey: string,
  emptyOffset: number,
  ctx: VisualSlotContext,
  source: string
): VisualMathSlotPlan {
  const hasSeparators = objects.some((o) => isEnvSeparator(o, ctx.inEnv));
  if (!hasSeparators) {
    return {
      mode: "math",
      slotKey,
      hasSeparators: false,
      cells: [buildCellPlan(slotKey, objects, emptyOffset, ctx.inLeftRight, source, false)],
    };
  }

  const cells = splitSeparatedCells(objects, emptyOffset, ctx.inEnv).map((cell) =>
    buildCellPlan(
      `${slotKey}-c${cell.index}`,
      cell.objects,
      cell.startOffset,
      ctx.inLeftRight,
      source,
      cell.isTrailingTableRule,
      cell.separatorAfter
    )
  );

  return { mode: "math", slotKey, hasSeparators: true, cells };
}

/**
 * Single visual projection IR for a text-mode slot (`\text{...}`).
 * Keeps invisible modifiers unwrapped, restricts nested descent to text-mode-compatible brackets,
 * coalesces `\r\n` spaces, and emits a placeholder whenever no visible items exist.
 */
export function planVisualTextSlot(
  slot: Slot,
  slotKey: string,
  source: string
): VisualTextSlotPlan {
  const items: VisualTextItem[] = [];

  for (const seg of collectTextSlotSegments(slot, source)) {
    if (seg.kind === "space") {
      items.push({
        kind: "space",
        from: seg.offset,
        to: seg.endOffset,
        marker: textSpaceMarker(slotKey, seg.offset),
      });
      continue;
    }

    const child = seg.child;
    if (isInvisibleModifier(child) && !isTagCommandBracket(child)) {
      items.push({ kind: "invisible", obj: child });
      continue;
    }

    if (child.kind === "bracket") {
      if (isTextModeCompatibleBracket(child, source)) {
        items.push({
          kind: "bracket",
          node: child,
          startMarker: getVisibleEdgeMarker(child, source, "start"),
          endMarker: getVisibleEdgeMarker(child, source, "end"),
        });
      } else {
        items.push({
          kind: "atom_or_word",
          obj: child,
          marker: objectMarker(child.id),
          isRawBracket: true,
        });
      }
      continue;
    }

    items.push({
      kind: "atom_or_word",
      obj: child,
      marker: objectMarker(child.id),
      isRawBracket: false,
    });
  }

  const hasVisible = items.some((it) => it.kind !== "invisible");
  const isVisuallyEmpty = !hasVisible;
  const emptyOffset =
    slot.children.length > 0 ? slot.children[slot.children.length - 1].to : slot.bodyFrom;

  return {
    mode: "text",
    slotKey,
    items,
    emptyOffset,
    isVisuallyEmpty,
    placeholderMarker: isVisuallyEmpty ? placeholderMarker(slotKey) : undefined,
  };
}
