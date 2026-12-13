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
  classifyProxyBeforeInput,
  classifyProxyInput,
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

  it("initializes VisualSelectionOverlay safely with custom caret and selection handles", () => {
    const makeEl = () => {
      const classes = new Set<string>();
      const el = {
        className: "",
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
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        ownerDocument: null as unknown,
      };
      return el;
    };

    const doc = {
      defaultView: null,
      createElement: () => makeEl(),
    };
    const root = makeEl();
    root.ownerDocument = doc;

    let pillHiddenCount = 0;
    const overlay = new VisualSelectionOverlay(root as unknown as HTMLElement, {
      getView: () => {
        throw new Error("should not call getView in constructor");
      },
      getRegion: () => {
        throw new Error("should not call getRegion in constructor");
      },
      getStops: () => [],
      getSelectionRange: () => null,
      getParseAmbiguousBars: () => true,
      isMobile: () => true,
      ensureGeometry: () => null,
      focusProxy: () => undefined,
      markWantsFocus: () => undefined,
      openContextMenu: () => undefined,
      showActionPill: () => undefined,
      repositionActionPill: () => undefined,
      hideActionPill: () => {
        pillHiddenCount++;
      },
      isActionPillVisible: () => false,
    });

    assert.ok(overlay.caretHandleEl);
    assert.ok(overlay.startHandleEl);
    assert.ok(overlay.endHandleEl);

    overlay.revealTouchCaretHandle();
    assert.equal(root.classList.contains("is-caret-handle"), true);

    overlay.hideTransientUi();
    assert.equal(root.classList.contains("is-caret-handle"), false);
    assert.equal(pillHiddenCount, 1);

    overlay.destroy();
  });
});
