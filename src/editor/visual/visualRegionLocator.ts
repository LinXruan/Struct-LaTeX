import { syntaxTree } from "@codemirror/language";
import { ChangeDesc, EditorSelection, EditorState, Facet, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isPosInBlockquote } from "../blockquoteContext";
import {
  isNodeInNestedEditor,
  isTargetInChildTableWidget,
} from "../editorHostContext";
import type { VisualSourceRange } from "../editorRefresh";
export type { VisualSourceRange } from "../editorRefresh";
import {
  findEmptyInlinePairRegion,
  findMathRegion,
  getActiveEmptyInlinePairPos,
  isExcludedMarkdownRegion,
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

export type VisualRegionEligibilityPredicate = (
  state: EditorState,
  region: MathRegion | null
) => region is MathRegion;

/**
 * Single eligibility gatekeeper for WYSIWYG visual math editing (both active and passive
 * widgets). Excludes blockquotes/callouts (avoiding Live Preview callout collapse on proxy
 * focus transfer), non-standalone block math sharing a line with non-whitespace content
 * (e.g. `> $$...$$`, `- $$...$$`, mid-line `foo $$...$$`) so `<mjx-container display="true">`
 * is never mounted as an inline widget next to Obsidian's preview, and pre-existing raw
 * `$$` pairs not backed by an active in-flight empty inline `$|$` state.
 */
export function isVisualEligibleRegion(
  state: EditorState,
  region: MathRegion | null
): region is MathRegion {
  if (!region || !region.isClosed) return false;
  if (isPosInBlockquote(state, region.blockFrom)) return false;
  if (region.isBlock && !isStandaloneBlockMath(state.doc, region)) return false;
  if (!region.isBlock && region.contentFrom === region.contentTo) {
    const activeEmptyPos = getActiveEmptyInlinePairPos(state);
    if (activeEmptyPos !== undefined && activeEmptyPos !== region.contentFrom) {
      return false;
    }
  }
  return true;
}

/**
 * Finds the closed math region enclosing `pos` eligible for active visual math editing.
 */
export function findActiveVisualRegion(state: EditorState, pos: number): MathRegion | null {
  if (isExcludedMarkdownRegion(state, pos) || isPosInBlockquote(state, pos)) return null;
  const region = findMathRegion(state, pos);
  return isVisualEligibleRegion(state, region) ? region : null;
}

/**
 * Finds a closed math region immediately touching `pos` on the right (`dir = 1`) or left (`dir = -1`).
 */
export function findAdjacentClosedMathRegion(
  state: EditorState,
  pos: number,
  dir: -1 | 1,
  isEligible: VisualRegionEligibilityPredicate = isVisualEligibleRegion
): MathRegion | null {
  if (pos < 0 || pos > state.doc.length || isExcludedMarkdownRegion(state, pos)) return null;
  if (isPosInBlockquote(state, pos)) return null;
  const tree = syntaxTree(state);

  if (dir === 1) {
    const node = tree.resolveInner(pos, 1);
    if (!isMathBeginName(node.name) || node.from !== pos) return null;
    const region = findMathRegion(state, node.to);
    return isEligible(state, region) && region.blockFrom === pos ? region : null;
  }

  const node = tree.resolveInner(pos, -1);
  if (!isMathEndName(node.name) || node.to !== pos) return null;
  const region = findMathRegion(state, node.from);
  return isEligible(state, region) && region.blockTo === pos ? region : null;
}

const LEADING_HSPACE_RE = /^[ \t]*/;
const TRAILING_HSPACE_RE = /[ \t]*$/;

/**
 * Resolves the target closed math region for an outer horizontal arrow press, including
 * 1-step cross-line entry into standalone `$$...$$` block math (with optional leading or
 * trailing horizontal whitespace) from adjacent line edges.
 */
export function findEntryRegionForArrow(
  state: EditorState,
  pos: number,
  dir: -1 | 1,
  isEligible: VisualRegionEligibilityPredicate = isVisualEligibleRegion
): MathRegion | null {
  const direct = findAdjacentClosedMathRegion(state, pos, dir, isEligible);
  if (direct) return direct;

  const line = state.doc.lineAt(pos);
  if (dir === 1 && pos === line.to && pos < state.doc.length) {
    const nextLine = state.doc.line(line.number + 1);
    const leadWs = LEADING_HSPACE_RE.exec(nextLine.text)?.[0].length ?? 0;
    const candidatePos = nextLine.from + leadWs;
    const nextLineBlock = findAdjacentClosedMathRegion(state, candidatePos, 1, isEligible);
    if (nextLineBlock && nextLineBlock.isBlock && nextLineBlock.blockFrom === candidatePos) {
      return nextLineBlock;
    }
  } else if (dir === -1 && pos === line.from && pos > 0) {
    const prevLine = state.doc.line(line.number - 1);
    const trailWs = TRAILING_HSPACE_RE.exec(prevLine.text)?.[0].length ?? 0;
    const candidatePos = prevLine.to - trailWs;
    const prevLineBlock = findAdjacentClosedMathRegion(state, candidatePos, -1, isEligible);
    if (prevLineBlock && prevLineBlock.isBlock && prevLineBlock.blockTo === candidatePos) {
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
  clientY: number,
  isEligible: VisualRegionEligibilityPredicate = isVisualEligibleRegion
): MathRegion | null {
  if (typeof mathEl.closest === "function" && mathEl.closest(".cm-callout")) {
    return null;
  }
  if (isTargetInChildTableWidget(mathEl, view.dom) || isNodeInNestedEditor(mathEl, view.dom)) {
    return null;
  }

  const { state } = view;
  const probe = (pos: number): MathRegion | null => {
    if (isPosInBlockquote(state, pos)) return null;
    const inside = findMathRegion(state, pos);
    if (isEligible(state, inside)) {
      return inside;
    }
    return (
      findAdjacentClosedMathRegion(state, pos, 1, isEligible) ??
      findAdjacentClosedMathRegion(state, pos, -1, isEligible)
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
 * Returns true when any range in `selection` intersects the strict interior `(range.from, range.to)`
 * (a collapsed caret strictly inside, or a non-empty selection overlapping the span).
 */
export function doesSelectionOverlapRange(
  selection: EditorSelection,
  range: VisualSourceRange
): boolean {
  return selection.ranges.some((r) => r.from < range.to && r.to > range.from);
}

/**
 * Resolves the closed visual-eligible `MathRegion` whose outer delimiter span matches `range`
 * (`blockFrom === range.from && blockTo === range.to`), or `null` if no longer intact.
 */
export function findVisualRegionAtRange(
  state: EditorState,
  range: VisualSourceRange
): MathRegion | null {
  if (range.from < 0 || range.to > state.doc.length || range.from >= range.to) return null;
  const region = findAdjacentClosedMathRegion(state, range.from, 1);
  return region && region.blockFrom === range.from && region.blockTo === range.to
    ? region
    : null;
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
 * Returns true when `relPos` aligns cleanly with a visual `CaretStop` for freshly activating
 * a `VisualMathWidget` (e.g. switching from Vim Normal mode to Insert mode inside a formula):
 * `relPos` must fall within at least one stop's equivalence interval `[rangeFrom, rangeTo]`
 * without crossing a line break between `relPos` and `stop.offset` (excluding interiors of
 * indivisible command/raw tokens like `\alp|ha` or `\begin{b|matrix}` and outer delimiter
 * lines like `$$|\n...\n$$` or `\n|$$`).
 */
export function isVisualCaretAlignedForEntry(
  source: string,
  stops: readonly { offset: number; rangeFrom?: number; rangeTo?: number }[],
  relPos: number
): boolean {
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    const lo = stop.rangeFrom ?? stop.offset;
    const hi = stop.rangeTo ?? stop.offset;
    if (relPos < lo || relPos > hi) continue;
    const sliceFrom = Math.min(relPos, stop.offset);
    const sliceTo = Math.max(relPos, stop.offset);
    const between = source.slice(sliceFrom, sliceTo);
    if (!between.includes("\n") && !between.includes("\r")) {
      return true;
    }
  }
  return false;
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
