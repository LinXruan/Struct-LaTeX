import { language, syntaxTree } from "@codemirror/language";
import { EditorState, Text } from "@codemirror/state";
import { SyntaxNode } from "@lezer/common";
import {
  getBlockquoteDepth,
  getLineBlockquoteInfo,
  isQuotePrefixNode,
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

function computeMathScanBounds(doc: Text, fromPos: number, toPos: number): { from: number; to: number } {
  const minLine = Math.max(1, doc.lineAt(fromPos).number - MAX_MATH_BLOCK_LINES);
  const maxLine = Math.min(doc.lines, doc.lineAt(toPos).number + MAX_MATH_BLOCK_LINES);
  return {
    from: Math.max(0, Math.max(fromPos - MAX_MATH_BLOCK_CHARS, doc.line(minLine).from)),
    to: Math.min(doc.length, Math.min(toPos + MAX_MATH_BLOCK_CHARS, doc.line(maxLine).to)),
  };
}

export function hasNameFragment(node: SyntaxNode | null, fragment: string): boolean {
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

function isOpenCommentNode(node: SyntaxNode | null): boolean {
  return hasNameFragment(node, "comment") && !hasNameFragment(node, "comment-end");
}

export function isInCommentContext(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);
  if (hasNameFragment(left, "comment") || hasNameFragment(right, "comment")) {
    return true;
  }
  // Obsidian HyperMD overrides `comment` with `formatting-math-begin` on `$`/`$$` inside `%%...%%`,
  // so also inspect the token immediately preceding an opening math delimiter at `pos`.
  if (isMathBeginName(left.name) && left.from > 0) {
    return isOpenCommentNode(tree.resolveInner(left.from, -1));
  }
  return false;
}

/**
 * Returns true when `pos` lies inside a non-math Markdown region (code, frontmatter, Obsidian
 * `%%...%%` comment) or beyond the currently parsed syntaxTree frontier.
 */
export function isExcludedMarkdownRegion(state: EditorState, pos: number): boolean {
  if (state.facet(language) !== null && pos > syntaxTree(state).length) return true;
  return (
    isInCodeContext(state, pos) ||
    isInFrontmatterContext(state, pos) ||
    isInCommentContext(state, pos)
  );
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
  const quoteInfo = getLineBlockquoteInfo(line.text);
  if (quoteInfo.prefixLen > 0 && pos < line.from + quoteInfo.prefixLen) {
    return false;
  }

  const tree = syntaxTree(state);
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);

  if (isExcludedMarkdownRegion(state, pos)) return false;
  if (isStrictlyInsideMathDelim(left, pos) || isStrictlyInsideMathDelim(right, pos)) {
    return false;
  }

  const leftMath = hasNameFragment(left, "math");
  const rightMath = hasNameFragment(right, "math");
  const leftIsEnd = hasNameFragment(left, "formatting-math-end");
  const rightIsBegin = hasNameFragment(right, "formatting-math-begin");

  if (leftMath && !leftIsEnd) return true;
  if (rightMath && !rightIsBegin) return true;

  // Handle blank or quote-only lines inside multiline `$$...$$` where resolveInner hits a gap.
  // Never cross mismatched blockquote nesting depths in either direction.
  if (stripBlockquotePrefix(line.text).trim().length === 0) {
    const curQuoteDepth = quoteInfo.depth;
    const minLine = Math.max(1, line.number - MAX_MATH_BLOCK_LINES);
    for (let prevNum = line.number - 1; prevNum >= minLine; prevNum--) {
      const prevLine = state.doc.line(prevNum);
      const prevQuoteDepth = getBlockquoteDepth(prevLine.text);
      if (prevQuoteDepth !== curQuoteDepth) break;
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

export type MathRegionScanResult =
  | { readonly status: "found"; readonly region: MathRegion }
  | { readonly status: "fuse-exceeded" }
  | { readonly status: "none" };

export function finalizeMathRegionScan(
  doc: Text,
  beginFrom: number,
  beginTo: number,
  endFrom: number,
  endTo: number,
  fallbackEnd: number
): MathRegionScanResult {
  if (beginFrom === -1 || beginTo === -1) return { status: "none" };

  const delimText = doc.sliceString(beginFrom, beginTo);
  const isBlock = delimText === "$$" || delimText === "\\[";
  const isClosed = endFrom !== -1 && endTo !== -1;

  const contentFrom = beginTo;
  const contentTo = isClosed ? endFrom : Math.min(doc.length, fallbackEnd);
  const blockTo = isClosed ? endTo : contentTo;

  if (contentTo < contentFrom) return { status: "none" };
  if (contentTo - contentFrom > MAX_MATH_BLOCK_CHARS) return { status: "fuse-exceeded" };

  const startLine = doc.lineAt(contentFrom).number;
  const endLine = doc.lineAt(contentTo).number;
  if (endLine - startLine > MAX_MATH_BLOCK_LINES) return { status: "fuse-exceeded" };

  return {
    status: "found",
    region: { blockFrom: beginFrom, blockTo, contentFrom, contentTo, isBlock, isClosed },
  };
}

export function finalizeMathRegion(
  doc: Text,
  beginFrom: number,
  beginTo: number,
  endFrom: number,
  endTo: number,
  fallbackEnd: number
): MathRegion | null {
  const result = finalizeMathRegionScan(doc, beginFrom, beginTo, endFrom, endTo, fallbackEnd);
  return result.status === "found" ? result.region : null;
}

function isShallowerQuoteLine(doc: Text, pos: number, beginQuoteDepth: number): boolean {
  return beginQuoteDepth > 0 && getBlockquoteDepth(doc.lineAt(pos).text) < beginQuoteDepth;
}

function computeAbortEnd(doc: Text, nodeFrom: number, minPos: number): number {
  if (nodeFrom > minPos && doc.sliceString(nodeFrom - 1, nodeFrom) === "\n") {
    return nodeFrom - 1;
  }
  return nodeFrom;
}

function isNonMathBreakNode(
  doc: Text,
  from: number,
  to: number,
  name: string,
  beginQuoteDepth: number
): boolean {
  if (isShallowerQuoteLine(doc, from, beginQuoteDepth)) return true;
  if (isMathTokenName(name)) return false;
  if (from === to && name.includes("HyperMD-empty-line")) return false;
  return !isQuotePrefixNode(doc, from, to, name, beginQuoteDepth);
}

/**
 * Scans CM6 `syntaxTree(state)` around `pos`, explicitly distinguishing a resolved math region
 * from a char/line fuse abort so callers never confuse oversized closed blocks with unclosed ones.
 */
export function scanTreeMathRegion(state: EditorState, pos: number): MathRegionScanResult {
  if (!isPosInsideMathTree(state, pos)) return { status: "none" };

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
  let abortPos = windowTo;

  tree.iterate({
    from: windowFrom,
    to: windowTo,
    enter(node) {
      // Skip non-leaf container wrappers (`Document`, `HyperMD-quote_*`, `HyperMD-math`, etc.)
      // so the scan operates purely on HyperMD's flat leaf token stream.
      if (node.node.firstChild !== null) return;

      const name = node.name;
      if (node.to <= pos) {
        if (isMathBeginName(name)) {
          beginFrom = node.from;
          beginTo = node.to;
          beginQuoteDepth = getBlockquoteDepth(doc.lineAt(node.from).text);
        } else if (
          isMathEndName(name) ||
          (beginFrom !== -1 && isNonMathBreakNode(doc, node.from, node.to, name, beginQuoteDepth))
        ) {
          beginFrom = -1;
          beginTo = -1;
          beginQuoteDepth = 0;
        }
        return;
      }

      if (node.from >= pos) {
        if (sawEndAfterPos || abortedAfterPos) return false;
        if (
          beginFrom !== -1 &&
          isShallowerQuoteLine(doc, node.from, beginQuoteDepth)
        ) {
          abortedAfterPos = true;
          abortPos = computeAbortEnd(doc, node.from, pos);
          return false;
        }
        if (isMathEndName(name)) {
          endFrom = node.from;
          endTo = node.to;
          sawEndAfterPos = true;
          return false;
        }
        if (
          isMathBeginName(name) ||
          (beginFrom !== -1 && isNonMathBreakNode(doc, node.from, node.to, name, beginQuoteDepth))
        ) {
          abortedAfterPos = true;
          abortPos = computeAbortEnd(doc, node.from, pos);
          return false;
        }
      }
    },
  });

  if (beginFrom === -1) {
    return windowFrom > 0 ? { status: "fuse-exceeded" } : { status: "none" };
  }
  if (isShallowerQuoteLine(doc, pos, beginQuoteDepth)) {
    return { status: "none" };
  }
  if (!sawEndAfterPos && !abortedAfterPos && windowTo < doc.length) {
    return { status: "fuse-exceeded" };
  }
  const finalized = finalizeMathRegionScan(doc, beginFrom, beginTo, endFrom, endTo, abortPos);
  if (finalized.status !== "found") return finalized;
  const { region } = finalized;
  return pos >= region.contentFrom && pos <= region.contentTo ? finalized : { status: "none" };
}

export function findTreeMathRegion(state: EditorState, pos: number): MathRegion | null {
  const result = scanTreeMathRegion(state, pos);
  return result.status === "found" ? result.region : null;
}

/**
 * Collects all complete math regions overlapping CM6 `visibleRanges`, expanding across
 * block boundaries up to the char/line fuse so partial scrolling never skews nesting/parity.
 */
export function collectVisibleMathRegions(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  findRegionAt: (state: EditorState, pos: number) => MathRegion | null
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
    const enclosingStart = findRegionAt(state, range.from);
    if (enclosingStart) {
      pushRegion(enclosingStart);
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
        if (node.node.firstChild !== null) return;
        if (enclosingStart && node.to <= enclosingStart.blockTo) return;
        const name = node.name;
        if (beginFrom !== -1 && isShallowerQuoteLine(doc, node.from, beginQuoteDepth)) {
          pushRegion(
            finalizeMathRegion(doc, beginFrom, beginTo, -1, -1, computeAbortEnd(doc, node.from, beginTo))
          );
          beginFrom = -1;
          beginTo = -1;
          beginQuoteDepth = 0;
          if (node.from > range.to) return false;
          if (isMathBeginName(name)) {
            beginFrom = node.from;
            beginTo = node.to;
            beginQuoteDepth = getBlockquoteDepth(doc.lineAt(node.from).text);
          }
          return;
        }
        if (isMathBeginName(name)) {
          if (beginFrom !== -1) {
            pushRegion(
              finalizeMathRegion(doc, beginFrom, beginTo, -1, -1, computeAbortEnd(doc, node.from, beginTo))
            );
            beginFrom = -1;
            beginTo = -1;
            beginQuoteDepth = 0;
          }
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
        if (beginFrom !== -1 && isNonMathBreakNode(doc, node.from, node.to, name, beginQuoteDepth)) {
          pushRegion(
            finalizeMathRegion(doc, beginFrom, beginTo, -1, -1, computeAbortEnd(doc, node.from, beginTo))
          );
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
