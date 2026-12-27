import { syntaxTree } from "@codemirror/language";
import { EditorState, Text } from "@codemirror/state";
import { SyntaxNode } from "@lezer/common";
import { buildMathTree } from "../parser/builder";
import { collectJumpSegments } from "../parser/jumpResolver";
import { JumpSegment, MathParseOptions, MathTree } from "../parser/types";
import {
  getBlockquoteDepth,
  getLineBlockquoteInfo,
  maskContinuationQuotePrefixes,
} from "./blockquoteContext";
import {
  emptyInlinePairField,
  getActiveEmptyInlinePairPos,
  isActiveEmptyInlinePair,
} from "./emptyInlineMathField";
import {
  collectVisibleMathRegions as collectVisibleMathRegionsImpl,
  finalizeMathRegion,
  hasNameFragment,
  isExcludedMarkdownRegion,
  isInCodeContext,
  isInCommentContext,
  isInFrontmatterContext,
  isMathBeginName,
  isMathEndName,
  isMathTokenName,
  MathRegion,
  MathRegionScanResult,
  MAX_MATH_BLOCK_CHARS,
  MAX_MATH_BLOCK_LINES,
  scanTreeMathRegion,
} from "./mathRegionScan";

export {
  MAX_MATH_BLOCK_CHARS,
  MAX_MATH_BLOCK_LINES,
  emptyInlinePairField,
  getActiveEmptyInlinePairPos,
  isActiveEmptyInlinePair,
  isInCodeContext,
  isInFrontmatterContext,
  isInCommentContext,
  isExcludedMarkdownRegion,
  isMathBeginName,
  isMathEndName,
  isMathTokenName,
  finalizeMathRegion,
  scanTreeMathRegion,
};
export type { MathRegion, MathRegionScanResult };

export interface AnalyzedMathBlock {
  region: MathRegion;
  tree: MathTree;
  jumpSegments: JumpSegment[];
}

const docCache = new WeakMap<Text, Map<string, AnalyzedMathBlock>>();

function isBlockMathDelimAt(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);
  const delimNode =
    left.from <= pos - 1 && left.to >= pos + 1
      ? left
      : right.from <= pos - 1 && right.to >= pos + 1
        ? right
        : null;
  if (!delimNode) return false;

  if (isMathEndName(delimNode.name)) return true;
  if (isMathBeginName(delimNode.name)) {
    const scan = scanTreeMathRegion(state, delimNode.to);
    if (scan.status === "fuse-exceeded") return true;
    if (scan.status === "found" && scan.region.blockFrom === delimNode.from) {
      if (scan.region.isClosed) return true;
      const line = state.doc.lineAt(delimNode.from);
      const body = line.text.slice(getLineBlockquoteInfo(line.text).prefixLen);
      if (body.trim() === "$$" && line.number < state.doc.lines) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Detects an empty math block boundary for Backspace cleanup:
 * - `$|$` -> deletes `[pos - 1, pos + 1]`
 * - `$$|` (standalone unclosed `$$` on a line) -> deletes `[pos - 2, pos]`
 * - `$$\n|\n$$` (or whitespace-only `$$...$$`, including quoted lines) -> deletes `[blockFrom, blockTo]`
 */
export function findEmptyMathBlockDeleteSpan(
  state: EditorState,
  pos: number
): { from: number; to: number } | null {
  if (isExcludedMarkdownRegion(state, pos)) return null;

  const doc = state.doc;

  // Case 1: `$|$` (inline empty pair, not adjacent to another `$` or a block math delimiter)
  const emptyInline = findEmptyInlinePairRegion(state, pos);
  if (emptyInline) {
    return { from: emptyInline.blockFrom, to: emptyInline.blockTo };
  }

  // Case 2: standalone unclosed `$$|` on its own line (neither closing nor opening a closed block)
  if (pos >= 2 && doc.sliceString(pos - 2, pos) === "$$") {
    const line = doc.lineAt(pos);
    const quotePrefixLen = getLineBlockquoteInfo(line.text).prefixLen;
    const body = line.text.slice(quotePrefixLen);
    if (
      body.trim() === "$$" &&
      pos === line.from + quotePrefixLen + body.indexOf("$$") + 2
    ) {
      const tree = syntaxTree(state);
      const tokenBefore = tree.resolveInner(pos - 1, -1);
      if (!hasNameFragment(tokenBefore, "formatting-math-end")) {
        const scan = scanTreeMathRegion(state, pos);
        if (scan.status === "fuse-exceeded") return null;
        if (scan.status === "none" || !scan.region.isClosed) {
          return { from: pos - 2, to: pos };
        }
      }
    }
  }

  // Case 3: whitespace-only closed `$$...$$` block (ignoring continuation blockquote prefixes)
  const region = findMathRegion(state, pos);
  if (region && region.isBlock && region.isClosed) {
    const quoteDepth = getBlockquoteDepth(doc.lineAt(region.blockFrom).text);
    const inner = maskContinuationQuotePrefixes(
      doc.sliceString(region.contentFrom, region.contentTo),
      quoteDepth
    );
    if (inner.trim().length === 0) {
      return { from: region.blockFrom, to: region.blockTo };
    }
  }

  return null;
}

function isEscapedByBackslash(doc: Text, pos: number): boolean {
  let count = 0;
  for (let i = pos - 1; i >= 0 && doc.sliceString(i, i + 1) === "\\"; i--) {
    count++;
  }
  return count % 2 === 1;
}

function hasMathContentToken(node: SyntaxNode | null): boolean {
  let cur = node;
  while (cur) {
    if (isMathTokenName(cur.name) && !cur.name.startsWith("HyperMD-")) return true;
    cur = cur.parent;
  }
  return false;
}

function hasBlockingMathTokenAtEmptyPair(
  state: EditorState,
  pos: number,
  delimWidth: 1 | 2
): boolean {
  if (isExcludedMarkdownRegion(state, pos)) return true;

  const scan = scanTreeMathRegion(state, pos);
  if (scan.status === "fuse-exceeded") return true;
  if (
    scan.status === "found" &&
    (scan.region.contentFrom !== pos || scan.region.contentTo !== pos)
  ) {
    return true;
  }

  const tree = syntaxTree(state);
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);

  if (hasNameFragment(left, "formatting-math-end")) return true;
  if (hasNameFragment(right, "formatting-math-begin") && right.from >= pos) return true;

  if (delimWidth === 1) {
    if (isBlockMathDelimAt(state, pos)) return true;

    const leftAllowed =
      isMathBeginName(left.name) &&
      left.from === pos - 1 &&
      (left.to === pos || left.to === pos + 1);
    const rightAllowed =
      isMathEndName(right.name) ||
      (isMathBeginName(right.name) && right.from === pos - 1 && right.to === pos + 1);

    return (
      (hasMathContentToken(left) && !leftAllowed) ||
      (hasMathContentToken(right) && !rightAllowed)
    );
  }

  const leftAllowed = isMathBeginName(left.name);
  const rightAllowed = isMathEndName(right.name);
  return (
    (hasMathContentToken(left) && !leftAllowed) ||
    (hasMathContentToken(right) && !rightAllowed)
  );
}

/**
 * Detects an empty inline math pair `$|$` when cursor sits strictly between the two `$`.
 */
export function findEmptyInlinePairRegion(state: EditorState, pos: number): MathRegion | null {
  if (isActiveEmptyInlinePair(state, pos)) {
    return {
      blockFrom: pos - 1,
      blockTo: pos + 1,
      contentFrom: pos,
      contentTo: pos,
      isBlock: false,
      isClosed: true,
    };
  }
  const doc = state.doc;
  const docLen = doc.length;
  if (pos < 1 || pos >= docLen) return null;
  if (doc.sliceString(pos - 1, pos + 1) !== "$$") return null;
  if (pos >= 2 && doc.sliceString(pos - 2, pos - 1) === "$") return null;
  if (pos + 1 < docLen && doc.sliceString(pos + 1, pos + 2) === "$") return null;
  if (isEscapedByBackslash(doc, pos - 1)) return null;
  if (hasBlockingMathTokenAtEmptyPair(state, pos, 1)) return null;

  return {
    blockFrom: pos - 1,
    blockTo: pos + 1,
    contentFrom: pos,
    contentTo: pos,
    isBlock: false,
    isClosed: true,
  };
}

/**
 * Detects an empty single-line block math pair `$$|$$` when cursor sits strictly between
 * the opening and closing `$$` delimiters (e.g. inside a Callout or Blockquote), while
 * guarding against two adjacent non-empty block math regions `$$x$$|$$y$$`.
 */
export function findEmptyBlockPairRegion(state: EditorState, pos: number): MathRegion | null {
  const doc = state.doc;
  const docLen = doc.length;
  if (pos < 2 || pos + 2 > docLen) return null;
  if (doc.sliceString(pos - 2, pos + 2) !== "$$$$") return null;
  if (pos >= 3 && doc.sliceString(pos - 3, pos - 2) === "$") return null;
  if (pos + 2 < docLen && doc.sliceString(pos + 2, pos + 3) === "$") return null;
  if (isEscapedByBackslash(doc, pos - 2)) return null;
  if (hasBlockingMathTokenAtEmptyPair(state, pos, 2)) return null;

  return {
    blockFrom: pos - 2,
    blockTo: pos + 2,
    contentFrom: pos,
    contentTo: pos,
    isBlock: true,
    isClosed: true,
  };
}

/**
 * Locates the single enclosing math block around `pos` using CM6 `syntaxTree(state)`.
 * Adapts to Obsidian HyperMD's flat token stream with a strict char/line fuse, and
 * falls back uniformly to empty inline pairs `$|$` / block pairs `$$|$$` outside excluded regions.
 */
export function findMathRegion(state: EditorState, pos: number): MathRegion | null {
  if (isActiveEmptyInlinePair(state, pos)) {
    return {
      blockFrom: pos - 1,
      blockTo: pos + 1,
      contentFrom: pos,
      contentTo: pos,
      isBlock: false,
      isClosed: true,
    };
  }
  const scan = scanTreeMathRegion(state, pos);
  if (scan.status === "found") return scan.region;
  if (scan.status === "fuse-exceeded") return null;
  if (isExcludedMarkdownRegion(state, pos)) return null;
  return findEmptyInlinePairRegion(state, pos) ?? findEmptyBlockPairRegion(state, pos);
}

/**
 * Lazily builds (and caches per immutable CM6 Text doc and parse options) the object tree
 * and flattened jump segments for `region`.
 */
export function analyzeMathRegion(
  state: EditorState,
  region: MathRegion,
  parseOptions?: MathParseOptions
): AnalyzedMathBlock {
  const parseAmbiguousBars = parseOptions?.parseAmbiguousBars ?? true;
  let blocks = docCache.get(state.doc);
  if (!blocks) {
    blocks = new Map();
    docCache.set(state.doc, blocks);
  }

  const key = `${parseAmbiguousBars ? 1 : 0}:${region.contentFrom}:${region.contentTo}`;
  const cached = blocks.get(key);
  if (cached) return cached;

  const rawSource = state.doc.sliceString(region.contentFrom, region.contentTo);
  const quoteDepth = getBlockquoteDepth(state.doc.lineAt(region.blockFrom).text);
  const source = maskContinuationQuotePrefixes(rawSource, quoteDepth);
  const tree = buildMathTree(source, { parseAmbiguousBars });
  const jumpSegments = collectJumpSegments(tree);
  const analyzed: AnalyzedMathBlock = { region, tree, jumpSegments };
  blocks.set(key, analyzed);
  return analyzed;
}

export function getAnalyzedMathBlock(
  state: EditorState,
  pos: number,
  parseOptions?: MathParseOptions
): AnalyzedMathBlock | null {
  const region = findMathRegion(state, pos);
  if (!region) return null;
  return analyzeMathRegion(state, region, parseOptions);
}

/**
 * Collects all complete math regions overlapping CM6 `visibleRanges`.
 */
export function collectVisibleMathRegions(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[]
): MathRegion[] {
  return collectVisibleMathRegionsImpl(state, visibleRanges, findMathRegion);
}
