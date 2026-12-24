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
import { canRenderVisualTree } from "../../visual/renderTexBuilder";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import { didSyntaxTreeChange } from "../editorRefresh";
import { canRenderMathJaxTex, isMathJaxLoaded } from "../mathJaxCache";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import {
  isVisualProxyFocusedInEditor,
} from "./visualEditorFocusBridge";
import { PassiveMathWidget } from "./passiveMathWidget";
import { VisualBridgeConfig } from "./visualEditSession";
import {
  createBoundaryArrowExtension,
  resolveVisualRenderTex,
} from "./visualBoundaryEntry";
import { createVisualInteractionPlugin } from "./visualMathInteractions";
import {
  PendingClickCoords,
  VisualActiveSessionHandle,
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
export const enterVisualSourceModeEffect = StateEffect.define<VisualSourceRange>();

export interface VisualMathExtensionOptions {
  isEnabled: () => boolean;
  isArrowEntryEnabled?: () => boolean;
  bridgeConfig: VisualBridgeConfig;
  onProxyFocusChanged?: (focused: boolean, ownerDoc?: Document) => void;
}

export interface VisualFieldValue {
  decorations: DecorationSet;
  active: boolean;
  hasBlockWidget: boolean;
  region: MathRegion | null;
  sourceRange: VisualSourceRange | null;
}

const EMPTY_FIELD_VALUE: VisualFieldValue = {
  decorations: Decoration.none,
  active: false,
  hasBlockWidget: false,
  region: null,
  sourceRange: null,
};

export interface AttachedViewHooks {
  scheduleFocusSync: () => void;
  focusContentDom: () => void;
}

/**
 * Per-extension runtime coordinator shared between the visual StateField, interaction plugin,
 * and mounted `VisualMathWidget` sessions.
 */
export class VisualMathRuntime implements VisualWidgetRuntime {
  readonly bridgeConfig: VisualBridgeConfig;
  private readonly pendingClicks = new WeakMap<EditorView, PendingClickCoords>();
  private readonly wantsFocusMap = new WeakMap<EditorView, boolean>();
  private readonly activeSessions = new WeakMap<EditorView, VisualActiveSessionHandle>();
  private readonly attachedViews = new Map<EditorView, AttachedViewHooks>();
  private readonly destroyedViews = new WeakSet<EditorView>();

  constructor(private readonly options: VisualMathExtensionOptions) {
    this.bridgeConfig = options.bridgeConfig;
  }

  attachView(view: EditorView, hooks: AttachedViewHooks): void {
    this.attachedViews.set(view, hooks);
  }

  detachView(view: EditorView): void {
    this.attachedViews.delete(view);
    this.activeSessions.delete(view);
  }

  registerSession(view: EditorView, session: VisualActiveSessionHandle): void {
    this.activeSessions.set(view, session);
  }

  unregisterSession(view: EditorView, session: VisualActiveSessionHandle): void {
    if (this.activeSessions.get(view) === session) {
      this.activeSessions.delete(view);
    }
  }

  focusActiveProxy(view: EditorView): boolean {
    const session = this.activeSessions.get(view);
    return session ? session.focusProxy() : false;
  }

  scheduleViewFocusSync(view: EditorView): void {
    this.attachedViews.get(view)?.scheduleFocusSync();
  }

  focusContentDom(view: EditorView): void {
    const hooks = this.attachedViews.get(view);
    if (hooks) {
      hooks.focusContentDom();
      return;
    }
    if (
      view.dom.isConnected &&
      !view.state.readOnly &&
      view.dom.ownerDocument.activeElement !== view.contentDOM
    ) {
      view.contentDOM.focus({ preventScroll: true });
    }
  }

  isProxyFocusedForState(state: EditorState): boolean {
    for (const view of this.attachedViews.keys()) {
      if (view.state === state) {
        return isVisualProxyFocusedInEditor(view.dom);
      }
    }
    return false;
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

  enterSourceMode(view: EditorView, region: MathRegion, anchorPos?: number): void {
    this.clearPendingClick(view);
    this.setWantsFocus(view, false);
    this.focusContentDom(view);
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

  onProxyFocusChanged(focused: boolean, ownerDoc?: Document): void {
    this.options.onProxyFocusChanged?.(focused, ownerDoc);
  }
}

function buildPassiveBoundaryFieldValue(
  state: EditorState,
  pos: number,
  options: VisualMathExtensionOptions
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
  if (candidates.length === 0) return EMPTY_FIELD_VALUE;

  candidates.sort((a, b) => a.blockFrom - b.blockFrom);
  const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
  const decos: Range<Decoration>[] = [];
  let hasBlockWidget = false;

  for (const region of candidates) {
    const raw = state.doc.sliceString(region.contentFrom, region.contentTo);
    if (raw.trim().length === 0) continue;

    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
    if (!canRenderVisualTree(tree)) continue;

    const tex = convertSourceForMathJaxRender(raw.trim());
    if (isMathJaxLoaded() && !canRenderMathJaxTex(tex, region.isBlock)) continue;

    const isBlockWidget = isStandaloneBlockMath(state.doc, region);
    if (isBlockWidget) hasBlockWidget = true;
    const widget = new PassiveMathWidget(tex, region.isBlock, isBlockWidget);
    decos.push(
      Decoration.replace({ widget, block: isBlockWidget }).range(region.blockFrom, region.blockTo)
    );
  }

  if (decos.length === 0) return EMPTY_FIELD_VALUE;

  return {
    decorations: Decoration.set(decos),
    active: false,
    hasBlockWidget,
    region: null,
    sourceRange: null,
  };
}

function computeVisualFieldValue(
  state: EditorState,
  options: VisualMathExtensionOptions,
  runtime: VisualMathRuntime,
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
      ? buildPassiveBoundaryFieldValue(state, sel.head, options)
      : EMPTY_FIELD_VALUE;
  }
  if (!sel.empty && (sel.from < region.contentFrom || sel.to > region.contentTo)) {
    return EMPTY_FIELD_VALUE;
  }

  const source = state.doc.sliceString(region.contentFrom, region.contentTo);
  const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
  const tree =
    region.contentFrom === region.contentTo
      ? buildMathTree("", { parseAmbiguousBars })
      : analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;

  const annotatedTex = resolveVisualRenderTex(tree, region.isBlock);
  if (annotatedTex === null) {
    return {
      ...EMPTY_FIELD_VALUE,
      sourceRange: { from: region.blockFrom, to: region.blockTo },
    };
  }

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
    annotatedTex,
    stops,
    caretStopIdx: Math.max(0, caretStopIdx),
    selection,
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
      return computeVisualFieldValue(state, options, runtime, null);
    },
    update(prev, tr) {
      let sourceRange = prev.sourceRange;
      if (sourceRange && tr.docChanged) {
        sourceRange = mapVisualSourceRange(sourceRange, tr.changes);
      }
      let forceRefresh = false;

      for (const effect of tr.effects) {
        if (effect.is(refreshVisualMathEffect)) {
          forceRefresh = true;
          sourceRange = null;
        } else if (effect.is(enterVisualSourceModeEffect)) {
          sourceRange = effect.value;
          forceRefresh = true;
        }
      }

      const prevLp = Boolean(tr.startState.field(editorLivePreviewField, false));
      const nextLp = Boolean(tr.state.field(editorLivePreviewField, false));
      const treeChanged = didSyntaxTreeChange(tr.startState, tr.state);
      const readOnlyChanged = tr.startState.readOnly !== tr.state.readOnly;
      if (
        !tr.docChanged &&
        !tr.selection &&
        !forceRefresh &&
        !treeChanged &&
        !readOnlyChanged &&
        prevLp === nextLp
      ) {
        return prev;
      }

      return computeVisualFieldValue(tr.state, options, runtime, sourceRange);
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
    if (
      shouldDropStaleDomSelection(
        tr,
        activeRegion,
        runtime.isProxyFocusedForState(tr.startState)
      )
    ) {
      return [];
    }
    return tr;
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
