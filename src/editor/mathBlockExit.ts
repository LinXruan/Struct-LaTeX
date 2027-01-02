import { EditorState } from "@codemirror/state";
import { getLineBlockquoteInfo } from "./blockquoteContext";
import { canMathBlockExitWithNewline } from "./mathLinePolicy";
import type { MathRegion } from "./mathRegion";

export type JumpAction =
  | { kind: "move"; anchor: number }
  | { kind: "insert"; pos: number; text: string; anchor: number };

/**
 * Resolves the document move/insert action when exiting a math region to the left.
 */
export function resolveMathBlockLeftExit(
  state: EditorState,
  region: MathRegion
): JumpAction | null {
  const doc = state.doc;
  const exitPos = region.blockFrom;
  const startLine = doc.lineAt(exitPos);
  const quoteInfo = getLineBlockquoteInfo(startLine.text);
  const contentStart = startLine.from + quoteInfo.prefixLen;
  const effectiveLineStart = exitPos >= contentStart ? contentStart : startLine.from;
  const beforeOnLine = doc.sliceString(effectiveLineStart, exitPos);

  if (canMathBlockExitWithNewline(state, region)) {
    if (beforeOnLine.trim().length === 0) {
      if (startLine.number > 1) {
        return { kind: "move", anchor: doc.line(startLine.number - 1).to };
      }
      return {
        kind: "insert",
        pos: contentStart,
        text: `\n${quoteInfo.continuationPrefix}`,
        anchor: contentStart,
      };
    }
    return {
      kind: "insert",
      pos: exitPos,
      text: `\n${quoteInfo.continuationPrefix}`,
      anchor: exitPos,
    };
  }

  let beforeSpace = exitPos;
  while (beforeSpace > effectiveLineStart) {
    const ch = doc.sliceString(beforeSpace - 1, beforeSpace);
    if (ch === " " || ch === "\t") {
      beforeSpace--;
    } else {
      break;
    }
  }

  if (beforeSpace === effectiveLineStart) {
    return { kind: "move", anchor: effectiveLineStart };
  }
  if (beforeSpace < exitPos) {
    return { kind: "move", anchor: beforeSpace };
  }
  return { kind: "insert", pos: exitPos, text: " ", anchor: exitPos };
}

/**
 * Resolves the document move/insert action when exiting a closed math region to the right.
 */
export function resolveMathBlockExit(state: EditorState, region: MathRegion): JumpAction | null {
  if (!region.isClosed) return null;

  const doc = state.doc;
  const exitPos = region.blockTo;

  if (canMathBlockExitWithNewline(state, region)) {
    const endLine = doc.lineAt(exitPos);
    const quoteInfo = getLineBlockquoteInfo(endLine.text);
    const restOfLine = doc.sliceString(exitPos, endLine.to);
    if (restOfLine.trim().length === 0) {
      if (endLine.number < doc.lines) {
        const nextLine = doc.line(endLine.number + 1);
        const nextPrefixLen =
          quoteInfo.prefixLen > 0 ? getLineBlockquoteInfo(nextLine.text).prefixLen : 0;
        return { kind: "move", anchor: nextLine.from + nextPrefixLen };
      }
      return {
        kind: "insert",
        pos: endLine.to,
        text: `\n${quoteInfo.continuationPrefix}`,
        anchor: endLine.to + 1 + quoteInfo.continuationPrefix.length,
      };
    }
    return {
      kind: "insert",
      pos: exitPos,
      text: `\n${quoteInfo.continuationPrefix}`,
      anchor: exitPos + 1 + quoteInfo.continuationPrefix.length,
    };
  }

  let afterSpace = exitPos;
  while (afterSpace < doc.length) {
    const ch = doc.sliceString(afterSpace, afterSpace + 1);
    if (ch === " " || ch === "\t") {
      afterSpace++;
    } else {
      break;
    }
  }

  if (afterSpace > exitPos) {
    return { kind: "move", anchor: afterSpace };
  }
  return { kind: "insert", pos: exitPos, text: " ", anchor: exitPos + 1 };
}
