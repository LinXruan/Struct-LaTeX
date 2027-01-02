import { Compartment, EditorState, Extension, StateEffect, StateField, Transaction } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  Rect,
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
import { resolveViewportRectSpace } from "./inlineMathPreviewLayout";
import {
  classifyInlinePreviewTransition,
  InlineMathPreviewResolveConfig,
  InlineMathPreviewTarget,
  resolveInlineMathPreviewTarget,
  resolveInlinePreviewStrutRange,
} from "./inlineMathPreviewState";
import { InlinePreviewTooltipController } from "./inlineMathPreviewView";
import { isVimCommandModeState, setVimModeEffect } from "./vimMode";
import { getVisibleViewportRect } from "./visual/selectionGeometry";
import { isVisualMathActive } from "./visual/visualRegionLocator";

export const refreshInlineMathPreviewEffect = StateEffect.define<null>();

interface EditorViewFlags {
  readonly focused: boolean;
  readonly composing: boolean;
}

const setEditorViewFlagsEffect = StateEffect.define<EditorViewFlags>();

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

function resolveTooltipViewportSpace(view: EditorView): Rect {
  const win = view.dom.ownerDocument?.defaultView ?? window;
  const docEl = win.document?.documentElement;
  return resolveViewportRectSpace(
    getVisibleViewportRect(win),
    docEl?.clientWidth ?? 0,
    docEl?.clientHeight ?? 0
  );
}

/**
 * Displays a live MathJax preview above or below inline `$...$` / `\(...\)` formulas
 * in Obsidian Live Preview, with single-line centering, wrapped flush-left alignment,
 * conserved visual-line space reservation, mobile visualViewport clipping, Vim/IME guards,
 * and nested table portal support.
 */
export function createInlineMathPreviewExtension(options: InlineMathPreviewOptions): Extension {
  const tooltipPortalCompartment = new Compartment();

  const editorViewFlagsField = StateField.define<EditorViewFlags>({
    create: () => ({ focused: false, composing: false }),
    update(value, tr) {
      for (const effect of tr.effects) {
        if (effect.is(setEditorViewFlagsEffect)) return effect.value;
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
    const flags = state.field(editorViewFlagsField, false);
    if (!flags?.focused || flags.composing) return EMPTY_FIELD_STATE;
    if (!state.field(editorLivePreviewField, false)) return EMPTY_FIELD_STATE;
    if (state.readOnly || isVisualMathActive(state) || isVimCommandModeState(state)) {
      return EMPTY_FIELD_STATE;
    }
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
      const prevFlags = tr.startState.field(editorViewFlagsField, false);
      const nextFlags = tr.state.field(editorViewFlagsField, false);
      const transition = classifyInlinePreviewTransition({
        docChanged: tr.docChanged,
        selectionChanged: Boolean(tr.selection),
        syntaxTreeChanged: didSyntaxTreeChange(tr.startState, tr.state),
        relevantEffect: tr.effects.some(
          (e) =>
            e.is(refreshInlineMathPreviewEffect) ||
            e.is(setEditorViewFlagsEffect) ||
            e.is(setTableCellEditorEffect) ||
            e.is(setVimModeEffect)
        ),
        prevLivePreview: Boolean(tr.startState.field(editorLivePreviewField, false)),
        nextLivePreview: Boolean(tr.state.field(editorLivePreviewField, false)),
        prevVisual: isVisualMathActive(tr.startState),
        nextVisual: isVisualMathActive(tr.state),
        prevReadOnly: tr.startState.readOnly,
        nextReadOnly: tr.state.readOnly,
        prevVimCommand: isVimCommandModeState(tr.startState),
        nextVimCommand: isVimCommandModeState(tr.state),
        prevComposing: Boolean(prevFlags?.composing),
        nextComposing: Boolean(nextFlags?.composing),
        hasFocus: Boolean(nextFlags?.focused),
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
        const flags = update.state.field(editorViewFlagsField, false);
        const composingChanged = Boolean(flags?.composing) !== update.view.composing;
        if (
          update.focusChanged ||
          composingChanged ||
          this.computeNextPortalParent() !== this.portalParent
        ) {
          this.scheduleHostSync();
        }
      }

      destroy(): void {
        this.destroyed = true;
      }

      scheduleHostSync(): void {
        if (this.destroyed || this.syncScheduled) return;
        const curFlags = this.view.state.field(editorViewFlagsField, false);
        const flagsDiffer =
          Boolean(curFlags?.focused) !== this.view.hasFocus ||
          Boolean(curFlags?.composing) !== this.view.composing;
        const portalDiffers = this.computeNextPortalParent() !== this.portalParent;
        if (!flagsDiffer && !portalDiffers) return;
        this.syncScheduled = true;
        queueMicrotask(() => {
          this.syncScheduled = false;
          if (this.destroyed) return;
          const effects: StateEffect<unknown>[] = [];
          const flags = this.view.state.field(editorViewFlagsField, false);
          const nextFocused = this.view.hasFocus;
          const nextComposing = this.view.composing;
          if (Boolean(flags?.focused) !== nextFocused || Boolean(flags?.composing) !== nextComposing) {
            effects.push(setEditorViewFlagsEffect.of({ focused: nextFocused, composing: nextComposing }));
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

      private computeNextPortalParent(): HTMLElement | null {
        const desired = resolveTableTooltipPortalParent(this.view.dom);
        if (!desired && this.portalParent && this.view.dom.isConnected === false) {
          return this.portalParent;
        }
        return desired;
      }
    },
    {
      eventHandlers: {
        compositionstart() { this.scheduleHostSync(); },
        compositionend() { this.scheduleHostSync(); },
      },
    }
  );

  return [
    tooltips({ tooltipSpace: resolveTooltipViewportSpace }),
    tooltipPortalCompartment.of([]),
    editorViewFlagsField,
    previewStateField,
    hostSyncPlugin,
  ];
}
