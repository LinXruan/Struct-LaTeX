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
import {
  applyControlWordSeamSpacing,
  isEndingInMathComment,
  isPosInNonMathScope,
  isPosInRawSlot,
} from "../../src/parser/lexicalSeam";
import { collectRainbowBracketSpans } from "../../src/parser/rainbowResolver";
import {
  endsWithControlWord,
  extractTrailingControlWord,
  hasRenderableMathContent,
  tokenizeMath,
  wouldMergeControlWord,
} from "../../src/parser/tokenizer";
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
        assert.equal(node.slots[0].mode, "text", `Expected text slot mode for ${cmd}`);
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
          assert.equal(node.slots[i].mode, tc.modes[i], `${tc.src} slot ${i}`);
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

describe("BUG 2 — Lexer, Star Commands, Env Headers & SlotMode Inheritance (P-02/P-03/P-05/P-07/P-08/P-09)", () => {
  it("[P-02] preserves UTF-16 surrogate pairs and CRLF in readControlSequence", () => {
    const bbA = "\uD835\uDD38";
    const t1 = tokenizeMath(`\\${bbA}`);
    assert.equal(t1.length, 1);
    assert.equal(t1[0].kind, "command");
    assert.equal(t1[0].text, `\\${bbA}`);
    assert.equal(t1[0].to, 3);

    const t2 = tokenizeMath(`\\not\\${bbA}`);
    assert.equal(t2.length, 1);
    assert.equal(t2[0].kind, "command");
    assert.equal(t2[0].text, `\\not\\${bbA}`);

    const t3 = tokenizeMath("\\\r\na");
    assert.equal(t3.length, 2);
    assert.equal(t3[0].kind, "command");
    assert.equal(t3[0].text, "\\\r\n");
    assert.equal(t3[1].text, "a");
  });

  it("[P-03] treats unescaped % in math mode as non-pairing comment trivia while preserving \\% and text/raw %", () => {
    const pipeTree = buildMathTree("a % |\n+ |b|");
    assert.deepEqual(pipeTree.oddBarSpans, []);
    const lastRoot = pipeTree.roots[pipeTree.roots.length - 1];
    assert.equal(lastRoot.kind, "bracket");
    assert.equal(pipeTree.roots[0].to <= 2, true, "preceding object must not absorb across comment");

    const envSrc = "\\begin{aligned}\na &= b % \\end{aligned}\n\\\\ c &= d\n\\end{aligned}";
    const envTree = buildMathTree(envSrc);
    assert.equal(envTree.roots.length, 1);
    assert.equal(envTree.roots[0].kind, "bracket");
    assert.equal(envTree.roots[0].to, envSrc.length);

    const delimSrc = "\\left( x % \\right)\n+ y \\right)";
    const delimTree = buildMathTree(delimSrc);
    assert.equal(delimTree.roots.length, 1);
    assert.equal(delimTree.roots[0].kind, "bracket");
    assert.equal(delimTree.roots[0].to, delimSrc.length);

    const escaped = tokenizeMath("a \\% |b|");
    assert.equal(escaped.some((t) => t.kind === "comment"), false);
    assert.equal(buildMathTree("a \\% |b|").roots.some((o) => o.kind === "bracket"), true);

    const textPct = buildMathTree("\\text{100% ok}");
    assert.equal(textPct.roots.length, 1);
    assert.equal(textPct.roots[0].kind, "bracket");
    const hrefPct = buildMathTree("\\href{https://example.com/a%20b}{link}");
    assert.equal(hrefPct.roots.length, 1);
    assert.equal(hrefPct.roots[0].kind, "bracket");
  });

  it("[P-05] inherits text mode into nested command slots while keeping raw slots raw", () => {
    const tree = buildMathTree("\\text{\\textcolor{red}{a b}}");
    assert.equal(tree.roots.length, 1);
    const outer = tree.roots[0];
    assert.equal(outer.kind, "bracket");
    if (outer.kind === "bracket") {
      assert.equal(outer.slots[0].mode, "text");
      const inner = outer.slots[0].children[0];
      assert.equal(inner.kind, "bracket");
      if (inner.kind === "bracket") {
        assert.equal(inner.slots[0].mode, "raw");
        assert.equal(inner.slots[1].mode, "text");
        const firstAtom = inner.slots[1].children[0];
        assert.equal(firstAtom.to, firstAtom.coreTo, "space must not merge into atom in inherited text slot");
      }
    }
    assert.equal(deleteAtCaret("\\text{\\textcolor{red}{a ▮b}}").intercepted, false);
    assert.equal(deleteAtCaret("\\text{\\underline{a ▮b}}").intercepted, false);
    assert.equal(deleteAtCaret("\\text{\\emph{a ▮b}}").intercepted, false);
  });

  it("[P-07/P-09] calibrates ENV_OPTIONAL_HEADER_ARGS and ENV_MANDATORY_HEADER_ARGS", () => {
    const bmat = buildMathTree("\\begin{bmatrix}[t] & 1 \\\\ 2 & 3 \\end{bmatrix}");
    assert.equal(bmat.roots.length, 1);
    if (bmat.roots[0].kind === "bracket") {
      const body = bmat.source.slice(bmat.roots[0].slots[0].bodyFrom, bmat.roots[0].slots[0].bodyTo);
      assert.equal(body.startsWith("[t]"), true);
    }
    const casesTree = buildMathTree("\\begin{cases}[c] & x \\end{cases}");
    if (casesTree.roots[0].kind === "bracket") {
      const body = casesTree.source.slice(casesTree.roots[0].slots[0].bodyFrom, casesTree.roots[0].slots[0].bodyTo);
      assert.equal(body.startsWith("[c]"), true);
    }

    const alignedat = buildMathTree("\\begin{alignedat}[t]{2}a &= b\\end{alignedat}");
    if (alignedat.roots[0].kind === "bracket") {
      const body = alignedat.source.slice(alignedat.roots[0].slots[0].bodyFrom, alignedat.roots[0].slots[0].bodyTo);
      assert.equal(body.startsWith("a"), true);
    }

    const subarray = buildMathTree("\\begin{subarray}{c|c} a \\\\ b \\end{subarray}");
    assert.deepEqual(subarray.oddBarSpans, []);
  });

  it("[P-08] parses starred commands \\operatorname*, \\hspace*, \\vspace* as BracketObject(cmd)", () => {
    const opTree = buildMathTree("\\operatorname*{argmax}");
    assert.equal(opTree.roots.length, 1);
    const opNode = opTree.roots[0];
    assert.equal(opNode.kind, "bracket");
    if (opNode.kind === "bracket") {
      assert.equal(opNode.subtype, "cmd");
      assert.equal(opNode.name, "\\operatorname*");
      assert.equal(opNode.slots[0].mode, "math");
    }
    assert.deepEqual(deleteAtCaret("\\operatorname*{argmax}▮"), { result: "▮", intercepted: true });

    for (const cmd of ["\\hspace*{1em}", "\\vspace*{1em}"]) {
      const tree = buildMathTree(cmd);
      assert.equal(tree.roots.length, 1);
      const node = tree.roots[0];
      assert.equal(node.kind, "bracket");
      if (node.kind === "bracket") {
        assert.equal(node.subtype, "cmd");
        assert.equal(node.slots[0].mode, "raw");
      }
      assert.deepEqual(deleteAtCaret(`${cmd}▮`), { result: "▮", intercepted: true });
    }
  });
});

describe("PLAN 107 — Control-Word Lexical Boundary Predicates", () => {
  it("detects unescaped trailing alphabetical control words with odd backslash parity", () => {
    for (const positive of ["\\sum", "a+\\alpha", "\\left\\Vert", "\\right\\rangle", "\\\\\\sum", "x\\\\\\a"]) {
      assert.equal(endsWithControlWord(positive), true, `Expected true for ${JSON.stringify(positive)}`);
    }
    for (const negative of [
      "",
      "\\",
      "sum",
      "a+b",
      "\\sum ",
      "\\\\sum",
      "a\\\\sum",
      "\\\\\\\\sum",
      "\\{",
      "\\|",
      "\\\\",
      "\\,",
      "∑",
      "\\frac{a}{b}",
      "\\sum2",
    ]) {
      assert.equal(endsWithControlWord(negative), false, `Expected false for ${JSON.stringify(negative)}`);
    }
  });

  it("identifies control-word / ASCII-letter lexical merges accurately", () => {
    assert.equal(wouldMergeControlWord("a+\\sum", "x"), true);
    assert.equal(wouldMergeControlWord("\\right\\rangle", "Z"), true);
    assert.equal(wouldMergeControlWord("\\\\\\alpha", "beta"), true);

    assert.equal(wouldMergeControlWord("a+\\sum", ""), false);
    assert.equal(wouldMergeControlWord("a+\\sum", " x"), false);
    assert.equal(wouldMergeControlWord("a+\\sum", "2"), false);
    assert.equal(wouldMergeControlWord("a+\\sum", "_"), false);
    assert.equal(wouldMergeControlWord("a+\\sum", "^"), false);
    assert.equal(wouldMergeControlWord("a+\\sum", "\\alpha"), false);
    assert.equal(wouldMergeControlWord("a+\\sum", "α"), false);
    assert.equal(wouldMergeControlWord("a+\\sum", "$"), false);
    assert.equal(wouldMergeControlWord("a+\\\\sum", "x"), false);
    assert.equal(wouldMergeControlWord("a+∑", "x"), false);
    assert.equal(wouldMergeControlWord("a+\\sum ", "x"), false);
  });
});

describe("PLAN 115 — \\tag/\\tag* Signatures (BUG-79) & Renderable Content Detection (BUG-57)", () => {
  it("[BUG-79] parses \\tag{...} and \\tag*{...} as single raw-slot command brackets", () => {
    const tagSig = COMMAND_SIGNATURES.get("\\tag");
    assert.ok(tagSig);
    assert.equal(tagSig.allowStar, true);
    assert.equal(tagSig.mandatory, 1);
    assert.equal(tagSig.params[0].mode, "raw");

    for (const [src, expectedName] of [
      ["x = 1 \\tag{1}", "\\tag"],
      ["x = 1 \\tag*{*}", "\\tag*"],
      ["\\tag{100% | a}", "\\tag"],
      ["\\tag*{100% | a}", "\\tag*"],
    ] as const) {
      const tree = buildMathTree(src);
      assert.deepEqual(tree.oddBarSpans, [], `Unexpected oddBarSpans for ${src}`);
      const tagNode = tree.roots[tree.roots.length - 1];
      assert.equal(tagNode.kind, "bracket");
      if (tagNode.kind === "bracket") {
        assert.equal(tagNode.subtype, "cmd");
        assert.equal(tagNode.name, expectedName);
        assert.equal(tagNode.slots.length, 1);
        assert.equal(tagNode.slots[0].mode, "raw");
      }
      assert.deepEqual(deleteAtCaret(`${src}▮`), {
        result: `${src.slice(0, tagNode.coreFrom).trimEnd()}▮`,
        intercepted: true,
      });
    }
  });

  it("[BUG-57] hasRenderableMathContent rejects whitespace-only and %-comment-only math while preserving escaped \\% and text %", () => {
    for (const empty of ["", "   ", "\n\t\r\n", "% note", "  % line 1\n  % line 2  ", "%\n%"]) {
      assert.equal(hasRenderableMathContent(empty), false, `Expected false for ${JSON.stringify(empty)}`);
    }
    for (const renderable of ["x", "  x + 1  ", "\\%", "\\text{100%}", "a % note", "% head\nx", "\\tag{100%}"]) {
      assert.equal(hasRenderableMathContent(renderable), true, `Expected true for ${JSON.stringify(renderable)}`);
    }
  });
});

describe("PLAN 118 — Unified lexicalSeam primitives (BUG-18, BUG-39, BUG-87)", () => {
  it("extracts trailing control words and detects math comments accurately", () => {
    assert.equal(extractTrailingControlWord("a+\\sum"), "\\sum");
    assert.equal(extractTrailingControlWord("a+\\\\sum"), null);
    assert.equal(extractTrailingControlWord("a+\\\\\\sin"), "\\sin");
    assert.equal(extractTrailingControlWord("a+\\{"), null);

    assert.equal(isEndingInMathComment("a % \\sum"), true);
    assert.equal(isEndingInMathComment("a % \\sum\n\\alpha"), false);
    assert.equal(isEndingInMathComment("a \\% \\sum"), false);
    assert.equal(isEndingInMathComment("\\text{100% \\sum"), false);
  });

  it("detects closed/unclosed non-math scopes, raw slots, and protects empty-insert seams", () => {
    const rawTree = buildMathTree("\\textcolor{red}{x} + \\href{http://a}{b}");
    assert.equal(isPosInRawSlot(rawTree, "\\textcolor{r".length), true);
    assert.equal(isPosInRawSlot(rawTree, "\\textcolor{red}{".length), false);
    assert.equal(isPosInRawSlot(rawTree, "\\textcolor{red}{x} + \\href{http".length), true);

    const unclosedText = buildMathTree("\\text{\\sum+x");
    assert.equal(isPosInNonMathScope(unclosedText, "\\text{\\sum".length), true);
    const unclosedHref = buildMathTree("\\href{http://x");
    assert.equal(isPosInNonMathScope(unclosedHref, unclosedHref.source.length), true);

    // BUG-87: empty insert still inserts separator when left+right would merge
    const emptyRes = applyControlWordSeamSpacing("\\sum", "x", "");
    assert.equal(emptyRes.insert, " ");
    assert.equal(emptyRes.cursorOffset, 0);
    assert.equal(emptyRes.changed, true);

    // BUG-39: never inserts space inside % comment
    const commentRes = applyControlWordSeamSpacing("a % \\sum", "x", "y");
    assert.equal(commentRes.insert, "y");
    assert.equal(commentRes.changed, false);
  });
});
