import { App, Notice } from "obsidian";
import { t } from "../i18n";
import {
  ParsedRuleImportPayload,
  parseRuleImportPayload,
  RuleImportMode,
  summarizeMergeImport,
} from "../input/ruleGuide";
import { InputRule } from "../input/types";
import { ActionModalBase, createAsyncActionRunner } from "./ruleActionModals";
import { copyAiRuleGuide, createIconLabelButton, openRuleGuideModal } from "./ruleGuideModal";

export interface RuleImportResult {
  readonly mode: RuleImportMode;
  readonly added: number;
  readonly updated: number;
  readonly total: number;
}

export interface RuleImportModalOptions {
  readonly existingRules: readonly InputRule[];
  readonly onImport: (raw: string, mode: RuleImportMode) => Promise<RuleImportResult>;
}

function formatRuleBreakdown(counts: ParsedRuleImportPayload["counts"]): string {
  const parts: string[] = [];
  if (counts.text > 0) parts.push(`${counts.text} ${t("badge.type.text")}`);
  if (counts.regex > 0) parts.push(`${counts.regex} ${t("badge.type.regex")}`);
  if (counts.js > 0) parts.push(`${counts.js} ${t("badge.type.js")}`);
  return parts.join(" · ") || "0";
}

class RuleImportModal extends ActionModalBase {
  private selectedMode: RuleImportMode = "merge";

  constructor(app: App, private readonly options: RuleImportModalOptions) {
    super(app, t("modals.json.importTitle"));
  }

  protected renderModalBody(contentEl: HTMLElement): void {
    const helperBar = contentEl.createDiv({ cls: "struct-latex-import-guide-bar" });
    helperBar.createSpan({ cls: "struct-latex-import-guide-text", text: t("import.helperPrefix") });
    const helperActions = helperBar.createDiv({ cls: "struct-latex-import-guide-actions" });
    createIconLabelButton(helperActions, {
      icon: "sparkles",
      label: t("settings.ruleGuide.copyAiBtn"),
      cls: "struct-latex-guide-inline-btn is-accent",
      onClick: (btn) => {
        void copyAiRuleGuide(this.app, btn);
      },
    });
    createIconLabelButton(helperActions, {
      icon: "book-open",
      label: t("settings.ruleGuide.openBtn"),
      cls: "struct-latex-guide-inline-btn",
      onClick: () => openRuleGuideModal(this.app),
    });

    const modeRow = contentEl.createDiv({ cls: "struct-latex-import-mode-row" });
    modeRow.createSpan({ cls: "struct-latex-import-mode-label", text: t("import.modeLabel") });
    const modeSwitch = modeRow.createDiv({ cls: "struct-latex-import-mode-switch" });
    const mergeBtn = modeSwitch.createEl("button", {
      type: "button",
      cls: "struct-latex-import-mode-btn is-active",
      text: t("import.modeMerge"),
    });
    const replaceBtn = modeSwitch.createEl("button", {
      type: "button",
      cls: "struct-latex-import-mode-btn",
      text: t("import.modeReplace"),
    });

    const textarea = contentEl.createEl("textarea", {
      cls: "struct-latex-js-editor struct-latex-json-transfer",
    });
    textarea.placeholder = t("import.placeholderSmart");

    const previewEl = contentEl.createDiv({ cls: "struct-latex-import-preview" });
    const errEl = contentEl.createDiv({ cls: "struct-latex-modal-error struct-latex-hidden" });

    const footer = contentEl.createDiv({ cls: "struct-latex-modal-footer" });
    footer
      .createEl("button", { type: "button", text: t("modal.cancel") })
      .addEventListener("click", () => this.close());
    const importBtn = footer.createEl("button", {
      type: "button",
      cls: "mod-cta",
      text: t("import.submitMergeBtn"),
    });

    let effectiveMode: RuleImportMode = "merge";
    let lastResult: RuleImportResult | null = null;

    const syncPreviewAndControls = () => {
      errEl.addClass("struct-latex-hidden");
      const raw = textarea.value;
      if (raw.trim().length === 0) {
        effectiveMode = this.selectedMode;
        replaceBtn.disabled = false;
        replaceBtn.removeAttribute("title");
        mergeBtn.toggleClass("is-active", effectiveMode === "merge");
        replaceBtn.toggleClass("is-active", effectiveMode === "replace");
        previewEl.removeClass("is-valid");
        previewEl.removeClass("is-warning");
        previewEl.removeClass("is-error");
        previewEl.setText(t("import.hintEmpty"));
        importBtn.setText(
          effectiveMode === "merge" ? t("import.submitMergeBtn") : t("import.submitReplaceBtn")
        );
        importBtn.toggleClass("mod-warning", effectiveMode === "replace");
        importBtn.toggleClass("mod-cta", effectiveMode === "merge");
        return;
      }

      const parsed = parseRuleImportPayload(raw);
      if (!parsed.ok) {
        effectiveMode = this.selectedMode;
        replaceBtn.disabled = false;
        mergeBtn.toggleClass("is-active", effectiveMode === "merge");
        replaceBtn.toggleClass("is-active", effectiveMode === "replace");
        previewEl.removeClass("is-valid");
        previewEl.removeClass("is-warning");
        previewEl.addClass("is-error");
        previewEl.setText(parsed.errors.slice(0, 2).join("；"));
        importBtn.setText(
          effectiveMode === "merge" ? t("import.submitMergeBtn") : t("import.submitReplaceBtn")
        );
        importBtn.toggleClass("mod-warning", effectiveMode === "replace");
        importBtn.toggleClass("mod-cta", effectiveMode === "merge");
        return;
      }

      const mergeOnly = parsed.payload.sourceKind !== "file";
      effectiveMode = mergeOnly ? "merge" : this.selectedMode;
      replaceBtn.disabled = mergeOnly;
      if (mergeOnly) {
        replaceBtn.setAttr("title", t("import.mergeOnlyHint"));
      } else {
        replaceBtn.removeAttribute("title");
      }
      mergeBtn.toggleClass("is-active", effectiveMode === "merge");
      replaceBtn.toggleClass("is-active", effectiveMode === "replace");

      const breakdown = formatRuleBreakdown(parsed.payload.counts);
      previewEl.removeClass("is-error");
      previewEl.removeClass("is-valid");
      previewEl.removeClass("is-warning");
      if (effectiveMode === "merge") {
        const mergeSummary = summarizeMergeImport(this.options.existingRules, parsed.payload.rules);
        previewEl.addClass("is-valid");
        previewEl.setText(
          t("import.previewMerge", {
            count: parsed.payload.rules.length,
            breakdown,
            added: mergeSummary.addedCount,
            updated: mergeSummary.updatedCount,
            preserved: mergeSummary.preservedCount,
          })
        );
        importBtn.setText(t("import.submitMergeBtn"));
        importBtn.removeClass("mod-warning");
        importBtn.addClass("mod-cta");
      } else {
        previewEl.addClass("is-warning");
        previewEl.setText(
          t("import.previewReplace", {
            count: parsed.payload.rules.length,
            breakdown,
            existing: this.options.existingRules.length,
          })
        );
        importBtn.setText(t("import.submitReplaceBtn"));
        importBtn.removeClass("mod-cta");
        importBtn.addClass("mod-warning");
      }
    };

    mergeBtn.addEventListener("click", () => {
      this.selectedMode = "merge";
      syncPreviewAndControls();
    });
    replaceBtn.addEventListener("click", () => {
      if (replaceBtn.disabled) return;
      this.selectedMode = "replace";
      syncPreviewAndControls();
    });
    textarea.addEventListener("input", syncPreviewAndControls);
    syncPreviewAndControls();

    const runImport = createAsyncActionRunner({
      button: importBtn,
      errEl,
      action: async () => {
        lastResult = await this.options.onImport(textarea.value, effectiveMode);
      },
      onSuccess: () => {
        if (lastResult?.mode === "merge") {
          new Notice(
            t("import.mergedNotice", {
              added: lastResult.added,
              updated: lastResult.updated,
              total: lastResult.total,
            })
          );
        } else if (lastResult) {
          new Notice(t("import.replacedNotice", { total: lastResult.total }));
        } else {
          new Notice(t("modals.json.importedNotice"));
        }
        this.close();
      },
    });
    importBtn.addEventListener("click", () => {
      void runImport();
    });

    queueMicrotask(() => textarea.focus());
  }
}

export function openRuleImportModal(app: App, options: RuleImportModalOptions): void {
  new RuleImportModal(app, options).open();
}
