import {
  EditorState,
  Extension,
  Prec,
  Range,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { Decoration, DecorationSet, EditorView } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { convertSourceForMathJaxRender } from "../../input/dialectConverter";
import { buildMathTree } from "../../parser/builder";
import { collectCaretStops, findCaretStopIndex } from "../../visual/caretModel";
import { buildAnnotatedRenderTex, canRenderVisualTree } from "../../visual/renderTexBuilder";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { PassiveMathWidget } from "./passiveMathWidget";
import { VisualBridgeConfig } from "./visualEditSession";
import {
  createBoundaryArrowExtension,
  createVisualInteractionPlugin,
} from "./visualMathInteractions";
import {
  PendingClickCoords,
  VisualMathWidget,
  VisualWidgetRuntime,
} from "./visualMathWidget";
import { isStandaloneBlockMath } from "./visualNavigation";
import {
  findActiveVisualRegion,
  findAdjacentClosedMathRegion,
  isSelectionInsideSourceRange,
  isVisualMathActive,
  mapVisualSourceRange,
  visualMathActiveFacet,
  VisualSourceRange,
} from "./visualRegionLocator";

export const refreshVisualMathEffect = StateEffect.define<null>();
const visualMathFallbackEffect = StateEffect.define<string>();
export const enterVisualSourceModeEffect = StateEffect.define<VisualSourceRange>();

export interface VisualMathExtensionOptions {
  isEnabled: () => boolean;
  isArrowEntryEnabled?: () => boolean;
  bridgeConfig: VisualBridgeConfig;
  ensureFocusBridge?: (view: EditorView) => void;
}

export interface VisualFieldValue {
  decorations: DecorationSet;
  active: boolean;
  hasBlockWidget: boolean;
  region: MathRegion | null;
  failedBlockKey: string | null;
  sourceRange: VisualSourceRange | null;
}

const EMPTY_FIELD_VALUE: VisualFieldValue = {
  decorations: Decoration.none,
  active: false,
  hasBlockWidget: false,
  region: null,
  failedBlockKey: null,
  sourceRange: null,
};

/**
 * Per-extension runtime coordinator shared between the visual StateField, interaction plugin,
 * and mounted `VisualMathWidget` sessions.
 */
export class VisualMathRuntime implements VisualWidgetRuntime {
  readonly bridgeConfig: VisualBridgeConfig;
  private readonly pendingClicks = new WeakMap<EditorView, PendingClickCoords>();
  private readonly wantsFocusMap = new WeakMap<EditorView, boolean>();
  private readonly destroyedViews = new WeakSet<EditorView>();

  constructor(private readonly options: VisualMathExtensionOptions) {
    this.bridgeConfig = options.bridgeConfig;
  }

  ensureFocusBridge(view: EditorView): void {
    this.options.ensureFocusBridge?.(view);
  }

  setPendingClick(view: EditorView, coords: PendingClickCoords): void {
    this.pendingClicks.set(view, coords);
  }

  getPendingClick(view: EditorView): PendingClickCoords | null {
    return this.pendingClicks.get(view) ?? null;
  }

  clearPendingClick(view: EditorView): void {
    this.pendingClicks.delete(view);
  }

  setWantsFocus(view: EditorView, wants: boolean): void {
    this.wantsFocusMap.set(view, wants);
  }

  getWantsFocus(view: EditorView): boolean {
    return this.wantsFocusMap.get(view) ?? false;
  }

  triggerFallback(view: EditorView, blockKey: string): void {
    this.wantsFocusMap.set(view, false);
    view.dispatch({ effects: visualMathFallbackEffect.of(blockKey) });
    view.focus();
  }

  enterSourceMode(view: EditorView, region: MathRegion, anchorPos?: number): void {
    this.clearPendingClick(view);
    this.setWantsFocus(view, false);
    if (
      view.dom.isConnected &&
      !view.state.readOnly &&
      view.dom.ownerDocument.activeElement !== view.contentDOM
    ) {
      view.contentDOM.focus({ preventScroll: true });
    }
    const selection = anchorPos !== undefined ? { anchor: anchorPos } : view.state.selection;
    view.dispatch({
      selection,
      effects: enterVisualSourceModeEffect.of({ from: region.blockFrom, to: region.blockTo }),
      scrollIntoView: anchorPos !== undefined,
      annotations: [Transaction.addToHistory.of(false)],
      userEvent: "select.struct-latex",
    });
  }

  isVisualActive(view: EditorView): boolean {
    return isVisualMathActive(view.state);
  }

  markViewDestroyed(view: EditorView): void {
    this.destroyedViews.add(view);
  }

  clearViewDestroyed(view: EditorView): void {
    this.destroyedViews.delete(view);
  }

  isViewDestroyed(view: EditorView): boolean {
    return this.destroyedViews.has(view);
  }
}

function buildPassiveBoundaryFieldValue(
  state: EditorState,
  pos: number,
  options: VisualMathExtensionOptions,
  failedBlockKey: string | null
): VisualFieldValue {
  const candidates: MathRegion[] = [];
  const seen = new Set<number>();
  for (const r of [
    findAdjacentClosedMathRegion(state, pos, -1),
    findAdjacentClosedMathRegion(state, pos, 1),
  ]) {
    if (!r || seen.has(r.blockFrom)) continue;
    seen.add(r.blockFrom);
    candidates.push(r);
  }
  if (candidates.length === 0) {
    return failedBlockKey ? { ...EMPTY_FIELD_VALUE, failedBlockKey } : EMPTY_FIELD_VALUE;
  }

  candidates.sort((a, b) => a.blockFrom - b.blockFrom);
  const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
  const decos: Range<Decoration>[] = [];
  let hasBlockWidget = false;

  for (const region of candidates) {
    const raw = state.doc.sliceString(region.contentFrom, region.contentTo);
    const blockKey = `${region.blockFrom}:${region.blockTo}:${raw}`;
    if (failedBlockKey === blockKey || raw.trim().length === 0) continue;

    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
    if (!canRenderVisualTree(tree)) continue;

    const trimmed = raw.trim();
    const tex = convertSourceForMathJaxRender(trimmed);
    const isBlockWidget = isStandaloneBlockMath(state.doc, region);
    if (isBlockWidget) hasBlockWidget = true;
    const widget = new PassiveMathWidget(tex, region.isBlock, isBlockWidget);
    decos.push(
      Decoration.replace({ widget, block: isBlockWidget }).range(region.blockFrom, region.blockTo)
    );
  }

  if (decos.length === 0) {
    return failedBlockKey ? { ...EMPTY_FIELD_VALUE, failedBlockKey } : EMPTY_FIELD_VALUE;
  }

  return {
    decorations: Decoration.set(decos),
    active: false,
    hasBlockWidget,
    region: null,
    failedBlockKey,
    sourceRange: null,
  };
}

function computeVisualFieldValue(
  state: EditorState,
  options: VisualMathExtensionOptions,
  runtime: VisualMathRuntime,
  failedBlockKey: string | null,
  sourceRange: VisualSourceRange | null
): VisualFieldValue {
  if (!options.isEnabled() || state.readOnly) return EMPTY_FIELD_VALUE;
  if (!state.field(editorLivePreviewField, false)) return EMPTY_FIELD_VALUE;
  if (sourceRange && isSelectionInsideSourceRange(state.selection, sourceRange)) {
    return { ...EMPTY_FIELD_VALUE, sourceRange };
  }
  if (state.selection.ranges.length !== 1) return EMPTY_FIELD_VALUE;

  const sel = state.selection.main;
  const region = findActiveVisualRegion(state, sel.from);
  if (!region) {
    return sel.empty
      ? buildPassiveBoundaryFieldValue(state, sel.head, options, failedBlockKey)
      : EMPTY_FIELD_VALUE;
  }
  if (!sel.empty && (sel.from < region.contentFrom || sel.to > region.contentTo)) {
    return EMPTY_FIELD_VALUE;
  }

  const source = state.doc.sliceString(region.contentFrom, region.contentTo);
  const blockKey = `${region.blockFrom}:${region.blockTo}:${source}`;
  if (failedBlockKey === blockKey) {
    return { ...EMPTY_FIELD_VALUE, failedBlockKey };
  }

  const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
  const tree =
    region.contentFrom === region.contentTo
      ? buildMathTree("", { parseAmbiguousBars })
      : analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;

  const annotated = buildAnnotatedRenderTex(tree);
  if (!annotated.ok) return EMPTY_FIELD_VALUE;

  const stops = collectCaretStops(tree);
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
    annotatedTex: annotated.tex,
    stops,
    caretStopIdx: Math.max(0, caretStopIdx),
    selection,
    blockKey,
    isBlockWidget,
    runtime,
  });

  return {
    decorations: Decoration.set([
      Decoration.replace({ widget, block: isBlockWidget }).range(region.blockFrom, region.blockTo),
    ]),
    active: true,
    hasBlockWidget: isBlockWidget,
    region,
    failedBlockKey: null,
    sourceRange: null,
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
      return computeVisualFieldValue(state, options, runtime, null, null);
    },
    update(prev, tr) {
      let failedBlockKey = prev.failedBlockKey;
      let sourceRange = prev.sourceRange;
      if (sourceRange && tr.docChanged) {
        sourceRange = mapVisualSourceRange(sourceRange, tr.changes);
      }
      let forceRefresh = false;

      for (const effect of tr.effects) {
        if (effect.is(refreshVisualMathEffect)) {
          forceRefresh = true;
          failedBlockKey = null;
          sourceRange = null;
        } else if (effect.is(visualMathFallbackEffect)) {
          failedBlockKey = effect.value;
          forceRefresh = true;
        } else if (effect.is(enterVisualSourceModeEffect)) {
          sourceRange = effect.value;
          failedBlockKey = null;
          forceRefresh = true;
        }
      }

      const prevLp = Boolean(tr.startState.field(editorLivePreviewField, false));
      const nextLp = Boolean(tr.state.field(editorLivePreviewField, false));
      if (!tr.docChanged && !tr.selection && !forceRefresh && prevLp === nextLp) {
        return prev;
      }

      return computeVisualFieldValue(tr.state, options, runtime, failedBlockKey, sourceRange);
    },
    provide: (f) => [
      Prec.highest(EditorView.decorations.from(f, (v) => v.decorations)),
      visualMathActiveFacet.from(f, (v) => v.active),
    ],
  });

  return [
    visualField,
    createBoundaryArrowExtension(options, runtime, visualField),
    createVisualInteractionPlugin(options, runtime, visualField),
  ];
}
