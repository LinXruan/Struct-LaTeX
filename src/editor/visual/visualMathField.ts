import { EditorState, Extension, Prec, Range, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { buildMathTree } from "../../parser/builder";
import { collectCaretStops, findCaretStopIndex } from "../../visual/caretModel";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import { didSyntaxTreeChange } from "../editorRefresh";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { getVimMode, isVimCommandModeState } from "../vimMode";
import {
  BuiltWidgetDecoration,
  collectPassiveShieldDecorations,
  PassiveHoldTransitionInput,
  resolveNextPassiveHoldRanges,
} from "./passiveMathWidget";
import { createBoundaryArrowExtension, resolveVisualRenderTex } from "./visualBoundaryEntry";
import { createVisualInteractionPlugin } from "./visualMathInteractions";
import {
  AttachedViewHooks,
  enterVisualSourceModeEffect,
  isVisualProxyComposing,
  refreshVisualMathEffect,
  releasePassiveHoldEffect,
  VisualMathExtensionOptions,
  VisualMathRuntime,
} from "./visualMathRuntime";
import { VisualMathWidget } from "./visualMathWidget";
import { isStandaloneBlockMath } from "./visualNavigation";
import {
  findActiveVisualRegion,
  isSelectionInsideSourceRange,
  isVisualCaretAlignedForEntry,
  mapVisualSourceRange,
  visualMathActiveFacet,
  VisualSourceRange,
} from "./visualRegionLocator";

export {
  enterVisualSourceModeEffect,
  isVisualProxyComposing,
  refreshVisualMathEffect,
  releasePassiveHoldEffect,
  resolveNextPassiveHoldRanges,
  VisualMathRuntime,
};
export type { AttachedViewHooks, PassiveHoldTransitionInput, VisualMathExtensionOptions };

export interface VisualFieldValue {
  decorations: DecorationSet;
  active: boolean;
  hasBlockWidget: boolean;
  region: MathRegion | null;
  sourceRange: VisualSourceRange | null;
  sourceRangeExplicit?: boolean;
  shieldedRanges: readonly VisualSourceRange[];
  passiveHoldRanges: readonly VisualSourceRange[];
}

const EMPTY_FIELD_VALUE: VisualFieldValue = {
  decorations: Decoration.none,
  active: false,
  hasBlockWidget: false,
  region: null,
  sourceRange: null,
  shieldedRanges: [],
  passiveHoldRanges: [],
};

function buildActiveRegionDecoration(
  state: EditorState,
  region: MathRegion,
  options: VisualMathExtensionOptions,
  runtime: VisualMathRuntime,
  requireEntryAlignment = false
): BuiltWidgetDecoration | null {
  const sel = state.selection.main;
  const source = state.doc.sliceString(region.contentFrom, region.contentTo);
  const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
  const tree =
    region.contentFrom === region.contentTo
      ? buildMathTree("", { parseAmbiguousBars })
      : analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;

  const stops = collectCaretStops(tree);
  if (
    requireEntryAlignment &&
    !isVisualCaretAlignedForEntry(source, stops, sel.head - region.contentFrom)
  ) {
    return null;
  }
  const annotatedTex = resolveVisualRenderTex(tree, region.isBlock);
  if (annotatedTex === null) return null;

  const caretStopIdx = findCaretStopIndex(stops, sel.head - region.contentFrom);
  const normSel = sel.empty
    ? null
    : resolveStructuralSelection(
        tree,
        sel.anchor - region.contentFrom,
        sel.head - region.contentFrom
      );
  const selection = normSel
    ? { anchor: normSel.anchor, head: normSel.head, from: normSel.from, to: normSel.to }
    : null;
  const isBlockWidget = isStandaloneBlockMath(state.doc, region);

  const widget = new VisualMathWidget({
    region,
    source,
    annotatedTex,
    stops,
    caretStopIdx: Math.max(0, caretStopIdx),
    selection,
    isBlockWidget,
    runtime,
  });

  return {
    deco: Decoration.replace({ widget, block: isBlockWidget }).range(
      region.blockFrom,
      region.blockTo
    ),
    isBlockWidget,
  };
}

function computeVisualFieldValue(
  state: EditorState,
  options: VisualMathExtensionOptions,
  runtime: VisualMathRuntime,
  sourceRange: VisualSourceRange | null,
  sourceRangeExplicit: boolean,
  passiveHoldRanges: readonly VisualSourceRange[],
  prevActiveBlockFrom: number | null
): VisualFieldValue {
  if (!options.isEnabled() || state.readOnly) return EMPTY_FIELD_VALUE;
  if (!state.field(editorLivePreviewField, false)) return EMPTY_FIELD_VALUE;
  const keptRange =
    sourceRange && isSelectionInsideSourceRange(state.selection, sourceRange) ? sourceRange : null;
  if (isVimCommandModeState(state)) {
    return keptRange && sourceRangeExplicit
      ? { ...EMPTY_FIELD_VALUE, sourceRange: keptRange, sourceRangeExplicit: true }
      : EMPTY_FIELD_VALUE;
  }
  if (keptRange) {
    return { ...EMPTY_FIELD_VALUE, sourceRange: keptRange, sourceRangeExplicit };
  }

  const singleSel = state.selection.ranges.length === 1 ? state.selection.main : null;
  let activeRegion: MathRegion | null = null;
  let nextSourceRange: VisualSourceRange | null = null;
  const decos: Range<Decoration>[] = [];
  let hasBlockWidget = false;

  if (singleSel) {
    const candidate = findActiveVisualRegion(state, singleSel.from);
    if (
      candidate &&
      (singleSel.empty ||
        (singleSel.from >= candidate.contentFrom && singleSel.to <= candidate.contentTo))
    ) {
      const checkAlign =
        getVimMode(state) === "insert" &&
        prevActiveBlockFrom !== candidate.blockFrom &&
        singleSel.empty;
      const built = buildActiveRegionDecoration(state, candidate, options, runtime, checkAlign);
      if (built) {
        activeRegion = candidate;
        decos.push(built.deco);
        if (built.isBlockWidget) hasBlockWidget = true;
      } else {
        nextSourceRange = { from: candidate.blockFrom, to: candidate.blockTo };
      }
    }
  }

  const passive = collectPassiveShieldDecorations(
    state,
    activeRegion,
    nextSourceRange,
    passiveHoldRanges,
    options.bridgeConfig.getParseAmbiguousBars()
  );
  decos.push(...passive.decos);
  if (passive.hasBlockWidget) hasBlockWidget = true;

  if (decos.length === 0) {
    return nextSourceRange
      ? { ...EMPTY_FIELD_VALUE, sourceRange: nextSourceRange }
      : EMPTY_FIELD_VALUE;
  }

  const shieldedRanges: VisualSourceRange[] = activeRegion
    ? [{ from: activeRegion.blockFrom, to: activeRegion.blockTo }, ...passive.shieldedRanges]
    : passive.shieldedRanges;
  if (activeRegion && passive.shieldedRanges.length > 0) {
    shieldedRanges.sort((a, b) => a.from - b.from);
  }
  decos.sort((a, b) => a.from - b.from);
  return {
    decorations: Decoration.set(decos),
    active: activeRegion !== null,
    hasBlockWidget,
    region: activeRegion,
    sourceRange: nextSourceRange,
    shieldedRanges,
    passiveHoldRanges: passive.effectiveHoldRanges,
  };
}

/**
 * Unified CM6 extension enabling hidden-source WYSIWYG editing for both inline (`$...$`)
 * and block (`$$...$$`) math in Obsidian Live Preview.
 */
export function createVisualMathExtension(options: VisualMathExtensionOptions): Extension {
  const runtime = new VisualMathRuntime(options);

  const visualField = StateField.define<VisualFieldValue>({
    create(state) {
      return computeVisualFieldValue(state, options, runtime, null, false, [], null);
    },
    update(prev, tr) {
      let sourceRange = prev.sourceRange;
      let sourceRangeExplicit = Boolean(prev.sourceRangeExplicit);
      if (sourceRange && tr.docChanged) {
        sourceRange = mapVisualSourceRange(sourceRange, tr.changes);
        if (!sourceRange) sourceRangeExplicit = false;
      }
      let forceRefresh = false;
      let clearHold = false;

      for (const effect of tr.effects) {
        if (effect.is(refreshVisualMathEffect)) {
          forceRefresh = true;
          sourceRange = null;
          sourceRangeExplicit = false;
          clearHold = true;
        } else if (effect.is(enterVisualSourceModeEffect)) {
          sourceRange = effect.value;
          sourceRangeExplicit = true;
          forceRefresh = true;
          clearHold = true;
        } else if (effect.is(releasePassiveHoldEffect)) {
          clearHold = true;
          if (prev.passiveHoldRanges.length > 0) forceRefresh = true;
        }
      }

      const prevLp = Boolean(tr.startState.field(editorLivePreviewField, false));
      const nextLp = Boolean(tr.state.field(editorLivePreviewField, false));
      const prevVim = getVimMode(tr.startState);
      const nextVim = getVimMode(tr.state);
      if (
        !tr.docChanged &&
        !tr.selection &&
        !forceRefresh &&
        prevVim === nextVim &&
        !didSyntaxTreeChange(tr.startState, tr.state) &&
        tr.startState.readOnly === tr.state.readOnly &&
        prevLp === nextLp
      ) {
        return prev;
      }

      const nextHold = resolveNextPassiveHoldRanges({
        prevShieldedRanges: prev.shieldedRanges,
        prevPassiveHoldRanges: prev.passiveHoldRanges,
        tr,
        pointerExitHeld: runtime.isPointerExitHeldForState(tr.startState),
        sourceRange,
        clearHold: clearHold || nextVim === "command",
      });
      const prevActiveFrom =
        prev.active && prev.region
          ? tr.docChanged
            ? tr.changes.mapPos(prev.region.blockFrom, 1)
            : prev.region.blockFrom
          : null;

      return computeVisualFieldValue(
        tr.state,
        options,
        runtime,
        sourceRange,
        sourceRangeExplicit,
        nextHold,
        prevActiveFrom
      );
    },
    provide: (f) => [
      Prec.highest(EditorView.decorations.from(f, (v) => v.decorations)),
      visualMathActiveFacet.from(f, (v) => v.active),
    ],
  });

  // While `.sl-visual-proxy` owns focus, `view.hasFocus` stays true for ecosystem parity,
  // which causes CM6's DOMObserver to attempt applying stale `contentDOM` selection reads
  // collapsed at the active widget boundary whenever MathJax mutates inside the widget.
  // Reject only those stale boundary read-backs while allowing explicit external navigation.
  const domSelectionGuard = EditorState.transactionFilter.of((tr) => {
    const activeRegion = tr.startState.field(visualField, false)?.region ?? null;
    return shouldDropStaleDomSelection(
      tr,
      activeRegion,
      runtime.isProxyFocusedForState(tr.startState)
    )
      ? []
      : tr;
  });

  return [
    visualField,
    domSelectionGuard,
    createBoundaryArrowExtension(options, runtime, visualField),
    createVisualInteractionPlugin(options, runtime, visualField),
  ];
}

/**
 * Returns true only for stale CM6 `DOMObserver` selection read-backs collapsed on the active
 * visual widget boundary (`blockFrom` / `blockTo`) without `scrollIntoView`, letting explicit
 * external commands, searches, range selections, and out-of-widget jumps pass through.
 */
export function shouldDropStaleDomSelection(
  tr: Transaction,
  activeRegion: MathRegion | null,
  proxyFocused: boolean
): boolean {
  if (!activeRegion || !proxyFocused) return false;
  if (tr.docChanged || tr.effects.length > 0 || !tr.selection || tr.scrollIntoView) {
    return false;
  }
  const userEvent = tr.annotation(Transaction.userEvent);
  if (userEvent !== "select" && userEvent !== "select.pointer") return false;
  if (tr.selection.ranges.length !== 1 || !tr.selection.main.empty) return false;
  const head = tr.selection.main.head;
  return head === activeRegion.blockFrom || head === activeRegion.blockTo;
}
