import { syntaxTree } from "@codemirror/language";
import { EditorState, Extension, Prec, Range, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { convertOutputDialect } from "../../input/dialectConverter";
import { buildMathTree } from "../../parser/builder";
import { planBracelessScriptNormalization } from "../../visual/bracelessNormalizer";
import { collectCaretStops, findCaretStopIndex } from "../../visual/caretModel";
import { buildAnnotatedRenderTex } from "../../visual/renderTexBuilder";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import { ensureMathJax } from "../mathJaxCache";
import {
  analyzeMathRegion,
  findMathRegion,
  isInCodeOrFrontmatter,
  isMathBeginName,
  isMathEndName,
  MathRegion,
} from "../mathRegion";
import { VISUAL_PROXY_CLASS } from "./visualEditorFocusBridge";
import {
  isStandaloneBlockMath,
  resolveArrowSkipTarget,
  VisualBridgeConfig,
} from "./visualInputBridge";
import {
  PassiveMathWidget,
  PendingClickCoords,
  VisualMathWidget,
  VisualWidgetRuntime,
} from "./visualMathWidget";

export const refreshVisualMathEffect = StateEffect.define<null>();
const visualMathFallbackEffect = StateEffect.define<string>();

export interface VisualMathExtensionOptions {
  isEnabled: () => boolean;
  isArrowEntryEnabled?: () => boolean;
  bridgeConfig: VisualBridgeConfig;
  ensureFocusBridge?: (view: EditorView) => void;
}

interface VisualFieldValue {
  decorations: DecorationSet;
  active: boolean;
  hasBlockWidget: boolean;
  region: MathRegion | null;
  failedBlockKey: string | null;
}

const EMPTY_FIELD_VALUE: VisualFieldValue = {
  decorations: Decoration.none,
  active: false,
  hasBlockWidget: false,
  region: null,
  failedBlockKey: null,
};

let activeVisualFieldRef: StateField<VisualFieldValue> | null = null;

/**
 * Returns true when visual (hidden-source) math editing is currently active for `state`.
 */
export function isVisualMathActive(state: EditorState): boolean {
  if (!activeVisualFieldRef) return false;
  return Boolean(state.field(activeVisualFieldRef, false)?.active);
}

function findEmptyInlinePairRegion(state: EditorState, pos: number): MathRegion | null {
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

function findActiveVisualRegion(state: EditorState, pos: number): MathRegion | null {
  if (isInCodeOrFrontmatter(state, pos)) return null;
  const region = findMathRegion(state, pos);
  if (region) {
    return region.isClosed ? region : null;
  }
  return findEmptyInlinePairRegion(state, pos);
}

function findAdjacentClosedMathRegion(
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

function buildPassiveBoundaryFieldValue(
  state: EditorState,
  pos: number,
  options: VisualMathExtensionOptions,
  failedBlockKey: string | null
): VisualFieldValue {
  const candidates: MathRegion[] = [];
  const seen = new Set<number>();
  const leftAdj = findAdjacentClosedMathRegion(state, pos, -1);
  const rightAdj = findAdjacentClosedMathRegion(state, pos, 1);

  for (const r of [leftAdj, rightAdj]) {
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
    if (!buildAnnotatedRenderTex(tree).ok) continue;

    const tex = convertOutputDialect(raw.trim(), raw.trim().length, "latex").insert;
    const isBlockWidget = isStandaloneBlockMath(state.doc, region);
    if (isBlockWidget) hasBlockWidget = true;
    const widget = new PassiveMathWidget(tex, region.isBlock, isBlockWidget);
    decos.push(Decoration.replace({ widget, block: isBlockWidget }).range(region.blockFrom, region.blockTo));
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
  };
}

function computeVisualFieldValue(
  state: EditorState,
  options: VisualMathExtensionOptions,
  runtime: VisualWidgetRuntime,
  failedBlockKey: string | null
): VisualFieldValue {
  if (!options.isEnabled() || state.readOnly) return EMPTY_FIELD_VALUE;
  if (!state.field(editorLivePreviewField, false)) return EMPTY_FIELD_VALUE;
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
  const relPos = sel.head - region.contentFrom;
  const caretStopIdx = findCaretStopIndex(stops, relPos);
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

  const deco = Decoration.replace({ widget, block: isBlockWidget }).range(
    region.blockFrom,
    region.blockTo
  );

  return {
    decorations: Decoration.set([deco]),
    active: true,
    hasBlockWidget: isBlockWidget,
    region,
    failedBlockKey: null,
  };
}

function resolveRegionFromClickedMathEl(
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

function findEntryRegionForArrow(state: EditorState, pos: number, dir: -1 | 1): MathRegion | null {
  const direct = findAdjacentClosedMathRegion(state, pos, dir);
  if (direct) return direct;

  // Cross-line 1-step entry into standalone `$$...$$` block math from adjacent line edge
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
 * Unified CM6 extension enabling hidden-source WYSIWYG editing for both inline (`$...$`)
 * and block (`$$...$$`) math in Obsidian Live Preview.
 */
export function createVisualMathExtension(options: VisualMathExtensionOptions): Extension {
  const pendingClicks = new WeakMap<EditorView, PendingClickCoords>();
  const wantsFocusMap = new WeakMap<EditorView, boolean>();

  const fieldRef: { current: StateField<VisualFieldValue> | null } = { current: null };

  const runtime: VisualWidgetRuntime = {
    bridgeConfig: options.bridgeConfig,
    ensureFocusBridge: (view) => {
      options.ensureFocusBridge?.(view);
    },
    getPendingClick: (view) => pendingClicks.get(view) ?? null,
    clearPendingClick: (view) => {
      pendingClicks.delete(view);
    },
    setWantsFocus: (view, wants) => {
      wantsFocusMap.set(view, wants);
    },
    getWantsFocus: (view) => wantsFocusMap.get(view) ?? false,
    triggerFallback: (view, blockKey) => {
      wantsFocusMap.set(view, false);
      view.dispatch({ effects: visualMathFallbackEffect.of(blockKey) });
      view.focus();
    },
    isVisualActive: (view) => {
      if (!fieldRef.current) return false;
      return Boolean(view.state.field(fieldRef.current, false)?.active);
    },
  };

  const visualField = StateField.define<VisualFieldValue>({
    create(state) {
      return computeVisualFieldValue(state, options, runtime, null);
    },
    update(prev, tr) {
      let failedBlockKey = prev.failedBlockKey;
      let forceRefresh = false;

      for (const effect of tr.effects) {
        if (effect.is(refreshVisualMathEffect)) {
          forceRefresh = true;
          failedBlockKey = null;
        } else if (effect.is(visualMathFallbackEffect)) {
          failedBlockKey = effect.value;
          forceRefresh = true;
        }
      }

      const prevLp = Boolean(tr.startState.field(editorLivePreviewField, false));
      const nextLp = Boolean(tr.state.field(editorLivePreviewField, false));
      if (!tr.docChanged && !tr.selection && !forceRefresh && prevLp === nextLp) {
        return prev;
      }

      return computeVisualFieldValue(tr.state, options, runtime, failedBlockKey);
    },
    provide: (f) => Prec.highest(EditorView.decorations.from(f, (v) => v.decorations)),
  });

  fieldRef.current = visualField;
  activeVisualFieldRef = visualField;

  const enterRegionAtBoundary = (
    view: EditorView,
    region: MathRegion,
    preferEnd: boolean,
    focusSync = false
  ): boolean => {
    const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
    const tree = analyzeMathRegion(view.state, region, { parseAmbiguousBars }).tree;
    if (!buildAnnotatedRenderTex(tree).ok) return false;

    const stops = collectCaretStops(tree);
    if (stops.length === 0) return false;
    const initialRelPos = preferEnd ? stops[stops.length - 1].offset : stops[0].offset;
    const norm = !view.state.readOnly
      ? planBracelessScriptNormalization(tree, initialRelPos)
      : null;

    runtime.ensureFocusBridge(view);
    wantsFocusMap.set(view, true);
    if (norm) {
      view.dispatch({
        changes: norm.edits.map((e) => ({
          from: region.contentFrom + e.from,
          to: region.contentFrom + e.to,
          insert: e.insert,
        })),
        selection: { anchor: region.contentFrom + norm.mappedRelPos },
        scrollIntoView: true,
        annotations: [Transaction.addToHistory.of(false)],
        userEvent: "select.struct-latex",
      });
    } else {
      view.dispatch({
        selection: { anchor: region.contentFrom + initialRelPos },
        scrollIntoView: true,
        userEvent: "select.struct-latex",
      });
    }
    if (focusSync) {
      const proxy = view.contentDOM.querySelector<HTMLTextAreaElement>(`.${VISUAL_PROXY_CLASS}`);
      if (proxy && proxy.isConnected && view.dom.ownerDocument.activeElement !== proxy) {
        proxy.focus({ preventScroll: true });
      }
    }
    return true;
  };

  const boundaryKeydown = Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (!options.isEnabled()) return false;
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return false;

        const { state } = view;
        if (state.readOnly || view.composing || event.isComposing) return false;
        if (!state.field(editorLivePreviewField, false)) return false;
        if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
        if (state.field(visualField, false)?.active) return false;

        const dir: -1 | 1 = event.key === "ArrowRight" ? 1 : -1;
        const head = state.selection.main.head;
        const region = findEntryRegionForArrow(state, head, dir);
        if (!region) return false;

        if (!(options.isArrowEntryEnabled?.() ?? true)) {
          const skipTarget = resolveArrowSkipTarget(state.doc, region, dir);
          if (skipTarget === head) return false;
          view.dispatch({
            selection: { anchor: skipTarget },
            scrollIntoView: true,
            userEvent: "select.struct-latex",
          });
          event.preventDefault();
          event.stopPropagation();
          return true;
        }

        if (!enterRegionAtBoundary(view, region, dir === -1)) return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
    })
  );

  const captureAndSyncPlugin = ViewPlugin.fromClass(
    class {
      private readonly onMouseDownCapture: (event: MouseEvent) => void;
      private readonly onClickCapture: (event: MouseEvent) => void;
      private pendingDragCleanup: (() => void) | null = null;
      private normalizeScheduled = false;

      constructor(private readonly view: EditorView) {
        void ensureMathJax();
        this.syncClasses(view);
        this.scheduleActiveNormalization(view, false);

        const clearPendingDrag = (): void => {
          if (this.pendingDragCleanup) {
            this.pendingDragCleanup();
            this.pendingDragCleanup = null;
          }
        };

        const interceptMathPointer = (event: MouseEvent, isClick: boolean): void => {
          if (!options.isEnabled() || event.button !== 0) return;
          if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
          if (view.state.readOnly || !view.state.field(editorLivePreviewField, false)) return;

          const target = event.target as Element | null;
          if (!target || target.closest(".sl-visual-math")) return;
          if (target.closest(".edit-block-button")) return;

          const mathEl = target.closest(".sl-passive-math, .math, .math-block");
          if (!mathEl) {
            if (!isClick) {
              clearPendingDrag();
              pendingClicks.delete(view);
              wantsFocusMap.set(view, false);
            }
            return;
          }

          const region = resolveRegionFromClickedMathEl(view, mathEl, event.clientX, event.clientY);
          if (!region) return;

          const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
          const tree = analyzeMathRegion(view.state, region, { parseAmbiguousBars }).tree;
          if (!buildAnnotatedRenderTex(tree).ok) return;

          event.preventDefault();
          event.stopPropagation();
          if (isClick) return;

          clearPendingDrag();
          const pending: PendingClickCoords = {
            clientX: event.clientX,
            clientY: event.clientY,
            at: Date.now(),
            pointerDown: !options.bridgeConfig.isMobile,
          };
          pendingClicks.set(view, pending);

          if (pending.pointerDown) {
            const win = view.dom.ownerDocument.defaultView ?? window;
            const onMove = (ev: MouseEvent): void => {
              if ((ev.buttons & 1) === 0) {
                onUp();
                return;
              }
              pending.dragClientX = ev.clientX;
              pending.dragClientY = ev.clientY;
            };
            const onUp = (): void => {
              pending.pointerDown = false;
              clearPendingDrag();
            };
            win.addEventListener("mousemove", onMove, true);
            win.addEventListener("mouseup", onUp, true);
            this.pendingDragCleanup = () => {
              win.removeEventListener("mousemove", onMove, true);
              win.removeEventListener("mouseup", onUp, true);
            };
          }

          enterRegionAtBoundary(view, region, false, true);
        };

        this.onMouseDownCapture = (e) => interceptMathPointer(e, false);
        this.onClickCapture = (e) => interceptMathPointer(e, true);
        view.contentDOM.addEventListener("mousedown", this.onMouseDownCapture, true);
        view.contentDOM.addEventListener("click", this.onClickCapture, true);
      }

      update(update: ViewUpdate): void {
        this.syncClasses(update.view);
        const isHistoryNav = update.transactions.some(
          (tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo")
        );
        if (!isHistoryNav) {
          this.scheduleActiveNormalization(update.view, update.docChanged);
        }
      }

      destroy(): void {
        if (this.pendingDragCleanup) {
          this.pendingDragCleanup();
          this.pendingDragCleanup = null;
        }
        this.view.contentDOM.removeEventListener("mousedown", this.onMouseDownCapture, true);
        this.view.contentDOM.removeEventListener("click", this.onClickCapture, true);
      }

      private syncClasses(view: EditorView): void {
        const val = view.state.field(visualField, false);
        view.dom.classList.toggle("sl-visual-active", Boolean(val?.active));
        view.dom.classList.toggle("sl-visual-block-active", Boolean(val?.hasBlockWidget));
      }

      private scheduleActiveNormalization(view: EditorView, fromDocChange: boolean): void {
        if (this.normalizeScheduled) return;
        const val = view.state.field(visualField, false);
        if (!val?.active || !val.region || view.state.readOnly || view.composing) return;
        if (view.state.selection.ranges.length !== 1 || !view.state.selection.main.empty) return;
        if (val.region.contentFrom === val.region.contentTo) return;

        const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
        const tree = analyzeMathRegion(view.state, val.region, { parseAmbiguousBars }).tree;
        const relPos = view.state.selection.main.head - val.region.contentFrom;
        if (
          !planBracelessScriptNormalization(tree, relPos, {
            deferUnknownCommandAtCursor: fromDocChange,
          })
        ) {
          return;
        }

        this.normalizeScheduled = true;
        queueMicrotask(() => {
          this.normalizeScheduled = false;
          if (!view.dom.isConnected || view.state.readOnly || view.composing) return;
          const cur = view.state.field(visualField, false);
          if (!cur?.active || !cur.region) return;
          if (view.state.selection.ranges.length !== 1 || !view.state.selection.main.empty) return;
          if (cur.region.contentFrom === cur.region.contentTo) return;

          const curTree = analyzeMathRegion(view.state, cur.region, { parseAmbiguousBars }).tree;
          const curRelPos = view.state.selection.main.head - cur.region.contentFrom;
          const plan = planBracelessScriptNormalization(curTree, curRelPos, {
            deferUnknownCommandAtCursor: fromDocChange,
          });
          if (!plan) return;

          const region = cur.region;
          view.dispatch({
            changes: plan.edits.map((e) => ({
              from: region.contentFrom + e.from,
              to: region.contentFrom + e.to,
              insert: e.insert,
            })),
            selection: { anchor: region.contentFrom + plan.mappedRelPos },
            scrollIntoView: true,
            annotations: fromDocChange ? undefined : [Transaction.addToHistory.of(false)],
            userEvent: fromDocChange ? "input.type" : "struct-latex.normalize",
          });
        });
      }
    }
  );

  return [visualField, boundaryKeydown, captureAndSyncPlugin];
}
