import { App } from "obsidian";
import { getLocale, t } from "../i18n";
import { TriggerCategory, TriggerRule } from "../input/triggerTypes";
import { openConfirmResetModal, openExportJsonModal, openImportJsonModal } from "./ruleActionModals";
import { reorderItemsById } from "./ruleDragSort";
import { createDefaultFilterState, FilterState } from "./ruleFilter";
import { renderRuleSectionToolbar, ToolbarHandle } from "./settingToolbar";
import {
  createDraftTriggerRule,
  filterTriggerRules,
  renderTriggerRuleRow,
  TriggerRowCallbacks,
} from "./triggerRowRenderer";
import { TriggerStore } from "./triggerStore";

export interface TriggerSectionCallbacks {
  app: App;
  category: TriggerCategory;
  triggerStore: TriggerStore;
  onOpenEditor: (
    rule: TriggerRule,
    isNew: boolean,
    onSaved: (rule: TriggerRule, isNew: boolean) => Promise<void>
  ) => void;
}

/**
 * Stateful OOP controller for a jump/delete trigger rules section (toolbar, search/filter,
 * row DOM cache, inline draft creation, drag reordering, and store persistence).
 */
export class TriggerListController {
  private readonly filter: FilterState = createDefaultFilterState();
  private readonly rowCache = new Map<string, { sig: string; el: HTMLElement }>();
  private pendingNewTextDraft: TriggerRule | null = null;
  private toolbarHandle: ToolbarHandle | null = null;
  private listEl: HTMLElement | null = null;

  constructor(private readonly options: TriggerSectionCallbacks) {}

  mount(parent: HTMLElement): () => void {
    const { app, category, triggerStore } = this.options;
    const loadErr = triggerStore.getLoadError();
    if (loadErr) {
      parent.createDiv({ cls: "struct-latex-modal-error", text: loadErr });
    }

    this.toolbarHandle = renderRuleSectionToolbar(parent, {
      title: t("trigger.addRule.name"),
      subtitle: t("trigger.addRule.desc"),
      rules: triggerStore.getRules(category),
      filter: this.filter,
      onFilterChanged: () => this.render(),
      onAddText: () => {
        this.pendingNewTextDraft = createDraftTriggerRule("text", category);
        this.render();
      },
      onAddRegex: () => this.openEditorForType("regex"),
      onAddJs: () => this.openEditorForType("js"),
      onExport: () => openExportJsonModal(app, t("trigger.toolbar.export"), triggerStore.exportJson()),
      onImport: () =>
        openImportJsonModal(app, t("trigger.toolbar.import"), t("trigger.panel.importPlaceholder"), async (raw) => {
          await triggerStore.importJson(raw);
          this.refreshAll();
        }),
      onReset: () =>
        openConfirmResetModal(
          app,
          t("trigger.reset.title"),
          t("trigger.reset.body"),
          t("trigger.reset.confirm"),
          t("trigger.reset.doneNotice"),
          async () => {
            await triggerStore.resetCategory(category);
            this.refreshAll();
          }
        ),
      labels: {
        addTextLabel: t("trigger.addText.label"),
        exportText: t("trigger.toolbar.export"),
        importText: t("trigger.toolbar.import"),
        resetText: t("trigger.toolbar.reset"),
        textToggleText: t("trigger.toolbar.toggleText"),
      },
    });

    this.listEl = parent.createDiv({ cls: "struct-latex-rule-list" });
    this.render();
    return () => this.destroy();
  }

  destroy(): void {
    this.rowCache.clear();
    this.toolbarHandle = null;
    this.listEl = null;
  }

  private getRowSig(rule: TriggerRule, isDraft: boolean): string {
    return `${this.options.category}:${getLocale()}:${isDraft ? 1 : 0}:${JSON.stringify(rule)}`;
  }

  private async upsertAndSave(rule: TriggerRule, isNew: boolean): Promise<void> {
    const { category, triggerStore } = this.options;
    const next = [...triggerStore.getRules(category)];
    if (isNew) {
      this.pendingNewTextDraft = null;
      next.unshift(rule);
    } else {
      const idx = next.findIndex((r) => r.id === rule.id);
      if (idx >= 0) next[idx] = rule;
    }
    await triggerStore.saveCategory(category, next);
  }

  private openEditorForType(type: "regex" | "js"): void {
    this.options.onOpenEditor(
      createDraftTriggerRule(type, this.options.category),
      true,
      async (saved, isNew) => {
        await this.upsertAndSave(saved, isNew);
        this.refreshAll();
      }
    );
  }

  private refreshAll(): void {
    const rules = this.options.triggerStore.getRules(this.options.category);
    this.toolbarHandle?.syncRulesMeta(rules);
    this.rowCache.clear();
    this.render();
  }

  private buildCallbacks(): TriggerRowCallbacks {
    const { category, triggerStore } = this.options;
    return {
      category,
      onCommitRule: async (updated, isDraft) => {
        await this.upsertAndSave(updated, isDraft);
        if (isDraft) {
          this.refreshAll();
        } else {
          const cached = this.rowCache.get(updated.id);
          if (cached) cached.sig = this.getRowSig(updated, false);
        }
      },
      onToggleEnabled: async (target, enabled) => {
        const rules = triggerStore.getRules(category);
        const idx = rules.findIndex((r) => r.id === target.id);
        if (idx < 0) return;
        const next = [...rules];
        next[idx] = { ...rules[idx], enabled };
        await triggerStore.saveCategory(category, next);
        const cached = this.rowCache.get(target.id);
        if (cached) cached.sig = this.getRowSig(next[idx], false);
      },
      onOpenEditor: (target) => {
        const isNew = this.pendingNewTextDraft?.id === target.id;
        this.options.onOpenEditor(target, isNew, async (saved, wasNew) => {
          await this.upsertAndSave(saved, wasNew);
          this.refreshAll();
        });
      },
      onDeleteRule: async (target, isDraft) => {
        if (isDraft) {
          this.pendingNewTextDraft = null;
          this.render();
          return;
        }
        this.rowCache.delete(target.id);
        await triggerStore.saveCategory(
          category,
          triggerStore.getRules(category).filter((r) => r.id !== target.id)
        );
        this.refreshAll();
      },
      onReorderRule: async (draggedId, beforeId, afterId) => {
        const next = reorderItemsById(
          triggerStore.getRules(category),
          draggedId,
          beforeId,
          afterId
        );
        if (!next) return;
        await triggerStore.saveCategory(category, next);
        this.render();
      },
    };
  }

  render(): void {
    const listEl = this.listEl;
    if (!listEl) return;

    const filtered = filterTriggerRules(
      this.options.triggerStore.getRules(this.options.category),
      this.filter
    );
    const items = [
      ...(this.pendingNewTextDraft ? [{ rule: this.pendingNewTextDraft, isDraft: true }] : []),
      ...filtered.map((rule) => ({ rule, isDraft: false })),
    ];

    if (items.length === 0) {
      listEl.replaceChildren();
      listEl.createDiv({ cls: "struct-latex-empty", text: t("settings.emptyList") });
      return;
    }

    const callbacks = this.buildCallbacks();
    const fragment = createFragment();
    const scratch = createDiv();

    for (const item of items) {
      const sig = this.getRowSig(item.rule, item.isDraft);
      const cached = this.rowCache.get(item.rule.id);
      if (cached && cached.sig === sig) {
        fragment.appendChild(cached.el);
      } else {
        const rowEl = renderTriggerRuleRow(scratch, item.rule, item.isDraft, callbacks);
        this.rowCache.set(item.rule.id, { sig, el: rowEl });
        fragment.appendChild(rowEl);
      }
    }
    listEl.replaceChildren(fragment);
  }
}

/**
 * Mounts a trigger rules section (toolbar, search/filter bar, and cached list) into `parent`.
 */
export function renderTriggerRulesSection(
  parent: HTMLElement,
  options: TriggerSectionCallbacks
): () => void {
  return new TriggerListController(options).mount(parent);
}
