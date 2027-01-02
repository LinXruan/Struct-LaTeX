import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { EditorView } from "@codemirror/view";
import {
  VISUAL_NATIVE_HIDDEN_CLASS,
  VisualNativeBlockSuppressor,
} from "../../src/editor/visual/visualNativeBlockSuppressor";

interface FakeDomEl {
  parentElement: FakeDomEl | null;
  children: FakeDomEl[];
  isConnected: boolean;
  readonly classSet: Set<string>;
  readonly classList: {
    contains: (cls: string) => boolean;
    add: (cls: string) => void;
    remove: (cls: string) => void;
  };
  readonly nextElementSibling: FakeDomEl | null;
  readonly previousElementSibling: FakeDomEl | null;
  appendChild: (child: FakeDomEl) => FakeDomEl;
  removeChild: (child: FakeDomEl) => void;
  matches: (selector: string) => boolean;
  closest: (selector: string) => FakeDomEl | null;
  querySelector: (selector: string) => FakeDomEl | null;
}

function matchesSelectorList(el: FakeDomEl, selector: string): boolean {
  return selector.split(",").some((raw) => {
    const part = raw.trim();
    if (!part) return false;
    const classes = part
      .split(".")
      .map((s) => s.trim())
      .filter(Boolean);
    return classes.length > 0 && classes.every((c) => el.classSet.has(c));
  });
}

function createFakeEl(classes: string[] = []): FakeDomEl {
  const classSet = new Set(classes);
  const el: FakeDomEl = {
    parentElement: null,
    children: [],
    isConnected: true,
    classSet,
    classList: {
      contains: (cls: string) => classSet.has(cls),
      add: (cls: string) => {
        classSet.add(cls);
      },
      remove: (cls: string) => {
        classSet.delete(cls);
      },
    },
    get nextElementSibling(): FakeDomEl | null {
      if (!el.parentElement) return null;
      const idx = el.parentElement.children.indexOf(el);
      return idx >= 0 ? el.parentElement.children[idx + 1] ?? null : null;
    },
    get previousElementSibling(): FakeDomEl | null {
      if (!el.parentElement) return null;
      const idx = el.parentElement.children.indexOf(el);
      return idx > 0 ? el.parentElement.children[idx - 1] ?? null : null;
    },
    appendChild: (child: FakeDomEl) => {
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = el;
      child.isConnected = el.isConnected;
      el.children.push(child);
      return child;
    },
    removeChild: (child: FakeDomEl) => {
      const idx = el.children.indexOf(child);
      if (idx >= 0) {
        el.children.splice(idx, 1);
        child.parentElement = null;
        child.isConnected = false;
      }
    },
    matches: (selector: string) => matchesSelectorList(el, selector),
    closest: (selector: string) => {
      let cur: FakeDomEl | null = el;
      while (cur) {
        if (matchesSelectorList(cur, selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector: (selector: string) => {
      const queue = [...el.children];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (matchesSelectorList(cur, selector)) return cur;
        queue.push(...cur.children);
      }
      return null;
    },
  };
  return el;
}

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  observed = false;
  disconnected = false;
  lastOptions: MutationObserverInit | undefined;

  constructor(private readonly callback: (records: MutationRecord[]) => void) {
    FakeMutationObserver.instances.push(this);
  }

  observe(_target: Node, options?: MutationObserverInit): void {
    this.observed = true;
    this.disconnected = false;
    this.lastOptions = options;
  }

  disconnect(): void {
    this.observed = false;
    this.disconnected = true;
  }

  emit(records: Array<{ target: FakeDomEl; addedNodes?: FakeDomEl[]; removedNodes?: FakeDomEl[] }>): void {
    this.callback(
      records.map(
        (r) =>
          ({
            target: r.target,
            addedNodes: r.addedNodes ?? [],
            removedNodes: r.removedNodes ?? [],
          }) as unknown as MutationRecord
      )
    );
  }
}

function makeView(contentDOM: FakeDomEl): EditorView {
  return { contentDOM } as unknown as EditorView;
}

describe("PLAN 123 — VisualNativeBlockSuppressor", () => {
  it("hides wrapped and direct native math siblings for visual and passive blocks", () => {
    const content = createFakeEl(["cm-content"]);
    const visualBlock = content.appendChild(createFakeEl(["sl-visual-math", "sl-visual-block"]));
    const wrappedEmbed = content.appendChild(createFakeEl(["cm-embed-block"]));
    wrappedEmbed.appendChild(createFakeEl(["math-block"]));

    const passiveBlock = content.appendChild(createFakeEl(["sl-passive-math", "sl-passive-block"]));
    const wrappedCode = content.appendChild(createFakeEl(["cm-preview-code-block"]));
    wrappedCode.appendChild(createFakeEl(["math-block"]));

    const visualBlock2 = content.appendChild(createFakeEl(["sl-visual-math", "sl-visual-block"]));
    const directMath = content.appendChild(createFakeEl(["math-block"]));

    const passiveBlock2 = content.appendChild(createFakeEl(["sl-passive-math", "sl-passive-block"]));
    const cmMath = content.appendChild(createFakeEl(["cm-embed-block", "cm-math"]));

    // Non-adjacent math block must stay untouched
    content.appendChild(createFakeEl(["cm-line"]));
    const unrelatedMath = content.appendChild(createFakeEl(["cm-embed-block"]));
    unrelatedMath.appendChild(createFakeEl(["math-block"]));

    const suppressor = new VisualNativeBlockSuppressor(makeView(content));
    suppressor.sync(true);

    assert.ok(visualBlock && passiveBlock && visualBlock2 && passiveBlock2);
    assert.equal(wrappedEmbed.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), true);
    assert.equal(wrappedCode.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), true);
    assert.equal(directMath.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), true);
    assert.equal(cmMath.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), true);
    assert.equal(unrelatedMath.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);

    suppressor.sync(false);
    assert.equal(wrappedEmbed.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);
    assert.equal(wrappedCode.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);
    assert.equal(directMath.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);
    assert.equal(cmMath.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);
  });

  it("never hides tables, callouts, embeds, nested non-math wrappers, or plain code blocks", () => {
    const content = createFakeEl(["cm-content"]);

    const cases: FakeDomEl[] = [
      (() => {
        const el = createFakeEl(["cm-embed-block", "cm-table-widget"]);
        el.appendChild(createFakeEl(["math-block"]));
        return el;
      })(),
      (() => {
        const el = createFakeEl(["cm-embed-block", "cm-callout"]);
        el.appendChild(createFakeEl(["math-block"]));
        return el;
      })(),
      (() => {
        const el = createFakeEl(["cm-embed-block", "markdown-embed"]);
        el.appendChild(createFakeEl(["math-block"]));
        return el;
      })(),
      (() => {
        const el = createFakeEl(["cm-embed-block", "internal-embed"]);
        el.appendChild(createFakeEl(["math-block"]));
        return el;
      })(),
      (() => {
        const el = createFakeEl(["cm-embed-block", "cm-html-embed"]);
        el.appendChild(createFakeEl(["math-block"]));
        return el;
      })(),
      (() => {
        const el = createFakeEl(["cm-embed-block"]);
        el.appendChild(createFakeEl(["callout"]));
        el.appendChild(createFakeEl(["math-block"]));
        return el;
      })(),
      createFakeEl(["cm-preview-code-block"]),
    ];

    for (const candidate of cases) {
      content.appendChild(createFakeEl(["sl-visual-math", "sl-visual-block"]));
      content.appendChild(candidate);
    }

    const suppressor = new VisualNativeBlockSuppressor(makeView(content));
    suppressor.sync(true);

    for (const candidate of cases) {
      assert.equal(candidate.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);
    }
    suppressor.destroy();
  });

  it("reacts to lazy child/nested mutations, ignores visual-internal updates, and cleans up on destroy", () => {
    FakeMutationObserver.instances = [];
    const origObserver = globalThis.MutationObserver;
    (globalThis as { MutationObserver?: unknown }).MutationObserver = FakeMutationObserver;

    try {
      const content = createFakeEl(["cm-content"]);
      const visualBlock = content.appendChild(createFakeEl(["sl-visual-math", "sl-visual-block"]));
      const lazyEmbed = content.appendChild(createFakeEl(["cm-embed-block"]));
      const line = content.appendChild(createFakeEl(["cm-line"]));

      const suppressor = new VisualNativeBlockSuppressor(makeView(content));
      suppressor.sync(true);

      const obs = FakeMutationObserver.instances[0];
      assert.ok(obs);
      assert.equal(obs.observed, true);
      assert.equal(lazyEmbed.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);

      // 1. Lazy `.math-block` populated inside adjacent `.cm-embed-block` hides the wrapper
      const innerMath = lazyEmbed.appendChild(createFakeEl(["math-block"]));
      obs.emit([{ target: lazyEmbed, addedNodes: [innerMath] }]);
      assert.equal(lazyEmbed.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), true);

      // 2. Unrelated `.cm-line` mutation and visual-internal mutation stay harmless
      const caret = visualBlock.appendChild(createFakeEl(["sl-visual-caret"]));
      const textNode = line.appendChild(createFakeEl(["cm-widgetBuffer"]));
      obs.emit([
        { target: visualBlock, addedNodes: [caret] },
        { target: line, addedNodes: [textNode] },
      ]);
      assert.equal(lazyEmbed.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), true);

      // 3. Lazy nested `.cm-table-widget` inside suppressed wrapper restores visibility
      const nestedTable = lazyEmbed.appendChild(createFakeEl(["cm-table-widget"]));
      obs.emit([{ target: lazyEmbed, addedNodes: [nestedTable] }]);
      assert.equal(lazyEmbed.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);

      // 4. Direct child replacement hides new wrapper, and destroy clears class + disconnects
      lazyEmbed.removeChild(nestedTable);
      content.removeChild(lazyEmbed);
      const replacement = content.appendChild(createFakeEl(["cm-embed-block"]));
      replacement.appendChild(createFakeEl(["math-block"]));
      // Put right after visualBlock
      content.removeChild(replacement);
      content.children.splice(1, 0, replacement);
      replacement.parentElement = content;
      replacement.isConnected = true;
      obs.emit([{ target: content, addedNodes: [replacement] }]);
      assert.equal(replacement.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), true);

      suppressor.destroy();
      assert.equal(obs.disconnected, true);
      assert.equal(replacement.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS), false);
    } finally {
      (globalThis as { MutationObserver?: unknown }).MutationObserver = origObserver;
    }
  });

  it("keeps styles.css free of :has() selectors", () => {
    const css = readFileSync(join(process.cwd(), "styles.css"), "utf8");
    assert.equal(/:has\s*\(/.test(css), false);
    assert.match(css, /\.sl-visual-native-hidden\.sl-visual-native-hidden/);
  });
});
