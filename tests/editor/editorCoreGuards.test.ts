import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { Compartment, EditorSelection, EditorState, StateEffect, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { editorLivePreviewField } from "obsidian";
import {
  createLiveEditorViewRegistry,
  didSyntaxTreeChange,
  isImeComposingEvent,
} from "../../src/editor/editorRefresh";
import {
  classifyInlinePreviewTransition,
  InlineMathPreviewTarget,
  resolveInlineMathPreviewTarget,
} from "../../src/editor/inlineMathPreviewState";
import { MathJaxCacheController, MathJaxNodeLike } from "../../src/editor/mathJaxCacheCore";
import {
  findEmptyBlockPairRegion,
  findEmptyInlinePairRegion,
  findEmptyMathBlockDeleteSpan,
  findMathRegion,
  isExcludedMarkdownRegion,
  MAX_MATH_BLOCK_CHARS,
  MAX_MATH_BLOCK_LINES,
  scanTreeMathRegion,
} from "../../src/editor/mathRegion";
import { createVisualMathExtension } from "../../src/editor/visual/visualMathField";
import { isVisualMathActive } from "../../src/editor/visual/visualRegionLocator";
import { compileRules } from "../../src/input/ruleCompiler";
import StructLatexPlugin from "../../src/main";
import { getLocale, setLocale } from "../../src/i18n";

const NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting-math-begin" }),
  NodeType.define({ id: 3, name: "math" }),
  NodeType.define({ id: 4, name: "formatting-math-end" }),
  NodeType.define({ id: 5, name: "inline-code" }),
  NodeType.define({ id: 6, name: "comment" }),
  NodeType.define({ id: 7, name: "hmd-frontmatter" }),
]);

class MarkdownMathTestParser extends Parser {
  constructor(private readonly parseLimit: number | null = null) {
    super();
  }

  createParse(input: Input): PartialParse {
    const limit = this.parseLimit === null ? input.length : Math.min(input.length, this.parseLimit);
    const text = input.read(0, limit);
    const buffer: number[] = [];
    let i = 0;

    while (i < text.length) {
      if (text.startsWith("%%", i)) {
        const end = text.indexOf("%%", i + 2);
        const closeTo = end === -1 ? text.length : end + 2;
        buffer.push(6, i, closeTo, 4);
        i = closeTo;
        continue;
      }
      if (text[i] === "`") {
        const end = text.indexOf("`", i + 1);
        if (end !== -1) {
          buffer.push(5, i, end + 1, 4);
          i = end + 1;
          continue;
        }
      }
      if (text.startsWith("$$", i)) {
        const end = text.indexOf("$$", i + 2);
        buffer.push(2, i, i + 2, 4);
        if (end !== -1) {
          if (end > i + 2) buffer.push(3, i + 2, end, 4);
          buffer.push(4, end, end + 2, 4);
          i = end + 2;
        } else {
          if (i + 2 < text.length) buffer.push(3, i + 2, text.length, 4);
          i = text.length;
        }
        continue;
      }
      if (text[i] === "$") {
        const end = text.indexOf("$", i + 1);
        if (end !== -1) {
          buffer.push(2, i, i + 1, 4);
          if (end > i + 1) buffer.push(3, i + 1, end, 4);
          buffer.push(4, end, end + 1, 4);
          i = end + 1;
          continue;
        }
      }
      i++;
    }

    const tree = Tree.build({ buffer, nodeSet: NODE_SET, topID: 1, length: limit });
    return {
      parsedPos: limit,
      stoppedAt: this.parseLimit,
      stopAt() {},
      advance: () => tree,
    };
  }
}

function createMathLanguage(parseLimit: number | null = null): Language {
  return new Language(defineLanguageFacet(), new MarkdownMathTestParser(parseLimit));
}

function createVisualOptions(enabled = true) {
  return {
    isEnabled: () => enabled,
    bridgeConfig: {
      getParseAmbiguousBars: () => true,
      isMac: false,
      isMobile: false,
      isSmartJumpTriggerDisabled: () => false,
      smartInput: {
        isEnabled: () => false,
        getCompiledRules: () => compileRules([]),
        getDialect: () => "latex" as const,
        getParseAmbiguousBars: () => true,
        isMac: false,
      },
      smartJumps: [],
      smartBackspace: {
        isEnabled: () => false,
        getKeybind: () => "Backspace",
        getTriggerRules: () => [],
        getParseAmbiguousBars: () => true,
        isMac: false,
      },
    },
  };
}

describe("BUG 3 — syntaxTree & readOnly refresh guards (E-01, VE-07)", () => {
  it("[E-01] detects syntaxTree-only transactions and refreshes inlineMathPreviewState", () => {
    const langComp = new Compartment();
    const doc = "Lead text and then $x^2 + 1$ tail";
    const cursorPos = doc.indexOf("x^2") + 1;

    const previewCfg = {
      inlineMathPreview: "below" as const,
      inlineMathPreviewOccupyLine: true,
      inlineMathPreviewAlign: "center" as const,
    };
    const previewField = StateField.define<InlineMathPreviewTarget | null>({
      create: (state) => resolveInlineMathPreviewTarget(state, previewCfg),
      update(prev, tr) {
        const transition = classifyInlinePreviewTransition({
          docChanged: tr.docChanged,
          selectionChanged: Boolean(tr.selection),
          syntaxTreeChanged: didSyntaxTreeChange(tr.startState, tr.state),
          relevantEffect: false,
          prevLivePreview: true,
          nextLivePreview: true,
          prevVisual: false,
          nextVisual: false,
          prevReadOnly: tr.startState.readOnly,
          nextReadOnly: tr.state.readOnly,
          hasFocus: true,
        });
        if (transition === "keep") return prev;
        if (transition === "clear") return null;
        return resolveInlineMathPreviewTarget(tr.state, previewCfg);
      },
    });

    // Initial state has parsed only the first 5 chars (cursor sits beyond parsed syntaxTree)
    let state = EditorState.create({
      doc,
      selection: EditorSelection.single(cursorPos),
      extensions: [langComp.of(language.of(createMathLanguage(5))), previewField],
    });
    assert.equal(state.field(previewField), null);

    // Simulate background syntaxTree completion with zero doc/selection changes
    const tr = state.update({
      effects: langComp.reconfigure(language.of(createMathLanguage(null))),
    });
    assert.equal(tr.docChanged, false);
    assert.equal(tr.selection, undefined);
    assert.equal(didSyntaxTreeChange(tr.startState, tr.state), true);
    state = tr.state;

    assert.equal(state.field(previewField)?.tex, "x^2 + 1");
  });

  it("[VE-07] visualMathField refreshes on syntaxTree completion and exits immediately on readOnly switch", () => {
    const langComp = new Compartment();
    const readOnlyComp = new Compartment();
    const doc = "Prefix text $a + b$ suffix";
    const cursorPos = doc.indexOf("a + b") + 1;

    let state = EditorState.create({
      doc,
      selection: EditorSelection.single(cursorPos),
      extensions: [
        editorLivePreviewField,
        langComp.of(language.of(createMathLanguage(4))),
        readOnlyComp.of(EditorState.readOnly.of(false)),
        createVisualMathExtension(createVisualOptions(true)),
      ],
    });
    assert.equal(isVisualMathActive(state), false);

    // Background parse completes -> visual math activates without doc/selection change
    const trParsed = state.update({
      effects: langComp.reconfigure(language.of(createMathLanguage(null))),
    });
    assert.equal(trParsed.docChanged, false);
    assert.equal(trParsed.selection, undefined);
    state = trParsed.state;
    assert.equal(isVisualMathActive(state), true);

    // Dynamic readOnly=true -> visual math exits immediately
    const trReadOnly = state.update({
      effects: readOnlyComp.reconfigure(EditorState.readOnly.of(true)),
    });
    assert.equal(trReadOnly.docChanged, false);
    assert.equal(trReadOnly.selection, undefined);
    state = trReadOnly.state;
    assert.equal(state.readOnly, true);
    assert.equal(isVisualMathActive(state), false);

    // Re-enable editing -> visual math restores
    state = state.update({
      effects: readOnlyComp.reconfigure(EditorState.readOnly.of(false)),
    }).state;
    assert.equal(isVisualMathActive(state), true);
  });
});

describe("BUG 3 — MathJaxCacheController zero negative caching (E-04)", () => {
  it("[E-04] never caches <mjx-merror> entries so newly loaded macros succeed immediately", async () => {
    let macroLoaded = false;
    let renderCalls = 0;

    const makeNode = (tex: string, hasError: boolean): MathJaxNodeLike => ({
      querySelector: (selector: string) => (selector === "mjx-merror" && hasError ? {} : null),
      cloneNode: () => makeNode(tex, hasError),
    });

    const cache = new MathJaxCacheController<MathJaxNodeLike, number>(
      {
        loadMathJax: () => Promise.resolve(),
        renderMath: (tex) => {
          renderCalls++;
          const hasError = tex === "\\myMacro" && !macroLoaded;
          return makeNode(tex, hasError);
        },
        finishRenderMath: () => Promise.resolve(),
        setTimer: () => 1,
        clearTimer: () => {},
      },
      2
    );

    // Pre-populate 1 valid entry so we also confirm errors never evict valid entries
    const container = {
      children: [] as MathJaxNodeLike[],
      appendChild(n: MathJaxNodeLike) {
        this.children.push(n);
        return n;
      },
    };
    cache.renderTexToElement(container, "x", false);
    await cache.flushFinishRenderMath();
    assert.ok(cache.getCachedTexDom("x", false));

    // Probe macro before it is defined -> returns error without caching
    assert.equal(cache.canRenderMathJaxTex("\\myMacro", false), false);
    const errRes = cache.renderTexToElement(container, "\\myMacro", false);
    assert.deepEqual(errRes, { ok: true, cached: false, hasError: true });
    await cache.flushFinishRenderMath();
    assert.equal(cache.getCachedTexDom("\\myMacro", false), null);
    assert.ok(cache.getCachedTexDom("x", false));

    // Macro becomes available -> immediate success, then cached after flush
    macroLoaded = true;
    const callsBefore = renderCalls;
    assert.equal(cache.canRenderMathJaxTex("\\myMacro", false), true);
    assert.equal(renderCalls, callsBefore + 1);
    await cache.flushFinishRenderMath();
    assert.ok(cache.getCachedTexDom("\\myMacro", false));
    assert.equal(cache.renderTexToElement(container, "\\myMacro", false).cached, true);
  });
});

describe("BUG 3 — fuse-exceeded math scan & excluded Markdown regions (E-06, E-07)", () => {
  it("[E-06] returns fuse-exceeded and refuses pair-delete on oversized closed $$...$$ blocks", () => {
    const overLinesBody = Array.from({ length: MAX_MATH_BLOCK_LINES + 10 }, (_, i) => `x_${i}`).join("\n");
    const overLinesDoc = `$$\n${overLinesBody}\n$$`;
    const overLinesState = EditorState.create({
      doc: overLinesDoc,
      selection: EditorSelection.single(2),
      extensions: [language.of(createMathLanguage())],
    });
    assert.equal(scanTreeMathRegion(overLinesState, 2).status, "fuse-exceeded");
    assert.equal(findEmptyMathBlockDeleteSpan(overLinesState, 2), null);

    const overCharsBody = "a".repeat(MAX_MATH_BLOCK_CHARS + 50);
    const overCharsDoc = `$$\n${overCharsBody}\n$$`;
    const overCharsState = EditorState.create({
      doc: overCharsDoc,
      selection: EditorSelection.single(2),
      extensions: [language.of(createMathLanguage())],
    });
    assert.equal(scanTreeMathRegion(overCharsState, 2).status, "fuse-exceeded");
    assert.equal(findEmptyMathBlockDeleteSpan(overCharsState, 2), null);

    // Ordinary standalone unclosed `$$|` still deletes `[0, 2]`
    const unclosedState = EditorState.create({
      doc: "$$\n",
      selection: EditorSelection.single(2),
      extensions: [language.of(createMathLanguage())],
    });
    assert.deepEqual(findEmptyMathBlockDeleteSpan(unclosedState, 2), { from: 0, to: 2 });
  });

  it("[E-07] excludes Obsidian %%...%% comments and unparsed syntaxTree tails from empty-pair fallback", () => {
    const commentInline = "%% $$ %%";
    const commentInlinePos = commentInline.indexOf("$$") + 1;
    const commentInlineState = EditorState.create({
      doc: commentInline,
      selection: EditorSelection.single(commentInlinePos),
      extensions: [language.of(createMathLanguage())],
    });
    assert.equal(isExcludedMarkdownRegion(commentInlineState, commentInlinePos), true);
    assert.equal(findEmptyInlinePairRegion(commentInlineState, commentInlinePos), null);
    assert.equal(findMathRegion(commentInlineState, commentInlinePos), null);
    assert.equal(findEmptyMathBlockDeleteSpan(commentInlineState, commentInlinePos), null);

    const commentBlock = "%% $$$$ %%";
    const commentBlockPos = commentBlock.indexOf("$$$$") + 2;
    const commentBlockState = EditorState.create({
      doc: commentBlock,
      selection: EditorSelection.single(commentBlockPos),
      extensions: [language.of(createMathLanguage())],
    });
    assert.equal(isExcludedMarkdownRegion(commentBlockState, commentBlockPos), true);
    assert.equal(findEmptyBlockPairRegion(commentBlockState, commentBlockPos), null);
    assert.equal(findMathRegion(commentBlockState, commentBlockPos), null);

    // Obsidian HyperMD overrides `comment` with `formatting-math-begin` on `$$` inside `%%...%%`,
    // while keeping `comment` (without `comment-end`) on the token right before `$$`.
    const hyperMdCommentNodes = new NodeSet([
      NodeType.none,
      NodeType.define({ id: 1, name: "Document", top: true }),
      NodeType.define({ id: 2, name: "comment_comment-start_formatting" }),
      NodeType.define({ id: 3, name: "comment" }),
      NodeType.define({ id: 4, name: "formatting_formatting-math-begin_math" }),
      NodeType.define({ id: 5, name: "comment_comment-end_formatting" }),
    ]);
    const makeHyperMdState = (doc: string, spans: Array<[number, number, number]>, pos: number) => {
      const parser = new (class extends Parser {
        createParse(input: Input): PartialParse {
          const buffer: number[] = [];
          for (const [id, from, to] of spans) buffer.push(id, from, to, 4);
          const tree = Tree.build({
            buffer,
            nodeSet: hyperMdCommentNodes,
            topID: 1,
            length: input.length,
          });
          return { parsedPos: input.length, stoppedAt: null, stopAt() {}, advance: () => tree };
        }
      })();
      return EditorState.create({
        doc,
        selection: EditorSelection.single(pos),
        extensions: [language.of(new Language(defineLanguageFacet(), parser))],
      });
    };

    const insideHyperMdComment = makeHyperMdState(
      "%% $$ %%",
      [
        [2, 0, 2],
        [3, 2, 3],
        [4, 3, 5],
        [5, 6, 8],
      ],
      4
    );
    assert.equal(isExcludedMarkdownRegion(insideHyperMdComment, 4), true);
    assert.equal(findEmptyInlinePairRegion(insideHyperMdComment, 4), null);
    assert.equal(findEmptyMathBlockDeleteSpan(insideHyperMdComment, 4), null);

    // Closed comment immediately before `$$` (`%%hi%%$$`) must NOT be treated as inside comment
    const afterClosedComment = makeHyperMdState(
      "%%hi%%$$",
      [
        [2, 0, 2],
        [3, 2, 4],
        [5, 4, 6],
        [4, 6, 8],
      ],
      7
    );
    assert.equal(isExcludedMarkdownRegion(afterClosedComment, 7), false);
    assert.ok(findEmptyInlinePairRegion(afterClosedComment, 7));

    // Beyond parsed syntaxTree frontier (`parseLimit = 5`, cursor at unparsed `$$`)
    const unparsedDoc = "hello ```latex\n$$\n```";
    const unparsedPos = unparsedDoc.indexOf("$$") + 1;
    const unparsedState = EditorState.create({
      doc: unparsedDoc,
      selection: EditorSelection.single(unparsedPos),
      extensions: [language.of(createMathLanguage(5))],
    });
    assert.equal(isExcludedMarkdownRegion(unparsedState, unparsedPos), true);
    assert.equal(findEmptyInlinePairRegion(unparsedState, unparsedPos), null);
    assert.equal(findMathRegion(unparsedState, unparsedPos), null);
    assert.equal(findEmptyMathBlockDeleteSpan(unparsedState, unparsedPos), null);
  });
});

describe("BUG 3 — IME guard, live view registry & async onload unload guard (E-02, E-05)", () => {
  it("recognizes all five IME composition signals via isImeComposingEvent", () => {
    assert.equal(isImeComposingEvent({ isComposing: false, keyCode: 65, key: "a" }, { composing: false }, false), false);
    assert.equal(isImeComposingEvent({ isComposing: true }, null, false), true);
    assert.equal(isImeComposingEvent({ keyCode: 229 }, null, false), true);
    assert.equal(isImeComposingEvent({ key: "Process" }, null, false), true);
    assert.equal(isImeComposingEvent({}, { composing: true }, false), true);
    assert.equal(isImeComposingEvent({}, null, true), true);
  });

  it("[E-05 / BUG-81] skips disconnected views without evicting them, flushes queued effects on reconnect, and removes only on destroy", async () => {
    const registry = createLiveEditorViewRegistry();
    const effectA = StateEffect.define<null>();
    const effectB = StateEffect.define<null>();
    const dispatched: Array<{ id: number; count: number }> = [];

    const makeFakeView = (id: number, connected: boolean) => {
      const dom = { isConnected: connected };
      const view = {
        dom,
        dispatch: (spec: { effects?: readonly StateEffect<unknown>[] }) => {
          dispatched.push({ id, count: spec.effects?.length ?? 0 });
        },
      } as unknown as EditorView;
      return { view, dom };
    };

    const pluginSpec = registry.extension as unknown as {
      create: (view: EditorView) => {
        update?: (u: { view: EditorView }) => void;
        destroy?: () => void;
      };
    };
    const v1 = makeFakeView(1, true);
    const v2 = makeFakeView(2, true);
    const v3 = makeFakeView(3, false);

    const p1 = pluginSpec.create(v1.view);
    const p2 = pluginSpec.create(v2.view);
    const p3 = pluginSpec.create(v3.view);

    registry.dispatchEffects([effectA.of(null)]);
    assert.deepEqual(
      dispatched.map((d) => d.id),
      [1, 2]
    );

    // Reconnecting v3 delivers queued effects on update() via microtask and stays registered
    dispatched.length = 0;
    v3.dom.isConnected = true;
    p3.update?.({ view: v3.view });
    await Promise.resolve();
    assert.deepEqual(dispatched, [{ id: 3, count: 1 }]);

    // Subsequent broadcast reaches v3 too
    dispatched.length = 0;
    registry.dispatchEffects([effectB.of(null)]);
    assert.deepEqual(
      dispatched.map((d) => d.id),
      [1, 2, 3]
    );

    // Only destroy() permanently unregisters a view
    dispatched.length = 0;
    p1.destroy?.();
    p3.destroy?.();
    registry.dispatchEffects([effectA.of(null)]);
    assert.deepEqual(
      dispatched.map((d) => d.id),
      [2]
    );

    dispatched.length = 0;
    registry.clear();
    p2.destroy?.();
    registry.dispatchEffects([effectA.of(null)]);
    assert.deepEqual(dispatched, []);
  });

  it("[E-02] aborts async onload cleanly when onunload fires mid-flight", async () => {
    const prevLocale = getLocale();
    setLocale("en");

    let resolveLoadData!: (value: unknown) => void;
    const loadDataPromise = new Promise<unknown>((res) => {
      resolveLoadData = res;
    });

    let extensionsRegistered = 0;
    let commandsAdded = 0;
    let settingTabsAdded = 0;

    const plugin = new StructLatexPlugin({} as never, { id: "struct-latex", dir: "" } as never);
    Object.assign(plugin, {
      app: { keymap: { popScope() {}, pushScope() {} } },
      manifest: { id: "struct-latex", dir: "" },
      loadData: () => loadDataPromise,
      registerEditorExtension: () => {
        extensionsRegistered++;
      },
      addCommand: () => {
        commandsAdded++;
      },
      addSettingTab: () => {
        settingTabsAdded++;
      },
    });

    const loadTask = plugin.onload();
    plugin.onunload();
    resolveLoadData({ language: "zh" });
    await loadTask;

    assert.equal(getLocale(), "en");
    assert.equal(extensionsRegistered, 0);
    assert.equal(commandsAdded, 0);
    assert.equal(settingTabsAdded, 0);

    setLocale(prevLocale);
  });
});
