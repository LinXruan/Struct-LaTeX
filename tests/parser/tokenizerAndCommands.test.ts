import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyAutoDelimEditsToString,
  resolveAutoDelimSizing,
} from "../../src/parser/autoDelimResolver";
import { buildMathTree } from "../../src/parser/builder";
import {
  COMMAND_SIGNATURES,
  ENV_MANDATORY_HEADER_ARGS,
  isTextModeCommand,
} from "../../src/parser/commandTable";
import { resolveStructuralDelete } from "../../src/parser/deleteResolver";
import { collectRainbowBracketSpans } from "../../src/parser/rainbowResolver";
import { tokenizeMath } from "../../src/parser/tokenizer";
import { buildAnnotatedRenderTex } from "../../src/visual/renderTexBuilder";

function rainbowPairs(source: string): Array<[string, number]> {
  const tree = buildMathTree(source);
  return collectRainbowBracketSpans(tree).map((s) => [source.slice(s.from, s.to), s.depth]);
}

function deleteAtCaret(pattern: string): { result: string; intercepted: boolean } {
  const pos = pattern.indexOf("▮");
  assert.notEqual(pos, -1, `Missing caret in: ${pattern}`);
  const src = pattern.slice(0, pos) + pattern.slice(pos + 1);
  const tree = buildMathTree(src);
  const span = resolveStructuralDelete(tree, pos);
  if (!span) {
    const from = Math.max(0, pos - 1);
    return { result: src.slice(0, from) + "▮" + src.slice(pos), intercepted: false };
  }
  return { result: src.slice(0, span.from) + "▮" + src.slice(span.to), intercepted: true };
}

describe("Batch 1 [1.1] — Align Break Optional Spacing (`\\\\[4pt]`, `\\\\*[4pt]`)", () => {
  it("absorbs single-line optional spacing and starred forms into a single align_break word", () => {
    const src = "a \\\\[4pt] b";
    const tree = buildMathTree(src);
    assert.equal(tree.roots.length, 3);
    assert.equal(tree.roots[1].kind, "word");
    if (tree.roots[1].kind === "word") {
      assert.equal(tree.roots[1].text, "\\\\[4pt]");
    }
    assert.equal(tree.allObjects.some((o) => o.kind === "bracket"), false);
    assert.deepEqual(collectRainbowBracketSpans(tree), []);

    // Backspace after `\\[4pt] ` removes the entire align break word, not `[4pt]` alone
    assert.deepEqual(deleteAtCaret("a \\\\[4pt] ▮b"), { result: "a ▮b", intercepted: true });
    assert.deepEqual(deleteAtCaret("a \\\\[4pt] ▮"), { result: "a▮", intercepted: true });
    assert.equal(deleteAtCaret("a \\\\[▮4pt] b").intercepted, false);

    // Visual renderTex keeps `\\[4pt]` unwrapped for MathJax
    const rendered = buildAnnotatedRenderTex(tree);
    assert.equal(rendered.ok, true);
    assert.ok(rendered.tex.includes("\\\\[4pt] "), `Expected raw align break in: ${rendered.tex}`);

    // Starred, spaced, macro-length, empty, and relation+`&` forms
    for (const [sample, expectedText] of [
      ["a \\\\*[4pt] b", "\\\\*[4pt]"],
      ["a \\\\* b", "\\\\*"],
      ["a \\\\ [4pt] b", "\\\\ [4pt]"],
      ["a \\\\[\\jot] b", "\\\\[\\jot]"],
      ["a \\\\[] b", "\\\\[]"],
      ["a \\\\[4pt] =& b", "\\\\[4pt] =&"],
      ["a \\\\*[4pt] =& b", "\\\\*[4pt] =&"],
      ["a \\\\* =& b", "\\\\* =&"],
      ["a \\\\ =& b", "\\\\ =&"],
    ] as const) {
      const tokens = tokenizeMath(sample);
      const brk = tokens.find((t) => t.kind === "align_break");
      assert.ok(brk, `Missing align_break for ${sample}`);
      assert.equal(brk.text, expectedText, `Sample: ${sample}`);
      assert.deepEqual(collectRainbowBracketSpans(buildMathTree(sample)), [], `Sample: ${sample}`);
    }
  });

  it("does not cross newlines or swallow invalid/nested bracket expressions after `\\\\`", () => {
    const nextLineInterval = "a \\\\\n[0, 1]";
    const intervalTree = buildMathTree(nextLineInterval);
    assert.equal(intervalTree.roots[1].kind, "word");
    if (intervalTree.roots[1].kind === "word") {
      assert.equal(intervalTree.roots[1].text, "\\\\");
    }
    assert.equal(intervalTree.roots[2].kind, "bracket");
    assert.deepEqual(rainbowPairs(nextLineInterval), [
      ["[", 0],
      ["]", 0],
    ]);

    const starredNextLine = "a \\\\*\n[0, 1]";
    const starredTokens = tokenizeMath(starredNextLine);
    assert.equal(starredTokens.find((t) => t.kind === "align_break")?.text, "\\\\*");
    assert.equal(buildMathTree(starredNextLine).roots[2].kind, "bracket");

    for (const bad of [
      "a \\\\[4pt\n] b",
      "a \\\\[4pt\r\n] b",
      "a \\\\[4pt",
      "a \\\\[a[b]] b",
      "a \\\\[{a}] b",
      "a \\\\[a&b] b",
      "a \\\\[a\\\\b] b",
      "a \\\\[\\] b",
    ]) {
      const brk = tokenizeMath(bad).find((t) => t.kind === "align_break");
      assert.equal(brk?.text, "\\\\", `Should not absorb optional arg in: ${JSON.stringify(bad)}`);
    }
  });
});

describe("Batch 1 [1.8] — Newlines After Prefixed Delimiters and Environments", () => {
  it("parses `\\left`, `\\right`, `\\middle`, sized delimiters, and `\\begin`/`\\end` across newlines", () => {
    const leftTree = buildMathTree("\\left\n(x\\right)");
    assert.equal(leftTree.roots.length, 1);
    assert.equal(leftTree.roots[0].kind, "bracket");
    if (leftTree.roots[0].kind === "bracket") {
      assert.equal(leftTree.roots[0].subtype, "delim");
      assert.equal(leftTree.roots[0].slots[0].children.length, 1);
    }
    assert.deepEqual(rainbowPairs("\\left\n(x\\right)"), [
      ["\\left\n(", 0],
      ["\\right)", 0],
    ]);
    assert.deepEqual(deleteAtCaret("\\left\n(x\\right)▮"), { result: "▮", intercepted: true });

    const envTree = buildMathTree("\\begin\n{pmatrix} a \\end\n{pmatrix}");
    assert.equal(envTree.roots.length, 1);
    assert.equal(envTree.roots[0].kind, "bracket");
    if (envTree.roots[0].kind === "bracket") {
      assert.equal(envTree.roots[0].subtype, "env");
      assert.equal(envTree.roots[0].name, "pmatrix");
      assert.equal(envTree.roots[0].slots[0].children.length, 1);
    }

    const sizedTree = buildMathTree("\\bigl\n( x \\bigr)");
    assert.equal(sizedTree.roots.length, 1);
    assert.equal(sizedTree.roots[0].kind, "bracket");
    if (sizedTree.roots[0].kind === "bracket") {
      assert.equal(sizedTree.roots[0].subtype, "delim");
    }

    const crlfTree = buildMathTree("\\left\r\n(\n a \\middle\n| b \\right\r\n)");
    assert.equal(crlfTree.roots.length, 1);
    assert.equal(crlfTree.roots[0].kind, "bracket");
    if (crlfTree.roots[0].kind === "bracket") {
      const midWord = crlfTree.roots[0].slots[0].children.find(
        (c) => c.kind === "word" && c.text === "\\middle\n|"
      );
      assert.ok(midWord, "Expected `\\middle\\n|` word inside bracket");
    }

    // `tryReadNotCompound` still stays single-line
    const notTokens = tokenizeMath("\\not\n=");
    assert.equal(notTokens[0].text, "\\not");
  });
});

describe("Batch 1 [1.10] — Standalone `\\lvert...\\rvert` and `\\lVert...\\rVert`", () => {
  it("parses standalone vert/Vert delimiters as paired delim brackets without expanding autoDelim", () => {
    for (const [src, open, close] of [
      ["\\lvert x \\rvert", "\\lvert", "\\rvert"],
      ["\\lVert x \\rVert", "\\lVert", "\\rVert"],
    ] as const) {
      const tree = buildMathTree(src);
      assert.equal(tree.roots.length, 1);
      assert.equal(tree.roots[0].kind, "bracket");
      if (tree.roots[0].kind === "bracket") {
        assert.equal(tree.roots[0].subtype, "delim");
      }
      assert.deepEqual(rainbowPairs(src), [
        [open, 0],
        [close, 0],
      ]);
      assert.deepEqual(deleteAtCaret(`${src}▮`), { result: "▮", intercepted: true });
    }

    assert.deepEqual(rainbowPairs("\\lVert \\lvert x \\rvert \\rVert"), [
      ["\\lVert", 0],
      ["\\lvert", 1],
      ["\\rvert", 1],
      ["\\rVert", 0],
    ]);

    // Mismatched pair does not cross-pair
    assert.equal(buildMathTree("\\lvert x \\rVert").allObjects.some((o) => o.kind === "bracket"), false);

    // Outer plain `(...)` detects nested `\lvert...\rvert` and expands, while `\lvert...\rvert` stays plain
    const expr = "(\\lvert \\sum \\rvert)";
    const edits = resolveAutoDelimSizing(buildMathTree(expr), expr.length - 1, "expand");
    assert.equal(applyAutoDelimEditsToString(expr, edits), "\\left(\\lvert \\sum \\rvert\\right)");
  });
});

describe("Batch 1 [1.3] — `flalign` Does Not Absorb Body `{...}` as Mandatory Header", () => {
  it("keeps `{a+b}` as a body child inside `flalign` while preserving `array`/`alignat` headers", () => {
    assert.equal(ENV_MANDATORY_HEADER_ARGS.has("flalign"), false);

    const src = "\\begin{flalign} {a+b} & = c \\end{flalign}";
    const tree = buildMathTree(src);
    assert.equal(tree.roots.length, 1);
    const env = tree.roots[0];
    assert.equal(env.kind, "bracket");
    if (env.kind === "bracket") {
      assert.equal(env.slots[0].openCoreTo, "\\begin{flalign}".length);
      const firstChild = env.slots[0].children[0];
      assert.equal(firstChild.kind, "bracket");
      if (firstChild.kind === "bracket") {
        assert.equal(firstChild.subtype, "group");
        assert.equal(src.slice(firstChild.coreFrom, firstChild.coreTo), "{a+b}");
      }
      assert.ok(tree.allObjects.includes(firstChild));
    }
    assert.deepEqual(rainbowPairs(src), [
      ["{", 0],
      ["}", 0],
    ]);

    // True header-argument environments still absorb their mandatory `{...}` header
    const arrayTree = buildMathTree("\\begin{array}{cc} a & b \\end{array}");
    if (arrayTree.roots[0].kind === "bracket") {
      assert.equal(arrayTree.roots[0].slots[0].openCoreTo, "\\begin{array}{cc}".length);
    }
  });
});

describe("Batch 1 [1.11] — Text-Mode Command Declarations & `isTextModeCommand`", () => {
  const textCommands = [
    "\\text",
    "\\textrm",
    "\\textbf",
    "\\textit",
    "\\texttt",
    "\\textsf",
    "\\textnormal",
    "\\textsc",
    "\\textsl",
    "\\textup",
    "\\textmd",
    "\\mbox",
    "\\hbox",
  ];

  it("declares all standard text-mode commands with TEXT1 and preserves interior spaces", () => {
    for (const cmd of textCommands) {
      assert.equal(isTextModeCommand(cmd), true, `Expected isTextModeCommand(${cmd}) === true`);
      const src = `${cmd}{a b}`;
      const tree = buildMathTree(src);
      assert.equal(tree.roots.length, 1);
      const node = tree.roots[0];
      assert.equal(node.kind, "bracket");
      if (node.kind === "bracket") {
        assert.equal(node.slots[0].textMode, true, `Expected textMode slot for ${cmd}`);
        const firstAtom = node.slots[0].children[0];
        assert.equal(firstAtom.to, firstAtom.coreTo, `Space should not merge into 'a' in ${cmd}`);
      }
      assert.deepEqual(buildMathTree(`${cmd}{a | b} + |c|`).oddBarSpans, []);
      assert.equal(deleteAtCaret(`${cmd}{a ▮b}`).intercepted, false);
    }

    for (const nonText of ["\\frac", "\\textcolor", "\\enclose", "\\raisebox", "\\mathbf", "\\unknown"]) {
      assert.equal(isTextModeCommand(nonText), false, `Expected isTextModeCommand(${nonText}) === false`);
    }
  });
});

describe("Batch 1 [1.4] — Ordered Command Signatures (`\\enclose`, `\\raisebox`, Shared Matcher)", () => {
  it("parses `\\enclose` and `\\raisebox` with optional `[...]` after mandatory `{...}`", () => {
    const cases: Array<{ src: string; name: string; modes: Array<"raw" | "math"> }> = [
      { src: "\\enclose{circle}[padding:2px]{x}", name: "\\enclose", modes: ["raw", "raw", "math"] },
      { src: "\\enclose{circle}{x}", name: "\\enclose", modes: ["raw", "math"] },
      { src: "\\raisebox{1pt}{x}", name: "\\raisebox", modes: ["raw", "math"] },
      { src: "\\raisebox{1pt}[2pt]{x}", name: "\\raisebox", modes: ["raw", "raw", "math"] },
      { src: "\\raisebox{1pt}[2pt][3pt]{x}", name: "\\raisebox", modes: ["raw", "raw", "raw", "math"] },
    ];

    for (const tc of cases) {
      const tree = buildMathTree(tc.src);
      assert.equal(tree.roots.length, 1, `Expected single cmd bracket for ${tc.src}`);
      const node = tree.roots[0];
      assert.equal(node.kind, "bracket");
      if (node.kind === "bracket") {
        assert.equal(node.subtype, "cmd");
        assert.equal(node.name, tc.name);
        assert.equal(node.slots.length, tc.modes.length);
        for (let i = 0; i < tc.modes.length; i++) {
          assert.equal(Boolean(node.slots[i].raw), tc.modes[i] === "raw", `${tc.src} slot ${i}`);
        }
      }
      assert.deepEqual(deleteAtCaret(`${tc.src}▮`), { result: "▮", intercepted: true });
      const rendered = buildAnnotatedRenderTex(tree);
      assert.equal(rendered.ok, true);
    }

    // Mandatory counts stay accurate
    assert.equal(COMMAND_SIGNATURES.get("\\enclose")?.mandatory, 2);
    assert.equal(COMMAND_SIGNATURES.get("\\raisebox")?.mandatory, 2);
    assert.equal(COMMAND_SIGNATURES.get("\\fcolorbox")?.mandatory, 3);
    assert.equal(COMMAND_SIGNATURES.get("\\sqrt")?.mandatory, 1);

    // Rejects excess optional brackets and mixed `[a)` brackets
    assert.equal(buildMathTree("\\raisebox{1pt}[2pt][3pt][4pt]{x}").roots[0].kind, "word");
    assert.equal(buildMathTree("\\enclose{circle}[a){x}").roots[0].kind, "word");
  });

  it("skips raw/text slots and scans math slots accurately during Pass-2 bar matching", () => {
    for (const src of [
      "\\enclose{circle}[a|b]{|x|}",
      "\\raisebox{1pt}[a|b][c|d]{|x|}",
      "\\textcolor[rgb|1]{1,0,0}{|x|}",
      "\\fcolorbox[rgb]{1|0}{0|1}{|x|}",
      "\\smash[t|b]{|x|}",
      "\\bbox[border:1px|solid]{|x|}",
    ]) {
      const tree = buildMathTree(src);
      assert.deepEqual(tree.oddBarSpans, [], `Unexpected oddBarSpans for ${src}`);
      assert.equal(tree.roots.length, 1);
      const node = tree.roots[0];
      assert.equal(node.kind, "bracket");
      if (node.kind === "bracket") {
        const mathSlot = node.slots[node.slots.length - 1];
        assert.equal(mathSlot.children.length, 1);
        assert.equal(mathSlot.children[0].kind, "bracket");
      }
    }

    // No rainbow brackets leak from raw slot `a|b` while `|x|` inside math slot is depth 1
    assert.deepEqual(rainbowPairs("\\enclose{circle}[a|b]{|x|}"), [
      ["{", 0],
      ["}", 0],
      ["[", 0],
      ["]", 0],
      ["{", 0],
      ["|", 1],
      ["|", 1],
      ["}", 0],
    ]);

    // Partial/incomplete command still skips matched raw slots without leaking oddBarSpans
    const partial = buildMathTree("\\enclose{circle}[a|b] + |x|");
    assert.deepEqual(partial.oddBarSpans, []);
    const partialNorm = partial.roots[partial.roots.length - 1];
    assert.equal(partialNorm.kind, "bracket");
  });
});
