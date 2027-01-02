import assert from "node:assert/strict";
import test from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import {
  buildAnnotatedRenderTex,
  canRenderVisualTree,
} from "../../src/visual/renderTexBuilder";
import {
  collectTextSlotSegments,
  isInvisibleModifier,
  isTagCommandBracket,
} from "../../src/visual/visualTreeModel";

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

test("renders attached primes with dedicated markers and merges contiguous prime+superscript runs", () => {
  const single = buildAnnotatedRenderTex(buildMathTree("f'(x)"));
  assert.equal(single.ok, true);
  assert.ok(single.tex.includes("\\class{mjx-sl-o mjx-sl-id-1}{f}^{\\class{mjx-sl-o mjx-sl-id-2}{\\prime}}"));

  const dbl = buildAnnotatedRenderTex(buildMathTree("f''(x)"));
  assert.equal(dbl.ok, true);
  assert.ok(
    dbl.tex.includes(
      "^{\\class{mjx-sl-o mjx-sl-id-2}{\\prime}\\class{mjx-sl-o mjx-sl-id-3}{\\prime}}"
    )
  );

  const primeSup = buildAnnotatedRenderTex(buildMathTree("f'^{2}"));
  assert.equal(primeSup.ok, true);
  assert.ok(primeSup.tex.includes("^{\\class{mjx-sl-o mjx-sl-id-2}{\\prime}\\class{mjx-sl-sc mjx-sl-sc-3}{"));

  const primeSub = buildAnnotatedRenderTex(buildMathTree("f'_{1}(x)"));
  assert.equal(primeSub.ok, true);
  assert.ok(primeSub.tex.includes("^{\\class{mjx-sl-o mjx-sl-id-2}{\\prime}}_{\\class{mjx-sl-sc mjx-sl-sc-3}{"));

  const subPrime = buildAnnotatedRenderTex(buildMathTree("f_{1}'(x)"));
  assert.equal(subPrime.ok, true);
  assert.ok(subPrime.tex.includes("}^{\\class{mjx-sl-o mjx-sl-id-4}{\\prime}}"));
});

test("renders \\text nested brackets/scripts, \\not compounds, sized delims, \\middle|, \\color switches, and braceless command scripts without raw error boxes", () => {
  const textDelim = buildAnnotatedRenderTex(buildMathTree("\\text{f(a b)}"));
  assert.equal(textDelim.ok, true);
  assert.ok(textDelim.tex.includes("mjx-sl-sp-3-0-9}{\\ }"));

  const textGroup = buildAnnotatedRenderTex(buildMathTree("\\text{{a b}}"));
  assert.equal(textGroup.ok, true);
  assert.ok(textGroup.tex.includes("mjx-sl-sp-2-0-8}{\\ }"));

  const textUnderscore = buildAnnotatedRenderTex(buildMathTree("\\text{foo_1 foo_{2} don't}"));
  assert.equal(textUnderscore.ok, true);
  assert.equal(textUnderscore.tex.includes("mjx-sl-sc"), false);
  assert.ok(textUnderscore.tex.includes("{\\_}"));

  const notRel = buildAnnotatedRenderTex(buildMathTree("a \\not= b \\not\\in c \\not∈ d"));
  assert.equal(notRel.ok, true);
  assert.ok(notRel.tex.includes("{\\not=}"));
  assert.ok(notRel.tex.includes("{\\not\\in}"));
  assert.equal(notRel.tex.includes("mjx-sl-raw"), false);

  const sized = buildAnnotatedRenderTex(buildMathTree("\\bigl( x \\bigr) + \\bigm| + \\left( a \\middle| b \\right)"));
  assert.equal(sized.ok, true);
  assert.equal(sized.tex.includes("mjx-sl-raw"), false);
  assert.ok(sized.tex.includes("{\\bigl(}"));
  assert.ok(sized.tex.includes("{\\bigr)}"));
  assert.ok(sized.tex.includes("{\\bigm|}"));
  assert.ok(sized.tex.includes("\\middle| "));

  const colorSwitch = buildAnnotatedRenderTex(buildMathTree("\\color{red} x + y"));
  assert.equal(colorSwitch.ok, true);
  assert.equal(colorSwitch.tex.includes("mjx-sl-raw"), false);
  assert.ok(colorSwitch.tex.startsWith("\\color{red} \\class{mjx-sl-o "));

  const cmdScript = buildAnnotatedRenderTex(buildMathTree("a_\\mathbb{R} + e^\\frac{1}{2}"));
  assert.equal(cmdScript.ok, true);
  assert.equal(cmdScript.tex.includes("mjx-sl-raw"), false);
  assert.ok(cmdScript.tex.includes("_{\\class{mjx-sl-sc "));
  assert.ok(cmdScript.tex.includes("^{\\class{mjx-sl-sc "));
});

test("keeps raw non-math command slots verbatim across spacing, color, box, link, and label commands", () => {
  const issue3 = buildAnnotatedRenderTex(
    buildMathTree("\\begin{align}\n&可知：h=\\frac{13-1}{2}=6,\\frac{h}{2}=3\\xRightarrow{ \\hspace{2em} }\n\\end{align}")
  );
  assert.equal(issue3.ok, true);
  assert.match(issue3.tex, /\\class\{mjx-sl-o mjx-sl-id-\d+\}\{\\hspace\{2em\}\}/);

  const rawCases: Array<[string, string]> = [
    ["\\hspace{ 2em }", "\\hspace{ 2em }"],
    ["\\rule[1pt]{1em}{2pt}", "\\rule[1pt]{1em}{2pt}"],
    ["\\textcolor[rgb]{1,0,0}{x}", "\\textcolor[rgb]{1,0,0}{\\class{"],
    ["\\fcolorbox{red}{yellow}{x}", "\\fcolorbox{red}{yellow}{\\class{"],
    ["\\colorbox{yellow}{x}", "\\colorbox{yellow}{\\class{"],
    ["\\class{mycls}{x}", "\\class{mycls}{\\class{"],
    ["\\style{color:red}{x}", "\\style{color:red}{\\class{"],
    ["\\cssId{id_1}{x}", "\\cssId{id_1}{\\class{"],
    ["\\bbox[5px,border:1px solid]{x}", "\\bbox[5px,border:1px solid]{\\class{"],
    ["\\href{https://a.com/x_1}{x}", "\\href{https://a.com/x_1}{\\class{"],
    ["\\smash[t]{\\frac{1}{2}}", "\\smash[t]{\\class{"],
    ["\\unicode[Times]{x2014}", "\\unicode[Times]{x2014}"],
    ["\\eqref{eq_1}", "\\eqref{eq_1}"],
    ["\\ref{eq_1}", "\\ref{eq_1}"],
    ["\\label{eq_1}", "\\label{eq_1}"],
  ];
  for (const [src, expected] of rawCases) {
    const res = buildAnnotatedRenderTex(buildMathTree(src));
    assert.equal(res.ok, true, `Expected ok for ${src}`);
    assert.ok(res.tex.includes(expected), `Expected ${res.tex} to include ${expected}`);
  }

  // Bare incomplete \hspace is treated as safe literal text rather than crashing MathJax,
  // while braceless TeX primitive `\kern 2pt` is NOT marked incomplete.
  const bareHspace = buildAnnotatedRenderTex(buildMathTree("\\hspace"));
  assert.equal(bareHspace.ok, true);
  assert.ok(bareHspace.tex.includes("mjx-sl-raw"));

  const bracelessKern = buildAnnotatedRenderTex(buildMathTree("a \\kern 2pt b"));
  assert.equal(bracelessKern.ok, true);
  assert.equal(bracelessKern.tex.includes("mjx-sl-raw"), false);
});

test("[3.4] escapes bare & inside braceless scripts via wrapRawLiteral instead of emitting bare &", () => {
  for (const src of ["a_&b", "\\begin{cases} a_&c \\end{cases}", "f'^&"]) {
    const res = buildAnnotatedRenderTex(buildMathTree(src));
    assert.equal(res.ok, true, `Expected ok for ${src}`);
    assert.ok(res.tex.includes("\\text{\\texttt{\\&}}"), `Expected escaped & in ${res.tex}`);
    assert.equal(
      /\\class\{[^}]*mjx-sl-sc[^}]*\}\{&\}/.test(res.tex),
      false,
      `Must never emit bare & inside script class: ${res.tex}`
    );
  }
});

test("[3.7] findUnsafeVisualCommand skips text and raw slots while still rejecting math-mode unsafe commands", () => {
  for (const safe of [
    "\\text{\\def}",
    "\\frac{\\text{\\over}}{x}",
    "\\label{\\def}",
    "\\text{\\newcommand{\\foo}{1}}",
  ]) {
    const tree = buildMathTree(safe);
    assert.equal(canRenderVisualTree(tree), true, `Expected safe visual tree for ${safe}`);
    assert.equal(buildAnnotatedRenderTex(tree).ok, true, `Expected ok render for ${safe}`);
  }

  for (const unsafe of ["\\def\\foo{1}", "{a \\over b}", "\\newcommand{\\foo}{1}"]) {
    const tree = buildMathTree(unsafe);
    assert.equal(canRenderVisualTree(tree), false, `Expected fallback for ${unsafe}`);
    assert.equal(buildAnnotatedRenderTex(tree).ok, false, `Expected fallback render for ${unsafe}`);
  }
});

test("[P-08/VM-09] renders starred commands (\\operatorname*, \\hspace*) natively without mjx-sl-raw", () => {
  const opRendered = buildAnnotatedRenderTex(buildMathTree("\\operatorname*{argmax}"));
  assert.equal(opRendered.ok, true);
  assert.equal(opRendered.tex.includes("mjx-sl-raw"), false);
  assert.equal(opRendered.tex.includes("\\operatorname*{"), true);

  const hsRendered = buildAnnotatedRenderTex(buildMathTree("\\hspace*{1em}"));
  assert.equal(hsRendered.ok, true);
  assert.equal(hsRendered.tex.includes("mjx-sl-raw"), false);
  assert.equal(hsRendered.tex.includes("\\hspace*{1em}"), true);
});

test("[P-03] omits math-mode % comments from single-line annotated TeX output", () => {
  const rendered = buildAnnotatedRenderTex(buildMathTree("a % |\\n+ |b|"));
  assert.equal(rendered.ok, true);
  assert.equal(rendered.tex.includes("%"), false);
});

test("[BUG 6 / VM-01] preserves whitelisted escaped words in \\text{} without double-escaping while escaping bare symbols", () => {
  const res = buildAnnotatedRenderTex(buildMathTree("\\text{50\\% 与 \\$5 \\& \\_ \\# \\{ \\}}"));
  assert.equal(res.ok, true);
  assert.ok(res.tex.includes("{\\%}"), `Expected single-escaped \\% in ${res.tex}`);
  assert.ok(res.tex.includes("{\\$}"), `Expected single-escaped \\$ in ${res.tex}`);
  assert.equal(res.tex.includes("\\textbackslash{}\\%"), false, `Must not double-escape \\%: ${res.tex}`);
  assert.equal(res.tex.includes("\\textbackslash{}\\$"), false, `Must not double-escape \\$: ${res.tex}`);

  const bareUnderscore = buildAnnotatedRenderTex(buildMathTree("\\text{foo_1}"));
  assert.equal(bareUnderscore.ok, true);
  assert.ok(bareUnderscore.tex.includes("{\\_}"));
});

test("[BUG 6 / VM-03] catches unsafe block commands inside braceless scripts and degrades bare \\not / x_\\middle|", () => {
  for (const unsafe of ["x_\\over", "x_\\def", "x_\\choose", "f'^\\over"]) {
    const tree = buildMathTree(unsafe);
    assert.equal(canRenderVisualTree(tree), false, `Expected fallback for ${unsafe}`);
    assert.equal(buildAnnotatedRenderTex(tree).ok, false, `Expected ok:false for ${unsafe}`);
  }

  for (const degraded of ["x_\\middle|", "x_\\not", "a + \\not", "a \\middle| b"]) {
    const res = buildAnnotatedRenderTex(buildMathTree(degraded));
    assert.equal(res.ok, true, `Expected safe render for ${degraded}`);
    assert.ok(res.tex.includes("mjx-sl-raw"), `Expected mjx-sl-raw degradation for ${degraded}: ${res.tex}`);
  }
});

test("[BUG 6 / VM-04 & VM-10] unwraps \\color in \\text{}, keeps math brackets raw in \\text{}, and emits Unicode delims literally", () => {
  const colorText = buildAnnotatedRenderTex(buildMathTree("\\text{\\color{red}hi}"));
  assert.equal(colorText.ok, true);
  assert.equal(/\\class\{[^}]*\}\{\\color\{red\}\}/.test(colorText.tex), false, `Must not wrap \\color in \\class: ${colorText.tex}`);
  assert.ok(colorText.tex.includes("\\color{red} "));

  const onlyColorText = buildAnnotatedRenderTex(buildMathTree("\\text{\\color{red}}"));
  assert.equal(onlyColorText.ok, true);
  assert.ok(onlyColorText.tex.includes("mjx-sl-ph"), `Expected placeholder in \\text{\\color{red}}: ${onlyColorText.tex}`);

  const unicodeDelim = buildAnnotatedRenderTex(buildMathTree("\\text{⟨a⟩}"));
  assert.equal(unicodeDelim.ok, true);
  assert.ok(unicodeDelim.tex.includes("{⟨}") && unicodeDelim.tex.includes("{⟩}"), `Expected literal Unicode delims: ${unicodeDelim.tex}`);
  assert.equal(unicodeDelim.tex.includes("\\langle"), false, `Must not emit math-only \\langle in \\text{}: ${unicodeDelim.tex}`);

  const mathInText = buildAnnotatedRenderTex(buildMathTree("\\text{\\frac{1}{2}}"));
  assert.equal(mathInText.ok, true);
  assert.equal(mathInText.tex.includes("\\frac{"), false, `Must render math-only \\frac as literal inside \\text{}: ${mathInText.tex}`);
});

test("[BUG 6 / VM-05] emits placeholders for modifier-only math slots and single-row \\hline environments", () => {
  for (const src of [
    "\\frac{\\color{red}}{b}",
    "\\frac{\\displaystyle}{b}",
    "x_{\\color{red}}",
    "\\color{red}",
    "\\begin{aligned}\\hline\\end{aligned}",
    "\\left(\\middle|\\right)",
  ]) {
    const res = buildAnnotatedRenderTex(buildMathTree(src));
    assert.equal(res.ok, true, `Expected ok render for ${src}`);
    assert.ok(res.tex.includes("mjx-sl-ph"), `Expected placeholder for ${src}: ${res.tex}`);
  }
});

test("[BUG 6 / VM-11] sanitizes user \\class{mjx-sl-*} attributes without touching normal user classes", () => {
  const spoof = buildAnnotatedRenderTex(buildMathTree("\\class{mjx-sl-o mjx-sl-id-3}{a}"));
  assert.equal(spoof.ok, true);
  assert.ok(spoof.tex.includes("\\class{mjx-user-mjx-sl-o mjx-user-mjx-sl-id-3}{"));

  const normal = buildAnnotatedRenderTex(buildMathTree("\\class{mycls}{a}"));
  assert.equal(normal.ok, true);
  assert.ok(normal.tex.includes("\\class{mycls}{"));
});

test("[PLAN 115 / BUG-79] emits \\tag/\\tag* unwrapped in math mode and degrades \\tag inside \\text{} to literal text", () => {
  for (const [src, rawTag] of [
    ["x = 1 \\tag{1}", "\\tag{1} "],
    ["x = 1 \\tag*{*}", "\\tag*{*} "],
  ] as const) {
    const tree = buildMathTree(src);
    const tagObj = tree.roots[tree.roots.length - 1];
    assert.equal(isTagCommandBracket(tagObj), true);
    assert.equal(isInvisibleModifier(tagObj), true);

    const res = buildAnnotatedRenderTex(tree);
    assert.equal(res.ok, true);
    assert.equal(res.tex.includes("mjx-sl-raw"), false);
    assert.equal(/\\class\{[^}]*\}\{\\tag/.test(res.tex), false, `Must not wrap \\tag in \\class: ${res.tex}`);
    assert.ok(res.tex.includes(rawTag), `Expected unwrapped ${rawTag} in ${res.tex}`);
  }

  // Incomplete bare `\tag` degrades cleanly to raw literal
  const bareTag = buildAnnotatedRenderTex(buildMathTree("x \\tag"));
  assert.equal(bareTag.ok, true);
  assert.ok(bareTag.tex.includes("mjx-sl-raw"));

  // `\tag` / `\tag*` inside `\text{...}` must NOT emit unwrapped `\tag` inside `\text{}`
  for (const src of ["\\text{\\tag{1}}", "\\text{\\tag*{*}}"]) {
    const res = buildAnnotatedRenderTex(buildMathTree(src));
    assert.equal(res.ok, true);
    assert.ok(res.tex.includes("\\textbackslash{}tag"), `Expected escaped literal in ${res.tex}`);
    assert.equal(res.tex.includes("\\tag{"), false, `Must not emit raw \\tag inside \\text{}: ${res.tex}`);
    assert.equal(res.tex.includes("\\tag*{"), false, `Must not emit raw \\tag* inside \\text{}: ${res.tex}`);
  }
});
