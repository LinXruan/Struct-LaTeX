import { App, Platform, PluginManifest, setIcon, Setting } from "obsidian";
import { EditorRefreshScope } from "../editor/editorRefresh";
import { t } from "../i18n";
import { keyboardEventToCombo, normalizeKeyCombo, resolveFeatureKeybind } from "../input/keybindUtils";
import { TriggerCategory, TriggerRule } from "../input/triggerTypes";
import { DEFAULT_PLUGIN_SETTINGS, OutputDialect, PluginSettings } from "../input/types";
import { attachKeyRecorder } from "./ruleInlinePanels";
import { createIconLabelButton } from "./ruleGuideModal";
import { createSettingCard } from "./settingNavComponents";
import { renderTriggerRulesSection } from "./settingTriggerList";
import { TriggerStore } from "./triggerStore";

export type { EditorRefreshScope };
export type SettingsSubPage = "input" | "delete" | "jump" | "visualMath" | "special" | "about";
export type SettingsPage = "home" | SettingsSubPage;

export interface GeneralSettingsHost {
  app: App;
  manifest?: PluginManifest;
  settings: PluginSettings;
  ruleStore?: { getRules(): readonly unknown[] };
  triggerStore?: TriggerStore;
  saveSettings(): Promise<void>;
  syncLocale(): void;
  onLanguageUpdated?: () => Promise<void>;
  onSpecialSettingsChanged?: (scopes?: readonly EditorRefreshScope[]) => void;
}

export interface KeybindFeaturePageOptions {
  category: TriggerCategory;
  app?: App;
  triggerStore?: TriggerStore;
  toggleName: string;
  toggleDesc: string;
  enabled: boolean;
  onToggle: (enabled: boolean) => Promise<void>;
  keybindValue: string;
  defaultKeybind: string;
  allowEmpty?: boolean;
  keybindPlaceholder?: string;
  onKeybindCommit: (normalized: string) => Promise<void>;
  onOpenTriggerEditor?: (
    rule: TriggerRule,
    category: TriggerCategory,
    isNew: boolean,
    onSaved: (rule: TriggerRule, isNew: boolean) => Promise<void>
  ) => void;
}

export interface SmartInputGuideActions {
  onOpenGuide: () => void;
  onCopyAiPrompt: (btn: HTMLButtonElement) => void;
}

/**
 * Renders the top Smart Input toggle, output dialect, and rule authoring guide card.
 */
export function renderSmartInputSettings(
  parent: HTMLElement,
  host: GeneralSettingsHost,
  onDialectChanged: () => void,
  guideActions?: SmartInputGuideActions
): void {
  const card = createSettingCard(parent);

  new Setting(card)
    .setName(t("settings.smartInput.name"))
    .setDesc(t("settings.smartInput.desc"))
    .addToggle((tToggle) =>
      tToggle.setValue(host.settings.smartInputEnabled).onChange(async (v) => {
        host.settings.smartInputEnabled = v;
        await host.saveSettings();
      })
    );

  new Setting(card)
    .setName(t("settings.dialect.name"))
    .setDesc(t("settings.dialect.desc"))
    .addDropdown((dd) =>
      dd
        .addOption("latex", t("settings.dialect.latex"))
        .addOption("unicode", t("settings.dialect.unicode"))
        .addOption("raw", t("settings.dialect.raw"))
        .setValue(host.settings.outputDialect)
        .onChange(async (v) => {
          host.settings.outputDialect = v as OutputDialect;
          await host.saveSettings();
          onDialectChanged();
        })
    );

  if (guideActions) {
    const guideSetting = new Setting(card)
      .setName(t("settings.ruleGuide.name"))
      .setDesc(t("settings.ruleGuide.desc"))
      .setClass("struct-latex-guide-setting");

    createIconLabelButton(guideSetting.controlEl, {
      icon: "book-open",
      label: t("settings.ruleGuide.openBtn"),
      cls: "struct-latex-guide-card-btn",
      onClick: () => guideActions.onOpenGuide(),
    });
    createIconLabelButton(guideSetting.controlEl, {
      icon: "sparkles",
      label: t("settings.ruleGuide.copyAiBtn"),
      cls: "struct-latex-guide-card-btn is-accent",
      onClick: (btn) => guideActions.onCopyAiPrompt(btn),
    });
  }
}

export interface KeybindDraftValidation {
  valid: boolean;
  normalized: string | null;
}

export interface KeybindCommitResolution {
  value: string;
  changed: boolean;
  valid: boolean;
}

/**
 * Validates live keybind input without mutating persisted state.
 */
export function validateKeybindDraft(raw: string, allowEmpty: boolean): KeybindDraftValidation {
  const trimmed = raw.trim();
  if (!trimmed) {
    return allowEmpty ? { valid: true, normalized: "" } : { valid: false, normalized: null };
  }
  const normalized = normalizeKeyCombo(trimmed);
  return normalized ? { valid: true, normalized } : { valid: false, normalized: null };
}

/**
 * Resolves a keybind commit on blur/explicit action, rolling back invalid input to `lastValid`.
 */
export function resolveKeybindCommit(
  raw: string,
  lastValid: string,
  allowEmpty: boolean
): KeybindCommitResolution {
  const check = validateKeybindDraft(raw, allowEmpty);
  if (!check.valid || check.normalized === null) {
    return { value: lastValid, changed: false, valid: false };
  }
  return { value: check.normalized, changed: check.normalized !== lastValid, valid: true };
}

/**
 * Renders the grouped feature settings card (toggle, keybind)
 * followed by its input trigger rules list.
 */
export function renderKeybindFeaturePage(parent: HTMLElement, options: KeybindFeaturePageOptions): () => void {
  const card = createSettingCard(parent);
  const allowEmpty = Boolean(options.allowEmpty);

  new Setting(card)
    .setName(options.toggleName)
    .setDesc(options.toggleDesc)
    .addToggle((toggle) => toggle.setValue(options.enabled).onChange(async (v) => options.onToggle(v)));

  let inputEl: HTMLInputElement | null = null;
  let lastValid =
    allowEmpty && options.keybindValue.trim().length === 0
      ? ""
      : resolveFeatureKeybind(options.keybindValue, options.defaultKeybind);

  const keySetting = new Setting(card)
    .setName(t("settings.keybind.name"))
    .setDesc(t("settings.keybind.desc"))
    .setClass("struct-latex-keybind-setting")
    .addText((text) => {
      text.setPlaceholder(options.keybindPlaceholder ?? options.defaultKeybind).setValue(lastValid);
      inputEl = text.inputEl;
      inputEl.addClass("struct-latex-keybind-input");
      text.onChange((val) => {
        const check = validateKeybindDraft(val, allowEmpty);
        setError(check.valid ? null : t("settings.keybind.invalid"));
      });
    });

  const errEl = parent.createDiv({ cls: "struct-latex-field-error struct-latex-hidden" });

  const setError = (msg: string | null) => {
    if (!msg) {
      errEl.empty();
      errEl.addClass("struct-latex-hidden");
      return;
    }
    errEl.removeClass("struct-latex-hidden");
    errEl.setText(msg);
  };
  const commitExplicit = async (raw: string) => {
    const res = resolveKeybindCommit(raw, lastValid, allowEmpty);
    if (inputEl) inputEl.value = res.value;
    setError(null);
    if (res.valid && res.changed) {
      lastValid = res.value;
      await options.onKeybindCommit(res.value);
    }
  };
  if (inputEl) {
    const el: HTMLInputElement = inputEl;
    el.addEventListener("blur", () => {
      void commitExplicit(el.value);
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        el.blur();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        el.value = lastValid;
        setError(null);
        el.blur();
      }
    });
  }

  const recBtn = keySetting.controlEl.createEl("button", {
    type: "button",
    cls: "struct-latex-keybind-rec-btn",
    text: t("settings.keybind.recordShort"),
  });
  const disposeRecorder = attachKeyRecorder(
    recBtn,
    Platform.isMacOS,
    (combo) => void commitExplicit(combo),
    keyboardEventToCombo,
    false,
    t("settings.keybind.recordShort")
  );

  const resetBtn = keySetting.controlEl.createEl("button", {
    type: "button",
    cls: "clickable-icon struct-latex-keybind-reset-btn",
  });
  setIcon(resetBtn, "rotate-ccw");
  const resetTip = t("settings.keybind.resetTooltip");
  resetBtn.setAttr("aria-label", resetTip);
  resetBtn.setAttr("title", resetTip);
  resetBtn.addEventListener("click", () => {
    disposeRecorder();
    void commitExplicit(options.defaultKeybind);
  });

  let disposeTriggerList = () => {};
  if (options.triggerStore && options.onOpenTriggerEditor && options.app) {
    const openEditor = options.onOpenTriggerEditor;
    disposeTriggerList = renderTriggerRulesSection(parent, {
      app: options.app,
      category: options.category,
      triggerStore: options.triggerStore,
      onOpenEditor: (rule, isNew, onSaved) => openEditor(rule, options.category, isNew, onSaved),
    });
  }

  return () => {
    disposeRecorder();
    disposeTriggerList();
  };
}

export function renderFeatureCategoryPage(
  parent: HTMLElement,
  _category: "delete",
  host: GeneralSettingsHost,
  onOpenTriggerEditor?: KeybindFeaturePageOptions["onOpenTriggerEditor"]
): () => void {
  return renderKeybindFeaturePage(parent, {
    category: "delete",
    app: host.app,
    triggerStore: host.triggerStore,
    toggleName: t("settings.smartBackspace.name"),
    toggleDesc: t("settings.smartBackspace.desc"),
    enabled: host.settings.smartBackspaceEnabled,
    onToggle: async (v) => {
      host.settings.smartBackspaceEnabled = v;
      await host.saveSettings();
    },
    keybindValue: host.settings.smartBackspaceKey,
    defaultKeybind: DEFAULT_PLUGIN_SETTINGS.smartBackspaceKey,
    onKeybindCommit: async (normalized) => {
      host.settings.smartBackspaceKey = normalized;
      await host.saveSettings();
    },
    onOpenTriggerEditor,
  });
}
