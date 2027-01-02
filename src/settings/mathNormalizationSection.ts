import { Setting, ToggleComponent } from "obsidian";
import { t } from "../i18n";
import {
  MathNormalizationPageSummaryConfig,
  MathNormalizationScope,
} from "../input/types";
import { GeneralSettingsHost } from "./settingGeneralSection";
import { createSettingCard, renderNavRow } from "./settingNavComponents";

/**
 * Formats a concise status summary for the Normalization & Canonical Parsing navigation row.
 */
export function formatMathNormalizationSummary(
  config: MathNormalizationPageSummaryConfig
): string {
  const scope = config.mathNormalizationScope;
  if (scope === "off") {
    return config.parseAmbiguousBars
      ? t("settings.special.normalization.summaryBarsOnly")
      : t("settings.nav.summaryOff");
  }

  const bracelessActive = scope === "visual" ? true : config.normalizeBracelessScripts;
  const count =
    (config.normalizeBlockMathNewlines ? 1 : 0) +
    (config.normalizeInlineMathOuterSpaces ? 1 : 0) +
    (bracelessActive ? 1 : 0);

  return scope === "visual"
    ? t("settings.special.normalization.summaryVisual", { count })
    : t("settings.special.normalization.summaryAll", { count });
}

/**
 * Renders the clickable entry row inside the Special Settings navigation card that navigates
 * into the dedicated Normalization & Canonical Parsing sub-page.
 */
export function renderMathNormalizationNavRow(
  card: HTMLElement,
  host: GeneralSettingsHost,
  onOpen: () => void
): void {
  const anyEnabled =
    host.settings.mathNormalizationScope !== "off" || host.settings.parseAmbiguousBars;
  renderNavRow(card, {
    icon: "wand-2",
    title: t("settings.special.normalization.section"),
    desc: t("settings.special.normalization.navDesc"),
    summary: formatMathNormalizationSummary(host.settings),
    statusDot: anyEnabled ? "on" : "off",
    onClick: onOpen,
  });
}

/**
 * Renders the dedicated Normalization & Canonical Parsing sub-page with an auto-normalization
 * scope card, a collapsible per-rule card, and a persistent canonical parsing card.
 */
export function renderMathNormalizationPage(
  parent: HTMLElement,
  host: GeneralSettingsHost
): void {
  const scopeCard = createSettingCard(
    parent,
    t("settings.special.normalization.autoSection")
  );
  const rulesWrap = parent.createDiv({
    cls: host.settings.mathNormalizationScope === "off" ? "struct-latex-hidden" : "",
  });
  let bracelessSetting: Setting | null = null;
  let bracelessToggle: ToggleComponent | null = null;

  const syncScopeUi = (scope: MathNormalizationScope): void => {
    rulesWrap.toggleClass("struct-latex-hidden", scope === "off");
    const lockedByVisual = scope === "visual";
    bracelessSetting?.setDisabled(lockedByVisual);
    if (bracelessToggle) {
      bracelessToggle.setDisabled(lockedByVisual);
      bracelessToggle.setValue(lockedByVisual ? true : host.settings.normalizeBracelessScripts);
    }
  };

  new Setting(scopeCard)
    .setName(t("settings.special.normalization.scope.name"))
    .setDesc(t("settings.special.normalization.scope.desc"))
    .addDropdown((dd) =>
      dd
        .addOption("visual", t("settings.special.normalization.scope.visual"))
        .addOption("all", t("settings.special.normalization.scope.all"))
        .addOption("off", t("settings.special.normalization.scope.off"))
        .setValue(host.settings.mathNormalizationScope)
        .onChange(async (v) => {
          const scope = v as MathNormalizationScope;
          host.settings.mathNormalizationScope = scope;
          syncScopeUi(scope);
          await host.saveSettings();
        })
    );

  const rulesCard = createSettingCard(rulesWrap, t("settings.special.normalization.rulesSection"));

  new Setting(rulesCard)
    .setName(t("settings.special.normalization.blockNewlines.name"))
    .setDesc(t("settings.special.normalization.blockNewlines.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.normalizeBlockMathNewlines).onChange(async (v) => {
        host.settings.normalizeBlockMathNewlines = v;
        await host.saveSettings();
      })
    );

  new Setting(rulesCard)
    .setName(t("settings.special.normalization.inlineOuterSpaces.name"))
    .setDesc(t("settings.special.normalization.inlineOuterSpaces.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.normalizeInlineMathOuterSpaces).onChange(async (v) => {
        host.settings.normalizeInlineMathOuterSpaces = v;
        await host.saveSettings();
      })
    );

  bracelessSetting = new Setting(rulesCard)
    .setName(t("settings.special.normalization.bracelessScripts.name"))
    .setDesc(t("settings.special.normalization.bracelessScripts.desc"))
    .addToggle((toggle) => {
      bracelessToggle = toggle;
      toggle.onChange(async (v) => {
        if (host.settings.mathNormalizationScope !== "all") return;
        host.settings.normalizeBracelessScripts = v;
        await host.saveSettings();
      });
    });

  syncScopeUi(host.settings.mathNormalizationScope);

  const parsingCard = createSettingCard(
    parent,
    t("settings.special.normalization.parsingSection")
  );

  new Setting(parsingCard)
    .setName(t("settings.special.parseAmbiguousBars.name"))
    .setDesc(t("settings.special.parseAmbiguousBars.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.parseAmbiguousBars).onChange(async (v) => {
        host.settings.parseAmbiguousBars = v;
        await host.saveSettings();
        host.onSpecialSettingsChanged?.([
          "oddBars",
          "rainbowBrackets",
          "visualMath",
          "inlineMathPreview",
          "blockMathPreview",
        ]);
      })
    );
}
