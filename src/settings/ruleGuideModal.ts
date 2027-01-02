import { App, Component, MarkdownRenderer, Modal, Notice, setIcon } from "obsidian";
import { getLocale, t } from "../i18n";
import {
  buildAiRulePrompt,
  getJsApiQuickRefMarkdown,
  getRuleGuideMarkdown,
} from "../input/ruleGuide";

export type RuleGuideTab = "full" | "js" | "raw";

export interface RuleGuideModalOptions {
  initialTab?: RuleGuideTab;
  rawPromptOverride?: string;
  selectRawOnOpen?: boolean;
}

export interface IconLabelButtonOptions {
  icon: string;
  label: string;
  cls?: string;
  title?: string;
  onClick: (btn: HTMLButtonElement) => void;
}

export interface CopyWithFeedbackOptions {
  noticeText: string;
  button?: HTMLButtonElement;
  ownerDoc?: Document | null;
  idleIcon?: string;
  idleLabel?: string;
}

const copyResetTimers = new WeakMap<HTMLButtonElement, number>();

/**
 * Renders a compact button with a Lucide icon and label span compatible with copy feedback.
 */
export function createIconLabelButton(
  parent: HTMLElement,
  options: IconLabelButtonOptions
): HTMLButtonElement {
  const btn = parent.createEl("button", {
    type: "button",
    cls: options.cls ? `struct-latex-icon-label-btn ${options.cls}` : "struct-latex-icon-label-btn",
  });
  const iconEl = btn.createSpan({ cls: "struct-latex-btn-icon" });
  setIcon(iconEl, options.icon);
  btn.createSpan({ cls: "struct-latex-btn-label", text: options.label });
  if (options.title) {
    btn.setAttr("title", options.title);
    btn.setAttr("aria-label", options.title);
  }
  btn.addEventListener("click", () => options.onClick(btn));
  return btn;
}

function flashButtonCopied(
  btn: HTMLButtonElement | undefined,
  idleIcon: string,
  idleLabel?: string
): void {
  if (!btn) return;
  const win = btn.ownerDocument?.defaultView ?? window;
  const prevTimer = copyResetTimers.get(btn);
  if (prevTimer !== undefined) win.clearTimeout(prevTimer);

  btn.addClass("is-copied");
  const iconEl = btn.querySelector<HTMLElement>(".struct-latex-btn-icon");
  const labelEl = btn.querySelector<HTMLElement>(".struct-latex-btn-label");
  if (iconEl) setIcon(iconEl, "check");
  if (labelEl) labelEl.setText(t("settings.ruleGuide.copiedShort"));

  const timer = win.setTimeout(() => {
    copyResetTimers.delete(btn);
    btn.removeClass("is-copied");
    if (iconEl) setIcon(iconEl, idleIcon);
    if (labelEl && idleLabel !== undefined) labelEl.setText(idleLabel);
  }, 1600);
  copyResetTimers.set(btn, timer);
}

async function writeToClipboard(text: string, ownerDoc?: Document | null): Promise<boolean> {
  const candidates: Array<Clipboard | undefined> = [];
  const docClip = ownerDoc?.defaultView?.navigator?.clipboard;
  if (docClip) candidates.push(docClip);
  const globalClip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (globalClip && globalClip !== docClip) candidates.push(globalClip);

  for (const clip of candidates) {
    if (!clip?.writeText) continue;
    try {
      await clip.writeText(text);
      return true;
    } catch {
      // Try next clipboard target
    }
  }
  return false;
}

/**
 * Copies `text` to clipboard with checkmark button feedback and Notice; falls back to
 * opening the guide modal's selectable raw textarea when clipboard access is unavailable.
 */
export async function copyTextOrFallbackToGuide(
  app: App | undefined,
  text: string,
  options: CopyWithFeedbackOptions
): Promise<boolean> {
  const copied = await writeToClipboard(text, options.ownerDoc ?? options.button?.ownerDocument);
  if (copied) {
    flashButtonCopied(options.button, options.idleIcon ?? "copy", options.idleLabel);
    new Notice(options.noticeText);
    return true;
  }
  if (app) {
    openRuleGuideModal(app, {
      initialTab: "raw",
      rawPromptOverride: text,
      selectRawOnOpen: true,
    });
    new Notice(t("guide.modal.clipboardFallbackNotice"));
  } else {
    new Notice(t("notice.clipboardCopyFailed"));
  }
  return false;
}

/**
 * One-click helper to copy the localized full AI rule authoring prompt.
 */
export function copyAiRuleGuide(
  app: App | undefined,
  button?: HTMLButtonElement,
  idleIcon = "sparkles",
  idleLabel = t("settings.ruleGuide.copyAiBtn"),
  ownerDoc?: Document | null
): Promise<boolean> {
  return copyTextOrFallbackToGuide(app, buildAiRulePrompt(getLocale()), {
    noticeText: t("guide.modal.copiedAiNotice"),
    button,
    ownerDoc,
    idleIcon,
    idleLabel,
  });
}

class RuleGuideModal extends Modal {
  private readonly mdComponent = new Component();
  private activeTab: RuleGuideTab;
  private bodyEl: HTMLElement | null = null;
  private tabButtons = new Map<RuleGuideTab, HTMLButtonElement>();
  private pendingSelectRaw: boolean;

  constructor(app: App, private readonly options: RuleGuideModalOptions = {}) {
    super(app);
    this.shouldRestoreSelection = false;
    this.activeTab = options.initialTab ?? "full";
    this.pendingSelectRaw = Boolean(options.selectRawOnOpen);
  }

  private getAiPromptText(): string {
    return this.options.rawPromptOverride ?? buildAiRulePrompt(getLocale());
  }

  private syncTabButtons(): void {
    for (const [tab, btn] of this.tabButtons.entries()) {
      const active = tab === this.activeTab;
      btn.toggleClass("is-active", active);
      btn.setAttr("aria-selected", active ? "true" : "false");
    }
  }

  private renderTabBody(): void {
    const bodyEl = this.bodyEl;
    if (!bodyEl) return;
    bodyEl.empty();
    bodyEl.scrollTop = 0;
    this.syncTabButtons();

    if (this.activeTab === "raw") {
      const textarea = bodyEl.createEl("textarea", {
        cls: "struct-latex-js-editor struct-latex-guide-raw",
      });
      textarea.value = this.getAiPromptText();
      textarea.readOnly = true;
      if (this.pendingSelectRaw) {
        this.pendingSelectRaw = false;
        queueMicrotask(() => {
          textarea.focus();
          textarea.select();
        });
      }
      return;
    }

    const locale = getLocale();
    const markdown =
      this.activeTab === "js" ? getJsApiQuickRefMarkdown(locale) : getRuleGuideMarkdown(locale);
    const mdHost = bodyEl.createDiv({ cls: "struct-latex-guide-markdown markdown-rendered" });
    void MarkdownRenderer.render(this.app, markdown, mdHost, "", this.mdComponent);
  }

  onOpen(): void {
    this.mdComponent.load();
    this.modalEl.addClass("struct-latex-guide-modal");
    this.titleEl.setText(t("guide.modal.title"));
    this.contentEl.empty();
    this.tabButtons.clear();

    const tabBar = this.contentEl.createDiv({
      cls: "struct-latex-guide-tabs",
      attr: { role: "tablist" },
    });
    const tabs: ReadonlyArray<{ id: RuleGuideTab; label: string }> = [
      { id: "full", label: t("guide.modal.tabFull") },
      { id: "js", label: t("guide.modal.tabJs") },
      { id: "raw", label: t("guide.modal.tabRaw") },
    ];
    for (const item of tabs) {
      const tabBtn = tabBar.createEl("button", {
        type: "button",
        cls: "struct-latex-guide-tab",
        text: item.label,
        attr: { role: "tab" },
      });
      tabBtn.addEventListener("click", () => {
        if (this.activeTab === item.id) return;
        this.activeTab = item.id;
        this.renderTabBody();
      });
      this.tabButtons.set(item.id, tabBtn);
    }

    this.bodyEl = this.contentEl.createDiv({ cls: "struct-latex-guide-body" });

    const footer = this.contentEl.createDiv({ cls: "struct-latex-guide-footer" });
    const copyDocLabel = t("guide.modal.copyDocBtn");
    createIconLabelButton(footer, {
      icon: "file-text",
      label: copyDocLabel,
      cls: "struct-latex-guide-secondary-btn",
      onClick: (btn) => {
        const docText =
          this.activeTab === "js"
            ? getJsApiQuickRefMarkdown(getLocale())
            : getRuleGuideMarkdown(getLocale());
        const noticeText =
          this.activeTab === "js"
            ? t("guide.modal.copiedJsRefNotice")
            : t("guide.modal.copiedDocNotice");
        void copyTextOrFallbackToGuide(this.app, docText, {
          noticeText,
          button: btn,
          idleIcon: "file-text",
          idleLabel: copyDocLabel,
        });
      },
    });

    const copyAiLabel = t("guide.modal.copyAiBtn");
    createIconLabelButton(footer, {
      icon: "sparkles",
      label: copyAiLabel,
      cls: "mod-cta",
      onClick: (btn) => {
        const noticeText = this.options.rawPromptOverride
          ? t("guide.modal.copiedJsAiNotice")
          : t("guide.modal.copiedAiNotice");
        void copyTextOrFallbackToGuide(this.app, this.getAiPromptText(), {
          noticeText,
          button: btn,
          idleIcon: "sparkles",
          idleLabel: copyAiLabel,
        });
      },
    });

    this.renderTabBody();
  }

  onClose(): void {
    this.mdComponent.unload();
    this.bodyEl = null;
    this.tabButtons.clear();
    this.modalEl.removeClass("struct-latex-guide-modal");
    this.contentEl.empty();
  }
}

export function openRuleGuideModal(app: App, options?: RuleGuideModalOptions): void {
  new RuleGuideModal(app, options).open();
}
