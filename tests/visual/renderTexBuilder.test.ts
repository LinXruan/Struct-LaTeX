import assert from "node:assert/strict";
import test from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import { buildAnnotatedRenderTex } from "../../src/visual/renderTexBuilder";

test("renders empty block with root placeholder", () => {
  const res = buildAnnotatedRenderTex(buildMathTree(""));
  assert.equal(res.ok, true);
  assert.equal(res.tex, "\\class{sl-ph sl-ph-root}{\\phantom{x}}");
});

test("renders fraction with nested markers and empty-slot placeholders", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("\\frac{a}{}"));
  assert.equal(res.ok, true);
  assert.match(res.tex, /\\class\{sl-o sl-id-\d+\}\{\\frac\{\\class\{sl-o sl-id-\d+\}\{a\}\}\{\\class\{sl-ph sl-ph-\d+-1\}\{\\phantom\{x\}\}\}\}/);
});

test("attaches scripts and \\limits directly onto host without detaching nucleus", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("\\sum\\limits_{i=1}^{n}"));
  assert.equal(res.ok, true);
  assert.ok(res.tex.includes("\\class{sl-o sl-id-1}{\\sum}\\limits _{"));
  assert.ok(res.tex.includes("}^{\\class{sl-sc sl-sc-"));
});

test("renders brace-less script x_2 with combined script and object markers", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("x_2"));
  assert.equal(res.ok, true);
  assert.equal(
    res.tex,
    "\\class{sl-o sl-id-1}{x}_{\\class{sl-sc sl-o sl-sc-2 sl-id-2}{2}}"
  );
});

test("exposes incomplete commands, \\frac12, and unmatched braces as safe literal text", () => {
  const frac12 = buildAnnotatedRenderTex(buildMathTree("\\frac12"));
  assert.equal(frac12.ok, true);
  assert.ok(frac12.tex.includes("sl-raw"));
  assert.ok(frac12.tex.includes("\\textbackslash{}frac"));

  const bareSlash = buildAnnotatedRenderTex(buildMathTree("a + \\"));
  assert.equal(bareSlash.ok, true);
  assert.ok(bareSlash.tex.includes("\\text{\\texttt{\\textbackslash{}}}"));

  const unmatched = buildAnnotatedRenderTex(buildMathTree("{a"));
  assert.equal(unmatched.ok, true);
  assert.ok(unmatched.tex.includes("sl-raw"));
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
  assert.ok(colorRes.tex.includes("\\textcolor{red}{\\class{sl-o sl-id-"));

  const textRes = buildAnnotatedRenderTex(buildMathTree("\\text{a b}"));
  assert.equal(textRes.ok, true);
  assert.ok(textRes.tex.includes("\\text{\\class{sl-o sl-id-"));
  assert.ok(textRes.tex.includes("sl-sp-1-0-7}{\\ }"));
});

test("converts Unicode math symbols to MathJax-compatible LaTeX", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("α + ℝ"));
  assert.equal(res.ok, true);
  assert.ok(res.tex.includes("\\alpha"));
  assert.ok(res.tex.includes("\\mathbb{R}"));
});

test("triggers block fallback on unsafe infix commands or macro definitions", () => {
  assert.equal(buildAnnotatedRenderTex(buildMathTree("{a \\over b}")).ok, false);
  assert.equal(buildAnnotatedRenderTex(buildMathTree("\\def\\foo{1}")).ok, false);
});
