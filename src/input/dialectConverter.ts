import {
  ALIGN_BREAK_RELATIONS,
  COMMAND_SIGNATURES,
  CommandSignature,
} from "../parser/commandTable";
import { matchDelimiters } from "../parser/matcher";
import { Token, tokenizeMath, wouldMergeControlWord } from "../parser/tokenizer";
import { OutputDialect } from "./types";

const UPPER_BB: Readonly<Record<string, string>> = {
  A: "𝔸", B: "𝔹", C: "ℂ", D: "𝔻", E: "𝔼", F: "𝔽", G: "𝔾",
  H: "ℍ", I: "𝕀", J: "𝕁", K: "𝕂", L: "𝕃", M: "𝕄", N: "ℕ",
  O: "𝕆", P: "ℙ", Q: "ℚ", R: "ℝ", S: "𝕊", T: "𝕋", U: "𝕌",
  V: "𝕍", W: "𝕎", X: "𝕏", Y: "𝕐", Z: "ℤ",
};

const LOWER_BB: Readonly<Record<string, string>> = {
  a: "𝕒", b: "𝕓", c: "𝕔", d: "𝕕", e: "𝕖", f: "𝕗", g: "𝕘",
  h: "𝕙", i: "𝕚", j: "𝕛", k: "𝕜", l: "𝕝", m: "𝕞", n: "𝕟",
  o: "𝕠", p: "𝕡", q: "𝕢", r: "𝕣", s: "𝕤", t: "𝕥", u: "𝕦",
  v: "𝕧", w: "𝕨", x: "𝕩", y: "𝕪", z: "𝕫",
};

const UNICODE_TO_BB_CHAR: ReadonlyMap<string, string> = new Map([
  ...Object.entries(UPPER_BB).map(([k, v]) => [v, k] as const),
  ...Object.entries(LOWER_BB).map(([k, v]) => [v, k] as const),
]);

const LATEX_CMD_TO_UNICODE: ReadonlyMap<string, string> = new Map([
  // Greek letters
  ["\\alpha", "α"], ["\\beta", "β"], ["\\gamma", "γ"], ["\\Gamma", "Γ"],
  ["\\delta", "δ"], ["\\Delta", "Δ"], ["\\varepsilon", "ε"], ["\\epsilon", "ϵ"],
  ["\\zeta", "ζ"], ["\\eta", "η"], ["\\theta", "θ"], ["\\Theta", "Θ"],
  ["\\iota", "ι"], ["\\kappa", "κ"], ["\\lambda", "λ"], ["\\Lambda", "Λ"],
  ["\\mu", "μ"], ["\\nu", "ν"], ["\\xi", "ξ"], ["\\Xi", "Ξ"],
  ["\\pi", "π"], ["\\Pi", "Π"], ["\\rho", "ρ"], ["\\sigma", "σ"],
  ["\\Sigma", "Σ"], ["\\varsigma", "ς"], ["\\tau", "τ"], ["\\upsilon", "υ"],
  ["\\Upsilon", "Υ"], ["\\varphi", "φ"], ["\\Phi", "Φ"], ["\\phi", "ϕ"],
  ["\\chi", "χ"], ["\\psi", "ψ"], ["\\Psi", "Ψ"], ["\\omega", "ω"], ["\\Omega", "Ω"],
  // Big ops & calculus (intentionally excludes \sum / \prod / \bigcup / \bigcap for crisp MathJax sizing & display limits)
  ["\\int", "∫"], ["\\iint", "∬"],
  ["\\iiint", "∭"], ["\\oint", "∮"], ["\\partial", "∂"], ["\\nabla", "∇"],
  ["\\infty", "∞"], ["\\emptyset", "∅"], ["\\varnothing", "∅"], ["\\aleph", "ℵ"],
  // Operators, relations, sets, logic, dots, arrows
  ["\\cap", "∩"], ["\\cup", "∪"], ["\\cdot", "·"], ["\\pm", "±"], ["\\mp", "∓"],
  ["\\times", "×"], ["\\div", "÷"], ["\\circ", "∘"], ["\\oplus", "⊕"], ["\\otimes", "⊗"],
  ["\\angle", "∠"], ["\\land", "∧"], ["\\lor", "∨"],
  ["\\therefore", "∴"], ["\\because", "∵"], ["\\sim", "∼"], ["\\nsim", "≁"],
  ["\\cong", "≅"], ["\\simeq", "≃"], ["\\approx", "≈"], ["\\ne", "≠"], ["\\neq", "≠"],
  ["\\equiv", "≡"], ["\\triangleq", "≜"], ["\\le", "≤"], ["\\leq", "≤"],
  ["\\ge", "≥"], ["\\geq", "≥"], ["\\subseteq", "⊆"], ["\\supseteq", "⊇"],
  ["\\nsubseteq", "⊈"], ["\\nsupseteq", "⊉"], ["\\perp", "⊥"], ["\\top", "⊤"],
  ["\\in", "∈"], ["\\notin", "∉"], ["\\ni", "∋"], ["\\forall", "∀"],
  ["\\exists", "∃"], ["\\nexists", "∄"], ["\\vdots", "⋮"], ["\\cdots", "⋯"],
  ["\\ddots", "⋱"], ["\\leftarrow", "←"], ["\\to", "→"], ["\\rightarrow", "→"],
  ["\\uparrow", "↑"], ["\\downarrow", "↓"], ["\\leftrightarrow", "↔"],
  ["\\Rightarrow", "⇒"], ["\\implies", "⇒"], ["\\Leftarrow", "⇐"],
  ["\\Leftrightarrow", "⇔"], ["\\iff", "⇔"], ["\\mapsto", "↦"],
  // Standalone delimiters (never applied inside \left / \right tokens; intentionally excludes \| / \Vert / \parallel because MathJax renders Unicode ∥ abnormally short)
  ["\\langle", "⟨"], ["\\rangle", "⟩"], ["\\lfloor", "⌊"], ["\\rfloor", "⌋"],
  ["\\lceil", "⌈"], ["\\rceil", "⌉"],
]);

const UNICODE_TO_LATEX_CMD: ReadonlyMap<string, string> = new Map([
  // Greek letters
  ["α", "\\alpha"], ["β", "\\beta"], ["γ", "\\gamma"], ["Γ", "\\Gamma"],
  ["δ", "\\delta"], ["Δ", "\\Delta"], ["ε", "\\varepsilon"], ["ϵ", "\\epsilon"],
  ["ζ", "\\zeta"], ["η", "\\eta"], ["θ", "\\theta"], ["Θ", "\\Theta"],
  ["ι", "\\iota"], ["κ", "\\kappa"], ["λ", "\\lambda"], ["Λ", "\\Lambda"],
  ["μ", "\\mu"], ["ν", "\\nu"], ["ξ", "\\xi"], ["Ξ", "\\Xi"],
  ["π", "\\pi"], ["Π", "\\Pi"], ["ρ", "\\rho"], ["σ", "\\sigma"],
  ["Σ", "\\Sigma"], ["ς", "\\varsigma"], ["τ", "\\tau"], ["υ", "\\upsilon"],
  ["Υ", "\\Upsilon"], ["φ", "\\varphi"], ["Φ", "\\Phi"], ["ϕ", "\\phi"],
  ["χ", "\\chi"], ["ψ", "\\psi"], ["Ψ", "\\Psi"], ["ω", "\\omega"], ["Ω", "\\Omega"],
  // Big ops & calculus
  ["∑", "\\sum"], ["∏", "\\prod"], ["∫", "\\int"], ["∬", "\\iint"],
  ["∭", "\\iiint"], ["∮", "\\oint"], ["∂", "\\partial"], ["∇", "\\nabla"],
  ["∞", "\\infty"], ["∅", "\\emptyset"], ["ℵ", "\\aleph"],
  // Operators, relations, sets, logic, dots, arrows
  ["∩", "\\cap"], ["∪", "\\cup"], ["·", "\\cdot"], ["±", "\\pm"], ["∓", "\\mp"],
  ["×", "\\times"], ["÷", "\\div"], ["∘", "\\circ"], ["⊕", "\\oplus"], ["⊗", "\\otimes"],
  ["∠", "\\angle"], ["∥", "\\|"], ["∧", "\\land"], ["∨", "\\lor"],
  ["∴", "\\therefore"], ["∵", "\\because"], ["∼", "\\sim"], ["≁", "\\nsim"],
  ["≅", "\\cong"], ["≃", "\\simeq"], ["≈", "\\approx"], ["≠", "\\ne"],
  ["≡", "\\equiv"], ["≜", "\\triangleq"], ["≤", "\\le"], ["≥", "\\ge"],
  ["⊆", "\\subseteq"], ["⊇", "\\supseteq"], ["⊈", "\\nsubseteq"], ["⊉", "\\nsupseteq"],
  ["⊥", "\\perp"], ["⊤", "\\top"], ["∈", "\\in"], ["∉", "\\notin"],
  ["∋", "\\ni"], ["∀", "\\forall"], ["∃", "\\exists"], ["∄", "\\nexists"],
  ["⋮", "\\vdots"], ["⋯", "\\cdots"], ["⋱", "\\ddots"],
  ["←", "\\leftarrow"], ["→", "\\to"], ["↑", "\\uparrow"], ["↓", "\\downarrow"],
  ["↔", "\\leftrightarrow"], ["⇒", "\\Rightarrow"], ["⇐", "\\Leftarrow"],
  ["⇔", "\\Leftrightarrow"], ["↦", "\\mapsto"],
  // Standalone delimiters
  ["⟨", "\\langle"], ["⟩", "\\rangle"], ["⌊", "\\lfloor"], ["⌋", "\\rfloor"],
  ["⌈", "\\lceil"], ["⌉", "\\rceil"],
]);

const ALIGN_REL_TO_UNICODE: Readonly<Record<string, string>> = {
  "\\Leftrightarrow": "⇔",
  "\\Rightarrow": "⇒",
  "\\Leftarrow": "⇐",
  "\\approx": "≈",
};

const ALIGN_REL_TO_LATEX: Readonly<Record<string, string>> = {
  "⇔": "\\Leftrightarrow",
  "⇒": "\\Rightarrow",
  "⇐": "\\Leftarrow",
  "≈": "\\approx",
};

function convertAlignBreak(text: string, dialect: "latex" | "unicode"): string {
  const table = dialect === "unicode" ? ALIGN_REL_TO_UNICODE : ALIGN_REL_TO_LATEX;
  for (const rel of ALIGN_BREAK_RELATIONS) {
    const mapped = table[rel];
    if (mapped && text.includes(rel)) {
      return text.replace(rel, mapped);
    }
  }
  return text;
}

interface EmittedChunk {
  from: number;
  to: number;
  text: string;
}

/**
 * Raw Unicode big operators whose MathJax TeX parsing differs from their LaTeX macros
 * (`<msubsup>` side scripts vs `<munderover>` display limits); preserved verbatim during
 * rendering so WYSIWYG / preview widgets match Obsidian's native MathJax output.
 */
const RAW_LIMIT_BIG_OPS: ReadonlySet<string> = new Set(["∑", "∏"]);

function markNonMathSlots(
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  cmdIdx: number,
  sig: CommandSignature,
  protectedTokens: Uint8Array
): void {
  let cursor = cmdIdx + 1;
  for (const param of sig.params) {
    let peek = cursor;
    while (peek < tokens.length && tokens[peek].kind === "whitespace") peek++;
    if (peek >= tokens.length) break;

    const expectedOpen = param.kind === "brace" ? "brace_open" : "bracket_open";
    const expectedClose = param.kind === "brace" ? "brace_close" : "bracket_close";

    if (tokens[peek].kind !== expectedOpen) {
      if (param.optional) continue;
      break;
    }

    const closeIdx = matches.get(peek);
    if (closeIdx !== undefined && tokens[closeIdx].kind === expectedClose) {
      if (param.mode !== "math") {
        protectedTokens.fill(1, peek, closeIdx + 1);
      }
      cursor = closeIdx + 1;
      continue;
    }

    if (param.optional) continue;
    if (param.mode !== "math") {
      protectedTokens.fill(1, peek, tokens.length);
    }
    break;
  }
}

function buildConvertedChunks(
  source: string,
  dialect: "latex" | "unicode",
  preserveRawBigOps = false
): EmittedChunk[] {
  const tokens = tokenizeMath(source);
  const chunks: EmittedChunk[] = [];
  let matches: ReadonlyMap<number, number> | null = null;
  let protectedTokens: Uint8Array | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    if (protectedTokens?.[i]) {
      chunks.push({ from: tok.from, to: tok.to, text: tok.text });
      continue;
    }

    if (tok.kind === "command") {
      const sig = COMMAND_SIGNATURES.get(tok.text);
      if (sig?.hasNonMathSlot) {
        if (!matches || !protectedTokens) {
          matches = matchDelimiters(tokens, source, { parseAmbiguousBars: false }).matches;
          protectedTokens = new Uint8Array(tokens.length);
        }
        markNonMathSlots(tokens, matches, i, sig, protectedTokens);
        chunks.push({ from: tok.from, to: tok.to, text: tok.text });
        continue;
      }
    }

    // Never touch \left/\right delimiters or \begin/\end environment headers
    if (
      tok.kind === "left_delim" ||
      tok.kind === "right_delim" ||
      tok.kind === "env_begin" ||
      tok.kind === "env_end"
    ) {
      chunks.push({ from: tok.from, to: tok.to, text: tok.text });
      continue;
    }

    // Fold \mathbb{X} -> blackboard-bold Unicode in unicode mode
    if (
      dialect === "unicode" &&
      tok.kind === "command" &&
      tok.text === "\\mathbb" &&
      i + 3 < tokens.length &&
      tokens[i + 1].kind === "brace_open" &&
      tokens[i + 2].kind === "atom" &&
      tokens[i + 3].kind === "brace_close"
    ) {
      const letter = tokens[i + 2].text;
      const bb = UPPER_BB[letter] ?? LOWER_BB[letter];
      if (bb) {
        chunks.push({ from: tok.from, to: tokens[i + 3].to, text: bb });
        i += 3;
        continue;
      }
    }

    if (tok.kind === "align_break") {
      chunks.push({ from: tok.from, to: tok.to, text: convertAlignBreak(tok.text, dialect) });
      continue;
    }

    if (dialect === "unicode") {
      if (tok.kind === "command" || tok.kind === "delim_open" || tok.kind === "delim_close" || tok.kind === "sym_delim") {
        const mapped = LATEX_CMD_TO_UNICODE.get(tok.text);
        if (mapped) {
          // Consume a single redundant space separating a letter-named command from a letter atom
          const next = tokens[i + 1];
          const afterNext = tokens[i + 2];
          if (
            /^\\[a-zA-Z]+$/.test(tok.text) &&
            next?.kind === "whitespace" &&
            next.text === " " &&
            afterNext &&
            /^[a-zA-Z]/.test(afterNext.text)
          ) {
            chunks.push({ from: tok.from, to: next.to, text: mapped });
            i++;
            continue;
          }
          chunks.push({ from: tok.from, to: tok.to, text: mapped });
          continue;
        }
      }
      chunks.push({ from: tok.from, to: tok.to, text: tok.text });
      continue;
    }

    // dialect === "latex"
    if (tok.kind === "atom") {
      const bbLetter = UNICODE_TO_BB_CHAR.get(tok.text);
      if (bbLetter) {
        chunks.push({ from: tok.from, to: tok.to, text: `\\mathbb{${bbLetter}}` });
        continue;
      }
    }

    if (tok.kind === "atom" || tok.kind === "delim_open" || tok.kind === "delim_close" || tok.kind === "sym_delim") {
      if (preserveRawBigOps && RAW_LIMIT_BIG_OPS.has(tok.text)) {
        chunks.push({ from: tok.from, to: tok.to, text: tok.text });
        continue;
      }
      const cmd = UNICODE_TO_LATEX_CMD.get(tok.text);
      if (cmd) {
        const nextChar = source[tok.to];
        const emitted = nextChar !== undefined && wouldMergeControlWord(cmd, nextChar) ? `${cmd} ` : cmd;
        chunks.push({ from: tok.from, to: tok.to, text: emitted });
        continue;
      }
    }

    chunks.push({ from: tok.from, to: tok.to, text: tok.text });
  }

  return chunks;
}

function mapOffsetThroughChunks(
  source: string,
  chunks: readonly EmittedChunk[],
  offset: number
): number {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let outLen = 0;
  for (const chunk of chunks) {
    if (clamped <= chunk.from) return outLen;
    const origSlice = source.slice(chunk.from, chunk.to);
    if (clamped <= chunk.to && chunk.text === origSlice) {
      return outLen + (clamped - chunk.from);
    }
    outLen += chunk.text.length;
    if (clamped <= chunk.to) return outLen;
  }
  return outLen;
}

function dedupeMappedOffsets(
  initial: number,
  offsets: readonly number[] | undefined,
  map: (offset: number) => number
): number[] | undefined {
  if (!offsets || offsets.length === 0) return undefined;
  const out: number[] = [];
  let prev = initial;
  for (const offset of offsets) {
    const mapped = map(offset);
    if (mapped !== prev) {
      out.push(mapped);
      prev = mapped;
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Converts a math output snippet between `latex`, `unicode`, and `raw` at the token level,
 * accurately remapping `cursorOffset` and any follow-up `nextCursorOffsets` across UTF-16 length changes.
 */
export function convertOutputDialectWithOffsets(
  insert: string,
  cursorOffset: number,
  nextCursorOffsets: readonly number[] | undefined,
  dialect: OutputDialect
): { insert: string; cursorOffset: number; nextCursorOffsets?: number[] } {
  const clampedCursor = Math.max(0, Math.min(cursorOffset, insert.length));
  if (dialect === "raw" || insert.length === 0) {
    const mappedNext = dedupeMappedOffsets(clampedCursor, nextCursorOffsets, (pos) =>
      Math.max(0, Math.min(pos, insert.length))
    );
    return mappedNext
      ? { insert, cursorOffset: clampedCursor, nextCursorOffsets: mappedNext }
      : { insert, cursorOffset: clampedCursor };
  }

  const chunks = buildConvertedChunks(insert, dialect);
  let out = "";
  for (const chunk of chunks) out += chunk.text;

  const mappedCursor = mapOffsetThroughChunks(insert, chunks, clampedCursor);
  const mappedNext = dedupeMappedOffsets(mappedCursor, nextCursorOffsets, (offset) =>
    mapOffsetThroughChunks(insert, chunks, offset)
  );
  return mappedNext
    ? { insert: out, cursorOffset: mappedCursor, nextCursorOffsets: mappedNext }
    : { insert: out, cursorOffset: mappedCursor };
}

/**
 * Converts a math output snippet between `latex`, `unicode`, and `raw` at the token level,
 * accurately remapping `cursorOffset` across UTF-16 length changes (including surrogate pairs).
 */
export function convertOutputDialect(
  insert: string,
  cursorOffset: number,
  dialect: OutputDialect
): { insert: string; cursorOffset: number } {
  const converted = convertOutputDialectWithOffsets(insert, cursorOffset, undefined, dialect);
  return { insert: converted.insert, cursorOffset: converted.cursorOffset };
}

/**
 * Converts a single math token text (Unicode symbol, blackboard-bold char, or align-break relation)
 * into MathJax-compatible LaTeX. Returns the original text unchanged if no mapping applies.
 */
export function convertTokenTextToLatex(text: string): string {
  const bb = UNICODE_TO_BB_CHAR.get(text);
  if (bb) return `\\mathbb{${bb}}`;
  const cmd = UNICODE_TO_LATEX_CMD.get(text);
  if (cmd) return cmd;
  if (text.startsWith("\\not") && text.length > 4) {
    const rest = text.slice(4).trimStart();
    if (rest.length > 0) {
      const converted = convertTokenTextToLatex(rest);
      if (converted !== rest) return `\\not${converted}`;
    }
  }
  return convertAlignBreak(text, "latex");
}

/**
 * Converts a single math token text for MathJax rendering while preserving raw Unicode
 * limit big-operators (`∑`, `∏`) so visual editing matches Obsidian's native rendering.
 */
export function convertTokenForMathJaxRender(text: string): string {
  if (RAW_LIMIT_BIG_OPS.has(text)) return text;
  return convertTokenTextToLatex(text);
}

/**
 * Normalizes a math source snippet for MathJax rendering while preserving raw Unicode
 * limit big-operators (`∑`, `∏`) so passive/inline previews match Obsidian's native output.
 */
export function convertSourceForMathJaxRender(source: string): string {
  if (source.length === 0) return source;
  return buildConvertedChunks(source, "latex", true)
    .map((chunk) => chunk.text)
    .join("");
}
