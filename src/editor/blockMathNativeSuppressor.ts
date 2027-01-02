import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { BlockMathPreviewTarget } from "./blockMathPreviewState";
import { isNodeOwnedByEditorDom } from "./editorHostContext";
import { collectVisibleMathRegions } from "./mathRegion";

const SUPPRESSED_CLASS = "sl-native-block-preview-hidden";
const REJECTED_CLASSES = [
  "sl-block-preview", "sl-visual-block", "cm-callout", "cm-table-widget",
  "markdown-embed", "internal-embed", "cm-html-embed",
] as const;
const NESTED_NON_MATH_SELECTOR =
  ".callout, .cm-callout, .cm-table-widget, .markdown-embed, .internal-embed";

function isHtmlElement(el: Element | null): el is HTMLElement {
  if (!el) return false;
  if (typeof el.instanceOf === "function") return el.instanceOf(HTMLElement);
  return typeof HTMLElement === "undefined" && typeof el.classList?.contains === "function";
}

/** Identifies Obsidian's native Live Preview block-math DOM nodes while rejecting non-math embeds. */
export function isNativeLivePreviewCandidate(el: Element | null): el is HTMLElement {
  if (!isHtmlElement(el)) return false;
  const cls = el.classList;
  if (REJECTED_CLASSES.some((c) => cls.contains(c))) return false;
  if (cls.contains("math-block") || (cls.contains("cm-embed-block") && cls.contains("cm-math"))) return true;
  if (cls.contains("cm-embed-block") || cls.contains("cm-preview-code-block")) {
    return el.querySelector(NESTED_NON_MATH_SELECTOR) === null && el.querySelector(".math-block") !== null;
  }
  return false;
}

/** Validates that a candidate native widget belongs to `target` and not a same-line sibling block. */
export function isCandidatePosForTarget(
  state: EditorState,
  pos: number,
  target: Pick<BlockMathPreviewTarget, "blockFrom" | "blockTo" | "endLineTo">
): boolean {
  if (pos < target.blockFrom || pos > target.endLineTo) return false;
  if (pos <= target.blockTo) return true;
  if (pos !== target.endLineTo) return false;
  const regions = collectVisibleMathRegions(state, [{ from: target.blockTo, to: target.endLineTo }]);
  return !regions.some(
    (r) => r.isBlock && r.blockFrom >= target.blockTo && r.blockFrom < target.endLineTo && r.blockTo > target.blockTo
  );
}

function findOwnedBlockPreviewEl(contentDOM: HTMLElement, editorDom: HTMLElement): Element | null {
  const children = contentDOM.children;
  for (let i = 0; children && i < children.length; i++) {
    if (children[i].classList?.contains("sl-block-preview")) return children[i];
  }
  const matches = contentDOM.querySelectorAll?.(".sl-block-preview");
  if (!matches) return null;
  for (const el of Array.from(matches)) {
    if (isNodeOwnedByEditorDom(el, editorDom)) return el;
  }
  return null;
}

/** Suppresses the same-block native `.math-block` sibling and watches async `contentDOM` replacements. */
export class BlockMathNativeSuppressor {
  private suppressedEl: HTMLElement | null = null;
  private observer: MutationObserver | null = null;
  private observing = false;
  private measureScheduled = false;
  private destroyed = false;

  constructor(
    private readonly view: EditorView,
    private readonly getTarget: () => BlockMathPreviewTarget | null
  ) {}

  sync(): void {
    if (this.destroyed) return;
    if (!this.getTarget()) {
      this.disconnectObserver();
      this.clearSuppressed();
      return;
    }
    this.ensureObserver();
    this.scheduleSync();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.disconnectObserver();
    this.observer = null;
    this.clearSuppressed();
  }

  private clearSuppressed(): void {
    this.suppressedEl?.classList.remove(SUPPRESSED_CLASS);
    this.suppressedEl = null;
  }

  private ensureObserver(): void {
    if (this.observing || typeof MutationObserver === "undefined") return;
    this.observer ??= new MutationObserver((records) => {
      if (this.destroyed) return;
      if (!this.getTarget()) { this.disconnectObserver(); this.clearSuppressed(); return; }
      if (this.shouldResyncForMutations(records)) this.scheduleSync();
    });
    this.observer.observe(this.view.contentDOM, { childList: true });
    this.observing = true;
  }

  private disconnectObserver(): void {
    if (!this.observing || !this.observer) return;
    this.observer.disconnect();
    this.observing = false;
  }

  private shouldResyncForMutations(records: readonly MutationRecord[]): boolean {
    if (this.suppressedEl && !this.suppressedEl.isConnected) return true;
    for (const rec of records) {
      if (Array.from(rec.removedNodes).includes(this.suppressedEl as Node)) return true;
      for (const node of Array.from(rec.addedNodes)) {
        const el = node as Element | null;
        if (el?.classList?.contains("sl-block-preview") || isNativeLivePreviewCandidate(el)) return true;
      }
    }
    return false;
  }

  private findMatchingNativeSibling(target: BlockMathPreviewTarget): HTMLElement | null {
    const previewEl = findOwnedBlockPreviewEl(this.view.contentDOM, this.view.dom);
    if (!previewEl) return null;
    for (const dir of ["nextElementSibling", "previousElementSibling"] as const) {
      for (let sib: Element | null = previewEl[dir]; sib && !sib.classList.contains("cm-line"); sib = sib[dir]) {
        if (!isNativeLivePreviewCandidate(sib)) continue;
        try {
          if (isCandidatePosForTarget(this.view.state, this.view.posAtDOM(sib), target)) return sib;
        } catch { /* ignore unmounted sibling */ }
      }
    }
    return null;
  }

  private scheduleSync(): void {
    if (this.destroyed || this.measureScheduled) return;
    this.measureScheduled = true;
    this.view.requestMeasure({
      read: () => {
        this.measureScheduled = false;
        const curTarget = this.destroyed ? null : this.getTarget();
        return curTarget ? this.findMatchingNativeSibling(curTarget) : null;
      },
      write: (matched) => {
        if (this.destroyed) return;
        if (!this.getTarget()) { this.disconnectObserver(); this.clearSuppressed(); return; }
        if (this.suppressedEl && this.suppressedEl !== matched) this.suppressedEl.classList.remove(SUPPRESSED_CLASS);
        this.suppressedEl = matched;
        matched?.classList.add(SUPPRESSED_CLASS);
      },
    });
  }
}
