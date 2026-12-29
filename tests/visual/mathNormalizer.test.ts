import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import {
  MathNormalizationConfig,
  MathNormalizationOptions,
  needsInlineMathOuterSpace,
  planMathNormalization,
  resolveEffectiveNormalizationOptions,
} from "../../src/visual/mathNormalizer";

function applyEdits(src: string, edits: ReadonlyArray<{ from: number; to: number; insert: string }>): string {
  let out = "";
  let cursor = 0;
  for (const ed of edits) {
    assert.ok(ed.from >= cursor, `Edits must be strictly ascending/non-overlapping: ${ed.from} < ${cursor}`);
    assert.ok(ed.to >= ed.from, `Edit end must be >= start: ${ed.to} < ${ed.from}`);
    out += src.slice(cursor, ed.from) + ed.insert;
    cursor = ed.to;
  }
  out += src.slice(cursor);
  return out;
}

const ALL_ON: MathNormalizationOptions = {
  blockMathNewlines: true,
  inlineMathOuterSpaces: true,
  bracelessScripts: true,
};

describe("Math Normalizer — Scope & Option Resolution", () => {
  it("resolves effective rules across off / visual / all scopes and visual vs source contexts", () => {
    const base: MathNormalizationConfig = {
      mathNormalizationScope: "visual",
      normalizeBlockMathNewlines: true,
      normalizeInlineMathOuterSpaces: false,
      normalizeBracelessScripts: false,
    };

    assert.deepEqual(resolveEffectiveNormalizationOptions(base, true), {
      blockMathNewlines: true,
      inlineMathOuterSpaces: false,
      bracelessScripts: true,
    });
    assert.deepEqual(resolveEffectiveNormalizationOptions(base, false), {
      blockMathNewlines: false,
      inlineMathOuterSpaces: false,
      bracelessScripts: false,
    });

    const offCfg: MathNormalizationConfig = { ...base, mathNormalizationScope: "off" };
    assert.deepEqual(resolveEffectiveNormalizationOptions(offCfg, true), {
      blockMathNewlines: false,
      inlineMathOuterSpaces: false,
      bracelessScripts: true,
    });
    assert.deepEqual(resolveEffectiveNormalizationOptions(offCfg, false), {
      blockMathNewlines: false,
      inlineMathOuterSpaces: false,
      bracelessScripts: false,
    });

    const allCfg: MathNormalizationConfig = {
      mathNormalizationScope: "all",
      normalizeBlockMathNewlines: true,
      normalizeInlineMathOuterSpaces: true,
      normalizeBracelessScripts: false,
    };
    assert.deepEqual(resolveEffectiveNormalizationOptions(allCfg, false), {
      blockMathNewlines: true,
      inlineMathOuterSpaces: true,
      bracelessScripts: false,
    });
    assert.deepEqual(resolveEffectiveNormalizationOptions(allCfg, true), {
      blockMathNewlines: true,
      inlineMathOuterSpaces: true,
      bracelessScripts: true,
    });
  });

  it("classifies adjacent outer prose characters while sparing punctuation and Markdown syntax", () => {
    for (const ch of ["我", "你", "a", "Z", "0", "9", "α", "𠀀"]) {
      assert.equal(needsInlineMathOuterSpace(ch), true, `Expected space next to ${ch}`);
    }
    for (const ch of ["", " ", "\t", "，", "。", "、", "（", "）", ".", ",", "(", ")", "[", "]", "*", "_", "~", "=", ">", "|", "$", "'", "-"]) {
      assert.equal(needsInlineMathOuterSpace(ch), false, `Expected no space next to ${JSON.stringify(ch)}`);
    }
  });
});

describe("Math Normalizer — Block $$ Newlines & Braceless Scripts", () => {
  it("expands standalone single-line block math to multiline and maps boundary carets accurately", () => {
    const doc = "$$x_1 + y$$";
    const content = doc.slice(2, 9);
    const tree = buildMathTree(content);

    // Caret at start (`$$|x_1 + y$$`) maps after leading `\n`
    const atStart = planMathNormalization(
      {
        blockFrom: 0,
        blockTo: 11,
        contentFrom: 2,
        contentTo: 9,
        isBlock: true,
        isStandaloneBlock: true,
        isClosed: true,
        content,
        tree,
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: 2,
        head: 2,
      },
      ALL_ON
    );
    assert.ok(atStart);
    const nextDoc = applyEdits(doc, atStart.edits);
    assert.equal(nextDoc, "$$\nx_{1} + y\n$$");
    assert.equal(atStart.mappedHead, 3);
    assert.equal(nextDoc.slice(atStart.mappedHead, atStart.mappedHead + 1), "x");
    assert.equal(atStart.nextBlockFrom, 0);
    assert.equal(atStart.nextBlockTo, nextDoc.length);
    assert.equal(nextDoc.slice(atStart.nextContentFrom, atStart.nextContentTo), "\nx_{1} + y\n");

    // Caret at end (`$$x_1 + y|$$`) maps before trailing `\n`
    const atEnd = planMathNormalization(
      {
        blockFrom: 0,
        blockTo: 11,
        contentFrom: 2,
        contentTo: 9,
        isBlock: true,
        isStandaloneBlock: true,
        isClosed: true,
        content,
        tree,
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: 9,
        head: 9,
      },
      ALL_ON
    );
    assert.ok(atEnd);
    assert.equal(atEnd.mappedHead, 12);
    assert.equal(nextDoc.slice(atEnd.mappedHead - 1, atEnd.mappedHead + 1), "y\n");

    // Idempotent on already normalized multiline block
    const rerun = planMathNormalization(
      {
        blockFrom: atStart.nextBlockFrom,
        blockTo: atStart.nextBlockTo,
        contentFrom: atStart.nextContentFrom,
        contentTo: atStart.nextContentTo,
        isBlock: true,
        isStandaloneBlock: true,
        isClosed: true,
        content: nextDoc.slice(atStart.nextContentFrom, atStart.nextContentTo),
        tree: buildMathTree(nextDoc.slice(atStart.nextContentFrom, atStart.nextContentTo)),
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: atStart.mappedHead,
        head: atStart.mappedHead,
      },
      ALL_ON
    );
    assert.equal(rerun, null);
  });

  it("merges touching braceless close and trailing trimmed spaces cleanly without overlapping edits", () => {
    const doc = "$$  x_1  $$";
    const content = doc.slice(2, 9);
    const tree = buildMathTree(content);

    for (const pos of [2, 3, 4, 5, 6, 7, 8, 9]) {
      const plan = planMathNormalization(
        {
          blockFrom: 0,
          blockTo: 11,
          contentFrom: 2,
          contentTo: 9,
          isBlock: true,
          isStandaloneBlock: true,
          isClosed: true,
          content,
          tree,
          charBeforeBlock: "",
          charAfterBlock: "",
          anchor: pos,
          head: pos,
        },
        ALL_ON
      );
      assert.ok(plan);
      const result = applyEdits(doc, plan.edits);
      assert.equal(result, "$$\nx_{1}\n$$");
      const expected = pos <= 4 ? 3 : pos === 5 ? 4 : pos === 6 ? 6 : 8;
      assert.equal(plan.mappedHead, expected, `Unexpected mappedHead for pos=${pos}`);
    }
  });

  it("handles one-sided missing newlines and skips empty, unclosed, or non-standalone blocks", () => {
    const leadOnly = "$$x + 1\n$$";
    const pLead = planMathNormalization(
      {
        blockFrom: 0,
        blockTo: leadOnly.length,
        contentFrom: 2,
        contentTo: leadOnly.length - 2,
        isBlock: true,
        isStandaloneBlock: true,
        isClosed: true,
        content: leadOnly.slice(2, -2),
        tree: null,
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: 2,
        head: 2,
      },
      { blockMathNewlines: true, inlineMathOuterSpaces: false, bracelessScripts: false }
    );
    assert.ok(pLead);
    assert.equal(applyEdits(leadOnly, pLead.edits), "$$\nx + 1\n$$");

    const trailOnly = "$$\nx + 1$$";
    const pTrail = planMathNormalization(
      {
        blockFrom: 0,
        blockTo: trailOnly.length,
        contentFrom: 2,
        contentTo: trailOnly.length - 2,
        isBlock: true,
        isStandaloneBlock: true,
        isClosed: true,
        content: trailOnly.slice(2, -2),
        tree: null,
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: trailOnly.length - 2,
        head: trailOnly.length - 2,
      },
      { blockMathNewlines: true, inlineMathOuterSpaces: false, bracelessScripts: false }
    );
    assert.ok(pTrail);
    assert.equal(applyEdits(trailOnly, pTrail.edits), "$$\nx + 1\n$$");
    assert.equal(pTrail.mappedHead, 8);

    // Empty block, non-standalone block, and unclosed block must return null
    for (const variant of [
      { content: "", isStandaloneBlock: true, isClosed: true },
      { content: "   ", isStandaloneBlock: true, isClosed: true },
      { content: "x", isStandaloneBlock: false, isClosed: true },
      { content: "x", isStandaloneBlock: true, isClosed: false },
    ]) {
      const p = planMathNormalization(
        {
          blockFrom: 0,
          blockTo: 4 + variant.content.length,
          contentFrom: 2,
          contentTo: 2 + variant.content.length,
          isBlock: true,
          isStandaloneBlock: variant.isStandaloneBlock,
          isClosed: variant.isClosed,
          content: variant.content,
          tree: null,
          charBeforeBlock: "",
          charAfterBlock: "",
          anchor: 2,
          head: 2,
        },
        { blockMathNewlines: true, inlineMathOuterSpaces: false, bracelessScripts: false }
      );
      assert.equal(p, null);
    }
  });
});

describe("Math Normalizer — Inline Outer Spaces Combined With Inner Edits", () => {
  it("inserts spaces around prose-adjacent inline math and maps block bounds & cursor", () => {
    const doc = "我$x_1$你";
    const content = doc.slice(2, 5);
    const plan = planMathNormalization(
      {
        blockFrom: 1,
        blockTo: 6,
        contentFrom: 2,
        contentTo: 5,
        isBlock: false,
        isStandaloneBlock: false,
        isClosed: true,
        content,
        tree: buildMathTree(content),
        charBeforeBlock: "我",
        charAfterBlock: "你",
        anchor: 2,
        head: 5,
      },
      ALL_ON
    );
    assert.ok(plan);
    const nextDoc = applyEdits(doc, plan.edits);
    assert.equal(nextDoc, "我 $x_{1}$ 你");
    assert.equal(plan.nextBlockFrom, 2);
    assert.equal(plan.nextBlockTo, 9);
    assert.equal(nextDoc.slice(plan.nextBlockFrom, plan.nextBlockTo), "$x_{1}$");
    assert.equal(plan.mappedAnchor, 3);
    assert.equal(plan.mappedHead, 8);
  });

  it("spares punctuation and Markdown emphasis delimiters around inline math", () => {
    const doc = "设$x>0$，则";
    const plan = planMathNormalization(
      {
        blockFrom: 1,
        blockTo: 6,
        contentFrom: 2,
        contentTo: 5,
        isBlock: false,
        isStandaloneBlock: false,
        isClosed: true,
        content: "x>0",
        tree: null,
        charBeforeBlock: "设",
        charAfterBlock: "，",
        anchor: 2,
        head: 2,
      },
      { blockMathNewlines: false, inlineMathOuterSpaces: true, bracelessScripts: false }
    );
    assert.ok(plan);
    assert.equal(applyEdits(doc, plan.edits), "设 $x>0$，则");
    assert.equal(plan.nextBlockFrom, 2);
    assert.equal(plan.nextBlockTo, 7);

    // Emphasis delimiters `**$x$**` must not receive outer spaces
    const emphPlan = planMathNormalization(
      {
        blockFrom: 2,
        blockTo: 5,
        contentFrom: 3,
        contentTo: 4,
        isBlock: false,
        isStandaloneBlock: false,
        isClosed: true,
        content: "x",
        tree: null,
        charBeforeBlock: "*",
        charAfterBlock: "*",
        anchor: 3,
        head: 3,
      },
      { blockMathNewlines: false, inlineMathOuterSpaces: true, bracelessScripts: false }
    );
    assert.equal(emphPlan, null);

    // Empty inline math `$|$` must never receive outer spaces
    const emptyInlinePlan = planMathNormalization(
      {
        blockFrom: 1,
        blockTo: 3,
        contentFrom: 2,
        contentTo: 2,
        isBlock: false,
        isStandaloneBlock: false,
        isClosed: true,
        content: "",
        tree: null,
        charBeforeBlock: "我",
        charAfterBlock: "你",
        anchor: 2,
        head: 2,
      },
      ALL_ON
    );
    assert.equal(emptyInlinePlan, null);
  });

  it("normalizes top-level outer standalone lines alongside inner block newlines and scripts", () => {
    // Mid-line prose + space before `$$` -> breaks onto standalone lines and strips trailing prose space
    const midLine = "设 $y_2$ ， $$x_1$$";
    const midStart = midLine.indexOf("$$");
    const midContent = midLine.slice(midStart + 2, -2);
    const pMid = planMathNormalization(
      {
        blockFrom: midStart,
        blockTo: midLine.length,
        contentFrom: midStart + 2,
        contentTo: midLine.length - 2,
        isBlock: true,
        isStandaloneBlock: false,
        canNormalizeBlockOuterLines: true,
        isClosed: true,
        content: midContent,
        tree: buildMathTree(midContent),
        lineBeforeBlock: midLine.slice(0, midStart),
        lineAfterBlock: "",
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: midStart + 2,
        head: midStart + 2,
      },
      ALL_ON
    );
    assert.ok(pMid);
    const midOut = applyEdits(midLine, pMid.edits);
    assert.equal(midOut, "设 $y_2$ ，\n$$\nx_{1}\n$$");
    assert.equal(midOut.slice(pMid.nextBlockFrom, pMid.nextBlockTo), "$$\nx_{1}\n$$");
    assert.equal(midOut.slice(pMid.mappedHead, pMid.mappedHead + 1), "x");

    // Both prose before and prose after without spaces (`前文$$x_1$$后文`)
    const both = "前文$$x_1$$后文";
    const pBoth = planMathNormalization(
      {
        blockFrom: 2,
        blockTo: 9,
        contentFrom: 4,
        contentTo: 7,
        isBlock: true,
        isStandaloneBlock: false,
        canNormalizeBlockOuterLines: true,
        isClosed: true,
        content: "x_1",
        tree: buildMathTree("x_1"),
        lineBeforeBlock: "前文",
        lineAfterBlock: "后文",
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: 4,
        head: 7,
      },
      ALL_ON
    );
    assert.ok(pBoth);
    const bothOut = applyEdits(both, pBoth.edits);
    assert.equal(bothOut, "前文\n$$\nx_{1}\n$$\n后文");
    assert.equal(bothOut.slice(pBoth.nextBlockFrom, pBoth.nextBlockTo), "$$\nx_{1}\n$$");
    assert.equal(bothOut.slice(pBoth.mappedAnchor, pBoth.mappedHead), "x_{1}");

    // Stray leading/trailing horizontal spaces around an already-multiline block (` $$\nx\n$$   `)
    const spaced = " $$\nx\n$$   ";
    const pSpaced = planMathNormalization(
      {
        blockFrom: 1,
        blockTo: 8,
        contentFrom: 3,
        contentTo: 6,
        isBlock: true,
        isStandaloneBlock: false,
        canNormalizeBlockOuterLines: true,
        isClosed: true,
        content: "\nx\n",
        tree: null,
        lineBeforeBlock: " ",
        lineAfterBlock: "   ",
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: 4,
        head: 4,
      },
      { blockMathNewlines: true, inlineMathOuterSpaces: false, bracelessScripts: false }
    );
    assert.ok(pSpaced);
    assert.equal(applyEdits(spaced, pSpaced.edits), "$$\nx\n$$");
    assert.equal(pSpaced.nextBlockFrom, 0);
    assert.equal(pSpaced.nextBlockTo, 7);
    assert.equal(pSpaced.mappedHead, 3);

    // Non-standalone empty multiline block (`前文 $$\n\n$$`) breaks onto standalone lines
    const emptyMulti = "前文 $$\n\n$$";
    const pEmptyMulti = planMathNormalization(
      {
        blockFrom: 3,
        blockTo: 9,
        contentFrom: 5,
        contentTo: 7,
        isBlock: true,
        isStandaloneBlock: false,
        canNormalizeBlockOuterLines: true,
        isClosed: true,
        content: "\n\n",
        tree: null,
        lineBeforeBlock: "前文 ",
        lineAfterBlock: "",
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: 6,
        head: 6,
      },
      ALL_ON
    );
    assert.ok(pEmptyMulti);
    assert.equal(applyEdits(emptyMulti, pEmptyMulti.edits), "前文\n$$\n\n$$");
    assert.equal(pEmptyMulti.mappedHead, 6);

    // Non-standalone empty single-line block (`前文 $$$$`) is skipped
    const emptySingle = planMathNormalization(
      {
        blockFrom: 3,
        blockTo: 7,
        contentFrom: 5,
        contentTo: 5,
        isBlock: true,
        isStandaloneBlock: false,
        canNormalizeBlockOuterLines: true,
        isClosed: true,
        content: "",
        tree: null,
        lineBeforeBlock: "前文 ",
        lineAfterBlock: "",
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: 5,
        head: 5,
      },
      ALL_ON
    );
    assert.equal(emptySingle, null);
  });

  it("supports blockLineIndent for list-indented outer/inner breaks and symmetric closing-line cleanup (PLAN 104)", () => {
    // 1B: List prose before & after with 3-space continuation indent
    const listProse = "1. 方程：   $$x_1$$   后文";
    const blockFrom = listProse.indexOf("$$");
    const blockTo = listProse.lastIndexOf("$$") + 2;
    const pList = planMathNormalization(
      {
        blockFrom,
        blockTo,
        contentFrom: blockFrom + 2,
        contentTo: blockTo - 2,
        isBlock: true,
        isStandaloneBlock: false,
        canNormalizeBlockOuterLines: true,
        blockLineIndent: "   ",
        isClosed: true,
        content: "x_1",
        tree: buildMathTree("x_1"),
        lineBeforeBlock: listProse.slice(0, blockFrom),
        lineAfterBlock: listProse.slice(blockTo),
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: blockFrom + 2,
        head: blockFrom + 2,
      },
      ALL_ON
    );
    assert.ok(pList);
    const afterList = applyEdits(listProse, pList.edits);
    assert.equal(afterList, "1. 方程：\n   $$\n   x_{1}\n   $$\n   后文");
    assert.equal(afterList.slice(pList.nextBlockFrom, pList.nextBlockTo), "$$\n   x_{1}\n   $$");
    assert.equal(afterList.slice(pList.mappedHead, pList.mappedHead + 5), "x_{1}");

    // Symmetric top-level multiline dedent: strips both opening & closing `   ` while keeping inner body indent
    const topMulti = "   $$\n   x + 1\n   $$";
    const pSym = planMathNormalization(
      {
        blockFrom: 3,
        blockTo: topMulti.length,
        contentFrom: 5,
        contentTo: topMulti.length - 2,
        isBlock: true,
        isStandaloneBlock: true,
        canNormalizeBlockOuterLines: true,
        blockLineIndent: "",
        isClosed: true,
        content: topMulti.slice(5, -2),
        tree: null,
        lineBeforeBlock: "   ",
        lineAfterBlock: "",
        charBeforeBlock: "",
        charAfterBlock: "",
        anchor: 9,
        head: 9,
      },
      ALL_ON
    );
    assert.ok(pSym);
    const afterSym = applyEdits(topMulti, pSym.edits);
    assert.equal(afterSym, "$$\n   x + 1\n$$");
    assert.equal(afterSym[pSym.mappedHead], "x");
  });
});
