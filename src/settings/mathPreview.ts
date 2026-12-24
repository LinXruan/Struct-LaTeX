import {
  ensureMathJax,
  getCachedTexDom,
  renderTexToElement,
  scheduleFinishRenderMath,
} from "../editor/mathJaxCache";
import { t } from "../i18n";
import { RulePreviewResult } from "../input/types";

const FRAME_BUDGET_MS = 6;
const MAX_UNCACHED_PER_FRAME = 4;
const MAX_CACHED_PER_FRAME = 24;

function findScrollRoot(el: HTMLElement): HTMLElement | null {
  const win = el.ownerDocument.defaultView ?? window;
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const style = win.getComputedStyle(cur);
    if (style.overflowY === "auto" || style.overflowY === "scroll") {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function applyPreviewErrorOrCache(el: HTMLElement, preview: RulePreviewResult): boolean {
  el.empty();
  el.removeClass("struct-latex-preview-error");

  if (preview.error) {
    el.addClass("struct-latex-preview-error");
    el.setText(preview.error);
    el.setAttr("title", preview.error);
    return true;
  }

  el.setAttr("title", preview.rawOutput ? t("preview.outputTooltip", { output: preview.rawOutput }) : "");

  const cached = getCachedTexDom(preview.tex, false);
  if (cached) {
    el.appendChild(cached);
    return true;
  }
  return false;
}

function renderUncachedMath(el: HTMLElement, tex: string): boolean {
  const res = renderTexToElement(el, tex, false);
  if (res.ok) return true;
  el.addClass("struct-latex-preview-error");
  el.setText(t("preview.renderError", { msg: res.error ?? "" }));
  return false;
}

const previewEpochs = new WeakMap<HTMLElement, number>();

function nextPreviewEpoch(el: HTMLElement): number {
  const next = (previewEpochs.get(el) ?? 0) + 1;
  previewEpochs.set(el, next);
  return next;
}

/**
 * Invalidates any in-flight async preview render targeting `el`.
 */
export function invalidateMathPreview(el: HTMLElement): void {
  nextPreviewEpoch(el);
}

export function renderMathPreviewNow(el: HTMLElement, preview: RulePreviewResult): void {
  const epoch = nextPreviewEpoch(el);
  if (applyPreviewErrorOrCache(el, preview)) return;

  void ensureMathJax()
    .then(() => {
      if (!el.isConnected || previewEpochs.get(el) !== epoch) return;
      if (applyPreviewErrorOrCache(el, preview)) return;
      if (renderUncachedMath(el, preview.tex)) {
        scheduleFinishRenderMath();
      }
    })
    .catch(() => {});
}

export class LazyMathPreviewManager {
  private observer: IntersectionObserver | null = null;
  private readonly pending = new WeakMap<HTMLElement, () => RulePreviewResult>();
  private readonly rendered = new WeakSet<HTMLElement>();
  private readonly queuedSet = new Set<HTMLElement>();
  private readonly queue: HTMLElement[] = [];
  private readonly win: Window;
  private rafId: number | null = null;
  private paused = false;
  private destroyed = false;

  constructor(containerEl?: HTMLElement) {
    this.win = containerEl?.ownerDocument.defaultView ?? window;
    if (typeof IntersectionObserver !== "undefined") {
      const root = containerEl ? findScrollRoot(containerEl) : null;
      this.observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const target = entry.target as HTMLElement;
            if (!this.pending.has(target)) {
              this.observer?.unobserve(target);
              continue;
            }
            if (!target.isConnected) {
              this.releaseTarget(target);
              continue;
            }
            if (entry.isIntersecting) {
              this.enqueue(target);
            } else {
              this.queuedSet.delete(target);
            }
          }
        },
        { root, rootMargin: "160px 0px" }
      );
    }
  }

  private releaseTarget(target: HTMLElement): void {
    this.queuedSet.delete(target);
    this.pending.delete(target);
    this.observer?.unobserve(target);
  }

  private enqueue(el: HTMLElement): void {
    if (this.queuedSet.has(el)) return;
    this.queuedSet.add(el);
    this.queue.push(el);
    this.scheduleDrain();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused && !this.destroyed && this.queue.length > 0) {
      this.scheduleDrain();
    }
  }

  private scheduleDrain(): void {
    if (this.paused || this.rafId !== null || this.destroyed) return;
    this.rafId = this.win.requestAnimationFrame(() => {
      this.rafId = null;
      void this.drainQueue();
    });
  }

  private async drainQueue(): Promise<void> {
    if (this.destroyed || this.queue.length === 0) return;
    try {
      await ensureMathJax();
    } catch {
      return;
    }
    if (this.destroyed) return;

    const start = performance.now();
    let uncachedCount = 0;
    let totalCount = 0;
    let needsFinish = false;

    while (this.queue.length > 0) {
      if (uncachedCount >= MAX_UNCACHED_PER_FRAME || totalCount >= MAX_CACHED_PER_FRAME) break;
      if (totalCount > 0 && performance.now() - start >= FRAME_BUDGET_MS) break;

      const target = this.queue.shift()!;
      if (!target.isConnected) {
        this.releaseTarget(target);
        continue;
      }
      if (!this.queuedSet.has(target)) continue;

      const getter = this.pending.get(target);
      this.releaseTarget(target);
      if (!getter) continue;

      const preview = getter();
      nextPreviewEpoch(target);
      totalCount++;
      if (!applyPreviewErrorOrCache(target, preview)) {
        if (renderUncachedMath(target, preview.tex)) {
          needsFinish = true;
        }
        uncachedCount++;
      }
      this.rendered.add(target);
    }

    if (needsFinish) {
      scheduleFinishRenderMath();
    }
    if (this.queue.length > 0 && !this.destroyed) {
      this.scheduleDrain();
    }
  }

  observe(el: HTMLElement, getPreview: () => RulePreviewResult): void {
    if (this.destroyed || this.rendered.has(el)) return;
    if (!this.observer) {
      renderMathPreviewNow(el, getPreview());
      this.rendered.add(el);
      return;
    }
    this.pending.set(el, getPreview);
    this.observer.observe(el);
  }

  refresh(el: HTMLElement, preview: RulePreviewResult): void {
    this.releaseTarget(el);
    renderMathPreviewNow(el, preview);
    this.rendered.add(el);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) {
      this.win.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.observer?.disconnect();
    this.observer = null;
    this.queuedSet.clear();
    this.queue.length = 0;
  }
}
