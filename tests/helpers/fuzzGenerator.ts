/**
 * Deterministic PRNG and extreme/malformed LaTeX formula generator for fuzzing
 * parser and visual layers without Obsidian/DOM dependencies.
 */

export interface Rng {
  next(): number;
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(prob: number): boolean;
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min: number, max: number): number {
      return min + Math.floor(next() * (max - min + 1));
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)];
    },
    chance(prob: number): boolean {
      return next() < prob;
    },
  };
}

const ATOMS = [
  "x",
  "y",
  "z",
  "0",
  "1",
  "2",
  "+",
  "-",
  "=",
  ",",
  ";",
  ".",
  "'",
  "''",
  "&",
  "α",
  "∑",
  "∫",
  "∥",
];

const COMMANDS = [
  "\\alpha",
  "\\beta",
  "\\sin",
  "\\cos",
  "\\sum",
  "\\int",
  "\\prod",
  "\\lim",
  "\\limits",
  "\\nolimits",
  "\\displaystyle",
  "\\middle|",
  "\\hline",
  "\\\\",
  "\\\\[4pt]",
  "\\,",
  "\\;",
  "\\!",
  "\\|",
  "\\{",
  "\\}",
  "\\bigl(",
  "\\bigr)",
  "\\left",
  "\\right",
  "\\frac",
  "\\unknowncmd",
  "\\",
];

const DANGEROUS_CHARS = ["{", "}", "\\", "_", "^", "&", "%", "#", "$", "~", "|", "(", ")", "[", "]"];

const SPACES = [" ", "  ", "\n", "\n  ", "\r\n", "\t"];

const ENV_NAMES = ["aligned", "pmatrix", "bmatrix", "cases", "array"];

const TEXT_SNIPPETS = ["", " ", "a b", "hello  world", "中文 测试", "a+b", "\\alpha"];

const DELIM_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["(", ")"],
  ["[", "]"],
  ["|", "|"],
  ["\\|", "\\|"],
  ["∥", "∥"],
  ["\\{", "\\}"],
  ["\\left(", "\\right)"],
  ["\\left|", "\\right|"],
  ["\\left\\|", "\\right\\|"],
  ["\\left[", "\\right)"],
  ["\\left.", "\\right|"],
  ["\\bigl(", "\\bigr)"],
];

function genFragment(rng: Rng, depth: number): string {
  if (depth >= 3) {
    return rng.chance(0.5) ? rng.pick(ATOMS) : rng.pick(COMMANDS);
  }

  const roll = rng.int(0, 11);
  switch (roll) {
    case 0:
      return rng.pick(ATOMS);
    case 1:
      return rng.pick(COMMANDS);
    case 2: {
      const [open, close] = rng.pick(DELIM_PAIRS);
      return `${open}${genSequence(rng, depth + 1, 0, 3)}${close}`;
    }
    case 3:
      return `{${genSequence(rng, depth + 1, 0, 3)}}`;
    case 4: {
      const cmd = rng.pick(["\\frac", "\\dfrac", "\\binom", "\\overset", "\\underset"]);
      return `${cmd}{${genSequence(rng, depth + 1, 0, 2)}}{${genSequence(rng, depth + 1, 0, 2)}}`;
    }
    case 5: {
      const hasOpt = rng.chance(0.45);
      const opt = hasOpt ? `[${genSequence(rng, depth + 1, 0, 2)}]` : "";
      return `\\sqrt${opt}{${genSequence(rng, depth + 1, 0, 2)}}`;
    }
    case 6: {
      const op = rng.chance(0.5) ? "_" : "^";
      if (rng.chance(0.5)) {
        return `${op}{${genSequence(rng, depth + 1, 0, 2)}}`;
      }
      const bare = rng.pick(["1", "n", "\\alpha", "\\", "{", "&", "x", " "]);
      return `${op}${bare}`;
    }
    case 7:
      return `\\text{${rng.pick(TEXT_SNIPPETS)}}`;
    case 8: {
      const color = rng.pick(["red", "#ff00aa", ""]);
      return rng.chance(0.5)
        ? `\\textcolor{${color}}{${genSequence(rng, depth + 1, 0, 2)}}`
        : `\\color{${color}}${genSequence(rng, depth + 1, 0, 2)}`;
    }
    case 9: {
      const env = rng.pick(ENV_NAMES);
      const colSpec = env === "array" ? "{cc}" : "";
      const c1 = genSequence(rng, depth + 1, 0, 2);
      const c2 = genSequence(rng, depth + 1, 0, 2);
      const c3 = genSequence(rng, depth + 1, 0, 2);
      return `\\begin{${env}}${colSpec}${c1} & ${c2} \\\\ ${c3}\\end{${env}}`;
    }
    case 10:
      return `${rng.pick(["\\sum", "\\int", "f", "x"])}${rng.pick(["\\limits", "'", "''", ""])}_${rng.pick(["i=1", "{n}", "0"])}^${rng.pick(["\\infty", "{2}", "n"])}`;
    default:
      return rng.pick(DANGEROUS_CHARS);
  }
}

function genSequence(rng: Rng, depth: number, minLen: number, maxLen: number): string {
  const count = rng.int(minLen, maxLen);
  let out = "";
  for (let i = 0; i < count; i++) {
    if (i > 0 && rng.chance(0.35)) {
      out += rng.pick(SPACES);
    }
    out += genFragment(rng, depth);
  }
  return out;
}

function mutateFormula(rng: Rng, src: string): string {
  let out = src;
  const ops = rng.int(1, 3);
  for (let i = 0; i < ops; i++) {
    const mode = rng.int(0, 4);
    if (mode === 0 && out.length > 0) {
      // Truncate at random offset to create unclosed constructs
      out = out.slice(0, rng.int(0, out.length));
    } else if (mode === 1 && out.length > 0) {
      // Delete a random slice
      const a = rng.int(0, out.length);
      const b = rng.int(a, Math.min(out.length, a + 6));
      out = out.slice(0, a) + out.slice(b);
    } else if (mode === 2) {
      // Insert a dangerous bare token or space
      const pos = rng.int(0, out.length);
      const ins = rng.chance(0.6) ? rng.pick(DANGEROUS_CHARS) : rng.pick(SPACES);
      out = out.slice(0, pos) + ins + out.slice(pos);
    } else if (mode === 3) {
      // Wrap with leading/trailing whitespace or newlines
      out = `${rng.pick(SPACES)}${out}${rng.pick(SPACES)}`;
    } else {
      // Inject an unmatched begin/end or left/right
      const pos = rng.int(0, out.length);
      const junk = rng.pick(["\\begin{aligned}", "\\end{pmatrix}", "\\left(", "\\right]", "\\frac{", "\\sqrt["]);
      out = out.slice(0, pos) + junk + out.slice(pos);
    }
  }
  return out;
}

/** Curated extreme edge cases always included ahead of random fuzz samples. */
export const EXTREME_EDGE_CORPUS: readonly string[] = [
  "",
  " ",
  "\n",
  "\n  \n",
  "\\",
  "{",
  "}",
  "_",
  "^",
  "&",
  "|",
  "||",
  "|||",
  "\\|",
  "\\|\\|",
  "∥",
  "∥∥",
  "\\frac",
  "\\frac{",
  "\\frac{a}{",
  "\\frac{}{}",
  "\\sqrt[",
  "\\sqrt[]{x}",
  "\\left(",
  "\\right)",
  "\\left(\\right]",
  "\\left.\\right|",
  "\\left( \\frac{a}{b} \\middle| c \\right)",
  "\\begin{aligned}",
  "\\end{aligned}",
  "\\begin{pmatrix} & \\\\ \\end{pmatrix}",
  "\\begin{array}{cc} a & b \\\\ \\hline \\end{array}",
  "\\text{}",
  "\\text{   }",
  "\\text{a  b 中文}",
  "\\textcolor{}{}",
  "\\textcolor{red}{x+y}",
  "\\color{blue} x",
  "x_1^2",
  "x_\\alpha^\\beta",
  "x_\\",
  "x_{a}^{b}'",
  "f'''(x)",
  "\\sum\\limits_{i=1}^{n} x_i",
  "\\over",
  "a \\choose b",
  "\\def\\x{1} x",
  "\\text{50\\% 与 \\$5}",
  "\\text{\\color{red}hi}",
  "\\text{\\color{red}}",
  "\\text{⟨a⟩}",
  "\\text{\\frac{1}{2}}",
  "\\text{a\r\nb}",
  "\\frac{\\color{red}}{b}",
  "\\frac{\\displaystyle}{b}",
  "x_{\\color{red}}",
  "\\color{red}",
  "\\begin{aligned}\\hline\\end{aligned}",
  "x_\\over",
  "x_\\def",
  "x_\\choose",
  "x_\\middle|",
  "x_\\not",
  "f'^\\over",
  "a + \\not",
  "a \\middle| b",
  "\\left(a\\middle|\\right)",
  "\\left(a\\middle|\\middle|b\\right)",
  "\\left(\\middle|\\right)",
  "\\left(\\middle|a\\right)",
  "\\class{mjx-sl-o mjx-sl-id-3}{a}",
  "\\begin{bmatrix} & \\\\ \\end{bmatrix}",
  "\\begin{bmatrix} a &  & b \\end{bmatrix}",
  "12 34",
  "1\n2",
  "x_\\frac{1}{2}+y",
  "(((((\\frac{1}{2})))))",
  "\\left(\\left(\\left(x\\right)\\right)\\right)",
];

export function generateFuzzFormulas(seed: number, count: number): string[] {
  const rng = createRng(seed);
  const results: string[] = [...EXTREME_EDGE_CORPUS];
  for (let i = 0; i < count; i++) {
    let formula = genSequence(rng, 0, 1, 6);
    if (rng.chance(0.55)) {
      formula = mutateFormula(rng, formula);
    }
    results.push(formula);
  }
  return results;
}

export function applyTextEdit(source: string, from: number, to: number, insert: string): string {
  return source.slice(0, from) + insert + source.slice(to);
}
