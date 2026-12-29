import { EditorState, Extension, Text, Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { MathNormalizationConfig } from "../input/types";
import { MathTree } from "../parser/types";
import {
  MathNormalizationOptions,
  MathNormalizationPlan,
  planMathNormalization,
  resolveEffectiveNormalizationOptions,
} from "../visual/mathNormalizer";
import { resolveBlockMathNormalizationIndent } from "./blockMathContainer";
import {
  analyzeMathRegion,
  findMathRegion,
  isExcludedMarkdownRegion,
  MathRegion,
} from "./mathRegion";
import { isStandaloneBlockMath } from "./visual/visualNavigation";
import { isVisualMathActive } from "./visual/visualRegionLocator";
import { isVimCommandModeView, setVimModeEffect } from "./vimMode";

export interface MathNormalizationExtensionOptions {
  getConfig: () => MathNormalizationConfig;
  getParseAmbiguousBars: () => boolean;
  isVisualEnabled?: () => boolean;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function extractCharBeforeOnLine(doc: Text, pos: number): string {
  const line = doc.lineAt(pos);
  if (pos <= line.from) return "";
  if (pos - 2 >= line.from) {
    const pair = doc.sliceString(pos - 2, pos);
    if (isHighSurrogate(pair.charCodeAt(0)) && isLowSurrogate(pair.charCodeAt(1))) {
      return pair;
    }
  }
  return doc.sliceString(pos - 1, pos);
}

function extractCharAfterOnLine(doc: Text, pos: number): string {
  const line = doc.lineAt(pos);
  if (pos >= line.to) return "";
  if (pos + 2 <= line.to) {
    const pair = doc.sliceString(pos, pos + 2);
    if (isHighSurrogate(pair.charCodeAt(0)) && isLowSurrogate(pair.charCodeAt(1))) {
      return pair;
    }
  }
  return doc.sliceString(pos, pos + 1);
}

/**
 * Returns true when a non-standalone closed block math region on a top-level prose line
 * or list item/continuation line can be atomically normalized onto standalone lines
 * (preserving list indentation) and promoted into visual block editing.
 */
export function canPromoteBlockMathToVisual(
  state: EditorState,
  region: MathRegion | null,
  config: MathNormalizationConfig | null | undefined,
  isVisualEnabled: boolean
): region is MathRegion {
  if (!isVisualEnabled || !region || !region.isBlock || !region.isClosed) return false;
  if (state.readOnly || !state.field(editorLivePreviewField, false)) return false;
  if (isStandaloneBlockMath(state.doc, region)) return false;
  if (region.contentFrom - region.blockFrom !== 2 || region.blockTo - region.contentTo !== 2) {
    return false;
  }
  if (!resolveEffectiveNormalizationOptions(config, true).blockMathNewlines) return false;
  if (resolveBlockMathNormalizationIndent(state, region.blockFrom, region.blockTo) === null) {
    return false;
  }
  const content = state.doc.sliceString(region.contentFrom, region.contentTo);
  return content.trim().length > 0 || content.includes("\n");
}

/**
 * Plans an atomic normalization edit for `region` using CM6 document context and safety
 * guards (supporting top-level prose and indented list items/continuations while excluding
 * blockquotes, callouts, bare list markers, headings, indented code blocks, and tables).
 */
export function planEditorMathNormalization(
  state: EditorState,
  region: MathRegion,
  anchor: number,
  head: number,
  options: MathNormalizationOptions,
  parseAmbiguousBars: boolean,
  precomputedTree?: MathTree | null
): MathNormalizationPlan | null {
  if (
    !region.isClosed ||
    (!options.blockMathNewlines && !options.inlineMathOuterSpaces && !options.bracelessScripts)
  ) {
    return null;
  }

  const doc = state.doc;
  const content = doc.sliceString(region.contentFrom, region.contentTo);
  const blockLineIndent = region.isBlock
    ? resolveBlockMathNormalizationIndent(state, region.blockFrom, region.blockTo)
    : null;
  const isNormalizableBlock = blockLineIndent !== null;
  const isStandaloneBlock = isNormalizableBlock && isStandaloneBlockMath(doc, region);
  const canNormalizeBlockOuterLines = options.blockMathNewlines && isNormalizableBlock;
  const startLine = canNormalizeBlockOuterLines ? doc.lineAt(region.blockFrom) : null;
  const endLine = canNormalizeBlockOuterLines ? doc.lineAt(region.blockTo) : null;

  const tree = options.bracelessScripts
    ? (precomputedTree ??
      (content.length > 0 ? analyzeMathRegion(state, region, { parseAmbiguousBars }).tree : null))
    : null;

  return planMathNormalization(
    {
      blockFrom: region.blockFrom,
      blockTo: region.blockTo,
      contentFrom: region.contentFrom,
      contentTo: region.contentTo,
      isBlock: region.isBlock,
      isStandaloneBlock,
      canNormalizeBlockOuterLines,
      blockLineIndent: blockLineIndent ?? "",
      isClosed: region.isClosed,
      content,
      tree,
      lineBeforeBlock: startLine ? doc.sliceString(startLine.from, region.blockFrom) : "",
      lineAfterBlock: endLine ? doc.sliceString(region.blockTo, endLine.to) : "",
      charBeforeBlock:
        !region.isBlock && options.inlineMathOuterSpaces
          ? extractCharBeforeOnLine(doc, region.blockFrom)
          : "",
      charAfterBlock:
        !region.isBlock && options.inlineMathOuterSpaces
          ? extractCharAfterOnLine(doc, region.blockTo)
          : "",
      anchor,
      head,
    },
    options
  );
}

function resolveEnclosingClosedRegion(state: EditorState): MathRegion | null {
  if (state.selection.ranges.length !== 1) return null;
  const sel = state.selection.main;
  if (isExcludedMarkdownRegion(state, sel.from)) return null;
  const region = findMathRegion(state, sel.from);
  if (!region || !region.isClosed) return null;
  if (!sel.empty && (sel.from < region.contentFrom || sel.to > region.contentTo)) {
    return null;
  }
  return region;
}

/**
 * Edge-triggered CM6 ViewPlugin controller that normalizes a closed math region once when
 * the cursor enters it from outside (never on file open, never during undo/redo, and never
 * re-triggering while editing inside the same region so manual overrides are always respected).
 */
export class MathNormalizationPlugin {
  private lastRegionBlockFrom: number | null;
  private seq = 0;
  private destroyed = false;

  constructor(
    view: EditorView,
    private readonly options: MathNormalizationExtensionOptions
  ) {
    this.lastRegionBlockFrom = isVimCommandModeView(view)
      ? null
      : (resolveEnclosingClosedRegion(view.state)?.blockFrom ?? null);
  }

  update(update: ViewUpdate): void {
    const { state, view } = update;
    if (isVimCommandModeView(view)) {
      this.lastRegionBlockFrom = null;
      this.seq++;
      return;
    }
    const isHistoryNav = update.transactions.some(
      (tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo")
    );
    const didVimModeChange = update.transactions.some((tr) =>
      tr.effects.some((e) => e.is(setVimModeEffect))
    );

    if (update.docChanged && this.lastRegionBlockFrom !== null) {
      this.lastRegionBlockFrom = update.changes.mapPos(this.lastRegionBlockFrom, 1);
    }

    const curRegion = resolveEnclosingClosedRegion(state);
    const curBlockFrom = curRegion ? curRegion.blockFrom : null;
    const prevBlockFrom = this.lastRegionBlockFrom;
    this.lastRegionBlockFrom = curBlockFrom;

    if (isHistoryNav || update.docChanged) {
      this.seq++;
      return;
    }
    if ((!update.selectionSet && !didVimModeChange) || state.readOnly || view.composing) return;
    if (!curRegion || curBlockFrom === prevBlockFrom) return;
    if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return;

    const config = this.options.getConfig();
    const isVisualContext =
      isVisualMathActive(state) ||
      canPromoteBlockMathToVisual(
        state,
        curRegion,
        config,
        this.options.isVisualEnabled?.() ?? false
      );
    const normOpts = resolveEffectiveNormalizationOptions(config, isVisualContext);
    const head = state.selection.main.head;
    const parseBars = this.options.getParseAmbiguousBars();
    const previewPlan = planEditorMathNormalization(
      state,
      curRegion,
      head,
      head,
      normOpts,
      parseBars
    );
    if (!previewPlan) return;

    const expectedBlockFrom = curRegion.blockFrom;
    const token = ++this.seq;

    queueMicrotask(() => {
      if (this.destroyed || token !== this.seq) return;
      if (
        !view.dom.isConnected ||
        view.state.readOnly ||
        view.composing ||
        isVimCommandModeView(view)
      ) {
        return;
      }
      if (view.state.selection.ranges.length !== 1 || !view.state.selection.main.empty) return;

      const liveRegion = resolveEnclosingClosedRegion(view.state);
      if (!liveRegion || liveRegion.blockFrom !== expectedBlockFrom) return;

      const liveConfig = this.options.getConfig();
      const liveVisualContext =
        isVisualMathActive(view.state) ||
        canPromoteBlockMathToVisual(
          view.state,
          liveRegion,
          liveConfig,
          this.options.isVisualEnabled?.() ?? false
        );
      const liveOpts = resolveEffectiveNormalizationOptions(liveConfig, liveVisualContext);
      const liveHead = view.state.selection.main.head;
      const plan = planEditorMathNormalization(
        view.state,
        liveRegion,
        liveHead,
        liveHead,
        liveOpts,
        this.options.getParseAmbiguousBars()
      );
      if (!plan) return;

      view.dispatch({
        changes: plan.edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })),
        selection: { anchor: plan.mappedHead },
        scrollIntoView: true,
        annotations: [Transaction.addToHistory.of(false)],
        userEvent: "struct-latex.normalize",
      });
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.seq++;
  }
}

export function createMathNormalizationExtension(
  options: MathNormalizationExtensionOptions
): Extension {
  return ViewPlugin.fromClass(
    class extends MathNormalizationPlugin {
      constructor(view: EditorView) {
        super(view, options);
      }
    }
  );
}
