import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import type { App } from "obsidian";
import { setLocale } from "../../src/i18n";
import {
  DEFAULT_PLUGIN_SETTINGS,
  JsInputRule,
  PluginSettings,
  RulePreviewResult,
  TextInputRule,
} from "../../src/input/types";
import { renderBracketSettingsPage } from "../../src/settings/bracketSettingsSection";
import { renderMathNormalizationPage } from "../../src/settings/mathNormalizationSection";
import { LazyMathPreviewManager } from "../../src/settings/mathPreview";
import {
  createAsyncActionRunner,
  openConfirmResetModal,
  openImportJsonModal,
} from "../../src/settings/ruleActionModals";
import { renderRuleEditorView } from "../../src/settings/ruleEditorView";
import {
  renderSpecialSettingsPage,
  SpecialSubPage,
} from "../../src/settings/settingAboutAndSpecial";
import {
  EditorRefreshScope,
  GeneralSettingsHost,
  renderKeybindFeaturePage,
  resolveKeybindCommit,
  validateKeybindDraft,
} from "../../src/settings/settingGeneralSection";

type Listener = (ev: FakeEvent) => void;

interface FakeEvent {
  key?: string;
  preventDefault: () => void;
  stopPropagation: () => void;
}

interface FakeElSpec {
  cls?: string;
  text?: string;
  type?: string;
}

interface FakeDomElement {
  tag: string;
  classes: Set<string>;
  attrs: Map<string, string>;
  style: { props: Map<string, string>; setProperty: (name: string, val: string) => void };
  children: FakeDomElement[];
  listeners: Map<string, Listener[]>;
  textContent: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  readOnly: boolean;
  isConnected: boolean;
  parentElement: FakeDomElement | null;
  selectionStart: number;
  selectionEnd: number;
  ownerDocument: { defaultView: FakeWindow };
  _onSettingChange?: (val: string) => void;
  createDiv: (spec?: FakeElSpec) => FakeDomElement;
  createSpan: (spec?: FakeElSpec) => FakeDomElement;
  createEl: (tag: string, spec?: FakeElSpec) => FakeDomElement;
  appendChild: <T>(child: T) => T;
  empty: () => void;
  addClass: (cls: string) => void;
  removeClass: (cls: string) => void;
  toggleClass: (cls: string, force: boolean) => void;
  hasClass: (cls: string) => boolean;
  setText: (text: string) => void;
  appendText: (text: string) => void;
  setAttr: (name: string, val: string) => void;
  addEventListener: (type: string, fn: Listener) => void;
  removeEventListener: (type: string, fn: Listener) => void;
  dispatch: (type: string, ev?: Partial<FakeEvent>) => void;
  blur: () => void;
  focus: () => void;
  findAll: (pred: (el: FakeDomElement) => boolean) => FakeDomElement[];
}

interface FakeWindow {
  rAFQueue: Map<number, () => void>;
  winListeners: Map<string, Listener[]>;
  requestAnimationFrame: (cb: () => void) => number;
  cancelAnimationFrame: (id: number) => void;
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  getComputedStyle: () => { overflowY: string };
  addEventListener: (type: string, fn: Listener) => void;
  removeEventListener: (type: string, fn: Listener) => void;
  flushNextRaf: () => void;
}

function createFakeWindow(): FakeWindow {
  const rAFQueue = new Map<number, () => void>();
  const winListeners = new Map<string, Listener[]>();
  let nextId = 1;

  return {
    rAFQueue,
    winListeners,
    requestAnimationFrame(cb: () => void): number {
      const id = nextId++;
      rAFQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      rAFQueue.delete(id);
    },
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ overflowY: "visible" }),
    addEventListener(type: string, fn: Listener): void {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener): void {
      const list = winListeners.get(type);
      if (!list) return;
      winListeners.set(
        type,
        list.filter((item) => item !== fn)
      );
    },
    flushNextRaf(): void {
      const first = rAFQueue.entries().next().value;
      if (!first) return;
      rAFQueue.delete(first[0]);
      first[1]();
    },
  };
}

function createFakeEl(tag: string, win: FakeWindow, spec?: FakeElSpec): FakeDomElement {
  const classes = new Set<string>(
    (spec?.cls ?? "")
      .split(/\s+/)
      .map((c) => c.trim())
      .filter(Boolean)
  );
  const attrs = new Map<string, string>();
  const styleProps = new Map<string, string>();
  const children: FakeDomElement[] = [];
  const listeners = new Map<string, Listener[]>();

  const el: FakeDomElement = {
    tag,
    classes,
    attrs,
    style: {
      props: styleProps,
      setProperty(name: string, val: string) {
        styleProps.set(name, val);
      },
    },
    children,
    listeners,
    textContent: spec?.text ?? "",
    value: "",
    placeholder: "",
    disabled: false,
    readOnly: false,
    isConnected: true,
    parentElement: null,
    selectionStart: 0,
    selectionEnd: 0,
    ownerDocument: { defaultView: win },
    createDiv(s?: FakeElSpec) {
      return el.createEl("div", s);
    },
    createSpan(s?: FakeElSpec) {
      return el.createEl("span", s);
    },
    createEl(childTag: string, s?: FakeElSpec) {
      const child = createFakeEl(childTag, win, s);
      child.parentElement = el;
      children.push(child);
      return child;
    },
    appendChild<T>(child: T): T {
      const maybeEl = child as unknown as FakeDomElement;
      if (maybeEl && typeof maybeEl === "object" && "tag" in maybeEl) {
        if (!children.includes(maybeEl)) {
          maybeEl.parentElement = el;
          children.push(maybeEl);
        }
      }
      return child;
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
      if (force) el.addClass(cls);
      else el.removeClass(cls);
    },
    hasClass(cls: string) {
      return classes.has(cls);
    },
    setText(text: string) {
      el.textContent = text;
    },
    appendText(text: string) {
      el.textContent += text;
    },
    setAttr(name: string, val: string) {
      attrs.set(name, val);
    },
    addEventListener(type: string, fn: Listener) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((item) => item !== fn)
      );
    },
    dispatch(type: string, partial?: Partial<FakeEvent>) {
      const ev: FakeEvent = {
        key: partial?.key,
        preventDefault: partial?.preventDefault ?? (() => {}),
        stopPropagation: partial?.stopPropagation ?? (() => {}),
      };
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    blur() {
      el.dispatch("blur");
    },
    focus() {},
    findAll(pred: (item: FakeDomElement) => boolean): FakeDomElement[] {
      const out: FakeDomElement[] = [];
      const walk = (node: FakeDomElement) => {
        if (pred(node)) out.push(node);
        for (const child of node.children) walk(child);
      };
      walk(el);
      return out;
    },
  };
  return el;
}

interface StubGlobals {
  window?: unknown;
  IntersectionObserver?: unknown;
  __STRUCT_LATEX_ON_NOTICE__?: (msg: string) => void;
  __STRUCT_LATEX_CREATE_SETTING__?: (containerEl: FakeDomElement) => unknown;
  __STRUCT_LATEX_CREATE_MODAL_ELS__?: () => {
    modalEl: FakeDomElement;
    titleEl: FakeDomElement;
    contentEl: FakeDomElement;
  };
  __STRUCT_LATEX_MATHJAX__?: {
    loadMathJax?: () => Promise<void>;
    renderMath?: (tex: string, display: boolean) => unknown;
    finishRenderMath?: () => Promise<void>;
  };
}

function withFakeGlobals<T>(overrides: Partial<StubGlobals>, fn: () => T): T {
  const g = globalThis as unknown as StubGlobals;
  const saved = new Map<keyof StubGlobals, { had: boolean; value: unknown }>();
  for (const key of Object.keys(overrides) as Array<keyof StubGlobals>) {
    saved.set(key, { had: key in g, value: g[key] });
    (g as Record<string, unknown>)[key] = overrides[key];
  }
  const restore = () => {
    for (const [key, prev] of saved.entries()) {
      if (prev.had) {
        (g as Record<string, unknown>)[key] = prev.value;
      } else {
        delete (g as Record<string, unknown>)[key];
      }
    }
  };
  try {
    const res = fn();
    if (res instanceof Promise) {
      return res.finally(restore) as T;
    }
    restore();
    return res;
  } catch (err) {
    restore();
    throw err;
  }
}

describe("[6.4] Keybind input state machine — validate on change, commit/rollback on blur", () => {
  it("validates live drafts and resolves commit/rollback purely without side effects", () => {
    assert.deepEqual(validateKeybindDraft("alt+a", false), { valid: true, normalized: "Alt+A" });
    assert.deepEqual(validateKeybindDraft("Shft+Tab", false), { valid: false, normalized: null });
    assert.deepEqual(validateKeybindDraft("Alt+", false), { valid: false, normalized: null });
    assert.deepEqual(validateKeybindDraft("   ", false), { valid: false, normalized: null });
    assert.deepEqual(validateKeybindDraft("   ", true), { valid: true, normalized: "" });

    assert.deepEqual(resolveKeybindCommit("alt+a", "Tab", false), {
      value: "Alt+A",
      changed: true,
      valid: true,
    });
    assert.deepEqual(resolveKeybindCommit("tab", "Tab", false), {
      value: "Tab",
      changed: false,
      valid: true,
    });
    assert.deepEqual(resolveKeybindCommit("Shft+Tab", "Tab", false), {
      value: "Tab",
      changed: false,
      valid: false,
    });
    assert.deepEqual(resolveKeybindCommit("", "Tab", false), {
      value: "Tab",
      changed: false,
      valid: false,
    });
    assert.deepEqual(resolveKeybindCommit("", "Alt+J", true), {
      value: "",
      changed: true,
      valid: true,
    });
    assert.deepEqual(resolveKeybindCommit("", "", true), {
      value: "",
      changed: false,
      valid: true,
    });
  });

  it("never persists intermediate keystrokes during onChange and rolls back invalid blur / Escape", async () => {
    const fakeWin = createFakeWindow();
    const root = createFakeEl("div", fakeWin);
    const commits: string[] = [];

    const dispose = withFakeGlobals({ window: fakeWin }, () =>
      renderKeybindFeaturePage(root as unknown as HTMLElement, {
        category: "jump",
        toggleName: "Jump",
        toggleDesc: "Desc",
        enabled: true,
        onToggle: async () => {},
        keybindValue: "Tab",
        defaultKeybind: "Tab",
        allowEmpty: false,
        onKeybindCommit: async (normalized) => {
          commits.push(normalized);
        },
      })
    );

    const input = root.findAll((el) => el.hasClass("struct-latex-keybind-input"))[0];
    const errEl = root.findAll((el) => el.hasClass("struct-latex-field-error"))[0];
    const resetBtn = root.findAll((el) => el.hasClass("struct-latex-keybind-reset-btn"))[0];
    assert.ok(input && errEl && resetBtn);
    assert.equal(input.value, "Tab");

    const typeLive = (val: string) => {
      input.value = val;
      input._onSettingChange?.(val);
    };

    // Typing "Alt+A" char-by-char: "A" is valid, "Al"/"Alt"/"Alt+" show error, zero commits fired
    typeLive("A");
    assert.equal(errEl.hasClass("struct-latex-hidden"), true);
    typeLive("Al");
    assert.equal(errEl.hasClass("struct-latex-hidden"), false);
    typeLive("Alt+");
    assert.equal(errEl.hasClass("struct-latex-hidden"), false);
    assert.deepEqual(commits, []);

    // Blur while invalid rolls back to "Tab" and hides error
    input.blur();
    await Promise.resolve();
    assert.equal(input.value, "Tab");
    assert.equal(errEl.hasClass("struct-latex-hidden"), true);
    assert.deepEqual(commits, []);

    // Typing valid "alt+a" and pressing Enter commits normalized "Alt+A" once
    typeLive("alt+a");
    assert.equal(errEl.hasClass("struct-latex-hidden"), true);
    assert.deepEqual(commits, []);
    input.dispatch("keydown", { key: "Enter" });
    await Promise.resolve();
    assert.equal(input.value, "Alt+A");
    assert.deepEqual(commits, ["Alt+A"]);

    // Typing "Shft+Tab" then pressing Escape restores "Alt+A", clears error, does not commit
    typeLive("Shft+Tab");
    assert.equal(errEl.hasClass("struct-latex-hidden"), false);
    input.dispatch("keydown", { key: "Escape" });
    await Promise.resolve();
    assert.equal(input.value, "Alt+A");
    assert.equal(errEl.hasClass("struct-latex-hidden"), true);
    assert.deepEqual(commits, ["Alt+A"]);

    // Reset button commits defaultKeybind ("Tab") explicitly
    resetBtn.dispatch("click");
    await Promise.resolve();
    assert.equal(input.value, "Tab");
    assert.deepEqual(commits, ["Alt+A", "Tab"]);

    dispose();
  });

  it("supports allowEmpty clearing on blur and rolls back invalid input when allowEmpty is true", async () => {
    const fakeWin = createFakeWindow();
    const root = createFakeEl("div", fakeWin);
    const commits: string[] = [];

    const dispose = withFakeGlobals({ window: fakeWin }, () =>
      renderKeybindFeaturePage(root as unknown as HTMLElement, {
        category: "jumpLeftSingle",
        toggleName: "Left Jump",
        toggleDesc: "Desc",
        enabled: true,
        onToggle: async () => {},
        keybindValue: "Alt+J",
        defaultKeybind: "",
        allowEmpty: true,
        onKeybindCommit: async (normalized) => {
          commits.push(normalized);
        },
      })
    );

    const input = root.findAll((el) => el.hasClass("struct-latex-keybind-input"))[0];
    const errEl = root.findAll((el) => el.hasClass("struct-latex-field-error"))[0];
    assert.ok(input && errEl);
    assert.equal(input.value, "Alt+J");

    // Invalid draft rolls back to "Alt+J" even when allowEmpty is true
    input.value = "Alt+";
    input._onSettingChange?.("Alt+");
    assert.equal(errEl.hasClass("struct-latex-hidden"), false);
    input.blur();
    await Promise.resolve();
    assert.equal(input.value, "Alt+J");
    assert.equal(errEl.hasClass("struct-latex-hidden"), true);
    assert.deepEqual(commits, []);

    // Clearing to empty string commits "" on blur
    input.value = "   ";
    input._onSettingChange?.("   ");
    assert.equal(errEl.hasClass("struct-latex-hidden"), true);
    assert.deepEqual(commits, []);
    input.blur();
    await Promise.resolve();
    assert.equal(input.value, "");
    assert.deepEqual(commits, [""]);

    dispose();
  });
});

describe("[6.9] LazyMathPreviewManager — leak-free disconnected node release", () => {
  it("releases queuedSet, pending, and IntersectionObserver tracking for disconnected and stale nodes", async () => {
    const fakeWin = createFakeWindow();
    const observed = new Set<unknown>();
    const unobserved: unknown[] = [];
    let ioCallback: ((entries: Array<{ target: unknown; isIntersecting: boolean }>) => void) | null =
      null;

    class MockIntersectionObserver {
      constructor(cb: (entries: Array<{ target: unknown; isIntersecting: boolean }>) => void) {
        ioCallback = cb;
      }
      observe(target: unknown): void {
        observed.add(target);
      }
      unobserve(target: unknown): void {
        observed.delete(target);
        unobserved.push(target);
      }
      disconnect(): void {
        observed.clear();
      }
    }

    await withFakeGlobals(
      {
        window: fakeWin,
        IntersectionObserver: MockIntersectionObserver,
        __STRUCT_LATEX_MATHJAX__: {
          loadMathJax: () => Promise.resolve(),
        },
      },
      async () => {
        const container = createFakeEl("div", fakeWin);
        const manager = new LazyMathPreviewManager(container as unknown as HTMLElement);
        const internals = manager as unknown as {
          queuedSet: Set<HTMLElement>;
          pending: WeakMap<HTMLElement, () => RulePreviewResult>;
        };

        // Case 1: Node enqueued then disconnected before rAF drains
        const elDisconnected = createFakeEl("div", fakeWin);
        let getterCalls = 0;
        manager.observe(elDisconnected as unknown as HTMLElement, () => {
          getterCalls++;
          return { tex: "x", rawOutput: "x" };
        });
        assert.ok(ioCallback);
        ioCallback([{ target: elDisconnected, isIntersecting: true }]);
        assert.equal(internals.queuedSet.size, 1);

        elDisconnected.isConnected = false;
        fakeWin.flushNextRaf();
        await new Promise((r) => setTimeout(r, 0));

        assert.equal(getterCalls, 0);
        assert.equal(internals.queuedSet.size, 0);
        assert.equal(internals.pending.has(elDisconnected as unknown as HTMLElement), false);
        assert.equal(observed.has(elDisconnected), false);
        assert.ok(unobserved.includes(elDisconnected));

        // Case 2: Connected node scrolling out of view only leaves queuedSet, stays observed
        const elScrollOut = createFakeEl("div", fakeWin);
        manager.observe(elScrollOut as unknown as HTMLElement, () => ({ tex: "y", rawOutput: "y" }));
        ioCallback([{ target: elScrollOut, isIntersecting: true }]);
        assert.equal(internals.queuedSet.has(elScrollOut as unknown as HTMLElement), true);

        ioCallback([{ target: elScrollOut, isIntersecting: false }]);
        assert.equal(internals.queuedSet.has(elScrollOut as unknown as HTMLElement), false);
        assert.equal(internals.pending.has(elScrollOut as unknown as HTMLElement), true);
        assert.equal(observed.has(elScrollOut), true);

        // Now detach elScrollOut -> IO non-intersecting callback releases it completely
        elScrollOut.isConnected = false;
        ioCallback([{ target: elScrollOut, isIntersecting: false }]);
        assert.equal(internals.pending.has(elScrollOut as unknown as HTMLElement), false);
        assert.equal(observed.has(elScrollOut), false);

        // Case 3: Untracked node delivered by IO is unobserved immediately
        const elUntracked = createFakeEl("div", fakeWin);
        observed.add(elUntracked);
        ioCallback([{ target: elUntracked, isIntersecting: true }]);
        assert.equal(observed.has(elUntracked), false);

        // Case 4: refresh() releases observation & queued state cleanly
        const elRefreshed = createFakeEl("div", fakeWin);
        manager.observe(elRefreshed as unknown as HTMLElement, () => ({ tex: "z", rawOutput: "z" }));
        ioCallback([{ target: elRefreshed, isIntersecting: true }]);
        manager.refresh(elRefreshed as unknown as HTMLElement, {
          tex: "",
          rawOutput: "",
          error: "err",
        });
        assert.equal(internals.queuedSet.has(elRefreshed as unknown as HTMLElement), false);
        assert.equal(internals.pending.has(elRefreshed as unknown as HTMLElement), false);
        assert.equal(observed.has(elRefreshed), false);

        manager.destroy();
      }
    );
  });
});

describe("[6.10] Rule editor view — preview refresh on Tab indent and text trigger edit", () => {
  it("refreshes preview when editing text rule trigger", () => {
    const fakeWin = createFakeWindow();
    const root = createFakeEl("div", fakeWin);
    const rule: TextInputRule = {
      id: "t-1",
      name: "Alpha",
      group: "Greek",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: ";a",
      replacement: "\\alpha",
    };

    const dispose = withFakeGlobals({ window: fakeWin }, () =>
      renderRuleEditorView(root as unknown as HTMLElement, {
        rule,
        dialect: "latex",
        parseAmbiguousBars: true,
        isNew: false,
        onSave: async () => {},
        onCancel: () => {},
      })
    );

    const previewRaw = root.findAll((el) => el.hasClass("struct-latex-modal-preview-raw"))[0];
    const inputs = root.findAll((el) => el.tag === "input");
    const triggerInput = inputs.find((el) => el.value === ";a");
    assert.ok(previewRaw && triggerInput);

    // Clear preview text, edit trigger, confirm preview re-renders
    previewRaw.textContent = "";
    triggerInput.value = ";alpha";
    triggerInput._onSettingChange?.(";alpha");
    assert.ok(previewRaw.textContent.includes("\\alpha"));

    dispose();
  });

  it("refreshes preview immediately when Tab indents inside JS rule editor", () => {
    const fakeWin = createFakeWindow();
    const root = createFakeEl("div", fakeWin);
    const rule: JsInputRule = {
      id: "j-1",
      name: "Sample JS",
      group: "JS",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "abc",
      code: 'return { replaceLength: 3, insert: "ok" };',
    };

    const dispose = withFakeGlobals({ window: fakeWin }, () =>
      renderRuleEditorView(root as unknown as HTMLElement, {
        rule,
        dialect: "latex",
        parseAmbiguousBars: true,
        isNew: false,
        onSave: async () => {},
        onCancel: () => {},
      })
    );

    const previewRaw = root.findAll((el) => el.hasClass("struct-latex-modal-preview-raw"))[0];
    const editor = root.findAll((el) => el.hasClass("struct-latex-js-editor"))[0];
    assert.ok(previewRaw && editor);

    // Place caret inside the returned string literal so inserting "  " changes the preview output
    const idx = editor.value.indexOf("ok");
    editor.selectionStart = idx;
    editor.selectionEnd = idx;
    let prevented = false;
    editor.dispatch("keydown", {
      key: "Tab",
      preventDefault: () => {
        prevented = true;
      },
    });

    assert.equal(prevented, true);
    assert.equal(editor.selectionStart, idx + 2);
    assert.equal(editor.selectionEnd, idx + 2);
    assert.ok(editor.value.includes('"  ok"'));
    assert.ok(previewRaw.textContent.includes("  ok"));

    dispose();
  });
});

describe("[6.11] ActionModalBase — unified async submit protection & error surfacing", () => {
  it("guards re-entry, disables button while awaiting, surfaces errors, and recovers on retry", async () => {
    const fakeWin = createFakeWindow();
    const button = createFakeEl("button", fakeWin);
    const errEl = createFakeEl("div", fakeWin, { cls: "struct-latex-modal-error struct-latex-hidden" });

    let resolveAction: (() => void) | null = null;
    let rejectAction: ((err: Error) => void) | null = null;
    let attempts = 0;
    let successes = 0;

    const run = createAsyncActionRunner({
      button,
      errEl,
      action: () => {
        attempts++;
        return new Promise<void>((res, rej) => {
          resolveAction = res;
          rejectAction = rej;
        });
      },
      onSuccess: () => {
        successes++;
      },
    });

    // Trigger twice concurrently -> only 1 call executes, button stays disabled
    const p1 = run();
    const p2 = run();
    assert.equal(attempts, 1);
    assert.equal(button.disabled, true);

    rejectAction!(new Error("write failed"));
    await Promise.all([p1, p2]);

    assert.equal(button.disabled, false);
    assert.equal(successes, 0);
    assert.equal(errEl.hasClass("struct-latex-hidden"), false);
    assert.equal(errEl.textContent, "write failed");

    // Retry succeeds: hides error banner, invokes onSuccess, re-enables button
    const p3 = run();
    assert.equal(attempts, 2);
    assert.equal(errEl.hasClass("struct-latex-hidden"), true);
    assert.equal(button.disabled, true);
    resolveAction!();
    await p3;

    assert.equal(button.disabled, false);
    assert.equal(successes, 1);
  });

  it("wires ConfirmResetModal and JsonImportModal through the shared protected action handler", async () => {
    const fakeWin = createFakeWindow();
    const notices: string[] = [];
    let currentContent: FakeDomElement | null = null;

    await withFakeGlobals(
      {
        window: fakeWin,
        __STRUCT_LATEX_ON_NOTICE__: (msg) => notices.push(msg),
        __STRUCT_LATEX_CREATE_MODAL_ELS__: () => {
          const modalEl = createFakeEl("div", fakeWin);
          const titleEl = createFakeEl("div", fakeWin);
          const contentEl = createFakeEl("div", fakeWin);
          currentContent = contentEl;
          return { modalEl, titleEl, contentEl };
        },
      },
      async () => {
        // ConfirmResetModal catches async error, displays it in errEl, prevents re-entry, then succeeds
        let failOnce = true;
        let resetCalls = 0;
        let releaseSecond: (() => void) | null = null;

        openConfirmResetModal(
          {} as App,
          "Reset",
          "Confirm?",
          "Reset Now",
          "Reset Done",
          async () => {
            resetCalls++;
            if (failOnce) {
              failOnce = false;
              throw new Error("disk locked");
            }
            await new Promise<void>((res) => {
              releaseSecond = res;
            });
          }
        );

        const content = currentContent!;
        const errEl = content.findAll((el) => el.hasClass("struct-latex-modal-error"))[0];
        const confirmBtn = content.findAll((el) => el.hasClass("mod-warning"))[0];
        assert.ok(errEl && confirmBtn);

        confirmBtn.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(resetCalls, 1);
        assert.equal(errEl.hasClass("struct-latex-hidden"), false);
        assert.equal(errEl.textContent, "disk locked");
        assert.equal(confirmBtn.disabled, false);
        assert.deepEqual(notices, []);

        // Double click while second attempt is in flight -> ignored while busy
        confirmBtn.dispatch("click");
        confirmBtn.dispatch("click");
        assert.equal(resetCalls, 2);
        assert.equal(confirmBtn.disabled, true);
        releaseSecond!();
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(confirmBtn.disabled, false);
        assert.deepEqual(notices, ["Reset Done"]);

        // JsonImportModal shares the exact same protection
        let importCalls = 0;
        openImportJsonModal({} as App, "Import", "{}", async () => {
          importCalls++;
          throw new Error("bad json");
        });
        const importContent = currentContent!;
        const importErr = importContent.findAll((el) => el.hasClass("struct-latex-modal-error"))[0];
        const importBtn = importContent.findAll((el) => el.hasClass("mod-cta"))[0];
        importBtn.dispatch("click");
        await new Promise((r) => setTimeout(r, 0));
        assert.equal(importCalls, 1);
        assert.equal(importErr.hasClass("struct-latex-hidden"), false);
        assert.equal(importErr.textContent, "bad json");
      }
    );
  });
});

describe("[6.12] scripts/run-tests.mjs — relative bundle paths & isolated run directories", () => {
  it("preserves subdirectory paths for same-basename tests and generates unique run dirs", () => {
    const script = [
      'import assert from "node:assert/strict";',
      'import { createIsolatedRunDir, resolveTestBundlePath } from "./scripts/run-tests.mjs";',
      'const runDir = createIsolatedRunDir(".tmp", 4242, 1700000000000);',
      'const runDir2 = createIsolatedRunDir(".tmp", 4242, 1700000000000);',
      'assert.notEqual(runDir, runDir2);',
      'assert.ok(runDir.includes("run-4242-1700000000000-"));',
      'const outA = resolveTestBundlePath("tests/input/keybindUtils.test.ts", runDir);',
      'const outB = resolveTestBundlePath("tests/settings/keybindUtils.test.ts", runDir);',
      'const outNested = resolveTestBundlePath("tests/a/b/keybindUtils.test.ts", runDir);',
      'assert.notEqual(outA, outB);',
      'assert.notEqual(outA, outNested);',
      'assert.ok(outA.replace(/\\\\/g, "/").endsWith("/input/keybindUtils.test.mjs"));',
      'assert.ok(outB.replace(/\\\\/g, "/").endsWith("/settings/keybindUtils.test.mjs"));',
      'assert.ok(outNested.replace(/\\\\/g, "/").endsWith("/a/b/keybindUtils.test.mjs"));',
      'assert.throws(() => resolveTestBundlePath("src/outside.test.ts", runDir), /must reside inside/);',
    ].join("\n");

    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
  });
});

describe("[PLAN 120] Special Settings Hub — Normalization & Canonical Parsing + Bracket Behavior & Appearance", () => {
  interface CapturedSetting {
    name: string;
    disabled: boolean;
    settingEl: FakeDomElement;
    dropdown?: {
      value: string;
      options: string[];
      onChange?: (val: string) => Promise<void> | void;
    };
    toggle?: {
      value: boolean;
      disabled: boolean;
      onChange?: (val: boolean) => Promise<void> | void;
    };
  }

  function createSettingRecorder() {
    const records: CapturedSetting[] = [];
    const factory = (containerEl: FakeDomElement) => {
      const settingEl = containerEl.createDiv({ cls: "setting-item" });
      const controlEl = settingEl.createDiv({ cls: "setting-item-control" });
      const rec: CapturedSetting = { name: "", disabled: false, settingEl };
      records.push(rec);
      const stub = {
        settingEl,
        controlEl,
        setName(name: string) {
          rec.name = name;
          return stub;
        },
        setDesc() {
          return stub;
        },
        setClass() {
          return stub;
        },
        setDisabled(d: boolean) {
          rec.disabled = d;
          return stub;
        },
        addDropdown(cb: (dd: unknown) => void) {
          const ddState: NonNullable<CapturedSetting["dropdown"]> = {
            value: "",
            options: [],
            onChange: undefined,
          };
          rec.dropdown = ddState;
          const dd = {
            addOption(key: string) {
              ddState.options.push(key);
              return dd;
            },
            setValue(v: string) {
              ddState.value = v;
              return dd;
            },
            onChange(fn: (v: string) => Promise<void> | void) {
              ddState.onChange = fn;
              return dd;
            },
          };
          cb(dd);
          return stub;
        },
        addToggle(cb: (tg: unknown) => void) {
          const tgState: NonNullable<CapturedSetting["toggle"]> = {
            value: false,
            disabled: false,
            onChange: undefined,
          };
          rec.toggle = tgState;
          const tg = {
            setValue(v: boolean) {
              tgState.value = v;
              return tg;
            },
            setDisabled(d: boolean) {
              tgState.disabled = d;
              return tg;
            },
            onChange(fn: (v: boolean) => Promise<void> | void) {
              tgState.onChange = fn;
              return tg;
            },
          };
          cb(tg);
          return stub;
        },
      };
      return stub;
    };
    return { records, factory };
  }

  function createSettingsHost(overrides: Partial<PluginSettings> = {}) {
    let saves = 0;
    const refreshCalls: Array<readonly EditorRefreshScope[] | undefined> = [];
    const settings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS, ...overrides };
    const host: GeneralSettingsHost = {
      app: {} as App,
      settings,
      async saveSettings() {
        saves++;
      },
      syncLocale() {},
      onSpecialSettingsChanged(scopes) {
        refreshCalls.push(scopes);
      },
    };
    return {
      host,
      getSaves: () => saves,
      refreshCalls,
    };
  }

  it("renders Special Settings as a pure 4-row navigation hub routing to all 4 sub-pages", () => {
    setLocale("zh");
    const fakeWin = createFakeWindow();
    const root = createFakeEl("div", fakeWin);
    const { host } = createSettingsHost({
      mathNormalizationScope: "off",
      parseAmbiguousBars: true,
      autoSizeParens: "both",
      rainbowBracketsEnabled: true,
    });
    const opened: SpecialSubPage[] = [];

    renderSpecialSettingsPage(root as unknown as HTMLElement, host, (detail) => opened.push(detail));

    const cards = root.findAll((el) => el.hasClass("struct-latex-card"));
    const rows = root.findAll((el) => el.hasClass("struct-latex-nav-row"));
    const directSettings = root.findAll((el) => el.hasClass("setting-item"));
    const rainbowConfig = root.findAll((el) => el.hasClass("struct-latex-rainbow-config"));

    assert.equal(cards.length, 1);
    assert.equal(rows.length, 4);
    assert.equal(directSettings.length, 0);
    assert.equal(rainbowConfig.length, 0);

    const titles = rows.map(
      (r) => r.findAll((el) => el.hasClass("struct-latex-nav-title"))[0]?.textContent
    );
    assert.deepEqual(titles, [
      "行内公式实时渲染弹窗",
      "源码预览光标与选区",
      "规范化与规范解析",
      "括号行为与外观",
    ]);

    const normSummary = rows[2].findAll((el) => el.hasClass("struct-latex-nav-summary"))[0];
    const normDot = rows[2].findAll((el) => el.hasClass("struct-latex-status-dot"))[0];
    assert.equal(normSummary.textContent, "仅双竖线解析");
    assert.equal(normDot.hasClass("is-on"), true);

    const bracketSummary = rows[3].findAll((el) => el.hasClass("struct-latex-nav-summary"))[0];
    const bracketDot = rows[3].findAll((el) => el.hasClass("struct-latex-status-dot"))[0];
    assert.equal(bracketSummary.textContent, "自动伸缩 · 彩虹");
    assert.equal(bracketDot.hasClass("is-on"), true);

    for (const row of rows) row.dispatch("click");
    assert.deepEqual(opened, [
      "inlineMathPreview",
      "sourcePreviewCursor",
      "normalization",
      "brackets",
    ]);
  });

  it("keeps Ambiguous Bar Pairing visible and active in Normalization & Canonical Parsing even when auto-normalization is off", async () => {
    setLocale("zh");
    const fakeWin = createFakeWindow();
    const root = createFakeEl("div", fakeWin);
    const { host, getSaves, refreshCalls } = createSettingsHost({
      mathNormalizationScope: "visual",
      parseAmbiguousBars: true,
    });
    const { records, factory } = createSettingRecorder();

    await withFakeGlobals(
      { window: fakeWin, __STRUCT_LATEX_CREATE_SETTING__: factory },
      async () => {
        renderMathNormalizationPage(root as unknown as HTMLElement, host);

        const labels = root
          .findAll((el) => el.hasClass("struct-latex-section-label"))
          .map((el) => el.textContent);
        assert.deepEqual(labels, ["自动规范化", "规范化条目", "规范解析"]);

        const scopeRec = records.find((r) => r.name === "进入公式时自动规范化");
        const barsRec = records.find((r) => r.name === "双竖线括号解析");
        assert.ok(scopeRec?.dropdown && barsRec?.toggle);
        assert.equal(barsRec.toggle.value, true);

        // Turning auto-normalization off hides the 3 normalization rules but keeps canonical parsing visible
        await scopeRec.dropdown.onChange?.("off");
        assert.equal(host.settings.mathNormalizationScope, "off");

        const rulesCardWrap = root.children.find(
          (el) => el.tag === "div" && !el.hasClass("struct-latex-card") && !el.hasClass("struct-latex-section-label")
        );
        assert.ok(rulesCardWrap);
        assert.equal(rulesCardWrap.hasClass("struct-latex-hidden"), true);
        assert.equal(barsRec.settingEl.parentElement?.hasClass("struct-latex-hidden"), false);

        // Toggling parseAmbiguousBars persists and dispatches all 5 refresh scopes
        await barsRec.toggle.onChange?.(false);
        assert.equal(host.settings.parseAmbiguousBars, false);
        assert.equal(getSaves(), 2);
        assert.deepEqual(refreshCalls, [
          ["oddBars", "rainbowBrackets", "visualMath", "inlineMathPreview", "blockMathPreview"],
        ]);
      }
    );
  });

  it("renders Bracket Behavior & Appearance with auto-size dropdown and rainbow brackets section", async () => {
    setLocale("zh");
    const fakeWin = createFakeWindow();
    const root = createFakeEl("div", fakeWin);
    const { host, getSaves, refreshCalls } = createSettingsHost({
      autoSizeParens: "both",
      rainbowBracketsEnabled: true,
    });
    const { records, factory } = createSettingRecorder();

    await withFakeGlobals(
      { window: fakeWin, __STRUCT_LATEX_CREATE_SETTING__: factory },
      async () => {
        renderBracketSettingsPage(root as unknown as HTMLElement, host);

        const labels = root
          .findAll((el) => el.hasClass("struct-latex-section-label"))
          .map((el) => el.textContent);
        assert.deepEqual(labels, ["括号行为", "彩虹括号"]);

        const autoSizeRec = records.find((r) => r.name === "括号自动伸缩");
        const rainbowRec = records.find((r) => r.name === "启用彩虹括号");
        assert.ok(autoSizeRec?.dropdown && rainbowRec?.toggle);
        assert.deepEqual(autoSizeRec.dropdown.options, ["both", "shrink", "expand", "off"]);

        const configWrap = root.findAll((el) => el.hasClass("struct-latex-rainbow-config"))[0];
        assert.ok(configWrap);
        assert.equal(configWrap.hasClass("struct-latex-hidden"), false);

        await autoSizeRec.dropdown.onChange?.("shrink");
        assert.equal(host.settings.autoSizeParens, "shrink");

        await rainbowRec.toggle.onChange?.(false);
        assert.equal(host.settings.rainbowBracketsEnabled, false);
        assert.equal(configWrap.hasClass("struct-latex-hidden"), true);
        assert.equal(getSaves(), 2);
        assert.deepEqual(refreshCalls, [["rainbowBrackets"]]);
      }
    );
  });
});
