import { syntaxTree } from "@codemirror/language";
import { EditorState, Facet } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  findMathRegion,
  isInCodeOrFrontmatter,
  isMathBeginName,
  isMathEndName,
  MathRegion,
} from "../mathRegion";
import { isStandaloneBlockMath } from "./visualNavigation";

/**
 * Per-state facet reporting whether any installed visual math extension is active on `state`,
 * avoiding mutable module-level field singletons across reloads or multi-instance tests.
 */
export const visualMathActiveFacet = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

/**
 * Returns true when visual (hidden-source) math editing is currently active for `state`.
 */
export function isVisualMathActive(state: EditorState): boolean {
  return state.facet(visualMathActiveFacet);
}

/**
 * Detects an empty inline math pair `$|$` when cursor sits strictly between the two `$`.
 */
export function findEmptyInlinePairRegion(state: EditorState, pos: number): MathRegion | null {
  const doc = state.doc;
  const docLen = doc.length;
  if (pos < 1 || pos >= docLen) return null;
  if (doc.sliceString(pos - 1, pos + 1) !== "$$") return null;
  if (pos >= 2 && doc.sliceString(pos - 2, pos - 1) === "$") return null;
  if (pos + 1 < docLen && doc.sliceString(pos + 1, pos + 2) === "$") return null;
  if (pos >= 2 && doc.sliceString(pos - 2, pos - 1) === "\\") return null;

  return {
    blockFrom: pos - 1,
    blockTo: pos + 1,
    contentFrom: pos,
    contentTo: pos,
    isBlock: false,
    isClosed: true,
  };
}

/**
 * Finds the closed math region enclosing `pos` eligible for active visual math editing.
 */
export function findActiveVisualRegion(state: EditorState, pos: number): MathRegion | null {
  if (isInCodeOrFrontmatter(state, pos)) return null;
  const region = findMathRegion(state, pos);
  if (region) {
    return region.isClosed ? region : null;
  }
  return findEmptyInlinePairRegion(state, pos);
}

/**
 * Finds a closed math region immediately touching `pos` on the right (`dir = 1`) or left (`dir = -1`).
 */
export function findAdjacentClosedMathRegion(
  state: EditorState,
  pos: number,
  dir: -1 | 1
): MathRegion | null {
  if (pos < 0 || pos > state.doc.length || isInCodeOrFrontmatter(state, pos)) return null;
  const tree = syntaxTree(state);

  if (dir === 1) {
    const node = tree.resolveInner(pos, 1);
    if (!isMathBeginName(node.name) || node.from !== pos) return null;
    const region = findMathRegion(state, node.to);
    return region && region.isClosed && region.blockFrom === pos ? region : null;
  }

  const node = tree.resolveInner(pos, -1);
  if (!isMathEndName(node.name) || node.to !== pos) return null;
  const region = findMathRegion(state, node.from);
  return region && region.isClosed && region.blockTo === pos ? region : null;
}

/**
 * Resolves the target closed math region for an outer horizontal arrow press, including
 * 1-step cross-line entry into standalone `$$...$$` block math from adjacent line edges.
 */
export function findEntryRegionForArrow(
  state: EditorState,
  pos: number,
  dir: -1 | 1
): MathRegion | null {
  const direct = findAdjacentClosedMathRegion(state, pos, dir);
  if (direct) return direct;

  const line = state.doc.lineAt(pos);
  if (dir === 1 && pos === line.to && pos < state.doc.length) {
    const nextLineBlock = findAdjacentClosedMathRegion(state, pos + 1, 1);
    if (nextLineBlock && isStandaloneBlockMath(state.doc, nextLineBlock)) {
      return nextLineBlock;
    }
  } else if (dir === -1 && pos === line.from && pos > 0) {
    const prevLineBlock = findAdjacentClosedMathRegion(state, pos - 1, -1);
    if (prevLineBlock && isStandaloneBlockMath(state.doc, prevLineBlock)) {
      return prevLineBlock;
    }
  }
  return null;
}

/**
 * Resolves the closed `MathRegion` corresponding to a clicked Obsidian Live Preview math DOM node.
 */
export function resolveRegionFromClickedMathEl(
  view: EditorView,
  mathEl: Element,
  clientX: number,
  clientY: number
): MathRegion | null {
  const { state } = view;
  const probe = (pos: number): MathRegion | null => {
    const inside = findMathRegion(state, pos);
    if (inside && inside.isClosed) return inside;
    return (
      findAdjacentClosedMathRegion(state, pos, 1) ??
      findAdjacentClosedMathRegion(state, pos, -1)
    );
  };

  try {
    const domPos = view.posAtDOM(mathEl);
    const hit = probe(domPos);
    if (hit) return hit;
  } catch {
    // Fall through to coordinate probe
  }

  const coordPos = view.posAtCoords({ x: clientX, y: clientY });
  return coordPos !== null ? probe(coordPos) : null;
}
