import { App, Notice } from "obsidian";
import { getLocale, t } from "../i18n";
import { buildJsRuleAiPrompt, hasCustomJsDraftContext } from "../input/ruleGuide";
import { InputRule, JsInputRule, OutputDialect } from "../input/types";
import { validateRule } from "../input/validation";
import { invalidateMathPreview, renderMathPreviewNow } from "./mathPreview";
import {
  copyAiRuleGuide,
  copyTextOrFallbackToGuide,
  createIconLabelButton,
  openRuleGuideModal,
} from "./ruleGuideModal";

let activeRecorderStop: (() => void) | null = null;

/**
 * Stops whichever key recorder is currently active across the settings UI.
 */
export function cancelActiveKeyRecorder(): void {
  activeRecorderStop?.();
}

export function buildPreviewPanel(
  parentEl: HTMLElement,
  rule: InputRule,
  dialect: OutputDialect,
  evaluatePreview: (r: InputRule, d: OutputDialect) => { tex: string; rawOutput: string; error?: string }
): () => void {
  const box = parentEl.createDiv({ cls: "struct-latex-modal-preview-box" });
  box.createDiv({ cls: "struct-latex-modal-preview-label", text: t("modals.previewTitle") });
  const rawEl = box.createDiv({ cls: "struct-latex-modal-preview-raw" });
  const mathEl = box.createDiv({ cls: "struct-latex-modal-preview-math" });

  return () => {
    const res = evaluatePreview(rule, dialect);
    if (res.error) {
      rawEl.setText(t("modals.previewError", { err: res.error }));
      rawEl.addClass("struct-latex-preview-error");
      invalidateMathPreview(mathEl);
      mathEl.empty();
      return;
    }
    rawEl.removeClass("struct-latex-preview-error");
    rawEl.setText(t("modals.previewOutput", { out: res.rawOutput }));
    renderMathPreviewNow(mathEl, res);
  };
}

export function renderJsCodeHeader(
  parentEl: HTMLElement,
  draft: JsInputRule,
  options: { app?: App; getLastPreviewError: () => string | undefined }
): () => void {
  const codeHeader = parentEl.createDiv({ cls: "struct-latex-js-header" });
  codeHeader.createDiv({
    cls: "struct-latex-js-label",
    text: t("modal.js.codeLabel"),
  });
  if (!options.app) return () => {};

  const app = options.app;
  const headerActions = codeHeader.createDiv({ cls: "struct-latex-js-header-actions" });
  createIconLabelButton(headerActions, {
    icon: "book-open",
    label: t("guide.editor.openDocBtn"),
    cls: "struct-latex-guide-inline-btn",
    onClick: () => openRuleGuideModal(app, { initialTab: "js" }),
  });

  const getCopyLabel = () =>
    hasCustomJsDraftContext(draft, options.getLastPreviewError())
      ? t("guide.editor.copyJsDraftAiBtn")
      : t("guide.editor.copyJsAiBtn");

  const copyAiBtn = createIconLabelButton(headerActions, {
    icon: "sparkles",
    label: getCopyLabel(),
    cls: "struct-latex-guide-inline-btn is-accent",
    onClick: (btn) => {
      const label = getCopyLabel();
      const prompt = buildJsRuleAiPrompt(getLocale(), draft, options.getLastPreviewError());
      void copyTextOrFallbackToGuide(app, prompt, {
        noticeText: t("guide.modal.copiedJsAiNotice"),
        button: btn,
        idleIcon: "sparkles",
        idleLabel: label,
      });
    },
  });

  return () => {
    if (copyAiBtn.hasClass("is-copied")) return;
    const labelEl = copyAiBtn.querySelector<HTMLElement>(".struct-latex-btn-label");
    if (labelEl) labelEl.setText(getCopyLabel());
  };
}

export function renderJsReferenceBlock(parentEl: HTMLElement, app?: App): void {
  const details = parentEl.createEl("details", { cls: "struct-latex-js-ref" });
  details.createEl("summary", { text: t("modals.jsRefSummary") });
  const refText = t("modals.jsRefContent");
  details.createEl("pre", { text: refText });
  if (app) {
    const actions = details.createDiv({ cls: "struct-latex-ref-actions" });
    createIconLabelButton(actions, {
      icon: "copy",
      label: t("guide.editor.copyRefTooltip"),
      cls: "struct-latex-guide-inline-btn",
      onClick: (btn) => {
        void copyTextOrFallbackToGuide(app, refText, {
          noticeText: t("guide.modal.copiedJsRefNotice"),
          button: btn,
          idleIcon: "copy",
          idleLabel: t("guide.editor.copyRefTooltip"),
        });
      },
    });
    createIconLabelButton(actions, {
      icon: "book-open",
      label: t("guide.editor.openDocBtn"),
      cls: "struct-latex-guide-inline-btn",
      onClick: () => openRuleGuideModal(app, { initialTab: "js" }),
    });
  }
}

export function renderSyntaxReferenceBlock(
  parentEl: HTMLElement,
  options: { summary: string; content: string; app?: App }
): void {
  const details = parentEl.createEl("details", { cls: "struct-latex-js-ref" });
  details.createEl("summary", { text: options.summary });
  details.createEl("pre", { text: options.content });
  if (options.app) {
    const app = options.app;
    const actions = details.createDiv({ cls: "struct-latex-ref-actions" });
    createIconLabelButton(actions, {
      icon: "book-open",
      label: t("guide.editor.openDocBtn"),
      cls: "struct-latex-guide-inline-btn",
      onClick: () => openRuleGuideModal(app),
    });
    createIconLabelButton(actions, {
      icon: "sparkles",
      label: t("settings.ruleGuide.copyAiBtn"),
      cls: "struct-latex-guide-inline-btn is-accent",
      onClick: (btn) => {
        void copyAiRuleGuide(app, btn);
      },
    });
  }
}

export function attachKeyRecorder(
  btnEl: HTMLButtonElement,
  isMac: boolean,
  onCaptured: (combo: string) => void,
  comboConverter: (ev: KeyboardEvent, isMac: boolean) => string | null,
  twoStep = false,
  idleText?: string
): () => void {
  let recording = false;
  let step1: string | null = null;
  let cleanup: (() => void) | null = null;
  const idleLabel = () => idleText ?? (twoStep ? t("fields.recordChord") : t("fields.recordKey"));

  const cancelSelf = () => stop(idleLabel());

  const stop = (label: string) => {
    if (activeRecorderStop === cancelSelf) {
      activeRecorderStop = null;
    }
    recording = false;
    step1 = null;
    btnEl.setText(label);
    btnEl.removeClass("mod-cta");
    cleanup?.();
    cleanup = null;
  };

  btnEl.addEventListener("click", () => {
    if (recording) {
      cancelSelf();
      return;
    }
    activeRecorderStop?.();
    recording = true;
    step1 = null;
    activeRecorderStop = cancelSelf;
    btnEl.addClass("mod-cta");
    btnEl.setText(twoStep ? t("modals.rec.pressChord") : t("modals.rec.pressKey"));

    const onKey = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === "Escape") {
        cancelSelf();
        return;
      }
      const combo = comboConverter(ev, isMac);
      if (!combo) return;

      if (twoStep && !step1) {
        step1 = combo;
        btnEl.setText(t("modals.rec.pressSecond", { key: combo }));
        return;
      }
      const finalHotkey = step1 ? `${step1} ${combo}` : combo;
      cancelSelf();
      onCaptured(finalHotkey);
    };

    const win = btnEl.ownerDocument.defaultView ?? window;
    win.addEventListener("keydown", onKey, true);
    win.addEventListener("blur", cancelSelf);
    cleanup = () => {
      win.removeEventListener("keydown", onKey, true);
      win.removeEventListener("blur", cancelSelf);
    };
  });

  return () => {
    if (recording) {
      cancelSelf();
    } else {
      cleanup?.();
      cleanup = null;
    }
  };
}

export function showValidationFailure(errorBanner: HTMLElement, rule: InputRule): boolean {
  const res = validateRule(rule);
  if (res.valid) {
    errorBanner.empty();
    errorBanner.addClass("struct-latex-hidden");
    return true;
  }
  errorBanner.removeClass("struct-latex-hidden");
  errorBanner.setText(res.errors.join("; "));
  return false;
}

export async function copyTextareaContent(textarea: HTMLTextAreaElement): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(textarea.value);
      new Notice(t("modals.json.copiedNotice"));
      return;
    } catch {
      // Fall back to highlighting the textarea so the user can copy manually
    }
  }
  textarea.focus();
  textarea.select();
}
