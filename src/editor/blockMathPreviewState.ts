import { EditorState } from "@codemirror/state";
import { convertSourceForMathJaxRender } from "../input/dialectConverter";
import { SourcePreviewCursorConfig, SourcePreviewTokenCaretMode } from "../input/types";
import { hasRenderableMathContent } from "../parser/tokenizer";
import {
  getBlockquoteDepth,
  maskContinuationQuotePrefixes,
} from "./blockquoteContext";
import { isPosInMarkdownTable } from "./markdownTable";
import { findMathRegion, isExcludedMarkdownRegion, MathRegion } from "./mathRegion";

export interface BlockMathPreviewConfig
  extends Pick<SourcePreviewCursorConfig, "blockPreviewCursorEnabled" | "sourcePreviewTokenCaretMode"> {
  parseAmbiguousBars?: boolean;
}

export interface BlockMathPreviewTarget {
  readonly blockFrom: number;
  readonly blockTo: number;
  readonly contentFrom: number;
  readonly contentTo: number;
  readonly endLineTo: number;
  readonly quoteDepth: number;
  readonly tex: string;
  readonly tokenCaretMode: SourcePreviewTokenCaretMode;
  readonly parseAmbiguousBars: boolean;
}

export interface BlockPreviewUpdateContext {
  readonly docChanged: boolean;
  readonly selectionChanged: boolean;
  readonly syntaxTreeChanged: boolean;
  readonly relevantEffect: boolean;
  readonly prevLivePreview: boolean;
  readonly nextLivePreview: boolean;
  readonly prevVisual: boolean;
  readonly nextVisual: boolean;
  readonly prevReadOnly: boolean;
  readonly nextReadOnly: boolean;
}

export type BlockPreviewTransition = "keep" | "clear" | "recompute";

/**
 * Classifies how the block math preview field should react to a CM6 transaction.
 * Unlike inline tooltips, block previews stay mounted across editor blur (only hiding
 * the caret) so they match Obsidian's native `.math-block` stability without layout jump.
 */
export function classifyBlockPreviewTransition(
  ctx: BlockPreviewUpdateContext
): BlockPreviewTransition {
  if (
    !ctx.docChanged &&
    !ctx.selectionChanged &&
    !ctx.syntaxTreeChanged &&
    !ctx.relevantEffect &&
    ctx.prevLivePreview === ctx.nextLivePreview &&
    ctx.prevVisual === ctx.nextVisual &&
    ctx.prevReadOnly === ctx.nextReadOnly
  ) {
    return "keep";
  }

  if (!ctx.nextLivePreview || ctx.nextVisual || ctx.nextReadOnly) {
    return "clear";
  }

  return "recompute";
}

function findClosedBlockRegionAt(state: EditorState, pos: number): MathRegion | null {
  if (pos < 0 || pos > state.doc.length || isExcludedMarkdownRegion(state, pos)) {
    return null;
  }
  const region = findMathRegion(state, pos);
  return region && region.isBlock && region.isClosed ? region : null;
}

function resolveBlockRegionForSelection(state: EditorState): MathRegion | null {
  const { selection } = state;
  if (selection.ranges.length !== 1) return null;

  const main = selection.main;
  const direct = findClosedBlockRegionAt(state, main.head);
  if (direct) return direct;
  if (main.empty) return null;

  // Allow selections whose endpoints sit on outer `$$` / `\[...\]` delimiters when
  // the entire selection stays contained within that single block math formula.
  const probes = [
    main.from + 1,
    main.from + 2,
    main.from + 3,
    main.to - 1,
    main.to - 2,
    main.to - 3,
  ];
  for (const probe of probes) {
    if (probe <= main.from || probe >= main.to) continue;
    const region = findClosedBlockRegionAt(state, probe);
    if (region && main.from >= region.blockFrom && main.to <= region.blockTo) {
      return region;
    }
  }
  return null;
}

/**
 * Resolves whether an annotated block math live preview should be mounted for `state`
 * (closed `$$...$$` / `\[...\]` outside Markdown table rows, keeping preview active
 * across selections contained in or ending inside the formula).
 */
export function resolveBlockMathPreviewTarget(
  state: EditorState,
  config: BlockMathPreviewConfig
): BlockMathPreviewTarget | null {
  if (!config.blockPreviewCursorEnabled || state.readOnly) return null;

  const region = resolveBlockRegionForSelection(state);
  if (!region) return null;
  if (isPosInMarkdownTable(state, region.blockFrom)) return null;

  const quoteDepth = getBlockquoteDepth(state.doc.lineAt(region.blockFrom).text);
  const rawSource = maskContinuationQuotePrefixes(
    state.doc.sliceString(region.contentFrom, region.contentTo),
    quoteDepth
  ).trim();
  if (!hasRenderableMathContent(rawSource)) return null;

  return {
    blockFrom: region.blockFrom,
    blockTo: region.blockTo,
    contentFrom: region.contentFrom,
    contentTo: region.contentTo,
    endLineTo: state.doc.lineAt(region.blockTo).to,
    quoteDepth,
    tex: convertSourceForMathJaxRender(rawSource),
    tokenCaretMode: config.sourcePreviewTokenCaretMode,
    parseAmbiguousBars: config.parseAmbiguousBars ?? true,
  };
}
