export interface RuleStorageAdapter {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
}

export interface RuleStoreAppLike {
  vault: {
    configDir: string;
    adapter: RuleStorageAdapter;
  };
}

let draftIdSeq = 0;

/**
 * Generates a collision-free draft ID using base-36 timestamp plus monotonic sequence.
 */
export function createUniqueDraftId(prefix: string): string {
  draftIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${draftIdSeq.toString(36)}`;
}

export function normalizeVaultPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}

export async function ensureStorageDir(
  adapter: RuleStorageAdapter,
  dirPath: string
): Promise<void> {
  if (!(await adapter.exists(dirPath))) {
    await adapter.mkdir(dirPath);
  }
}

/**
 * Creates a FIFO async queue that serializes overlapping persistence tasks while
 * preserving per-call resolution/rejection and recovering cleanly after errors.
 */
export function createSerialAsyncQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task);
    tail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };
}

export function upsertItemInList<T extends { id: string }>(
  items: readonly T[],
  item: T,
  isNew: boolean
): T[] | null {
  const next = [...items];
  const idx = next.findIndex((entry) => entry.id === item.id);
  if (idx >= 0) {
    next[idx] = item;
    return next;
  }
  if (!isNew) return null;
  next.unshift(item);
  return next;
}

export function toggleItemEnabledInList<T extends { id: string; enabled: boolean }>(
  items: readonly T[],
  id: string,
  enabled: boolean
): T[] | null {
  const idx = items.findIndex((entry) => entry.id === id);
  if (idx < 0) return null;
  const next = [...items];
  next[idx] = { ...items[idx], enabled };
  return next;
}

export function removeItemById<T extends { id: string }>(
  items: readonly T[],
  id: string
): T[] | null {
  if (!items.some((entry) => entry.id === id)) return null;
  return items.filter((entry) => entry.id !== id);
}

export interface InlineDraftCommitOptions {
  isValid: () => boolean;
  onInvalid?: () => void;
  onCommit: (wasDraft: boolean) => Promise<void>;
  onCommitted?: () => void;
}

/**
 * Row-level guard eliminating blur auto-save vs delete-button races for inline drafts.
 */
export class InlineDraftRowGuard {
  private committed: boolean;
  private discarded = false;

  constructor(isNewDraft: boolean) {
    this.committed = !isNewDraft;
  }

  get isCommitted(): boolean {
    return this.committed;
  }

  get isDiscarded(): boolean {
    return this.discarded;
  }

  preventDeleteBlur(ev: { preventDefault(): void }): void {
    ev.preventDefault();
  }

  canPersistToggle(isValid: () => boolean): boolean {
    return !this.discarded && (this.committed || isValid());
  }

  async commitIfValid(options: InlineDraftCommitOptions): Promise<boolean> {
    if (this.discarded) return false;
    if (!options.isValid()) {
      options.onInvalid?.();
      return false;
    }
    const wasDraft = !this.committed;
    this.committed = true;
    try {
      await options.onCommit(wasDraft);
    } catch (err) {
      if (wasDraft && !this.discarded) {
        this.committed = false;
      }
      throw err;
    }
    if (this.discarded) return false;
    options.onCommitted?.();
    return true;
  }

  async discardAndDelete(onDelete: () => Promise<void>): Promise<void> {
    this.discarded = true;
    try {
      await onDelete();
    } catch (err) {
      this.discarded = false;
      throw err;
    }
  }
}

export interface ListDraftStoreHooks<T extends { id: string; enabled: boolean }> {
  getItems: () => readonly T[];
  mutate: (updater: (current: readonly T[]) => T[] | null) => Promise<boolean>;
  onBeforeDelete?: (id: string) => void;
}

/**
 * Framework-free coordinator unifying inline draft lifecycle and serialized store mutations
 * (upsert, toggle, idempotent delete, reorder, bulk replace, and teardown cleanup).
 */
export class ListDraftCoordinator<T extends { id: string; enabled: boolean }> {
  pendingDraft: T | null = null;

  constructor(private readonly hooks: ListDraftStoreHooks<T>) {}

  startDraft(draft: T): void {
    this.pendingDraft = draft;
  }

  /**
   * Creates a new pending draft only when none exists; preserves an existing
   * unsaved draft and returns `false` so callers can focus it instead of overwriting.
   */
  ensureDraft(createDraft: () => T): boolean {
    if (this.pendingDraft) return false;
    this.pendingDraft = createDraft();
    return true;
  }

  isPendingDraft(id: string): boolean {
    return this.pendingDraft?.id === id;
  }

  clearPendingDraft(): void {
    this.pendingDraft = null;
  }

  async upsertAndSave(item: T, isNew: boolean): Promise<boolean> {
    const saved = await this.hooks.mutate((items) => upsertItemInList(items, item, isNew));
    if (saved && this.pendingDraft?.id === item.id) {
      this.pendingDraft = null;
    }
    return saved;
  }

  async toggleEnabled(id: string, enabled: boolean): Promise<T | null> {
    let updated: T | null = null;
    const saved = await this.hooks.mutate((items) => {
      const next = toggleItemEnabledInList(items, id, enabled);
      if (!next) return null;
      updated = next.find((r) => r.id === id) ?? null;
      return next;
    });
    return saved ? updated : null;
  }

  async deleteItem(id: string): Promise<{ wasPending: boolean; removedFromStore: boolean }> {
    const prevDraft = this.pendingDraft;
    const wasPending = prevDraft?.id === id;
    const existsInStore = this.hooks.getItems().some((item) => item.id === id);
    if (wasPending && !existsInStore) {
      this.pendingDraft = null;
      this.hooks.onBeforeDelete?.(id);
      return { wasPending: true, removedFromStore: false };
    }
    if (wasPending) {
      this.pendingDraft = null;
    }
    try {
      const removedFromStore = await this.hooks.mutate((items) => removeItemById(items, id));
      this.hooks.onBeforeDelete?.(id);
      return { wasPending, removedFromStore };
    } catch (err) {
      if (wasPending && this.pendingDraft === null) {
        this.pendingDraft = prevDraft;
      }
      throw err;
    }
  }

  async reorderItem(
    draggedId: string,
    beforeId: string | null,
    afterId: string | null,
    reorderFn: (
      items: readonly T[],
      draggedId: string,
      beforeId: string | null,
      afterId: string | null
    ) => T[] | null
  ): Promise<boolean> {
    return this.hooks.mutate((items) => reorderFn(items, draggedId, beforeId, afterId));
  }

  async runBulkReplace(action: () => Promise<void>): Promise<void> {
    await action();
    this.clearPendingDraft();
  }

  destroy(): void {
    this.clearPendingDraft();
  }
}
