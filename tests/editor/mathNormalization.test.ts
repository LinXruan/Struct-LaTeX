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
import { editorLivePreviewField } from "obsidian";
import {
  getLeadingIndentWidth,
  isLineInMarkdownListContinuation,
} from "../../src/editor/markdownContainer";
import {
  isTopLevelBlockEligibleLine,
  resolveBlockMathNormalizationIndent,
} from "../../src/editor/mathLinePolicy";
import {
  canPromoteBlockMathToVisual,
  MathNormalizationPlugin,
} from "../../src/editor/mathNormalization";
import { findMathRegion } from "../../src/editor/mathRegion";
import {
  enterVisualRegionAtBoundary,
  isVisualEntryEligibleRegion,
} from "../../src/editor/visual/visualBoundaryEntry";
import { VisualMathRuntime } from "../../src/editor/visual/visualMathRuntime";
import {
  findEntryRegionForArrow,
  isVisualEligibleRegion,
  visualMathActiveFacet,
} from "../../src/editor/visual/visualRegionLocator";
import { MathNormalizationConfig } from "../../src/input/types";
import { createFullHyperMdLanguage } from "../helpers/mockHyperMdLang";

function createNormalizationHarness(opts: {
  doc: string;
  cursor?: number;
  config?: Partial<MathNormalizationConfig>;
  visualActive?: boolean;
  visualEnabled?: boolean;
  livePreview?: boolean;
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
      editorLivePreviewField.init(() => opts.livePreview ?? false),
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
    isVisualEnabled: () => opts.visualEnabled ?? false,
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

  it("breaks scope='visual' deadlock by promoting top-level mid-line and trailing-space block math while skipping lists, headings, and indented blocks", async () => {
    // Under scope='visual' + Live Preview + visualEnabled, entering mid-line block math promotes it to standalone
    const hPromo = createNormalizationHarness({
      doc: "设 $y_2$ ， $$x_1 + 1$$",
      cursor: 0,
      config: { mathNormalizationScope: "visual" },
      visualActive: false,
      visualEnabled: true,
      livePreview: true,
    });
    const blockStart = hPromo.getDoc().indexOf("$$");
    hPromo.setCursor(blockStart + 2);
    await hPromo.flush();
    assert.equal(hPromo.getDoc(), "设 $y_2$ ，\n$$\nx_{1} + 1\n$$");
    hPromo.destroy();

    // Trailing spaces after closing `$$` are natively visual-eligible and strip cleanly when active
    const hTrail = createNormalizationHarness({
      doc: "lead\n$$\nx + 1\n$$   ",
      cursor: 0,
      config: { mathNormalizationScope: "visual" },
      visualActive: true,
      visualEnabled: true,
      livePreview: true,
    });
    hTrail.setCursor(hTrail.getDoc().indexOf("x"));
    await hTrail.flush();
    assert.equal(hTrail.getDoc(), "lead\n$$\nx + 1\n$$");
    hTrail.destroy();

    // Turning normalizeBlockMathNewlines off prevents promotion of mid-line prose block math
    const hOff = createNormalizationHarness({
      doc: "设 $y_2$ ， $$x_1$$",
      cursor: 0,
      config: { mathNormalizationScope: "visual", normalizeBlockMathNewlines: false },
      visualActive: false,
      visualEnabled: true,
      livePreview: true,
    });
    hOff.setCursor(hOff.getDoc().indexOf("$$") + 2);
    await hOff.flush();
    assert.equal(hOff.getDoc(), "设 $y_2$ ， $$x_1$$");
    hOff.destroy();

    // Bare list markers, headings, and top-level/nested indented code blocks must NEVER
    // normalize or promote even in scope='all'
    for (const sample of [
      "- $$x + 1$$",
      "1. $$x + 1$$",
      "- [ ] $$x + 1$$",
      "# Heading $$x + 1$$",
      "    $$x + 1$$",
      "\t$$x + 1$$",
      "- item\n      $$x + 1$$",
    ]) {
      const h = createNormalizationHarness({
        doc: sample,
        cursor: 0,
        config: { mathNormalizationScope: "all" },
        visualEnabled: true,
        livePreview: true,
      });
      const idx = sample.indexOf("$$") + 2;
      assert.equal(
        canPromoteBlockMathToVisual(h.getState(), findMathRegion(h.getState(), idx), h.config, true),
        false,
        `Should not promote: ${sample}`
      );
      h.setCursor(idx);
      await h.flush();
      assert.equal(h.getDoc(), sample, `Should not mutate: ${sample}`);
      h.destroy();
    }
  });

  it("supports top-level 1-3 space, list 1B/2B indented normalization, symmetric multiline cleanup, and scan guards (PLAN 104)", async () => {
    assert.equal(getLeadingIndentWidth("   $$x$$"), 3);
    assert.equal(getLeadingIndentWidth("    $$x$$"), 4);
    assert.equal(getLeadingIndentWidth("\t$$x$$"), 4);
    assert.equal(getLeadingIndentWidth(" \t$$x$$"), 4);

    // Top-level 1-3 space lines (and indented fenced code above) are NOT list continuations
    for (const topDoc of [
      "   $$x + 1$$",
      "  $$x + 1$$",
      "lead\n   $$x + 1$$",
      "lead\n\n   $$x + 1$$",
      "1. item\n\npara\n   $$x + 1$$",
      "1. item\n\n  $$x + 1$$",
      "  ```\n  - fake list\n  ```\n  $$x + 1$$",
      "1. item\n\n$$\na\n$$\n\n   $$x + 1$$",
    ]) {
      const st = EditorState.create({ doc: topDoc, extensions: [language.of(createFullHyperMdLanguage(false))] });
      const pos = topDoc.lastIndexOf("$$") - 6 >= 0 && topDoc.includes("$$x + 1$$")
        ? topDoc.indexOf("$$x + 1$$")
        : topDoc.indexOf("$$");
      const lineNum = st.doc.lineAt(pos).number;
      assert.equal(isLineInMarkdownListContinuation(st.doc, lineNum), false, `Not list cont: ${topDoc}`);
      assert.equal(isTopLevelBlockEligibleLine(st, pos), true, `Top-level eligible: ${topDoc}`);
      assert.equal(resolveBlockMathNormalizationIndent(st, pos, pos + 9), "", `Top indent: ${topDoc}`);
    }

    // Tight, loose, nested, and post-multiline-math list continuations resolve exact list indent
    for (const [listDoc, expectedIndent] of [
      ["1. item\n   $$x + 1$$", "   "],
      ["1. item\n\n   $$x + 1$$", "   "],
      ["1. item\npara\n   $$x + 1$$", "   "],
      ["- item\n  $$x + 1$$", "  "],
      ["- item\n $$x + 1$$", "  "],
      ["- item\n\n  $$x + 1$$", "  "],
      ["- outer\n  - inner\n\n  $$x + 1$$", "  "],
      ["- a\n  - b\n    $$x + 1$$", "    "],
      ["1. item\n   $$\na\n   $$\n\n   $$x + 1$$", "   "],
      ["- item\n  ```\n  code\n  ```\n\n  $$x + 1$$", "  "],
    ] as const) {
      const st = EditorState.create({ doc: listDoc, extensions: [language.of(createFullHyperMdLanguage(false))] });
      const pos = listDoc.indexOf("$$x + 1$$");
      const lineNum = st.doc.lineAt(pos).number;
      assert.equal(isLineInMarkdownListContinuation(st.doc, lineNum), true, `List cont: ${listDoc}`);
      assert.equal(isTopLevelBlockEligibleLine(st, pos), false, `Not top-level: ${listDoc}`);
      assert.equal(
        resolveBlockMathNormalizationIndent(st, pos, pos + 9),
        expectedIndent,
        `List indent: ${listDoc}`
      );
      const reg = findMathRegion(st, pos + 2);
      assert.equal(isVisualEligibleRegion(st, reg), true, `Directly visual-eligible: ${listDoc}`);
    }

    // 1B: List items & list continuations with prose + `$$...$$` promote with aligned list indent
    for (const [input, expected] of [
      [
        "1. 考虑方程：   $$x_1 + 1 = 0$$",
        "1. 考虑方程：\n   $$\n   x_{1} + 1 = 0\n   $$",
      ],
      [
        "- 考虑方程：$$x + 1$$   后文",
        "- 考虑方程：\n  $$\n  x + 1\n  $$\n  后文",
      ],
      [
        "- [ ] 完成证明   $$x + 1$$",
        "- [ ] 完成证明\n  $$\n  x + 1\n  $$",
      ],
      [
        "  - 子项：   $$x + 1$$",
        "  - 子项：\n    $$\n    x + 1\n    $$",
      ],
      [
        "1. 第一行\n   说明：   $$x + 1$$   后文",
        "1. 第一行\n   说明：\n   $$\n   x + 1\n   $$\n   后文",
      ],
      // 2B: List-continuation standalone single-line & mismatched closing indent
      [
        "1. 考虑方程：\n   $$x + 1 = 0$$",
        "1. 考虑方程：\n   $$\n   x + 1 = 0\n   $$",
      ],
      [
        "- a\n  - b\n    $$x + 1$$",
        "- a\n  - b\n    $$\n    x + 1\n    $$",
      ],
      [
        "1. 考虑方程：\n   $$\n   x + 1\n$$",
        "1. 考虑方程：\n   $$\n   x + 1\n   $$",
      ],
      // Top-level multiline indented block cleans BOTH opening & closing $$ symmetrically
      [
        "   $$\n   x + 1\n   $$",
        "$$\n   x + 1\n$$",
      ],
      // Top-level prose with 1-3 leading spaces + long spaces before $$
      [
        "   设方程为     $$x + 1$$",
        "   设方程为\n$$\nx + 1\n$$",
      ],
    ] as const) {
      const h = createNormalizationHarness({
        doc: input,
        cursor: 0,
        config: { mathNormalizationScope: "visual" },
        visualActive: false,
        visualEnabled: true,
        livePreview: true,
      });
      const idx = input.indexOf("$$") + 2;
      const reg = findMathRegion(h.getState(), idx);
      if (isVisualEligibleRegion(h.getState(), reg)) {
        h.setVisualActive(true);
      }
      h.setCursor(idx);
      await h.flush();
      assert.equal(h.getDoc(), expected, `Normalized form for: ${input}`);
      // Idempotency: leaving and re-entering must not mutate further
      h.setCursor(0);
      await h.flush();
      h.setVisualActive(true);
      h.setCursor(h.getDoc().indexOf("$$") + 2);
      await h.flush();
      assert.equal(h.getDoc(), expected, `Idempotent for: ${input}`);
      h.destroy();
    }

    // Exact user reproduction: top-level 3-space `\begin{cases}` normalizes cleanly when enabled
    const userFormula =
      "   $$\\begin{cases} u_{t} - u_{xx} = 0, & -\\infty < x < \\infty,\\; t > 0, \\\\ u(x, 0) = 0, & -\\infty < x < \\infty. \\end{cases}$$\n   ";
    const hUser = createNormalizationHarness({
      doc: userFormula,
      cursor: userFormula.length,
      config: { mathNormalizationScope: "all" },
      visualActive: true,
      visualEnabled: true,
      livePreview: true,
    });
    hUser.setCursor(userFormula.indexOf("\\begin"));
    await hUser.flush();
    assert.equal(
      hUser.getDoc(),
      "$$\n\\begin{cases} u_{t} - u_{xx} = 0, & -\\infty < x < \\infty,\\; t > 0, \\\\ u(x, 0) = 0, & -\\infty < x < \\infty. \\end{cases}\n$$\n   "
    );
    hUser.destroy();

    // Cross-line arrow entry skips leading/trailing horizontal whitespace symmetrically
    const arrowDoc = "1. item\n   $$x + 1$$   \n2. next";
    const arrowState = EditorState.create({
      doc: arrowDoc,
      extensions: [language.of(createFullHyperMdLanguage(false))],
    });
    const line1End = arrowDoc.indexOf("\n");
    const line3Start = arrowDoc.indexOf("2. next");
    const fromPrev = findEntryRegionForArrow(arrowState, line1End, 1);
    const fromNext = findEntryRegionForArrow(arrowState, line3Start, -1);
    assert.ok(fromPrev);
    assert.ok(fromNext);
    assert.equal(fromPrev.blockFrom, arrowDoc.indexOf("$$"));
    assert.equal(fromNext.blockFrom, fromPrev.blockFrom);
  });

  it("synchronously promotes mid-line block math in enterVisualRegionAtBoundary and clears shifted PendingClickCoords", () => {
    const makeEnv = (doc: string, normOn: boolean) => {
      let state = EditorState.create({
        doc,
        selection: EditorSelection.cursor(0),
        extensions: [
          language.of(createFullHyperMdLanguage(false)),
          editorLivePreviewField.init(() => true),
        ],
      });
      const view = {
        get state() {
          return state;
        },
        dispatch(spec: TransactionSpec) {
          state = state.update(spec).state;
        },
      } as unknown as EditorView;
      const options = {
        isEnabled: () => true,
        getNormalizationConfig: (): MathNormalizationConfig => ({
          mathNormalizationScope: "visual",
          normalizeBlockMathNewlines: normOn,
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
      return { view, getState: () => state, options, runtime: new VisualMathRuntime(options) };
    };

    // Mid-line block math shifts down by a line -> clears stale PendingClickCoords
    const envMid = makeEnv("设 $y_2$ ， $$x_1$$", true);
    const midIdx = envMid.getState().doc.toString().indexOf("$$") + 2;
    const midReg = findMathRegion(envMid.getState(), midIdx);
    assert.ok(midReg);
    assert.equal(isVisualEntryEligibleRegion(envMid.getState(), midReg, envMid.options), true);
    envMid.runtime.setPendingClick(envMid.view, {
      clientX: 100,
      clientY: 50,
      at: Date.now(),
      regionBlockFrom: midReg.blockFrom,
    });
    assert.equal(
      enterVisualRegionAtBoundary(envMid.view, midReg, envMid.options, envMid.runtime, false, false),
      true
    );
    assert.equal(envMid.getState().doc.toString(), "设 $y_2$ ，\n$$\nx_{1}\n$$");
    assert.equal(envMid.runtime.getPendingClick(envMid.view), null);

    // Top-level 3-space block math strips leading prefix line -> shifts up -> clears PendingClickCoords
    const envLead = makeEnv("   $$x_{1}$$", true);
    const leadReg = findMathRegion(envLead.getState(), 5);
    assert.ok(leadReg);
    envLead.runtime.setPendingClick(envLead.view, {
      clientX: 100,
      clientY: 50,
      at: Date.now(),
      regionBlockFrom: leadReg.blockFrom,
    });
    assert.equal(
      enterVisualRegionAtBoundary(
        envLead.view,
        leadReg,
        envLead.options,
        envLead.runtime,
        false,
        false
      ),
      true
    );
    assert.equal(envLead.getState().doc.toString(), "$$\nx_{1}\n$$");
    assert.equal(envLead.runtime.getPendingClick(envLead.view), null);

    // List-continuation indented block math expands with matching indent (2B) WITHOUT shifting outer blockFrom -> keeps PendingClickCoords intact
    const envListLead = makeEnv("1. item\n   $$x_{1}$$", true);
    const listLeadReg = findMathRegion(envListLead.getState(), 13);
    assert.ok(listLeadReg);
    envListLead.runtime.setPendingClick(envListLead.view, {
      clientX: 100,
      clientY: 50,
      at: Date.now(),
      regionBlockFrom: listLeadReg.blockFrom,
    });
    assert.equal(
      enterVisualRegionAtBoundary(
        envListLead.view,
        listLeadReg,
        envListLead.options,
        envListLead.runtime,
        false,
        false
      ),
      true
    );
    assert.equal(envListLead.getState().doc.toString(), "1. item\n   $$\n   x_{1}\n   $$");
    assert.equal(envListLead.runtime.getPendingClick(envListLead.view)?.regionBlockFrom, 11);

    // List item with prose + `$$...$$` promotes onto indented continuation line (1B) & clears shifted PendingClickCoords
    const envListProse = makeEnv("1. 考虑方程：   $$x_1$$", true);
    const listProseIdx = envListProse.getState().doc.toString().indexOf("$$") + 2;
    const listProseReg = findMathRegion(envListProse.getState(), listProseIdx);
    assert.ok(listProseReg);
    assert.equal(isVisualEntryEligibleRegion(envListProse.getState(), listProseReg, envListProse.options), true);
    envListProse.runtime.setPendingClick(envListProse.view, {
      clientX: 100,
      clientY: 50,
      at: Date.now(),
      regionBlockFrom: listProseReg.blockFrom,
    });
    assert.equal(
      enterVisualRegionAtBoundary(
        envListProse.view,
        listProseReg,
        envListProse.options,
        envListProse.runtime,
        false,
        false
      ),
      true
    );
    assert.equal(envListProse.getState().doc.toString(), "1. 考虑方程：\n   $$\n   x_{1}\n   $$");
    assert.equal(envListProse.runtime.getPendingClick(envListProse.view), null);

    // Top-level 3-space block math with normalizeBlockMathNewlines OFF still enters visual & keeps PendingClickCoords
    const envLeadOff = makeEnv("   $$x_{1}$$", false);
    const leadOffReg = findMathRegion(envLeadOff.getState(), 5);
    assert.ok(leadOffReg);
    assert.equal(isVisualEntryEligibleRegion(envLeadOff.getState(), leadOffReg, envLeadOff.options), true);
    envLeadOff.runtime.setPendingClick(envLeadOff.view, {
      clientX: 100,
      clientY: 50,
      at: Date.now(),
      regionBlockFrom: leadOffReg.blockFrom,
    });
    assert.equal(
      enterVisualRegionAtBoundary(
        envLeadOff.view,
        leadOffReg,
        envLeadOff.options,
        envLeadOff.runtime,
        false,
        false
      ),
      true
    );
    assert.equal(envLeadOff.getState().doc.toString(), "   $$x_{1}$$");
    assert.equal(envLeadOff.runtime.getPendingClick(envLeadOff.view)?.regionBlockFrom, 3);

    // Trailing-space block math does NOT shift lines -> keeps PendingClickCoords intact
    const envTrail = makeEnv("$$\nx_1\n$$   ", true);
    const trailReg = findMathRegion(envTrail.getState(), 3);
    assert.ok(trailReg);
    envTrail.runtime.setPendingClick(envTrail.view, {
      clientX: 100,
      clientY: 50,
      at: Date.now(),
      regionBlockFrom: trailReg.blockFrom,
    });
    assert.equal(
      enterVisualRegionAtBoundary(
        envTrail.view,
        trailReg,
        envTrail.options,
        envTrail.runtime,
        false,
        false
      ),
      true
    );
    assert.equal(envTrail.getState().doc.toString(), "$$\nx_{1}\n$$");
    assert.equal(envTrail.runtime.getPendingClick(envTrail.view)?.regionBlockFrom, 0);

    // With normalizeBlockMathNewlines disabled, mid-line block math is rejected cleanly
    const envOff = makeEnv("设 $y_2$ ， $$x_1$$", false);
    const offReg = findMathRegion(envOff.getState(), midIdx);
    assert.equal(isVisualEntryEligibleRegion(envOff.getState(), offReg, envOff.options), false);
    assert.equal(
      enterVisualRegionAtBoundary(envOff.view, offReg!, envOff.options, envOff.runtime, false, false),
      false
    );
    assert.equal(envOff.getState().doc.toString(), "设 $y_2$ ， $$x_1$$");
  });
});
