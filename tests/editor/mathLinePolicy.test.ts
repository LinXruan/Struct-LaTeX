import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { language } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  setTableCellEditorEffect,
  tableCellEditorField,
} from "../../src/editor/editorHostContext";
import { classifyMarkdownContainer } from "../../src/editor/markdownContainer";
import { isPosInMarkdownTable } from "../../src/editor/markdownTable";
import {
  resolveMathBlockExit,
  resolveMathBlockLeftExit,
} from "../../src/editor/mathBlockExit";
import {
  adaptMathInsertForContainer,
  canMathBlockExitWithNewline,
  canMathRegionUseNewlines,
  isTopLevelBlockEligibleLine,
  mustStaySingleLine,
  planVisualEnterInsert,
  resolveBlockMathNormalizationIndent,
} from "../../src/editor/mathLinePolicy";
import { analyzeMathRegion, findMathRegion, MathRegion } from "../../src/editor/mathRegion";
import { tryExecuteSmartInputText } from "../../src/editor/smartInput";
import {
  flattenMultilineInsert,
  normalizeLineEndings,
  sanitizeMathInsertText,
} from "../../src/editor/textLineSanitizer";
import { VisualEditSession } from "../../src/editor/visual/visualEditSession";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";
import { collectCaretStops } from "../../src/visual/caretModel";
import { createFullHyperMdLanguage } from "../helpers/mockHyperMdLang";

function makeMathState(doc: string, cursor: number, inTableCell = false): EditorState {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [language.of(createFullHyperMdLanguage(false)), tableCellEditorField],
  });
  if (inTableCell) {
    state = state.update({ effects: setTableCellEditorEffect.of(true) }).state;
  }
  return state;
}

function makeBlockRegion(blockFrom: number, blockTo: number): MathRegion {
  return {
    blockFrom,
    blockTo,
    contentFrom: blockFrom + 2,
    contentTo: blockTo - 2,
    isBlock: true,
    isClosed: true,
  };
}

describe("PLAN 119 — Unified Text Line Sanitizer", () => {
  it("normalizes line endings and collapses whitespace around line breaks consistently across both APIs", () => {
    assert.equal(normalizeLineEndings("a\r\nb\rc\nd"), "a\nb\nc\nd");
    assert.equal(normalizeLineEndings("plain"), "plain");

    // Multiline-allowed mode normalizes CRLF/CR without flattening
    assert.equal(sanitizeMathInsertText("a\r\nb\rc", true), "a\nb\nc");

    // Single-line mode strips outer blank lines and collapses spaces around interior breaks to 1 space
    assert.equal(sanitizeMathInsertText("\n  a   \n\n  b  \r\n  ", false), "a b");
    assert.equal(sanitizeMathInsertText("   \r\n\t\n  ", false), "");
    assert.equal(sanitizeMathInsertText("  unchanged  ", false), "  unchanged  ");

    // Template flattening shares the exact same single-space collapse engine
    assert.deepEqual(flattenMultilineInsert("a   \n\n  b", 1), {
      insert: "a b",
      cursorOffset: 1,
    });
    const casesTpl = "\\begin{cases}\n  x   \n  y\n\\end{cases}";
    const flat = flattenMultilineInsert(casesTpl, casesTpl.indexOf("x"), [
      casesTpl.indexOf("y"),
      casesTpl.length,
    ]);
    assert.equal(flat.insert, "\\begin{cases} x y \\end{cases}");
    assert.equal(flat.cursorOffset, flat.insert.indexOf("x"));
    assert.deepEqual(flat.extraOffsets, [flat.insert.indexOf("y"), flat.insert.length]);
  });
});

describe("PLAN 119 — Unified Markdown Container Classifier & Line Policy", () => {
  it("classifies every Markdown container in strict precedence order (table > blockquote > heading > list > code > top-level)", () => {
    // Table inside blockquote still resolves as table (highest priority)
    const quoteTable = "> | A | B |\n> | --- | --- |\n> | 1 | $$x$$ |";
    const qtPos = quoteTable.indexOf("$$x$$") + 2;
    const qtState = makeMathState(quoteTable, qtPos);
    const qtInfo = classifyMarkdownContainer(qtState, qtPos);
    assert.equal(qtInfo.kind, "table");
    assert.equal(qtInfo.singleLineOnly, true);
    assert.equal(qtInfo.quote.depth, 1);
    assert.equal(isPosInMarkdownTable(qtState, qtPos), true);

    // Live Preview nested table cell without pipe syntax
    const cellState = makeMathState("$$x$$", 2, true);
    assert.equal(classifyMarkdownContainer(cellState, 2).kind, "table");
    assert.equal(classifyMarkdownContainer(cellState, 2).singleLineOnly, true);

    // Blockquote body vs before leading `>`
    const quoteState = makeMathState("> $$x$$", 4);
    assert.equal(classifyMarkdownContainer(quoteState, 4).kind, "blockquote");
    assert.equal(classifyMarkdownContainer(quoteState, 4).singleLineOnly, true);
    assert.equal(classifyMarkdownContainer(quoteState, 0).kind, "blockquote");
    assert.equal(classifyMarkdownContainer(quoteState, 0).inBody, false);
    assert.equal(classifyMarkdownContainer(quoteState, 0).singleLineOnly, false);

    // ATX heading body vs before leading `#`
    const headingState = makeMathState("## Title $$x$$", 11);
    assert.equal(classifyMarkdownContainer(headingState, 11).kind, "heading");
    assert.equal(classifyMarkdownContainer(headingState, 11).singleLineOnly, true);
    assert.equal(classifyMarkdownContainer(headingState, 0).kind, "heading");
    assert.equal(classifyMarkdownContainer(headingState, 0).inBody, false);
    assert.equal(classifyMarkdownContainer(headingState, 0).singleLineOnly, false);
    assert.equal(isTopLevelBlockEligibleLine(headingState, 0), false);

    // List item vs list continuation vs nested indented code block
    const listDoc = "1. item $$a$$\n   $$b$$\n       $$c$$";
    const listState = makeMathState(listDoc, 10);
    assert.equal(classifyMarkdownContainer(listState, listDoc.indexOf("$$a$$")).kind, "list-item");
    assert.equal(classifyMarkdownContainer(listState, listDoc.indexOf("$$a$$")).singleLineOnly, true);
    assert.equal(classifyMarkdownContainer(listState, listDoc.indexOf("$$b$$")).kind, "list-continuation");
    assert.equal(classifyMarkdownContainer(listState, listDoc.indexOf("$$b$$")).singleLineOnly, false);
    assert.equal(classifyMarkdownContainer(listState, listDoc.indexOf("$$c$$")).kind, "indented-code");
    assert.equal(
      resolveBlockMathNormalizationIndent(listState, listDoc.indexOf("$$c$$"), listDoc.indexOf("$$c$$") + 5),
      null
    );

    // Top-level 0–3 space prose vs 4-space indented code
    const topState = makeMathState("   $$x$$\n    $$y$$", 5);
    assert.equal(classifyMarkdownContainer(topState, 5).kind, "top-level");
    assert.equal(classifyMarkdownContainer(topState, 14).kind, "indented-code");
  });

  it("keeps ATX heading smart-input expansions and block exits strictly single-line", () => {
    const headingDoc = "# 标题 $$$$";
    const pos = headingDoc.indexOf("$$$$") + 2;
    let state = makeMathState(headingDoc, pos);
    const view = {
      get state() {
        return state;
      },
      composing: false,
      dispatch(spec: Parameters<EditorState["update"]>[0]) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;

    const provider = {
      isEnabled: () => true,
      getCompiledRules: () => compileRules(createDefaultRules("zh")),
      getDialect: () => "latex" as const,
    };

    assert.equal(mustStaySingleLine(state, pos, pos, findMathRegion(state, pos)), true);
    for (const ch of "mb22") {
      const handled = tryExecuteSmartInputText(view, state.selection.main.head, ch, provider);
      if (!handled) {
        const head = state.selection.main.head;
        state = state.update({
          changes: { from: head, to: head, insert: ch },
          selection: { anchor: head + ch.length },
        }).state;
      }
    }
    assert.equal(state.doc.toString().includes("\\begin{bmatrix}"), true);
    assert.equal(state.doc.toString().includes("\n"), false);
    assert.equal(state.doc.lines, 1);

    // Upgrading `# 标题 $|$` to block math also stays on the heading line
    const upgradeState = makeMathState("# 标题 $$", 6);
    const adapted = adaptMathInsertForContainer({
      baseState: upgradeState,
      from: 5,
      baseTo: 7,
      targetTo: 7,
      insert: "$$\n\n$$",
      cursorOffset: 3,
      region: findMathRegion(upgradeState, 6),
    });
    assert.equal(adapted.insert, "$$$$");
    assert.equal(adapted.cursorOffset, 2);

    // Exiting block math on a heading line never inserts `\n`
    const exitDoc = "# 标题 $$x$$";
    const exitFrom = exitDoc.indexOf("$$");
    const exitState = makeMathState(exitDoc, exitFrom + 2);
    const reg = makeBlockRegion(exitFrom, exitFrom + 5);
    assert.equal(canMathBlockExitWithNewline(exitState, reg), false);
    assert.equal(canMathRegionUseNewlines(exitState, reg), false);
    assert.deepEqual(resolveMathBlockLeftExit(exitState, reg), { kind: "move", anchor: 4 });
    assert.deepEqual(resolveMathBlockExit(exitState, reg), {
      kind: "insert",
      pos: exitDoc.length,
      text: " ",
      anchor: exitDoc.length + 1,
    });
  });

  it("blocks trailing bare `\\\\` on Enter inside single-line table `$$x|$$` while allowing mid-formula `\\\\`", () => {
    let state = makeMathState("$$x$$", 3, true);
    const view = {
      get state() {
        return state;
      },
      dispatch(spec: Parameters<EditorState["update"]>[0]) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;

    const region = findMathRegion(state, 3);
    assert.ok(region);
    assert.equal(canMathRegionUseNewlines(state, region), false);
    assert.equal(planVisualEnterInsert(state, region, 3), null);

    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars: true }).tree;
    const session = new VisualEditSession(
      view,
      { region, source: "x", stops: collectCaretStops(tree) },
      {
        getParseAmbiguousBars: () => true,
        smartInput: {
          isEnabled: () => false,
          getCompiledRules: () => compileRules([]),
          getDialect: () => "latex",
        },
        smartJumps: [],
        smartBackspace: { isEnabled: () => false },
      }
    );

    // Trailing edge inside table cell `$$x|$$`: Enter is safely blocked (no `$$x\\$$`)
    session.insertEnter();
    assert.equal(state.doc.toString(), "$$x$$");

    // Mid-formula inside table cell `$$a|b$$`: Enter inserts `\\` without `\n`
    const midState = makeMathState("$$a+b$$", 3, true);
    const midRegion = findMathRegion(midState, 3)!;
    assert.equal(planVisualEnterInsert(midState, midRegion, 3), "\\\\");

    // Top-level multiline block `$$x|$$`: Enter still inserts `\\\n`
    const topState = makeMathState("$$x$$", 3, false);
    const topRegion = findMathRegion(topState, 3)!;
    assert.equal(planVisualEnterInsert(topState, topRegion, 3), "\\\\\n");
  });
});
