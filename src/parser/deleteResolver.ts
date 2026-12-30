import { POSTFIX_MODIFIER_COMMANDS } from "./commandTable";
import { isInsideUnclosedNonMathScope, wouldMergeControlWord } from "./tokenizer";
import { BracketObject, DeleteSpan, LatexObject, MathTree } from "./types";

export interface StructuralDeleteEdit {
  from: number;
  to: number;
  insert: "" | " ";
}

function isBracelessScriptBracket(node: BracketObject): boolean {
  return (
    node.subtype === "script" &&
    node.slots.length === 1 &&
    node.slots[0].openCoreTo === node.slots[0].openFrom &&
    node.slots[0].closeTo === node.slots[0].bodyTo
  );
}

export interface StructuralDeleteOptions {
  /** In WYSIWYG visual mode, promote invisible postfix modifiers (`\limits`/`\nolimits`) to their host. */
  promotePostfixModifiers?: boolean;
}

function matchesTrigger(obj: LatexObject, pos: number): boolean {
  for (const tr of obj.triggers) {
    if (pos >= tr.from && pos <= tr.to) return true;
  }
  return false;
}

function getDepthCached(obj: LatexObject, cache: Map<number, number>): number {
  const existing = cache.get(obj.id);
  if (existing !== undefined) return existing;

  const chain: LatexObject[] = [];
  let cur: LatexObject | undefined = obj;
  let baseDepth = 0;

  while (cur) {
    const cached = cache.get(cur.id);
    if (cached !== undefined) {
      baseDepth = cached;
      break;
    }
    chain.push(cur);
    cur = cur.parent;
  }

  for (let i = chain.length - 1; i >= 0; i--) {
    const depth = cur ? baseDepth + (chain.length - i) : chain.length - 1 - i;
    cache.set(chain[i].id, depth);
  }
  return cache.get(obj.id)!;
}

/**
 * Finds the single target object triggered by a Backspace at `relPos` (relative to math block start).
 * If multiple objects somehow share a trigger position, prefers the deepest / tightest object.
 */
export function findTriggeredObject(tree: MathTree, relPos: number): LatexObject | null {
  let best: LatexObject | null = null;
  let bestDepth = -1;
  let bestWidth = Infinity;
  let depthCache: Map<number, number> | undefined;

  for (const obj of tree.allObjects) {
    if (!matchesTrigger(obj, relPos)) continue;
    depthCache ??= new Map();
    const depth = getDepthCached(obj, depthCache);
    const width = obj.to - obj.from;
    if (depth > bestDepth || (depth === bestDepth && width < bestWidth)) {
      best = obj;
      bestDepth = depth;
      bestWidth = width;
    }
  }

  return best;
}

/**
 * Computes the transitive delete-propagation closure starting from `target`:
 * - Nesting (`Parent -> Child`) is already covered by `[obj.from, obj.to]`.
 * - Unidirectional associations (`Host -> Dependent`) propagate transitively to the right.
 * - Never propagates backward to `target.host`.
 */
export function computeDeleteClosureSpan(target: LatexObject): DeleteSpan {
  let minFrom = target.from;
  let maxTo = target.to;

  const visited = new Set<number>();
  const stack: LatexObject[] = [target];

  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (visited.has(cur.id)) continue;
    visited.add(cur.id);

    if (cur.from < minFrom) minFrom = cur.from;
    if (cur.to > maxTo) maxTo = cur.to;

    for (const dep of cur.dependents) {
      if (!visited.has(dep.id)) stack.push(dep);
    }
  }

  return { from: minFrom, to: maxTo };
}

function getSiblings(tree: MathTree, obj: LatexObject): readonly LatexObject[] {
  if (!obj.parent) return tree.roots;
  const slot = obj.parent.slots.find((s) => s.children.includes(obj));
  return slot ? slot.children : [];
}

/**
 * Trailing whitespace is a separator owned by the predecessor. When the delete span removes the
 * last entities of its container, that separator loses its successor and is removed as well
 * (e.g. `$\sin \sum|$` -> `$\sin|$`, keeping inline math renderable).
 */
function absorbDanglingSeparator(
  tree: MathTree,
  target: LatexObject,
  span: DeleteSpan
): DeleteSpan {
  const siblings = getSiblings(tree, target);
  let prev: LatexObject | undefined;
  for (const sib of siblings) {
    if (sib.coreFrom >= span.to) return span;
    if (sib.to === span.from) prev = sib;
  }
  if (!prev || prev.coreTo >= prev.to) return span;
  return { from: prev.coreTo, to: span.to };
}

/**
 * Resolves the structural delete span in math-block-relative coordinates.
 * Returns `null` when no structural trigger is hit or when deletion equals a plain 1-char Backspace,
 * allowing the editor to fall back to native Backspace with zero interference.
 */
export function resolveStructuralDelete(
  tree: MathTree,
  relPos: number,
  options?: StructuralDeleteOptions
): DeleteSpan | null {
  if (relPos <= 0 || relPos > tree.source.length) return null;

  let target = findTriggeredObject(tree, relPos);
  if (!target) return null;

  if (
    options?.promotePostfixModifiers &&
    target.kind === "word" &&
    POSTFIX_MODIFIER_COMMANDS.has(target.text) &&
    target.host
  ) {
    target = target.host;
  }

  if (target.parent && isBracelessScriptBracket(target.parent)) {
    target = target.parent;
  }

  const span = absorbDanglingSeparator(tree, target, computeDeleteClosureSpan(target));

  // Fast-path fallback: identical to native single-character Backspace
  if (span.from === relPos - 1 && span.to === relPos) {
    return null;
  }

  return span;
}

function isPosInNonMathSlot(objects: readonly LatexObject[], relPos: number): boolean {
  for (const obj of objects) {
    if (obj.kind !== "bracket") continue;
    if (relPos < obj.coreFrom || relPos > obj.coreTo) continue;
    for (let s = 0; s < obj.slots.length; s++) {
      const slot = obj.slots[s];
      if (relPos < slot.bodyFrom || relPos > slot.bodyTo) continue;
      if (slot.mode !== "math") return true;
      return isPosInNonMathSlot(slot.children, relPos);
    }
  }
  return false;
}

/**
 * Returns `" "` when removing `[span.from, span.to)` inside a math slot would lexically
 * merge a preceding alphabetical control word (`\cmd`) with a following ASCII letter
 * (`[a-zA-Z]`), or `""` otherwise.
 */
export function resolveDeleteBoundarySeparator(
  tree: MathTree,
  span: DeleteSpan
): "" | " " {
  const left = tree.source.slice(0, span.from);
  const right = tree.source.slice(span.to);
  if (!wouldMergeControlWord(left, right)) return "";
  if (isPosInNonMathSlot(tree.roots, span.from) || isInsideUnclosedNonMathScope(left)) {
    return "";
  }
  return " ";
}

/**
 * Resolves a structural Backspace edit together with any separating space needed to keep
 * a preceding `\cmd` from merging with a following ASCII letter (covering both structural
 * deletions like `\sum\alpha x` -> `\sum x` and standalone non-letter separators like
 * `\sum+x` -> `\sum x`, while leaving mid-command letter edits native).
 */
export function resolveStructuralDeleteEdit(
  tree: MathTree,
  relPos: number,
  options?: StructuralDeleteOptions
): StructuralDeleteEdit | null {
  const span = resolveStructuralDelete(tree, relPos, options);
  if (span) {
    return {
      from: span.from,
      to: span.to,
      insert: resolveDeleteBoundarySeparator(tree, span),
    };
  }

  if (relPos <= 0 || relPos >= tree.source.length) return null;
  const target = findTriggeredObject(tree, relPos);
  if (!target || target.from !== relPos - 1 || target.to !== relPos) return null;
  const ch = tree.source[target.from];
  if (!ch || /[a-zA-Z]/.test(ch)) return null;

  const insert = resolveDeleteBoundarySeparator(tree, { from: target.from, to: target.to });
  return insert === " " ? { from: target.from, to: target.to, insert } : null;
}

export type ForwardStructuralDeleteResult =
  | { kind: "delete"; span: DeleteSpan }
  | { kind: "block" }
  | { kind: "fallback" };

/**
 * Resolves a forward `Delete` at `relPos` inside a visual math block iteratively:
 * - Returns `"delete"` with the atomic transitive closure span when positioned at an object start;
 * - Returns `"block"` when positioned before a closing/inter-slot delimiter or trailing block newline;
 * - Returns `"fallback"` inside text-mode spaces for single-code-point forward delete.
 */
export function resolveForwardStructuralDelete(
  tree: MathTree,
  relPos: number
): ForwardStructuralDeleteResult {
  if (relPos < 0 || relPos >= tree.source.length) {
    return { kind: "block" };
  }

  let objects: readonly LatexObject[] = tree.roots;
  let textMode = false;

  while (true) {
    let descended = false;

    for (const obj of objects) {
      if (relPos <= obj.coreFrom) {
        if (relPos < obj.coreFrom) {
          if (textMode) return { kind: "fallback" };
          if (/\S/.test(tree.source.slice(relPos, obj.coreFrom))) {
            return { kind: "block" };
          }
        }
        const target =
          obj.parent && isBracelessScriptBracket(obj.parent) ? obj.parent : obj;
        const span = absorbDanglingSeparator(tree, target, computeDeleteClosureSpan(target));
        return { kind: "delete", span };
      }
      if (relPos < obj.coreTo && obj.kind === "bracket") {
        for (const slot of obj.slots) {
          const slotStart = slot.mode === "math" ? slot.openCoreTo : slot.bodyFrom;
          const closeBoundary = slot.closeFrom ?? slot.bodyTo;
          if (relPos >= slotStart && relPos < closeBoundary) {
            objects = slot.children;
            textMode = slot.mode === "text";
            descended = true;
            break;
          }
          if (
            (relPos >= closeBoundary && relPos <= slot.bodyTo) ||
            (relPos >= slot.openFrom && relPos < slotStart)
          ) {
            return { kind: "block" };
          }
        }
        if (descended) break;
        return { kind: "block" };
      }
    }

    if (!descended) {
      return textMode ? { kind: "fallback" } : { kind: "block" };
    }
  }
}
