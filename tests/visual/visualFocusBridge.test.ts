import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FocusContainerLike,
  handoffVisualFocusOnDestroy,
  isVisualProxyFocusedInEditor,
  ObsidianEditorLike,
  VISUAL_PROXY_CLASS,
  VisualEditorFocusBridge,
  VisualTeardownFocusView,
} from "../../src/editor/visual/visualEditorFocusBridge";
import { VisualProxyAdapter } from "../../src/editor/visual/visualProxyAdapter";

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
    assert.equal(bridge.attachToEditor(editorB), true);

    assert.equal(editorA.hasFocus(), true);
    assert.equal(editorB.hasFocus(), false);

    docState.focused = false;
    assert.equal(editorA.hasFocus(), false);

    docState.focused = true;
    docState.active = null;
    editorB.cmFocused = true;
    assert.equal(editorA.hasFocus(), false);
    assert.equal(editorB.hasFocus(), true);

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

  it("transfers focus synchronously to view.contentDOM before widget DOM detachment on block delete", async () => {
    const body = { tagName: "BODY" };
    const proxy = { tagName: "TEXTAREA" };
    const doc = { activeElement: proxy as unknown, body };
    const events: string[] = [];
    let wantsFocus = true;
    let visualActive = false;
    let viewDestroyed = false;

    const contentDOM = {
      ownerDocument: doc,
      focus: (opts?: FocusOptions) => {
        events.push(`contentDOM.focus(${opts?.preventScroll ? "preventScroll" : ""})`);
        doc.activeElement = contentDOM;
      },
    };
    const view: VisualTeardownFocusView = {
      dom: { isConnected: true, ownerDocument: doc },
      contentDOM,
      state: { readOnly: false },
      get hasFocus() {
        return doc.activeElement === contentDOM;
      },
      focus: () => {
        events.push("view.focus()");
        doc.activeElement = contentDOM;
      },
    };

    // 1. Exiting visual mode (e.g. deleted `$$$$`): focuses contentDOM synchronously before detach
    handoffVisualFocusOnDestroy({
      view,
      proxyWasFocused: true,
      wantsFocus,
      isViewDestroyed: () => viewDestroyed,
      isVisualActive: () => visualActive,
      clearWantsFocus: () => {
        wantsFocus = false;
        events.push("clearWantsFocus");
      },
    });
    assert.equal(wantsFocus, false);
    assert.equal(doc.activeElement, contentDOM);
    assert.deepEqual(events, ["clearWantsFocus", "contentDOM.focus(preventScroll)"]);
    await Promise.resolve();
    // Microtask does not redundantly call view.focus() once contentDOM already holds focus
    assert.deepEqual(events, ["clearWantsFocus", "contentDOM.focus(preventScroll)"]);

    // 2. Widget rebuilt while still in visual mode: parks focus on contentDOM without clearing wantsFocus
    events.length = 0;
    wantsFocus = true;
    visualActive = true;
    doc.activeElement = proxy;
    handoffVisualFocusOnDestroy({
      view,
      proxyWasFocused: true,
      wantsFocus,
      isViewDestroyed: () => viewDestroyed,
      isVisualActive: () => visualActive,
      clearWantsFocus: () => {
        wantsFocus = false;
      },
    });
    assert.equal(wantsFocus, true);
    assert.equal(doc.activeElement, contentDOM);
    assert.deepEqual(events, ["contentDOM.focus(preventScroll)"]);

    // 3. EditorView being destroyed (tab close): never steals focus
    events.length = 0;
    viewDestroyed = true;
    doc.activeElement = proxy;
    handoffVisualFocusOnDestroy({
      view,
      proxyWasFocused: true,
      wantsFocus: true,
      isViewDestroyed: () => viewDestroyed,
      isVisualActive: () => false,
      clearWantsFocus: () => {
        events.push("clearWantsFocus");
      },
    });
    assert.deepEqual(events, []);
  });

  it("ignores late blur events after VisualProxyAdapter.destroy() so teardown cannot wipe wantsFocus", () => {
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const mockTextarea = {
      className: "",
      rows: 1,
      value: "",
      isConnected: true,
      style: { setProperty: () => undefined },
      ownerDocument: { activeElement: null as unknown },
      setAttribute: () => undefined,
      setSelectionRange: () => undefined,
      focus: () => undefined,
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };
    const doc = { createElement: () => mockTextarea } as unknown as Document;
    const g = globalThis as unknown as Record<string, unknown>;
    const prevCreateEl = g.createEl;
    g.createEl = () => mockTextarea;

    let wantsFocus = true;
    let blurCallbacks = 0;
    try {
      const adapter = new VisualProxyAdapter(doc, {
        getView: () => ({ contentDOM: {} }) as never,
        getActiveContext: () => ({}) as never,
        getBridgeConfig: () => ({}) as never,
        getGeometry: () => null,
        isOwnedFocusTarget: () => false,
        ensureFocusBridge: () => undefined,
        setWantsFocus: (wants) => {
          wantsFocus = wants;
        },
        onFocusChanged: () => {
          blurCallbacks++;
        },
        hideTransientUi: () => undefined,
        returnFocusToEditor: () => undefined,
      });

      adapter.destroy();
      for (const fn of listeners.get("blur") ?? []) {
        fn({ relatedTarget: null });
      }
      assert.equal(wantsFocus, true);
      assert.equal(blurCallbacks, 0);
    } finally {
      g.createEl = prevCreateEl;
    }
  });
});
