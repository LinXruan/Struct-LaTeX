import { BracketObject, LatexObject, MathTree } from "../parser/types";
import { CaretStop, findExactCaretStopIndex } from "./caretModel";
import {
  getChildSlotContext,
  planVisualMathList,
  ROOT_SLOT_CONTEXT,
  VisualSlotContext,
} from "./visualProjection";
import {
  isEnvSeparator,
  isInvisibleModifier,
  isMiddleDelimWord,
  isTagCommandBracket,
  isTextModeCompatibleBracket,
  splitSeparatedCells,
} from "./visualTreeModel";

export type SourcePreviewTokenCaretMode = "dim-boundary" | "hide";

export interface SourcePreviewCaretResolution {
  readonly stop: CaretStop;
  /** True when the source cursor sits inside a token/header/delimiter/comment/modifier and snapped to a boundary. */
  readonly approx: boolean;
}

function isPosInMathGapComment(source: string, gapFrom: number, relPos: number): boolean {
  for (let i = relPos - 1; i >= gapFrom; i--) {
    const ch = source[i];
    if (ch === "\n" || ch === "\r") return false;
    if (ch === "%") {
      let backslashes = 0;
      for (let b = i - 1; b >= gapFrom && source[b] === "\\"; b--) {
        backslashes++;
      }
      if (backslashes % 2 === 0) return true;
    }
  }
  return false;
}

function isHiddenInSlotList(
  objects: readonly LatexObject[],
  relPos: number,
  source: string,
  inTextMode: boolean,
  slotStart: number,
  slotEnd: number,
  ctx: VisualSlotContext
): boolean {
  if (!inTextMode && ctx.inLeftRight) {
    const plan = planVisualMathList(objects, "", slotStart, ctx, source);
    let prevSepCoreTo: number | undefined;
    for (let c = 0; c < plan.cells.length; c++) {
      const cell = plan.cells[c];
      const cellLeadFrom = c === 0 ? slotStart : (prevSepCoreTo ?? cell.emptyOffset);
      const cellTailTo = cell.separatorAfter ? cell.separatorAfter.coreFrom : slotEnd;
      prevSepCoreTo = cell.separatorAfter?.coreTo;
      if (!cell.isVisuallyEmpty || relPos < cellLeadFrom || relPos > cellTailTo) continue;
      let lastMiddleCoreFrom = -1;
      for (const item of cell.items) {
        if (item.kind === "middle") lastMiddleCoreFrom = item.obj.coreFrom;
      }
      if (lastMiddleCoreFrom !== -1 && relPos <= lastMiddleCoreFrom) {
        return true;
      }
    }
  }

  let cursor = slotStart;
  for (const obj of objects) {
    if (relPos <= obj.coreFrom) {
      return !inTextMode && isPosInMathGapComment(source, cursor, relPos);
    }

    if (relPos < obj.coreTo) {
      const isInvisible = isInvisibleModifier(obj) && !(inTextMode && isTagCommandBracket(obj));
      if (isInvisible || isMiddleDelimWord(obj)) {
        return true;
      }
      if (obj.kind === "bracket" && (!inTextMode || isTextModeCompatibleBracket(obj, source))) {
        const childCtx = getChildSlotContext(obj, source);
        for (let s = 0; s < obj.slots.length; s++) {
          const slot = obj.slots[s];
          if (slot.mode === "raw") continue;
          const childStart = slot.mode === "math" ? slot.openCoreTo : slot.bodyFrom;
          if (relPos >= childStart && relPos <= slot.bodyTo) {
            return isHiddenInSlotList(
              slot.children,
              relPos,
              source,
              slot.mode === "text",
              childStart,
              slot.bodyTo,
              childCtx
            );
          }
        }
      }
      return false;
    }

    cursor = obj.coreTo;
  }

  return !inTextMode && relPos <= slotEnd && isPosInMathGapComment(source, cursor, relPos);
}

/**
 * Returns true when `relPos` lies inside non-rendered hidden syntax folded into an adjacent
 * visual caret stop: math `%` line comments, interior of invisible modifiers (`\limits`,
 * `\color{...}`, `\tag{...}`, `\displaystyle`, etc.) or `\middle` delimiters, or before a
 * `\middle` delimiter in a visually empty `\left...\right` cell.
 */
export function isPosInsideHiddenSyntax(tree: MathTree, relPos: number): boolean {
  const clamped = Math.max(0, Math.min(tree.source.length, relPos));
  return isHiddenInSlotList(
    tree.roots,
    clamped,
    tree.source,
    false,
    0,
    tree.source.length,
    ROOT_SLOT_CONTEXT
  );
}

function hasTrailingNonVisibleItemBefore(
  objects: readonly LatexObject[],
  relPos: number
): boolean {
  const last = objects[objects.length - 1];
  if (!last || relPos < last.coreTo) return false;
  return isInvisibleModifier(last) || isMiddleDelimWord(last);
}

function resolveNonBracketBoundaryOffset(
  objects: readonly LatexObject[],
  idx: number,
  inTextMode: boolean,
  inEnv: boolean,
  parentBracket?: BracketObject
): number {
  const obj = objects[idx];
  if (inTextMode || !isMiddleDelimWord(obj)) return obj.coreFrom;
  for (let prev = idx - 1; prev >= 0; prev--) {
    const candidate = objects[prev];
    if (isInvisibleModifier(candidate) || isMiddleDelimWord(candidate)) continue;
    if (isEnvSeparator(candidate, inEnv)) return candidate.coreFrom;
    return candidate.to;
  }
  return parentBracket ? parentBracket.coreFrom : obj.coreFrom;
}

function resolveEnclosingBoundaryOffset(
  objects: readonly LatexObject[],
  relPos: number,
  source: string,
  inTextMode: boolean,
  slotBodyFrom: number,
  slotBodyTo: number,
  inEnv: boolean,
  parentBracket?: BracketObject
): number | null {
  if (!inTextMode) {
    const cells = splitSeparatedCells(objects, slotBodyFrom, inEnv);
    if (cells.length >= 2) {
      const lastCell = cells[cells.length - 1];
      const prevSep = cells[cells.length - 2].separatorAfter;
      if (
        lastCell.isTrailingTableRule &&
        prevSep &&
        relPos >= prevSep.coreTo &&
        relPos <= slotBodyTo
      ) {
        return parentBracket ? parentBracket.coreTo : prevSep.coreFrom;
      }
    }
  }

  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];
    if (relPos < obj.coreFrom || relPos > obj.coreTo) continue;
    if (obj.kind !== "bracket") {
      return resolveNonBracketBoundaryOffset(objects, i, inTextMode, inEnv, parentBracket);
    }
    if (inTextMode && !isTextModeCompatibleBracket(obj, source)) return obj.coreFrom;

    const childInEnv = obj.subtype === "env";
    const slots = obj.slots;
    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s];
      if (slot.mode === "raw") {
        if (relPos >= slot.openFrom && relPos <= slot.closeTo) return obj.coreFrom;
        continue;
      }
      const slotStart = slot.mode === "math" ? slot.openCoreTo : slot.bodyFrom;
      if (relPos >= slotStart && relPos <= slot.bodyTo) {
        const nested = resolveEnclosingBoundaryOffset(
          slot.children,
          relPos,
          source,
          slot.mode === "text",
          slot.bodyFrom,
          slot.bodyTo,
          childInEnv,
          obj
        );
        if (nested !== null) return nested;
        if (relPos > slot.bodyFrom && hasTrailingNonVisibleItemBefore(slot.children, relPos)) {
          return obj.coreTo;
        }
        return obj.coreFrom;
      }
      if (s + 1 < slots.length) {
        const nextSlot = slots[s + 1];
        const nextStart = nextSlot.mode === "math" ? nextSlot.openCoreTo : nextSlot.bodyFrom;
        if (relPos > slot.bodyTo && relPos < nextStart) {
          return slot.bodyTo;
        }
      }
    }

    const lastSlot = slots[slots.length - 1];
    if (lastSlot && relPos > lastSlot.bodyTo) return obj.coreTo;
    return obj.coreFrom;
  }
  return null;
}

/**
 * Maps an arbitrary raw source offset `relPos` inside `tree` to a visual `CaretStop`:
 * - Exact stop / whitespace-interval matches outside hidden syntax return `{ stop, approx: false }`.
 * - Positions strictly inside tokens, command headers, delimiters, raw slots, comments,
 *   invisible modifiers, or trailing table rules either return `null` (`mode === "hide"`) or
 *   snap structurally to the enclosing object's outer boundary (`mode === "dim-boundary"`).
 */
export function resolveSourcePreviewCaret(
  tree: MathTree,
  stops: readonly CaretStop[],
  relPos: number,
  mode: SourcePreviewTokenCaretMode
): SourcePreviewCaretResolution | null {
  if (stops.length === 0) return null;

  const clamped = Math.max(0, Math.min(tree.source.length, relPos));
  const exactIdx = findExactCaretStopIndex(stops, clamped);
  const hidden = isPosInsideHiddenSyntax(tree, clamped);
  if (exactIdx !== -1 && !hidden) {
    return { stop: stops[exactIdx], approx: false };
  }
  if (mode === "hide") return null;
  if (exactIdx !== -1) {
    return { stop: stops[exactIdx], approx: true };
  }

  const boundaryOffset = resolveEnclosingBoundaryOffset(
    tree.roots,
    clamped,
    tree.source,
    false,
    0,
    tree.source.length,
    false
  );
  if (boundaryOffset === null) return null;

  const snappedIdx = findExactCaretStopIndex(stops, boundaryOffset);
  return snappedIdx !== -1 ? { stop: stops[snappedIdx], approx: true } : null;
}
