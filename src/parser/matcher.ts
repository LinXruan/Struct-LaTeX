import { COMMAND_SIGNATURES } from "./commandTable";
import { matchCommandSignatureSlots, resolveEnvHeaderEndIdx } from "./objectFactory";
import { Token } from "./tokenizer";
import { MathParseOptions, TextSpan } from "./types";

interface WeakEntry {
  openIdx: number;
  key: string;
}

interface StrongFrame {
  openIdx: number;
  key: string;
  weakStack: WeakEntry[];
  weakCounts: Map<string, number>;
}

export interface DelimiterMatchResult {
  matches: Map<number, number>;
  oddBarSpans: TextSpan[];
}

const AMBIGUOUS_BAR_KEYS = new Set(["pipe", "unicode_norm"]);

function incrementCount(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function decrementCount(counts: Map<string, number>, key: string): void {
  const next = (counts.get(key) ?? 0) - 1;
  if (next <= 0) counts.delete(key);
  else counts.set(key, next);
}

function resolvePass2AmbiguousBars(
  tokens: readonly Token[],
  source: string,
  matches: Map<number, number>
): TextSpan[] {
  const oddBarSpans: TextSpan[] = [];

  const applyEvenOrRecordOdd = (indices: readonly number[]): void => {
    if (indices.length === 0) return;
    if (indices.length % 2 === 1) {
      for (const idx of indices) {
        oddBarSpans.push({ from: tokens[idx].from, to: tokens[idx].to });
      }
      return;
    }
    for (let k = 0; k < indices.length; k += 2) {
      matches.set(indices[k], indices[k + 1]);
    }
  };

  const workStack: Array<{ startIdx: number; endIdx: number }> = [
    { startIdx: 0, endIdx: tokens.length },
  ];

  while (workStack.length > 0) {
    const { startIdx, endIdx } = workStack.pop()!;
    const pipeIndices: number[] = [];
    const normIndices: number[] = [];
    let i = startIdx;

    while (i < endIdx) {
      const tok = tokens[i];
      const matchedClose = matches.get(i);

      if (matchedClose !== undefined && matchedClose < endIdx) {
        const innerStart =
          tok.kind === "env_begin"
            ? resolveEnvHeaderEndIdx(source, tokens, matches, i, matchedClose)
            : i + 1;
        workStack.push({ startIdx: innerStart, endIdx: matchedClose });
        i = matchedClose + 1;
        continue;
      }

      if (tok.kind === "env_begin") {
        // Even for an unclosed env like `\begin{array}{c|c}...`, skip its header `{c|c}`
        i = resolveEnvHeaderEndIdx(source, tokens, matches, i, endIdx);
        continue;
      }

      if (tok.kind === "command") {
        const sig = COMMAND_SIGNATURES.get(tok.text);
        if (sig?.hasNonMathSlot) {
          const matched = matchCommandSignatureSlots(tokens, matches, i, endIdx, sig, false);
          if (matched) {
            for (const slot of matched.slots) {
              if (slot.mode === "math") {
                workStack.push({ startIdx: slot.openIdx + 1, endIdx: slot.closeIdx });
              }
            }
            i = matched.nextIdx;
            continue;
          }
        }
      }

      if (tok.kind === "sym_delim") {
        if (tok.pairKey === "pipe") pipeIndices.push(i);
        else if (tok.pairKey === "unicode_norm") normIndices.push(i);
      }

      i++;
    }

    applyEvenOrRecordOdd(pipeIndices);
    applyEvenOrRecordOdd(normIndices);
  }

  oddBarSpans.sort((a, b) => a.from - b.from);
  return oddBarSpans;
}

/**
 * Computes matching delimiter pairs (`openTokenIndex -> closeTokenIndex`) in guaranteed O(N).
 * - Strong scopes (`\begin...\end`, `\left...\right`, `{...}`) isolate weak delimiters.
 * - Per-scope open-key count maps make unmatched closers O(1) skips (no quadratic stack rescan).
 * - Mixed `(...)` / `[...]` / `[...)` / `(...]` are allowed within the same strong scope.
 * - When `parseAmbiguousBars` is enabled, Pass 2 evaluates `|` and `∥` per closed bracket level
 *   using an explicit work stack (zero recursion).
 */
export function matchDelimiters(
  tokens: readonly Token[],
  source: string,
  options?: MathParseOptions
): DelimiterMatchResult {
  const parseAmbiguousBars = options?.parseAmbiguousBars ?? true;
  const matches = new Map<number, number>();
  const strongCounts = new Map<string, number>();
  const strongStack: StrongFrame[] = [
    { openIdx: -1, key: "root", weakStack: [], weakCounts: new Map() },
  ];

  const topFrame = (): StrongFrame => strongStack[strongStack.length - 1];

  const pushStrong = (openIdx: number, key: string): void => {
    strongStack.push({ openIdx, key, weakStack: [], weakCounts: new Map() });
    incrementCount(strongCounts, key);
  };

  const closeStrong = (closeIdx: number, key: string): void => {
    if ((strongCounts.get(key) ?? 0) === 0) return;
    while (strongStack.length > 1) {
      const frame = strongStack.pop()!;
      decrementCount(strongCounts, frame.key);
      if (frame.key === key) {
        matches.set(frame.openIdx, closeIdx);
        return;
      }
    }
  };

  const pushWeak = (openIdx: number, key: string): void => {
    const frame = topFrame();
    frame.weakStack.push({ openIdx, key });
    incrementCount(frame.weakCounts, key);
  };

  const closeWeak = (closeIdx: number, key: string): boolean => {
    const frame = topFrame();
    if ((frame.weakCounts.get(key) ?? 0) === 0) return false;
    while (frame.weakStack.length > 0) {
      const entry = frame.weakStack.pop()!;
      decrementCount(frame.weakCounts, entry.key);
      if (entry.key === key) {
        matches.set(entry.openIdx, closeIdx);
        return true;
      }
    }
    return false;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    switch (tok.kind) {
      case "env_begin":
        pushStrong(i, `env:${tok.envName ?? ""}`);
        break;
      case "env_end":
        closeStrong(i, `env:${tok.envName ?? ""}`);
        break;
      case "left_delim":
        pushStrong(i, "left");
        break;
      case "right_delim":
        closeStrong(i, "left");
        break;
      case "brace_open":
        pushStrong(i, "brace");
        break;
      case "brace_close":
        closeStrong(i, "brace");
        break;
      case "paren_open":
      case "bracket_open":
        pushWeak(i, "paren_bracket");
        break;
      case "paren_close":
      case "bracket_close":
        closeWeak(i, "paren_bracket");
        break;
      case "delim_open":
        pushWeak(i, `delim:${tok.pairKey ?? ""}`);
        break;
      case "delim_close":
        closeWeak(i, `delim:${tok.pairKey ?? ""}`);
        break;
      case "sym_delim": {
        const deferToPass2 = parseAmbiguousBars && AMBIGUOUS_BAR_KEYS.has(tok.pairKey ?? "");
        const disabledPipe = !parseAmbiguousBars && tok.pairKey === "pipe";
        const key = `sym:${tok.pairKey ?? ""}`;
        if (!deferToPass2 && !disabledPipe && !closeWeak(i, key)) {
          pushWeak(i, key);
        }
        break;
      }
      default:
        break;
    }
  }

  const oddBarSpans = parseAmbiguousBars ? resolvePass2AmbiguousBars(tokens, source, matches) : [];
  return { matches, oddBarSpans };
}
