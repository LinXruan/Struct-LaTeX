import { LatexObject, MathTree, Slot } from "../parser/types";
import { parseBracelessScript } from "./bracelessNormalizer";
import {
  isEnvSeparator,
  isInvisibleModifier,
  objectMarker,
  placeholderMarker,
  scriptMarker,
  splitSeparatedCells,
  textSpaceMarker,
} from "./caretModel";
import { isRawFirstSlot, resolveContainerSpan } from "./selectionModel";

export interface VisualSelectionRun {
  startOffset: number;
  endOffset: number;
  markers: string[];
}

/**
 * Resolves the exact deletion span for a visual selection `[selFrom, selTo]`, absorbing any
 * dangling trailing separator whitespace owned by the immediate preceding sibling when the
 * selection removes through the end of its container (preventing `$a + $` inline breakage).
 */
export function resolveSelectionDeleteSpan(
  tree: MathTree,
  selFrom: number,
  selTo: number
): { from: number; to: number } | null {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return null;

  const { container, firstIdx, lastIdx } = resolved;
  let from = container.units[firstIdx].from;
  const to = container.units[lastIdx].to;

  if (!container.textMode && lastIdx === container.units.length - 1 && firstIdx > 0) {
    const prevObjs = container.units[firstIdx - 1].objects;
    const prevLast = prevObjs[prevObjs.length - 1];
    if (prevLast && prevLast.coreTo < prevLast.to) {
      from = prevLast.coreTo;
    }
  }

  return { from, to };
}

/**
 * Resolves the exact replacement span for typing/pasting over a visual selection:
 * in math mode preserves the final unit's trailing separator whitespace so replacing
 * `\sin` in `\sin x` with `\cos` produces `\cos x` instead of `\cosx`.
 */
export function resolveSelectionReplaceSpan(
  tree: MathTree,
  selFrom: number,
  selTo: number
): { from: number; to: number } | null {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return null;

  const { container, firstIdx, lastIdx } = resolved;
  const from = container.units[firstIdx].from;
  let to = container.units[lastIdx].to;

  if (!container.textMode) {
    const lastObjs = container.units[lastIdx].objects;
    const lastObj = lastObjs[lastObjs.length - 1];
    if (lastObj && lastObj.coreTo >= from && lastObj.coreTo < to) {
      to = lastObj.coreTo;
    }
  }

  return { from, to };
}

/**
 * Extracts clean LaTeX source text for clipboard copy/cut from a normalized visual selection.
 */
export function extractSelectionLatex(tree: MathTree, selFrom: number, selTo: number): string {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return tree.source.slice(Math.min(selFrom, selTo), Math.max(selFrom, selTo));

  const from = resolved.container.units[resolved.firstIdx].from;
  const to = resolved.container.units[resolved.lastIdx].to;
  const raw = tree.source.slice(from, to);
  if (resolved.container.textMode) return raw;
  return raw.replace(/[ \t]+$/, "");
}

function collectObjectTreeMarkers(obj: LatexObject, inEnv: boolean, out: string[]): void {
  if (isInvisibleModifier(obj) || isEnvSeparator(obj, inEnv)) return;
  if (obj.kind === "atom" && obj.text === "'" && obj.host) return;

  if (obj.kind === "bracket") {
    out.push(obj.subtype === "script" ? scriptMarker(obj.id) : objectMarker(obj.id));
    const skipFirst = isRawFirstSlot(obj);
    const childInEnv = obj.subtype === "env";
    for (let s = 0; s < obj.slots.length; s++) {
      if (skipFirst && s === 0) continue;
      collectSlotTreeMarkers(obj.slots[s], `${obj.id}:${s}`, childInEnv, out);
    }
    return;
  }

  if (parseBracelessScript(obj)) {
    out.push(scriptMarker(obj.id));
    return;
  }

  out.push(objectMarker(obj.id));
}

function collectSlotTreeMarkers(
  slot: Slot,
  slotKey: string,
  inEnv: boolean,
  out: string[]
): void {
  if (slot.textMode) {
    if (slot.bodyFrom === slot.bodyTo) {
      out.push(placeholderMarker(slotKey));
      return;
    }
    let cursor = slot.bodyFrom;
    for (const child of slot.children) {
      for (let pos = cursor; pos < child.coreFrom; pos++) {
        out.push(textSpaceMarker(slotKey, pos));
      }
      collectObjectTreeMarkers(child, false, out);
      cursor = child.to;
    }
    for (let pos = cursor; pos < slot.bodyTo; pos++) {
      out.push(textSpaceMarker(slotKey, pos));
    }
    return;
  }

  if (slot.children.length === 0) {
    out.push(placeholderMarker(slotKey));
    return;
  }

  if (slot.children.some((o) => isEnvSeparator(o, inEnv))) {
    for (const cell of splitSeparatedCells(slot.children, slot.bodyFrom, inEnv)) {
      if (cell.isVisuallyEmpty) {
        out.push(placeholderMarker(`${slotKey}-c${cell.index}`));
      }
      for (const child of cell.objects) {
        collectObjectTreeMarkers(child, false, out);
      }
    }
    return;
  }

  for (const child of slot.children) {
    collectObjectTreeMarkers(child, false, out);
  }
}

/**
 * Splits a normalized visual selection into visual row runs (broken at `\\`) and collects
 * all annotated DOM marker classes (including bracket descendants) for tight highlight rendering.
 */
export function collectSelectedVisualRuns(
  tree: MathTree,
  selFrom: number,
  selTo: number
): VisualSelectionRun[] {
  const resolved = resolveContainerSpan(tree, selFrom, selTo);
  if (!resolved) return [];

  const { container, firstIdx, lastIdx } = resolved;
  const runs: VisualSelectionRun[] = [];
  let curStart = -1;
  let curEnd = -1;
  let curMarkers: string[] = [];

  const flush = (): void => {
    if (curStart !== -1 && curEnd > curStart) {
      runs.push({ startOffset: curStart, endOffset: curEnd, markers: curMarkers });
    }
    curStart = -1;
    curEnd = -1;
    curMarkers = [];
  };

  for (let i = firstIdx; i <= lastIdx; i++) {
    const unit = container.units[i];
    if (unit.isAlignBreak) {
      flush();
      continue;
    }
    if (curStart === -1) curStart = unit.from;
    curEnd = unit.to;

    if (unit.spaceOffset !== undefined) {
      curMarkers.push(textSpaceMarker(container.slotKey, unit.spaceOffset));
      continue;
    }
    for (const obj of unit.objects) {
      collectObjectTreeMarkers(obj, container.inEnv, curMarkers);
    }
  }
  flush();

  if (runs.length === 0) {
    runs.push({
      startOffset: container.units[firstIdx].from,
      endOffset: container.units[lastIdx].to,
      markers: [],
    });
  }

  return runs;
}
