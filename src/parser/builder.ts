import {
  createEnvBracketShell,
  createPairedBracketShell,
  PendingSlotBuild,
  tryCreateCommandBracketShell,
  tryCreateScriptShell,
} from "./bracketBuilders";
import { POSTFIX_MODIFIER_COMMANDS } from "./commandTable";
import { matchDelimiters } from "./matcher";
import {
  absorbTrailingSpace,
  attachDependent,
  BuildContext,
  createAtom,
  createWord,
  emitDegradedAtoms,
} from "./objectFactory";
import { Token, TokenKind, tokenizeMath } from "./tokenizer";
import { BracketObject, LatexObject, MathParseOptions, MathTree, SlotMode } from "./types";

const DELIMITER_TOKEN_KINDS: ReadonlySet<TokenKind> = new Set([
  "left_delim",
  "right_delim",
  "env_begin",
  "env_end",
  "brace_open",
  "brace_close",
  "bracket_open",
  "bracket_close",
  "paren_open",
  "paren_close",
  "delim_open",
  "delim_close",
  "sym_delim",
]);

interface BuildFrame {
  i: number;
  endIdx: number;
  parent: BracketObject | undefined;
  mode: SlotMode;
  out: LatexObject[];
  lastSibling: LatexObject | undefined;
  canAbsorbSpace: boolean;
}

/**
 * Prevents the final root-level object before a closing math delimiter (`$$` / `\]`)
 * from absorbing the closing delimiter's own line break (the last `\r\n` / `\n` / `\r`
 * and any trailing indentation on that closing line), while still absorbing earlier
 * same-line spaces and interior newlines (e.g. `\\` followed by `\n` before `\n$$`).
 */
function resolveTrailingSpaceEnd(tok: Token, protectFinalNewline: boolean): number {
  if (!protectFinalNewline) return tok.to;
  for (let idx = tok.text.length - 1; idx >= 0; idx--) {
    const ch = tok.text[idx];
    if (ch === "\n") {
      return idx > 0 && tok.text[idx - 1] === "\r" ? tok.from + idx - 1 : tok.from + idx;
    }
    if (ch === "\r") {
      return tok.from + idx;
    }
  }
  return tok.to;
}

function pushPendingSlots(stack: BuildFrame[], pending: readonly PendingSlotBuild[]): void {
  for (let p = pending.length - 1; p >= 0; p--) {
    const item = pending[p];
    stack.push({
      i: item.bodyStartIdx,
      endIdx: item.closeIdx,
      parent: item.parent,
      mode: item.slot.mode,
      out: item.slot.children,
      lastSibling: undefined,
      canAbsorbSpace: false,
    });
  }
}

function buildTreeIterative(ctx: BuildContext): LatexObject[] {
  const roots: LatexObject[] = [];
  const stack: BuildFrame[] = [
    {
      i: 0,
      endIdx: ctx.tokens.length,
      parent: undefined,
      mode: "math",
      out: roots,
      lastSibling: undefined,
      canAbsorbSpace: false,
    },
  ];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.i >= frame.endIdx) {
      stack.pop();
      continue;
    }

    const i = frame.i;
    const tok = ctx.tokens[i];
    const textMode = frame.mode === "text";

    if (tok.kind === "whitespace") {
      if (!textMode && frame.canAbsorbSpace && frame.lastSibling) {
        const protectFinalNewline = frame.parent === undefined && i + 1 === frame.endIdx;
        const absorbEnd = resolveTrailingSpaceEnd(tok, protectFinalNewline);
        if (absorbEnd > tok.from) absorbTrailingSpace(frame.lastSibling, absorbEnd);
      }
      frame.i++;
      continue;
    }

    if (tok.kind === "comment") {
      // Comments are non-pairing trivia: never absorbed into preceding objects or across newlines.
      frame.canAbsorbSpace = false;
      frame.i++;
      continue;
    }

    const matchedClose = ctx.matches.get(i);
    if (matchedClose !== undefined && matchedClose < frame.endIdx) {
      const built =
        tok.kind === "env_begin"
          ? createEnvBracketShell(ctx, i, matchedClose, frame.mode, frame.parent)
          : createPairedBracketShell(
              ctx,
              i,
              matchedClose,
              tok.kind === "brace_open" ? "group" : "delim",
              frame.mode,
              frame.parent
            );
      frame.out.push(built.node);
      frame.lastSibling = built.node;
      frame.canAbsorbSpace = true;
      frame.i = matchedClose + 1;
      pushPendingSlots(stack, built.pendingSlots);
      continue;
    }

    if (DELIMITER_TOKEN_KINDS.has(tok.kind)) {
      if (tok.pairKey?.startsWith("sized_")) {
        const word = createWord(ctx, tok.from, tok.to, tok.text, frame.parent);
        frame.out.push(word);
        frame.lastSibling = word;
      } else {
        frame.lastSibling = emitDegradedAtoms(ctx, tok.from, tok.to, frame.out, frame.parent);
      }
      frame.canAbsorbSpace = true;
      frame.i++;
      continue;
    }

    if (!textMode && tok.kind === "script_op") {
      const built = tryCreateScriptShell(ctx, i, frame.endIdx, frame.mode, frame.parent);
      if (built) {
        attachDependent(frame.lastSibling, built.node);
        frame.out.push(built.node);
        frame.lastSibling = built.node;
        frame.canAbsorbSpace = true;
        frame.i = built.nextIdx;
        pushPendingSlots(stack, built.pendingSlots);
        continue;
      }
      const atom = createAtom(ctx, tok.from, tok.to, tok.text, frame.parent);
      frame.out.push(atom);
      frame.lastSibling = atom;
      frame.canAbsorbSpace = true;
      frame.i++;
      continue;
    }

    if (!textMode && tok.kind === "prime") {
      const primeAtom = createAtom(ctx, tok.from, tok.to, tok.text, frame.parent);
      attachDependent(frame.lastSibling, primeAtom);
      frame.out.push(primeAtom);
      frame.lastSibling = primeAtom;
      frame.canAbsorbSpace = true;
      frame.i++;
      continue;
    }

    if (tok.kind === "align_break") {
      const word = createWord(ctx, tok.from, tok.to, tok.text, frame.parent);
      frame.out.push(word);
      frame.lastSibling = word;
      frame.canAbsorbSpace = true;
      frame.i++;
      continue;
    }

    if (tok.kind === "command") {
      if (!textMode && POSTFIX_MODIFIER_COMMANDS.has(tok.text)) {
        const modWord = createWord(ctx, tok.from, tok.to, tok.text, frame.parent);
        attachDependent(frame.lastSibling, modWord);
        frame.out.push(modWord);
        frame.lastSibling = modWord;
        frame.canAbsorbSpace = true;
        frame.i++;
        continue;
      }

      const cmdBuilt = tryCreateCommandBracketShell(ctx, i, frame.endIdx, frame.mode, frame.parent);
      if (cmdBuilt) {
        frame.out.push(cmdBuilt.node);
        frame.lastSibling = cmdBuilt.node;
        frame.canAbsorbSpace = true;
        frame.i = cmdBuilt.nextIdx;
        pushPendingSlots(stack, cmdBuilt.pendingSlots);
        continue;
      }

      const word = createWord(ctx, tok.from, tok.to, tok.text, frame.parent);
      frame.out.push(word);
      frame.lastSibling = word;
      frame.canAbsorbSpace = true;
      frame.i++;
      continue;
    }

    const atom = createAtom(ctx, tok.from, tok.to, tok.text, frame.parent);
    frame.out.push(atom);
    frame.lastSibling = atom;
    frame.canAbsorbSpace = true;
    frame.i++;
  }

  return roots;
}

export function buildMathTree(source: string, options?: MathParseOptions): MathTree {
  const tokens = tokenizeMath(source);
  const { matches, oddBarSpans } = matchDelimiters(tokens, source, options);
  const ctx: BuildContext = {
    source,
    tokens,
    matches,
    allObjects: [],
    nextId: 1,
  };
  const roots = buildTreeIterative(ctx);
  return { source, roots, allObjects: ctx.allObjects, oddBarSpans };
}
