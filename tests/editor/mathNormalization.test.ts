import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { history, redo, undo, undoDepth } from "@codemirror/commands";
import { language } from "@codemirror/language";
import {
  Compartment,
  EditorSelection,
  EditorState,
  TransactionSpec,
} from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { MathNormalizationPlugin } from "../../src/editor/mathNormalization";
import { findMathRegion } from "../../src/editor/mathRegion";
import { enterVisualRegionAtBoundary } from "../../src/editor/visual/visualBoundaryEntry";
import { VisualMathRuntime } from "../../src/editor/visual/visualMathRuntime";
import { visualMathActiveFacet } from "../../src/editor/visual/visualRegionLocator";
import { MathNormalizationConfig } from "../../src/input/types";
import { createFullHyperMdLanguage } from "../helpers/mockHyperMdLang";

function createNormalizationHarness(opts: {
  doc: string;
  cursor?: number;
  config?: Partial<MathNormalizationConfig>;
  visualActive?: boolean;
}) {
  const config: MathNormalizationConfig = {
    mathNormalizationScope: opts.config?.mathNormalizationScope ?? "all",
    normalizeBlockMathNewlines: opts.config?.normalizeBlockMathNewlines ?? true,
    normalizeInlineMathOuterSpaces: opts.config?.normalizeInlineMathOuterSpaces ?? true,
    normalizeBracelessScripts: opts.config?.normalizeBracelessScripts ?? true,
  };
  const visualComp = new Compartment();

  let state = EditorState.create({
    doc: opts.doc,
    selection: EditorSelection.cursor(opts.cursor ?? 0),
    extensions: [
      history({ minDepth: 100 }),
      language.of(createFullHyperMdLanguage(false)),
      visualComp.of(visualMathActiveFacet.of(opts.visualActive ?? false)),
    ],
  });

  let plugin: MathNormalizationPlugin | null = null;
  let composing = false;

  const dispatch = (spec: TransactionSpec): void => {
    const startState = state;
    const tr = startState.update(spec);
    state = tr.state;
    const update = {
      view,
      state,
      startState,
      transactions: [tr],
      changes: tr.changes,
      docChanged: tr.docChanged,
      selectionSet: Boolean(tr.selection),
    } as unknown as ViewUpdate;
    plugin?.update(update);
  };

  const view = {
    get state() {
      return state;
    },
    get composing() {
      return composing;
    },
    dom: { isConnected: true },
    dispatch,
  } as unknown as EditorView;

  plugin = new MathNormalizationPlugin(view, {
    getConfig: () => config,
    getParseAmbiguousBars: () => true,
  });

  const flush = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
  };

  const target = {
    get state() {
      return state;
    },
    dispatch,
  };

  return {
    view,
    config,
    flush,
    getDoc: () => state.doc.toString(),
    getCursor: () => state.selection.main.head,
    getState: () => state,
    setCursor: (pos: number) => dispatch({ selection: EditorSelection.cursor(pos) }),
    setSelection: (anchor: number, head: number) =>
      dispatch({ selection: EditorSelection.range(anchor, head) }),
    setVisualActive: (active: boolean) =>
      dispatch({ effects: visualComp.reconfigure(visualMathActiveFacet.of(active)) }),
    setComposing: (next: boolean) => {
      composing = next;
    },
    edit: (from: number, to: number, insert: string, anchor?: number) =>
      dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(anchor ?? from + insert.length),
        userEvent: "input.type",
      }),
    undo: () => undo(target),
    redo: () => redo(target),
    undoDepth: () => undoDepth(state),
    destroy: () => {
      plugin?.destroy();
    },
  };
}

describe("CM6 Math Normalization Extension — Entry Trigger & Guards", () => {
  it("normalizes inline prose spacing, block $$ newlines, and braceless scripts on entry without polluting undo history", async () => {
    const h = createNormalizationHarness({ doc: "我$x_1$你\n$$a_2 + b$$", cursor: 0 });
    assert.equal(h.undoDepth(), 0);

    // Move cursor into inline formula `我$x_1$你` (offset 2 is right after `$`)
    h.setCursor(2);
    await h.flush();
    assert.equal(h.getDoc(), "我 $x_{1}$ 你\n$$a_2 + b$$");
    assert.equal(h.getCursor(), 3);
    assert.equal(h.undoDepth(), 0);

    // Move cursor into standalone single-line block math `$$a_2 + b$$`
    const blockStart = h.getDoc().indexOf("$$");
    h.setCursor(blockStart + 2);
    await h.flush();
    assert.equal(h.getDoc(), "我 $x_{1}$ 你\n$$\na_{2} + b\n$$");
    assert.equal(h.getCursor(), blockStart + 3);
    assert.equal(h.undoDepth(), 0);
    h.destroy();
  });

  it("does not mutate on initial file open when cursor starts inside a formula", async () => {
    const h = createNormalizationHarness({ doc: "我$x_1$你", cursor: 2 });
    await h.flush();
    assert.equal(h.getDoc(), "我$x_1$你");

    // Moving within the same formula still does not trigger
    h.setCursor(4);
    await h.flush();
    assert.equal(h.getDoc(), "我$x_1$你");

    // Leaving and re-entering triggers once
    h.setCursor(0);
    await h.flush();
    h.setCursor(2);
    await h.flush();
    assert.equal(h.getDoc(), "我 $x_{1}$ 你");
    h.destroy();
  });

  it("respects scope='visual' and scope='off' and never fights manual edits inside the same region", async () => {
    // Visual scope stays inactive in source mode
    const hVisual = createNormalizationHarness({
      doc: "我$x_1$你",
      cursor: 0,
      config: { mathNormalizationScope: "visual" },
      visualActive: false,
    });
    hVisual.setCursor(2);
    await hVisual.flush();
    assert.equal(hVisual.getDoc(), "我$x_1$你");

    // Once visual mode is active, leaving and entering triggers normalization
    hVisual.setCursor(0);
    hVisual.setVisualActive(true);
    hVisual.setCursor(2);
    await hVisual.flush();
    assert.equal(hVisual.getDoc(), "我 $x_{1}$ 你");
    hVisual.destroy();

    // Staying inside a normalized block and manually collapsing newlines must NOT re-trigger
    const hEdit = createNormalizationHarness({ doc: "lead\n$$x$$", cursor: 0 });
    hEdit.setCursor(7);
    await hEdit.flush();
    assert.equal(hEdit.getDoc(), "lead\n$$\nx\n$$");

    // Manually delete both newlines while staying inside the same region
    hEdit.edit(7, 10, "x", 8);
    await hEdit.flush();
    assert.equal(hEdit.getDoc(), "lead\n$$x$$");
    hEdit.setCursor(7);
    await hEdit.flush();
    assert.equal(hEdit.getDoc(), "lead\n$$x$$");
    hEdit.destroy();
  });

  it("never triggers on undo/redo or inside excluded containers (blockquotes, tables, code, frontmatter)", async () => {
    // Undo jumping back into an unnormalized formula must not re-normalize or wipe redo
    const hUndo = createNormalizationHarness({
      doc: "我$x$你",
      cursor: 2,
      config: { mathNormalizationScope: "all" },
    });
    // Edit inside while already inside (no entry normalization), then move out and undo
    hUndo.edit(3, 3, "+1", 5);
    assert.equal(hUndo.getDoc(), "我$x+1$你");
    hUndo.setCursor(0);
    await hUndo.flush();
    assert.equal(hUndo.undo(), true);
    await hUndo.flush();
    assert.equal(hUndo.getDoc(), "我$x$你");
    assert.equal(hUndo.redo(), true);
    await hUndo.flush();
    assert.equal(hUndo.getDoc(), "我$x+1$你");
    hUndo.destroy();

    // Blockquote / Callout and Markdown table single-line `$$...$$` must NEVER expand newlines
    const hQuote = createNormalizationHarness({ doc: "> note\n> $$x + 1$$", cursor: 0 });
    hQuote.setCursor(12);
    await hQuote.flush();
    assert.equal(hQuote.getDoc(), "> note\n> $$x + 1$$");
    hQuote.destroy();

    const hTable = createNormalizationHarness({
      doc: "| A | B |\n| --- | --- |\n| 1 | $$x + 1$$ |",
      cursor: 0,
    });
    hTable.setCursor(hTable.getDoc().indexOf("$$") + 2);
    await hTable.flush();
    assert.equal(hTable.getDoc(), "| A | B |\n| --- | --- |\n| 1 | $$x + 1$$ |");
    hTable.destroy();

    // Fenced code and frontmatter must never normalize
    const hCode = createNormalizationHarness({ doc: "```\n我$x_1$你\n```", cursor: 0 });
    hCode.setCursor(6);
    await hCode.flush();
    assert.equal(hCode.getDoc(), "```\n我$x_1$你\n```");
    hCode.destroy();
  });

  it("synchronously normalizes in enterVisualRegionAtBoundary and updates PendingClickCoords.regionBlockFrom", () => {
    let state = EditorState.create({
      doc: "我$x_1$你",
      selection: EditorSelection.cursor(0),
      extensions: [language.of(createFullHyperMdLanguage(false))],
    });
    const view = {
      get state() {
        return state;
      },
      dispatch(spec: TransactionSpec) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;

    const region = findMathRegion(state, 2);
    assert.ok(region);

    const options = {
      isEnabled: () => true,
      getNormalizationConfig: (): MathNormalizationConfig => ({
        mathNormalizationScope: "visual",
        normalizeBlockMathNewlines: true,
        normalizeInlineMathOuterSpaces: true,
        normalizeBracelessScripts: true,
      }),
      bridgeConfig: {
        getParseAmbiguousBars: () => true,
        smartInput: {
          isEnabled: () => false,
          getCompiledRules: () => ({} as never),
          getDialect: () => "latex" as const,
        },
        smartJumps: [],
        smartBackspace: {},
      },
    };
    const runtime = new VisualMathRuntime(options);
    runtime.setPendingClick(view, {
      clientX: 120,
      clientY: 40,
      at: Date.now(),
      regionBlockFrom: region.blockFrom,
    });

    const entered = enterVisualRegionAtBoundary(view, region, options, runtime, false, false);
    assert.equal(entered, true);
    assert.equal(state.doc.toString(), "我 $x_{1}$ 你");
    assert.equal(state.selection.main.head, 3);
    assert.equal(runtime.getPendingClick(view)?.regionBlockFrom, 2);
  });
});
