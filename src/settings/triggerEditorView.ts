import { Setting } from "obsidian";
import { t } from "../i18n";
import { cloneTriggerRule, evaluateTriggerPreview, validateTriggerRule } from "../input/triggerEngine";
import { TriggerCategory, TriggerRule } from "../input/triggerTypes";
import { createAsyncActionRunner } from "./ruleActionModals";
import { renderTriggerGuardsFields } from "./ruleEditorFields";

export interface TriggerEditorViewOptions {
  rule: TriggerRule;
  category: TriggerCategory;
  parseAmbiguousBars: boolean;
  isNew: boolean;
  hideHeader?: boolean;
  onSave: (updated: TriggerRule) => Promise<void>;
  onCancel: () => void;
}

/**
 * Renders the full-page editor view for text, regex, and JS jump/delete trigger rules.
 */
export function renderTriggerRuleEditorView(
  container: HTMLElement,
  options: TriggerEditorViewOptions
): () => void {
  container.empty();
  const view = container.createDiv({ cls: "struct-latex-editor-view" });
  const draft = cloneTriggerRule(options.rule);

  if (!options.hideHeader) {
    const typeTitle =
      draft.type === "text"
        ? t("modal.title.text")
        : draft.type === "regex"
          ? t("modal.title.regex")
          : t("modal.title.js");

    const header = view.createDiv({ cls: "struct-latex-editor-header" });
    header
      .createEl("button", { type: "button", cls: "struct-latex-editor-back-btn", text: t("settings.nav.back") })
      .addEventListener("click", options.onCancel);
    header.createEl("h3", {
      cls: "struct-latex-editor-title",
      text: `${options.isNew ? t("modal.newPrefix") : t("modal.editPrefix")}${typeTitle}`,
    });
  }

  new Setting(view).setName(t("modal.ruleName")).addText((ti) =>
    ti.setValue(draft.name).onChange((v) => {
      draft.name = v;
    })
  );
  new Setting(view).setName(t("modal.ruleGroup")).addText((ti) =>
    ti.setValue(draft.group).onChange((v) => {
      draft.group = v.trim() || t("draft.group");
    })
  );

  let refreshPreview = () => {};
  if (draft.type === "text") {
    new Setting(view).setName(t("modal.text.trigger")).addText((ti) =>
      ti.setValue(draft.trigger).onChange((v) => {
        draft.trigger = v;
        refreshPreview();
      })
    );
  } else if (draft.type === "regex") {
    new Setting(view).setName(t("modal.regex.trigger")).addText((ti) =>
      ti
        .setPlaceholder(t("modal.regex.triggerPlaceholder"))
        .setValue(draft.trigger)
        .onChange((v) => {
          draft.trigger = v;
          refreshPreview();
        })
    );
    new Setting(view).setName(t("modal.regex.flags")).addText((ti) =>
      ti
        .setPlaceholder(t("modal.regex.flagsPlaceholder"))
        .setValue(draft.flags ?? "")
        .onChange((v) => {
          draft.flags = v.trim();
          refreshPreview();
        })
    );
    new Setting(view).setName(t("modal.regex.example")).addText((ti) =>
      ti
        .setPlaceholder(t("modal.regex.examplePlaceholder"))
        .setValue(draft.exampleInput ?? "")
        .onChange((v) => {
          draft.exampleInput = v;
          refreshPreview();
        })
    );
  } else {
    new Setting(view)
      .setName(t("modal.js.example"))
      .setDesc(t("modal.js.exampleDesc"))
      .addText((ti) =>
        ti
          .setPlaceholder(t("modal.js.examplePlaceholder"))
          .setValue(draft.exampleInput ?? "")
          .onChange((v) => {
            draft.exampleInput = v;
            refreshPreview();
          })
      );
    view.createDiv({ cls: "struct-latex-js-label", text: t("trigger.modal.js.codeLabel") });
    const editor = view.createEl("textarea", { cls: "struct-latex-js-editor" });
    editor.value = draft.code;
    editor.addEventListener("input", () => {
      draft.code = editor.value;
      refreshPreview();
    });
    const refDetails = view.createEl("details", { cls: "struct-latex-js-ref" });
    refDetails.createEl("summary", { text: t("modals.jsRefSummary") });
    refDetails.createEl("pre", { text: t("trigger.modal.jsRefContent") });
  }

  const previewBox = view.createDiv({ cls: "struct-latex-modal-preview-box" });
  previewBox.createDiv({ cls: "struct-latex-modal-preview-label", text: t("trigger.preview.title") });
  const previewRawEl = previewBox.createDiv({ cls: "struct-latex-modal-preview-raw" });
  refreshPreview = () => {
    const res = evaluateTriggerPreview(draft, options.parseAmbiguousBars);
    if (res.error) {
      previewRawEl.setText(t("modals.previewError", { err: res.error }));
      previewRawEl.addClass("struct-latex-preview-error");
      return;
    }
    previewRawEl.removeClass("struct-latex-preview-error");
    previewRawEl.setText(res.summary);
  };
  refreshPreview();
  renderTriggerGuardsFields(view, draft, refreshPreview);

  const errorEl = view.createDiv({ cls: "struct-latex-modal-error struct-latex-hidden" });

  const footer = view.createDiv({ cls: "struct-latex-editor-footer" });
  footer.createEl("button", { text: t("modal.cancel") }).addEventListener("click", options.onCancel);
  const saveBtn = footer.createEl("button", { cls: "mod-cta", text: t("modal.save") });
  const runSave = createAsyncActionRunner({
    button: saveBtn,
    errEl: errorEl,
    action: () => options.onSave(draft),
    onSuccess: () => {},
  });
  saveBtn.addEventListener("click", () => {
    if (saveBtn.disabled) return;
    const check = validateTriggerRule(draft);
    if (!check.valid) {
      errorEl.removeClass("struct-latex-hidden");
      errorEl.setText(check.errors.join("; "));
      return;
    }
    void runSave();
  });

  return () => {};
}
