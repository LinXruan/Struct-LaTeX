import { finishRenderMath, loadMathJax, renderMath } from "obsidian";

const MAX_TEX_CACHE = 512;

let mathJaxReadyPromise: Promise<void> | null = null;
let mathJaxLoaded = false;
let flushTimer: number | null = null;
interface TexCacheEntry {
  node: HTMLElement;
  hasError: boolean;
  flushed: boolean;
}

const texDomCache = new Map<string, TexCacheEntry>();

function cacheKey(tex: string, display: boolean): string {
  return `${display ? "1" : "0"}:${tex}`;
}

export function isMathJaxLoaded(): boolean {
  return mathJaxLoaded;
}

export function ensureMathJax(): Promise<void> {
  if (!mathJaxReadyPromise) {
    mathJaxReadyPromise = loadMathJax()
      .then(() => {
        mathJaxLoaded = true;
      })
      .catch(() => {
        mathJaxReadyPromise = null;
      });
  }
  return mathJaxReadyPromise;
}

export function flushFinishRenderMath(): Promise<void> {
  return finishRenderMath();
}

export function scheduleFinishRenderMath(delayMs = 40): void {
  if (delayMs <= 0) {
    void finishRenderMath();
    return;
  }
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void finishRenderMath();
  }, delayMs);
}

function getOrRenderTexEntry(
  tex: string,
  display: boolean
): { ok: true; entry: TexCacheEntry } | { ok: false; error: string } {
  const key = cacheKey(tex, display);
  const existing = texDomCache.get(key);
  if (existing) return { ok: true, entry: existing };

  try {
    const rendered = renderMath(tex, display);
    const entry: TexCacheEntry = {
      node: rendered,
      hasError: rendered.querySelector("mjx-merror") !== null,
      flushed: false,
    };
    if (texDomCache.size >= MAX_TEX_CACHE) {
      const oldestKey = texDomCache.keys().next().value;
      if (oldestKey !== undefined) texDomCache.delete(oldestKey);
    }
    texDomCache.set(key, entry);
    return { ok: true, entry };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function getCachedTexDom(tex: string, display = false): HTMLElement | null {
  const cached = texDomCache.get(cacheKey(tex, display));
  return cached && cached.flushed ? (cached.node.cloneNode(true) as HTMLElement) : null;
}

/**
 * Synchronously checks whether `tex` renders cleanly in MathJax (populating the shared
 * LRU cache so a subsequent `renderTexToElement` call hits the cache with zero re-render).
 * Assumes `isMathJaxLoaded()` is true.
 */
export function canRenderMathJaxTex(tex: string, display = false): boolean {
  const res = getOrRenderTexEntry(tex, display);
  return res.ok && !res.entry.hasError;
}

export interface RenderTexResult {
  ok: boolean;
  cached: boolean;
  hasError: boolean;
  error?: string;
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
  const res = getOrRenderTexEntry(tex, display);
  if (!res.ok) {
    return {
      ok: false,
      cached: false,
      hasError: false,
      error: res.error,
    };
  }

  targetEl.appendChild(res.entry.node.cloneNode(true) as HTMLElement);
  const cached = res.entry.flushed;
  res.entry.flushed = true;
  return { ok: true, cached, hasError: res.entry.hasError };
}
