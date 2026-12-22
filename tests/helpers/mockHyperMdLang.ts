/**
 * Lightweight Lezer HyperMD parser for headless CM6 tests.
 * Emulates Obsidian's flat and nested `HyperMD-*` syntax trees including YAML
 * frontmatter, fenced/inline code, single & nested blockquotes/callouts, and
 * closed/unclosed inline & block math regions.
 */

import { defineLanguageFacet, Language } from "@codemirror/language";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { getLineBlockquoteInfo } from "../../src/editor/blockquoteContext";

interface SpanSpec {
  typeId: number;
  from: number;
  to: number;
}

interface ParseCursor {
  inBlockMath: boolean;
  blockMathQuoteDepth: number;
}

const FULL_NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting_formatting-quote_formatting-quote-1_quote_quote-1" }),
  NodeType.define({ id: 3, name: "quote_quote-1" }),
  NodeType.define({ id: 4, name: "formatting_formatting-math_formatting-math-begin_math_math-block" }),
  NodeType.define({ id: 5, name: "math_math-block" }),
  NodeType.define({ id: 6, name: "formatting_formatting-math_formatting-math-end_math_math-block" }),
  NodeType.define({ id: 7, name: "formatting-math-begin" }),
  NodeType.define({ id: 8, name: "math" }),
  NodeType.define({ id: 9, name: "formatting-math-end" }),
  NodeType.define({ id: 10, name: "inline-code" }),
  NodeType.define({ id: 11, name: "hmd-codeblock_code" }),
  NodeType.define({ id: 12, name: "hmd-frontmatter_frontmatter" }),
  NodeType.define({ id: 13, name: "HyperMD-quote_HyperMD-quote-1_HyperMD-quote-lazy" }),
  NodeType.define({ id: 14, name: "HyperMD-math" }),
  NodeType.define({ id: 15, name: "prose" }),
]);

function isEscapedAt(text: string, idx: number): boolean {
  let slashes = 0;
  for (let i = idx - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

function findNextUnescapedSingleDollar(line: string, start: number): number {
  for (let i = start; i < line.length; i++) {
    if (line[i] === "$" && !isEscapedAt(line, i)) {
      if (line[i + 1] === "$") {
        i++;
        continue;
      }
      return i;
    }
  }
  return -1;
}

function tokenizeLineBody(
  line: string,
  lineFrom: number,
  lineTo: number,
  prefixLen: number,
  quoteDepth: number,
  nested: boolean,
  cursor: ParseCursor,
  spans: SpanSpec[]
): void {
  let pos = 0;
  if (prefixLen > 0) {
    spans.push({
      typeId: cursor.inBlockMath && nested ? 8 : 2,
      from: lineFrom,
      to: lineFrom + prefixLen,
    });
    pos = prefixLen;
  }

  while (pos < line.length) {
    if (cursor.inBlockMath) {
      const endIdx = line.indexOf("$$", pos);
      if (endIdx !== -1 && !isEscapedAt(line, endIdx)) {
        if (endIdx > pos) spans.push({ typeId: 5, from: lineFrom + pos, to: lineFrom + endIdx });
        spans.push({ typeId: 6, from: lineFrom + endIdx, to: lineFrom + endIdx + 2 });
        cursor.inBlockMath = false;
        cursor.blockMathQuoteDepth = 0;
        pos = endIdx + 2;
      } else {
        spans.push({ typeId: 5, from: lineFrom + pos, to: lineTo });
        pos = line.length;
      }
      continue;
    }

    if (line[pos] === "`") {
      const closeTick = line.indexOf("`", pos + 1);
      if (closeTick !== -1) {
        spans.push({ typeId: 10, from: lineFrom + pos, to: lineFrom + closeTick + 1 });
        pos = closeTick + 1;
        continue;
      }
    }

    if (line.startsWith("$$", pos) && !isEscapedAt(line, pos)) {
      const closeIdx = line.indexOf("$$", pos + 2);
      if (closeIdx !== -1 && !isEscapedAt(line, closeIdx)) {
        if (closeIdx === pos + 2) {
          pos += 4;
          continue;
        }
        spans.push({ typeId: 4, from: lineFrom + pos, to: lineFrom + pos + 2 });
        spans.push({ typeId: 5, from: lineFrom + pos + 2, to: lineFrom + closeIdx });
        spans.push({ typeId: 6, from: lineFrom + closeIdx, to: lineFrom + closeIdx + 2 });
        pos = closeIdx + 2;
        continue;
      }
      spans.push({ typeId: 4, from: lineFrom + pos, to: lineFrom + pos + 2 });
      cursor.inBlockMath = true;
      cursor.blockMathQuoteDepth = quoteDepth;
      pos += 2;
      continue;
    }

    if (line[pos] === "$" && !isEscapedAt(line, pos)) {
      const closeIdx = findNextUnescapedSingleDollar(line, pos + 1);
      if (closeIdx > pos + 1) {
        spans.push({ typeId: 7, from: lineFrom + pos, to: lineFrom + pos + 1 });
        spans.push({ typeId: 8, from: lineFrom + pos + 1, to: lineFrom + closeIdx });
        spans.push({ typeId: 9, from: lineFrom + closeIdx, to: lineFrom + closeIdx + 1 });
        pos = closeIdx + 1;
        continue;
      }
      if (closeIdx === pos + 1) {
        pos += 2;
        continue;
      }
    }

    let nextStop = line.length;
    for (let j = pos + 1; j < line.length; j++) {
      if (line[j] === "$" || line[j] === "`") {
        nextStop = j;
        break;
      }
    }
    if (line.slice(pos, nextStop).trim().length > 0) {
      spans.push({
        typeId: prefixLen > 0 ? 3 : 15,
        from: lineFrom + pos,
        to: lineFrom + nextStop,
      });
    }
    pos = nextStop;
  }
}

function buildFullHyperMdTree(docText: string, nested: boolean): Tree {
  const buffer: number[] = [];
  const lines = docText.split("\n");
  const cursor: ParseCursor = { inBlockMath: false, blockMathQuoteDepth: 0 };
  let offset = 0;
  let inFrontmatter = false;
  let inFence = false;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const lineFrom = offset;
    const lineTo = offset + line.length;
    const spans: SpanSpec[] = [];

    if (li === 0 && line.trim() === "---") {
      inFrontmatter = true;
      spans.push({ typeId: 12, from: lineFrom, to: lineTo });
    } else if (inFrontmatter) {
      if (line.length > 0) spans.push({ typeId: 12, from: lineFrom, to: lineTo });
      if (line.trim() === "---") inFrontmatter = false;
    } else {
      const qInfo = getLineBlockquoteInfo(line);
      const body = line.slice(qInfo.prefixLen);
      // In real Obsidian HyperMD, nested container mode keeps emitting `math` tokens even
      // across a blockquote depth drop until a closing `$$`, whereas flat mode breaks at depth drop.
      if (
        cursor.inBlockMath &&
        ((!nested && qInfo.depth < cursor.blockMathQuoteDepth) || /^`{3,}/.test(body.trim()))
      ) {
        cursor.inBlockMath = false;
        cursor.blockMathQuoteDepth = 0;
      }

      if (!cursor.inBlockMath && /^`{3,}/.test(body.trim())) {
        if (qInfo.prefixLen > 0) spans.push({ typeId: 2, from: lineFrom, to: lineFrom + qInfo.prefixLen });
        spans.push({ typeId: 11, from: lineFrom + qInfo.prefixLen, to: lineTo });
        inFence = !inFence;
      } else if (inFence) {
        if (qInfo.prefixLen > 0) spans.push({ typeId: 2, from: lineFrom, to: lineFrom + qInfo.prefixLen });
        if (lineTo > lineFrom + qInfo.prefixLen) {
          spans.push({ typeId: 11, from: lineFrom + qInfo.prefixLen, to: lineTo });
        }
      } else {
        tokenizeLineBody(line, lineFrom, lineTo, qInfo.prefixLen, qInfo.depth, nested, cursor, spans);
      }
    }

    if (spans.length > 0) {
      for (const s of spans) buffer.push(s.typeId, s.from, s.to, 4);
      if (nested) {
        const wrapperId = getLineBlockquoteInfo(line).depth > 0 ? 13 : 14;
        buffer.push(wrapperId, lineFrom, lineTo, 4 + spans.length * 4);
      }
    }
    offset = lineTo + 1;
  }

  return Tree.build({ buffer, nodeSet: FULL_NODE_SET, topID: 1, length: docText.length });
}

export function createFullHyperMdLanguage(nested = false): Language {
  const parser = new (class extends Parser {
    createParse(input: Input): PartialParse {
      const text = input.read(0, input.length);
      return {
        parsedPos: input.length,
        stoppedAt: null,
        advance: () => buildFullHyperMdTree(text, nested),
        stopAt: () => undefined,
      };
    }
  })();
  return new Language(defineLanguageFacet({}), parser, [], nested ? "hypermd-nested" : "hypermd");
}
