import { syntaxTree } from "@codemirror/language";
import { EditorState, Text } from "@codemirror/state";
import { SyntaxNode } from "@lezer/common";
import { buildMathTree } from "../parser/builder";
import { collectJumpSegments } from "../parser/jumpResolver";
import { JumpSegment, MathParseOptions, MathTree } from "../parser/types";
import {
  extractBlockquotePrefix,
  getBlockquoteDepth,
  isQuotePrefixNode,
  maskContinuationQuotePrefixes,
  stripBlockquotePrefix,
} from "./blockquoteContext";

export const MAX_MATH_BLOCK_CHARS = 10_000;
export const MAX_MATH_BLOCK_LINES = 200;

export interface MathRegion {
  blockFrom: number;
  blockTo: number;
  contentFrom: number;
  contentTo: number;
  isBlock: boolean;
  isClosed: boolean;
}

export interface AnalyzedMathBlock {
  region: MathRegion;
  tree: MathTree;
  jumpSegments: JumpSegment[];
}

const docCache = new WeakMap<Text, Map<string, AnalyzedMathBlock>>();

function computeMathScanBounds(doc: Text, fromPos: number, toPos: number): { from: number; to: number } {
  const minLine = Math.max(1, doc.lineAt(fromPos).number - MAX_MATH_BLOCK_LINES);
  const maxLine = Math.min(doc.lines, doc.lineAt(toPos).number + MAX_MATH_BLOCK_LINES);
  return {
    from: Math.max(0, Math.max(fromPos - MAX_MATH_BLOCK_CHARS, doc.line(minLine).from)),
    to: Math.min(doc.length, Math.min(toPos + MAX_MATH_BLOCK_CHARS, doc.line(maxLine).to)),
  };
}

function hasNameFragment(node: SyntaxNode | null, fragment: string): boolean {
  let cur = node;
  while (cur) {
    if (cur.name.includes(fragment)) return true;
    cur = cur.parent;
  }
  return false;
}

export function isInCodeContext(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);
  const isCode = (n: SyntaxNode | null): boolean =>
    hasNameFragment(n, "code") && !hasNameFragment(n, "link");
  return isCode(left) || isCode(right);
}

export function isInFrontmatterContext(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);
  return hasNameFragment(left, "frontmatter") || hasNameFragment(right, "frontmatter");
}

export function isInCodeOrFrontmatter(state: EditorState, pos: number): boolean {
  return isInCodeContext(state, pos) || isInFrontmatterContext(state, pos);
}

export function isMathBeginName(name: string): boolean {
  return name.includes("formatting-math-begin");
}

export function isMathEndName(name: string): boolean {
  return name.includes("formatting-math-end");
}

export function isMathTokenName(name: string): boolean {
  return name.includes("math") && !name.includes("code");
}

function isStrictlyInsideMathDelim(node: SyntaxNode | null, pos: number): boolean {
  let cur = node;
  while (cur) {
    if ((isMathBeginName(cur.name) || isMathEndName(cur.name)) && cur.from < pos && pos < cur.to) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function isPosInsideMathTree(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  const quotePrefixLen = extractBlockquotePrefix(line.text).length;
  if (quotePrefixLen > 0 && pos < line.from + quotePrefixLen) {
    return false;
  }

  const tree = syntaxTree(state);
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);

  if (isInCodeContext(state, pos)) return false;
  if (isStrictlyInsideMathDelim(left, pos) || isStrictlyInsideMathDelim(right, pos)) {
    return false;
  }

  const leftMath = hasNameFragment(left, "math");
  const rightMath = hasNameFragment(right, "math");
  const leftIsEnd = hasNameFragment(left, "formatting-math-end");
  const rightIsBegin = hasNameFragment(right, "formatting-math-begin");

  if (leftMath && !leftIsEnd) return true;
  if (rightMath && !rightIsBegin) return true;

  // Handle blank or quote-only lines inside multiline `$$...$$` where resolveInner hits a gap
  if (stripBlockquotePrefix(line.text).trim().length === 0) {
    const curQuoteDepth = getBlockquoteDepth(line.text);
    const minLine = Math.max(1, line.number - MAX_MATH_BLOCK_LINES);
    for (let prevNum = line.number - 1; prevNum >= minLine; prevNum--) {
      const prevLine = state.doc.line(prevNum);
      const prevQuoteDepth = getBlockquoteDepth(prevLine.text);
      if (curQuoteDepth === 0 && prevQuoteDepth > 0) break;
      if (stripBlockquotePrefix(prevLine.text).trim().length === 0) continue;
      const prevNode = tree.resolveInner(prevLine.to, -1);
      if (hasNameFragment(prevNode, "math") && !hasNameFragment(prevNode, "formatting-math-end")) {
        return true;
      }
      break;
    }
  }

  return false;
}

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
    const region = findTreeMathRegion(state, delimNode.to);
    if (region && region.blockFrom === delimNode.from && region.isClosed) {
      return true;
    }
  }
  return false;
}

/**
 * Detects an empty math block boundary for Backspace cleanup:
 * - `$|$` -> deletes `[pos - 1, pos + 1]`
 * - `$$|` (standalone empty `$$` on a line) -> deletes `[pos - 2, pos]`
 * - `$$\n|\n$$` (or whitespace-only `$$...$$`, including quoted lines) -> deletes `[blockFrom, blockTo]`
 */
export function findEmptyMathBlockDeleteSpan(
  state: EditorState,
  pos: number
): { from: number; to: number } | null {
  if (isInCodeContext(state, pos)) return null;

  const doc = state.doc;
  const docLen = doc.length;

  // Case 1: `$|$` (inline empty pair, not adjacent to another `$` or a block math delimiter)
  if (
    pos >= 1 &&
    pos < docLen &&
    doc.sliceString(pos - 1, pos + 1) === "$$" &&
    (pos < 2 || doc.sliceString(pos - 2, pos - 1) !== "$") &&
    (pos + 1 >= docLen || doc.sliceString(pos + 1, pos + 2) !== "$") &&
    !isBlockMathDelimAt(state, pos)
  ) {
    // Exclude escaped `\$`
    if (pos < 2 || doc.sliceString(pos - 2, pos - 1) !== "\\") {
      return { from: pos - 1, to: pos + 1 };
    }
  }

  // Case 2: standalone empty `$$|` on its own line (not closing a non-empty block)
  if (pos >= 2 && doc.sliceString(pos - 2, pos) === "$$") {
    const line = doc.lineAt(pos);
    const quotePrefixLen = extractBlockquotePrefix(line.text).length;
    const body = line.text.slice(quotePrefixLen);
    if (
      body.trim() === "$$" &&
      pos === line.from + quotePrefixLen + body.indexOf("$$") + 2
    ) {
      const tree = syntaxTree(state);
      const tokenBefore = tree.resolveInner(pos - 1, -1);
      if (!hasNameFragment(tokenBefore, "formatting-math-end")) {
        return { from: pos - 2, to: pos };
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

export function finalizeMathRegion(
  doc: Text,
  beginFrom: number,
  beginTo: number,
  endFrom: number,
  endTo: number,
  fallbackEnd: number
): MathRegion | null {
  if (beginFrom === -1 || beginTo === -1) return null;

  const delimText = doc.sliceString(beginFrom, beginTo);
  const isBlock = delimText === "$$" || delimText === "\\[";
  const isClosed = endFrom !== -1 && endTo !== -1;

  const contentFrom = beginTo;
  const contentTo = isClosed ? endFrom : Math.min(doc.length, fallbackEnd);
  const blockTo = isClosed ? endTo : contentTo;

  if (contentTo < contentFrom || contentTo - contentFrom > MAX_MATH_BLOCK_CHARS) return null;

  const startLine = doc.lineAt(contentFrom).number;
  const endLine = doc.lineAt(contentTo).number;
  if (endLine - startLine > MAX_MATH_BLOCK_LINES) return null;

  return { blockFrom: beginFrom, blockTo, contentFrom, contentTo, isBlock, isClosed };
}

/**
 * Detects an empty inline math pair `$|$` when cursor sits strictly between the two `$`.
 */
export function findEmptyInlinePairRegion(state: EditorState, pos: number): MathRegion | null {
  const doc = state.doc;
  const docLen = doc.length;
  if (pos < 1 || pos >= docLen) return null;
  if (doc.sliceString(pos - 1, pos + 1) !== "$$") return null;
  if (pos >= 2 && doc.sliceString(pos - 2, pos - 1) === "$") return null;
  if (pos + 1 < docLen && doc.sliceString(pos + 1, pos + 2) === "$") return null;
  if (pos >= 2 && doc.sliceString(pos - 2, pos - 1) === "\\") return null;
  if (isBlockMathDelimAt(state, pos)) return null;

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
  if (pos >= 3 && doc.sliceString(pos - 3, pos - 2) === "\\") return null;

  const tree = syntaxTree(state);
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);
  if (hasNameFragment(left, "formatting-math-end") || hasNameFragment(right, "formatting-math-begin")) {
    return null;
  }

  return {
    blockFrom: pos - 2,
    blockTo: pos + 2,
    contentFrom: pos,
    contentTo: pos,
    isBlock: true,
    isClosed: true,
  };
}

function findTreeMathRegion(state: EditorState, pos: number): MathRegion | null {
  if (!isPosInsideMathTree(state, pos)) return null;

  const doc = state.doc;
  const tree = syntaxTree(state);
  const { from: windowFrom, to: windowTo } = computeMathScanBounds(doc, pos, pos);

  let beginFrom = -1;
  let beginTo = -1;
  let beginQuoteDepth = 0;
  let endFrom = -1;
  let endTo = -1;
  let sawEndAfterPos = false;
  let abortedAfterPos = false;

  tree.iterate({
    from: windowFrom,
    to: windowTo,
    enter(node) {
      if (node.name === "Document") return;

      const name = node.name;
      if (node.to <= pos) {
        if (isMathBeginName(name)) {
          beginFrom = node.from;
          beginTo = node.to;
          beginQuoteDepth = getBlockquoteDepth(doc.lineAt(node.from).text);
        } else if (
          isMathEndName(name) ||
          (!isMathTokenName(name) &&
            !(beginFrom !== -1 && isQuotePrefixNode(doc, node.from, node.to, name, beginQuoteDepth)))
        ) {
          beginFrom = -1;
          beginTo = -1;
          beginQuoteDepth = 0;
        }
        return;
      }

      if (node.from >= pos) {
        if (sawEndAfterPos || abortedAfterPos) return false;
        if (isMathEndName(name)) {
          endFrom = node.from;
          endTo = node.to;
          sawEndAfterPos = true;
          return false;
        }
        if (
          isMathBeginName(name) ||
          (!isMathTokenName(name) &&
            !(beginFrom !== -1 && isQuotePrefixNode(doc, node.from, node.to, name, beginQuoteDepth)))
        ) {
          abortedAfterPos = true;
          return false;
        }
      }
    },
  });

  const region = finalizeMathRegion(doc, beginFrom, beginTo, endFrom, endTo, windowTo);
  return region && pos >= region.contentFrom && pos <= region.contentTo ? region : null;
}

/**
 * Locates the single enclosing math block around `pos` using CM6 `syntaxTree(state)`.
 * Adapts to Obsidian HyperMD's flat token stream with a strict char/line fuse, and
 * falls back uniformly to empty inline pairs `$|$` outside code/frontmatter.
 */
export function findMathRegion(state: EditorState, pos: number): MathRegion | null {
  const region = findTreeMathRegion(state, pos);
  if (region) return region;
  if (isInCodeOrFrontmatter(state, pos)) return null;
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
 * Collects all complete math regions overlapping CM6 `visibleRanges`, expanding across
 * block boundaries up to the char/line fuse so partial scrolling never skews nesting/parity.
 */
export function collectVisibleMathRegions(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[]
): MathRegion[] {
  const doc = state.doc;
  const tree = syntaxTree(state);
  const seenContentFrom = new Set<number>();
  const regions: MathRegion[] = [];

  const pushRegion = (region: MathRegion | null): void => {
    if (!region || seenContentFrom.has(region.contentFrom)) return;
    seenContentFrom.add(region.contentFrom);
    regions.push(region);
  };

  for (const range of visibleRanges) {
    let scanFrom = range.from;
    const enclosingStart = findMathRegion(state, range.from);
    if (enclosingStart) {
      pushRegion(enclosingStart);
      if (!enclosingStart.isClosed) continue;
      scanFrom = Math.max(scanFrom, enclosingStart.blockTo);
    }
    if (scanFrom > range.to) continue;

    const scanLimit = computeMathScanBounds(doc, range.to, range.to).to;

    let beginFrom = -1;
    let beginTo = -1;
    let beginQuoteDepth = 0;

    tree.iterate({
      from: scanFrom,
      to: scanLimit,
      enter(node) {
        if (node.name === "Document") return;
        const name = node.name;
        if (isMathBeginName(name)) {
          if (node.from > range.to) return false;
          beginFrom = node.from;
          beginTo = node.to;
          beginQuoteDepth = getBlockquoteDepth(doc.lineAt(node.from).text);
          return;
        }
        if (beginFrom !== -1 && isMathEndName(name)) {
          pushRegion(finalizeMathRegion(doc, beginFrom, beginTo, node.from, node.to, scanLimit));
          beginFrom = -1;
          beginTo = -1;
          beginQuoteDepth = 0;
          if (node.to > range.to) return false;
          return;
        }
        if (beginFrom !== -1 && !isMathTokenName(name)) {
          if (isQuotePrefixNode(doc, node.from, node.to, name, beginQuoteDepth)) {
            return;
          }
          pushRegion(finalizeMathRegion(doc, beginFrom, beginTo, -1, -1, node.from));
          beginFrom = -1;
          beginTo = -1;
          beginQuoteDepth = 0;
          if (node.from > range.to) return false;
          return;
        }
        if (beginFrom === -1 && node.from > range.to) return false;
      },
    });

    if (beginFrom !== -1) {
      pushRegion(finalizeMathRegion(doc, beginFrom, beginTo, -1, -1, scanLimit));
    }
  }

  regions.sort((a, b) => a.contentFrom - b.contentFrom);
  return regions;
}
