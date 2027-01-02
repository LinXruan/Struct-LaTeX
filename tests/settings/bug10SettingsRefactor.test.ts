import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keyboardEventToCombo } from "../../src/input/keybindUtils";
import { TriggerRule } from "../../src/input/triggerTypes";
import { InputRule, RulePreviewResult, TextInputRule } from "../../src/input/types";
import {
  invalidateMathPreview,
  LazyMathPreviewManager,
  renderMathPreviewNow,
} from "../../src/settings/mathPreview";
import { bindSinglePointerDrag } from "../../src/settings/pointerDrag";
import { attachPointerDragSort, cancelActiveDragSort } from "../../src/settings/ruleDragSort";
import { renderRuleEditorView } from "../../src/settings/ruleEditorView";
import { createDefaultFilterState, createDraftRule } from "../../src/settings/ruleFilter";
import { attachKeyRecorder } from "../../src/settings/ruleInlinePanels";
import { renderRuleRow } from "../../src/settings/ruleRowRenderer";
import { RuleStore } from "../../src/settings/ruleStore";
import { renderRuleSectionToolbar } from "../../src/settings/settingToolbar";
import { InlineDraftRowGuard, ListDraftCoordinator, RuleStorageAdapter } from "../../src/settings/storeUtils";
import { renderTriggerRuleEditorView } from "../../src/settings/triggerEditorView";
import { createDraftTriggerRule, renderTriggerRuleRow } from "../../src/settings/triggerRowRenderer";

type AnyListener = (ev: Record<string, unknown>) => void;

interface MockWindow {
  listeners: Map<string, AnyListener[]>;
  timers: Map<number, () => void>;
  rafs: Map<number, () => void>;
  addEventListener: (type: string, fn: AnyListener, capture?: boolean) => void;
  removeEventListener: (type: string, fn: AnyListener, capture?: boolean) => void;
  dispatch: (type: string, ev?: Record<string, unknown>) => void;
  setTimeout: (fn: () => void, ms?: number) => number;
  clearTimeout: (id: number) => void;
  requestAnimationFrame: (fn: () => void) => number;
  cancelAnimationFrame: (id: number) => void;
  getComputedStyle: () => { overflowY: string };
}

function createMockWindow(): MockWindow {
  const listeners = new Map<string, AnyListener[]>();
  const timers = new Map<number, () => void>();
  const rafs = new Map<number, () => void>();
  let nextTimerId = 1;
  let nextRafId = 1;

  return {
    listeners,
    timers,
    rafs,
    addEventListener(type: string, fn: AnyListener): void {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: AnyListener): void {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((item) => item !== fn)
      );
    },
    dispatch(type: string, ev: Record<string, unknown> = {}): void {
      const payload = {
        preventDefault: () => {},
        stopPropagation: () => {},
        ...ev,
      };
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(payload);
      }
    },
    setTimeout(fn: () => void): number {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id: number): void {
      timers.delete(id);
    },
    requestAnimationFrame(fn: () => void): number {
      const id = nextRafId++;
      rafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      rafs.delete(id);
    },
    getComputedStyle: () => ({ overflowY: "visible" }),
  };
}

interface MockEl {
  tag: string;
  classes: Set<string>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    contains: (cls: string) => boolean;
  };
  style: Record<string, unknown> & { removeProperty: (prop: string) => void };
  attrs: Map<string, string>;
  dataset: Record<string, string>;
  children: MockEl[];
  listeners: Map<string, AnyListener[]>;
  textContent: string;
  value: string;
  disabled: boolean;
  isConnected: boolean;
  parentElement: MockEl | null;
  nextElementSibling: MockEl | null;
  previousElementSibling: MockEl | null;
  ownerDocument: { defaultView: MockWindow; body: MockEl };
  capturedPointerIds: Set<number>;
  setPointerCapture: (id: number) => void;
  hasPointerCapture: (id: number) => boolean;
  releasePointerCapture: (id: number) => void;
  createDiv: (spec?: { cls?: string; text?: string; attr?: Record<string, string> }) => MockEl;
  createSpan: (spec?: { cls?: string; text?: string; attr?: Record<string, string> }) => MockEl;
  createEl: (
    tag: string,
    spec?: { cls?: string; text?: string; type?: string; attr?: Record<string, string> }
  ) => MockEl;
  createSvg: (tag: string, spec?: { cls?: string; attr?: Record<string, string> }) => MockEl;
  appendChild: <T>(child: T) => T;
  insertBefore: (child: MockEl, ref: MockEl | null) => MockEl;
  remove: () => void;
  empty: () => void;
  addClass: (cls: string) => void;
  removeClass: (cls: string) => void;
  toggleClass: (cls: string, force: boolean) => void;
  hasClass: (cls: string) => boolean;
  setText: (text: string) => void;
  setAttr: (name: string, val: string) => void;
  removeAttribute: (name: string) => void;
  addEventListener: (type: string, fn: AnyListener) => void;
  dispatch: (type: string, ev?: Record<string, unknown>) => void;
  getBoundingClientRect: () => { top: number; left: number; width: number; height: number; bottom: number };
  cloneNode: () => MockEl;
  querySelectorAll: () => MockEl[];
  instanceOf: (ctor: unknown) => boolean;
  focus: () => void;
  findAll: (pred: (el: MockEl) => boolean) => MockEl[];
}

function createMockEl(
  tag: string,
  win: MockWindow,
  bodyRef?: MockEl,
  spec?: { cls?: string; text?: string; attr?: Record<string, string> }
): MockEl {
  const classes = new Set<string>(
    (spec?.cls ?? "")
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const attrs = new Map<string, string>(Object.entries(spec?.attr ?? {}));
  const children: MockEl[] = [];
  const listeners = new Map<string, AnyListener[]>();
  const capturedPointerIds = new Set<number>();
  const styleObj: Record<string, unknown> & { removeProperty: (prop: string) => void } = {
    removeProperty(prop: string) {
      delete styleObj[prop];
    },
  };

  const el: MockEl = {
    tag,
    classes,
    classList: {
      add: (...cls: string[]) => cls.forEach((c) => classes.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => classes.delete(c)),
      contains: (cls: string) => classes.has(cls),
    },
    style: styleObj,
    attrs,
    dataset: {},
    children,
    listeners,
    textContent: spec?.text ?? "",
    value: "",
    disabled: false,
    isConnected: true,
    parentElement: null,
    get nextElementSibling(): MockEl | null {
      if (!el.parentElement) return null;
      const idx = el.parentElement.children.indexOf(el);
      return idx >= 0 && idx + 1 < el.parentElement.children.length
        ? el.parentElement.children[idx + 1]
        : null;
    },
    get previousElementSibling(): MockEl | null {
      if (!el.parentElement) return null;
      const idx = el.parentElement.children.indexOf(el);
      return idx > 0 ? el.parentElement.children[idx - 1] : null;
    },
    ownerDocument: {
      defaultView: win,
      body: undefined as unknown as MockEl,
    },
    capturedPointerIds,
    setPointerCapture(id: number) {
      capturedPointerIds.add(id);
    },
    hasPointerCapture(id: number) {
      return capturedPointerIds.has(id);
    },
    releasePointerCapture(id: number) {
      capturedPointerIds.delete(id);
    },
    createDiv(s) {
      return el.createEl("div", s);
    },
    createSpan(s) {
      return el.createEl("span", s);
    },
    createEl(childTag, s) {
      const child = createMockEl(childTag, win, el.ownerDocument.body, s);
      return el.appendChild(child);
    },
    createSvg(childTag, s) {
      const child = createMockEl(childTag, win, el.ownerDocument.body, s);
      return el.appendChild(child);
    },
    appendChild<T>(child: T): T {
      const node = child as unknown as MockEl;
      if (node && typeof node === "object" && "tag" in node) {
        if (node.parentElement) {
          const idx = node.parentElement.children.indexOf(node);
          if (idx >= 0) node.parentElement.children.splice(idx, 1);
        }
        node.parentElement = el;
        children.push(node);
      }
      return child;
    },
    insertBefore(child: MockEl, ref: MockEl | null): MockEl {
      if (child.parentElement) {
        const prevIdx = child.parentElement.children.indexOf(child);
        if (prevIdx >= 0) child.parentElement.children.splice(prevIdx, 1);
      }
      child.parentElement = el;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    remove() {
      if (!el.parentElement) return;
      const idx = el.parentElement.children.indexOf(el);
      if (idx >= 0) el.parentElement.children.splice(idx, 1);
      el.parentElement = null;
      el.isConnected = false;
    },
    empty() {
      children.length = 0;
      el.textContent = "";
    },
    addClass(cls: string) {
      for (const token of cls.split(/\s+/).filter(Boolean)) classes.add(token);
    },
    removeClass(cls: string) {
      for (const token of cls.split(/\s+/).filter(Boolean)) classes.delete(token);
    },
    toggleClass(cls: string, force: boolean) {
      if (force) classes.add(cls);
      else classes.delete(cls);
    },
    hasClass(cls: string) {
      return classes.has(cls);
    },
    setText(text: string) {
      el.textContent = text;
    },
    setAttr(name: string, val: string) {
      attrs.set(name, val);
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    },
    addEventListener(type: string, fn: AnyListener) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type: string, ev: Record<string, unknown> = {}) {
      const payload = {
        preventDefault: () => {},
        stopPropagation: () => {},
        ...ev,
      };
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(payload);
      }
    },
    getBoundingClientRect: () => ({ top: 10, left: 10, width: 200, height: 40, bottom: 50 }),
    cloneNode: () => createMockEl(tag, win, el.ownerDocument.body, { cls: [...classes].join(" ") }),
    querySelectorAll: () => [],
    instanceOf: () => true,
    focus: () => {},
    findAll(pred: (item: MockEl) => boolean): MockEl[] {
      const out: MockEl[] = [];
      const walk = (node: MockEl) => {
        if (pred(node)) out.push(node);
        for (const c of node.children) walk(c);
      };
      walk(el);
      return out;
    },
  };

  el.ownerDocument.body = bodyRef ?? el;
  return el;
}

describe("BUG 10 — Settings Refactor (Shared Pointer Drag, Transactional Drafts, Preview & Lifecycle)", () => {
  it("[S-09, S-17] bindSinglePointerDrag locks pointerId, ignores secondary pointers, and cancels idempotently", () => {
    const win = createMockWindow();
    const target = createMockEl("div", win);
    const moved: number[] = [];
    let ended = 0;
    let canceled = 0;

    const handle = bindSinglePointerDrag(
      win as unknown as Window,
      { pointerId: 11 } as PointerEvent,
      {
        onMove: (ev) => moved.push(ev.clientX),
        onEnd: () => ended++,
        onCancel: () => canceled++,
      },
      target as unknown as HTMLElement
    );

    assert.equal(target.hasPointerCapture(11), true);

    // Secondary pointer events must be ignored
    win.dispatch("pointermove", { pointerId: 22, clientX: 999 });
    win.dispatch("pointerup", { pointerId: 22 });
    win.dispatch("pointercancel", { pointerId: 22 });
    assert.deepEqual(moved, []);
    assert.equal(ended, 0);
    assert.equal(canceled, 0);

    // Primary pointer move is processed
    win.dispatch("pointermove", { pointerId: 11, clientX: 42 });
    assert.deepEqual(moved, [42]);

    // Idempotent cancel cleans up all 4 listeners and pointer capture exactly once
    handle.cancel();
    handle.cancel();
    assert.equal(canceled, 1);
    assert.equal(target.hasPointerCapture(11), false);
    assert.equal((win.listeners.get("pointermove") ?? []).length, 0);
    assert.equal((win.listeners.get("pointerup") ?? []).length, 0);
    assert.equal((win.listeners.get("pointercancel") ?? []).length, 0);
    assert.equal((win.listeners.get("blur") ?? []).length, 0);
  });

  it("[S-04, S-09] cancelActiveDragSort removes body dragging class, ghost, placeholder, and listeners", () => {
    const g = globalThis as unknown as { HTMLElement?: unknown };
    const prevHtmlElement = g.HTMLElement;
    g.HTMLElement = class FakeHTMLElement {};
    try {
      const win = createMockWindow();
      const body = createMockEl("body", win);
      const list = createMockEl("div", win, body);
      const row = list.createDiv({ cls: "struct-latex-rule-row" });
      row.dataset.ruleId = "r-1";
      const handle = row.createSpan({ cls: "struct-latex-drag-handle" });

      let reorderCalls = 0;
      attachPointerDragSort(
        handle as unknown as HTMLElement,
        row as unknown as HTMLElement,
        "r-1",
        async () => {
          reorderCalls++;
        }
      );

      handle.dispatch("pointerdown", { button: 0, pointerId: 7, clientX: 10, clientY: 10 });
      // Move past 4px threshold to activate drag
      win.dispatch("pointermove", { pointerId: 7, clientX: 10, clientY: 30 });
      assert.equal(body.classList.contains("struct-latex-is-dragging"), true);
      assert.equal(body.children.some((c) => c.hasClass("struct-latex-drag-ghost")), true);

      // Secondary finger pointerup must not terminate active drag
      win.dispatch("pointerup", { pointerId: 99 });
      assert.equal(body.classList.contains("struct-latex-is-dragging"), true);

      // External cancel clears global lock, ghost, placeholder, and listeners without committing reorder
      cancelActiveDragSort();
      assert.equal(body.classList.contains("struct-latex-is-dragging"), false);
      assert.equal(body.children.some((c) => c.hasClass("struct-latex-drag-ghost")), false);
      assert.equal(list.children.some((c) => c.hasClass("struct-latex-drop-placeholder")), false);
      assert.equal(row.hasClass("struct-latex-hidden"), false);
      assert.equal(reorderCalls, 0);
      assert.equal((win.listeners.get("pointermove") ?? []).length, 0);
    } finally {
      g.HTMLElement = prevHtmlElement;
    }
  });

  it("[S-05, S-18] ListDraftCoordinator keeps pendingDraft on write failure, clears on retry, and preserves existing draft on ensureDraft", async () => {
    const files = new Map<string, string>();
    let shouldFailWrite = true;
    const adapter: RuleStorageAdapter = {
      async exists(path: string) {
        return files.has(path);
      },
      async mkdir() {},
      async read(path: string) {
        const v = files.get(path);
        if (v === undefined) throw new Error("ENOENT");
        return v;
      },
      async write(path: string, data: string) {
        if (shouldFailWrite) throw new Error("EACCES: read-only disk");
        files.set(path, data);
      },
    };
    const store = new RuleStore(
      { vault: { configDir: ".obsidian", adapter } },
      { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" }
    );
    const coordinator = new ListDraftCoordinator<InputRule>({
      getItems: () => store.getRules(),
      mutate: (updater) => store.mutate(updater),
    });

    const draft: TextInputRule = {
      id: "draft-fail-1",
      name: ";x",
      group: "Custom",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: ";x",
      replacement: "\\xi",
    };

    assert.equal(coordinator.ensureDraft(() => draft), true);
    // Repeated ensureDraft must preserve the existing unsaved draft instead of overwriting it
    assert.equal(coordinator.ensureDraft(() => createDraftRule("text")), false);
    assert.equal(coordinator.pendingDraft?.id, draft.id);

    // First write fails -> store rolls back and pendingDraft MUST remain true
    await assert.rejects(() => coordinator.upsertAndSave(draft, true), /read-only disk/);
    assert.equal(coordinator.isPendingDraft(draft.id), true);
    assert.equal(store.getRules().some((r) => r.id === draft.id), false);

    // Retry succeeds -> persisted and pendingDraft cleared
    shouldFailWrite = false;
    const saved = await coordinator.upsertAndSave(draft, true);
    assert.equal(saved, true);
    assert.equal(coordinator.isPendingDraft(draft.id), false);
    assert.equal(store.getRules().some((r) => r.id === draft.id), true);
  });

  it("[S-06, S-07] renderMathPreviewNow guards stale async renders and LazyMathPreviewManager re-observes detached cached rows", async () => {
    const win = createMockWindow();
    const g = globalThis as unknown as Record<string, unknown>;
    const prevMathJax = g.__STRUCT_LATEX_MATHJAX__;
    const prevIO = g.IntersectionObserver;

    let resolveFirstLoad: (() => void) | null = null;
    let loadCalls = 0;
    const renderedTex: string[] = [];

    g.__STRUCT_LATEX_MATHJAX__ = {
      loadMathJax: () => {
        loadCalls++;
        if (loadCalls === 1) {
          return new Promise<void>((res) => {
            resolveFirstLoad = res;
          });
        }
        return Promise.resolve();
      },
      renderMath: (tex: string) => {
        renderedTex.push(tex);
        return createMockEl("mjx", win, undefined, { text: `MJX:${tex}` });
      },
      finishRenderMath: () => Promise.resolve(),
    };

    const observed = new Set<MockEl>();
    let ioCallback: ((entries: Array<{ target: MockEl; isIntersecting: boolean }>) => void) | null = null;
    class FakeIO {
      constructor(cb: (entries: Array<{ target: MockEl; isIntersecting: boolean }>) => void) {
        ioCallback = cb;
      }
      observe(el: MockEl) {
        observed.add(el);
      }
      unobserve(el: MockEl) {
        observed.delete(el);
      }
      disconnect() {
        observed.clear();
      }
    }
    g.IntersectionObserver = FakeIO;

    try {
      // S-06: Stale uncached render A must not overwrite newer error preview B
      const previewEl = createMockEl("div", win);
      renderMathPreviewNow(previewEl as unknown as HTMLElement, { tex: "\\alpha_s06", rawOutput: "\\alpha_s06" });
      renderMathPreviewNow(previewEl as unknown as HTMLElement, { tex: "", rawOutput: "", error: "syntax error" });
      resolveFirstLoad!();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(previewEl.textContent, "syntax error");
      assert.equal(previewEl.hasClass("struct-latex-preview-error"), true);

      // invalidateMathPreview also blocks stale in-flight render
      loadCalls = 0;
      renderMathPreviewNow(previewEl as unknown as HTMLElement, { tex: "\\beta_s06", rawOutput: "\\beta_s06" });
      invalidateMathPreview(previewEl as unknown as HTMLElement);
      previewEl.empty();
      resolveFirstLoad!();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(previewEl.children.length, 0);

      // S-07: Detached unrendered row can be re-observed upon remount; already-rendered row is skipped
      const container = createMockEl("div", win);
      const mgr = new LazyMathPreviewManager(container as unknown as HTMLElement);
      const cachedPreview = createMockEl("div", win);
      const getter = (): RulePreviewResult => ({ tex: "\\gamma_s07", rawOutput: "\\gamma_s07" });

      mgr.observe(cachedPreview as unknown as HTMLElement, getter);
      assert.equal(observed.has(cachedPreview), true);

      // Filter detaches row before it renders -> observer releases it
      cachedPreview.isConnected = false;
      ioCallback!([{ target: cachedPreview, isIntersecting: false }]);
      assert.equal(observed.has(cachedPreview), false);

      // Clearing filter remounts cached row and calls observe() idempotently -> re-observed and rendered
      cachedPreview.isConnected = true;
      mgr.observe(cachedPreview as unknown as HTMLElement, getter);
      assert.equal(observed.has(cachedPreview), true);

      ioCallback!([{ target: cachedPreview, isIntersecting: true }]);
      const rafCb = win.rafs.values().next().value;
      assert.ok(rafCb);
      rafCb();
      await new Promise((r) => setTimeout(r, 0));
      assert.ok(renderedTex.includes("\\gamma_s07"));

      // Subsequent observe() on already-rendered node is an O(1) no-op
      mgr.observe(cachedPreview as unknown as HTMLElement, getter);
      assert.equal(observed.has(cachedPreview), false);
      mgr.destroy();
    } finally {
      g.__STRUCT_LATEX_MATHJAX__ = prevMathJax;
      g.IntersectionObserver = prevIO;
    }
  });

  it("[S-08] attachKeyRecorder enforces global mutual exclusion across multiple recorder buttons", () => {
    const win = createMockWindow();
    const btn1 = createMockEl("button", win);
    const btn2 = createMockEl("button", win);
    const captured1: string[] = [];
    const captured2: string[] = [];

    const d1 = attachKeyRecorder(
      btn1 as unknown as HTMLButtonElement,
      false,
      (combo) => captured1.push(combo),
      keyboardEventToCombo,
      false,
      "Record 1"
    );
    const d2 = attachKeyRecorder(
      btn2 as unknown as HTMLButtonElement,
      false,
      (combo) => captured2.push(combo),
      keyboardEventToCombo,
      false,
      "Record 2"
    );

    // Click btn1 then btn2 -> btn1 must be canceled, only btn2 captures the key
    btn1.dispatch("click");
    assert.equal(btn1.hasClass("mod-cta"), true);
    btn2.dispatch("click");
    assert.equal(btn1.hasClass("mod-cta"), false);
    assert.equal(btn2.hasClass("mod-cta"), true);

    win.dispatch("keydown", { key: "k", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
    assert.deepEqual(captured1, []);
    assert.deepEqual(captured2, ["Mod+K"]);

    d1();
    d2();
  });

  it("[S-10] ruleEditorView and triggerEditorView save buttons block concurrent re-entry and re-enable after settle", async () => {
    const win = createMockWindow();
    const ruleRoot = createMockEl("div", win);
    let resolveRuleSave: (() => void) | null = null;
    let ruleSaves = 0;

    const rule: TextInputRule = {
      id: "r-s10",
      name: "alpha",
      group: "Greek",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: ";a",
      replacement: "\\alpha",
    };

    const disposeRule = renderRuleEditorView(ruleRoot as unknown as HTMLElement, {
      rule,
      dialect: "latex",
      parseAmbiguousBars: true,
      isNew: false,
      onSave: () => {
        ruleSaves++;
        return new Promise<void>((res) => {
          resolveRuleSave = res;
        });
      },
      onCancel: () => {},
    });

    const ruleSaveBtn = ruleRoot.findAll((el) => el.tag === "button" && el.hasClass("mod-cta"))[0];
    assert.ok(ruleSaveBtn);
    ruleSaveBtn.dispatch("click");
    ruleSaveBtn.dispatch("click");
    assert.equal(ruleSaves, 1);
    assert.equal(ruleSaveBtn.disabled, true);
    resolveRuleSave!();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(ruleSaveBtn.disabled, false);
    disposeRule();

    // Trigger editor view
    const trigRoot = createMockEl("div", win);
    let resolveTrigSave: (() => void) | null = null;
    let trigSaves = 0;
    const trig: TriggerRule = {
      id: "t-s10",
      name: "trig",
      group: "Custom",
      type: "text",
      enabled: true,
      trigger: "qq",
    };

    const disposeTrig = renderTriggerRuleEditorView(trigRoot as unknown as HTMLElement, {
      rule: trig,
      category: "jump",
      parseAmbiguousBars: true,
      isNew: false,
      onSave: () => {
        trigSaves++;
        return new Promise<void>((res) => {
          resolveTrigSave = res;
        });
      },
      onCancel: () => {},
    });

    const trigSaveBtn = trigRoot.findAll((el) => el.tag === "button" && el.hasClass("mod-cta"))[0];
    assert.ok(trigSaveBtn);
    trigSaveBtn.dispatch("click");
    trigSaveBtn.dispatch("click");
    assert.equal(trigSaves, 1);
    assert.equal(trigSaveBtn.disabled, true);
    resolveTrigSave!();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(trigSaveBtn.disabled, false);
    disposeTrig();
  });

  it("[S-16] creates 10 draft rule IDs and 10 draft trigger IDs within the same millisecond with zero collisions", () => {
    const origNow = Date.now;
    Date.now = () => 1700000000000;
    try {
      const ruleIds = new Set<string>();
      const trigIds = new Set<string>();
      for (let i = 0; i < 10; i++) {
        ruleIds.add(createDraftRule("text").id);
        trigIds.add(createDraftTriggerRule("text", "jump").id);
      }
      assert.equal(ruleIds.size, 10);
      assert.equal(trigIds.size, 10);
    } finally {
      Date.now = origNow;
    }
  });

  it("[S-19] ToolbarHandle.destroy() clears pending search debounce timer", () => {
    const win = createMockWindow();
    const root = createMockEl("div", win);
    let filterChanges = 0;

    const handle = renderRuleSectionToolbar(root as unknown as HTMLElement, {
      title: "Rules",
      rules: [],
      filter: createDefaultFilterState(),
      onFilterChanged: () => filterChanges++,
      onAddText: () => {},
      onAddRegex: () => {},
      onAddJs: () => {},
      onExport: () => {},
      onImport: () => {},
      onReset: () => {},
    });

    const searchInput = root.findAll((el) => el.hasClass("struct-latex-search"))[0];
    assert.ok(searchInput);
    searchInput.value = "alpha";
    searchInput.dispatch("input");
    assert.equal(win.timers.size, 1);

    handle.destroy();
    assert.equal(win.timers.size, 0);
    assert.equal(filterChanges, 0);
  });

  it("[PL-121] renders three compact icon-only square buttons (Import, Export, Red Reset) beside + Add", () => {
    const win = createMockWindow();
    const root = createMockEl("div", win);
    const events: string[] = [];

    const handle = renderRuleSectionToolbar(root as unknown as HTMLElement, {
      title: "Input Trigger Rules",
      rules: [{ group: "Custom" }],
      filter: createDefaultFilterState(),
      onFilterChanged: () => {},
      onAddText: () => {},
      onAddRegex: () => {},
      onAddJs: () => {},
      onImport: () => events.push("import"),
      onExport: () => events.push("export"),
      onReset: () => events.push("reset"),
      labels: {
        importText: "Import trigger.json",
        exportText: "Export trigger.json",
        resetText: "Clear Rules",
      },
    });

    assert.equal(root.findAll((el) => el.hasClass("struct-latex-more-btn")).length, 0);

    const actionsEl = root.findAll((el) => el.hasClass("struct-latex-rule-section-actions"))[0];
    assert.ok(actionsEl);
    assert.equal(actionsEl.children.length, 3);
    assert.equal(actionsEl.children[0].hasClass("struct-latex-add-menu-btn"), true);
    assert.equal(actionsEl.children[1].hasClass("struct-latex-rule-actions-sep"), true);
    assert.equal(actionsEl.children[2].hasClass("struct-latex-ruleset-actions"), true);

    const buttons = actionsEl.children[2].children;
    assert.equal(buttons.length, 3);
    assert.deepEqual(
      buttons.map((b) =>
        b.hasClass("is-import") ? "import" : b.hasClass("is-export") ? "export" : b.hasClass("is-reset") ? "reset" : "?"
      ),
      ["import", "export", "reset"]
    );
    assert.deepEqual(
      buttons.map((b) => b.attrs.get("aria-label")),
      ["Import trigger.json", "Export trigger.json", "Clear Rules"]
    );
    assert.deepEqual(
      buttons.map((b) => b.attrs.get("title")),
      ["Import trigger.json", "Export trigger.json", "Clear Rules"]
    );

    for (const btn of buttons) {
      assert.equal(btn.textContent, "");
      const svg = btn.children[0];
      assert.ok(svg);
      assert.equal(svg.tag, "svg");
      assert.equal(svg.hasClass("struct-latex-ruleset-btn-icon"), true);
      assert.equal(svg.attrs.get("viewBox"), "0 0 24 24");
      assert.ok(svg.children.length >= 3);
    }
    assert.equal(
      buttons[2].children[0].children.some((child) => child.tag === "circle"),
      true
    );

    buttons[0].dispatch("click");
    buttons[1].dispatch("click");
    buttons[2].dispatch("click");
    assert.deepEqual(events, ["import", "export", "reset"]);

    handle.destroy();
  });

  it("[BUG-70] InlineDraftRowGuard & ListDraftCoordinator roll back on delete failure and delete unsaved drafts while write-locked", async () => {
    const guard = new InlineDraftRowGuard(false);
    await assert.rejects(
      () =>
        guard.discardAndDelete(async () => {
          assert.equal(guard.isDiscarded, true);
          throw new Error("write locked");
        }),
      /write locked/
    );
    assert.equal(guard.isDiscarded, false);
    assert.equal(guard.canPersistToggle(() => true), true);

    // Unsaved draft deletion succeeds without invoking mutate even when RuleStore is write-locked
    const files = new Map<string, string>();
    const adapter: RuleStorageAdapter = {
      async exists(path: string) {
        return files.has(path);
      },
      async mkdir() {},
      async read(path: string) {
        const v = files.get(path);
        if (v === undefined) throw new Error("ENOENT");
        return v;
      },
      async write(path: string, data: string) {
        files.set(path, data);
      },
    };
    const store = new RuleStore(
      { vault: { configDir: ".obsidian", adapter } },
      { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" }
    );
    const persistedRule: TextInputRule = {
      id: "persisted-1",
      name: "alpha",
      group: "Greek",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: ";a",
      replacement: "\\alpha",
    };
    await store.save([persistedRule]);
    store.setWriteLocked(true);

    const beforeDeleted: string[] = [];
    const coordinator = new ListDraftCoordinator<InputRule>({
      getItems: () => store.getRules(),
      mutate: (updater) => store.mutate(updater),
      onBeforeDelete: (id) => beforeDeleted.push(id),
    });

    const unsavedDraft: TextInputRule = { ...persistedRule, id: "unsaved-draft-1", trigger: "" };
    coordinator.startDraft(unsavedDraft);
    const res = await coordinator.deleteItem(unsavedDraft.id);
    assert.deepEqual(res, { wasPending: true, removedFromStore: false });
    assert.equal(coordinator.pendingDraft, null);
    assert.deepEqual(beforeDeleted, ["unsaved-draft-1"]);

    // Deleting a persisted item while locked rejects and does not evict cache
    await assert.rejects(() => coordinator.deleteItem(persistedRule.id), /ephemeral profile/i);
    assert.deepEqual(beforeDeleted, ["unsaved-draft-1"]);

    // Pending draft already present in store restores pendingDraft when mutate rejects
    const inStoreDraft: TextInputRule = { ...persistedRule };
    coordinator.startDraft(inStoreDraft);
    await assert.rejects(() => coordinator.deleteItem(inStoreDraft.id), /ephemeral profile/i);
    assert.equal(coordinator.isPendingDraft(inStoreDraft.id), true);
  });

  it("[BUG-70] renderRuleRow & renderTriggerRuleRow roll back toggle and surface Notice on failed toggle/delete", async () => {
    const g = globalThis as unknown as {
      __STRUCT_LATEX_ON_NOTICE__?: (msg: string) => void;
    };
    const prevNotice = g.__STRUCT_LATEX_ON_NOTICE__;
    const notices: string[] = [];
    g.__STRUCT_LATEX_ON_NOTICE__ = (msg: string) => notices.push(msg);

    try {
      const win = createMockWindow();
      const body = createMockEl("body", win);
      const container = createMockEl("div", win, body);
      const previewManager = {
        observe() {},
        refresh() {},
      } as unknown as LazyMathPreviewManager;

      const rule: TextInputRule = {
        id: "row-r1",
        name: "Alpha",
        group: "Greek",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: ";a",
        replacement: "\\alpha",
      };
      let failRuleToggle = true;
      let ruleToggleCalls = 0;
      const ruleRow = renderRuleRow(container as unknown as HTMLElement, rule, false, {
        getDialect: () => "latex",
        previewManager,
        onCommitRule: async () => {},
        onToggleEnabled: async () => {
          ruleToggleCalls += 1;
          if (failRuleToggle) throw new Error("rule toggle locked");
        },
        onOpenEditor: () => {},
        onDeleteRule: async () => {
          throw new Error("rule delete locked");
        },
        onReorderRule: async () => {},
      }) as unknown as MockEl;

      const ruleToggleEl = ruleRow.findAll((el) => el.hasClass("checkbox-container"))[0];
      const ruleToggleComp = (ruleToggleEl as unknown as {
        _toggleComponent: { value: boolean; tooltip: string };
      })._toggleComponent;
      const origRuleTip = ruleToggleComp.tooltip;
      const ruleDelBtn = ruleRow.findAll((el) => el.hasClass("struct-latex-del-btn"))[0];

      // Toggle fails -> value & tooltip revert, Notice shown
      ruleToggleEl.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ruleToggleComp.value, true);
      assert.equal(ruleToggleComp.tooltip, origRuleTip);
      assert.equal(ruleToggleEl.hasClass("is-enabled"), true);
      assert.equal(notices[notices.length - 1], "rule toggle locked");

      // Delete fails -> Notice shown and row remains interactive (discarded reset)
      ruleDelBtn.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(notices[notices.length - 1], "rule delete locked");

      failRuleToggle = false;
      ruleToggleEl.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(ruleToggleCalls, 2);
      assert.equal(ruleToggleComp.value, false);

      // Symmetrical verification for renderTriggerRuleRow
      const trig: TriggerRule = {
        id: "row-t1",
        name: "Jump o",
        group: "Jump",
        type: "text",
        enabled: true,
        trigger: "o",
      };
      let failTrigToggle = true;
      let trigToggleCalls = 0;
      const trigRow = renderTriggerRuleRow(container as unknown as HTMLElement, trig, false, {
        category: "jump",
        onCommitRule: async () => {},
        onToggleEnabled: async () => {
          trigToggleCalls += 1;
          if (failTrigToggle) throw new Error("trigger toggle locked");
        },
        onOpenEditor: () => {},
        onDeleteRule: async () => {
          throw new Error("trigger delete locked");
        },
        onReorderRule: async () => {},
      }) as unknown as MockEl;

      const trigToggleEl = trigRow.findAll((el) => el.hasClass("checkbox-container"))[0];
      const trigToggleComp = (trigToggleEl as unknown as {
        _toggleComponent: { value: boolean; tooltip: string };
      })._toggleComponent;
      const origTrigTip = trigToggleComp.tooltip;
      const trigDelBtn = trigRow.findAll((el) => el.hasClass("struct-latex-del-btn"))[0];

      trigToggleEl.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(trigToggleComp.value, true);
      assert.equal(trigToggleComp.tooltip, origTrigTip);
      assert.equal(notices[notices.length - 1], "trigger toggle locked");

      trigDelBtn.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(notices[notices.length - 1], "trigger delete locked");

      failTrigToggle = false;
      trigToggleEl.dispatch("click");
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(trigToggleCalls, 2);
      assert.equal(trigToggleComp.value, false);
    } finally {
      g.__STRUCT_LATEX_ON_NOTICE__ = prevNotice;
    }
  });

  it("[BUG-70] attachPointerDragSort restores original DOM order and shows Notice when onReorder rejects", async () => {
    const g = globalThis as unknown as {
      HTMLElement?: unknown;
      __STRUCT_LATEX_ON_NOTICE__?: (msg: string) => void;
    };
    const prevHtmlElement = g.HTMLElement;
    const prevNotice = g.__STRUCT_LATEX_ON_NOTICE__;
    const notices: string[] = [];
    g.HTMLElement = class FakeHTMLElement {};
    g.__STRUCT_LATEX_ON_NOTICE__ = (msg: string) => notices.push(msg);

    try {
      const win = createMockWindow();
      const body = createMockEl("body", win);
      const list = createMockEl("div", win, body);

      const makeRow = (id: string, top: number) => {
        const row = list.createDiv({ cls: "struct-latex-rule-row" });
        row.dataset.ruleId = id;
        row.getBoundingClientRect = () => ({ top, left: 0, width: 200, height: 40, bottom: top + 40 });
        const handle = row.createSpan({ cls: "struct-latex-drag-handle" });
        attachPointerDragSort(
          handle as unknown as HTMLElement,
          row as unknown as HTMLElement,
          id,
          async () => {
            throw new Error(`reorder rejected: ${id}`);
          }
        );
        return { row, handle };
      };

      const r1 = makeRow("r-1", 0);
      makeRow("r-2", 50);
      const r3 = makeRow("r-3", 100);

      // Case A: drag first row (r-1) to end -> rejected -> restored to [r-1, r-2, r-3]
      r1.handle.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 10, clientY: 20 });
      win.dispatch("pointermove", { pointerId: 1, clientX: 10, clientY: 160 });
      win.dispatch("pointerup", { pointerId: 1, clientX: 10, clientY: 160 });
      assert.deepEqual(
        list.children.map((c) => c.dataset.ruleId),
        ["r-2", "r-3", "r-1"]
      );
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(
        list.children.map((c) => c.dataset.ruleId),
        ["r-1", "r-2", "r-3"]
      );
      assert.equal(notices[notices.length - 1], "reorder rejected: r-1");

      // Case B: drag last row (r-3, origNextSibling === null) to start -> rejected -> restored to [r-1, r-2, r-3]
      r3.handle.dispatch("pointerdown", { button: 0, pointerId: 2, clientX: 10, clientY: 120 });
      win.dispatch("pointermove", { pointerId: 2, clientX: 10, clientY: 0 });
      win.dispatch("pointerup", { pointerId: 2, clientX: 10, clientY: 0 });
      assert.deepEqual(
        list.children.map((c) => c.dataset.ruleId),
        ["r-3", "r-1", "r-2"]
      );
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(
        list.children.map((c) => c.dataset.ruleId),
        ["r-1", "r-2", "r-3"]
      );
      assert.equal(notices[notices.length - 1], "reorder rejected: r-3");
    } finally {
      g.HTMLElement = prevHtmlElement;
      g.__STRUCT_LATEX_ON_NOTICE__ = prevNotice;
    }
  });
});
