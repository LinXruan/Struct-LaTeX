import { EditorState, Extension, Prec, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { MathTree } from "../parser/types";
import { CaretStop, collectCaretStops } from "../visual/caretModel";
import { buildAnnotatedRenderTex } from "../visual/renderTexBuilder";
import {
  BlockMathPreviewConfig,
  BlockMathPreviewTarget,
  classifyBlockPreviewTransition,
  resolveBlockMathPreviewTarget,
} from "./blockMathPreviewState";
import { didSyntaxTreeChange } from "./editorRefresh";
import { MathPreviewStage } from "./mathPreviewStage";
import { analyzeMathRegion } from "./mathRegion";
import { isVisualMathActive } from "./visual/visualRegionLocator";

export const refreshBlockMathPreviewEffect = StateEffect.define<null>();

const setBlockPreviewFocusEffect = StateEffect.define<boolean>();

export interface BlockMathPreviewOptions {
  getConfig: () => BlockMathPreviewConfig;
}

interface BlockPreviewWidgetData {
  readonly target: BlockMathPreviewTarget;
  readonly tree: MathTree;
  readonly stops: readonly CaretStop[];
  readonly annotatedTex: string | null;
  readonly hasFocus: boolean;
  readonly selAnchor: number;
  readonly selHead: number;
}

interface BlockPreviewFieldState {
  readonly target: BlockMathPreviewTarget | null;
  readonly docSlice: string;
  readonly tree: MathTree | null;
  readonly stops: readonly CaretStop[];
  readonly annotatedTex: string | null;
  readonly decorations: DecorationSet;
}

const EMPTY_FIELD_STATE: BlockPreviewFieldState = {
  target: null,
  docSlice: "",
  tree: null,
  stops: [],
  annotatedTex: null,
  decorations: Decoration.none,
};

function renderIdentityEqual(a: BlockMathPreviewTarget, b: BlockMathPreviewTarget): boolean {
  return (
    a.blockFrom === b.blockFrom &&
    a.blockTo === b.blockTo &&
    a.contentFrom === b.contentFrom &&
    a.contentTo === b.contentTo &&
    a.endLineTo === b.endLineTo &&
    a.quoteDepth === b.quoteDepth &&
    a.tex === b.tex &&
    a.parseAmbiguousBars === b.parseAmbiguousBars
  );
}

class BlockPreviewSession {
  readonly root: HTMLElement;
  private readonly stage: MathPreviewStage;

  constructor(data: BlockPreviewWidgetData, view: EditorView) {
    this.root = createDiv({
      cls: "sl-block-preview",
      attr: { contenteditable: "false" },
    });
    this.stage = new MathPreviewStage(this.root, {
      display: true,
      observeTargets: [this.root, view.contentDOM],
      interactive: {
        view,
        allowScrollbarBypass: true,
      },
    });
    this.update(data);
  }

  update(data: BlockPreviewWidgetData): void {
    const depth = data.target.quoteDepth;
    this.root.classList.toggle("is-in-quote", depth > 0);
    if (depth > 0) {
      this.root.style.setProperty("--sl-quote-depth", String(depth));
    } else {
      this.root.style.removeProperty("--sl-quote-depth");
    }

    this.stage.sync({
      tree: data.tree,
      stops: data.stops,
      annotatedTex: data.annotatedTex,
      fallbackTex: data.target.tex,
      display: true,
      showOverlay: true,
      hasFocus: data.hasFocus,
      selAnchor: data.selAnchor,
      selHead: data.selHead,
      tokenCaretMode: data.target.tokenCaretMode,
      contentFrom: data.target.contentFrom,
      contentTo: data.target.contentTo,
    });
  }

  destroy(): void {
    this.stage.destroy();
  }
}

const blockPreviewSessions = new WeakMap<HTMLElement, BlockPreviewSession>();

class BlockMathPreviewWidget extends WidgetType {
  constructor(readonly data: BlockPreviewWidgetData) {
    super();
  }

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
    const session = blockPreviewSessions.get(dom);
    if (!session) return;
    session.destroy();
    blockPreviewSessions.delete(dom);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function isNativeLivePreviewCandidate(el: Element | null): el is HTMLElement {
  if (!el || !el.instanceOf(HTMLElement)) return false;
  if (el.classList.contains("sl-block-preview") || el.classList.contains("sl-visual-block")) {
    return false;
  }
  return (
    el.classList.contains("math-block") ||
    (el.classList.contains("cm-embed-block") &&
      (el.classList.contains("cm-math") || el.querySelector(".math-block") !== null)) ||
    (el.classList.contains("cm-preview-code-block") && el.querySelector(".math-block") !== null)
  );
}

function buildBlockFieldState(
  state: EditorState,
  target: BlockMathPreviewTarget,
  docSlice: string,
  hasFocus: boolean,
  cached?: Pick<BlockPreviewFieldState, "tree" | "stops" | "annotatedTex"> | null
): BlockPreviewFieldState {
  let tree = cached?.tree ?? null;
  let stops = cached?.stops ?? [];
  let annotatedTex = cached?.annotatedTex ?? null;

  if (!tree) {
    tree = analyzeMathRegion(
      state,
      {
        blockFrom: target.blockFrom,
        blockTo: target.blockTo,
        contentFrom: target.contentFrom,
        contentTo: target.contentTo,
        isBlock: true,
        isClosed: true,
      },
      { parseAmbiguousBars: target.parseAmbiguousBars }
    ).tree;
    stops = collectCaretStops(tree);
    const built = buildAnnotatedRenderTex(tree);
    annotatedTex = built.ok ? built.tex : null;
  }

  const main = state.selection.main;
  const widget = new BlockMathPreviewWidget({
    target,
    tree,
    stops,
    annotatedTex,
    hasFocus,
    selAnchor: main.anchor - target.contentFrom,
    selHead: main.head - target.contentFrom,
  });

  return {
    target,
    docSlice,
    tree,
    stops,
    annotatedTex,
    decorations: Decoration.set([
      Decoration.widget({ widget, block: true, side: 1 }).range(target.endLineTo),
    ]),
  };
}

/**
 * Displays an annotated MathJax block preview with live visual caret and strict complete-object
 * selection highlights directly below closed `$$...$$` / `\[...\]` source blocks in Live Preview,
 * safely suppressing only the same-block native Obsidian `.math-block` live preview.
 */
export function createBlockMathPreviewExtension(options: BlockMathPreviewOptions): Extension {
  const editorFocusField = StateField.define<boolean>({
    create: () => false,
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setBlockPreviewFocusEffect)) return effect.value;
      }
      return value;
    },
  });

  const computeState = (
    state: EditorState,
    prev?: BlockPreviewFieldState
  ): BlockPreviewFieldState => {
    if (!state.field(editorLivePreviewField, false)) return EMPTY_FIELD_STATE;
    if (state.readOnly || isVisualMathActive(state)) return EMPTY_FIELD_STATE;

    const target = resolveBlockMathPreviewTarget(state, options.getConfig());
    if (!target) return EMPTY_FIELD_STATE;

    const hasFocus = Boolean(state.field(editorFocusField, false));
    const docSlice = state.doc.sliceString(target.contentFrom, target.contentTo);
    const reuseCache =
      prev?.target &&
      prev.tree &&
      prev.docSlice === docSlice &&
      renderIdentityEqual(prev.target, target)
        ? prev
        : null;
    return buildBlockFieldState(state, target, docSlice, hasFocus, reuseCache);
  };

  const blockPreviewField = StateField.define<BlockPreviewFieldState>({
    create: (state) => computeState(state),
    update(prev, tr) {
      const transition = classifyBlockPreviewTransition({
        docChanged: tr.docChanged,
        selectionChanged: Boolean(tr.selection),
        syntaxTreeChanged: didSyntaxTreeChange(tr.startState, tr.state),
        relevantEffect: tr.effects.some(
          (e) => e.is(refreshBlockMathPreviewEffect) || e.is(setBlockPreviewFocusEffect)
        ),
        prevLivePreview: Boolean(tr.startState.field(editorLivePreviewField, false)),
        nextLivePreview: Boolean(tr.state.field(editorLivePreviewField, false)),
        prevVisual: isVisualMathActive(tr.startState),
        nextVisual: isVisualMathActive(tr.state),
        prevReadOnly: tr.startState.readOnly,
        nextReadOnly: tr.state.readOnly,
      });

      if (transition === "keep") return prev;
      if (transition === "clear") return EMPTY_FIELD_STATE;
      return computeState(tr.state, prev);
    },
    provide: (field) => [Prec.highest(EditorView.decorations.from(field, (v) => v.decorations))],
  });

  const syncPlugin = ViewPlugin.fromClass(
    class {
      private destroyed = false;
      private suppressedEl: HTMLElement | null = null;
      private measureScheduled = false;

      constructor(private readonly view: EditorView) {
        this.syncFocus();
        this.syncHostState();
      }

      update(update: ViewUpdate): void {
        if (update.focusChanged) {
          this.syncFocus();
        }
        this.syncHostState();
      }

      destroy(): void {
        this.destroyed = true;
        this.clearSuppressed();
        this.view.dom.classList.remove("sl-block-preview-active");
      }

      private syncFocus(): void {
        const focused = this.view.hasFocus;
        if (focused === this.view.state.field(editorFocusField, false)) return;
        queueMicrotask(() => {
          if (this.destroyed) return;
          const current = this.view.hasFocus;
          if (current !== this.view.state.field(editorFocusField, false)) {
            this.view.dispatch({
              effects: setBlockPreviewFocusEffect.of(current),
              annotations: [Transaction.addToHistory.of(false)],
            });
          }
        });
      }

      private clearSuppressed(): void {
        if (this.suppressedEl) {
          this.suppressedEl.classList.remove("sl-native-block-preview-hidden");
          this.suppressedEl = null;
        }
      }

      private syncHostState(): void {
        const target = this.view.state.field(blockPreviewField, false)?.target ?? null;
        this.view.dom.classList.toggle("sl-block-preview-active", target !== null);
        if (!target) {
          this.clearSuppressed();
          return;
        }
        if (this.measureScheduled) return;
        this.measureScheduled = true;
        this.view.requestMeasure({
          read: () => {
            this.measureScheduled = false;
            if (this.destroyed) return null;
            const curTarget = this.view.state.field(blockPreviewField, false)?.target ?? null;
            if (!curTarget) return null;
            const previewEl = this.view.contentDOM.querySelector(".sl-block-preview");
            if (!previewEl) return null;

            for (const dir of ["nextElementSibling", "previousElementSibling"] as const) {
              let sib: Element | null = previewEl[dir];
              while (sib && !sib.classList.contains("cm-line")) {
                if (isNativeLivePreviewCandidate(sib)) {
                  try {
                    const pos = this.view.posAtDOM(sib);
                    if (pos >= curTarget.blockFrom && pos <= curTarget.endLineTo) {
                      return sib;
                    }
                  } catch {
                    // Ignore unmounted DOM sibling
                  }
                }
                sib = sib[dir];
              }
            }
            return null;
          },
          write: (matched) => {
            if (this.destroyed) return;
            if (this.suppressedEl && this.suppressedEl !== matched) {
              this.suppressedEl.classList.remove("sl-native-block-preview-hidden");
            }
            this.suppressedEl = matched;
            if (matched) {
              matched.classList.add("sl-native-block-preview-hidden");
            }
          },
        });
      }
    }
  );

  return [editorFocusField, blockPreviewField, syncPlugin];
}
