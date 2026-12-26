import { EditorState, Range, Transaction } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { convertSourceForMathJaxRender } from "../../input/dialectConverter";
import { canRenderVisualTree } from "../../visual/renderTexBuilder";
import {
  canRenderMathJaxTex,
  ensureMathJax,
  flushFinishRenderMath,
  isMathJaxLoaded,
  renderTexToElement,
} from "../mathJaxCache";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { isStandaloneBlockMath } from "./visualNavigation";
import {
  doesSelectionOverlapRange,
  findAdjacentClosedMathRegion,
  findVisualRegionAtRange,
  isRegionCoveredBySourceRange,
  mapVisualSourceRange,
  VisualSourceRange,
} from "./visualRegionLocator";

/**
 * Passive non-interactive rendered math widget placed whenever Obsidian Live Preview
 * leaves a visual-eligible formula uncollapsed (1-char boundary adjacency or pointer-exit
 * hold while Live Preview is frozen during `mousedown`).
 */
export class PassiveMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly isBlockWidget: boolean
  ) {
    super();
  }

  eq(other: PassiveMathWidget): boolean {
    return (
      this.tex === other.tex &&
      this.display === other.display &&
      this.isBlockWidget === other.isBlockWidget
    );
  }

  toDOM(_view: EditorView): HTMLElement {
    const el = this.isBlockWidget
      ? createDiv({ cls: "sl-passive-math sl-passive-block" })
      : createSpan({ cls: "sl-passive-math sl-passive-inline" });

    const render = (): void => {
      el.replaceChildren();
      const res = renderTexToElement(el, this.tex, this.display);
      if (res.ok && !res.cached) {
        void flushFinishRenderMath().catch(() => {});
      }
    };

    if (isMathJaxLoaded()) {
      render();
    } else {
      void ensureMathJax()
        .then(() => {
          if (el.isConnected) render();
        })
        .catch(() => {});
    }

    return el;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

export interface BuiltWidgetDecoration {
  deco: Range<Decoration>;
  isBlockWidget: boolean;
}

export interface PassiveHoldTransitionInput {
  prevShieldedRanges: readonly VisualSourceRange[];
  prevPassiveHoldRanges: readonly VisualSourceRange[];
  tr: Transaction;
  pointerExitHeld: boolean;
  sourceRange: VisualSourceRange | null;
  clearHold: boolean;
}

/**
 * Pure transition rule for transient pointer-exit passive shield spans (`passiveHoldRanges`).
 * While the primary pointer button keeps Obsidian Live Preview frozen (`pointerExitHeld`),
 * promotes every previously shielded formula span (active visual widgets and boundary-adjacent
 * passive shields alike) that is not overlapped by the new selection or covered by explicit
 * source mode. Releases automatically on `clearHold`, selection overlap, or post-release edits.
 */
export function resolveNextPassiveHoldRanges(
  input: PassiveHoldTransitionInput
): readonly VisualSourceRange[] {
  const {
    prevShieldedRanges,
    prevPassiveHoldRanges,
    tr,
    pointerExitHeld,
    sourceRange,
    clearHold,
  } = input;
  if (clearHold) return [];
  if (!pointerExitHeld && (tr.selection || tr.docChanged)) return [];

  const rawCandidates = pointerExitHeld ? prevShieldedRanges : prevPassiveHoldRanges;
  if (rawCandidates.length === 0) return [];

  const next: VisualSourceRange[] = [];
  const seen = new Set<number>();

  for (const raw of rawCandidates) {
    const mapped = tr.docChanged ? mapVisualSourceRange(raw, tr.changes) : raw;
    if (!mapped || seen.has(mapped.from)) continue;
    if (sourceRange && mapped.from >= sourceRange.from && mapped.to <= sourceRange.to) continue;
    if (doesSelectionOverlapRange(tr.state.selection, mapped)) continue;
    seen.add(mapped.from);
    next.push(mapped);
  }

  return next;
}

export function buildPassiveRegionDecoration(
  state: EditorState,
  region: MathRegion,
  parseAmbiguousBars: boolean
): BuiltWidgetDecoration | null {
  const raw = state.doc.sliceString(region.contentFrom, region.contentTo);
  if (raw.trim().length === 0) return null;

  const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
  if (!canRenderVisualTree(tree)) return null;

  const tex = convertSourceForMathJaxRender(raw.trim());
  if (isMathJaxLoaded() && !canRenderMathJaxTex(tex, region.isBlock)) return null;

  const isBlockWidget = isStandaloneBlockMath(state.doc, region);
  const widget = new PassiveMathWidget(tex, region.isBlock, isBlockWidget);
  return {
    deco: Decoration.replace({ widget, block: isBlockWidget }).range(
      region.blockFrom,
      region.blockTo
    ),
    isBlockWidget,
  };
}

export interface PassiveShieldCollectionResult {
  decos: Range<Decoration>[];
  hasBlockWidget: boolean;
  shieldedRanges: VisualSourceRange[];
  effectiveHoldRanges: VisualSourceRange[];
}

/**
 * Collects all passive math shield decorations for `state` (boundary-touching formulas across
 * all selection ranges plus pointer-exited `passiveHoldRanges`), deduplicated by `blockFrom`
 * and excluding the currently active visual region, explicit source-mode ranges, and any
 * formula strictly overlapped by `state.selection`.
 */
export function collectPassiveShieldDecorations(
  state: EditorState,
  activeRegion: MathRegion | null,
  sourceRange: VisualSourceRange | null,
  passiveHoldRanges: readonly VisualSourceRange[],
  parseAmbiguousBars: boolean
): PassiveShieldCollectionResult {
  const activeFrom = activeRegion?.blockFrom ?? -1;
  const byBlockFrom = new Map<
    number,
    { region: MathRegion; holdRange: VisualSourceRange | null }
  >();

  for (const selRange of state.selection.ranges) {
    for (const r of [
      findAdjacentClosedMathRegion(state, selRange.from, -1),
      findAdjacentClosedMathRegion(state, selRange.to, 1),
    ]) {
      if (!r || r.blockFrom === activeFrom || byBlockFrom.has(r.blockFrom)) continue;
      if (isRegionCoveredBySourceRange(r, sourceRange)) continue;
      if (doesSelectionOverlapRange(state.selection, { from: r.blockFrom, to: r.blockTo })) {
        continue;
      }
      byBlockFrom.set(r.blockFrom, { region: r, holdRange: null });
    }
  }

  for (const holdRange of passiveHoldRanges) {
    const heldRegion = findVisualRegionAtRange(state, holdRange);
    if (
      !heldRegion ||
      heldRegion.blockFrom === activeFrom ||
      isRegionCoveredBySourceRange(heldRegion, sourceRange) ||
      doesSelectionOverlapRange(state.selection, holdRange)
    ) {
      continue;
    }
    const existing = byBlockFrom.get(heldRegion.blockFrom);
    if (existing) {
      existing.holdRange = holdRange;
    } else {
      byBlockFrom.set(heldRegion.blockFrom, { region: heldRegion, holdRange });
    }
  }

  const decos: Range<Decoration>[] = [];
  const shieldedRanges: VisualSourceRange[] = [];
  const effectiveHoldRanges: VisualSourceRange[] = [];
  let hasBlockWidget = false;

  for (const { region, holdRange } of byBlockFrom.values()) {
    const built = buildPassiveRegionDecoration(state, region, parseAmbiguousBars);
    if (!built) continue;
    decos.push(built.deco);
    shieldedRanges.push({ from: region.blockFrom, to: region.blockTo });
    if (built.isBlockWidget) hasBlockWidget = true;
    if (holdRange) effectiveHoldRanges.push(holdRange);
  }

  shieldedRanges.sort((a, b) => a.from - b.from);
  effectiveHoldRanges.sort((a, b) => a.from - b.from);
  return { decos, hasBlockWidget, shieldedRanges, effectiveHoldRanges };
}
