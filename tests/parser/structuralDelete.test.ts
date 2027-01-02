import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import {
  resolveDeleteBoundarySeparator,
  resolveForwardStructuralDelete,
  resolveStructuralDelete,
  resolveStructuralDeleteEdit,
} from "../../src/parser/deleteResolver";
import { MathParseOptions } from "../../src/parser/types";

const CARET = "▮";

function runDelete(
  pattern: string,
  options?: MathParseOptions
): { result: string; intercepted: boolean } {
  const pos = pattern.indexOf(CARET);
  assert.notEqual(pos, -1, `Test pattern missing caret ${CARET}: ${pattern}`);
  const source = pattern.slice(0, pos) + pattern.slice(pos + CARET.length);
  const tree = buildMathTree(source, options);
  const span = resolveStructuralDelete(tree, pos);

  if (!span) {
    // Simulate native single-char Backspace
    const from = Math.max(0, pos - 1);
    return {
      result: source.slice(0, from) + CARET + source.slice(pos),
      intercepted: false,
    };
  }

  return {
    result: source.slice(0, span.from) + CARET + source.slice(span.to),
    intercepted: true,
  };
}

function expectDelete(input: string, expected: string, options?: MathParseOptions): void {
  const { result, intercepted } = runDelete(input, options);
  assert.equal(intercepted, true, `Expected structural delete for: ${input}`);
  assert.equal(result, expected, `Input: ${input}`);
}

function expectNative(input: string, options?: MathParseOptions): void {
  const { intercepted } = runDelete(input, options);
  assert.equal(intercepted, false, `Expected native Backspace fallback for: ${input}`);
}

describe("Structural Delete — Matrix & Unidirectional Association (6 canonical cases)", () => {
  it("(1) deletes trailing superscript only", () => {
    expectDelete(
      "\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}_{1}^{2}▮",
      "\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}_{1}▮"
    );
  });

  it("(2) deletes superscript from its slot opening", () => {
    expectDelete(
      "\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}_{1}^{▮2}",
      "\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}_{1}▮"
    );
  });

  it("(3) deletes subscript only without affecting parallel superscript", () => {
    expectDelete(
      "\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}_{1}▮^{2}",
      "\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}▮^{2}"
    );
  });

  it("(4) deletes subscript from its slot opening without affecting superscript", () => {
    expectDelete(
      "\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}_{▮1}^{2}",
      "\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}▮^{2}"
    );
  });

  it("(5) deletes host and cascades to all attached scripts from host end", () => {
    expectDelete("\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}▮_{1}^{2}", "▮");
  });

  it("(6) deletes host and cascades to all attached scripts from host opening", () => {
    expectDelete("\\begin{bmatrix}▮1&2\\\\3&4\\end{bmatrix}_{1}^{2}", "▮");
  });
});

describe("Structural Delete — Uniform Objects, Single-Char Hosts & Transitivity", () => {
  it("treats single char `a` as host with unidirectional scripts", () => {
    expectDelete("a▮_{2}^{3}", "▮");
    expectDelete("a_{2}^{3}▮", "a_{2}▮");
    expectDelete("a_{2}▮^{3}", "a▮^{3}");
    expectDelete("ab▮_{2}", "a▮");
  });

  it("treats brace-less single-token scripts `a_1^2` and `a_\\alpha` as solid word dependents", () => {
    expectDelete("a▮_1^2", "▮");
    expectDelete("a_1^2▮", "a_1▮");
    expectNative("a_1^▮2");
    expectDelete("a_1▮^2", "a▮^2");
    expectNative("a_▮1^2");
    expectDelete("a_\\alpha▮", "a▮");
    expectDelete("a▮_\\alpha", "▮");
    expectNative("a_\\alp▮ha");
  });

  it("handles big operators, \\limits, and prime chains", () => {
    expectDelete("∑_{k=1}^{n}▮", "∑_{k=1}▮");
    expectDelete("∑▮_{k=1}^{n}", "▮");
    expectDelete("\\lim▮\\limits_{x→0}", "▮");
    expectDelete("\\lim\\limits▮_{x→0}", "\\lim▮_{x→0}");
    expectDelete("\\lim\\limits_{x→0}▮", "\\lim\\limits▮");
    expectDelete("\\left(f\\right)▮'_{0}", "▮");
    expectDelete("\\left(▮f\\right)'_{0}", "▮");
    expectDelete("\\left(f\\right)'_{0}▮", "\\left(f\\right)'▮");
  });

  it("propagates transitively through nested scripts", () => {
    expectDelete("a▮_{b_{1}}^{2}", "▮");
    expectDelete("a_{b▮_{1}}^{2}", "a_{▮}^{2}");
    expectDelete("a_{b_{1}}▮^{2}", "a▮^{2}");
  });
});

describe("Structural Delete — Linked Brackets & Nesting", () => {
  it("deletes \\frac completely from all skeleton triggers including head end (3e2 fix)", () => {
    expectDelete("\\frac{a}{b}▮", "▮");
    expectDelete("\\frac{▮a}{b}", "▮");
    expectDelete("\\frac{a}{▮b}", "▮");
    expectDelete("\\frac{a}▮{b}", "▮");
    expectDelete("\\frac▮{a}{b}", "▮");
    expectNative("\\frac{a▮}{b}");
    expectNative("\\f▮rac{a}{b}");
    expectDelete("\\frac{\\left(1+2\\right)}{3}▮", "▮");
  });

  it("treats \\sqrt[n]{x} as bidirectional linked bracket", () => {
    expectDelete("\\sqrt[n]{x}▮", "▮");
    expectDelete("\\sqrt[▮n]{x}", "▮");
    expectDelete("\\sqrt[n]{▮x}", "▮");
    expectDelete("\\sqrt[n]▮{x}", "▮");
    expectDelete("\\sqrt▮[n]{x}", "▮");
    expectDelete("\\sqrt{x}▮", "▮");
    expectDelete("\\sqrt{▮x}", "▮");
  });

  it("handles nested \\left...\\right, single-slot commands, and half-delimiters", () => {
    expectDelete("\\left(1+\\left[2+3\\right]+4\\right)▮", "▮");
    expectDelete("\\left(1+\\left[2+3\\right]▮+4\\right)", "\\left(1+▮+4\\right)");
    expectDelete("\\left(1+\\left[▮2+3\\right]+4\\right)", "\\left(1+▮+4\\right)");
    expectNative("\\left(1+2▮+3\\right)");
    expectDelete("\\mathbf{s}▮", "▮");
    expectDelete("\\mathbf{▮s}", "▮");
    expectNative("\\mathbf{s▮}");
    expectDelete("\\left. f(x)\\right|▮_{0}^{1}", "▮");
    expectDelete("\\left.▮ f(x)\\right|_{0}^{1}", "▮");
    expectDelete("\\left\\Vert x\\right\\Vert_{2}▮", "\\left\\Vert x\\right\\Vert▮");
    expectDelete("\\left\\Vert ▮x\\right\\Vert_{2}", "▮");
    expectDelete("\\left\\Vert▮ x\\right\\Vert_{2}", "▮");
    expectDelete("\\left\\Vert ▮\\right\\Vert_{2}", "▮");
    expectNative("\\left\\Vert x▮\\right\\Vert_{2}");
    expectDelete("\\langle ▮x\\rangle", "▮");
  });
});

describe("Structural Delete — Delimiters, Mixed Intervals, Bare Bars & Align Breaks", () => {
  it("handles escaped braces, norms, Unicode brackets, and mixed intervals", () => {
    expectDelete("\\{a,b\\}▮", "▮");
    expectDelete("\\frac{\\{a\\}▮}{\\{b\\}}", "\\frac{▮}{\\{b\\}}");
    expectDelete("\\|x\\|▮", "▮");
    expectDelete("∥x∥▮", "▮");
    expectDelete("⟨x,y⟩▮", "▮");
    expectDelete("⌊x⌋▮", "▮");
    expectDelete("⌈x⌉▮", "▮");
    expectDelete("[0, 1)▮", "▮");
    expectDelete("(0, 1]▮", "▮");
    expectDelete("f([0, 1)▮)", "f(▮)");
  });

  it("ignores bare `|` when disabled and always ignores `<` `>` as brackets", () => {
    expectDelete("P(A|B)▮", "P▮");
    expectNative("|x|▮", { parseAmbiguousBars: false });
    expectDelete("a < b▮", "a <▮");
  });

  it("supports partial non-nested parsing for even `|` and `∥` and exposes odd bars", () => {
    // Same-level even `|` pairs sequentially without nesting
    expectDelete("|x|▮", "▮");
    expectDelete("|▮x|", "▮");
    expectDelete("||▮", "▮");
    expectDelete("(|a|+|b|+|c|)▮", "▮");
    expectDelete("(|a|+|b|+|c|▮)", "(|a|+|b|+▮)");
    expectDelete("(|a|▮+|b|+|c|)", "(▮+|b|+|c|)");
    expectDelete("(|▮a|+|b|+|c|)", "(▮+|b|+|c|)");
    expectDelete("|a|▮_{2}^{3}", "▮");
    expectDelete("|a|_{2}^{3}▮", "|a|_{2}▮");

    // Same-level even `∥` pairs sequentially without nesting
    expectDelete("(∥a∥+∥b∥+∥c∥▮)", "(∥a∥+∥b∥+▮)");
    expectDelete("| ∥x∥ |▮", "▮");
    expectDelete("| ∥x∥▮ |", "| ▮|");
    expectDelete("∥ |a| + |b| ∥▮", "▮");
    expectDelete("\\left|a\\right| + |b|▮", "\\left|a\\right| +▮");

    // Same-level odd `|` or `∥`: none parsed, all recorded in oddBarSpans
    expectNative("(|a|▮+|b)");
    assert.deepEqual(buildMathTree("(|a|+|b)").oddBarSpans, [
      { from: 1, to: 2 },
      { from: 3, to: 4 },
      { from: 5, to: 6 },
    ]);
    expectNative("(∥a∥▮+∥b)");
    assert.deepEqual(buildMathTree("(∥a∥+∥b)").oddBarSpans, [
      { from: 1, to: 2 },
      { from: 3, to: 4 },
      { from: 5, to: 6 },
    ]);

    // Ordinary brackets isolate levels independently
    assert.deepEqual(buildMathTree("(A | B) + |c|").oddBarSpans, [{ from: 3, to: 4 }]);
    expectDelete("(A | B) + |c|▮", "(A | B) +▮");
    assert.deepEqual(buildMathTree("|P(A|B)|").oddBarSpans, [{ from: 4, to: 5 }]);
    expectDelete("|P(A|B)|▮", "▮");

    // Skips env header args (`\begin{array}{c|c}`), `\text{...}`, and keeps `\|` untouched
    assert.deepEqual(buildMathTree("\\begin{array}{c|c} a & b \\end{array}").oddBarSpans, []);
    assert.deepEqual(buildMathTree("\\begin{array}{c|c} |a| & |b").oddBarSpans, [
      { from: 19, to: 20 },
      { from: 21, to: 22 },
      { from: 25, to: 26 },
    ]);
    assert.deepEqual(buildMathTree("\\text{a | b} + |c|").oddBarSpans, []);
    expectDelete("\\text{a | b} + |c|▮", "\\text{a | b} +▮");
    assert.deepEqual(buildMathTree("\\|a\\| + \\|b").oddBarSpans, []);
    assert.deepEqual(buildMathTree("(|a|+|b)", { parseAmbiguousBars: false }).oddBarSpans, []);
  });

  it("deletes composite align breaks as atomic words (with Scheme 1 trailing space)", () => {
    expectDelete("a \\\\ =&▮ b", "a ▮b");
    expectDelete("a \\\\ ⇔&▮", "a▮");
    expectDelete("1&2\\\\▮3&4", "1&2▮3&4");
  });
});

describe("Structural Delete — Unified Whitespace & Text Mode Boundary", () => {
  it("attaches trailing horizontal spaces to preceding object and links across spaces", () => {
    expectDelete("a   ▮", "▮");
    expectDelete("a ▮  ", "▮");
    expectDelete("a▮   ", "▮");
    expectDelete("a ▮_{2}   ^{3}", "▮");
    expectDelete("a▮ _{2}   ^{3}", "▮");
    expectDelete("a _{2}   ▮^{3}", "a ▮^{3}");
    expectDelete("a _{2} ▮ ^{3}", "a ▮^{3}");
    expectDelete("a _{2}   ^{3}▮", "a _{2}▮");
    expectDelete("\\sin ▮", "▮");
    expectDelete("\\sin ▮a", "▮a");
    expectDelete("\\begin{bmatrix}1&2\\end{bmatrix} ▮", "▮");
  });

  it("treats newlines identically to spaces for trailing whitespace absorption", () => {
    expectDelete("a + b\n    ▮c", "a + ▮c");
    expectDelete("a + b▮\n    c", "a + ▮c");
    expectDelete("a\n_{2}▮", "a▮");
    expectDelete("a▮\n_{2}", "▮");
  });

  it("protects only the final closing newline at the end of root math blocks", () => {
    expectNative("\n123456▮\n");
    expectNative("\n123456▮\r\n");
    expectNative("\n123456▮\n  ");
    expectNative("\n123456\n▮");
    expectDelete("\n123456\n▮\n", "\n12345▮\n");
    expectDelete("\n123456   ▮\n", "\n12345▮\n");
    expectDelete("\n123456▮   \n", "\n12345▮\n");
    expectNative("\n123456   \n▮");
    expectDelete("\n\\sin ▮\n", "\n▮\n");
    expectDelete("\n\\sin▮\n", "\n▮\n");
    expectDelete("\n\\frac{a}{b}▮\n", "\n▮\n");
    expectDelete("\n\\begin{bmatrix}1&2\\\\3&4\\end{bmatrix}▮\n", "\n▮\n");
    expectDelete("\na_{2}▮\n", "\na▮\n");
    expectDelete("\na▮\n_{2}\n", "\n▮\n");
    // Interior newlines before the closing delimiter's final newline mount onto the predecessor (`\\`)
    expectDelete("\n\\sin\\\\\n▮\n", "\n\\sin▮\n");
    expectDelete("\n\\sin \\\\\n▮\n", "\n\\sin▮\n");
    expectDelete("\n\\sin\\\\▮\n\n", "\n\\sin▮\n");
    expectDelete("\n\\sin\\\\\r\n▮\r\n", "\n\\sin▮\r\n");
    expectDelete("\n\\sin\\\\\n  ▮\n", "\n\\sin▮\n");
    expectDelete("\n\\sin\\\\\n  ▮\n  ", "\n\\sin▮\n  ");
    expectNative("\n\\sin\\\\\n\n▮");
  });

  it("absorbs the predecessor's dangling separator when deleting the last entities of a container", () => {
    // Root level (inline `$\sin \sum|$` stays renderable)
    expectDelete("\\sin \\sum▮", "\\sin▮");
    expectDelete("\\sin \\sum ▮", "\\sin▮");
    expectDelete("a + b▮", "a +▮");
    expectDelete("a + b\n    \\sum▮", "a + b▮");
    // Successor survives: separator is kept
    expectDelete("\\sin \\sum▮ x", "\\sin ▮x");
    expectDelete("a + b▮ + c", "a + ▮+ c");
    // Slot ends
    expectDelete("\\frac{a}{b \\sum▮}", "\\frac{a}{b▮}");
    expectDelete("\\left( a + \\frac{1}{2}▮\\right)", "\\left( a +▮\\right)");
    // Root block math: protected trailing newline stays intact
    expectDelete("\n\\sin \\sum▮\n", "\n\\sin▮\n");
    expectDelete("\na + b\n    \\sum▮\n", "\na + b▮\n");
    // Text-mode slots own no separators
    expectDelete("\\text{a \\alpha▮}", "\\text{a ▮}");
  });

  it("absorbs leading whitespace (spaces & newlines) into bracket openers uniformly", () => {
    expectDelete("\\left(   ▮a\\right)", "▮");
    expectDelete("\\left( ▮  a\\right)", "▮");
    expectDelete("\\left(▮   a\\right)", "▮");
    expectDelete("(   ▮1+2)", "▮");
    expectDelete("\\begin{bmatrix}\n  ▮1 & 2\n\\end{bmatrix}", "▮");
  });

  it("preserves text-mode boundary: disables whitespace merging inside \\text{...}", () => {
    expectNative("\\text{hello ▮world}");
    expectNative("\\text{  ▮hello}");
    expectDelete("\\text{▮hello world}", "▮");
    expectDelete("\\text{hello world}▮", "▮");
  });
});

describe("Structural Delete — Guards, Whitelist & Unmatched Degradation", () => {
  it("does not mis-absorb `[...]` onto non-optional commands like \\sin[0, 1]", () => {
    expectDelete("\\sin[0, 1]▮", "\\sin▮");
    expectDelete("\\sin▮[0, 1]", "▮[0, 1]");
    expectDelete("\\mycmd{x}▮", "▮");
    expectDelete("\\mycmd [0, 1]▮", "\\mycmd▮");
  });

  it("preserves editability inside environment names, command spellings, and numbers", () => {
    expectNative("\\begin{bmat▮rix}1&2\\end{bmatrix}");
    expectDelete("\\begin{array}{cc}▮a&b\\end{array}", "▮");
    expectDelete("\\begin{array}▮{cc}a&b\\end{array}", "▮");
    expectNative("\\si▮n");
    expectDelete("\\sin▮", "▮");
    expectNative("1234▮");
  });

  it("degrades unmatched brackets to plain single-char atoms without harming nested valid brackets", () => {
    expectNative("1 + (▮2 + 3");
    expectDelete("1 + (▮ 2 + 3", "1 + ▮2 + 3");
    expectNative("1 + \\left(▮2 + 3");
    expectDelete("1 + \\left(▮ 2 + 3", "1 + \\left▮2 + 3");
    expectDelete("\\left( 1 + \\frac{a}{b}▮", "\\left( 1 +▮");
  });

  it("handles UTF-16 surrogate-pair math symbols cleanly", () => {
    expectDelete("𝔸▮_{2}", "▮");
    expectDelete("𝔸 + 𝔹▮", "𝔸 +▮");
  });

  it("promotes invisible postfix modifiers (\\limits/\\nolimits) to their host in visual mode", () => {
    const deleteVisual = (exprWithCaret: string): string => {
      const idx = exprWithCaret.indexOf("▮");
      assert.notEqual(idx, -1);
      const src = exprWithCaret.slice(0, idx) + exprWithCaret.slice(idx + 1);
      const tree = buildMathTree(src);
      const span = resolveStructuralDelete(tree, idx, { promotePostfixModifiers: true });
      assert.ok(span, `Expected visual structural delete for ${exprWithCaret}`);
      return src.slice(0, span.from) + "▮" + src.slice(span.to);
    };

    // At `\lim\limits|_{x→x_0}`, visual backspace promotes `\limits` to `\lim` and deletes the cluster
    assert.equal(deleteVisual("\\lim\\limits▮_{x→x_{0}}"), "▮");
    // After subscript is deleted (`\lim\limits|`), one visual backspace deletes `\lim\limits`
    assert.equal(deleteVisual("\\lim\\limits▮"), "▮");
    assert.equal(deleteVisual("a + \\lim\\limits▮"), "a +▮");
    // Deleting from after subscript still removes only the subscript first
    assert.equal(deleteVisual("\\lim\\limits_{x→x_{0}}▮"), "\\lim\\limits▮");
    // Source mode (default) preserves deleting `\limits` alone
    expectDelete("\\lim\\limits▮_{x→x_{0}}", "\\lim▮_{x→x_{0}}");
  });

  it("parses \\not compounds, sized delimiters, braceless command scripts, and forward structural delete cleanly", () => {
    expectDelete("a \\not=▮ b", "a ▮b");
    expectDelete("\\bigl(x+1\\bigr)▮", "▮");
    expectDelete("a_\\mathbb{R}▮", "a▮");
    expectDelete("e^\\frac{1}{2}▮", "e▮");
    // Unmatched sized delimiter in half-open interval stays an intact WordObject rather than exploding char-by-char
    const halfOpen = buildMathTree("\\bigl[a, b)");
    assert.equal(halfOpen.roots[0].kind, "word");
    if (halfOpen.roots[0].kind === "word") {
      assert.equal(halfOpen.roots[0].text, "\\bigl[");
    }

    // Forward structural delete removes whole forward objects and blocks lone closing delimiters
    const fracTree = buildMathTree("\\frac{a}{b} + f'(x)");
    const delFrac = resolveForwardStructuralDelete(fracTree, 0);
    assert.deepEqual(delFrac, { kind: "delete", span: { from: 0, to: 12 } });
    // Before `}{` inside `\frac{a|}{b}` blocks instead of eating `}`
    assert.deepEqual(resolveForwardStructuralDelete(fracTree, 7), { kind: "block" });
    // Before `f'(x)` deletes `f'` transitively leaving `(x)`
    assert.deepEqual(resolveForwardStructuralDelete(fracTree, 14), {
      kind: "delete",
      span: { from: 14, to: 16 },
    });
    // Trailing block newline before closing `$$` is blocked
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("\nx\n"), 2), { kind: "block" });
    // Text-mode interior space falls back to single-char forward delete, while closing `}` blocks
    const textTree = buildMathTree("\\text{a b}");
    assert.deepEqual(resolveForwardStructuralDelete(textTree, 7), { kind: "fallback" });
    assert.deepEqual(resolveForwardStructuralDelete(textTree, 9), { kind: "block" });
  });
});

describe("Batch 2 — Raw Slots, Braceless Script Symmetry & Header-Arg Env Triggers", () => {
  it("[1.2] keeps raw slots opaque on Backspace while preserving outer command deletion", () => {
    // Backspace inside URL/label parentheses falls back to native 1-char deletion
    expectNative("\\href{https://a.com/(▮x)}{y}");
    expectNative("\\href{https://a.com/(x)▮}{y}");
    expectNative("\\label{eq:(▮1)}");
    expectNative("\\label{eq:(1)▮}");
    expectNative("\\textcolor{rgb(▮1,0,0)}{x}");

    // Outer command skeleton triggers still delete the entire command bracket
    expectDelete("\\href{▮https://a.com/(x)}{y}", "▮");
    expectDelete("\\href{https://a.com/(x)}{▮y}", "▮");
    expectDelete("\\href{https://a.com/(x)}{y}▮", "▮");
    expectDelete("\\label{eq:(1)}▮", "▮");

    // Raw slot has no parsed children
    const hrefTree = buildMathTree("\\href{https://a.com/(x)}{y}");
    assert.equal(hrefTree.roots.length, 1);
    if (hrefTree.roots[0].kind === "bracket") {
      assert.equal(hrefTree.roots[0].slots[0].mode, "raw");
      assert.deepEqual(hrefTree.roots[0].slots[0].children, []);
      assert.equal(hrefTree.roots[0].slots[1].children.length, 1);
    }
  });

  it("[1.5] promotes braceless command scripts symmetrically on forward structural delete", () => {
    const noSpace = "a_\\frac{1}{2}";
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree(noSpace), 2), {
      kind: "delete",
      span: { from: 1, to: 13 },
    });
    // Deleting inside `{1}` still removes only `1`
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree(noSpace), 8), {
      kind: "delete",
      span: { from: 8, to: 9 },
    });

    const withSpace = "a_ \\frac{1}{2}";
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree(withSpace), 3), {
      kind: "delete",
      span: { from: 1, to: 14 },
    });

    // Preserves parallel sibling superscript while removing subscript cluster
    const withSibling = "a_\\frac{1}{2}^3";
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree(withSibling), 2), {
      kind: "delete",
      span: { from: 1, to: 13 },
    });

    // Absorbs dangling separator before script when removing last entity
    const spacedHost = "a _ \\frac{1}{2}";
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree(spacedHost), 4), {
      kind: "delete",
      span: { from: 1, to: 15 },
    });

    // Superscript braceless command promotes identically
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("e^\\mathbb{R}"), 2), {
      kind: "delete",
      span: { from: 1, to: 12 },
    });
  });

  it("[1.6] promotes braceless command scripts with whitespace after `_` / `^` on Backspace", () => {
    expectDelete("a_ \\frac▮{1}{2}", "a▮");
    expectDelete("a_ \\frac{▮1}{2}", "a▮");
    expectDelete("a_ \\frac{1}{2}▮", "a▮");
    expectDelete("a_ ▮\\frac{1}{2}", "a▮");
    expectDelete("a_▮ \\frac{1}{2}", "a▮");
    expectDelete("a_   \\mathbb{R}▮", "a▮");
    expectDelete("a^ \\sqrt{x}▮", "a▮");
    expectDelete("a^\n\\frac{1}{2}▮", "a▮");
    expectNative("a_ \\frac{1▮}{2}");
  });

  it("[1.9] triggers whole-env deletion across header whitespace while keeping header interiors editable", () => {
    expectDelete("\\begin{array} ▮{cc}a&b\\end{array}", "▮");
    expectDelete("\\begin{array}▮ {cc}a&b\\end{array}", "▮");
    expectDelete("\\begin{array}  \n  ▮{cc}a&b\\end{array}", "▮");
    expectDelete("\\begin{array} [t] ▮{cc}a&b\\end{array}", "▮");
    expectDelete("\\begin{array} ▮[t] {cc}a&b\\end{array}", "▮");
    expectDelete("\\begin{array}[t]▮{cc}a&b\\end{array}", "▮");
    expectDelete("\\begin{aligned} ▮[t] a &= b\\end{aligned}", "▮");
    expectDelete("\\begin{aligned} [t] ▮a &= b\\end{aligned}", "▮");

    // Header argument interiors stay editable (native 1-char backspace)
    expectNative("\\begin{array}{c▮c}a&b\\end{array}");
    expectNative("\\begin{array} {c▮c}a&b\\end{array}");
    expectNative("\\begin{array} {▮cc}a&b\\end{array}");
    expectNative("\\begin{array} [▮t] {cc}a&b\\end{array}");
    expectNative("\\begin{array} [t▮] {cc}a&b\\end{array}");
    expectNative("\\begin{array} [t] {c▮c}a&b\\end{array}");
  });

  it("[P-05] preserves text-mode forward delete inside nested text style commands", () => {
    const src = "\\text{\\textcolor{red}{a b}}";
    const spacePos = src.indexOf(" b");
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree(src), spacePos), {
      kind: "fallback",
    });
  });

  it("[PLAN 101 / Issue #5] protects closing newlines inside multiline environments/brackets and skips math whitespace on forward Delete", () => {
    // Issue #5: Backspace inside `\begin{align}\n&123456789|\n\end{align}` keeps `\n\end{align}` intact
    expectNative("\\begin{align}\n&123456789▮\n\\end{align}");
    expectNative("\\begin{align}\n&123456789▮\r\n\\end{align}");
    expectNative("\\begin{align}\n&123456789▮\n  \\end{align}");
    expectNative("\\begin{align}\n&12345678\n▮\\end{align}");
    expectDelete("\\begin{align}\n&\\alpha▮\n\\end{align}", "\\begin{align}\n&▮\n\\end{align}");
    expectDelete("\\begin{align}\na + b▮\n\\end{align}", "\\begin{align}\na +▮\n\\end{align}");
    // Interior `\\\n` before `\n\end{align}` still deletes atomically while preserving closing `\n\end{align}`
    expectDelete("\\begin{align}\n&123\\\\\n▮\n\\end{align}", "\\begin{align}\n&123▮\n\\end{align}");
    expectDelete("\\begin{align}\n&123\\\\▮\n\n\\end{align}", "\\begin{align}\n&123▮\n\\end{align}");
    // Empty multiline env deletes cleanly from its blank body line, and multiline `\left(...\right)` also protects closing `\n`
    expectDelete("\\begin{align}\n▮\n\\end{align}", "▮");
    expectNative("\\begin{align}\n\n▮\\end{align}");
    expectNative("\\left(\n  x▮\n\\right)");
    expectDelete("\\left(\n  \\alpha▮\n\\right)", "\\left(\n  ▮\n\\right)");

    // Forward Delete in math mode skips pure trailing/leading whitespace to remove the next visible object
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("a + y"), 1), {
      kind: "delete",
      span: { from: 2, to: 4 },
    });
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("\\sin + b"), 4), {
      kind: "delete",
      span: { from: 5, to: 7 },
    });
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("a + b"), 3), {
      kind: "delete",
      span: { from: 3, to: 5 },
    });
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("\\lim\\limits_{x \\to }"), 14), {
      kind: "delete",
      span: { from: 14, to: 19 },
    });
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("( a)"), 1), {
      kind: "delete",
      span: { from: 2, to: 3 },
    });
    // Still blocks before closing delimiters, closing newlines, and comments
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("\\begin{align}\n&123\n\\end{align}"), 18), {
      kind: "block",
    });
    assert.deepEqual(resolveForwardStructuralDelete(buildMathTree("a % c\n b"), 2), {
      kind: "block",
    });
  });

  it("[PLAN 107] preserves a separating space when structural deletion would glue \\cmd onto a letter", () => {
    const applyEdit = (pattern: string) => {
      const pos = pattern.indexOf(CARET);
      assert.notEqual(pos, -1);
      const src = pattern.slice(0, pos) + pattern.slice(pos + 1);
      const edit = resolveStructuralDeleteEdit(buildMathTree(src), pos);
      if (!edit) return null;
      return src.slice(0, edit.from) + edit.insert + src.slice(edit.to) + `@${edit.from}`;
    };

    // Deleting `\alpha `, `(a)`, `_{i}`, `+`, or `2` between `\sum` and `x` inserts `" "` at `from`
    assert.equal(applyEdit("\\sum\\alpha▮ x"), "\\sum x@4");
    assert.equal(applyEdit("\\sum\\alpha ▮x"), "\\sum x@4");
    assert.equal(applyEdit("\\sum(a)▮x"), "\\sum x@4");
    assert.equal(applyEdit("\\sum_{i}▮x"), "\\sum x@4");
    assert.equal(applyEdit("\\sum+▮x"), "\\sum x@4");
    assert.equal(applyEdit("\\sum2▮x"), "\\sum x@4");
    assert.equal(applyEdit("\\begin{align}\\sum+▮x\\end{align}"), "\\begin{align}\\sum x\\end{align}@17");

    // 2nd Backspace at `\sum| x` deletes `\sum ` cleanly back to `|x`
    assert.equal(applyEdit("\\sum▮ x"), "x@0");
    assert.equal(applyEdit("a+\\sum▮ x"), "a+x@2");

    // Mid-command letter edits and degraded letter edits remain native (`null`)
    assert.equal(applyEdit("\\al▮pha"), null);
    assert.equal(applyEdit("\\le▮ft(x"), null);
    assert.equal(applyEdit("\\sum a▮x"), null);

    // Non-math slots (`\text`, `\href` raw URL) never insert spaces
    assert.equal(applyEdit("\\text{\\sum+▮x}"), null);
    assert.equal(applyEdit("\\href{\\sum+▮x}{y}"), null);
    const textTree = buildMathTree("\\text{\\sum\\alpha x}");
    assert.equal(resolveDeleteBoundarySeparator(textTree, { from: 10, to: 17 }), "");

    // BUG-18 & BUG-39: unclosed non-math scope and math `%` comments never insert separator
    const unclosedTextTree = buildMathTree("\\text{\\sum+x");
    assert.equal(resolveDeleteBoundarySeparator(unclosedTextTree, { from: 10, to: 11 }), "");
    const commentTree = buildMathTree("a % \\sum+x");
    assert.equal(resolveDeleteBoundarySeparator(commentTree, { from: 8, to: 9 }), "");
  });
});
