import { finishRenderMath, loadMathJax, renderMath } from "obsidian";
import { MathJaxCacheController, RenderTexResult } from "./mathJaxCacheCore";

export type { RenderTexResult };

const defaultCache = new MathJaxCacheController<HTMLElement, number>({
  loadMathJax,
  renderMath,
  finishRenderMath,
  setTimer: (cb, delayMs) => window.setTimeout(cb, delayMs),
  clearTimer: (handle) => window.clearTimeout(handle),
});

export function isMathJaxLoaded(): boolean {
  return defaultCache.isMathJaxLoaded();
}

export function ensureMathJax(): Promise<void> {
  return defaultCache.ensureMathJax();
}

export function flushFinishRenderMath(): Promise<void> {
  return defaultCache.flushFinishRenderMath();
}

export function scheduleFinishRenderMath(delayMs = 40): void {
  defaultCache.scheduleFinishRenderMath(delayMs);
}

export function clearMathJaxCache(): void {
  defaultCache.clear();
}

export function getCachedTexDom(tex: string, display = false): HTMLElement | null {
  return defaultCache.getCachedTexDom(tex, display);
}

/**
 * Synchronously checks whether `tex` renders cleanly in MathJax (populating the shared
 * LRU cache so a subsequent `renderTexToElement` call hits the cache with zero re-render).
 * Assumes `isMathJaxLoaded()` is true.
 */
export function canRenderMathJaxTex(tex: string, display = false): boolean {
  return defaultCache.canRenderMathJaxTex(tex, display);
}

/**
 * Renders `tex` into `targetEl` using the shared LRU DOM cache and Obsidian's MathJax runtime.
 * Assumes `ensureMathJax()` has resolved before calling when uncached.
 */
export function renderTexToElement(
  targetEl: HTMLElement,
  tex: string,
  display = false
): RenderTexResult {
  return defaultCache.renderTexToElement(targetEl, tex, display);
}
