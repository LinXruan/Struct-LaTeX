import assert from "node:assert/strict";
import test from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import { buildAnnotatedRenderTex } from "../../src/visual/renderTexBuilder";

test("renders empty block with root placeholder", () => {
  const res = buildAnnotatedRenderTex(buildMathTree(""));
  assert.equal(res.ok, true);
  assert.equal(res.tex, "\\class{mjx-sl-ph mjx-sl-ph-root}{\\phantom{x}}");
});

test("renders fraction with nested markers and empty-slot placeholders", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("\\frac{a}{}"));
  assert.equal(res.ok, true);
  assert.match(res.tex, /\\class\{mjx-sl-o mjx-sl-id-\d+\}\{\\frac\{\\class\{mjx-sl-o mjx-sl-id-\d+\}\{a\}\}\{\\class\{mjx-sl-ph mjx-sl-ph-\d+-1\}\{\\phantom\{x\}\}\}\}/);
});

test("attaches scripts and \\limits directly onto host without detaching nucleus", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("\\sum\\limits_{i=1}^{n}"));
  assert.equal(res.ok, true);
  assert.ok(res.tex.includes("\\class{mjx-sl-o mjx-sl-id-1}{\\sum}\\limits _{"));
  assert.ok(res.tex.includes("}^{\\class{mjx-sl-sc mjx-sl-sc-"));
});

test("renders brace-less script x_2 with combined script and object markers", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("x_2"));
  assert.equal(res.ok, true);
  assert.equal(
    res.tex,
    "\\class{mjx-sl-o mjx-sl-id-1}{x}_{\\class{mjx-sl-sc mjx-sl-o mjx-sl-sc-2 mjx-sl-id-2}{2}}"
  );
});

test("exposes incomplete commands, \\frac12, and unmatched braces as safe literal text", () => {
  const frac12 = buildAnnotatedRenderTex(buildMathTree("\\frac12"));
  assert.equal(frac12.ok, true);
  assert.ok(frac12.tex.includes("mjx-sl-raw"));
  assert.ok(frac12.tex.includes("\\textbackslash{}frac"));

  const bareSlash = buildAnnotatedRenderTex(buildMathTree("a + \\"));
  assert.equal(bareSlash.ok, true);
  assert.ok(bareSlash.tex.includes("\\text{\\texttt{\\textbackslash{}}}"));

  const unmatched = buildAnnotatedRenderTex(buildMathTree("{a"));
  assert.equal(unmatched.ok, true);
  assert.ok(unmatched.tex.includes("mjx-sl-raw"));
  assert.ok(unmatched.tex.includes("\\{"));

  const danglingSub = buildAnnotatedRenderTex(buildMathTree("x_"));
  assert.equal(danglingSub.ok, true);
  assert.ok(danglingSub.tex.includes("\\text{\\texttt{\\_}}"));
});

test("passes environments and & / \\\\ through cleanly without wrapping separators", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("\\begin{cases} x & x > 0 \\\\ -x & x \\le 0 \\end{cases}"));
  assert.equal(res.ok, true);
  assert.ok(res.tex.includes("\\begin{cases}"));
  assert.ok(res.tex.includes(" & "));
  assert.ok(res.tex.includes("\\\\ "));
  assert.ok(res.tex.includes("\\end{cases}"));
});

test("preserves color name in \\textcolor and spaces inside \\text{a b}", () => {
  const colorRes = buildAnnotatedRenderTex(buildMathTree("\\textcolor{red}{x}"));
  assert.equal(colorRes.ok, true);
  assert.ok(colorRes.tex.includes("\\textcolor{red}{\\class{mjx-sl-o mjx-sl-id-"));

  const textRes = buildAnnotatedRenderTex(buildMathTree("\\text{a b}"));
  assert.equal(textRes.ok, true);
  assert.ok(textRes.tex.includes("\\text{\\class{mjx-sl-o mjx-sl-id-"));
  assert.ok(textRes.tex.includes("mjx-sl-sp-1-0-7}{\\ }"));
});

test("every injected \\class token strictly satisfies MathJax safe classPattern", () => {
  const safeClassPattern = /^mjx-[-a-zA-Z0-9_.]+$/;
  const samples = [
    "",
    "x^{(k)} = [x_1^{(k)}, x_2^{(k)}, x_3^{(k)}]^T",
    "\\frac{a+b}{} + \\text{a b} + \\frac12 + {x",
    "\\sum\\limits_{i=1}^{n} x_i",
  ];
  for (const s of samples) {
    const res = buildAnnotatedRenderTex(buildMathTree(s));
    assert.equal(res.ok, true);
    const matches = [...res.tex.matchAll(/\\class\{([^}]+)\}/g)];
    assert.ok(matches.length > 0);
    for (const m of matches) {
      for (const cls of m[1].trim().split(/\s+/)) {
        assert.match(cls, safeClassPattern, `Class "${cls}" violates MathJax safe classPattern`);
      }
    }
  }
});

test("converts Unicode math symbols to MathJax-compatible LaTeX", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("α + ℝ"));
  assert.equal(res.ok, true);
  assert.ok(res.tex.includes("\\alpha"));
  assert.ok(res.tex.includes("\\mathbb{R}"));
});

test("tags plain delimiters individually so scripts attach to closing bracket, while wrapping \\left...\\right as one group", () => {
  const plain = buildAnnotatedRenderTex(buildMathTree("[x_1^{(k)}]^T"));
  assert.equal(plain.ok, true);
  assert.ok(plain.tex.startsWith("\\class{mjx-sl-o mjx-sl-id-1}{[}"));
  assert.ok(plain.tex.includes("\\class{mjx-sl-o mjx-sl-id-1}{]}^{\\class{"));

  const lr = buildAnnotatedRenderTex(buildMathTree("\\left(x\\right)^2"));
  assert.equal(lr.ok, true);
  assert.ok(lr.tex.startsWith("\\class{mjx-sl-o mjx-sl-id-1}{\\left( "));
  assert.ok(lr.tex.includes("\\right) }^{\\class{"));
});

test("triggers block fallback on unsafe infix commands or macro definitions", () => {
  assert.equal(buildAnnotatedRenderTex(buildMathTree("{a \\over b}")).ok, false);
  assert.equal(buildAnnotatedRenderTex(buildMathTree("\\def\\foo{1}")).ok, false);
});
