import assert from "node:assert/strict";
import test from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import {
  buildAnnotatedRenderTex,
  canRenderVisualTree,
} from "../../src/visual/renderTexBuilder";
import { collectTextSlotSegments } from "../../src/visual/visualTreeModel";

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

test("converts Unicode math symbols to MathJax-compatible LaTeX while preserving raw ∑ and ∏", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("α + ℝ"));
  assert.equal(res.ok, true);
  assert.ok(res.tex.includes("\\alpha"));
  assert.ok(res.tex.includes("\\mathbb{R}"));

  const rawBigOps = buildAnnotatedRenderTex(buildMathTree("∑_{i=1}^{∞} + ∏_{k=1}^{n}"));
  assert.equal(rawBigOps.ok, true);
  assert.ok(rawBigOps.tex.includes("{∑}_"));
  assert.ok(rawBigOps.tex.includes("{∏}_"));
  assert.equal(rawBigOps.tex.includes("\\sum"), false);
  assert.equal(rawBigOps.tex.includes("\\prod"), false);
  assert.ok(rawBigOps.tex.includes("\\infty"));
});

test("tags plain delimiters with distinct open/close markers so wrapped brackets stay separate, while wrapping \\left...\\right as one group", () => {
  const plain = buildAnnotatedRenderTex(buildMathTree("[x_1^{(k)}]^T"));
  assert.equal(plain.ok, true);
  assert.ok(plain.tex.startsWith("\\class{mjx-sl-o mjx-sl-do-1}{[}"));
  assert.ok(plain.tex.includes("\\class{mjx-sl-o mjx-sl-dc-1}{]}^{\\class{"));

  const lr = buildAnnotatedRenderTex(buildMathTree("\\left(x\\right)^2"));
  assert.equal(lr.ok, true);
  assert.ok(lr.tex.startsWith("\\class{mjx-sl-o mjx-sl-id-1}{\\left( "));
  assert.ok(lr.tex.includes("\\right) }^{\\class{"));
});

test("triggers block fallback on unsafe infix commands or macro definitions", () => {
  const overTree = buildMathTree("{a \\over b}");
  const defTree = buildMathTree("\\def\\foo{1}");
  const okTree = buildMathTree("\\frac{a}{b}");

  assert.equal(canRenderVisualTree(overTree), false);
  assert.equal(canRenderVisualTree(defTree), false);
  assert.equal(canRenderVisualTree(okTree), true);

  assert.equal(buildAnnotatedRenderTex(overTree).ok, false);
  assert.equal(buildAnnotatedRenderTex(defTree).ok, false);
});

test("collectTextSlotSegments enumerates leading, interior, and trailing spaces around text children", () => {
  const tree = buildMathTree("\\text{ a  b }");
  const textBracket = tree.roots[0];
  assert.equal(textBracket.kind, "bracket");
  const segs = collectTextSlotSegments(textBracket.slots[0]);
  assert.deepEqual(
    segs.map((s) => (s.kind === "space" ? `sp:${s.offset}` : `ch:${tree.source.slice(s.child.coreFrom, s.child.coreTo)}`)),
    ["sp:6", "ch:a", "sp:8", "sp:9", "ch:b", "sp:11"]
  );
});

test("renders dashed placeholders for every empty cell in matrices, cases, and trailing Enter lines", () => {
  const mat22 = buildAnnotatedRenderTex(
    buildMathTree("\\begin{bmatrix}\n   &  \\\\\n   & \n\\end{bmatrix}")
  );
  assert.equal(mat22.ok, true);
  assert.equal((mat22.tex.match(/mjx-sl-ph-1-0-c\d+/g) ?? []).length, 4);

  const partialCases = buildAnnotatedRenderTex(
    buildMathTree("\\begin{cases}\n  x & x > 0 \\\\\n   & \n\\end{cases}")
  );
  assert.equal(partialCases.ok, true);
  assert.deepEqual(partialCases.tex.match(/mjx-sl-ph-1-0-c\d+/g), [
    "mjx-sl-ph-1-0-c2",
    "mjx-sl-ph-1-0-c3",
  ]);

  const enterEmptyLine = buildAnnotatedRenderTex(buildMathTree("a \\\\\n"));
  assert.equal(enterEmptyLine.ok, true);
  assert.ok(enterEmptyLine.tex.includes("mjx-sl-ph-root-c1"));
});

test("does not inject a ghost placeholder row after trailing \\hline or \\hdashline in arrays", () => {
  const arr = buildAnnotatedRenderTex(
    buildMathTree("\\begin{array}{cc}\n\\hline\na & b \\\\\n\\hline\n\\end{array}")
  );
  assert.equal(arr.ok, true);
  assert.equal(arr.tex.includes("mjx-sl-ph"), false);
});
