import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { isPosInBlockquote } from "../../src/editor/blockquoteContext";
import { isPosInMarkdownTable } from "../../src/editor/markdownTable";
import {
  analyzeMathRegion,
  collectVisibleMathRegions,
  findEmptyBlockPairRegion,
  findEmptyInlinePairRegion,
  findEmptyMathBlockDeleteSpan,
  findMathRegion,
  MAX_MATH_BLOCK_CHARS,
} from "../../src/editor/mathRegion";
import {
  executeSmartBackspace,
  tryExecuteSmartBackspaceTrigger,
} from "../../src/editor/smartBackspace";
import {
  tryExecuteSmartInputKeydown,
  tryExecuteSmartInputText,
} from "../../src/editor/smartInput";
import { executeSmartJump, tryExecuteSmartJumpTrigger } from "../../src/editor/smartJump";
import { compileTriggerRules } from "../../src/input/triggerEngine";
import { TriggerRule } from "../../src/input/triggerTypes";
import { createEditorHarness, createMockKeyEvent } from "../helpers/editorHarness";
import { createRng } from "../helpers/fuzzGenerator";

describe("PLAN 76 — Extreme Editor States, Frontmatter/Code Isolation & Container Boundaries", () => {
  it("strictly passes through (returns false / no-op) under readOnly, composing, multi-cursor, and non-empty selection", async () => {
    const trigJump: TriggerRule = {
      id: "g-jk",
      name: "jk",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "jk",
    };
    const trigDel: TriggerRule = {
      id: "g-dd",
      name: "dd",
      group: "test",
      type: "text",
      enabled: true,
      trigger: "dd",
    };
    const compiledJump = compileTriggerRules([trigJump]);
    const compiledDel = compileTriggerRules([trigDel]);

    const assertAllHandlersBlocked = (
      h: ReturnType<typeof createEditorHarness>,
      label: string,
      eventComposing = false
    ) => {
      const beforeDoc = h.getDoc();
      const beforeSel = h.getState().selection;
      const beforeDepth = h.undoDepth();
      const head = beforeSel.main.head;

      if (!eventComposing) {
        assert.equal(executeSmartBackspace(h.view, true), false, `backspace blocked: ${label}`);
        assert.equal(executeSmartJump(h.view, true, "rightSingle"), false, `jump blocked: ${label}`);
        assert.equal(
          tryExecuteSmartInputText(h.view, head, "c", h.provider),
          false,
          `smartInput text blocked: ${label}`
        );
        assert.equal(
          tryExecuteSmartJumpTrigger(h.view, head, "k", { getTriggerRules: () => compiledJump }),
          false,
          `jump trigger blocked: ${label}`
        );
        assert.equal(
          tryExecuteSmartBackspaceTrigger(h.view, head, "d", { getTriggerRules: () => compiledDel }),
          false,
          `delete trigger blocked: ${label}`
        );
      }

      const tabEv = createMockKeyEvent("Tab", { isComposing: eventComposing });
      const bsEv = createMockKeyEvent("Backspace", { isComposing: eventComposing });
      assert.equal(tryExecuteSmartInputKeydown(tabEv.event, h.view, h.provider), false, `keydown blocked: ${label}`);
      assert.equal(
        h.pressKey("Tab", { isComposing: eventComposing, allowNativeFallback: false }).handledByPlugin,
        false,
        `harness Tab: ${label}`
      );
      assert.equal(
        h.pressKey("Backspace", { isComposing: eventComposing, allowNativeFallback: false }).handledByPlugin,
        false,
        `harness BS: ${label}`
      );
      assert.equal(bsEv.wasPrevented(), false);

      assert.equal(h.getDoc(), beforeDoc, `doc unchanged: ${label}`);
      assert.equal(h.undoDepth(), beforeDepth, `undoDepth unchanged: ${label}`);
    };

    // 1. readOnly
    const hRo = createEditorHarness({ doc: "$\\frac{a}{b} fra j d$", cursor: 16, readOnly: true });
    assertAllHandlersBlocked(hRo, "readOnly");
    await hRo.commitCompose("frac");
    assert.equal(hRo.getDoc(), "$\\frac{a}{b} fra j d$");

    // 2. view.composing
    const hComp = createEditorHarness({ doc: "$\\frac{a}{b} fra j d$", cursor: 16 });
    hComp.setComposing(true);
    assertAllHandlersBlocked(hComp, "view.composing");

    // 3. event.isComposing
    const hEvComp = createEditorHarness({ doc: "$\\frac{a}{b}$", cursor: 12 });
    assertAllHandlersBlocked(hEvComp, "event.isComposing", true);

    // 4. Multi-cursor
    const hMulti = createEditorHarness({
      doc: "$\\frac{a}{b}$ and $fra$",
      selection: EditorSelection.create([EditorSelection.cursor(12), EditorSelection.cursor(22)]),
    });
    assertAllHandlersBlocked(hMulti, "multi-cursor");

    // 5. Non-empty selection
    const hRange = createEditorHarness({
      doc: "$\\frac{a}{b} fra$",
      selection: EditorSelection.single(1, 12),
    });
    assertAllHandlersBlocked(hRange, "non-empty selection");
  });

  it("completely isolates YAML frontmatter, inline code, and fenced code blocks from math actions", () => {
    const doc = [
      "---",
      "price: $$",
      "$$",
      "expr: $x + 1$",
      "---",
      "Inline `$x$` and `$$` code.",
      "```latex",
      "$\\frac{a}{b}$",
      "$$",
      "```",
    ].join("\n");

    const h = createEditorHarness({ doc, cursor: 0 });
    const state = h.getState();

    // YAML frontmatter `$|$` and standalone `$$|` MUST NOT trigger empty-math delete (PLAN 76 bugfix)
    const fmInlineEmpty = doc.indexOf("price: $$") + "price: $".length;
    const fmStandaloneBlock = doc.indexOf("\n$$\n") + 3;
    const fmExpr = doc.indexOf("x + 1");

    for (const pos of [fmInlineEmpty, fmStandaloneBlock, fmExpr]) {
      assert.equal(findMathRegion(state, pos), null, `frontmatter findMathRegion null at ${pos}`);
      assert.equal(
        findEmptyMathBlockDeleteSpan(state, pos),
        null,
        `frontmatter findEmptyMathBlockDeleteSpan null at ${pos}`
      );
      h.setCursor(pos);
      assert.equal(executeSmartBackspace(h.view, true), false);
      assert.equal(executeSmartJump(h.view, true, "rightSingle"), false);
    }

    // Inline code `$x$` and `$$`
    const codeInlineMath = doc.indexOf("`$x$`") + 2;
    const codeEmptyPair = doc.indexOf("`$$`") + 2;
    for (const pos of [codeInlineMath, codeEmptyPair]) {
      assert.equal(findMathRegion(state, pos), null);
      assert.equal(findEmptyMathBlockDeleteSpan(state, pos), null);
      h.setCursor(pos);
      assert.equal(executeSmartBackspace(h.view, true), false);
    }

    // Fenced code block math and standalone `$$|`
    const fenceFracEnd = doc.indexOf("\\frac{a}{b}") + "\\frac{a}{b}".length;
    const fenceStandalone = doc.lastIndexOf("$$") + 2;
    for (const pos of [fenceFracEnd, fenceStandalone]) {
      assert.equal(findMathRegion(state, pos), null);
      assert.equal(findEmptyMathBlockDeleteSpan(state, pos), null);
      h.setCursor(pos);
      assert.equal(executeSmartBackspace(h.view, true), false);
      assert.equal(executeSmartJump(h.view, true, "rightSingle"), false);
    }
  });

  it("preserves single-line safety and autoDelim/undo fidelity inside Markdown tables, lists, and nested Callouts", () => {
    // 1. Markdown table: `$|$` + `$` flattens to `$$|$$`, matrix flattens, autoDelim expands/shrinks on 1 line
    const tableDoc = "| Item | Math |\n| --- | --- |\n| A |  |";
    const hTable = createEditorHarness({ doc: tableDoc, cursor: tableDoc.indexOf("| A | ") + 6 });
    assert.equal(isPosInMarkdownTable(hTable.getState(), hTable.getCursor()), true);

    hTable.typeText("$");
    assert.equal(hTable.getDoc().split("\n").length, 3);
    hTable.typeText("$");
    assert.equal(hTable.getDoc(), "| Item | Math |\n| --- | --- |\n| A | $$$$ |");
    hTable.typeText(";");
    hTable.typeText("(");
    hTable.typeText("/");
    assert.equal(hTable.getDoc().split("\n").length, 3);
    assert.equal(hTable.getDoc(), "| Item | Math |\n| --- | --- |\n| A | $$\\left(\\frac{}{}\\right)$$ |");

    // Structural delete shrinks back and Undo restores cleanly
    hTable.setCursor(hTable.getDoc().indexOf("\\right)"));
    assert.equal(hTable.pressKey("Backspace").handledByPlugin, true);
    assert.equal(hTable.getDoc(), "| Item | Math |\n| --- | --- |\n| A | $$()$$ |");
    assert.equal(hTable.undo(), true);
    assert.equal(hTable.getDoc(), "| Item | Math |\n| --- | --- |\n| A | $$\\left(\\right)$$ |");

    // 2. Multi-level Callout with nested HyperMD container tokens: autoDelim expand + shrink preserves `> > `
    const calloutDoc = "> [!note] Outer\n> > $$\n> > ()\n> > $$";
    for (const nested of [false, true]) {
      const hCallout = createEditorHarness({
        doc: calloutDoc,
        cursor: calloutDoc.indexOf("()") + 1,
        nested,
      });
      assert.equal(isPosInBlockquote(hCallout.getState(), hCallout.getCursor()), true);
      hCallout.typeText("/");
      assert.equal(hCallout.getDoc(), "> [!note] Outer\n> > $$\n> > \\left(\\frac{}{}\\right)\n> > $$");

      hCallout.setCursor(hCallout.getDoc().indexOf("\\right)"));
      assert.equal(hCallout.pressKey("Backspace").handledByPlugin, true);
      assert.equal(hCallout.getDoc(), "> [!note] Outer\n> > $$\n> > ()\n> > $$");
    }

    // 3. List-nested quote empty multiline block cleanup + Undo
    const listEmpty = "- > $$\n  > \n  > $$";
    const hList = createEditorHarness({ doc: listEmpty, cursor: listEmpty.indexOf("  > \n") + 4 });
    assert.equal(hList.pressKey("Backspace").handledByPlugin, true);
    assert.equal(hList.getDoc(), "- > ");
    assert.equal(hList.undo(), true);
    assert.equal(hList.getDoc(), listEmpty);
  });

  it("truncates unclosed math regions cleanly at break nodes so findMathRegion and collectVisibleMathRegions agree", () => {
    // 1. Unclosed nested blockquote block math followed by outer quote & block math (PLAN 76 bugfix)
    const nestedUnclosed = "> > $$\n> > \\frac{a}{b}\n> outer\n> $$";
    const outerIdx = nestedUnclosed.indexOf("> outer");
    const fracEnd = nestedUnclosed.indexOf("{b}") + 3;

    for (const nested of [false, true]) {
      const h = createEditorHarness({ doc: nestedUnclosed, cursor: fracEnd, nested });
      const state = h.getState();
      const found = findMathRegion(state, fracEnd);
      assert.ok(found, `expected unclosed region (nested=${nested})`);
      assert.equal(found.isClosed, false);
      assert.ok(
        found.contentTo < outerIdx,
        `unclosed region must stop before outer quote newline: contentTo=${found.contentTo}, outerIdx=${outerIdx}`
      );

      const visible = collectVisibleMathRegions(state, [{ from: 0, to: nestedUnclosed.length }]);
      assert.ok(visible.length >= 1);
      assert.equal(visible[0].contentFrom, found.contentFrom);
      assert.equal(visible[0].contentTo, found.contentTo);
      assert.ok(
        visible.every(
          (r) => r.contentTo < outerIdx || r.blockFrom >= nestedUnclosed.lastIndexOf("$$")
        )
      );

      // Structural Backspace at `\frac{a}{b}|` must preserve `\n> outer\n> $$` intact (real Obsidian CDP fix)
      assert.equal(h.pressKey("Backspace").handledByPlugin, true);
      assert.equal(h.getDoc(), "> > $$\n> > \n> outer\n> $$");
      assert.equal(h.undo(), true);
      assert.equal(h.getDoc(), nestedUnclosed);
    }

    // 2. Unclosed block math interrupted by code fence and followed by sibling `$y$`: never swallows `$y$`
    const unclosedThenSibling = "$$\nx + 1\n```\ncode\n```\n$y$";
    const fenceIdx = unclosedThenSibling.indexOf("```");
    const siblingStart = unclosedThenSibling.indexOf("$y$");
    const h2 = createEditorHarness({ doc: unclosedThenSibling, cursor: 4 });
    const s2 = h2.getState();
    const rFirst = findMathRegion(s2, 4);
    assert.ok(rFirst);
    assert.equal(rFirst.isClosed, false);
    assert.ok(
      rFirst.contentTo <= fenceIdx,
      `unclosed region must stop before code fence: contentTo=${rFirst.contentTo}, fenceIdx=${fenceIdx}`
    );
    const rSecond = findMathRegion(s2, siblingStart + 1);
    assert.ok(rSecond);
    assert.equal(rSecond.isClosed, true);
    assert.equal(unclosedThenSibling.slice(rSecond.contentFrom, rSecond.contentTo), "y");
    const vis2 = collectVisibleMathRegions(s2, [{ from: 0, to: unclosedThenSibling.length }]);
    assert.equal(vis2.length, 2);
    assert.equal(vis2[0].contentTo, rFirst.contentTo);
    assert.equal(vis2[1].contentFrom, rSecond.contentFrom);

    // 2a. Viewport starting inside unclosed block math MUST still collect trailing `$y$` (BUG 4.1)
    const visFromInside = collectVisibleMathRegions(s2, [
      { from: 4, to: unclosedThenSibling.length },
    ]);
    assert.equal(visFromInside.length, 2);
    assert.equal(visFromInside[0].contentFrom, rFirst.contentFrom);
    assert.equal(visFromInside[0].contentTo, rFirst.contentTo);
    assert.equal(visFromInside[1].contentFrom, rSecond.contentFrom);
    assert.equal(visFromInside[1].contentTo, rSecond.contentTo);

    // Empty unclosed `$$` right at viewport start must neither re-open `$$` nor skip `$y$`
    const emptyUnclosedThenSibling = "$$\n```\ncode\n```\n$y$";
    const hEmptyUnclosed = createEditorHarness({ doc: emptyUnclosedThenSibling, cursor: 2 });
    const visEmptyStart = collectVisibleMathRegions(hEmptyUnclosed.getState(), [
      { from: 2, to: emptyUnclosedThenSibling.length },
    ]);
    assert.equal(visEmptyStart.length, 2);
    assert.equal(visEmptyStart[0].isClosed, false);
    assert.equal(visEmptyStart[0].blockTo, 2);
    assert.equal(
      emptyUnclosedThenSibling.slice(visEmptyStart[1].contentFrom, visEmptyStart[1].contentTo),
      "y"
    );

    // 2b. Unclosed block math followed directly by a new `$$` begin past visibleRange.to
    const twoStarts = "> > $$\n> > x\n> $$\n> y\n> $$";
    const h3 = createEditorHarness({ doc: twoStarts, cursor: twoStarts.indexOf("x") });
    const s3 = h3.getState();
    const r3 = findMathRegion(s3, twoStarts.indexOf("x"));
    assert.ok(r3);
    assert.equal(r3.isClosed, false);
    assert.ok(r3.contentTo <= twoStarts.indexOf("\n> $$") + 1);
    const visPartial = collectVisibleMathRegions(s3, [{ from: 0, to: twoStarts.indexOf("x") + 1 }]);
    assert.equal(visPartial.length, 1);
    assert.equal(visPartial[0].contentTo, r3.contentTo);

    // 3. Adjacent & escaped boundaries (BUG 4.2 & 4.9)
    const adjDoc = "foo \\$$$ and $x$$y$ and $$a$$$$b$$";
    const hAdj = createEditorHarness({ doc: adjDoc, cursor: 0 });
    const sAdj = hAdj.getState();
    assert.equal(findMathRegion(sAdj, adjDoc.indexOf("\\$$$") + 2), null);
    assert.equal(findMathRegion(sAdj, adjDoc.indexOf("$x$$y$") + 3), null);
    assert.equal(findMathRegion(sAdj, adjDoc.indexOf("$$a$$$$b$$") + 5), null);

    // Adjacent `$a$$b$` at pos=3 must NOT match empty inline pair or empty delete span
    for (const nested of [false, true]) {
      const hPair = createEditorHarness({ doc: "$a$$b$", cursor: 3, nested });
      assert.equal(findEmptyInlinePairRegion(hPair.getState(), 3), null);
      assert.equal(findEmptyMathBlockDeleteSpan(hPair.getState(), 3), null);

      const hBlockPair = createEditorHarness({ doc: "$$a$$$$b$$", cursor: 5, nested });
      assert.equal(findEmptyBlockPairRegion(hBlockPair.getState(), 5), null);
      assert.equal(findEmptyMathBlockDeleteSpan(hBlockPair.getState(), 5), null);

      // Genuine empty pairs after prose still work under both flat and nested HyperMD trees
      const hProseInline = createEditorHarness({ doc: "foo $$", cursor: 5, nested });
      assert.deepEqual(findEmptyInlinePairRegion(hProseInline.getState(), 5), {
        blockFrom: 4,
        blockTo: 6,
        contentFrom: 5,
        contentTo: 5,
        isBlock: false,
        isClosed: true,
      });
      const hProseBlock = createEditorHarness({ doc: "foo $$$$", cursor: 6, nested });
      assert.deepEqual(findEmptyBlockPairRegion(hProseBlock.getState(), 6), {
        blockFrom: 4,
        blockTo: 8,
        contentFrom: 6,
        contentTo: 6,
        isBlock: true,
        isClosed: true,
      });

      // Backslash parity: even backslashes allow empty pair; odd backslashes reject it
      const hEvenInline = createEditorHarness({ doc: "\\\\$$", cursor: 3, nested });
      assert.deepEqual(findEmptyInlinePairRegion(hEvenInline.getState(), 3), {
        blockFrom: 2,
        blockTo: 4,
        contentFrom: 3,
        contentTo: 3,
        isBlock: false,
        isClosed: true,
      });
      assert.deepEqual(findEmptyMathBlockDeleteSpan(hEvenInline.getState(), 3), { from: 2, to: 4 });

      const hOddInline1 = createEditorHarness({ doc: "\\$$", cursor: 2, nested });
      assert.equal(findEmptyInlinePairRegion(hOddInline1.getState(), 2), null);
      const hOddInline3 = createEditorHarness({ doc: "\\\\\\$$", cursor: 4, nested });
      assert.equal(findEmptyInlinePairRegion(hOddInline3.getState(), 4), null);

      const hEvenBlock = createEditorHarness({ doc: "\\\\$$$$", cursor: 4, nested });
      assert.deepEqual(findEmptyBlockPairRegion(hEvenBlock.getState(), 4), {
        blockFrom: 2,
        blockTo: 6,
        contentFrom: 4,
        contentTo: 4,
        isBlock: true,
        isClosed: true,
      });
      const hOddBlock1 = createEditorHarness({ doc: "\\$$$$", cursor: 3, nested });
      assert.equal(findEmptyBlockPairRegion(hOddBlock1.getState(), 3), null);
      const hOddBlock3 = createEditorHarness({ doc: "\\\\\\$$$$", cursor: 5, nested });
      assert.equal(findEmptyBlockPairRegion(hOddBlock3.getState(), 5), null);
    }

    // Single `math` content token covering `$a$$b$` / `$$a$$$$b$$` without begin/end delimiters
    const singleMathNodeSet = new NodeSet([
      NodeType.none,
      NodeType.define({ id: 1, name: "Document", top: true }),
      NodeType.define({ id: 2, name: "math" }),
    ]);
    const singleMathLang = new Language(
      defineLanguageFacet({}),
      new (class extends Parser {
        createParse(input: Input): PartialParse {
          const tree = Tree.build({
            buffer: [2, 0, input.length, 4],
            nodeSet: singleMathNodeSet,
            topID: 1,
            length: input.length,
          });
          return { parsedPos: input.length, stoppedAt: null, stopAt() {}, advance: () => tree };
        }
      })(),
      [],
      "single-math-token"
    );
    const singleInlineState = EditorState.create({
      doc: "$a$$b$",
      selection: EditorSelection.cursor(3),
      extensions: [language.of(singleMathLang)],
    });
    assert.equal(findEmptyInlinePairRegion(singleInlineState, 3), null);
    assert.equal(findEmptyMathBlockDeleteSpan(singleInlineState, 3), null);

    const singleBlockState = EditorState.create({
      doc: "$$a$$$$b$$",
      selection: EditorSelection.cursor(5),
      extensions: [language.of(singleMathLang)],
    });
    assert.equal(findEmptyBlockPairRegion(singleBlockState, 5), null);
    assert.equal(findEmptyMathBlockDeleteSpan(singleBlockState, 5), null);
  });

  it("maintains region/cache/container invariants across randomized extreme Markdown documents", () => {
    const rng = createRng(0x7602);
    const blocks = [
      "---\nprice: $$\ntitle: test\n---",
      "```latex\n$x+1$\n$$\n```",
      "Text with `$a$` and `$$` inline.",
      "Inline math $\\frac{a}{b} + |x|$ here.",
      "$$\n\\left(x + \\sum_{i=1}^{n} i\\right)\n$$",
      "$$\nunclosed + \\alpha",
      "> [!note]+ Callout\n> $a + b$\n> $$\n> \\frac{1}{2}\n> $$",
      "> > $$\n> > y\n> outer prose\n> $$",
      "- > $$\n  > z\n  > $$",
      "| H1 | H2 |\n| --- | --- |\n| $x$ | $$\\frac{1}{2}$$ |",
      "Empty $$ and $$$$ pairs.",
    ];

    for (let i = 0; i < 60; i++) {
      const partCount = rng.int(2, 5);
      const parts: string[] = [];
      if (rng.chance(0.4)) parts.push(blocks[0]); // frontmatter must start at line 1
      for (let k = 0; k < partCount; k++) parts.push(rng.pick(blocks.slice(1)));
      const doc = parts.join("\n");

      const h = createEditorHarness({ doc, cursor: 0, nested: rng.chance(0.5) });
      const state = h.getState();

      // Sample offsets across entire document
      const step = Math.max(1, Math.floor(doc.length / 40));
      for (let pos = 0; pos <= doc.length; pos += step) {
        const reg = findMathRegion(state, pos);
        findEmptyMathBlockDeleteSpan(state, pos);
        isPosInBlockquote(state, pos);
        isPosInMarkdownTable(state, pos);

        if (reg) {
          assert.ok(reg.blockFrom >= 0 && reg.blockFrom <= reg.contentFrom);
          assert.ok(reg.contentFrom <= reg.contentTo && reg.contentTo <= reg.blockTo);
          assert.ok(reg.blockTo <= doc.length);
          assert.ok(reg.contentTo - reg.contentFrom <= MAX_MATH_BLOCK_CHARS);

          const aTrue = analyzeMathRegion(state, reg, { parseAmbiguousBars: true });
          const aFalse = analyzeMathRegion(state, reg, { parseAmbiguousBars: false });
          assert.equal(analyzeMathRegion(state, reg, { parseAmbiguousBars: true }), aTrue);
          assert.equal(analyzeMathRegion(state, reg, { parseAmbiguousBars: false }), aFalse);
        }
      }

      // Visible regions are strictly sorted, unique, and in-bounds
      const visible = collectVisibleMathRegions(state, [{ from: 0, to: doc.length }]);
      for (let j = 0; j < visible.length; j++) {
        const cur = visible[j];
        assert.ok(cur.blockFrom >= 0 && cur.blockTo <= doc.length);
        if (j > 0) {
          assert.ok(visible[j - 1].contentFrom < cur.contentFrom, "Visible regions must be strictly ordered");
        }
      }
    }
  });
});
