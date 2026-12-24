import { getLocale, t } from "../i18n";
import { evaluateRulePreview } from "../input/ruleEngine";
import { InputRule, InputRuleHelpers, OutputDialect } from "../input/types";
import { LazyMathPreviewManager } from "./mathPreview";
import { cancelActiveDragSort, reorderItemsById } from "./ruleDragSort";
import { createDefaultFilterState, createDraftRule, filterRules, FilterState } from "./ruleFilter";
import { renderRuleRow, RuleRowCallbacks } from "./ruleRowRenderer";
import { RuleStore } from "./ruleStore";
import { ListDraftCoordinator } from "./storeUtils";

const PROGRESSIVE_CHUNK_SIZE = 24;

export interface RuleListRenderOptions {
  initialSyncLimit?: number;
  deferRest?: boolean;
}

export interface RuleListControllerHost {
  ruleStore: RuleStore;
  getDialect: () => OutputDialect;
  getParseAmbiguousBars: () => boolean;
  onOpenEditor: (rule: InputRule, isNew: boolean) => void;
  onRulesChanged: () => void;
}

export class RuleListController {
  readonly filter: FilterState = createDefaultFilterState();
  private readonly drafts: ListDraftCoordinator<InputRule>;
  private previewManager: LazyMathPreviewManager | null = null;
  private container: HTMLElement | null = null;
  private readonly rowCache = new Map<string, { sig: string; el: HTMLElement; previewEl: HTMLElement | null }>();
  private previewsPaused = false;
  private renderToken = 0;
  private chunkRafId: number | null = null;
  private deferredItems: Array<{ rule: InputRule; isDraft: boolean }> | null = null;
  private lastHelpersRef: InputRuleHelpers | null = null;
  private helpersRev = 0;

  constructor(private readonly host: RuleListControllerHost) {
    this.drafts = new ListDraftCoordinator({
      getItems: () => this.host.ruleStore.getRules(),
      mutate: (updater) => this.host.ruleStore.mutate(updater),
      onBeforeDelete: (id) => {
        this.rowCache.delete(id);
      },
    });
  }

  get pendingNewTextDraft(): InputRule | null {
    return this.drafts.pendingDraft;
  }

  clearPendingDraft(): void {
    this.drafts.clearPendingDraft();
  }

  setContainer(el: HTMLElement | null): void {
    this.cancelPendingChunks();
    this.container = el;
  }

  setPreviewsPaused(paused: boolean): void {
    this.previewsPaused = paused;
    this.previewManager?.setPaused(paused);
  }

  private cancelPendingChunks(): void {
    this.renderToken++;
    if (this.chunkRafId !== null) {
      const win = this.container?.ownerDocument.defaultView ?? window;
      win.cancelAnimationFrame(this.chunkRafId);
      this.chunkRafId = null;
    }
    this.deferredItems = null;
  }

  clearCache(): void {
    this.cancelPendingChunks();
    this.previewManager?.destroy();
    this.previewManager = null;
    this.rowCache.clear();
  }

  destroy(): void {
    cancelActiveDragSort();
    this.drafts.destroy();
    this.previewsPaused = false;
    this.clearCache();
    this.container = null;
  }

  startNewTextDraft(): void {
    if (this.drafts.ensureDraft(() => createDraftRule("text"))) {
      this.render();
      return;
    }
    const existingInput = this.container?.querySelector<HTMLInputElement>(".struct-latex-rule-draft input");
    if (existingInput) {
      existingInput.scrollIntoView?.({ block: "nearest" });
      existingInput.focus();
      return;
    }
    this.render();
  }

  private getRowSignature(rule: InputRule, isDraft: boolean): string {
    const currentHelpers = this.host.ruleStore.getCompiled().helpers;
    if (currentHelpers !== this.lastHelpersRef) {
      this.lastHelpersRef = currentHelpers;
      this.helpersRev++;
    }
    const barFlag = this.host.getParseAmbiguousBars() ? 1 : 0;
    const helpersKey = rule.type === "js" ? this.helpersRev : 0;
    return `${this.host.getDialect()}:${barFlag}:${getLocale()}:${helpersKey}:${isDraft ? 1 : 0}:${JSON.stringify(rule)}`;
  }

  private updateRowCacheSig(rule: InputRule): void {
    const cached = this.rowCache.get(rule.id);
    if (cached) cached.sig = this.getRowSignature(rule, false);
  }

  async upsertAndSaveRule(rule: InputRule, isNew: boolean): Promise<void> {
    await this.drafts.upsertAndSave(rule, isNew);
  }

  pruneCache(): void {
    const validIds = new Set(this.host.ruleStore.getRules().map((r) => r.id));
    if (this.pendingNewTextDraft) validIds.add(this.pendingNewTextDraft.id);
    for (const id of this.rowCache.keys()) {
      if (!validIds.has(id)) this.rowCache.delete(id);
    }
  }

  private buildCallbacks(previewManager: LazyMathPreviewManager): RuleRowCallbacks {
    return {
      getDialect: () => this.host.getDialect(),
      getParseAmbiguousBars: () => this.host.getParseAmbiguousBars(),
      getHelpers: () => this.host.ruleStore.getCompiled().helpers,
      previewManager,
      onCommitRule: async (updated, isDraft) => {
        await this.upsertAndSaveRule(updated, isDraft);
        if (isDraft) {
          this.host.onRulesChanged();
        } else {
          this.updateRowCacheSig(updated);
        }
      },
      onToggleEnabled: async (target, enabled) => {
        const updated = await this.drafts.toggleEnabled(target.id, enabled);
        if (updated) this.updateRowCacheSig(updated);
      },
      onOpenEditor: (target) => this.host.onOpenEditor(target, this.drafts.isPendingDraft(target.id)),
      onDeleteRule: async (target) => {
        const { wasPending, removedFromStore } = await this.drafts.deleteItem(target.id);
        if (removedFromStore) {
          this.host.onRulesChanged();
        } else if (wasPending) {
          this.render();
        }
      },
      onReorderRule: async (draggedId, beforeId, afterId) => {
        if (await this.drafts.reorderItem(draggedId, beforeId, afterId, reorderItemsById)) {
          this.render();
        }
      },
    };
  }

  private buildRowsFragment(
    items: ReadonlyArray<{ rule: InputRule; isDraft: boolean }>,
    callbacks: RuleRowCallbacks
  ): DocumentFragment {
    const fragment = createFragment();
    const scratch = createDiv();
    for (const item of items) {
      const sig = this.getRowSignature(item.rule, item.isDraft);
      const cached = this.rowCache.get(item.rule.id);
      if (cached && cached.sig === sig) {
        fragment.appendChild(cached.el);
        if (cached.previewEl) {
          callbacks.previewManager.observe(cached.previewEl, () =>
            evaluateRulePreview(item.rule, callbacks.getDialect(), {
              parseAmbiguousBars: callbacks.getParseAmbiguousBars?.() ?? true,
              helpers: callbacks.getHelpers?.(),
            })
          );
        }
      } else {
        const rowEl = renderRuleRow(scratch, item.rule, item.isDraft, callbacks);
        const previewEl = rowEl.querySelector<HTMLElement>(".struct-latex-rule-preview");
        this.rowCache.set(item.rule.id, { sig, el: rowEl, previewEl });
        fragment.appendChild(rowEl);
      }
    }
    return fragment;
  }

  flushDeferredRender(): void {
    const container = this.container;
    if (!container || !this.deferredItems || this.deferredItems.length === 0) return;
    if (this.chunkRafId !== null) return;

    const token = this.renderToken;
    const win = container.ownerDocument.defaultView ?? window;
    const drainChunk = () => {
      this.chunkRafId = null;
      if (token !== this.renderToken || !this.container?.isConnected || !this.deferredItems) return;
      if (!this.previewManager) return;

      const batch = this.deferredItems.splice(0, PROGRESSIVE_CHUNK_SIZE);
      if (batch.length > 0) {
        const callbacks = this.buildCallbacks(this.previewManager);
        this.container.appendChild(this.buildRowsFragment(batch, callbacks));
      }

      if (this.deferredItems.length > 0) {
        this.chunkRafId = win.requestAnimationFrame(drainChunk);
      } else {
        this.deferredItems = null;
      }
    };

    if (typeof win.requestAnimationFrame === "function") {
      this.chunkRafId = win.requestAnimationFrame(drainChunk);
    } else {
      while (this.deferredItems && this.deferredItems.length > 0) drainChunk();
    }
  }

  render(options?: RuleListRenderOptions): void {
    const container = this.container;
    if (!container) return;

    cancelActiveDragSort();
    this.cancelPendingChunks();

    if (!this.previewManager) {
      this.previewManager = new LazyMathPreviewManager(container);
    }
    this.previewManager.setPaused(this.previewsPaused);

    const filtered = filterRules(this.host.ruleStore.getRules(), this.filter);
    const items = [
      ...(this.pendingNewTextDraft ? [{ rule: this.pendingNewTextDraft, isDraft: true }] : []),
      ...filtered.map((rule) => ({ rule, isDraft: false })),
    ];

    if (items.length === 0) {
      container.replaceChildren();
      container.createDiv({ cls: "struct-latex-empty", text: t("settings.emptyList") });
      return;
    }

    const callbacks = this.buildCallbacks(this.previewManager);
    const syncLimit = options?.initialSyncLimit;
    if (syncLimit !== undefined && syncLimit > 0 && items.length > syncLimit) {
      const initial = items.slice(0, syncLimit);
      this.deferredItems = items.slice(syncLimit);
      container.replaceChildren(this.buildRowsFragment(initial, callbacks));
      if (!options?.deferRest) this.flushDeferredRender();
      return;
    }

    container.replaceChildren(this.buildRowsFragment(items, callbacks));
  }
}
