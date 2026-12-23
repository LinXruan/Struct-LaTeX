import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyAutoDelimEditsToCursor,
  applyAutoDelimEditsToString,
  AutoDelimDirection,
  resolveAutoDelimSizing,
} from "../../src/parser/autoDelimResolver";
import { buildMathTree } from "../../src/parser/builder";
import { MathParseOptions } from "../../src/parser/types";

const CARET = "▮";

function runAutoDelim(
  exprWithCaret: string,
  direction: AutoDelimDirection,
  options?: MathParseOptions
): string {
  const relPos = exprWithCaret.indexOf(CARET);
  assert.notEqual(relPos, -1, `Missing caret marker in: ${exprWithCaret}`);
  const source = exprWithCaret.slice(0, relPos) + exprWithCaret.slice(relPos + CARET.length);
  const tree = buildMathTree(source, options);
  const edits = resolveAutoDelimSizing(tree, relPos, direction);
  if (edits.length === 0) return exprWithCaret;

  const resized = applyAutoDelimEditsToString(source, edits);
  const nextPos = applyAutoDelimEditsToCursor(edits, relPos);
  return resized.slice(0, nextPos) + CARET + resized.slice(nextPos);
}

function runAutoParen(exprWithCaret: string, options?: MathParseOptions): string {
  return runAutoDelim(exprWithCaret, "expand", options);
}

function runAutoShrink(exprWithCaret: string, options?: MathParseOptions): string {
  return runAutoDelim(exprWithCaret, "shrink", options);
}

describe("Auto Paren Sizing Resolver — Tall Symbols, Nesting & Transparent Bridging", () => {
  it("upgrades plain (...) containing tall operators, fractions, limits with \\limits, and environments", () => {
    assert.equal(runAutoParen("(\\sum▮)"), "\\left(\\sum▮\\right)");
    assert.equal(runAutoParen("(\\sum)▮"), "\\left(\\sum\\right)▮");
    assert.equal(runAutoParen("(∑_{k=1}^{n} a_k▮)"), "\\left(∑_{k=1}^{n} a_k▮\\right)");
    assert.equal(runAutoParen("(\\prod_{i=1}^{n} x_i▮)"), "\\left(\\prod_{i=1}^{n} x_i▮\\right)");
    assert.equal(runAutoParen("(\\int_{0}^{1} f(x) dx▮)"), "\\left(\\int_{0}^{1} f(x) dx▮\\right)");
    assert.equal(runAutoParen("(\\iint_D▮)"), "\\left(\\iint_D▮\\right)");
    assert.equal(runAutoParen("(\\oint_C▮)"), "\\left(\\oint_C▮\\right)");
    assert.equal(runAutoParen("(\\bigcup_{i} A_i▮)"), "\\left(\\bigcup_{i} A_i▮\\right)");
    assert.equal(runAutoParen("(\\frac{▮}{})"), "\\left(\\frac{▮}{}\\right)");
    assert.equal(runAutoParen("(\\dfrac{a}{b}▮)"), "\\left(\\dfrac{a}{b}▮\\right)");
    assert.equal(runAutoParen("(\\binom{n}{k}▮)"), "\\left(\\binom{n}{k}▮\\right)");
    assert.equal(runAutoParen("(\\overset{a}{b}▮)"), "\\left(\\overset{a}{b}▮\\right)");
    assert.equal(runAutoParen("(\\lim\\limits_{x \\to 0} f(x)▮)"), "\\left(\\lim\\limits_{x \\to 0} f(x)▮\\right)");
    assert.equal(
      runAutoParen("(\\begin{bmatrix} 1 & 2 \\\\ 3 & 4 \\end{bmatrix}▮)"),
      "\\left(\\begin{bmatrix} 1 & 2 \\\\ 3 & 4 \\end{bmatrix}▮\\right)"
    );
  });

  it("upgrades multi-level nested parentheses in a single pass across all 4 cursor positions", () => {
    // 1. Mid-typing inside inner parens: `((\su|))` + `m` -> `((\sum|))`
    assert.equal(runAutoParen("((\\sum▮))"), "\\left(\\left(\\sum▮\\right)\\right)");
    assert.equal(runAutoParen("(((\\sum▮)))"), "\\left(\\left(\\left(\\sum▮\\right)\\right)\\right)");

    // 2. Closing outer right paren or pasting at end: `((\sum))|`
    assert.equal(runAutoParen("((\\sum))▮"), "\\left(\\left(\\sum\\right)\\right)▮");

    // 3. Prepending outer left paren at start: `(|(\sum))`
    assert.equal(runAutoParen("(▮(\\sum))"), "\\left(▮\\left(\\sum\\right)\\right)");

    // 4. Plain nested delimiters without tall symbols: outer upgrades, inner flat paren stays plain
    assert.equal(runAutoParen("((▮))"), "\\left((▮)\\right)");
    assert.equal(runAutoParen("((x + y▮))"), "\\left((x + y▮)\\right)");
    assert.equal(runAutoParen("(([a, b]▮))"), "\\left(\\left([a, b]▮\\right)\\right)");
    assert.equal(runAutoParen("(\\{a, b\\}▮)"), "\\left(\\{a, b\\}▮\\right)");
    assert.equal(runAutoParen("(\\langle u, v \\rangle▮)"), "\\left(\\langle u, v \\rangle▮\\right)");
    assert.equal(runAutoParen("(\\lfloor x \\rfloor▮)"), "\\left(\\lfloor x \\rfloor▮\\right)");

    // Never mutates sibling parentheses outside the active cursor bracket
    assert.equal(
      runAutoParen("(\\sum) + ((\\sum▮))"),
      "(\\sum) + \\left(\\left(\\sum▮\\right)\\right)"
    );
    assert.equal(
      runAutoParen("\\frac{(\\int) + (\\sum▮)}{(\\prod)}"),
      "\\frac{(\\int) + \\left(\\sum▮\\right)}{(\\prod)}"
    );
  });

  it("bridges transparently through \\mathbb, \\mathbf, \\sqrt, {...}, and scripts without false positives", () => {
    // Flat wrappers stay untouched when their contents are ordinary height
    assert.equal(runAutoParen("(x + y▮)"), "(x + y▮)");
    assert.equal(runAutoParen("(\\alpha + \\sin x▮)"), "(\\alpha + \\sin x▮)");
    assert.equal(runAutoParen("(\\lim_{x \\to 0} x▮)"), "(\\lim_{x \\to 0} x▮)");
    assert.equal(runAutoParen("(\\mathbb{A}▮)"), "(\\mathbb{A}▮)");
    assert.equal(runAutoParen("(\\mathbf{x} + \\mathrm{d}t▮)"), "(\\mathbf{x} + \\mathrm{d}t▮)");
    assert.equal(runAutoParen("(x^{2} + y_{i+1}▮)"), "(x^{2} + y_{i+1}▮)");
    assert.equal(runAutoParen("({a + b}▮)"), "({a + b}▮)");
    assert.equal(runAutoParen("(\\sqrt{x + 1}▮)"), "(\\sqrt{x + 1}▮)");
    assert.equal(runAutoParen("(\\sqrt[3]{x}▮)"), "(\\sqrt[3]{x}▮)");
    assert.equal(runAutoParen("(\\overline{x + y}▮)"), "(\\overline{x + y}▮)");

    // Tall symbols or nested delimiters inside transparent wrappers penetrate and trigger upgrade
    assert.equal(runAutoParen("(\\sqrt{\\frac{1}{2}▮})"), "\\left(\\sqrt{\\frac{1}{2}▮}\\right)");
    assert.equal(runAutoParen("(\\sqrt[3]{\\frac{1}{2}▮})"), "\\left(\\sqrt[3]{\\frac{1}{2}▮}\\right)");
    assert.equal(runAutoParen("(\\overline{\\frac{a}{b}}▮)"), "\\left(\\overline{\\frac{a}{b}}▮\\right)");
    assert.equal(runAutoParen("(e^{\\frac{1}{2}▮})"), "\\left(e^{\\frac{1}{2}▮}\\right)");
    assert.equal(runAutoParen("(x_{\\sum_{i=1}^{n} i▮})"), "\\left(x_{\\sum_{i=1}^{n} i▮}\\right)");
    assert.equal(runAutoParen("({\\sum a_i}▮)"), "\\left({\\sum a_i}▮\\right)");
  });

  it("links with global parseAmbiguousBars setting for |x| and ∥x∥ while ignoring odd P(A|B)", () => {
    // When parseAmbiguousBars is enabled (default true), paired |x| / ∥x∥ / \|x\| are delim brackets
    assert.equal(runAutoParen("(|x|▮)", { parseAmbiguousBars: true }), "\\left(|x|▮\\right)");
    assert.equal(runAutoParen("(∥x∥▮)", { parseAmbiguousBars: true }), "\\left(∥x∥▮\\right)");
    assert.equal(runAutoParen("(\\|x\\|▮)", { parseAmbiguousBars: true }), "\\left(\\|x\\|▮\\right)");
    assert.equal(runAutoParen("(\\left|x\\right|▮)", { parseAmbiguousBars: true }), "\\left(\\left|x\\right|▮\\right)");

    // Paired |...|, \|...\|, and ∥...∥ auto-upgrade when containing tall symbols or nested delimiters
    assert.equal(runAutoParen("|\\frac{a}{b}▮|", { parseAmbiguousBars: true }), "\\left|\\frac{a}{b}▮\\right|");
    assert.equal(runAutoParen("\\|\\frac{a}{b}▮\\|", { parseAmbiguousBars: true }), "\\left\\|\\frac{a}{b}▮\\right\\|");
    assert.equal(runAutoParen("∥\\frac{a}{b}▮∥", { parseAmbiguousBars: true }), "\\left\\|\\frac{a}{b}▮\\right\\|");
    assert.equal(runAutoParen("∥\\sum_{i=1}^{n} x_i∥▮", { parseAmbiguousBars: true }), "\\left\\|\\sum_{i=1}^{n} x_i\\right\\|▮");
    assert.equal(runAutoParen("\\|(x)▮\\|", { parseAmbiguousBars: true }), "\\left\\|(x)▮\\right\\|");
    assert.equal(runAutoParen("|(x)▮|", { parseAmbiguousBars: true }), "\\left|(x)▮\\right|");
    assert.equal(
      runAutoParen("(|\\frac{a}{b}▮|)", { parseAmbiguousBars: true }),
      "\\left(\\left|\\frac{a}{b}▮\\right|\\right)"
    );
    assert.equal(
      runAutoParen("\\|(\\frac{a}{b}▮)\\|", { parseAmbiguousBars: true }),
      "\\left\\|\\left(\\frac{a}{b}▮\\right)\\right\\|"
    );
    assert.equal(
      runAutoParen("∥(\\sum▮)∥", { parseAmbiguousBars: true }),
      "\\left\\|\\left(\\sum▮\\right)\\right\\|"
    );

    // Flat bars without tall/nested content and odd bars stay untouched
    assert.equal(runAutoParen("|x + y▮|", { parseAmbiguousBars: true }), "|x + y▮|");
    assert.equal(runAutoParen("\\|x + y▮\\|", { parseAmbiguousBars: true }), "\\|x + y▮\\|");
    assert.equal(runAutoParen("∥x + y▮∥", { parseAmbiguousBars: true }), "∥x + y▮∥");
    assert.equal(runAutoParen("P(A|B▮)", { parseAmbiguousBars: true }), "P(A|B▮)");
    assert.equal(runAutoParen("(a | b + \\sum▮)", { parseAmbiguousBars: true }), "\\left(a | b + \\sum▮\\right)");
    assert.equal(runAutoParen("|\\frac{a}{b}| + |c▮", { parseAmbiguousBars: true }), "|\\frac{a}{b}| + |c▮");
    assert.equal(runAutoParen("∥\\frac{a}{b}∥ + ∥c▮", { parseAmbiguousBars: true }), "∥\\frac{a}{b}∥ + ∥c▮");

    // When parseAmbiguousBars is disabled, plain |...| is AtomObject (does not trigger), while \|...\| still upgrades
    assert.equal(runAutoParen("(|x|▮)", { parseAmbiguousBars: false }), "(|x|▮)");
    assert.equal(runAutoParen("|\\frac{a}{b}▮|", { parseAmbiguousBars: false }), "|\\frac{a}{b}▮|");
    assert.equal(runAutoParen("(|\\sum|▮)", { parseAmbiguousBars: false }), "\\left(|\\sum|▮\\right)");
    assert.equal(runAutoParen("\\|\\frac{a}{b}▮\\|", { parseAmbiguousBars: false }), "\\left\\|\\frac{a}{b}▮\\right\\|");
    assert.equal(runAutoParen("(\\left|x\\right|▮)", { parseAmbiguousBars: false }), "\\left(\\left|x\\right|▮\\right)");
  });

  it("protects textMode slots, already-sized \\left(...\\right), manual \\bigl...\\bigr, and half-open intervals", () => {
    assert.equal(runAutoParen("(\\text{\\sum (a)}▮)"), "(\\text{\\sum (a)}▮)");
    assert.equal(runAutoParen("\\|\\text{\\sum}▮\\|"), "\\|\\text{\\sum}▮\\|");
    assert.equal(runAutoParen("\\text{(\\sum▮)}"), "\\text{(\\sum▮)}");
    assert.equal(runAutoParen("(\\href{https://a.com/(\\sum)}{x}▮)"), "(\\href{https://a.com/(\\sum)}{x}▮)");
    assert.equal(runAutoParen("\\href{https://a.com/(\\sum▮)}{x}"), "\\href{https://a.com/(\\sum▮)}{x}");
    assert.equal(runAutoParen("\\textcolor{red}{|x|}▮", { parseAmbiguousBars: true }), "\\textcolor{red}{|x|}▮");
    assert.equal(buildMathTree("\\href{https://a.com/x|y}{z}").oddBarSpans.length, 0);
    assert.equal(buildMathTree("\\textcolor{red}{|x|}").oddBarSpans.length, 0);
    assert.equal(runAutoParen("\\left(\\sum▮\\right)"), "\\left(\\sum▮\\right)");
    assert.equal(runAutoParen("\\left|\\sum▮\\right|"), "\\left|\\sum▮\\right|");
    assert.equal(runAutoParen("\\left\\|\\sum▮\\right\\|"), "\\left\\|\\sum▮\\right\\|");
    assert.equal(runAutoParen("\\bigl(\\sum▮\\bigr)"), "\\bigl(\\sum▮\\bigr)");
    assert.equal(runAutoParen("\\bigl|\\sum▮\\bigr|"), "\\bigl|\\sum▮\\bigr|");
    assert.equal(runAutoParen("\\Bigl\\|\\frac{a}{b}▮\\Bigr\\|"), "\\Bigl\\|\\frac{a}{b}▮\\Bigr\\|");
    assert.equal(runAutoParen("\\Bigl(\\frac{a}{b}▮\\Bigr)"), "\\Bigl(\\frac{a}{b}▮\\Bigr)");
    assert.equal(runAutoParen("\\big(\\sum▮\\big)"), "\\big(\\sum▮\\big)");
    assert.equal(runAutoParen("[0, \\sum▮)"), "[0, \\sum▮)");
    assert.equal(runAutoParen("(0, \\sum▮]"), "(0, \\sum▮]");
    assert.equal(runAutoParen("(\\sum▮"), "(\\sum▮");
  });
});

describe("Auto Delim Sizing Resolver — Auto-Shrink, Nesting & Safety Guards", () => {
  it("shrinks flat \\left(...\\right), \\left|...\\right|, \\left\\|...\\right\\| and spaced forms", () => {
    assert.equal(runAutoShrink("\\left(x + y▮\\right)"), "(x + y▮)");
    assert.equal(runAutoShrink("\\left(▮\\right)"), "(▮)");
    assert.equal(runAutoShrink("\\left(x\\right)▮"), "(x)▮");
    assert.equal(runAutoShrink("\\left|x▮\\right|"), "|x▮|");
    assert.equal(runAutoShrink("\\left\\|x▮\\right\\|"), "\\|x▮\\|");
    assert.equal(runAutoShrink("\\left ( x▮ \\right )"), "( x▮ )");
    assert.equal(runAutoShrink("\\left|x▮\\right|", { parseAmbiguousBars: false }), "|x▮|");
  });

  it("preserves outer \\left when nested inner shrinks and shrinks outer once inner is removed", () => {
    assert.equal(runAutoShrink("\\left(\\left(x▮\\right)\\right)"), "\\left((x▮)\\right)");
    assert.equal(runAutoShrink("\\left(\\left|x▮\\right|\\right)"), "\\left(|x▮|\\right)");
    assert.equal(runAutoShrink("\\left(\\left\\|x▮\\right\\|\\right)"), "\\left(\\|x▮\\|\\right)");
    assert.equal(runAutoShrink("\\left(▮\\right)"), "(▮)");
  });

  it("keeps tall content, non-ancestor siblings/children, asymmetric/manual delims, and caret-inside-delim untouched", () => {
    assert.equal(runAutoShrink("\\left(\\frac{a}{b}▮\\right)"), "\\left(\\frac{a}{b}▮\\right)");
    assert.equal(runAutoShrink("\\left(\\sum x_i▮\\right)"), "\\left(\\sum x_i▮\\right)");
    assert.equal(runAutoShrink("\\left(\\sqrt{\\frac{1}{2}}▮\\right)"), "\\left(\\sqrt{\\frac{1}{2}}▮\\right)");
    assert.equal(
      runAutoShrink("\\left(\\begin{bmatrix}1\\end{bmatrix}▮\\right)"),
      "\\left(\\begin{bmatrix}1\\end{bmatrix}▮\\right)"
    );
    assert.equal(runAutoShrink("\\left(x\\right) + \\left(y▮\\right)"), "\\left(x\\right) + (y▮)");
    assert.equal(runAutoShrink("\\left(\\left(x\\right) + y▮\\right)"), "\\left(\\left(x\\right) + y▮\\right)");
    assert.equal(runAutoShrink("\\left(a, b▮\\right]"), "\\left(a, b▮\\right]");
    assert.equal(runAutoShrink("\\left. x▮ \\right|"), "\\left. x▮ \\right|");
    assert.equal(runAutoShrink("\\bigl(x▮\\bigr)"), "\\bigl(x▮\\bigr)");
    assert.equal(runAutoShrink("\\text{\\left(x▮\\right)}"), "\\text{\\left(x▮\\right)}");
    assert.equal(runAutoShrink("\\lef▮t(x\\right)"), "\\lef▮t(x\\right)");
    assert.equal(runAutoShrink("\\left(x\\rig▮ht)"), "\\left(x\\rig▮ht)");
  });

  it("isolates expand vs shrink directions strictly", () => {
    assert.equal(runAutoDelim("\\left(x▮\\right)", "expand"), "\\left(x▮\\right)");
    assert.equal(runAutoDelim("(\\sum▮)", "shrink"), "(\\sum▮)");
  });

  it("[1.7] preserves \\middle, \\overbrace, \\underbrace on shrink and handles newline-spaced \\left/\\right", () => {
    // Exact contract checks for `\middle` and `\overbrace` / `\underbrace`
    assert.deepEqual(
      resolveAutoDelimSizing(buildMathTree("\\left( a \\middle| b \\right)"), 27, "shrink"),
      []
    );
    assert.deepEqual(
      resolveAutoDelimSizing(buildMathTree("\\left(\\overbrace{a+b}\\right)"), 28, "shrink"),
      []
    );
    assert.deepEqual(
      resolveAutoDelimSizing(buildMathTree("\\left(\\underbrace{a+b}\\right)"), 29, "shrink"),
      []
    );

    // Various `\middle` forms (including spaced, command delim, newline, bare, and inside `\left|...\right|`)
    assert.equal(runAutoShrink("\\left( a \\middle| b▮ \\right)"), "\\left( a \\middle| b▮ \\right)");
    assert.equal(runAutoShrink("\\left( a \\middle \\| b▮ \\right)"), "\\left( a \\middle \\| b▮ \\right)");
    assert.equal(runAutoShrink("\\left( a \\middle\\vert b▮ \\right)"), "\\left( a \\middle\\vert b▮ \\right)");
    assert.equal(runAutoShrink("\\left( a \\middle\n| b▮ \\right)"), "\\left( a \\middle\n| b▮ \\right)");
    assert.equal(runAutoShrink("\\left( a \\middle ▮\\right)"), "\\left( a \\middle ▮\\right)");
    assert.equal(runAutoShrink("\\left| a \\middle| b▮ \\right|"), "\\left| a \\middle| b▮ \\right|");
    assert.equal(runAutoShrink("\\left(\\overbrace{a+b}^{n}▮\\right)"), "\\left(\\overbrace{a+b}^{n}▮\\right)");
    assert.equal(runAutoShrink("\\left(\\underbrace{a+b}_{n}▮\\right)"), "\\left(\\underbrace{a+b}_{n}▮\\right)");

    // Plain delimiters around `\overbrace`, `\underbrace`, and `\middle` expand safely
    assert.equal(runAutoParen("(\\overbrace{a+b}▮)"), "\\left(\\overbrace{a+b}▮\\right)");
    assert.equal(runAutoParen("(\\underbrace{a+b}▮)"), "\\left(\\underbrace{a+b}▮\\right)");
    assert.equal(runAutoParen("(a \\middle| b▮)"), "\\left(a \\middle| b▮\\right)");

    // Commands that merely start with `\middle` + ASCII letter are NOT misclassified as `\middle`
    assert.equal(runAutoShrink("\\left(\\middlefoo▮\\right)"), "(\\middlefoo▮)");

    // Newline-separated `\left\n(...\right\n)` is recognized cleanly by stripDelimPrefix
    assert.equal(runAutoShrink("\\left\n(x▮\\right\n)"), "(x▮)");
    assert.equal(
      runAutoShrink("\\left\n( a \\middle\n| b \\right\n)▮"),
      "\\left\n( a \\middle\n| b \\right\n)▮"
    );
  });

  it("[P-06] recognizes braceless tall commands and sized delimiters in both expand and shrink", () => {
    assert.equal(runAutoShrink("\\left(\\frac12▮\\right)"), "\\left(\\frac12▮\\right)");
    assert.equal(runAutoShrink("\\left(\\binom nk▮\\right)"), "\\left(\\binom nk▮\\right)");
    assert.equal(runAutoShrink("\\left(\\overset ab▮\\right)"), "\\left(\\overset ab▮\\right)");
    assert.equal(runAutoShrink("\\left( a \\Bigm| b▮ \\right)"), "\\left( a \\Bigm| b▮ \\right)");
    assert.equal(runAutoShrink("\\left( a \\big| b▮ \\right)"), "\\left( a \\big| b▮ \\right)");

    assert.equal(runAutoParen("(\\frac12▮)"), "\\left(\\frac12▮\\right)");
    assert.equal(runAutoParen("(\\binom nk▮)"), "\\left(\\binom nk▮\\right)");
    assert.equal(runAutoParen("(a \\Bigm| b▮)"), "\\left(a \\Bigm| b▮\\right)");
  });
});
