import { EditorState, Extension, Prec, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { MathTree } from "../parser/types";
import { CaretStop, collectCaretStops } from "../visual/caretModel";
import { buildAnnotatedRenderTex } from "../visual/renderTexBuilder";
import { BlockMathNativeSuppressor } from "./blockMathNativeSuppressor";
import {
  BlockMathPreviewConfig,
  BlockMathPreviewTarget,
  classifyBlockPreviewTransition,
  resolveBlockMathPreviewTarget,
} from "./blockMathPreviewState";
import { setTableCellEditorEffect } from "./editorHostContext";
import { didSyntaxTreeChange } from "./editorRefresh";
import { MathPreviewStage } from "./mathPreviewStage";
import { analyzeMathRegion } from "./mathRegion";
import { isVisualMathActive } from "./visual/visualRegionLocator";

export const refreshBlockMathPreviewEffect = StateEffect.define<null>();
const setBlockPreviewFocusEffect = StateEffect.define<boolean>();

export interface BlockMathPreviewOptions {
  getConfig: () => BlockMathPreviewConfig;
}

interface BlockPreviewCache {
  readonly tree: MathTree;
  readonly stops: readonly CaretStop[];
  readonly annotatedTex: string | null;
}

interface BlockPreviewWidgetData extends BlockPreviewCache {
  readonly target: BlockMathPreviewTarget;
  readonly hasFocus: boolean;
  readonly selAnchor: number;
  readonly selHead: number;
}

interface BlockPreviewFieldState {
  readonly target: BlockMathPreviewTarget | null;
  readonly docSlice: string;
  readonly cache: BlockPreviewCache | null;
  readonly decorations: DecorationSet;
}

const EMPTY_FIELD_STATE: BlockPreviewFieldState = {
  target: null, docSlice: "", cache: null, decorations: Decoration.none,
};

function renderIdentityEqual(a: BlockMathPreviewTarget, b: BlockMathPreviewTarget): boolean {
  return (
    a.blockFrom === b.blockFrom && a.blockTo === b.blockTo &&
    a.contentFrom === b.contentFrom && a.contentTo === b.contentTo &&
    a.endLineTo === b.endLineTo && a.quoteDepth === b.quoteDepth &&
    a.tex === b.tex && a.parseAmbiguousBars === b.parseAmbiguousBars
  );
}

class BlockPreviewSession {
  readonly root: HTMLElement;
  private readonly stage: MathPreviewStage;

  constructor(data: BlockPreviewWidgetData, view: EditorView) {
    this.root = createDiv({ cls: "sl-block-preview", attr: { contenteditable: "false" } });
    this.stage = new MathPreviewStage(this.root, {
      display: true,
      observeTargets: [this.root],
      interactive: { view, allowScrollbarBypass: true },
    });
    this.update(data);
  }

  update(data: BlockPreviewWidgetData): void {
    const depth = data.target.quoteDepth;
    this.root.classList.toggle("is-in-quote", depth > 0);
    if (depth > 0) this.root.style.setProperty("--sl-quote-depth", String(depth));
    else this.root.style.removeProperty("--sl-quote-depth");
    this.stage.sync({
      tree: data.tree, stops: data.stops, annotatedTex: data.annotatedTex,
      fallbackTex: data.target.tex, display: true, showOverlay: true,
      hasFocus: data.hasFocus, selAnchor: data.selAnchor, selHead: data.selHead,
      tokenCaretMode: data.target.tokenCaretMode,
      contentFrom: data.target.contentFrom, contentTo: data.target.contentTo,
    });
  }

  destroy(): void { this.stage.destroy(); }
}

const blockPreviewSessions = new WeakMap<HTMLElement, BlockPreviewSession>();

class BlockMathPreviewWidget extends WidgetType {
  constructor(readonly data: BlockPreviewWidgetData) { super(); }

  eq(other: BlockMathPreviewWidget): boolean {
    return (
      renderIdentityEqual(this.data.target, other.data.target) &&
      this.data.target.tokenCaretMode === other.data.target.tokenCaretMode &&
      this.data.annotatedTex === other.data.annotatedTex &&
      this.data.hasFocus === other.data.hasFocus &&
      this.data.selAnchor === other.data.selAnchor &&
      this.data.selHead === other.data.selHead
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const session = new BlockPreviewSession(this.data, view);
    blockPreviewSessions.set(session.root, session);
    return session.root;
  }

  updateDOM(dom: HTMLElement): boolean {
    const session = blockPreviewSessions.get(dom);
    if (!session) return false;
    session.update(this.data);
    return true;
  }

  destroy(dom: HTMLElement): void {
    blockPreviewSessions.get(dom)?.destroy();
    blockPreviewSessions.delete(dom);
  }

  ignoreEvent(): boolean { return true; }
}

function buildBlockFieldState(
  state: EditorState,
  target: BlockMathPreviewTarget,
  docSlice: string,
  hasFocus: boolean,
  cached: BlockPreviewCache | null
): BlockPreviewFieldState {
  let cache = cached;
  if (!cache) {
    const region = {
      blockFrom: target.blockFrom, blockTo: target.blockTo,
      contentFrom: target.contentFrom, contentTo: target.contentTo,
      isBlock: true, isClosed: true,
    };
    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars: target.parseAmbiguousBars }).tree;
    const built = buildAnnotatedRenderTex(tree);
    cache = { tree, stops: collectCaretStops(tree), annotatedTex: built.ok ? built.tex : null };
  }
  const main = state.selection.main;
  const widget = new BlockMathPreviewWidget({
    ...cache, target, hasFocus,
    selAnchor: main.anchor - target.contentFrom,
    selHead: main.head - target.contentFrom,
  });
  return {
    target, docSlice, cache,
    decorations: Decoration.set([Decoration.widget({ widget, block: true, side: 1 }).range(target.endLineTo)]),
  };
}

/**
 * Displays an annotated MathJax block preview with live visual caret and strict complete-object
 * selection highlights below closed `$$...$$` / `\[...\]` source blocks in Live Preview.
 */
export function createBlockMathPreviewExtension(options: BlockMathPreviewOptions): Extension {
  const editorFocusField = StateField.define<boolean>({
    create: () => false,
    update(value, tr) {
      for (const e of tr.effects) if (e.is(setBlockPreviewFocusEffect)) return e.value;
      return value;
    },
  });

  const computeState = (state: EditorState, prev?: BlockPreviewFieldState): BlockPreviewFieldState => {
    if (!state.field(editorLivePreviewField, false) || state.readOnly || isVisualMathActive(state)) {
      return EMPTY_FIELD_STATE;
    }
    const target = resolveBlockMathPreviewTarget(state, options.getConfig());
    if (!target) return EMPTY_FIELD_STATE;
    const docSlice = state.doc.sliceString(target.contentFrom, target.contentTo);
    const reuseCache =
      prev?.target && prev.cache && prev.docSlice === docSlice && renderIdentityEqual(prev.target, target)
        ? prev.cache : null;
    return buildBlockFieldState(state, target, docSlice, Boolean(state.field(editorFocusField, false)), reuseCache);
  };

  const blockPreviewField = StateField.define<BlockPreviewFieldState>({
    create: (state) => computeState(state),
    update(prev, tr) {
      const transition = classifyBlockPreviewTransition({
        docChanged: tr.docChanged,
        selectionChanged: Boolean(tr.selection),
        syntaxTreeChanged: didSyntaxTreeChange(tr.startState, tr.state),
        relevantEffect: tr.effects.some(
          (e) =>
            e.is(refreshBlockMathPreviewEffect) ||
            e.is(setBlockPreviewFocusEffect) ||
            e.is(setTableCellEditorEffect)
        ),
        prevLivePreview: Boolean(tr.startState.field(editorLivePreviewField, false)),
        nextLivePreview: Boolean(tr.state.field(editorLivePreviewField, false)),
        prevVisual: isVisualMathActive(tr.startState),
        nextVisual: isVisualMathActive(tr.state),
        prevReadOnly: tr.startState.readOnly,
        nextReadOnly: tr.state.readOnly,
      });
      return transition === "keep" ? prev : transition === "clear" ? EMPTY_FIELD_STATE : computeState(tr.state, prev);
    },
    provide: (field) => [Prec.highest(EditorView.decorations.from(field, (v) => v.decorations))],
  });

  const syncPlugin = ViewPlugin.fromClass(
    class {
      private destroyed = false;
      private readonly suppressor: BlockMathNativeSuppressor;

      constructor(private readonly view: EditorView) {
        this.suppressor = new BlockMathNativeSuppressor(
          view, () => view.state.field(blockPreviewField, false)?.target ?? null
        );
        this.syncFocus();
        this.suppressor.sync();
      }

      update(update: ViewUpdate): void {
        if (update.focusChanged) this.syncFocus();
        this.suppressor.sync();
      }

      destroy(): void { this.destroyed = true; this.suppressor.destroy(); }

      private syncFocus(): void {
        if (this.view.hasFocus === this.view.state.field(editorFocusField, false)) return;
        queueMicrotask(() => {
          if (this.destroyed || this.view.hasFocus === this.view.state.field(editorFocusField, false)) return;
          this.view.dispatch({
            effects: setBlockPreviewFocusEffect.of(this.view.hasFocus),
            annotations: [Transaction.addToHistory.of(false)],
          });
        });
      }
    }
  );

  return [editorFocusField, blockPreviewField, syncPlugin];
}
