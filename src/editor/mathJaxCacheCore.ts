const DEFAULT_MAX_TEX_CACHE = 512;
const DEFAULT_MAX_ERROR_CACHE = 32;

export interface MathJaxNodeLike {
  querySelector(selector: string): unknown;
  cloneNode(deep?: boolean): unknown;
}

export interface MathJaxContainerLike<TNode extends MathJaxNodeLike = MathJaxNodeLike> {
  appendChild(node: TNode): unknown;
}

export interface MathJaxRuntime<
  TNode extends MathJaxNodeLike = MathJaxNodeLike,
  TTimer = unknown,
> {
  loadMathJax(): Promise<void>;
  renderMath(tex: string, display: boolean): TNode;
  finishRenderMath(): Promise<void>;
  setTimer(cb: () => void, delayMs: number): TTimer;
  clearTimer(handle: TTimer): void;
}

export interface RenderTexOptions {
  readonly skipMountOnError?: boolean;
}

export interface RenderTexResult {
  ok: boolean;
  cached: boolean;
  hasError: boolean;
  error?: string;
}

interface TexCacheEntry<TNode extends MathJaxNodeLike> {
  node: TNode;
  hasError: boolean;
  flushed: boolean;
}

function cacheKey(tex: string, display: boolean): string {
  return `${display ? "1" : "0"}:${tex}`;
}

/**
 * Pure, runtime-agnostic MathJax loading, LRU DOM caching, and post-flush tracking controller.
 */
export class MathJaxCacheController<
  TNode extends MathJaxNodeLike = HTMLElement,
  TTimer = unknown,
> {
  private readonly maxCacheSize: number;
  private readonly maxErrorCacheSize: number;
  private mathJaxReadyPromise: Promise<void> | null = null;
  private mathJaxLoaded = false;
  private flushTimer: TTimer | null = null;
  private cacheGeneration = 0;
  private readonly texDomCache = new Map<string, TexCacheEntry<TNode>>();
  private readonly errorDomCache = new Map<string, TNode>();
  private readonly pendingFlushEntries = new Set<TexCacheEntry<TNode>>();

  constructor(
    private readonly runtime: MathJaxRuntime<TNode, TTimer>,
    maxCacheSize = DEFAULT_MAX_TEX_CACHE,
    maxErrorCacheSize = DEFAULT_MAX_ERROR_CACHE
  ) {
    this.maxCacheSize = Math.max(1, maxCacheSize);
    this.maxErrorCacheSize = Math.max(1, maxErrorCacheSize);
  }

  isMathJaxLoaded(): boolean {
    return this.mathJaxLoaded;
  }

  ensureMathJax(): Promise<void> {
    if (this.mathJaxLoaded) return Promise.resolve();
    if (!this.mathJaxReadyPromise) {
      const gen = this.cacheGeneration;
      this.mathJaxReadyPromise = this.runtime
        .loadMathJax()
        .then(() => {
          if (gen !== this.cacheGeneration) return;
          this.mathJaxLoaded = true;
        })
        .catch((err: unknown) => {
          if (gen === this.cacheGeneration) {
            this.mathJaxReadyPromise = null;
          }
          throw err;
        });
    }
    return this.mathJaxReadyPromise;
  }

  private runFinishRenderMath(): Promise<void> {
    const batch = Array.from(this.pendingFlushEntries);
    const gen = this.cacheGeneration;
    return this.runtime.finishRenderMath().then(() => {
      if (gen !== this.cacheGeneration) return;
      for (const entry of batch) {
        entry.flushed = true;
        this.pendingFlushEntries.delete(entry);
      }
    });
  }

  flushFinishRenderMath(): Promise<void> {
    return this.runFinishRenderMath();
  }

  scheduleFinishRenderMath(delayMs = 40): void {
    if (delayMs <= 0) {
      void this.runFinishRenderMath().catch(() => {});
      return;
    }
    if (this.flushTimer !== null) return;
    this.flushTimer = this.runtime.setTimer(() => {
      this.flushTimer = null;
      void this.runFinishRenderMath().catch(() => {});
    }, delayMs);
  }

  clear(): void {
    if (this.flushTimer !== null) {
      this.runtime.clearTimer(this.flushTimer);
      this.flushTimer = null;
    }
    this.cacheGeneration++;
    this.texDomCache.clear();
    this.errorDomCache.clear();
    this.pendingFlushEntries.clear();
    this.mathJaxReadyPromise = null;
    this.mathJaxLoaded = false;
  }

  private touchEntry(key: string, entry: TexCacheEntry<TNode>): void {
    this.texDomCache.delete(key);
    this.texDomCache.set(key, entry);
  }

  private touchErrorEntry(key: string, node: TNode): void {
    this.errorDomCache.delete(key);
    this.errorDomCache.set(key, node);
  }

  private cacheErrorNode(key: string, node: TNode): void {
    if (this.errorDomCache.size >= this.maxErrorCacheSize) {
      const oldestKey = this.errorDomCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.errorDomCache.delete(oldestKey);
      }
    }
    this.errorDomCache.set(key, node);
  }

  private getOrRenderTexEntry(
    tex: string,
    display: boolean,
    reuseErrorCache: boolean
  ): { ok: true; entry: TexCacheEntry<TNode> } | { ok: false; error: string } {
    const key = cacheKey(tex, display);
    const existing = this.texDomCache.get(key);
    if (existing) {
      this.touchEntry(key, existing);
      return { ok: true, entry: existing };
    }

    if (reuseErrorCache) {
      const cachedError = this.errorDomCache.get(key);
      if (cachedError) {
        this.touchErrorEntry(key, cachedError);
        return {
          ok: true,
          entry: { node: cachedError, hasError: true, flushed: false },
        };
      }
    }

    try {
      const rendered = this.runtime.renderMath(tex, display);
      const entry: TexCacheEntry<TNode> = {
        node: rendered,
        hasError: rendered.querySelector("mjx-merror") !== null,
        flushed: false,
      };
      if (entry.hasError) {
        this.cacheErrorNode(key, rendered);
        return { ok: true, entry };
      }
      this.errorDomCache.delete(key);
      if (this.texDomCache.size >= this.maxCacheSize) {
        const oldestKey = this.texDomCache.keys().next().value;
        if (oldestKey !== undefined) {
          const evicted = this.texDomCache.get(oldestKey);
          if (evicted) this.pendingFlushEntries.delete(evicted);
          this.texDomCache.delete(oldestKey);
        }
      }
      this.texDomCache.set(key, entry);
      this.pendingFlushEntries.add(entry);
      return { ok: true, entry };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  getCachedTexDom(tex: string, display = false): TNode | null {
    const key = cacheKey(tex, display);
    const cached = this.texDomCache.get(key);
    if (!cached || !cached.flushed) return null;
    this.touchEntry(key, cached);
    return cached.node.cloneNode(true) as TNode;
  }

  canRenderMathJaxTex(tex: string, display = false): boolean {
    const res = this.getOrRenderTexEntry(tex, display, false);
    return res.ok && !res.entry.hasError;
  }

  renderTexToElement(
    targetEl: MathJaxContainerLike<TNode>,
    tex: string,
    display = false,
    options?: RenderTexOptions
  ): RenderTexResult {
    const res = this.getOrRenderTexEntry(tex, display, true);
    if (!res.ok) {
      return {
        ok: false,
        cached: false,
        hasError: false,
        error: res.error,
      };
    }

    if (options?.skipMountOnError && res.entry.hasError) {
      return {
        ok: true,
        cached: false,
        hasError: true,
      };
    }

    targetEl.appendChild(res.entry.node.cloneNode(true) as TNode);
    return {
      ok: true,
      cached: res.entry.flushed,
      hasError: res.entry.hasError,
    };
  }
}
