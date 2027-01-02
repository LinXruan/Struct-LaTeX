import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorSelection, EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { findMathRegion } from "../../src/editor/mathRegion";
import {
  canCommitAsyncVisualCut,
  classifyProxyBeforeInput,
  classifyProxyInput,
  PROXY_SENTINEL,
} from "../../src/editor/visual/proxyInputProtocol";
import {
  VisualBridgeConfig,
  VisualEditSession,
} from "../../src/editor/visual/visualEditSession";
import { executeVisualDeleteSelectionIfInsideMath } from "../../src/editor/visual/visualSelectionActions";
import { VISUAL_PROXY_CLASS } from "../../src/editor/visual/visualEditorFocusBridge";
import {
  shouldBypassObsidianRootScope,
  VisualKeyboardController,
} from "../../src/editor/visual/visualKeyboardController";
import {
  isVisualProxyComposing,
  VisualMathRuntime,
} from "../../src/editor/visual/visualMathField";
import { VisualProxyAdapter } from "../../src/editor/visual/visualProxyAdapter";
import { setLocale, t } from "../../src/i18n";
import { compileRules } from "../../src/input/ruleCompiler";
import { refreshRegisteredCommandNames, RegisteredCommandEntry } from "../../src/main";
import { JUMP_FEATURE_CONFIGS } from "../../src/settings/settingsNormalizer";

const MATH_NODE_SET = new NodeSet([
  NodeType.none,
  NodeType.define({ id: 1, name: "Document", top: true }),
  NodeType.define({ id: 2, name: "formatting_formatting-math_formatting-math-begin_math_math-block" }),
  NodeType.define({ id: 3, name: "math_math-block" }),
  NodeType.define({ id: 4, name: "formatting_formatting-math_formatting-math-end_math_math-block" }),
  NodeType.define({ id: 5, name: "formatting-math-begin" }),
  NodeType.define({ id: 6, name: "math" }),
  NodeType.define({ id: 7, name: "formatting-math-end" }),
]);

function createSingleMathLanguage(isBlock: boolean): Language {
  const parser = new (class extends Parser {
    createParse(input: Input): PartialParse {
      const text = input.read(0, input.length);
      const delimLen = isBlock ? 2 : 1;
      const beginId = isBlock ? 2 : 5;
      const bodyId = isBlock ? 3 : 6;
      const endId = isBlock ? 4 : 7;
      const buffer: number[] = [];
      if (text.length >= delimLen * 2) {
        buffer.push(beginId, 0, delimLen, 4);
        if (text.length > delimLen * 2) {
          buffer.push(bodyId, delimLen, text.length - delimLen, 4);
        }
        buffer.push(endId, text.length - delimLen, text.length, 4);
      }
      const tree = Tree.build({ buffer, nodeSet: MATH_NODE_SET, topID: 1, length: text.length });
      return {
        parsedPos: text.length,
        stoppedAt: null,
        stopAt() {},
        advance() {
          return tree;
        },
      };
    }
  })();
  return new Language(defineLanguageFacet({}), parser, [], "mock-math");
}

function createVisualHarness(
  doc: string,
  selection: { anchor: number; head?: number },
  opts?: {
    isBlock?: boolean;
    smartBackspaceEnabled?: boolean;
    writeClipboardText?: (text: string) => Promise<boolean>;
  }
) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.single(selection.anchor, selection.head ?? selection.anchor),
    extensions: [language.of(createSingleMathLanguage(Boolean(opts?.isBlock)))],
  });
  const view = {
    get state() {
      return state;
    },
    composing: false,
    contentDOM: {},
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;

  const region = findMathRegion(state, selection.anchor);
  assert.ok(region, `Expected math region at ${selection.anchor} in ${JSON.stringify(doc)}`);

  const config: VisualBridgeConfig = {
    getParseAmbiguousBars: () => true,
    isMac: false,
    isMobile: false,
    writeClipboardText: opts?.writeClipboardText,
    smartInput: {
      isEnabled: () => false,
      getCompiledRules: () => compileRules([]),
      getDialect: () => "latex",
      getParseAmbiguousBars: () => true,
      isMac: false,
    },
    smartJumps: [],
    smartBackspace: {
      isEnabled: () => opts?.smartBackspaceEnabled ?? true,
      getParseAmbiguousBars: () => true,
      getTriggerRules: () => [],
      isMac: false,
    },
  };

  const active = {
    region,
    source: state.doc.sliceString(region.contentFrom, region.contentTo),
    stops: [],
  };

  const session = new VisualEditSession(view, active, config);
  return { view, region, active, config, session, getState: () => state };
}

function makeKeyEvent(
  key: string,
  opts: Partial<{
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    isComposing: boolean;
    keyCode: number;
  }> = {}
) {
  let prevented = false;
  let stopped = false;
  const ev = {
    key,
    ctrlKey: opts.ctrlKey ?? false,
    metaKey: opts.metaKey ?? false,
    altKey: opts.altKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    isComposing: opts.isComposing ?? false,
    keyCode: opts.keyCode ?? 0,
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  } as unknown as KeyboardEvent;
  return { ev, isPrevented: () => prevented, isStopped: () => stopped };
}

function makeMockProxyElement() {
  const doc = { activeElement: null as unknown };
  const classes = new Set<string>([VISUAL_PROXY_CLASS]);
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const el = {
    className: VISUAL_PROXY_CLASS,
    classList: {
      contains: (cls: string) => classes.has(cls),
      add: (cls: string) => classes.add(cls),
      remove: (cls: string) => classes.delete(cls),
    },
    rows: 1,
    value: "",
    isConnected: true,
    style: { setProperty: () => undefined },
    ownerDocument: doc,
    setSelectionRange: () => undefined,
    focus: () => {
      doc.activeElement = el;
    },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    emit(type: string, event: unknown) {
      for (const fn of listeners.get(type) ?? []) {
        fn(event);
      }
    },
  };
  return { el, doc };
}

describe("BUG 8 — VE-09: strict whitelist proxyInputProtocol & blur composition commit", () => {
  it("ignores non-backspace destructive and history inputTypes even when sentinel is cleared", () => {
    for (const inputType of [
      "deleteContentForward",
      "deleteByCut",
      "deleteByDrag",
      "historyUndo",
      "historyRedo",
    ]) {
      assert.deepEqual(classifyProxyInput("", inputType, false, null), { kind: "ignore" });
      assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}abc`, inputType, false, null), {
        kind: "ignore",
      });
    }
    // Legacy host without inputType clearing sentinel still maps to backspace
    assert.deepEqual(classifyProxyInput("", "", false, null), { kind: "backspace" });
  });

  it("blocks unpaired composition inputTypes and event.isComposing without resetting buffer", () => {
    assert.deepEqual(
      classifyProxyInput(`${PROXY_SENTINEL}ni`, "insertCompositionText", false, null, false),
      { kind: "ignore" }
    );
    assert.deepEqual(
      classifyProxyInput("", "deleteCompositionText", false, null, false),
      { kind: "ignore" }
    );
    assert.deepEqual(
      classifyProxyInput(`${PROXY_SENTINEL}ni`, "insertText", false, null, true),
      { kind: "ignore" }
    );
    assert.deepEqual(classifyProxyBeforeInput("insertCompositionText", true, false), {
      kind: "none",
    });

    const h = createVisualHarness("$x$", { anchor: 2 });
    const { el } = makeMockProxyElement();
    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateEl = g.createEl;
    g.createEl = () => el;

    try {
      new VisualProxyAdapter({} as Document, {
        getView: () => h.view,
        getActiveContext: () => h.active,
        getBridgeConfig: () => h.config,
        getGeometry: () => null,
        isOwnedFocusTarget: () => false,
        scheduleViewFocusSync: () => undefined,
        setWantsFocus: () => undefined,
        onFocusChanged: () => undefined,
        hideTransientUi: () => undefined,
        returnFocusToEditor: () => undefined,
      });

      el.value = `${PROXY_SENTINEL}zhong`;
      el.emit("input", { inputType: "insertCompositionText", isComposing: false });
      assert.equal(h.getState().doc.toString(), "$x$");
      assert.equal(el.value, `${PROXY_SENTINEL}zhong`);
    } finally {
      g.createEl = prevCreateEl;
    }
  });

  it("commits pending Gboard composition text on blur without double-committing on late compositionend", () => {
    const h = createVisualHarness("$x$", { anchor: 2 });
    const { el } = makeMockProxyElement();
    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateEl = g.createEl;
    g.createEl = () => el;

    try {
      const adapter = new VisualProxyAdapter({} as Document, {
        getView: () => h.view,
        getActiveContext: () => h.active,
        getBridgeConfig: () => h.config,
        getGeometry: () => null,
        isOwnedFocusTarget: () => false,
        scheduleViewFocusSync: () => undefined,
        setWantsFocus: () => undefined,
        onFocusChanged: () => undefined,
        hideTransientUi: () => undefined,
        returnFocusToEditor: () => undefined,
      });

      el.emit("compositionstart", {});
      assert.equal(adapter.isComposing(), true);
      el.value = `${PROXY_SENTINEL}+y`;
      el.emit("blur", { relatedTarget: null });

      assert.equal(adapter.isComposing(), false);
      assert.equal(h.getState().doc.toString(), "$x+y$");
      assert.equal(el.value, PROXY_SENTINEL);

      // Late compositionend after blur must be a no-op
      el.emit("compositionend", {});
      assert.equal(h.getState().doc.toString(), "$x+y$");
    } finally {
      g.createEl = prevCreateEl;
    }
  });
});

describe("BUG 8 — VE-02 & E-08: unified IME guard across proxy, controller, and delete command", () => {
  it("passes proxy composing state and blocks keyCode === 229 across adapter, controller, and root scope", () => {
    const h = createVisualHarness("$x+y$", { anchor: 3 });
    const { el } = makeMockProxyElement();
    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateEl = g.createEl;
    g.createEl = () => el;

    try {
      new VisualProxyAdapter({} as Document, {
        getView: () => h.view,
        getActiveContext: () => h.active,
        getBridgeConfig: () => h.config,
        getGeometry: () => null,
        isOwnedFocusTarget: () => false,
        scheduleViewFocusSync: () => undefined,
        setWantsFocus: () => undefined,
        onFocusChanged: () => undefined,
        hideTransientUi: () => undefined,
        returnFocusToEditor: () => undefined,
      });

      // Active proxy composition with event.isComposing === false must not consume Enter/Backspace
      el.emit("compositionstart", {});
      const enterEv = makeKeyEvent("Enter", { isComposing: false });
      el.emit("keydown", enterEv.ev);
      assert.equal(enterEv.isPrevented(), false);
      assert.equal(h.getState().doc.toString(), "$x+y$");

      el.emit("compositionend", {});

      // keyCode === 229 even when composing === false must be ignored everywhere
      const ime229 = makeKeyEvent("Backspace", { isComposing: false, keyCode: 229 });
      el.emit("keydown", ime229.ev);
      assert.equal(ime229.isPrevented(), false);
      assert.equal(h.getState().doc.toString(), "$x+y$");

      const ctrl = new VisualKeyboardController(h.view, h.active, null, h.config, () => undefined);
      const ime229Ctrl = makeKeyEvent("Enter", { isComposing: false, keyCode: 229 });
      ctrl.handleKeydown(ime229Ctrl.ev, false);
      assert.equal(ime229Ctrl.isPrevented(), false);
      assert.equal(shouldBypassObsidianRootScope(ime229Ctrl.ev, false), false);
    } finally {
      g.createEl = prevCreateEl;
    }
  });

  it("guards executeVisualDeleteSelectionIfInsideMath against view.composing and active proxy composing", () => {
    const h = createVisualHarness("$x+y$", { anchor: 1, head: 4 });
    const runtime = new VisualMathRuntime({
      isEnabled: () => true,
      bridgeConfig: h.config,
    });
    let composing = true;
    runtime.registerSession(h.view, {
      focusProxy: () => true,
      isProxyComposing: () => composing,
    });

    assert.equal(runtime.isActiveProxyComposing(h.view), true);
    assert.equal(isVisualProxyComposing(h.view), true);
    assert.equal(executeVisualDeleteSelectionIfInsideMath(h.view, true), false);
    assert.equal(h.getState().doc.toString(), "$x+y$");

    composing = false;
    (h.view as unknown as { composing: boolean }).composing = true;
    assert.equal(executeVisualDeleteSelectionIfInsideMath(h.view, true), false);
    assert.equal(h.getState().doc.toString(), "$x+y$");

    (h.view as unknown as { composing: boolean }).composing = false;
    assert.equal(executeVisualDeleteSelectionIfInsideMath(h.view, true), true);
    assert.equal(h.getState().doc.toString(), "$$");
  });
});

describe("BUG 8 — VE-11: transactional async cut/copy & clipboard failure notice", () => {
  it("preserves selection and shows Notice when Mod+X clipboard write fails", async () => {
    const notices: string[] = [];
    const g = globalThis as unknown as Record<string, unknown>;
    const prevOnNotice = g.__STRUCT_LATEX_ON_NOTICE__;
    g.__STRUCT_LATEX_ON_NOTICE__ = (msg: string) => notices.push(msg);

    try {
      setLocale("en");
      const h = createVisualHarness("$x+y$", { anchor: 1, head: 4 }, {
        writeClipboardText: async () => false,
      });
      const ok = await h.session.copyOrCutSelectionAsync("cut");
      assert.equal(ok, false);
      assert.equal(h.getState().doc.toString(), "$x+y$");
      assert.equal(h.getState().selection.main.from, 1);
      assert.equal(h.getState().selection.main.to, 4);
      assert.equal(notices.length, 1);
      assert.equal(notices[0], t("notice.clipboardCutFailed"));
    } finally {
      g.__STRUCT_LATEX_ON_NOTICE__ = prevOnNotice;
    }
  });

  it("deletes selection only after clipboard write succeeds and state is unchanged", async () => {
    let written = "";
    const h = createVisualHarness("$x+y$", { anchor: 1, head: 4 }, {
      writeClipboardText: async (text) => {
        written = text;
        return true;
      },
    });
    const ok = await h.session.copyOrCutSelectionAsync("cut");
    assert.equal(ok, true);
    assert.equal(written, "x+y");
    assert.equal(h.getState().doc.toString(), "$$");
  });

  it("aborts cut deletion if document or selection changed while clipboard write was pending", async () => {
    let resolveWrite!: (ok: boolean) => void;
    const h = createVisualHarness("$x+y$", { anchor: 1, head: 4 }, {
      writeClipboardText: () =>
        new Promise<boolean>((resolve) => {
          resolveWrite = resolve;
        }),
    });

    const cutPromise = h.session.copyOrCutSelectionAsync("cut");
    // Mutate selection before clipboard promise resolves
    h.view.dispatch({ selection: { anchor: 2 } });
    resolveWrite(true);

    const ok = await cutPromise;
    assert.equal(ok, false);
    assert.equal(h.getState().doc.toString(), "$x+y$");

    assert.equal(
      canCommitAsyncVisualCut({
        destroyed: true,
        readOnly: false,
        doc: h.getState().doc,
        expectedDoc: h.getState().doc,
        selection: h.getState().selection,
        expectedSelection: h.getState().selection,
      }),
      false
    );
  });
});

describe("BUG 8 — VE-08: empty formula deletion independent of smartBackspace toggle", () => {
  it("deletes empty inline $|$ and block $$|$$ / $$\\n|\\n$$ with Backspace or Delete when smartBackspace is off", () => {
    const inlineBs = createVisualHarness("$$", { anchor: 1 }, { smartBackspaceEnabled: false });
    inlineBs.session.deleteBackwardFallback();
    assert.equal(inlineBs.getState().doc.toString(), "");

    const inlineDel = createVisualHarness("$$", { anchor: 1 }, { smartBackspaceEnabled: false });
    inlineDel.session.deleteForwardFallback();
    assert.equal(inlineDel.getState().doc.toString(), "");

    const blockBs = createVisualHarness("$$$$", { anchor: 2 }, {
      isBlock: true,
      smartBackspaceEnabled: false,
    });
    blockBs.session.deleteBackwardFallback();
    assert.equal(blockBs.getState().doc.toString(), "");

    const blockDel = createVisualHarness("$$$$", { anchor: 2 }, {
      isBlock: true,
      smartBackspaceEnabled: false,
    });
    blockDel.session.deleteForwardFallback();
    assert.equal(blockDel.getState().doc.toString(), "");

    const multilineBlock = createVisualHarness("$$\n\n$$", { anchor: 3 }, {
      isBlock: true,
      smartBackspaceEnabled: false,
    });
    multilineBlock.session.deleteBackwardFallback();
    assert.equal(multilineBlock.getState().doc.toString(), "");

    // Non-empty inline formula at start boundary still does not delete opening '$'
    const nonEmpty = createVisualHarness("$x$", { anchor: 1 }, { smartBackspaceEnabled: false });
    nonEmpty.session.deleteBackwardFallback();
    assert.equal(nonEmpty.getState().doc.toString(), "$x$");
  });
});

describe("BUG 8 — E-08: command names refresh dynamically on language switch", () => {
  it("updates all registered command names when switching between English and Chinese", () => {
    const entries: RegisteredCommandEntry[] = [
      ...JUMP_FEATURE_CONFIGS.map((cfg) => ({
        command: { name: "" },
        nameKey: cfg.cmdNameKey,
      })),
      { command: { name: "" }, nameKey: "command.smartBackspace" },
    ];

    setLocale("en");
    refreshRegisteredCommandNames(entries, "Struct LaTeX");
    assert.equal(entries[entries.length - 1].command.name, "Struct LaTeX: Structural delete");

    setLocale("zh");
    refreshRegisteredCommandNames(entries, "Struct LaTeX");
    assert.equal(entries[entries.length - 1].command.name, "Struct LaTeX: 结构化整体删除");
    assert.equal(entries[0].command.name, `Struct LaTeX: ${t("command.smartJump")}`);
  });
});
