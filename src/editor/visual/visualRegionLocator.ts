import { syntaxTree } from "@codemirror/language";
import { ChangeDesc, EditorSelection, EditorState, Facet, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isMultilineBlockquoteRegion, isPosInCallout } from "../blockquoteContext";
import {
  findEmptyInlinePairRegion,
  findMathRegion,
  isInCodeOrFrontmatter,
  isMathBeginName,
  isMathEndName,
  MathRegion,
} from "../mathRegion";
import { isStandaloneBlockMath } from "./visualNavigation";

export { findEmptyInlinePairRegion };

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
 * Finds the closed math region enclosing `pos` eligible for active visual math editing.
 * Callouts and multiline blockquote math blocks gracefully stay in native source mode
 * so Obsidian Live Preview never collapses the enclosing callout on proxy focus transfer.
 */
export function findActiveVisualRegion(state: EditorState, pos: number): MathRegion | null {
  if (isInCodeOrFrontmatter(state, pos) || isPosInCallout(state, pos)) return null;
  const region = findMathRegion(state, pos);
  if (!region || !region.isClosed) return null;
  return isMultilineBlockquoteRegion(state.doc, region) ? null : region;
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
  if (isPosInCallout(state, pos)) return null;
  const tree = syntaxTree(state);

  if (dir === 1) {
    const node = tree.resolveInner(pos, 1);
    if (!isMathBeginName(node.name) || node.from !== pos) return null;
    const region = findMathRegion(state, node.to);
    if (!region || !region.isClosed || region.blockFrom !== pos) return null;
    return isMultilineBlockquoteRegion(state.doc, region) ? null : region;
  }

  const node = tree.resolveInner(pos, -1);
  if (!isMathEndName(node.name) || node.to !== pos) return null;
  const region = findMathRegion(state, node.from);
  if (!region || !region.isClosed || region.blockTo !== pos) return null;
  return isMultilineBlockquoteRegion(state.doc, region) ? null : region;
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
  if (typeof mathEl.closest === "function" && mathEl.closest(".cm-callout")) {
    return null;
  }

  const { state } = view;
  const probe = (pos: number): MathRegion | null => {
    if (isPosInCallout(state, pos)) return null;
    const inside = findMathRegion(state, pos);
    if (inside && inside.isClosed && !isMultilineBlockquoteRegion(state.doc, inside)) {
      return inside;
    }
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

export interface VisualSourceRange {
  readonly from: number;
  readonly to: number;
}

/**
 * Maps a temporary source-mode span across document changes, returning `null` if collapsed.
 */
export function mapVisualSourceRange(
  range: VisualSourceRange,
  changes: ChangeDesc
): VisualSourceRange | null {
  const from = changes.mapPos(range.from, 1);
  const to = changes.mapPos(range.to, -1);
  return from < to ? { from, to } : null;
}

/**
 * Returns true when every range in `selection` lies within `[range.from, range.to]`.
 */
export function isSelectionInsideSourceRange(
  selection: EditorSelection,
  range: VisualSourceRange
): boolean {
  return selection.ranges.every((r) => r.from >= range.from && r.to <= range.to);
}

/**
 * Returns true when `region` falls entirely within an active temporary source range.
 */
export function isRegionCoveredBySourceRange(
  region: MathRegion,
  range: VisualSourceRange | null
): boolean {
  return range !== null && region.blockFrom >= range.from && region.blockTo <= range.to;
}

/**
 * Resolves the initial caret offset when opening a math block in temporary source mode,
 * skipping a leading newline inside multiline `$$\n...\n$$` blocks.
 */
export function resolveSourceEntryPos(doc: Text, region: MathRegion): number {
  if (
    region.contentFrom < region.contentTo &&
    doc.sliceString(region.contentFrom, region.contentFrom + 1) === "\n"
  ) {
    return region.contentFrom + 1;
  }
  return region.contentFrom;
}

/**
 * Resolves the target block `MathRegion` when clicking Obsidian's `.edit-block-button` (`</>`),
 * ignoring non-math embed edit buttons (such as callouts or code blocks).
 */
export function resolveMathBlockFromEditButton(
  view: EditorView,
  target: Element,
  clientX: number,
  clientY: number
): MathRegion | null {
  const editBtn = target.closest(".edit-block-button");
  if (!editBtn) return null;
  const mathEl = editBtn.closest(".math-block, .math, .cm-math");
  if (!mathEl) return null;
  const region = resolveRegionFromClickedMathEl(view, mathEl, clientX, clientY);
  return region && region.isBlock ? region : null;
}
