import { EditorState, Extension, StateEffect, StateField, Transaction } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  showTooltip,
  Tooltip,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { didSyntaxTreeChange } from "./editorRefresh";
import {
  classifyInlinePreviewTransition,
  InlineMathPreviewResolveConfig,
  InlineMathPreviewTarget,
  resolveInlineMathPreviewTarget,
  resolveInlinePreviewStrutRange,
} from "./inlineMathPreviewState";
import { InlinePreviewTooltipController } from "./inlineMathPreviewView";
import { isVisualMathActive } from "./visual/visualRegionLocator";

export const refreshInlineMathPreviewEffect = StateEffect.define<null>();

const setEditorFocusEffect = StateEffect.define<boolean>();

const STRUT_BELOW_MARK = Decoration.mark({ class: "struct-latex-inline-preview-strut-below" });
const STRUT_ABOVE_MARK = Decoration.mark({ class: "struct-latex-inline-preview-strut-above" });

export interface InlineMathPreviewOptions {
  getConfig: () => InlineMathPreviewResolveConfig;
}

interface PreviewTooltip extends Tooltip {
  readonly target: InlineMathPreviewTarget;
}

interface PreviewFieldState {
  readonly tooltip: PreviewTooltip | null;
  readonly strutDecos: DecorationSet;
}

const EMPTY_FIELD_STATE: PreviewFieldState = {
  tooltip: null,
  strutDecos: Decoration.none,
};

function targetsEqual(a: InlineMathPreviewTarget, b: InlineMathPreviewTarget): boolean {
  return (
    a.blockFrom === b.blockFrom &&
    a.blockTo === b.blockTo &&
    a.contentFrom === b.contentFrom &&
    a.contentTo === b.contentTo &&
    a.tex === b.tex &&
    a.position === b.position &&
    a.occupyLine === b.occupyLine &&
    a.align === b.align &&
    a.cursorEnabled === b.cursorEnabled &&
    a.tokenCaretMode === b.tokenCaretMode &&
    a.parseAmbiguousBars === b.parseAmbiguousBars
  );
}

function buildStrutDecorations(
  state: EditorState,
  target: InlineMathPreviewTarget | null
): DecorationSet {
  if (!target) return Decoration.none;
  const strut = resolveInlinePreviewStrutRange(state.doc, target);
  if (!strut) return Decoration.none;
  const mark = strut.side === "above" ? STRUT_ABOVE_MARK : STRUT_BELOW_MARK;
  return Decoration.set([mark.range(strut.from, strut.to)]);
}

/**
 * Displays a live MathJax preview above or below inline `$...$` / `\(...\)` formulas
 * in Obsidian Live Preview, with single-line centering, wrapped flush-left alignment,
 * optional visual-line space reservation, and continuous display during selections.
 */
export function createInlineMathPreviewExtension(options: InlineMathPreviewOptions): Extension {
  const editorFocusField = StateField.define<boolean>({
    create: () => false,
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setEditorFocusEffect)) return effect.value;
      }
      return value;
    },
  });

  const getActiveTarget = (state: EditorState): InlineMathPreviewTarget | null =>
    state.field(previewStateField, false)?.tooltip?.target ?? null;

  // Distinct stable create functions per (position, occupyLine) pair let CM6 reuse the same
  // TooltipView DOM across keystrokes/selections while cleanly resetting CM6's internal `above`
  // state whenever the user switches position or occupancy settings.
  const createFactories = {
    belowOccupy: (view: EditorView) => new InlinePreviewTooltipController(view, getActiveTarget, true),
    belowFloat: (view: EditorView) => new InlinePreviewTooltipController(view, getActiveTarget, false),
    aboveOccupy: (view: EditorView) => new InlinePreviewTooltipController(view, getActiveTarget, true),
    aboveFloat: (view: EditorView) => new InlinePreviewTooltipController(view, getActiveTarget, false),
  };

  const makeTooltip = (target: InlineMathPreviewTarget): PreviewTooltip => {
    const create =
      target.position === "above"
        ? target.occupyLine
          ? createFactories.aboveOccupy
          : createFactories.aboveFloat
        : target.occupyLine
          ? createFactories.belowOccupy
          : createFactories.belowFloat;
    return {
      pos: target.blockFrom,
      end: target.blockTo,
      above: target.position === "above",
      strictSide: target.occupyLine,
      target,
      create,
    };
  };

  const computeState = (state: EditorState): PreviewFieldState => {
    if (!state.field(editorFocusField, false)) return EMPTY_FIELD_STATE;
    if (!state.field(editorLivePreviewField, false)) return EMPTY_FIELD_STATE;
    if (state.readOnly || isVisualMathActive(state)) return EMPTY_FIELD_STATE;
    const target = resolveInlineMathPreviewTarget(state, options.getConfig());
    if (!target) return EMPTY_FIELD_STATE;
    return {
      tooltip: makeTooltip(target),
      strutDecos: buildStrutDecorations(state, target),
    };
  };

  const previewStateField = StateField.define<PreviewFieldState>({
    create: (state) => computeState(state),
    update(prev, tr) {
      const transition = classifyInlinePreviewTransition({
        docChanged: tr.docChanged,
        selectionChanged: Boolean(tr.selection),
        syntaxTreeChanged: didSyntaxTreeChange(tr.startState, tr.state),
        relevantEffect: tr.effects.some(
          (e) => e.is(refreshInlineMathPreviewEffect) || e.is(setEditorFocusEffect)
        ),
        prevLivePreview: Boolean(tr.startState.field(editorLivePreviewField, false)),
        nextLivePreview: Boolean(tr.state.field(editorLivePreviewField, false)),
        prevVisual: isVisualMathActive(tr.startState),
        nextVisual: isVisualMathActive(tr.state),
        prevReadOnly: tr.startState.readOnly,
        nextReadOnly: tr.state.readOnly,
        hasFocus: Boolean(tr.state.field(editorFocusField, false)),
      });

      if (transition === "keep") return prev;
      if (transition === "clear") return EMPTY_FIELD_STATE;

      const target = resolveInlineMathPreviewTarget(tr.state, options.getConfig());
      if (!target) return EMPTY_FIELD_STATE;
      if (prev.tooltip && targetsEqual(prev.tooltip.target, target)) {
        return prev;
      }
      return {
        tooltip: makeTooltip(target),
        strutDecos: buildStrutDecorations(tr.state, target),
      };
    },
    provide: (field) => [
      showTooltip.from(field, (value) => value.tooltip),
      EditorView.decorations.from(field, (value) => value.strutDecos),
    ],
  });

  const focusSyncPlugin = ViewPlugin.fromClass(
    class {
      private destroyed = false;

      constructor(view: EditorView) {
        this.syncFocus(view);
      }

      update(update: ViewUpdate): void {
        if (update.focusChanged) {
          this.syncFocus(update.view);
        }
      }

      destroy(): void {
        this.destroyed = true;
      }

      private syncFocus(view: EditorView): void {
        const focused = view.hasFocus;
        if (focused === view.state.field(editorFocusField, false)) return;
        queueMicrotask(() => {
          if (this.destroyed) return;
          const current = view.hasFocus;
          if (current !== view.state.field(editorFocusField, false)) {
            view.dispatch({
              effects: setEditorFocusEffect.of(current),
              annotations: [Transaction.addToHistory.of(false)],
            });
          }
        });
      }
    }
  );

  return [editorFocusField, previewStateField, focusSyncPlugin];
}
