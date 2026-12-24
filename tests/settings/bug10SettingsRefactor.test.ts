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
import { RuleStore } from "../../src/settings/ruleStore";
import { renderRuleSectionToolbar } from "../../src/settings/settingToolbar";
import { ListDraftCoordinator, RuleStorageAdapter } from "../../src/settings/storeUtils";
import { renderTriggerRuleEditorView } from "../../src/settings/triggerEditorView";
import { createDraftTriggerRule } from "../../src/settings/triggerRowRenderer";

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
  createDiv: (spec?: { cls?: string; text?: string }) => MockEl;
  createSpan: (spec?: { cls?: string; text?: string }) => MockEl;
  createEl: (tag: string, spec?: { cls?: string; text?: string; type?: string }) => MockEl;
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
  spec?: { cls?: string; text?: string }
): MockEl {
  const classes = new Set<string>(
    (spec?.cls ?? "")
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const attrs = new Map<string, string>();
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
    nextElementSibling: null,
    previousElementSibling: null,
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
});
