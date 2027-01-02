import { syntaxTree } from "@codemirror/language";
import { EditorState, Text } from "@codemirror/state";
import { convertSourceForMathJaxRender } from "../input/dialectConverter";
import {
  InlineMathPreviewAlign,
  InlineMathPreviewConfig,
  SourcePreviewTokenCaretMode,
} from "../input/types";
import { hasRenderableMathContent } from "../parser/tokenizer";
import { getBlockquoteDepth, maskContinuationQuotePrefixes } from "./blockquoteContext";
import { isTableCellEditorState } from "./editorHostContext";
import { findMathRegion, isExcludedMarkdownRegion, MathRegion } from "./mathRegion";
import { isVimCommandModeState } from "./vimMode";

export interface InlineMathPreviewResolveConfig extends InlineMathPreviewConfig {
  inlinePreviewCursorEnabled?: boolean;
  sourcePreviewTokenCaretMode?: SourcePreviewTokenCaretMode;
  parseAmbiguousBars?: boolean;
}

export interface InlineMathPreviewTarget {
  blockFrom: number;
  blockTo: number;
  contentFrom: number;
  contentTo: number;
  tex: string;
  position: "above" | "below";
  occupyLine: boolean;
  align: InlineMathPreviewAlign;
  cursorEnabled: boolean;
  tokenCaretMode: SourcePreviewTokenCaretMode;
  parseAmbiguousBars: boolean;
}

export interface InlinePreviewStrutRange {
  from: number;
  to: number;
  side: "above" | "below";
}

export interface InlinePreviewUpdateContext {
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
  readonly prevVimCommand?: boolean;
  readonly nextVimCommand?: boolean;
  readonly prevComposing?: boolean;
  readonly nextComposing?: boolean;
  readonly hasFocus: boolean;
}

export type InlinePreviewTransition = "keep" | "clear" | "recompute";

/**
 * Classifies how the inline math preview tooltip field should react to a CM6 transaction.
 */
export function classifyInlinePreviewTransition(
  ctx: InlinePreviewUpdateContext
): InlinePreviewTransition {
  const prevVim = Boolean(ctx.prevVimCommand);
  const nextVim = Boolean(ctx.nextVimCommand);
  const prevComp = Boolean(ctx.prevComposing);
  const nextComp = Boolean(ctx.nextComposing);

  if (
    !ctx.docChanged &&
    !ctx.selectionChanged &&
    !ctx.syntaxTreeChanged &&
    !ctx.relevantEffect &&
    ctx.prevLivePreview === ctx.nextLivePreview &&
    ctx.prevVisual === ctx.nextVisual &&
    ctx.prevReadOnly === ctx.nextReadOnly &&
    prevVim === nextVim &&
    prevComp === nextComp
  ) {
    return "keep";
  }

  if (
    !ctx.hasFocus ||
    !ctx.nextLivePreview ||
    ctx.nextVisual ||
    ctx.nextReadOnly ||
    nextVim ||
    nextComp
  ) {
    return "clear";
  }

  return "recompute";
}

/**
 * Resolves the single-character (UTF-16 surrogate-safe) outer delimiter range used
 * to host the CSS visual-line strut in line-occupancy mode.
 */
export function resolveInlinePreviewStrutRange(
  doc: Text,
  target: Pick<InlineMathPreviewTarget, "blockFrom" | "blockTo" | "position" | "occupyLine">
): InlinePreviewStrutRange | null {
  if (!target.occupyLine || target.blockTo <= target.blockFrom) return null;

  if (target.position === "below") {
    let from = target.blockTo - 1;
    const code = doc.sliceString(from, target.blockTo).charCodeAt(0);
    if (code >= 0xdc00 && code <= 0xdfff && from - 1 >= target.blockFrom) {
      from -= 1;
    }
    return { from, to: target.blockTo, side: "below" };
  }

  let to = target.blockFrom + 1;
  const code = doc.sliceString(target.blockFrom, to).charCodeAt(0);
  if (code >= 0xd800 && code <= 0xdbff && to + 1 <= target.blockTo) {
    to += 1;
  }
  return { from: target.blockFrom, to, side: "above" };
}

function findInlineRegionAt(state: EditorState, pos: number): MathRegion | null {
  if (pos < 0 || pos > state.doc.length || isExcludedMarkdownRegion(state, pos)) {
    return null;
  }
  const region = findMathRegion(state, pos);
  return region && !region.isBlock ? region : null;
}

function hasMathDelimiterInRange(state: EditorState, from: number, to: number): boolean {
  if (to <= from) return false;
  let found = false;
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (node.to <= from || node.from >= to) return false;
      const name = node.name;
      if (name.includes("formatting-math") || name.includes("math")) {
        found = true;
        return false;
      }
      return undefined;
    },
  });
  return found;
}

function resolveInlineRegionForSelection(state: EditorState): MathRegion | null {
  const { selection } = state;
  if (selection.ranges.length !== 1) return null;

  const main = selection.main;
  const direct = findInlineRegionAt(state, main.head);
  if (direct) {
    if (!main.empty) {
      if (!direct.isClosed && (main.from < direct.contentFrom || main.to > direct.contentTo)) {
        return null;
      }
      if (
        (main.from < direct.blockFrom && hasMathDelimiterInRange(state, main.from, direct.blockFrom)) ||
        (main.to > direct.blockTo && hasMathDelimiterInRange(state, direct.blockTo, main.to))
      ) {
        return null;
      }
    }
    return direct;
  }
  if (main.empty) return null;

  // Selection endpoints may sit right on outer delimiters (`$...$` or `\(...\)`);
  // probe inward and accept only when the selection is fully contained in that inline formula.
  const probes = [main.from + 1, main.from + 2, main.to - 1, main.to - 2];
  for (const probe of probes) {
    if (probe <= main.from || probe >= main.to) continue;
    const region = findInlineRegionAt(state, probe);
    if (region && main.from >= region.blockFrom && main.to <= region.blockTo) {
      return region;
    }
  }
  return null;
}

/**
 * Resolves whether an inline math live preview should be shown for `state`
 * (keeping the preview active across non-empty selections inside or leading into a closed
 * formula, while rejecting Vim command mode, unclosed Ctrl+A, and cross-formula selections)
 * and computes the normalized TeX source plus layout options.
 */
export function resolveInlineMathPreviewTarget(
  state: EditorState,
  config: InlineMathPreviewResolveConfig
): InlineMathPreviewTarget | null {
  if (config.inlineMathPreview === "off" || state.readOnly || isVimCommandModeState(state)) {
    return null;
  }

  const region = resolveInlineRegionForSelection(state);
  if (!region) return null;

  const quoteDepth = getBlockquoteDepth(state.doc.lineAt(region.blockFrom).text);
  const rawSource = maskContinuationQuotePrefixes(
    state.doc.sliceString(region.contentFrom, region.contentTo),
    quoteDepth
  ).trim();
  if (!hasRenderableMathContent(rawSource)) return null;

  const tex = convertSourceForMathJaxRender(rawSource);
  return {
    blockFrom: region.blockFrom,
    blockTo: region.blockTo,
    contentFrom: region.contentFrom,
    contentTo: region.contentTo,
    tex,
    position: config.inlineMathPreview,
    occupyLine: config.inlineMathPreviewOccupyLine && !isTableCellEditorState(state),
    align: config.inlineMathPreviewAlign,
    cursorEnabled: config.inlinePreviewCursorEnabled ?? true,
    tokenCaretMode: config.sourcePreviewTokenCaretMode ?? "dim-boundary",
    parseAmbiguousBars: config.parseAmbiguousBars ?? true,
  };
}
