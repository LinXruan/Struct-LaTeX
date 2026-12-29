import { MathNormalizationConfig, MathNormalizationScope } from "../input/types";
import { MathTree } from "../parser/types";
import {
  planBracelessScriptNormalization,
  TextRangeEdit,
} from "./bracelessNormalizer";

export type { MathNormalizationConfig, MathNormalizationScope };

export interface MathNormalizationOptions {
  readonly blockMathNewlines: boolean;
  readonly inlineMathOuterSpaces: boolean;
  readonly bracelessScripts: boolean;
  readonly deferUnknownCommandAtCursor?: boolean;
}

export interface MathNormalizationInput {
  readonly blockFrom: number;
  readonly blockTo: number;
  readonly contentFrom: number;
  readonly contentTo: number;
  readonly isBlock: boolean;
  readonly isStandaloneBlock: boolean;
  /** True when a block math region is safe for outer standalone-line breaks. */
  readonly canNormalizeBlockOuterLines?: boolean;
  /** Canonical leading indentation prefix for standalone block lines (e.g. `""` or `"   "`). */
  readonly blockLineIndent?: string;
  readonly isClosed: boolean;
  /** Inner content between `contentFrom` and `contentTo`. */
  readonly content: string;
  /** Parsed math tree for `content` (required when `bracelessScripts` is enabled). */
  readonly tree: MathTree | null;
  /** Text on the opening line strictly before `blockFrom` (used for outer block breaks). */
  readonly lineBeforeBlock?: string;
  /** Text on the closing line strictly after `blockTo` (used for outer block breaks). */
  readonly lineAfterBlock?: string;
  /** Single Unicode code point immediately before `blockFrom` on the same line, or `""`. */
  readonly charBeforeBlock: string;
  /** Single Unicode code point immediately after `blockTo` on the same line, or `""`. */
  readonly charAfterBlock: string;
  /** Selection anchor in absolute document coordinates. */
  readonly anchor: number;
  /** Selection head in absolute document coordinates. */
  readonly head: number;
}

export interface MathNormalizationPlan {
  /** Strictly ascending, non-overlapping document-absolute edits. */
  readonly edits: readonly TextRangeEdit[];
  readonly mappedAnchor: number;
  readonly mappedHead: number;
  readonly nextBlockFrom: number;
  readonly nextBlockTo: number;
  readonly nextContentFrom: number;
  readonly nextContentTo: number;
}

type BoundaryBias = "before" | "after";

interface InternalEdit extends TextRangeEdit {
  readonly bias: BoundaryBias;
  readonly clampEndToBefore?: boolean;
}

const OUTER_SPACE_WORD_CHAR_RE = /^[\p{L}\p{N}]$/u;
const LEADING_LINE_BREAK_RE = /^[ \t]*\r?\n/;
const TRAILING_LINE_BREAK_CAPTURE_RE = /\r?\n([ \t]*)$/;
const LEADING_HSPACE_RE = /^[ \t]+/;
const TRAILING_HSPACE_RE = /[ \t]+$/;

/**
 * Resolves effective per-rule normalization flags for either a visual-math context or
 * a source-mode context. In visual math, brace-less script normalization is always on
 * because the visual caret model depends on braced script slots.
 */
export function resolveEffectiveNormalizationOptions(
  config: MathNormalizationConfig | null | undefined,
  isVisualContext: boolean
): MathNormalizationOptions {
  if (!config) {
    return {
      blockMathNewlines: false,
      inlineMathOuterSpaces: false,
      bracelessScripts: isVisualContext,
    };
  }
  const scopeActive =
    config.mathNormalizationScope === "all" ||
    (config.mathNormalizationScope === "visual" && isVisualContext);
  return {
    blockMathNewlines: scopeActive && config.normalizeBlockMathNewlines,
    inlineMathOuterSpaces: scopeActive && config.normalizeInlineMathOuterSpaces,
    bracelessScripts: isVisualContext || (scopeActive && config.normalizeBracelessScripts),
  };
}

/**
 * Returns true when `ch` (a single Unicode code point adjacent to an inline math delimiter)
 * is a prose letter or number (CJK, Latin, Greek, digits, etc.) that warrants an outer space,
 * naturally excluding punctuation, brackets, Markdown emphasis/link syntax, and line edges.
 */
export function needsInlineMathOuterSpace(ch: string): boolean {
  return ch.length > 0 && OUTER_SPACE_WORD_CHAR_RE.test(ch);
}

function mapPositionThroughEdits(pos: number, edits: readonly InternalEdit[]): number {
  let delta = 0;
  for (const ed of edits) {
    if (pos < ed.from) {
      return pos + delta;
    }
    if (ed.from === ed.to) {
      if (pos === ed.from) {
        return ed.bias === "after" ? ed.from + delta + ed.insert.length : ed.from + delta;
      }
      delta += ed.insert.length;
      continue;
    }
    if (pos === ed.from) {
      return ed.bias === "after" ? ed.from + delta + ed.insert.length : ed.from + delta;
    }
    if (pos < ed.to) {
      return ed.bias === "before" ? ed.from + delta : ed.from + delta + ed.insert.length;
    }
    if (pos === ed.to && ed.clampEndToBefore) {
      return ed.from + delta;
    }
    delta += ed.insert.length - (ed.to - ed.from);
  }
  return pos + delta;
}

function mergeTouchingEdits(edits: readonly InternalEdit[]): TextRangeEdit[] {
  const merged: TextRangeEdit[] = [];
  for (const ed of edits) {
    const prev = merged[merged.length - 1];
    if (prev && prev.to === ed.from) {
      merged[merged.length - 1] = {
        from: prev.from,
        to: ed.to,
        insert: prev.insert + ed.insert,
      };
    } else {
      merged.push({ from: ed.from, to: ed.to, insert: ed.insert });
    }
  }
  return merged;
}

function collectBlockOuterLineEdits(input: MathNormalizationInput): {
  outerLeft: InternalEdit | null;
  outerRight: InternalEdit | null;
  leftDelta: number;
  rightDelta: number;
} {
  if (
    !input.isBlock ||
    !input.canNormalizeBlockOuterLines ||
    input.contentFrom - input.blockFrom !== 2 ||
    input.blockTo - input.contentTo !== 2 ||
    (input.content.trim().length === 0 && !input.content.includes("\n"))
  ) {
    return { outerLeft: null, outerRight: null, leftDelta: 0, rightDelta: 0 };
  }

  const indent = input.blockLineIndent ?? "";
  let outerLeft: InternalEdit | null = null;
  let leftDelta = 0;
  const before = input.lineBeforeBlock ?? "";
  if (before.length > 0 || indent.length > 0) {
    if (before.trim().length > 0) {
      const trailSpaces = TRAILING_HSPACE_RE.exec(before)?.[0].length ?? 0;
      const insert = `\n${indent}`;
      outerLeft = {
        from: input.blockFrom - trailSpaces,
        to: input.blockFrom,
        insert,
        bias: "after",
      };
      leftDelta = insert.length - trailSpaces;
    } else if (before !== indent) {
      outerLeft = {
        from: input.blockFrom - before.length,
        to: input.blockFrom,
        insert: indent,
        bias: "after",
      };
      leftDelta = indent.length - before.length;
    }
  }

  let outerRight: InternalEdit | null = null;
  let rightDelta = 0;
  const after = input.lineAfterBlock ?? "";
  if (after.length > 0) {
    if (after.trim().length > 0) {
      const leadSpaces = LEADING_HSPACE_RE.exec(after)?.[0].length ?? 0;
      const insert = `\n${indent}`;
      outerRight = {
        from: input.blockTo,
        to: input.blockTo + leadSpaces,
        insert,
        bias: "before",
      };
      rightDelta = insert.length - leadSpaces;
    } else {
      outerRight = {
        from: input.blockTo,
        to: input.blockTo + after.length,
        insert: "",
        bias: "before",
      };
      rightDelta = -after.length;
    }
  }

  return { outerLeft, outerRight, leftDelta, rightDelta };
}

function collectBlockNewlineEdits(
  input: MathNormalizationInput
): { leading: InternalEdit | null; trailing: InternalEdit | null } {
  if (
    !input.isBlock ||
    (!input.isStandaloneBlock && !input.canNormalizeBlockOuterLines) ||
    input.contentFrom - input.blockFrom !== 2 ||
    input.blockTo - input.contentTo !== 2 ||
    input.content.trim().length === 0
  ) {
    return { leading: null, trailing: null };
  }

  const indent = input.blockLineIndent ?? "";
  let leading: InternalEdit | null = null;
  if (!LEADING_LINE_BREAK_RE.test(input.content)) {
    const leadSpaces = LEADING_HSPACE_RE.exec(input.content)?.[0].length ?? 0;
    leading = {
      from: input.contentFrom,
      to: input.contentFrom + leadSpaces,
      insert: `\n${indent}`,
      bias: "after",
    };
  }

  let trailing: InternalEdit | null = null;
  const trailingBreakMatch = TRAILING_LINE_BREAK_CAPTURE_RE.exec(input.content);
  if (!trailingBreakMatch) {
    const trailSpaces = TRAILING_HSPACE_RE.exec(input.content)?.[0].length ?? 0;
    trailing = {
      from: input.contentTo - trailSpaces,
      to: input.contentTo,
      insert: `\n${indent}`,
      bias: "before",
      clampEndToBefore: true,
    };
  } else if (trailingBreakMatch[1] !== indent) {
    const existingIndentLen = trailingBreakMatch[1].length;
    trailing = {
      from: input.contentTo - existingIndentLen,
      to: input.contentTo,
      insert: indent,
      bias: "before",
      clampEndToBefore: true,
    };
  }

  return { leading, trailing };
}

function collectBracelessInternalEdits(
  input: MathNormalizationInput,
  deferUnknownCommandAtCursor: boolean
): InternalEdit[] {
  if (!input.tree || input.content.length === 0) return [];
  const relHead = Math.max(0, Math.min(input.content.length, input.head - input.contentFrom));
  const plan = planBracelessScriptNormalization(input.tree, relHead, {
    deferUnknownCommandAtCursor,
  });
  if (!plan) return [];

  return plan.edits.map((ed) => ({
    from: input.contentFrom + ed.from,
    to: input.contentFrom + ed.to,
    insert: ed.insert,
    bias: ed.from === ed.to ? "after" : "before",
  }));
}

/**
 * Plans a single idempotent, non-overlapping normalization transaction for a closed math region
 * (combining outer inline spacing, standalone block `$$` line breaks, and brace-less script
 * bracing) while deterministically mapping selection endpoints and outer region bounds.
 * Returns `null` when no edits are needed.
 */
export function planMathNormalization(
  input: MathNormalizationInput,
  options: MathNormalizationOptions
): MathNormalizationPlan | null {
  if (!input.isClosed) return null;

  const logicalEdits: InternalEdit[] = [];
  let leftOuterDelta = 0;
  let rightOuterDelta = 0;
  const allowInlineOuterSpaces =
    options.inlineMathOuterSpaces && !input.isBlock && input.content.trim().length > 0;

  if (allowInlineOuterSpaces) {
    if (needsInlineMathOuterSpace(input.charBeforeBlock)) {
      logicalEdits.push({
        from: input.blockFrom,
        to: input.blockFrom,
        insert: " ",
        bias: "after",
      });
      leftOuterDelta = 1;
    }
  }

  const blockOuterEdits = options.blockMathNewlines
    ? collectBlockOuterLineEdits(input)
    : { outerLeft: null, outerRight: null, leftDelta: 0, rightDelta: 0 };

  if (blockOuterEdits.outerLeft) {
    logicalEdits.push(blockOuterEdits.outerLeft);
    leftOuterDelta += blockOuterEdits.leftDelta;
  }

  const blockEdits = options.blockMathNewlines
    ? collectBlockNewlineEdits(input)
    : { leading: null, trailing: null };

  if (blockEdits.leading) logicalEdits.push(blockEdits.leading);

  if (options.bracelessScripts) {
    logicalEdits.push(
      ...collectBracelessInternalEdits(input, Boolean(options.deferUnknownCommandAtCursor))
    );
  }

  if (blockEdits.trailing) logicalEdits.push(blockEdits.trailing);

  if (blockOuterEdits.outerRight) {
    logicalEdits.push(blockOuterEdits.outerRight);
    rightOuterDelta += blockOuterEdits.rightDelta;
  }

  if (allowInlineOuterSpaces) {
    if (needsInlineMathOuterSpace(input.charAfterBlock)) {
      logicalEdits.push({
        from: input.blockTo,
        to: input.blockTo,
        insert: " ",
        bias: "before",
      });
      rightOuterDelta = 1;
    }
  }

  if (logicalEdits.length === 0) return null;

  const mappedAnchor = mapPositionThroughEdits(input.anchor, logicalEdits);
  const mappedHead = mapPositionThroughEdits(input.head, logicalEdits);
  const edits = mergeTouchingEdits(logicalEdits);

  let totalDelta = 0;
  for (const ed of edits) {
    totalDelta += ed.insert.length - (ed.to - ed.from);
  }
  const innerDelta = totalDelta - leftOuterDelta - rightOuterDelta;

  return {
    edits,
    mappedAnchor,
    mappedHead,
    nextBlockFrom: input.blockFrom + leftOuterDelta,
    nextContentFrom: input.contentFrom + leftOuterDelta,
    nextContentTo: input.contentTo + leftOuterDelta + innerDelta,
    nextBlockTo: input.blockTo + leftOuterDelta + innerDelta,
  };
}
