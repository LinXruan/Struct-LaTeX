import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { extractBlockquotePrefix } from "../../src/editor/blockquoteContext";
import {
  BlockMathNativeSuppressor,
  isCandidatePosForTarget,
  isNativeLivePreviewCandidate,
} from "../../src/editor/blockMathNativeSuppressor";
import {
  BlockMathPreviewConfig,
  BlockMathPreviewTarget,
  classifyBlockPreviewTransition,
  resolveBlockMathPreviewTarget,
} from "../../src/editor/blockMathPreviewState";

interface SpanSpec {
  typeId: number;
  from: number;
  to: number;
}

const NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting-math-begin" }),
  NodeType.define({ id: 3, name: "math" }),
  NodeType.define({ id: 4, name: "formatting-math-end" }),
  NodeType.define({ id: 5, name: "inline-code" }),
  NodeType.define({ id: 6, name: "formatting-quote" }),
]);

function tokenizeMarkdownBlockMath(text: string): SpanSpec[] {
  const spans: SpanSpec[] = [];
  const lines = text.split("\n");
  let offset = 0;
  let inBlockMath = false;

  for (const line of lines) {
    const prefix = extractBlockquotePrefix(line);
    let pos = 0;
    if (prefix.length > 0) {
      spans.push({ typeId: 6, from: offset, to: offset + prefix.length });
      pos = prefix.length;
    }

    while (pos < line.length) {
      if (inBlockMath) {
        const endIdx = line.indexOf("$$", pos);
        if (endIdx !== -1) {
          if (endIdx > pos) spans.push({ typeId: 3, from: offset + pos, to: offset + endIdx });
          spans.push({ typeId: 4, from: offset + endIdx, to: offset + endIdx + 2 });
          inBlockMath = false;
          pos = endIdx + 2;
        } else {
          if (pos < line.length) spans.push({ typeId: 3, from: offset + pos, to: offset + line.length });
          pos = line.length;
        }
        continue;
      }

      if (line[pos] === "`") {
        const end = line.indexOf("`", pos + 1);
        if (end !== -1) {
          spans.push({ typeId: 5, from: offset + pos, to: offset + end + 1 });
          pos = end + 1;
          continue;
        }
      }

      if (line.startsWith("$$", pos)) {
        const closeIdx = line.indexOf("$$", pos + 2);
        spans.push({ typeId: 2, from: offset + pos, to: offset + pos + 2 });
        if (closeIdx !== -1) {
          if (closeIdx > pos + 2) spans.push({ typeId: 3, from: offset + pos + 2, to: offset + closeIdx });
          spans.push({ typeId: 4, from: offset + closeIdx, to: offset + closeIdx + 2 });
          pos = closeIdx + 2;
        } else {
          if (pos + 2 < line.length) spans.push({ typeId: 3, from: offset + pos + 2, to: offset + line.length });
          inBlockMath = true;
          pos = line.length;
        }
        continue;
      }

      if (line[pos] === "$") {
        const closeIdx = line.indexOf("$", pos + 1);
        if (closeIdx > pos + 1) {
          spans.push({ typeId: 2, from: offset + pos, to: offset + pos + 1 });
          spans.push({ typeId: 3, from: offset + pos + 1, to: offset + closeIdx });
          spans.push({ typeId: 4, from: offset + closeIdx, to: offset + closeIdx + 1 });
          pos = closeIdx + 1;
          continue;
        }
      }

      pos++;
    }

    offset += line.length + 1;
  }

  return spans;
}

class MockBlockMathParser extends Parser {
  createParse(input: Input): PartialParse {
    const docText = input.read(0, input.length);
    const spans = tokenizeMarkdownBlockMath(docText);
    const buffer: number[] = [];
    for (const s of spans) {
      buffer.push(s.typeId, s.from, s.to, 4);
    }
    const tree = Tree.build({ buffer, nodeSet: NODE_SET, topID: 1, length: input.length });
    return {
      parsedPos: input.length,
      stoppedAt: null,
      stopAt() {},
      advance: () => tree,
    };
  }
}

const mockBlockMathLanguage = new Language(defineLanguageFacet(), new MockBlockMathParser());

function makeState(
  doc: string,
  selection: number | EditorSelection,
  readOnly = false
): EditorState {
  const sel = typeof selection === "number" ? EditorSelection.single(selection) : selection;
  return EditorState.create({
    doc,
    selection: sel,
    extensions: [
      language.of(mockBlockMathLanguage),
      EditorState.readOnly.of(readOnly),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
}

function makeConfig(overrides: Partial<BlockMathPreviewConfig> = {}): BlockMathPreviewConfig {
  return {
    blockPreviewCursorEnabled: true,
    sourcePreviewTokenCaretMode: "dim-boundary",
    parseAmbiguousBars: true,
    ...overrides,
  };
}

describe("Block Math Preview State Resolver", () => {
  it("resolves closed standalone, single-line, and blockquote/callout block math targets", () => {
    const multiline = "Intro\n$$\n\\frac{a}{b} + c\n$$\nOutro";
    const inside = multiline.indexOf("\\frac") + 2;
    const target = resolveBlockMathPreviewTarget(makeState(multiline, inside), makeConfig());

    assert.deepEqual(target, {
      blockFrom: multiline.indexOf("$$"),
      blockTo: multiline.lastIndexOf("$$") + 2,
      contentFrom: multiline.indexOf("$$") + 2,
      contentTo: multiline.lastIndexOf("$$"),
      endLineTo: multiline.lastIndexOf("$$") + 2,
      quoteDepth: 0,
      tex: "\\frac{a}{b} + c",
      tokenCaretMode: "dim-boundary",
      parseAmbiguousBars: true,
    });

    const singleLine = "foo $$x^2 + 1$$ bar";
    const singleTarget = resolveBlockMathPreviewTarget(
      makeState(singleLine, singleLine.indexOf("x^2") + 1),
      makeConfig({ sourcePreviewTokenCaretMode: "hide", parseAmbiguousBars: false })
    );
    assert.ok(singleTarget);
    assert.equal(singleTarget.endLineTo, singleLine.length);
    assert.equal(singleTarget.tex, "x^2 + 1");
    assert.equal(singleTarget.tokenCaretMode, "hide");
    assert.equal(singleTarget.parseAmbiguousBars, false);

    // Callout / blockquote continuation prefixes are masked out cleanly
    const callout = "> [!note]\n> $$\n> α + β\n> $$";
    const calloutTarget = resolveBlockMathPreviewTarget(
      makeState(callout, callout.indexOf("α")),
      makeConfig()
    );
    assert.ok(calloutTarget);
    assert.equal(calloutTarget.quoteDepth, 1);
    assert.equal(calloutTarget.tex, "\\alpha + \\beta");
  });

  it("keeps block preview active across contained and boundary-touching selections while ignoring Ctrl+A", () => {
    const doc = "Lead\n$$\na + b\n$$\nTail";
    const blockFrom = doc.indexOf("$$");
    const blockTo = doc.lastIndexOf("$$") + 2;
    const aPos = doc.indexOf("a + b");

    // Inner partial selection
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(aPos, aPos + 3)), makeConfig())
        ?.tex,
      "a + b"
    );

    // Full block selection including outer `$$` delimiters (forward & backward)
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(blockFrom, blockTo)), makeConfig())
        ?.tex,
      "a + b"
    );
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(blockTo, blockFrom)), makeConfig())
        ?.tex,
      "a + b"
    );

    // Dragging from prose above into block math (head inside block)
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(0, aPos + 2)), makeConfig())?.tex,
      "a + b"
    );

    // Whole-document selection (`Ctrl+A`) does not activate
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(doc, EditorSelection.single(0, doc.length)), makeConfig()),
      null
    );
  });

  it("rejects unclosed blocks, inline math, empty blocks, table cells, disabled setting, readOnly, and multi-cursor", () => {
    const unclosed = "$$\nx^2 + 1\nnext paragraph";
    assert.equal(resolveBlockMathPreviewTarget(makeState(unclosed, 5), makeConfig()), null);

    const inlineDoc = "value $x^2$ end";
    assert.equal(resolveBlockMathPreviewTarget(makeState(inlineDoc, 8), makeConfig()), null);

    const emptyBlock = "$$\n   \n$$";
    assert.equal(resolveBlockMathPreviewTarget(makeState(emptyBlock, 4), makeConfig()), null);

    const tableDoc = "| col1 | col2 |\n| --- | --- |\n| $$x^2$$ | ok |";
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(tableDoc, tableDoc.indexOf("x^2") + 1), makeConfig()),
      null
    );

    const closed = "$$\nx^2\n$$";
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(closed, 4), makeConfig({ blockPreviewCursorEnabled: false })),
      null
    );
    assert.equal(resolveBlockMathPreviewTarget(makeState(closed, 4, true), makeConfig()), null);
    assert.equal(
      resolveBlockMathPreviewTarget(
        makeState(closed, EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(5)])),
        makeConfig()
      ),
      null
    );
  });

  it("classifies block preview transitions cleanly across Live Preview, Visual Math, and readOnly", () => {
    const base = {
      docChanged: false,
      selectionChanged: false,
      syntaxTreeChanged: false,
      relevantEffect: false,
      prevLivePreview: true,
      nextLivePreview: true,
      prevVisual: false,
      nextVisual: false,
      prevReadOnly: false,
      nextReadOnly: false,
    };

    assert.equal(classifyBlockPreviewTransition(base), "keep");
    assert.equal(classifyBlockPreviewTransition({ ...base, selectionChanged: true }), "recompute");
    assert.equal(classifyBlockPreviewTransition({ ...base, syntaxTreeChanged: true }), "recompute");
    assert.equal(classifyBlockPreviewTransition({ ...base, nextVisual: true }), "clear");
    assert.equal(classifyBlockPreviewTransition({ ...base, nextLivePreview: false }), "clear");
    assert.equal(classifyBlockPreviewTransition({ ...base, nextReadOnly: true }), "clear");
    assert.equal(
      classifyBlockPreviewTransition({ ...base, prevReadOnly: true, nextReadOnly: false }),
      "recompute"
    );
  });

  it("[PLAN 115 / BUG-57] rejects %-comment-only block math while resolving escaped \\% and commented formulas with content", () => {
    const commentOnly = "$$\n% just a comment\n$$";
    assert.equal(resolveBlockMathPreviewTarget(makeState(commentOnly, 5), makeConfig()), null);

    const quotedCommentOnly = "> $$\n> % line 1\n> % line 2\n> $$";
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(quotedCommentOnly, quotedCommentOnly.indexOf("line 1")), makeConfig()),
      null
    );

    const escapedPct = "$$\n\\%\n$$";
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(escapedPct, escapedPct.indexOf("\\%")), makeConfig())?.tex,
      "\\%"
    );

    const commentWithMath = "$$\n% header\nx + 1\n$$";
    assert.equal(
      resolveBlockMathPreviewTarget(makeState(commentWithMath, commentWithMath.indexOf("x + 1")), makeConfig())?.tex,
      "% header\nx + 1"
    );
  });
});

describe("PLAN 115 — BlockMathNativeSuppressor (BUG-56, BUG-78, BUG-99)", () => {
  interface FakeEl {
    classes: Set<string>;
    classList: {
      contains: (c: string) => boolean;
      add: (c: string) => void;
      remove: (c: string) => void;
    };
    isConnected: boolean;
    nextElementSibling: FakeEl | null;
    previousElementSibling: FakeEl | null;
    querySelector: (sel: string) => unknown;
  }

  function mkFakeEl(
    classes: string[],
    opts?: { descendants?: Record<string, boolean>; isConnected?: boolean }
  ): FakeEl {
    const set = new Set(classes);
    const desc = opts?.descendants ?? {};
    return {
      classes: set,
      classList: {
        contains: (c: string) => set.has(c),
        add: (c: string) => set.add(c),
        remove: (c: string) => set.delete(c),
      },
      isConnected: opts?.isConnected ?? true,
      nextElementSibling: null,
      previousElementSibling: null,
      querySelector: (sel: string) => {
        for (const part of sel.split(",").map((s) => s.trim())) {
          if (desc[part]) return {};
        }
        return null;
      },
    };
  }

  it("[BUG-99] strictly accepts native block-math nodes and rejects callouts, tables, and markdown/HTML embeds", () => {
    assert.equal(isNativeLivePreviewCandidate(null), false);
    assert.equal(isNativeLivePreviewCandidate(mkFakeEl(["math-block"]) as unknown as Element), true);
    assert.equal(isNativeLivePreviewCandidate(mkFakeEl(["cm-embed-block", "cm-math"]) as unknown as Element), true);
    assert.equal(
      isNativeLivePreviewCandidate(
        mkFakeEl(["cm-embed-block"], { descendants: { ".math-block": true } }) as unknown as Element
      ),
      true
    );
    assert.equal(
      isNativeLivePreviewCandidate(
        mkFakeEl(["cm-preview-code-block"], { descendants: { ".math-block": true } }) as unknown as Element
      ),
      true
    );

    // Rejected direct classes
    for (const badCls of [
      ["sl-block-preview"],
      ["sl-visual-block"],
      ["cm-embed-block", "cm-callout"],
      ["cm-embed-block", "cm-table-widget"],
      ["cm-embed-block", "markdown-embed"],
      ["cm-embed-block", "internal-embed"],
      ["cm-embed-block", "cm-html-embed"],
      ["cm-embed-block"],
    ]) {
      assert.equal(
        isNativeLivePreviewCandidate(
          mkFakeEl(badCls, { descendants: { ".math-block": true } }) as unknown as Element
        ),
        badCls.length === 1 && badCls[0] === "cm-embed-block" ? true : false,
        `Unexpected candidate classification for ${badCls.join(".")}`
      );
    }

    // Rejected wrapper `.cm-embed-block` / `.cm-preview-code-block` containing nested non-math embeds + `.math-block`
    for (const nestedBad of [".callout", ".cm-callout", ".cm-table-widget", ".markdown-embed", ".internal-embed"]) {
      assert.equal(
        isNativeLivePreviewCandidate(
          mkFakeEl(["cm-embed-block"], {
            descendants: { ".math-block": true, [nestedBad]: true },
          }) as unknown as Element
        ),
        false,
        `Must reject wrapper containing ${nestedBad}`
      );
      assert.equal(
        isNativeLivePreviewCandidate(
          mkFakeEl(["cm-preview-code-block"], {
            descendants: { ".math-block": true, [nestedBad]: true },
          }) as unknown as Element
        ),
        false,
        `Must reject preview code block containing ${nestedBad}`
      );
    }
  });

  it("[BUG-56] distinguishes same-line sibling block math from single-block trailing text", () => {
    // Two blocks on same line: `$$a$$ $$b$$` -> targeting `$$a$$` must NOT hide `$$b$$` at pos 6 or endLineTo (11)
    const dualDoc = "$$a$$ $$b$$";
    const dualState = makeState(dualDoc, 3);
    const leftTarget = resolveBlockMathPreviewTarget(dualState, makeConfig())!;
    assert.ok(leftTarget);
    assert.equal(isCandidatePosForTarget(dualState, -1, leftTarget), false);
    assert.equal(isCandidatePosForTarget(dualState, 0, leftTarget), true);
    assert.equal(isCandidatePosForTarget(dualState, 5, leftTarget), true);
    assert.equal(isCandidatePosForTarget(dualState, 6, leftTarget), false);
    assert.equal(isCandidatePosForTarget(dualState, dualDoc.length, leftTarget), false);

    // Adjacent `$$a$$$$b$$` with zero space between blocks
    const adjDoc = "$$a$$$$b$$";
    const adjState = makeState(adjDoc, 3);
    const adjTarget = resolveBlockMathPreviewTarget(adjState, makeConfig())!;
    assert.equal(isCandidatePosForTarget(adjState, adjDoc.length, adjTarget), false);

    // Single block with trailing prose or inline math or inline code `$$` -> endLineTo IS accepted
    for (const singleDoc of ["foo $$a$$ bar", "$$a$$ $b$", "$$a$$ `$$`"]) {
      const s = makeState(singleDoc, singleDoc.indexOf("a"));
      const t = resolveBlockMathPreviewTarget(s, makeConfig())!;
      assert.ok(t);
      assert.equal(isCandidatePosForTarget(s, t.blockTo, t), true, singleDoc);
      assert.equal(isCandidatePosForTarget(s, t.endLineTo, t), true, singleDoc);
      if (t.endLineTo > t.blockTo + 1) {
        assert.equal(isCandidatePosForTarget(s, t.blockTo + 1, t), false, singleDoc);
      }
    }
  });

  it("[BUG-78] observes contentDOM only while active and re-suppresses async native .math-block replacements", () => {
    const doc = "$$\nx^2\n$$";
    const state = makeState(doc, 4);
    let target: BlockMathPreviewTarget | null = resolveBlockMathPreviewTarget(state, makeConfig());
    assert.ok(target);

    const previewEl = mkFakeEl(["sl-block-preview"]);
    const native1 = mkFakeEl(["cm-embed-block", "cm-math"]);
    const native2 = mkFakeEl(["cm-embed-block", "cm-math"]);
    previewEl.nextElementSibling = native1;

    const posMap = new Map<unknown, number>([
      [native1, target.endLineTo],
      [native2, target.endLineTo],
    ]);

    const contentChildren: FakeEl[] = [previewEl, native1];
    const contentDOM = { children: contentChildren } as unknown as HTMLElement;
    const editorDom = { contains: () => true } as unknown as HTMLElement;

    let observeCalls = 0;
    let disconnectCalls = 0;
    let lastObserverCb: ((records: MutationRecord[]) => void) | null = null;
    const g = globalThis as unknown as Record<string, unknown>;
    const prevMO = g.MutationObserver;
    g.MutationObserver = class FakeMutationObserver {
      constructor(cb: (records: MutationRecord[]) => void) {
        lastObserverCb = cb;
      }
      observe(_el: unknown, opts: { childList?: boolean; subtree?: boolean }) {
        assert.equal(opts.childList, true);
        assert.equal(opts.subtree, undefined);
        observeCalls++;
      }
      disconnect() {
        disconnectCalls++;
      }
    };

    try {
      const pendingMeasures: Array<{ read: () => unknown; write: (v: unknown) => void }> = [];
      const flushMeasures = () => {
        for (const m of pendingMeasures.splice(0, pendingMeasures.length)) {
          m.write(m.read());
        }
      };

      const fakeView = {
        state,
        dom: editorDom,
        contentDOM,
        posAtDOM: (el: unknown) => posMap.get(el) ?? -1,
        requestMeasure: (spec: { read: () => unknown; write: (v: unknown) => void }) => {
          pendingMeasures.push(spec);
        },
      } as unknown as EditorView;

      const suppressor = new BlockMathNativeSuppressor(fakeView, () => target);
      suppressor.sync();
      assert.equal(observeCalls, 1);
      assert.equal(disconnectCalls, 0);
      flushMeasures();
      assert.equal(native1.classes.has("sl-native-block-preview-hidden"), true);

      // Simulate Obsidian asynchronously detaching native1 and mounting native2 without a CM6 update
      native1.isConnected = false;
      previewEl.nextElementSibling = native2;
      contentChildren.splice(1, 1, native2);
      lastObserverCb!([
        {
          removedNodes: [native1],
          addedNodes: [native2],
        } as unknown as MutationRecord,
      ]);
      flushMeasures();
      assert.equal(native1.classes.has("sl-native-block-preview-hidden"), false);
      assert.equal(native2.classes.has("sl-native-block-preview-hidden"), true);

      // Leaving block math disconnects observer and restores suppressed class
      target = null;
      suppressor.sync();
      assert.equal(disconnectCalls, 1);
      assert.equal(native2.classes.has("sl-native-block-preview-hidden"), false);

      // Re-entering re-observes; destroy disconnects cleanly
      target = resolveBlockMathPreviewTarget(state, makeConfig());
      suppressor.sync();
      assert.equal(observeCalls, 2);
      flushMeasures();
      assert.equal(native2.classes.has("sl-native-block-preview-hidden"), true);

      suppressor.destroy();
      assert.equal(disconnectCalls, 2);
      assert.equal(native2.classes.has("sl-native-block-preview-hidden"), false);
    } finally {
      g.MutationObserver = prevMO;
    }
  });
});
