import { App } from "obsidian";
import { getLocale, t } from "../i18n";
import { InputRule } from "../input/types";
import { openConfirmResetModal, openExportJsonModal } from "./ruleActionModals";
import { createDraftRule } from "./ruleFilter";
import { copyAiRuleGuide, openRuleGuideModal } from "./ruleGuideModal";
import { openRuleImportModal } from "./ruleImportModal";
import { GeneralSettingsHost, renderSmartInputSettings } from "./settingGeneralSection";
import { RuleListController } from "./settingRuleList";
import { renderRuleSectionToolbar, ToolbarHandle } from "./settingToolbar";
import { RuleStore } from "./ruleStore";

export interface SmartInputPageHost extends GeneralSettingsHost {
  app: App;
  ruleStore: RuleStore;
}

/**
 * Coordinates the Smart Input subpage (general toggle/dialect card, toolbar with
 * filter/import/export/reset actions, and cached `RuleListController`), matching the
 * modular page architecture of `delete`, `jump`, `special`, and `about`.
 */
export class SmartInputPageController {
  private readonly ruleList: RuleListController;
  private toolbarHandle: ToolbarHandle | null = null;

  constructor(
    private readonly host: SmartInputPageHost,
    private readonly onOpenRuleEditor: (rule: InputRule, isNew: boolean) => void
  ) {
    this.ruleList = new RuleListController({
      ruleStore: host.ruleStore,
      getDialect: () => host.settings.outputDialect,
      getParseAmbiguousBars: () => host.settings.parseAmbiguousBars,
      onOpenEditor: (rule, isNew) => this.onOpenRuleEditor(rule, isNew),
      onRulesChanged: () => this.refreshAfterMutation(),
    });
  }

  async saveRule(rule: InputRule, isNew: boolean): Promise<void> {
    await this.ruleList.upsertAndSaveRule(rule, isNew);
    this.refreshAfterMutation();
  }

  refreshAfterMutation(): void {
    this.toolbarHandle?.syncRulesMeta(this.host.ruleStore.getRules());
    this.ruleList.pruneCache();
    this.ruleList.render();
  }

  clearPendingDraft(): void {
    this.ruleList.clearPendingDraft();
  }

  destroy(): void {
    this.toolbarHandle?.destroy();
    this.ruleList.destroy();
    this.toolbarHandle = null;
  }

  render(container: HTMLElement, deferAfterEnter?: (cb: () => void) => void): () => void {
    renderSmartInputSettings(
      container,
      this.host,
      () => {
        this.ruleList.clearCache();
        this.ruleList.render();
      },
      {
        onOpenGuide: () => openRuleGuideModal(this.host.app),
        onCopyAiPrompt: (btn) => {
          void copyAiRuleGuide(this.host.app, btn);
        },
      }
    );

    const loadErr = this.host.ruleStore.getLoadError();
    if (loadErr) {
      container.createDiv({
        cls: "struct-latex-modal-error",
        text: t("settings.loadError", { err: loadErr }),
      });
    }

    this.toolbarHandle?.destroy();
    this.toolbarHandle = renderRuleSectionToolbar(container, {
      title: t("settings.addRule.name"),
      rules: this.host.ruleStore.getRules(),
      filter: this.ruleList.filter,
      onFilterChanged: () => this.ruleList.render(),
      onAddText: () => this.ruleList.startNewTextDraft(),
      onAddRegex: () => this.onOpenRuleEditor(createDraftRule("regex"), true),
      onAddJs: () => this.onOpenRuleEditor(createDraftRule("js"), true),
      extraAddMenuItems: [
        { separator: true },
        {
          title: t("settings.ruleGuide.addMenuCopyAi"),
          icon: "sparkles",
          onSelect: () => {
            void copyAiRuleGuide(this.host.app, undefined, undefined, undefined, container.ownerDocument);
          },
        },
        {
          title: t("settings.ruleGuide.addMenuOpenDoc"),
          icon: "book-open",
          onSelect: () => openRuleGuideModal(this.host.app),
        },
      ],
      onExport: () =>
        openExportJsonModal(this.host.app, t("modals.json.exportTitle"), this.host.ruleStore.exportJson()),
      onImport: () =>
        openRuleImportModal(this.host.app, {
          existingRules: this.host.ruleStore.getRules(),
          onImport: async (raw, mode) => {
            const res = await this.host.ruleStore.importRules(raw, mode);
            this.clearPendingDraft();
            this.refreshAfterMutation();
            return res;
          },
        }),
      onReset: () =>
        openConfirmResetModal(
          this.host.app,
          t("modals.reset.title"),
          t("modals.reset.body"),
          t("modals.reset.confirm"),
          t("modals.reset.doneNotice"),
          async () => {
            await this.host.ruleStore.resetToDefaults(getLocale());
            this.clearPendingDraft();
            this.refreshAfterMutation();
          }
        ),
    });

    this.ruleList.setContainer(container.createDiv({ cls: "struct-latex-rule-list" }));
    if (deferAfterEnter) {
      this.ruleList.setPreviewsPaused(true);
      this.ruleList.render({ initialSyncLimit: 12, deferRest: true });
      deferAfterEnter(() => {
        this.ruleList.flushDeferredRender();
        this.ruleList.setPreviewsPaused(false);
      });
    } else {
      this.ruleList.setPreviewsPaused(false);
      this.ruleList.render();
    }

    return () => this.destroy();
  }
}
