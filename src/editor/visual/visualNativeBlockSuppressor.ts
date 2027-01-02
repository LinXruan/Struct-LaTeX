import { EditorView } from "@codemirror/view";
import {
  isNativeLivePreviewCandidate,
  NESTED_NON_MATH_SELECTOR,
} from "../blockMathNativeSuppressor";

export const VISUAL_NATIVE_HIDDEN_CLASS = "sl-visual-native-hidden";

const DIRECT_CHILD_WATCH_CLASSES = [
  "sl-visual-block",
  "sl-passive-block",
  "math-block",
  "cm-embed-block",
  "cm-preview-code-block",
] as const;

const SUBTREE_CANDIDATE_SELECTOR = `.math-block, ${NESTED_NON_MATH_SELECTOR}`;

function isVisualOrPassiveBlock(el: Element | null): boolean {
  const cls = el?.classList;
  return Boolean(cls && (cls.contains("sl-visual-block") || cls.contains("sl-passive-block")));
}

function asElement(node: Node | null): Element | null {
  if (!node) return null;
  return typeof (node as Element).classList?.contains === "function" ? (node as Element) : null;
}

function touchesDirectCandidate(nodes: ArrayLike<Node>): boolean {
  for (let i = 0; i < nodes.length; i++) {
    const el = asElement(nodes[i]);
    if (!el) continue;
    if (DIRECT_CHILD_WATCH_CLASSES.some((cls) => el.classList.contains(cls))) return true;
  }
  return false;
}

function touchesSubtreeCandidate(nodes: ArrayLike<Node>): boolean {
  for (let i = 0; i < nodes.length; i++) {
    const el = asElement(nodes[i]);
    if (!el) continue;
    if (el.matches?.(SUBTREE_CANDIDATE_SELECTOR)) return true;
    if (el.querySelector?.(SUBTREE_CANDIDATE_SELECTOR)) return true;
  }
  return false;
}

/**
 * Hides generic `.cm-embed-block` / `.cm-preview-code-block` siblings that wrap a native
 * `.math-block` adjacent to a `.sl-visual-block` or `.sl-passive-block`, without using CSS `:has()`.
 */
export class VisualNativeBlockSuppressor {
  private suppressed = new Set<HTMLElement>();
  private observer: MutationObserver | null = null;
  private observing = false;
  private destroyed = false;

  constructor(private readonly view: EditorView) {}

  sync(active: boolean): void {
    if (this.destroyed) return;
    if (!active) {
      this.disconnectObserver();
      this.clearSuppressed();
      return;
    }
    this.ensureObserver();
    this.reconcile();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.disconnectObserver();
    this.observer = null;
    this.clearSuppressed();
  }

  private clearSuppressed(): void {
    for (const el of this.suppressed) {
      el.classList.remove(VISUAL_NATIVE_HIDDEN_CLASS);
    }
    this.suppressed.clear();
  }

  private ensureObserver(): void {
    if (this.observing || typeof MutationObserver === "undefined") return;
    this.observer ??= new MutationObserver((records) => {
      if (this.destroyed || !this.observing) return;
      if (this.shouldResync(records)) this.reconcile();
    });
    this.observer.observe(this.view.contentDOM, { childList: true, subtree: true });
    this.observing = true;
  }

  private disconnectObserver(): void {
    if (!this.observing || !this.observer) return;
    this.observer.disconnect();
    this.observing = false;
  }

  private shouldResync(records: readonly MutationRecord[]): boolean {
    for (const el of this.suppressed) {
      if (!el.isConnected) return true;
    }
    const contentDOM = this.view.contentDOM;
    for (const rec of records) {
      if (rec.target === contentDOM) {
        if (touchesDirectCandidate(rec.addedNodes) || touchesDirectCandidate(rec.removedNodes)) {
          return true;
        }
        continue;
      }
      const targetEl = asElement(rec.target) ?? rec.target.parentElement;
      if (!targetEl || targetEl.closest?.(".sl-visual-math, .sl-passive-math")) continue;
      const wrapper = targetEl.closest?.(".cm-embed-block, .cm-preview-code-block");
      if (!wrapper || wrapper.parentElement !== contentDOM) continue;
      if (
        !this.suppressed.has(wrapper as HTMLElement) &&
        !isVisualOrPassiveBlock(wrapper.previousElementSibling)
      ) {
        continue;
      }
      if (touchesSubtreeCandidate(rec.addedNodes) || touchesSubtreeCandidate(rec.removedNodes)) {
        return true;
      }
    }
    return false;
  }

  private reconcile(): void {
    const next = new Set<HTMLElement>();
    const children = this.view.contentDOM.children;
    for (let i = 0; children && i < children.length; i++) {
      const child = children[i];
      if (!isVisualOrPassiveBlock(child)) continue;
      const sib = child.nextElementSibling;
      if (isNativeLivePreviewCandidate(sib)) next.add(sib);
    }
    for (const prev of this.suppressed) {
      if (!next.has(prev)) prev.classList.remove(VISUAL_NATIVE_HIDDEN_CLASS);
    }
    for (const el of next) {
      if (!el.classList.contains(VISUAL_NATIVE_HIDDEN_CLASS)) {
        el.classList.add(VISUAL_NATIVE_HIDDEN_CLASS);
      }
    }
    this.suppressed = next;
  }
}
