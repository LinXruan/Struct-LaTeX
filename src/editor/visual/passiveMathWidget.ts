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
  prevActive: boolean;
  prevRegion: MathRegion | null;
  prevPassiveHoldRange: VisualSourceRange | null;
  tr: Transaction;
  pointerExitHeld: boolean;
  sourceRange: VisualSourceRange | null;
  clearHold: boolean;
}

/**
 * Pure transition rule for the transient passive shield span (`passiveHoldRange`).
 * Holds the just-exited active math region while the primary pointer button keeps Obsidian
 * Live Preview frozen, and releases automatically on pointer release, source-mode entry,
 * or selection overlap (e.g. drag-selecting back across the formula).
 */
export function resolveNextPassiveHoldRange(
  input: PassiveHoldTransitionInput
): VisualSourceRange | null {
  const {
    prevActive,
    prevRegion,
    prevPassiveHoldRange,
    tr,
    pointerExitHeld,
    sourceRange,
    clearHold,
  } = input;
  if (clearHold) return null;

  let hold = prevPassiveHoldRange;
  if (hold && tr.docChanged) {
    hold = mapVisualSourceRange(hold, tr.changes);
  }

  if (pointerExitHeld && prevActive && prevRegion) {
    const prevRange = tr.docChanged
      ? mapVisualSourceRange(
          { from: prevRegion.blockFrom, to: prevRegion.blockTo },
          tr.changes
        )
      : { from: prevRegion.blockFrom, to: prevRegion.blockTo };
    if (prevRange && !doesSelectionOverlapRange(tr.state.selection, prevRange)) {
      hold = prevRange;
    }
  }

  if (!hold) return null;
  if (!pointerExitHeld && (tr.selection || tr.docChanged)) return null;
  if (sourceRange && hold.from >= sourceRange.from && hold.to <= sourceRange.to) return null;
  if (doesSelectionOverlapRange(tr.state.selection, hold)) return null;
  return hold;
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
  effectiveHoldRange: VisualSourceRange | null;
}

/**
 * Collects all passive math shield decorations for `state` (boundary-adjacent formulas and
 * any pointer-exited `passiveHoldRange`), deduplicated by `blockFrom` and excluding both
 * the currently active visual region and explicit source-mode ranges.
 */
export function collectPassiveShieldDecorations(
  state: EditorState,
  activeRegion: MathRegion | null,
  sourceRange: VisualSourceRange | null,
  passiveHoldRange: VisualSourceRange | null,
  parseAmbiguousBars: boolean
): PassiveShieldCollectionResult {
  const seen = new Set<number>();
  if (activeRegion) seen.add(activeRegion.blockFrom);

  const candidates: Array<{ region: MathRegion; isHold: boolean }> = [];
  const singleSel = state.selection.ranges.length === 1 ? state.selection.main : null;

  if (!activeRegion && singleSel?.empty) {
    for (const r of [
      findAdjacentClosedMathRegion(state, singleSel.head, -1),
      findAdjacentClosedMathRegion(state, singleSel.head, 1),
    ]) {
      if (!r || seen.has(r.blockFrom) || isRegionCoveredBySourceRange(r, sourceRange)) continue;
      seen.add(r.blockFrom);
      candidates.push({ region: r, isHold: false });
    }
  }

  let effectiveHoldRange: VisualSourceRange | null = null;
  if (passiveHoldRange) {
    const heldRegion = findVisualRegionAtRange(state, passiveHoldRange);
    if (
      heldRegion &&
      !isRegionCoveredBySourceRange(heldRegion, sourceRange) &&
      !doesSelectionOverlapRange(state.selection, passiveHoldRange)
    ) {
      if (seen.has(heldRegion.blockFrom)) {
        if (!activeRegion || activeRegion.blockFrom !== heldRegion.blockFrom) {
          effectiveHoldRange = passiveHoldRange;
        }
      } else {
        seen.add(heldRegion.blockFrom);
        candidates.push({ region: heldRegion, isHold: true });
      }
    }
  }

  const decos: Range<Decoration>[] = [];
  let hasBlockWidget = false;
  for (const { region, isHold } of candidates) {
    const built = buildPassiveRegionDecoration(state, region, parseAmbiguousBars);
    if (!built) continue;
    decos.push(built.deco);
    if (built.isBlockWidget) hasBlockWidget = true;
    if (isHold) effectiveHoldRange = passiveHoldRange;
  }

  return { decos, hasBlockWidget, effectiveHoldRange };
}
