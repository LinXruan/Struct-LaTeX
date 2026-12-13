import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attachTouchGesture } from "../../src/editor/visual/touchGesture";
import { VisualActionPill } from "../../src/editor/visual/visualActionPill";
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

  it("supports long-press into live slide selection, cancels on >8px scroll, and removes 350ms tap dead zone", async () => {
    type Listener = (ev: unknown) => void;
    const makeEmitter = () => {
      const map = new Map<string, Listener[]>();
      return {
        addEventListener: (type: string, fn: Listener) => {
          const list = map.get(type) ?? [];
          list.push(fn);
          map.set(type, list);
        },
        removeEventListener: (type: string, fn: Listener) => {
          const list = map.get(type);
          if (!list) return;
          const idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        },
        emit: (type: string, ev: unknown) => {
          for (const fn of [...(map.get(type) ?? [])]) fn(ev);
        },
      };
    };

    const win = {
      ...makeEmitter(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    const rootEmitter = makeEmitter();
    const root = {
      ...rootEmitter,
      ownerDocument: { defaultView: win },
    };

    const events: string[] = [];
    const gesture = attachTouchGesture({
      root: root as unknown as HTMLElement,
      isIgnoredTarget: () => false,
      onTouchActivity: () => undefined,
      onTap: (x, y) => events.push(`tap:${x},${y}`),
      onDoubleTap: (x, y) => {
        events.push(`dbl:${x},${y}`);
        return true;
      },
      onLongPressStart: (x, y) => {
        events.push(`lp-start:${x},${y}`);
        return true;
      },
      onLongPressMove: (x, y) => events.push(`lp-move:${x},${y}`),
      onLongPressEnd: () => events.push("lp-end"),
      longPressMs: 30,
      moveCancelPx: 8,
    });

    // 1. Long-press triggers live slide selection, locks scroll via preventDefault, and ends on touchend
    rootEmitter.emit("touchstart", { touches: [{ clientX: 50, clientY: 20 }], target: root });
    await new Promise((r) => setTimeout(r, 45));
    let prevented = false;
    win.emit("touchmove", {
      touches: [{ clientX: 20, clientY: 20 }],
      cancelable: true,
      preventDefault: () => {
        prevented = true;
      },
    });
    win.emit("touchend", {});
    rootEmitter.emit("touchend", {});
    assert.equal(prevented, true);
    assert.deepEqual(events, ["lp-start:50,20", "lp-move:20,20", "lp-end"]);

    // 2. Moving >8px before longPressMs cancels long-press without calling preventDefault
    events.length = 0;
    let scrollBlocked = false;
    rootEmitter.emit("touchstart", { touches: [{ clientX: 50, clientY: 20 }], target: root });
    rootEmitter.emit("touchmove", {
      touches: [{ clientX: 50, clientY: 35 }],
      cancelable: true,
      preventDefault: () => {
        scrollBlocked = true;
      },
    });
    await new Promise((r) => setTimeout(r, 45));
    rootEmitter.emit("touchend", {});
    assert.equal(scrollBlocked, false);
    assert.deepEqual(events, []);

    // 3. Releasing right before longPressMs still fires tap (no dead zone)
    rootEmitter.emit("touchstart", { touches: [{ clientX: 10, clientY: 10 }], target: root });
    await new Promise((r) => setTimeout(r, 15));
    rootEmitter.emit("touchend", {});
    assert.deepEqual(events, ["tap:10,10"]);

    gesture.destroy();
  });

  it("renders VisualActionPill items as minimalist <span role='button'> elements", () => {
    const createdTags: Array<{ tag: string; role?: string }> = [];
    const makeNode = (tag: string) => {
      const attrs = new Map<string, string>();
      const entry: { tag: string; role?: string } = { tag };
      createdTags.push(entry);
      const classes = new Set<string>();
      const node = {
        tagName: tag.toUpperCase(),
        className: "",
        textContent: "",
        isConnected: true,
        style: { transform: "" },
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, force?: boolean) => (force ? classes.add(c) : classes.delete(c)),
          contains: (c: string) => classes.has(c),
        },
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
          if (k === "role") entry.role = v;
        },
        appendChild: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        getBoundingClientRect: () => ({ width: 140, height: 32, left: 0, right: 140, top: 0, bottom: 32 }),
        contains: () => false,
        remove: () => undefined,
      };
      return node;
    };

    const win = {
      innerWidth: 390,
      innerHeight: 844,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const doc = {
      defaultView: win,
      body: makeNode("body"),
      createElement: (tag: string) => makeNode(tag),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };

    const pill = new VisualActionPill(
      doc as unknown as Document,
      makeNode("div") as unknown as HTMLElement,
      {
        onCut: () => undefined,
        onCopy: () => undefined,
        onPaste: () => undefined,
        onSelectAll: () => undefined,
      }
    );
    pill.show({ left: 40, right: 140, top: 100, bottom: 130 }, true);
    assert.equal(
      createdTags.some((t) => t.tag === "button"),
      false
    );
    assert.equal(
      createdTags.filter((t) => t.tag === "span" && t.role === "button").length,
      4
    );
    pill.destroy();
  });
});
