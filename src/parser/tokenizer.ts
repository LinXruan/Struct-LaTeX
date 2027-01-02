import {
  ALIGN_BREAK_RELATIONS,
  COMMAND_DELIMS,
  COMMAND_SIGNATURES,
  CommandSignature,
  SINGLE_CHAR_DELIMS,
  SIZED_DELIM_PREFIXES,
} from "./commandTable";

export type TokenKind =
  | "left_delim"
  | "right_delim"
  | "env_begin"
  | "env_end"
  | "brace_open"
  | "brace_close"
  | "bracket_open"
  | "bracket_close"
  | "paren_open"
  | "paren_close"
  | "delim_open"
  | "delim_close"
  | "sym_delim"
  | "script_op"
  | "prime"
  | "align_break"
  | "command"
  | "whitespace"
  | "comment"
  | "atom";

export interface Token {
  kind: TokenKind;
  from: number;
  to: number;
  text: string;
  envName?: string;
  pairKey?: string;
}

const SINGLE_CHAR_TOKEN_KINDS: ReadonlyMap<string, TokenKind> = new Map([
  ["{", "brace_open"],
  ["}", "brace_close"],
  ["[", "bracket_open"],
  ["]", "bracket_close"],
  ["(", "paren_open"],
  [")", "paren_close"],
  ["_", "script_op"],
  ["^", "script_op"],
  ["'", "prime"],
]);

const ASYMMETRIC_OPEN: ReadonlyMap<string, string> = new Map([
  ["\\{", "escaped_brace"],
  ["⟨", "angle"],
  ["⌊", "floor"],
  ["⌈", "ceil"],
  ["\\langle", "cmd_angle"],
  ["\\lfloor", "cmd_floor"],
  ["\\lceil", "cmd_ceil"],
  ["\\lvert", "cmd_vert"],
  ["\\lVert", "cmd_Vert"],
]);

const ASYMMETRIC_CLOSE: ReadonlyMap<string, string> = new Map([
  ["\\}", "escaped_brace"],
  ["⟩", "angle"],
  ["⌋", "floor"],
  ["⌉", "ceil"],
  ["\\rangle", "cmd_angle"],
  ["\\rfloor", "cmd_floor"],
  ["\\rceil", "cmd_ceil"],
  ["\\rvert", "cmd_vert"],
  ["\\rVert", "cmd_Vert"],
]);

const SYMMETRIC_DELIM: ReadonlyMap<string, string> = new Map([
  ["|", "pipe"],
  ["\\|", "escaped_bar"],
  ["∥", "unicode_norm"],
]);

function isAsciiLetter(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

/**
 * Extracts the trailing unescaped alphabetical LaTeX control word (`\cmd` preceded by an odd
 * number of backslashes) at the end of `text`, or `null` if none exists.
 */
export function extractTrailingControlWord(text: string): string | null {
  let i = text.length - 1;
  if (i < 1 || !isAsciiLetter(text[i])) return null;
  while (i >= 0 && isAsciiLetter(text[i])) i--;
  if (i < 0 || text[i] !== "\\") return null;
  const cmdStart = i;
  let backslashes = 0;
  while (i >= 0 && text[i] === "\\") {
    backslashes++;
    i--;
  }
  return backslashes % 2 === 1 ? text.slice(cmdStart) : null;
}

/**
 * Returns true when `text` ends with an unescaped alphabetical LaTeX control word
 * (`\cmd` preceded by an odd number of backslashes; ignores `\\cmd`, `\{`, `\|`, etc.).
 */
export function endsWithControlWord(text: string): boolean {
  return extractTrailingControlWord(text) !== null;
}

/**
 * Returns true when placing `left` immediately before `right` in LaTeX math mode would
 * lexically merge a trailing alphabetical control word (`\cmd`) with a leading ASCII
 * letter (`[a-zA-Z]`), e.g. `\sum` + `x` -> `\sumx`.
 */
export function wouldMergeControlWord(left: string, right: string): boolean {
  return (
    left.length > 0 &&
    right.length > 0 &&
    isAsciiLetter(right[0]) &&
    endsWithControlWord(left)
  );
}

function isHorizontalSpace(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function skipHspace(src: string, idx: number): number {
  let i = idx;
  while (i < src.length && isHorizontalSpace(src[i])) i++;
  return i;
}

function skipWhitespace(src: string, idx: number): number {
  let i = idx;
  while (i < src.length && isWhitespace(src[i])) i++;
  return i;
}

export function codePointStep(src: string, idx: number): number {
  const code = src.codePointAt(idx);
  return code !== undefined && code > 0xffff ? 2 : 1;
}

function readControlSequence(src: string, start: number): { end: number; text: string } {
  const next = start + 1;
  if (next >= src.length) return { end: next, text: "\\" };
  if (isAsciiLetter(src[next])) {
    let i = next + 1;
    while (i < src.length && isAsciiLetter(src[i])) i++;
    return { end: i, text: src.slice(start, i) };
  }
  if (src[next] === "\r" && src[next + 1] === "\n") {
    return { end: next + 2, text: src.slice(start, next + 2) };
  }
  const step = codePointStep(src, next);
  return { end: next + step, text: src.slice(start, next + step) };
}

const SIZED_NEUTRAL_OPEN_DELIMS = new Set([
  "(",
  "[",
  "\\{",
  "\\langle",
  "\\lfloor",
  "\\lceil",
  "\\lvert",
  "\\lVert",
  "\\ulcorner",
  "\\llcorner",
]);

const SIZED_NEUTRAL_CLOSE_DELIMS = new Set([
  ")",
  "]",
  "\\}",
  "\\rangle",
  "\\rfloor",
  "\\rceil",
  "\\rvert",
  "\\rVert",
  "\\urcorner",
  "\\lrcorner",
]);

const NON_NEGATABLE_COMMANDS = new Set([
  "\\",
  "\\\\",
  "\\not",
  "\\left",
  "\\right",
  "\\middle",
  "\\begin",
  "\\end",
]);

function readFollowingDelim(src: string, cmdEnd: number): { end: number; text: string } | null {
  const delimStart = skipWhitespace(src, cmdEnd);
  if (delimStart >= src.length) return null;

  if (src[delimStart] === "\\") {
    const cs = readControlSequence(src, delimStart);
    return COMMAND_DELIMS.has(cs.text) ? { end: cs.end, text: cs.text } : null;
  }
  if (SINGLE_CHAR_DELIMS.has(src[delimStart])) {
    return { end: delimStart + 1, text: src[delimStart] };
  }
  return null;
}

function tryReadPrefixedDelim(
  src: string,
  cmdStart: number,
  cmdEnd: number,
  cmdText: string
): Token | null {
  if (cmdText === "\\left" || cmdText === "\\right") {
    const delim = readFollowingDelim(src, cmdEnd);
    if (!delim) return null;
    return {
      kind: cmdText === "\\left" ? "left_delim" : "right_delim",
      from: cmdStart,
      to: delim.end,
      text: src.slice(cmdStart, delim.end),
    };
  }

  if (cmdText === "\\middle") {
    const delim = readFollowingDelim(src, cmdEnd);
    if (!delim) return null;
    return {
      kind: "command",
      from: cmdStart,
      to: delim.end,
      text: src.slice(cmdStart, delim.end),
    };
  }

  const sized = SIZED_DELIM_PREFIXES.get(cmdText);
  if (!sized) return null;
  const delim = readFollowingDelim(src, cmdEnd);
  if (!delim) return null;

  const pairKey = `sized_${sized.tier}`;
  const text = src.slice(cmdStart, delim.end);
  if (sized.role === "open" || (sized.role === "neutral" && SIZED_NEUTRAL_OPEN_DELIMS.has(delim.text))) {
    return { kind: "delim_open", from: cmdStart, to: delim.end, text, pairKey };
  }
  if (sized.role === "close" || (sized.role === "neutral" && SIZED_NEUTRAL_CLOSE_DELIMS.has(delim.text))) {
    return { kind: "delim_close", from: cmdStart, to: delim.end, text, pairKey };
  }
  return { kind: "command", from: cmdStart, to: delim.end, text };
}

function tryReadNotCompound(
  src: string,
  cmdStart: number,
  cmdEnd: number,
  cmdText: string
): Token | null {
  if (cmdText !== "\\not") return null;
  const targetStart = skipHspace(src, cmdEnd);
  if (targetStart >= src.length) return null;

  const ch = src[targetStart];
  if (isWhitespace(ch)) return null;

  if (ch === "\\") {
    const nextCs = readControlSequence(src, targetStart);
    if (
      NON_NEGATABLE_COMMANDS.has(nextCs.text) ||
      SIZED_DELIM_PREFIXES.has(nextCs.text) ||
      COMMAND_SIGNATURES.has(nextCs.text) ||
      classifyDelimiter(nextCs.text, targetStart, nextCs.end) !== null
    ) {
      return null;
    }
    return {
      kind: "command",
      from: cmdStart,
      to: nextCs.end,
      text: src.slice(cmdStart, nextCs.end),
    };
  }

  if (
    ch === "&" ||
    SINGLE_CHAR_TOKEN_KINDS.has(ch) ||
    classifyDelimiter(ch, targetStart, targetStart + 1) !== null
  ) {
    return null;
  }

  const step = codePointStep(src, targetStart);
  return {
    kind: "command",
    from: cmdStart,
    to: targetStart + step,
    text: src.slice(cmdStart, targetStart + step),
  };
}

function tryReadEnv(
  src: string,
  cmdStart: number,
  cmdEnd: number,
  cmdText: string
): Token | null {
  if (cmdText !== "\\begin" && cmdText !== "\\end") return null;
  const openPos = skipWhitespace(src, cmdEnd);
  if (openPos >= src.length || src[openPos] !== "{") return null;

  let i = openPos + 1;
  while (i < src.length && /[a-zA-Z0-9*]/.test(src[i])) i++;
  if (i === openPos + 1 || i >= src.length || src[i] !== "}") return null;

  return {
    kind: cmdText === "\\begin" ? "env_begin" : "env_end",
    from: cmdStart,
    to: i + 1,
    text: src.slice(cmdStart, i + 1),
    envName: src.slice(openPos + 1, i),
  };
}

function readAlignBreakOptionalArg(src: string, openPos: number): number {
  for (let i = openPos + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "]") return i + 1;
    if (
      ch === "\r" ||
      ch === "\n" ||
      ch === "[" ||
      ch === "{" ||
      ch === "}" ||
      ch === "&"
    ) {
      return -1;
    }
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === undefined || next === "\\" || next === "[" || next === "]") {
        return -1;
      }
    }
  }
  return -1;
}

function readAlignBreak(src: string, start: number): Token {
  let end = start + 2;
  if (end < src.length && src[end] === "*") {
    end++;
  }

  const afterStar = skipHspace(src, end);
  if (afterStar < src.length && src[afterStar] === "[") {
    const optEnd = readAlignBreakOptionalArg(src, afterStar);
    if (optEnd !== -1) {
      end = optEnd;
    }
  }

  const afterOpt = skipHspace(src, end);
  for (const rel of ALIGN_BREAK_RELATIONS) {
    if (src.startsWith(rel, afterOpt)) {
      const afterRel = skipHspace(src, afterOpt + rel.length);
      if (afterRel < src.length && src[afterRel] === "&") {
        return {
          kind: "align_break",
          from: start,
          to: afterRel + 1,
          text: src.slice(start, afterRel + 1),
        };
      }
    }
  }
  return { kind: "align_break", from: start, to: end, text: src.slice(start, end) };
}

function classifyDelimiter(text: string, from: number, to: number): Token | null {
  const asymOpen = ASYMMETRIC_OPEN.get(text);
  if (asymOpen) return { kind: "delim_open", from, to, text, pairKey: asymOpen };
  const asymClose = ASYMMETRIC_CLOSE.get(text);
  if (asymClose) return { kind: "delim_close", from, to, text, pairKey: asymClose };
  const sym = SYMMETRIC_DELIM.get(text);
  if (sym) return { kind: "sym_delim", from, to, text, pairKey: sym };
  return null;
}

function readBackslashToken(src: string, start: number): Token {
  const cs = readControlSequence(src, start);
  if (cs.text === "\\\\") return readAlignBreak(src, start);
  const prefixed = tryReadPrefixedDelim(src, start, cs.end, cs.text);
  if (prefixed) return prefixed;
  const notCompound = tryReadNotCompound(src, start, cs.end, cs.text);
  if (notCompound) return notCompound;
  const env = tryReadEnv(src, start, cs.end, cs.text);
  if (env) return env;
  const delim = classifyDelimiter(cs.text, start, cs.end);
  if (delim) return delim;
  return { kind: "command", from: start, to: cs.end, text: cs.text };
}

interface NonMathScopeFrame {
  readonly kind: "brace" | "bracket";
  readonly isNonMath: boolean;
  readonly resumeSig?: CommandSignature;
  readonly resumeIdx?: number;
}

/**
 * Lightweight signature-driven tracker that detects when the lexer is inside a `text` or `raw`
 * command slot so `%` remains an ordinary text/raw atom instead of starting a LaTeX line comment.
 */
class NonMathScopeTracker {
  private readonly stack: NonMathScopeFrame[] = [];
  private nonMathDepth = 0;
  private pendingSig: CommandSignature | null = null;
  private pendingIdx = 0;
  private starConsumed = false;

  get inNonMathScope(): boolean {
    return this.nonMathDepth > 0;
  }

  onToken(tok: Token): void {
    if (tok.kind === "whitespace" || tok.kind === "comment") return;

    if (tok.kind === "command") {
      const sig = COMMAND_SIGNATURES.get(tok.text);
      if (sig?.hasNonMathSlot) {
        this.pendingSig = sig;
        this.pendingIdx = 0;
        this.starConsumed = false;
      } else {
        this.pendingSig = null;
      }
      return;
    }

    if (this.pendingSig?.allowStar && !this.starConsumed && tok.kind === "atom" && tok.text === "*") {
      this.starConsumed = true;
      return;
    }

    if (tok.kind === "bracket_open") {
      const param = this.pendingSig?.params[this.pendingIdx];
      if (this.pendingSig && param?.kind === "bracket") {
        const isNonMath = param.mode !== "math";
        const nextIdx = this.pendingIdx + 1;
        const hasMore = nextIdx < this.pendingSig.params.length;
        this.stack.push({
          kind: "bracket",
          isNonMath,
          resumeSig: hasMore ? this.pendingSig : undefined,
          resumeIdx: hasMore ? nextIdx : undefined,
        });
        if (isNonMath) this.nonMathDepth++;
        this.pendingSig = null;
        return;
      }
      this.pendingSig = null;
      return;
    }

    if (tok.kind === "bracket_close") {
      this.pendingSig = null;
      const top = this.stack[this.stack.length - 1];
      if (top?.kind === "bracket") {
        this.stack.pop();
        if (top.isNonMath) this.nonMathDepth--;
        this.pendingSig = top.resumeSig ?? null;
        this.pendingIdx = top.resumeIdx ?? 0;
        this.starConsumed = true;
      }
      return;
    }

    if (tok.kind === "brace_open") {
      while (
        this.pendingSig &&
        this.pendingIdx < this.pendingSig.params.length &&
        this.pendingSig.params[this.pendingIdx].optional &&
        this.pendingSig.params[this.pendingIdx].kind === "bracket"
      ) {
        this.pendingIdx++;
      }
      const param = this.pendingSig?.params[this.pendingIdx];
      if (this.pendingSig && param?.kind === "brace") {
        const isNonMath = param.mode !== "math";
        const nextIdx = this.pendingIdx + 1;
        const hasMore = nextIdx < this.pendingSig.params.length;
        this.stack.push({
          kind: "brace",
          isNonMath,
          resumeSig: hasMore ? this.pendingSig : undefined,
          resumeIdx: hasMore ? nextIdx : undefined,
        });
        if (isNonMath) this.nonMathDepth++;
      } else {
        this.stack.push({ kind: "brace", isNonMath: false });
      }
      this.pendingSig = null;
      return;
    }

    if (tok.kind === "brace_close") {
      this.pendingSig = null;
      while (this.stack.length > 0) {
        const top = this.stack.pop()!;
        if (top.isNonMath) this.nonMathDepth--;
        if (top.kind === "brace") {
          this.pendingSig = top.resumeSig ?? null;
          this.pendingIdx = top.resumeIdx ?? 0;
          this.starConsumed = true;
          break;
        }
      }
      return;
    }

    this.pendingSig = null;
  }
}

export function tokenizeMath(src: string): Token[] {
  const tokens: Token[] = [];
  const scope = new NonMathScopeTracker();
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    if (isWhitespace(ch)) {
      const end = skipWhitespace(src, i);
      const tok: Token = { kind: "whitespace", from: i, to: end, text: src.slice(i, end) };
      tokens.push(tok);
      i = end;
      continue;
    }

    if (ch === "%" && !scope.inNonMathScope) {
      let end = i + 1;
      while (end < src.length && src[end] !== "\n" && src[end] !== "\r") end++;
      tokens.push({ kind: "comment", from: i, to: end, text: src.slice(i, end) });
      i = end;
      continue;
    }

    if (ch === "\\") {
      const tok = readBackslashToken(src, i);
      tokens.push(tok);
      scope.onToken(tok);
      i = tok.to;
      continue;
    }

    const simpleKind = SINGLE_CHAR_TOKEN_KINDS.get(ch);
    if (simpleKind) {
      const tok: Token = { kind: simpleKind, from: i, to: i + 1, text: ch };
      tokens.push(tok);
      scope.onToken(tok);
      i++;
      continue;
    }

    const delim = classifyDelimiter(ch, i, i + 1);
    if (delim) {
      tokens.push(delim);
      scope.onToken(delim);
      i++;
      continue;
    }

    const step = codePointStep(src, i);
    const tok: Token = { kind: "atom", from: i, to: i + step, text: src.slice(i, i + step) };
    tokens.push(tok);
    scope.onToken(tok);
    i += step;
  }

  return tokens;
}

/**
 * Returns true when `source` contains at least one non-whitespace, non-comment math token
 * (so comment-only formulas like `% note` are treated as empty for preview rendering).
 */
export function hasRenderableMathContent(source: string): boolean {
  if (!source.includes("%")) return source.trim().length > 0;
  return tokenizeMath(source).some((t) => t.kind !== "whitespace" && t.kind !== "comment");
}

/**
 * Returns true when `src` ends inside an unclosed `"text"` or `"raw"` command argument slot
 * (such as `\text{...`, `\href{...`, `\label{...`, or `\textcolor[RGB]{...`).
 */
export function isInsideUnclosedNonMathScope(src: string): boolean {
  const scope = new NonMathScopeTracker();
  for (const tok of tokenizeMath(src)) {
    scope.onToken(tok);
  }
  return scope.inNonMathScope;
}
