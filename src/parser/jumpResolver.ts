import { BracketObject, JumpSegment, LatexObject, MathTree, StructuralJumpMode } from "./types";

type JumpTask =
  | { kind: "list"; objects: readonly LatexObject[]; idx: number }
  | { kind: "seg"; coreFrom: number; coreTo: number; to: number; isSolid: boolean }
  | { kind: "extend_to"; to: number };

function pushSegment(
  segments: JumpSegment[],
  coreFrom: number,
  coreTo: number,
  to: number,
  isSolid: boolean
): void {
  if (coreTo > coreFrom) {
    segments.push({ coreFrom, coreTo, to, isSolid, solidRunFrom: coreFrom, solidRunTo: to });
  }
}

function enqueueBracketTasks(node: BracketObject, stack: JumpTask[]): void {
  const { slots } = node;
  if (slots.length === 0) {
    stack.push({ kind: "seg", coreFrom: node.coreFrom, coreTo: node.coreTo, to: node.to, isSolid: false });
    return;
  }

  // Closing segment (pushed first so it executes last)
  const lastSlot = slots[slots.length - 1];
  const closeCoreFrom = lastSlot.closeFrom ?? lastSlot.bodyTo;
  if (node.coreTo > closeCoreFrom) {
    stack.push({ kind: "seg", coreFrom: closeCoreFrom, coreTo: node.coreTo, to: node.to, isSolid: false });
  } else if (node.to > node.coreTo) {
    stack.push({ kind: "extend_to", to: node.to });
  }

  // Slots and inter-slot segments in reverse order
  for (let s = slots.length - 1; s >= 0; s--) {
    const slot = slots[s];
    if (slot.mode === "raw") {
      if (slot.bodyTo > slot.bodyFrom) {
        stack.push({ kind: "seg", coreFrom: slot.bodyFrom, coreTo: slot.bodyTo, to: slot.bodyTo, isSolid: true });
      }
    } else if (slot.children.length > 0) {
      stack.push({ kind: "list", objects: slot.children, idx: 0 });
    }

    if (s > 0) {
      const prevSlot = slots[s - 1];
      stack.push({
        kind: "seg",
        coreFrom: prevSlot.closeFrom ?? prevSlot.bodyTo,
        coreTo: slot.openCoreTo,
        to: slot.bodyFrom,
        isSolid: false,
      });
    }
  }

  // Opening segment (pushed last so it executes first)
  stack.push({
    kind: "seg",
    coreFrom: node.coreFrom,
    coreTo: slots[0].openCoreTo,
    to: slots[0].bodyFrom,
    isSolid: false,
  });
}

/**
 * Flattens the math object tree in pre-order into strictly monotonic jump segments iteratively.
 * Each segment represents an entity core `[coreFrom, coreTo)` plus its trailing whitespace `[coreTo, to]`,
 * and precomputes `solidRunFrom` / `solidRunTo` for same-level consecutive solid objects.
 */
export function collectJumpSegments(tree: MathTree): JumpSegment[] {
  const segments: JumpSegment[] = [];
  const stack: JumpTask[] = [{ kind: "list", objects: tree.roots, idx: 0 }];

  while (stack.length > 0) {
    const task = stack[stack.length - 1];

    if (task.kind === "seg") {
      stack.pop();
      pushSegment(segments, task.coreFrom, task.coreTo, task.to, task.isSolid);
      continue;
    }

    if (task.kind === "extend_to") {
      stack.pop();
      if (segments.length > 0) {
        const lastSeg = segments[segments.length - 1];
        if (task.to > lastSeg.to) {
          lastSeg.to = task.to;
          lastSeg.solidRunTo = Math.max(lastSeg.solidRunTo, task.to);
        }
      }
      continue;
    }

    if (task.idx >= task.objects.length) {
      stack.pop();
      continue;
    }

    const obj = task.objects[task.idx++];
    if (obj.kind === "bracket") {
      enqueueBracketTasks(obj, stack);
    } else {
      pushSegment(segments, obj.coreFrom, obj.coreTo, obj.to, true);
    }
  }

  // Bracket boundaries always separate solid objects across nesting levels,
  // so contiguous `isSolid` segments correspond 1-to-1 to same-level solid runs.
  for (let i = 1; i < segments.length; i++) {
    if (segments[i].isSolid && segments[i - 1].isSolid) {
      segments[i].solidRunFrom = segments[i - 1].solidRunFrom;
    }
  }
  for (let i = segments.length - 1; i >= 0; i--) {
    if (segments[i].isSolid && i + 1 < segments.length && segments[i + 1].isSolid) {
      segments[i].solidRunTo = segments[i + 1].solidRunTo;
    }
  }

  return segments;
}

function resolveRightJump(
  segments: readonly JumpSegment[],
  relPos: number,
  multi: boolean
): number | null {
  let lo = 0;
  let hi = segments.length;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid].coreTo > relPos) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }

  if (lo >= segments.length) return null;
  return multi ? segments[lo].solidRunTo : segments[lo].to;
}

function resolveLeftJump(
  segments: readonly JumpSegment[],
  relPos: number,
  multi: boolean
): number | null {
  let lo = 0;
  let hi = segments.length;

  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid].coreFrom < relPos) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const idx = lo - 1;
  if (idx < 0) return null;
  return multi ? segments[idx].solidRunFrom : segments[idx].coreFrom;
}

/**
 * Resolves the next jump offset (relative to math block content start) for `relPos`:
 * - Right modes find the first segment whose core extends past `relPos` (`seg.coreTo > relPos`).
 * - Left modes find the last segment starting before `relPos` (`seg.coreFrom < relPos`).
 * - Single modes land on `seg.to` / `seg.coreFrom`; multi modes jump to `solidRunTo` / `solidRunFrom`.
 * - Returns `null` when no remaining segment exists, signaling a math-block exit.
 */
export function resolveStructuralJump(
  tree: MathTree,
  relPos: number,
  cachedSegments?: readonly JumpSegment[],
  mode: StructuralJumpMode = "rightSingle"
): number | null {
  const segments = cachedSegments ?? collectJumpSegments(tree);
  if (mode === "leftSingle" || mode === "leftMulti") {
    return resolveLeftJump(segments, relPos, mode === "leftMulti");
  }
  return resolveRightJump(segments, relPos, mode === "rightMulti");
}
