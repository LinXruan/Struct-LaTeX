import { syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, Extension, Prec, StateEffect, StateField, Text } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { buildMathTree } from "../../parser/builder";
import { collectCaretStops, findCaretStopIndex } from "../../visual/caretModel";
import { buildAnnotatedRenderTex } from "../../visual/renderTexBuilder";
import {
  analyzeMathRegion,
  findMathRegion,
  isInCodeOrFrontmatter,
  isMathBeginName,
  isMathEndName,
  MathRegion,
} from "../mathRegion";
import { VisualBridgeConfig } from "./visualInputBridge";
import {
  PendingClickCoords,
  VisualMathWidget,
  VisualWidgetRuntime,
} from "./visualMathWidget";

export const refreshVisualMathEffect = StateEffect.define<null>();
const visualMathFallbackEffect = StateEffect.define<string>();

export interface VisualMathExtensionOptions {
  isEnabled: () => boolean;
  bridgeConfig: VisualBridgeConfig;
}

interface VisualFieldValue {
  decorations: DecorationSet;
  active: boolean;
  isBlockWidget: boolean;
  region: MathRegion | null;
  failedBlockKey: string | null;
}

const EMPTY_FIELD_VALUE: VisualFieldValue = {
  decorations: Decoration.none,
  active: false,
  isBlockWidget: false,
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

function shouldUseBlockReplace(doc: Text, region: MathRegion): boolean {
  if (!region.isBlock) return false;
  const startLine = doc.lineAt(region.blockFrom);
  const endLine = doc.lineAt(region.blockTo);
  return region.blockFrom === startLine.from && region.blockTo === endLine.to;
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
  if (!sel.empty) return EMPTY_FIELD_VALUE;

  const region = findActiveVisualRegion(state, sel.head);
  if (!region) return EMPTY_FIELD_VALUE;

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
  const caretStopIdx = findCaretStopIndex(stops, relPos, sel.assoc);
  const isBlockWidget = shouldUseBlockReplace(state.doc, region);

  const widget = new VisualMathWidget({
    region,
    source,
    annotatedTex: annotated.tex,
    stops,
    caretStopIdx: Math.max(0, caretStopIdx),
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
    isBlockWidget,
    region,
    failedBlockKey: null,
  };
}

function findAdjacentClosedMathRegion(
  state: EditorState,
  pos: number,
  dir: -1 | 1
): MathRegion | null {
  if (isInCodeOrFrontmatter(state, pos)) return null;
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
 * Unified CM6 extension enabling hidden-source WYSIWYG editing for both inline (`$...$`)
 * and block (`$$...$$`) math in Obsidian Live Preview.
 */
export function createVisualMathExtension(options: VisualMathExtensionOptions): Extension {
  const pendingClicks = new WeakMap<EditorView, PendingClickCoords>();
  const wantsFocusMap = new WeakMap<EditorView, boolean>();

  const fieldRef: { current: StateField<VisualFieldValue> | null } = { current: null };

  const runtime: VisualWidgetRuntime = {
    bridgeConfig: options.bridgeConfig,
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

  const boundaryNavAndClick = Prec.highest(
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!options.isEnabled() || event.button !== 0) return false;
        const target = event.target as Element | null;
        if (!target || target.closest(".sl-visual-math")) return false;
        if (target.closest(".math, .math-block, mjx-container")) {
          pendingClicks.set(view, {
            clientX: event.clientX,
            clientY: event.clientY,
            at: Date.now(),
          });
          wantsFocusMap.set(view, true);
        } else {
          pendingClicks.delete(view);
          wantsFocusMap.set(view, false);
        }
        return false;
      },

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
        const pos = state.selection.main.head;
        const region = findAdjacentClosedMathRegion(state, pos, dir);
        if (!region) return false;

        const parseAmbiguousBars = options.bridgeConfig.getParseAmbiguousBars();
        const tree = analyzeMathRegion(state, region, { parseAmbiguousBars }).tree;
        if (!buildAnnotatedRenderTex(tree).ok) return false;

        const stops = collectCaretStops(tree);
        if (stops.length === 0) return false;
        const targetStop = dir === 1 ? stops[0] : stops[stops.length - 1];

        event.preventDefault();
        event.stopPropagation();
        wantsFocusMap.set(view, true);
        view.dispatch({
          selection: EditorSelection.cursor(
            region.contentFrom + targetStop.offset,
            targetStop.assoc
          ),
          scrollIntoView: true,
          userEvent: "select.struct-latex",
        });
        return true;
      },
    })
  );

  const rootClassSync = ViewPlugin.fromClass(
    class {
      constructor(view: EditorView) {
        this.sync(view);
      }

      update(update: ViewUpdate): void {
        this.sync(update.view);
      }

      destroy(): void {
        // Nothing persistent outside DOM classes cleared on next update
      }

      private sync(view: EditorView): void {
        const val = view.state.field(visualField, false);
        view.dom.classList.toggle("sl-visual-active", Boolean(val?.active));
        view.dom.classList.toggle("sl-visual-block-active", Boolean(val?.isBlockWidget));
      }
    }
  );

  return [visualField, boundaryNavAndClick, rootClassSync];
}
