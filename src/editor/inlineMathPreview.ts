import { Compartment, EditorState, Extension, StateEffect, StateField, Transaction } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  showTooltip,
  Tooltip,
  tooltips,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { setTableCellEditorEffect } from "./editorHostContext";
import { resolveTableTooltipPortalParent } from "./editorHostScroll";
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
  const tooltipPortalCompartment = new Compartment();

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
          (e) =>
            e.is(refreshInlineMathPreviewEffect) ||
            e.is(setEditorFocusEffect) ||
            e.is(setTableCellEditorEffect)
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

  const hostSyncPlugin = ViewPlugin.fromClass(
    class {
      private destroyed = false;
      private syncScheduled = false;
      private portalParent: HTMLElement | null = null;

      constructor(private readonly view: EditorView) {
        this.scheduleHostSync();
      }

      update(update: ViewUpdate): void {
        if (
          update.focusChanged ||
          this.computeNextPortalParent() !== this.portalParent
        ) {
          this.scheduleHostSync();
        }
      }

      destroy(): void {
        this.destroyed = true;
      }

      private computeNextPortalParent(): HTMLElement | null {
        const desired = resolveTableTooltipPortalParent(this.view.dom);
        if (!desired && this.portalParent && this.view.dom.isConnected === false) {
          return this.portalParent;
        }
        return desired;
      }

      private scheduleHostSync(): void {
        if (this.destroyed || this.syncScheduled) return;
        const focusDiffers =
          this.view.hasFocus !== this.view.state.field(editorFocusField, false);
        const portalDiffers = this.computeNextPortalParent() !== this.portalParent;
        if (!focusDiffers && !portalDiffers) return;
        this.syncScheduled = true;
        queueMicrotask(() => {
          this.syncScheduled = false;
          if (this.destroyed) return;
          const effects: StateEffect<unknown>[] = [];
          const currentFocus = this.view.hasFocus;
          if (currentFocus !== this.view.state.field(editorFocusField, false)) {
            effects.push(setEditorFocusEffect.of(currentFocus));
          }
          const nextPortal = this.computeNextPortalParent();
          if (nextPortal !== this.portalParent) {
            this.portalParent = nextPortal;
            effects.push(
              tooltipPortalCompartment.reconfigure(
                nextPortal ? tooltips({ parent: nextPortal }) : []
              )
            );
          }
          if (effects.length > 0) {
            this.view.dispatch({
              effects,
              annotations: [Transaction.addToHistory.of(false)],
            });
          }
        });
      }
    }
  );

  return [
    tooltipPortalCompartment.of([]),
    editorFocusField,
    previewStateField,
    hostSyncPlugin,
  ];
}
