import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { App } from "obsidian";
import { getLocale, setLocale } from "../../src/i18n";
import { buildRuleContext } from "../../src/input/contextBuilder";
import { evaluateRulePreview } from "../../src/input/previewEvaluator";
import { compileRules } from "../../src/input/ruleCompiler";
import { evaluateAutoInput, evaluateConfirmKey, evaluateHotkey } from "../../src/input/ruleEngine";
import {
  buildAiRulePrompt,
  buildJsRuleAiPrompt,
  getJsApiQuickRefMarkdown,
  getRuleGuideMarkdown,
  hasCustomJsDraftContext,
  isDefaultJsDraftCode,
  parseRuleImportPayload,
  stripJsonCodeFence,
  summarizeMergeImport,
} from "../../src/input/ruleGuide";
import { InputRule, JsInputRule } from "../../src/input/types";
import { validateRulesFile } from "../../src/input/validation";
import { buildMathTree } from "../../src/parser/builder";
import { copyAiRuleGuide, openRuleGuideModal } from "../../src/settings/ruleGuideModal";
import { openRuleImportModal } from "../../src/settings/ruleImportModal";
import { RuleStorageAdapter, RuleStore } from "../../src/settings/ruleStore";

function extractJsonBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const re = /```json\r?\n([\s\S]*?)\r?\n```/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    blocks.push(match[1].trim());
  }
  return blocks;
}

function createMemoryRuleStore(): RuleStore {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const adapter: RuleStorageAdapter = {
    async exists(path) {
      return files.has(path) || dirs.has(path);
    },
    async mkdir(path) {
      dirs.add(path);
    },
    async read(path) {
      const val = files.get(path);
      if (val === undefined) throw new Error(`ENOENT: ${path}`);
      return val;
    },
    async write(path, data) {
      files.set(path, data);
    },
  };
  return new RuleStore(
    { vault: { configDir: ".obsidian", adapter } },
    { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" }
  );
}

const REQUIRED_JS_API_SYMBOLS = [
  "ctx.key",
  "ctx.before",
  "ctx.text",
  "ctx.after",
  "ctx.inMath",
  "ctx.inBlockMath",
  "ctx.inCode",
  "ctx.inTextMode",
  "ctx.inCommandTyping",
  "ctx.inEnvName",
  "ctx.tree",
  "ctx.relPos",
  "ctx.prevObject",
  "ctx.currentSlot",
  "ctx.helpers",
  "expandTemplate",
  "isKnownCommand",
  "isCommandPrefix",
  "replaceLength",
  "deleteAfter",
  "insert",
  "cursorOffset",
  "nextCursorOffsets",
  "wordBoundary",
] as const;

describe("Rule Guide Docs — Single Source of Truth, API Coverage & Live Golden Examples", () => {
  for (const locale of ["zh", "en"] as const) {
    it(`covers all JS API symbols and strips internal section markers (${locale})`, () => {
      const fullDoc = getRuleGuideMarkdown(locale);
      const jsRef = getJsApiQuickRefMarkdown(locale);

      assert.ok(fullDoc.length > 2000);
      assert.ok(jsRef.length > 800 && jsRef.length < fullDoc.length);
      assert.equal(fullDoc.includes("SECTION:JS_API"), false);
      assert.equal(jsRef.includes("SECTION:JS_API"), false);

      for (const symbol of REQUIRED_JS_API_SYMBOLS) {
        assert.ok(jsRef.includes(symbol), `Missing symbol "${symbol}" in ${locale} JS quick ref`);
      }

      const aiPrompt = buildAiRulePrompt(locale);
      assert.ok(aiPrompt.includes(fullDoc));
      assert.ok(aiPrompt.length > fullDoc.length);
    });

    it(`ships valid, live-previewable, and runnable golden examples (${locale})`, () => {
      const fullDoc = getRuleGuideMarkdown(locale);
      const jsonBlocks = extractJsonBlocks(fullDoc);
      // Block 0 is the schema skeleton; Block 1 is the 6-rule golden example set
      const goldenRaw = jsonBlocks.find((b) => b.includes("custom-wrap-tilde"));
      assert.ok(goldenRaw, `Golden JSON block missing in ${locale} guide`);

      const parsed = parseRuleImportPayload(goldenRaw);
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;
      assert.equal(parsed.payload.sourceKind, "file");
      assert.equal(parsed.payload.rules.length, 6);
      assert.deepEqual(parsed.payload.counts, { text: 3, regex: 1, js: 2 });

      const fileVal = validateRulesFile(JSON.parse(goldenRaw));
      assert.equal(fileVal.valid, true, fileVal.errors.join("; "));

      // Every golden example must produce an error-free live preview
      for (const rule of parsed.payload.rules) {
        const preview = evaluateRulePreview(rule, "latex", { allRules: parsed.payload.rules });
        assert.equal(preview.error, undefined, `Preview failed for ${rule.id}: ${preview.error}`);
        assert.ok(preview.tex.length > 0 && preview.rawOutput.length > 0);
      }

      // Execute compiled golden examples against real engine contexts
      const compiled = compileRules(parsed.payload.rules);
      assert.deepEqual(compiled.compileErrors, []);

      // 1. Auto multi-tabstop text rule: pdv
      const pdvMatch = evaluateAutoInput(
        compiled,
        buildRuleContext({
          key: "v",
          before: "pd",
          after: "",
          inMath: true,
          inBlockMath: false,
          inCode: false,
          tree: buildMathTree("pd"),
          relPos: 2,
        }),
        "latex"
      );
      assert.ok(pdvMatch);
      assert.equal(pdvMatch.rule.id, "custom-pdv");
      assert.equal(pdvMatch.action.insert, "\\frac{\\partial }{\\partial }");
      assert.ok(pdvMatch.action.nextCursorOffsets && pdvMatch.action.nextCursorOffsets.length === 1);

      // 2. Confirm-key rule: set + Tab
      const setMatch = evaluateConfirmKey(
        compiled,
        buildRuleContext({
          key: "",
          before: "set",
          after: "",
          inMath: true,
          inBlockMath: false,
          inCode: false,
          tree: buildMathTree("set"),
          relPos: 3,
        }),
        "Tab",
        "latex"
      );
      assert.ok(setMatch);
      assert.equal(setMatch.rule.id, "custom-set-confirm");
      assert.equal(setMatch.action.insert, "\\{  \\}");

      // 3. Hotkey chord rule: Mod+K C
      const casesMatch = evaluateHotkey(
        compiled,
        buildRuleContext({
          key: "",
          before: "",
          after: "",
          inMath: true,
          inBlockMath: true,
          inCode: false,
          tree: buildMathTree(""),
          relPos: 0,
        }),
        "Mod+K C",
        "latex"
      );
      assert.ok(casesMatch);
      assert.equal(casesMatch.rule.id, "custom-cases-chord");
      assert.ok(casesMatch.action.insert.includes("\\begin{cases}"));

      // 4. Regex rule: ketpsi
      const ketMatch = evaluateAutoInput(
        compiled,
        buildRuleContext({
          key: "i",
          before: "ketps",
          after: "",
          inMath: true,
          inBlockMath: false,
          inCode: false,
          tree: buildMathTree("ketps"),
          relPos: 5,
        }),
        "latex"
      );
      assert.ok(ketMatch);
      assert.equal(ketMatch.rule.id, "custom-ket");
      assert.equal(ketMatch.action.insert, "\\left| psi \\right\\rangle");

      // 5. Parameterized JS rule: dv<y,x>
      const dvMatch = evaluateAutoInput(
        compiled,
        buildRuleContext({
          key: ">",
          before: "dv<y,x",
          after: "",
          inMath: true,
          inBlockMath: false,
          inCode: false,
          tree: buildMathTree("dv<y,x"),
          relPos: 6,
        }),
        "latex"
      );
      assert.ok(dvMatch);
      assert.equal(dvMatch.rule.id, "custom-dv-js");
      assert.equal(dvMatch.action.insert, "\\frac{\\mathrm{d}y}{\\mathrm{d}x}");

      // 6. Parse-tree JS rule wraps full host + dependents (x_{1}~ -> \tilde{x_{1}}) and bracket ((a+b)~)
      for (const expr of ["x_{1}", "(a+b)"]) {
        const treeMatch = evaluateAutoInput(
          compiled,
          buildRuleContext({
            key: "~",
            before: expr,
            after: "",
            inMath: true,
            inBlockMath: false,
            inCode: false,
            tree: buildMathTree(expr),
            relPos: expr.length,
          }),
          "latex"
        );
        assert.ok(treeMatch, `Expected tilde wrap match for ${expr}`);
        assert.equal(treeMatch.rule.id, "custom-wrap-tilde");
        assert.equal(treeMatch.action.replaceLength, expr.length + 1);
        assert.equal(treeMatch.action.insert, `\\tilde{${expr}}`);
      }
    });
  }
});

describe("JS Draft AI Prompt Builder", () => {
  it("detects default JS templates and attaches custom draft + error context when present", () => {
    assert.equal(isDefaultJsDraftCode(""), true);
    assert.equal(isDefaultJsDraftCode("  \n  "), true);
    assert.equal(
      isDefaultJsDraftCode("// Return { replaceLength, insert, cursorOffset? } or null\nreturn null;"),
      true
    );
    assert.equal(isDefaultJsDraftCode("return { replaceLength: 1, insert: 'x' };"), false);

    const blankDraft: JsInputRule = {
      id: "user-js-1",
      name: "New JS Rule",
      group: "Custom",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "",
      code: "// Return { replaceLength, insert, cursorOffset? } or null\nreturn null;",
    };
    assert.equal(hasCustomJsDraftContext(blankDraft, undefined), false);
    const blankPrompt = buildJsRuleAiPrompt("en", blankDraft);
    assert.equal(blankPrompt.includes("Current JS rule draft"), false);

    const editedDraft: JsInputRule = {
      ...blankDraft,
      name: "Custom Derivative",
      exampleInput: "dv<y,x>",
      code: "const m = /dv/.exec(ctx.text);\nreturn null;",
    };
    assert.equal(hasCustomJsDraftContext(editedDraft, "returned null"), true);
    const debugPrompt = buildJsRuleAiPrompt("zh", editedDraft, "示例 \"dv<y,x>\" 返回 null");
    assert.ok(debugPrompt.includes("当前正在编辑的 JS 规则草稿如下"));
    assert.ok(debugPrompt.includes("Custom Derivative"));
    assert.ok(debugPrompt.includes("dv<y,x>"));
    assert.ok(debugPrompt.includes("当前预览/校验报错"));
  });
});

describe("Smart Rule Import Parser, Merge Strategy & RuleStore.importRules", () => {
  const sampleRuleA: InputRule = {
    id: "custom-a",
    name: "Rule A",
    group: "Custom",
    type: "text",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: ";aa",
    replacement: "\\alpha",
  };
  const sampleRuleB: InputRule = {
    id: "custom-b",
    name: "Rule B",
    group: "Custom",
    type: "regex",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: "zz([a-z])",
    replacement: "\\mathbf{$1}",
    exampleInput: "zzx",
  };

  it("strips Markdown code fences and parses single rule, array, and full rules.json payloads", () => {
    const fencedSingle = `\uFEFF\`\`\`json\n${JSON.stringify(sampleRuleA, null, 2)}\n\`\`\``;
    assert.equal(stripJsonCodeFence(fencedSingle).startsWith("{"), true);

    const singleRes = parseRuleImportPayload(fencedSingle);
    assert.equal(singleRes.ok, true);
    if (singleRes.ok) {
      assert.equal(singleRes.payload.sourceKind, "single");
      assert.equal(singleRes.payload.rules.length, 1);
      assert.equal(singleRes.payload.rules[0].id, "custom-a");
    }

    const arrayRes = parseRuleImportPayload(`\`\`\`\n${JSON.stringify([sampleRuleA, sampleRuleB])}\n\`\`\``);
    assert.equal(arrayRes.ok, true);
    if (arrayRes.ok) {
      assert.equal(arrayRes.payload.sourceKind, "array");
      assert.deepEqual(arrayRes.payload.counts, { text: 1, regex: 1, js: 0 });
    }

    const fileRes = parseRuleImportPayload(JSON.stringify({ version: 1, rules: [sampleRuleA] }));
    assert.equal(fileRes.ok, true);
    if (fileRes.ok) {
      assert.equal(fileRes.payload.sourceKind, "file");
      assert.equal(fileRes.payload.rules.length, 1);
    }

    // Invalid cases
    assert.equal(parseRuleImportPayload("   ").ok, false);
    assert.equal(parseRuleImportPayload("[]").ok, false);
    assert.equal(parseRuleImportPayload("{bad").ok, false);
    assert.equal(parseRuleImportPayload(JSON.stringify([sampleRuleA, sampleRuleA])).ok, false);
    assert.equal(
      parseRuleImportPayload(JSON.stringify({ ...sampleRuleB, flags: "g" })).ok,
      false
    );
  });

  it("merges incoming rules by updating matching IDs in-place and prepending new IDs to the top", () => {
    const existing: InputRule[] = [
      sampleRuleA,
      {
        ...sampleRuleA,
        id: "existing-2",
        trigger: ";bb",
        replacement: "\\beta",
      },
    ];
    const updatedA: InputRule = { ...sampleRuleA, replacement: "\\Alpha" };
    const summary = summarizeMergeImport(existing, [sampleRuleB, updatedA]);

    assert.equal(summary.addedCount, 1);
    assert.equal(summary.updatedCount, 1);
    assert.equal(summary.preservedCount, 1);
    assert.equal(summary.totalCount, 3);
    assert.deepEqual(
      summary.mergedRules.map((r) => r.id),
      ["custom-b", "custom-a", "existing-2"]
    );
    assert.equal((summary.mergedRules[1] as typeof sampleRuleA).replacement, "\\Alpha");
  });

  it("persists merge and replace modes safely in RuleStore.importRules and blocks partial replace", async () => {
    const store = createMemoryRuleStore();
    await store.load("zh");
    const initialCount = store.getRules().length;
    assert.ok(initialCount > 100);

    // Merge a fenced single rule -> prepended without losing existing defaults
    const mergeRes = await store.importRules(
      `\`\`\`json\n${JSON.stringify(sampleRuleA)}\n\`\`\``,
      "merge"
    );
    assert.deepEqual(mergeRes, { mode: "merge", added: 1, updated: 0, total: initialCount + 1 });
    assert.equal(store.getRules()[0].id, "custom-a");

    // Re-importing same ID in merge mode updates in-place instead of duplicating
    const updateRes = await store.importRules(
      JSON.stringify({ ...sampleRuleA, name: "Rule A v2" }),
      "merge"
    );
    assert.deepEqual(updateRes, { mode: "merge", added: 0, updated: 1, total: initialCount + 1 });
    assert.equal(store.getRules()[0].name, "Rule A v2");

    // Replace mode rejects single/array snippets to prevent accidental data loss
    await assert.rejects(() => store.importRules(JSON.stringify(sampleRuleA), "replace"));
    assert.equal(store.getRules().length, initialCount + 1);

    // Replace mode succeeds with full version-1 rules file
    const replaceRes = await store.importRules(
      JSON.stringify({ version: 1, rules: [sampleRuleA, sampleRuleB] }),
      "replace"
    );
    assert.deepEqual(replaceRes, { mode: "replace", added: 2, updated: 0, total: 2 });
    assert.deepEqual(
      store.getRules().map((r) => r.id),
      ["custom-a", "custom-b"]
    );
  });
});

interface FakeModalNode {
  tag: string;
  classes: Set<string>;
  attrs: Map<string, string>;
  children: FakeModalNode[];
  listeners: Map<string, Array<(ev?: unknown) => void>>;
  textContent: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  readOnly: boolean;
  selected: boolean;
  scrollTop: number;
  ownerDocument: { defaultView: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } };
  createDiv: (s?: { cls?: string; text?: string; attr?: Record<string, string> }) => FakeModalNode;
  createSpan: (s?: { cls?: string; text?: string; attr?: Record<string, string> }) => FakeModalNode;
  createEl: (
    tag: string,
    s?: { cls?: string; text?: string; type?: string; attr?: Record<string, string> }
  ) => FakeModalNode;
  empty: () => void;
  addClass: (...cls: string[]) => void;
  removeClass: (...cls: string[]) => void;
  toggleClass: (cls: string, force: boolean) => void;
  hasClass: (cls: string) => boolean;
  setText: (text: string) => void;
  setAttr: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  addEventListener: (type: string, fn: (ev?: unknown) => void) => void;
  dispatch: (type: string) => void;
  querySelector: (sel: string) => FakeModalNode | null;
  focus: () => void;
  select: () => void;
  findAll: (pred: (el: FakeModalNode) => boolean) => FakeModalNode[];
}

function makeFakeModalNode(tag: string, spec?: { cls?: string; text?: string; attr?: Record<string, string> }): FakeModalNode {
  const classes = new Set((spec?.cls ?? "").split(/\s+/).filter(Boolean));
  const attrs = new Map(Object.entries(spec?.attr ?? {}));
  const children: FakeModalNode[] = [];
  const listeners = new Map<string, Array<(ev?: unknown) => void>>();
  const node: FakeModalNode = {
    tag,
    classes,
    attrs,
    children,
    listeners,
    textContent: spec?.text ?? "",
    value: "",
    placeholder: "",
    disabled: false,
    readOnly: false,
    selected: false,
    scrollTop: 0,
    ownerDocument: { defaultView: { setTimeout, clearTimeout } },
    createDiv(s) {
      return node.createEl("div", s);
    },
    createSpan(s) {
      return node.createEl("span", s);
    },
    createEl(childTag, s) {
      const child = makeFakeModalNode(childTag, s);
      children.push(child);
      return child;
    },
    empty() {
      children.length = 0;
      node.textContent = "";
    },
    addClass(...cls) {
      for (const c of cls) for (const tok of c.split(/\s+/).filter(Boolean)) classes.add(tok);
    },
    removeClass(...cls) {
      for (const c of cls) for (const tok of c.split(/\s+/).filter(Boolean)) classes.delete(tok);
    },
    toggleClass(cls, force) {
      if (force) node.addClass(cls);
      else node.removeClass(cls);
    },
    hasClass(cls) {
      return classes.has(cls);
    },
    setText(text) {
      node.textContent = text;
    },
    setAttr(k, v) {
      attrs.set(k, v);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
    querySelector(sel) {
      const cls = sel.startsWith(".") ? sel.slice(1) : sel;
      return node.findAll((el) => el.hasClass(cls))[0] ?? null;
    },
    focus() {},
    select() {
      node.selected = true;
    },
    findAll(pred) {
      const out: FakeModalNode[] = [];
      const walk = (n: FakeModalNode) => {
        if (pred(n)) out.push(n);
        for (const c of n.children) walk(c);
      };
      walk(node);
      return out;
    },
  };
  return node;
}

describe("RuleGuideModal & RuleImportModal — UI Interactions & Clipboard Fallback", () => {
  it("switches tabs across Full / JS / Raw and falls back to selectable raw modal when clipboard fails", async () => {
    const prevLocale = getLocale();
    const g = globalThis as unknown as Record<string, unknown>;
    const prevModalFactory = g.__STRUCT_LATEX_CREATE_MODAL_ELS__;
    const prevNotice = g.__STRUCT_LATEX_ON_NOTICE__;
    const prevMd = g.__STRUCT_LATEX_RENDER_MD__;
    const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    const openedContents: FakeModalNode[] = [];
    const renderedMarkdowns: string[] = [];
    const notices: string[] = [];

    g.__STRUCT_LATEX_CREATE_MODAL_ELS__ = () => {
      const modalEl = makeFakeModalNode("div");
      const titleEl = makeFakeModalNode("div");
      const contentEl = makeFakeModalNode("div");
      openedContents.push(contentEl);
      return { modalEl, titleEl, contentEl };
    };
    g.__STRUCT_LATEX_ON_NOTICE__ = (msg: string) => notices.push(msg);
    g.__STRUCT_LATEX_RENDER_MD__ = (md: string, el: FakeModalNode) => {
      renderedMarkdowns.push(md);
      el.setText(md);
    };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error("denied");
          },
        },
      },
    });

    try {
      setLocale("zh");
      openRuleGuideModal({} as App);
      const guideContent = openedContents[0];
      assert.ok(guideContent);
      assert.equal(renderedMarkdowns.length, 1);
      assert.ok(renderedMarkdowns[0].includes("Struct LaTeX"));

      const tabs = guideContent.findAll((el) => el.hasClass("struct-latex-guide-tab"));
      assert.equal(tabs.length, 3);
      // Switch to JS tab
      tabs[1].dispatch("click");
      assert.equal(renderedMarkdowns.length, 2);
      assert.ok(renderedMarkdowns[1].includes("ctx.helpers"));

      // Switch to Raw tab
      tabs[2].dispatch("click");
      const rawTa = guideContent.findAll((el) => el.hasClass("struct-latex-guide-raw"))[0];
      assert.ok(rawTa && rawTa.value.includes("[请在这里描述你想要的规则]"));

      // Clipboard failure triggers fallback raw guide modal with auto-selected textarea
      const copied = await copyAiRuleGuide({} as App);
      assert.equal(copied, false);
      await Promise.resolve();
      const fallbackContent = openedContents[1];
      assert.ok(fallbackContent);
      const fallbackTa = fallbackContent.findAll((el) => el.hasClass("struct-latex-guide-raw"))[0];
      assert.ok(fallbackTa && fallbackTa.selected === true);
      assert.ok(notices.some((n) => n.includes("剪贴板")));

      // RuleImportModal locks replace mode for single rule and unlocks for full file
      const submitted: Array<{ mode: string; raw: string }> = [];
      openRuleImportModal({} as App, {
        existingRules: [],
        onImport: async (raw, mode) => {
          submitted.push({ raw, mode });
          return { mode, added: 1, updated: 0, total: 1 };
        },
      });
      const importContent = openedContents[2];
      const textarea = importContent.findAll((el) => el.tag === "textarea")[0];
      const modeBtns = importContent.findAll((el) => el.hasClass("struct-latex-import-mode-btn"));
      const preview = importContent.findAll((el) => el.hasClass("struct-latex-import-preview"))[0];
      assert.equal(modeBtns.length, 2);

      const singleJson = JSON.stringify({
        id: "custom-one",
        name: "One",
        group: "Custom",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: ";1",
        replacement: "\\alpha",
      });
      textarea.value = singleJson;
      textarea.dispatch("input");
      assert.equal(modeBtns[1].disabled, true);
      assert.equal(preview.hasClass("is-valid"), true);

      // Full file unlocks replace mode
      textarea.value = JSON.stringify({ version: 1, rules: [JSON.parse(singleJson)] });
      textarea.dispatch("input");
      assert.equal(modeBtns[1].disabled, false);
      modeBtns[1].dispatch("click");
      assert.equal(preview.hasClass("is-warning"), true);

      const submitBtn = importContent.findAll((el) => el.hasClass("mod-warning"))[0];
      assert.ok(submitBtn);
      submitBtn.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(submitted.length, 1);
      assert.equal(submitted[0].mode, "replace");
    } finally {
      setLocale(prevLocale);
      g.__STRUCT_LATEX_CREATE_MODAL_ELS__ = prevModalFactory;
      g.__STRUCT_LATEX_ON_NOTICE__ = prevNotice;
      g.__STRUCT_LATEX_RENDER_MD__ = prevMd;
      if (prevNavigator) {
        Object.defineProperty(globalThis, "navigator", prevNavigator);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    }
  });
});
