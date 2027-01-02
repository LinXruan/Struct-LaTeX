import { App, Setting } from "obsidian";
import { t } from "../i18n";
import { evaluateRulePreview } from "../input/ruleEngine";
import { InputRule, InputRuleHelpers, OutputDialect, RuleScope, TriggerMode } from "../input/types";
import { cloneRule } from "../input/validation";
import { createAsyncActionRunner } from "./ruleActionModals";
import { renderGuardsFields, renderKeybindFields } from "./ruleEditorFields";
import {
  buildPreviewPanel,
  renderJsCodeHeader,
  renderJsReferenceBlock,
  renderSyntaxReferenceBlock,
  showValidationFailure,
} from "./ruleInlinePanels";

export interface RuleEditorViewOptions {
  app?: App;
  rule: InputRule;
  dialect: OutputDialect;
  parseAmbiguousBars: boolean;
  helpers?: InputRuleHelpers | null;
  isNew: boolean;
  hideHeader?: boolean;
  onSave: (updated: InputRule) => Promise<void>;
  onCancel: () => void;
}

interface TypeBodyHooks {
  app?: App;
  getLastPreviewError: () => string | undefined;
  onSyncJsAiLabel?: (syncFn: () => void) => void;
}

function renderTypeBody(
  container: HTMLElement,
  draft: InputRule,
  onRefreshPreview: () => void,
  hooks: TypeBodyHooks
): void {
  if (draft.type === "text") {
    new Setting(container).setName(t("modal.text.trigger")).addText((tInput) =>
      tInput.setValue(draft.trigger).onChange((v) => {
        draft.trigger = v;
        onRefreshPreview();
      })
    );
    new Setting(container)
      .setName(t("modal.text.replace"))
      .setDesc(t("modal.text.replaceDesc"))
      .addText((tInput) =>
        tInput.setValue(draft.replacement).onChange((v) => {
          draft.replacement = v;
          onRefreshPreview();
        })
      );
    renderSyntaxReferenceBlock(container, {
      summary: t("guide.editor.textRefSummary"),
      content: t("guide.editor.textRefContent"),
      app: hooks.app,
    });
    return;
  }

  if (draft.type === "regex") {
    new Setting(container)
      .setName(t("modal.regex.trigger"))
      .addText((tInput) =>
        tInput
          .setPlaceholder(t("modal.regex.triggerPlaceholder"))
          .setValue(draft.trigger)
          .onChange((v) => {
            draft.trigger = v;
            onRefreshPreview();
          })
      );
    new Setting(container)
      .setName(t("modal.regex.flags"))
      .addText((tInput) =>
        tInput
          .setPlaceholder(t("modal.regex.flagsPlaceholder"))
          .setValue(draft.flags ?? "")
          .onChange((v) => {
            draft.flags = v.trim();
            onRefreshPreview();
          })
      );
    new Setting(container)
      .setName(t("modal.regex.replace"))
      .setDesc(t("modal.regex.replaceDesc"))
      .addText((tInput) =>
        tInput.setValue(draft.replacement).onChange((v) => {
          draft.replacement = v;
          onRefreshPreview();
        })
      );
    new Setting(container)
      .setName(t("modal.regex.example"))
      .addText((tInput) =>
        tInput
          .setPlaceholder(t("modal.regex.examplePlaceholder"))
          .setValue(draft.exampleInput ?? "")
          .onChange((v) => {
            draft.exampleInput = v;
            onRefreshPreview();
          })
      );
    renderSyntaxReferenceBlock(container, {
      summary: t("guide.editor.regexRefSummary"),
      content: t("guide.editor.regexRefContent"),
      app: hooks.app,
    });
    return;
  }

  new Setting(container)
    .setName(t("modal.js.example"))
    .setDesc(t("modal.js.exampleDesc"))
    .addText((tInput) =>
      tInput
        .setPlaceholder(t("modal.js.examplePlaceholder"))
        .setValue(draft.exampleInput ?? "")
        .onChange((v) => {
          draft.exampleInput = v;
          onRefreshPreview();
        })
    );

  const syncAiLabel = renderJsCodeHeader(container, draft, {
    app: hooks.app,
    getLastPreviewError: hooks.getLastPreviewError,
  });
  hooks.onSyncJsAiLabel?.(syncAiLabel);

  const editor = container.createEl("textarea", { cls: "struct-latex-js-editor" });
  editor.value = draft.code;
  const syncCode = () => {
    draft.code = editor.value;
    onRefreshPreview();
  };
  editor.addEventListener("input", syncCode);
  editor.addEventListener("keydown", (ev) => {
    if (ev.key === "Tab") {
      ev.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.value = editor.value.slice(0, start) + "  " + editor.value.slice(end);
      editor.selectionStart = editor.selectionEnd = start + 2;
      syncCode();
    }
  });

  renderJsReferenceBlock(container, hooks.app);
}

export function renderRuleEditorView(
  container: HTMLElement,
  options: RuleEditorViewOptions
): () => void {
  container.empty();
  const view = container.createDiv({ cls: "struct-latex-editor-view" });
  const draft = cloneRule(options.rule);

  let disposeKeybinds: () => void = () => {};
  const disposeAll = () => {
    disposeKeybinds();
    disposeKeybinds = () => {};
  };
  const handleCancel = () => {
    disposeAll();
    options.onCancel();
  };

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
      .addEventListener("click", handleCancel);
    header.createEl("h3", {
      cls: "struct-latex-editor-title",
      text: `${options.isNew ? t("modal.newPrefix") : t("modal.editPrefix")}${typeTitle}`,
    });
  }

  new Setting(view).setName(t("modal.ruleName")).addText((tInput) =>
    tInput.setValue(draft.name).onChange((v) => {
      draft.name = v;
    })
  );
  new Setting(view).setName(t("modal.ruleGroup")).addText((tInput) =>
    tInput.setValue(draft.group).onChange((v) => {
      draft.group = v.trim() || t("draft.group");
    })
  );
  new Setting(view).setName(t("modal.scope")).addDropdown((dd) =>
    dd
      .addOption("math", t("modal.scope.math"))
      .addOption("text", t("modal.scope.text"))
      .addOption("any", t("modal.scope.any"))
      .setValue(draft.scope)
      .onChange((v) => {
        draft.scope = v as RuleScope;
      })
  );

  const keybindHost = view.createDiv();
  new Setting(view).setName(t("modal.triggerMode")).addDropdown((dd) =>
    dd
      .addOption("auto", t("modal.triggerMode.auto"))
      .addOption("confirm", t("modal.triggerMode.confirm"))
      .addOption("hotkey", t("modal.triggerMode.hotkey"))
      .setValue(draft.triggerMode)
      .onChange((v) => {
        draft.triggerMode = v as TriggerMode;
        disposeKeybinds();
        disposeKeybinds = renderKeybindFields(keybindHost, draft);
      })
  );
  view.appendChild(keybindHost);
  disposeKeybinds = renderKeybindFields(keybindHost, draft);

  let refreshPreview: () => void = () => {};
  let lastPreviewError: string | undefined;
  let syncJsAiLabel: (() => void) | null = null;
  renderTypeBody(view, draft, () => refreshPreview(), {
    app: options.app,
    getLastPreviewError: () => lastPreviewError,
    onSyncJsAiLabel: (fn) => {
      syncJsAiLabel = fn;
    },
  });
  refreshPreview = buildPreviewPanel(view, draft, options.dialect, (r, d) => {
    const res = evaluateRulePreview(r, d, {
      parseAmbiguousBars: options.parseAmbiguousBars,
      helpers: options.helpers,
    });
    lastPreviewError = res.error;
    syncJsAiLabel?.();
    return res;
  });
  refreshPreview();
  renderGuardsFields(view, draft, () => refreshPreview());

  const errorEl = view.createDiv({ cls: "struct-latex-modal-error struct-latex-hidden" });

  const footer = view.createDiv({ cls: "struct-latex-editor-footer" });
  footer.createEl("button", { text: t("modal.cancel") }).addEventListener("click", handleCancel);
  const saveBtn = footer.createEl("button", { cls: "mod-cta", text: t("modal.save") });
  const runSave = createAsyncActionRunner({
    button: saveBtn,
    errEl: errorEl,
    action: () => options.onSave(draft),
    onSuccess: () => disposeAll(),
  });
  saveBtn.addEventListener("click", () => {
    if (saveBtn.disabled) return;
    if (!showValidationFailure(errorEl, draft)) return;
    void runSave();
  });

  return disposeAll;
}
