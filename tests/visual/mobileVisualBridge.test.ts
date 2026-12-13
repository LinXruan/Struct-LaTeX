import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FocusContainerLike,
  isVisualProxyFocusedInEditor,
  ObsidianEditorLike,
  VISUAL_PROXY_CLASS,
  VisualEditorFocusBridge,
} from "../../src/editor/visual/visualEditorFocusBridge";
import {
  buildProxyMirrorPlan,
  classifyProxyBeforeInput,
  classifyProxyInput,
  isProxySystemSelectAll,
  PROXY_SENTINEL,
} from "../../src/editor/visual/visualInputBridge";
import { VisualSelectionOverlay } from "../../src/editor/visual/visualSelectionOverlay";

interface MockNode {
  classList: { contains: (cls: string) => boolean };
}

function makeMockProxy(isProxy = true): MockNode {
  return {
    classList: {
      contains: (cls: string) => isProxy && cls === VISUAL_PROXY_CLASS,
    },
  };
}

function makeMockContainer(
  activeElement: unknown,
  docFocused: boolean,
  ownedNodes: readonly unknown[]
): FocusContainerLike {
  return {
    ownerDocument: {
      hasFocus: () => docFocused,
      activeElement,
    },
    contains: (node: unknown) => ownedNodes.includes(node),
  };
}

describe("VisualEditorFocusBridge — Obsidian Mobile Toolbar focus compatibility", () => {
  it("recognizes .sl-visual-proxy only when inside the container and document is focused", () => {
    const proxy = makeMockProxy(true);
    const otherProxy = makeMockProxy(true);
    const plainInput = makeMockProxy(false);

    assert.equal(
      isVisualProxyFocusedInEditor(makeMockContainer(proxy, true, [proxy])),
      true
    );
    assert.equal(
      isVisualProxyFocusedInEditor(makeMockContainer(proxy, false, [proxy])),
      false
    );
    assert.equal(
      isVisualProxyFocusedInEditor(makeMockContainer(otherProxy, true, [proxy])),
      false
    );
    assert.equal(
      isVisualProxyFocusedInEditor(makeMockContainer(plainInput, true, [plainInput])),
      false
    );
    assert.equal(isVisualProxyFocusedInEditor(null), false);
  });

  it("wraps Editor prototype hasFocus idempotently and restores cleanly on uninstall", () => {
    class MockObsidianEditor implements ObsidianEditorLike {
      cmFocused = false;
      cm: { dom: FocusContainerLike };
      containerEl: FocusContainerLike;
      editorComponent: { activeCM: { dom: FocusContainerLike } };

      constructor(dom: FocusContainerLike) {
        this.cm = { dom };
        this.containerEl = dom;
        this.editorComponent = { activeCM: { dom } };
      }

      hasFocus(): boolean {
        return this.cmFocused;
      }
    }

    const proxy = makeMockProxy(true);
    const otherProxy = makeMockProxy(true);
    const docState = { focused: true, active: proxy as unknown };

    const domA: FocusContainerLike = {
      ownerDocument: {
        hasFocus: () => docState.focused,
        get activeElement() {
          return docState.active;
        },
      },
      contains: (n) => n === proxy,
    };
    const domB: FocusContainerLike = {
      ownerDocument: domA.ownerDocument,
      contains: (n) => n === otherProxy,
    };

    const editorA = new MockObsidianEditor(domA);
    const editorB = new MockObsidianEditor(domB);
    const origProtoFn: unknown = Object.getOwnPropertyDescriptor(
      MockObsidianEditor.prototype,
      "hasFocus"
    )?.value;

    const bridge = new VisualEditorFocusBridge();
    assert.equal(bridge.attachToEditor(editorA), true);
    assert.equal(bridge.attachToEditor(editorB), true); // idempotent on same prototype

    // Proxy focused in editor A -> editor A reports focused, editor B does not
    assert.equal(editorA.hasFocus(), true);
    assert.equal(editorB.hasFocus(), false);

    // Document unfocused -> returns false even if activeElement remains proxy
    docState.focused = false;
    assert.equal(editorA.hasFocus(), false);

    // Native CM focus still returns true via original implementation
    docState.focused = true;
    docState.active = null;
    editorB.cmFocused = true;
    assert.equal(editorA.hasFocus(), false);
    assert.equal(editorB.hasFocus(), true);

    // Uninstall restores original prototype method
    docState.active = proxy;
    bridge.uninstall();
    assert.equal(
      Object.getOwnPropertyDescriptor(MockObsidianEditor.prototype, "hasFocus")?.value,
      origProtoFn
    );
    assert.equal(editorA.hasFocus(), false);
  });

  it("refuses to patch Object.prototype for plain object literals", () => {
    const bridge = new VisualEditorFocusBridge();
    assert.equal(bridge.attachToEditor({ hasFocus: () => false }), false);
    bridge.uninstall();
  });
});

describe("Proxy textarea mobile input classification & deduplication", () => {
  it("handles cancelable beforeinput once and suppresses duplicate ensuing input event", () => {
    const beforeDel = classifyProxyBeforeInput("deleteContentBackward", true, false);
    assert.deepEqual(beforeDel, {
      kind: "handle",
      action: "backspace",
      suppressInput: "backspace",
    });
    assert.deepEqual(classifyProxyInput("", "deleteContentBackward", false, "backspace"), {
      kind: "ignore",
    });
    assert.deepEqual(classifyProxyInput("", "", false, "backspace"), {
      kind: "ignore",
    });

    const beforeEnter = classifyProxyBeforeInput("insertLineBreak", true, false);
    assert.deepEqual(beforeEnter, {
      kind: "handle",
      action: "enter",
      suppressInput: "enter",
    });
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\n`, "insertLineBreak", false, "enter"), {
      kind: "ignore",
    });
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\n`, "", false, "enter"), {
      kind: "ignore",
    });
  });

  it("defers non-cancelable Android IME beforeinput to the ensuing input event", () => {
    assert.deepEqual(classifyProxyBeforeInput("deleteContentBackward", false, false), {
      kind: "none",
    });
    assert.deepEqual(classifyProxyInput("", "deleteContentBackward", false, null), {
      kind: "backspace",
    });

    assert.deepEqual(classifyProxyBeforeInput("insertParagraph", false, false), {
      kind: "none",
    });
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\n`, "insertParagraph", false, null), {
      kind: "enter",
    });
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}\r\n`, "", false, null), {
      kind: "enter",
    });
  });

  it("passes normal text through and ignores events during IME composition", () => {
    assert.deepEqual(classifyProxyInput(`${PROXY_SENTINEL}x`, "insertText", false, null), {
      kind: "text",
      text: "x",
    });
    assert.deepEqual(classifyProxyBeforeInput("deleteContentBackward", true, true), {
      kind: "none",
    });
    assert.deepEqual(classifyProxyInput("", "deleteContentBackward", true, null), {
      kind: "ignore",
    });
  });

  it("builds proxy mirror plans for OS native menu (caret, partial selection, full selection)", () => {
    const caretPlan = buildProxyMirrorPlan(null, false);
    assert.deepEqual(caretPlan, {
      value: PROXY_SENTINEL,
      selectionStart: 1,
      selectionEnd: 1,
      hasSelection: false,
      canDetectSelectAll: true,
    });
    assert.equal(isProxySystemSelectAll(caretPlan, 0, 1, 1), true);
    assert.equal(isProxySystemSelectAll(caretPlan, 1, 1, 1), false);

    const partialPlan = buildProxyMirrorPlan("a+b", false);
    assert.deepEqual(partialPlan, {
      value: `${PROXY_SENTINEL}a+b${PROXY_SENTINEL}`,
      selectionStart: 1,
      selectionEnd: 4,
      hasSelection: true,
      canDetectSelectAll: true,
    });
    assert.equal(isProxySystemSelectAll(partialPlan, 1, 4, 5), false);
    assert.equal(isProxySystemSelectAll(partialPlan, 0, 5, 5), true);

    const fullPlan = buildProxyMirrorPlan("a+b", true);
    assert.deepEqual(fullPlan, {
      value: "a+b",
      selectionStart: 0,
      selectionEnd: 3,
      hasSelection: true,
      canDetectSelectAll: false,
    });
    assert.equal(isProxySystemSelectAll(fullPlan, 0, 3, 3), false);
  });

  it("classifies Android soft-keyboard backspace and replacement over mirrored selection", () => {
    // Backspace deletes mirrored `a+b` leaving only sentinels `\u200B\u200B` with empty inputType
    assert.deepEqual(
      classifyProxyInput(`${PROXY_SENTINEL}${PROXY_SENTINEL}`, "", false, null, true),
      { kind: "backspace" }
    );
    // Deduplicated when beforeinput already handled backspace
    assert.deepEqual(
      classifyProxyInput(`${PROXY_SENTINEL}${PROXY_SENTINEL}`, "", false, "backspace", true),
      { kind: "ignore" }
    );
    // Typing `z` over mirrored selection replaces `a+b` leaving `\u200Bz\u200B`
    assert.deepEqual(
      classifyProxyInput(`${PROXY_SENTINEL}z${PROXY_SENTINEL}`, "insertText", false, null, true),
      { kind: "text", text: "z" }
    );
  });

  it("initializes VisualSelectionOverlay safely and suppresses programmatic select-all", () => {
    const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    const makeEl = () => {
      const classes = new Set<string>();
      const el = {
        className: "",
        value: "",
        selectionStart: 0,
        selectionEnd: 0,
        style: { setProperty: () => undefined, transform: "", width: "", height: "" },
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, force?: boolean) =>
            force ? classes.add(c) : classes.delete(c),
          contains: (c: string) => classes.has(c),
        },
        setAttribute: () => undefined,
        appendChild: () => undefined,
        replaceChildren: () => undefined,
        contains: () => false,
        setSelectionRange(s: number, e: number) {
          this.selectionStart = s;
          this.selectionEnd = e;
        },
        addEventListener(type: string, fn: (...args: unknown[]) => void) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        removeEventListener: () => undefined,
        ownerDocument: null as unknown,
      };
      return el;
    };

    const docListeners = new Map<string, Array<() => void>>();
    const proxy = makeEl();
    const doc = {
      activeElement: proxy,
      defaultView: null,
      createElement: () => makeEl(),
      addEventListener(type: string, fn: () => void) {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener: () => undefined,
    };
    const root = makeEl();
    root.ownerDocument = doc;
    proxy.ownerDocument = doc;

    let selectAllCount = 0;
    const overlay = new VisualSelectionOverlay(
      root as unknown as HTMLElement,
      proxy as unknown as HTMLTextAreaElement,
      {
        getView: () => {
          throw new Error("should not call getView in constructor");
        },
        getRegion: () => {
          throw new Error("should not call getRegion in constructor");
        },
        getStops: () => [],
        getSelectionRange: () => null,
        getParseAmbiguousBars: () => true,
        isMobile: () => false,
        ensureGeometry: () => null,
        isComposing: () => false,
        focusProxy: () => undefined,
        markWantsFocus: () => undefined,
        onSelectAll: () => {
          selectAllCount++;
        },
      }
    );

    overlay.resetProxyToSentinel();
    assert.equal(proxy.value, PROXY_SENTINEL);
    assert.equal(proxy.selectionStart, 1);
    assert.equal(proxy.selectionEnd, 1);

    // Programmatic focus suppressed -> does not trigger select-all even if range becomes [0, 1]
    overlay.runSuppressed(() => {
      proxy.setSelectionRange(0, 1);
      for (const fn of docListeners.get("selectionchange") ?? []) fn();
    });
    assert.equal(selectAllCount, 0);

    // Genuine OS "Select All" on proxy -> triggers onSelectAll
    proxy.setSelectionRange(0, 1);
    for (const fn of docListeners.get("selectionchange") ?? []) fn();
    assert.equal(selectAllCount, 1);

    overlay.destroy();
  });
});
