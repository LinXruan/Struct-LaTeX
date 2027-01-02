import { Setting } from "obsidian";
import { t } from "../i18n";
import { AutoSizeParensMode, BracketSettingsConfig } from "../input/types";
import { renderRainbowBracketsSection } from "./rainbowColorSection";
import { GeneralSettingsHost } from "./settingGeneralSection";
import { createSettingCard, renderNavRow } from "./settingNavComponents";

/**
 * Formats a concise status summary for the Bracket Behavior & Appearance navigation row.
 */
export function formatBracketSettingsSummary(config: BracketSettingsConfig): string {
  const { autoSizeParens: mode, rainbowBracketsEnabled: rainbowOn } = config;
  if (mode === "off") {
    return rainbowOn
      ? t("settings.special.brackets.summaryRainbowOnly")
      : t("settings.nav.summaryOff");
  }

  if (rainbowOn) {
    if (mode === "shrink") return t("settings.special.brackets.summaryShrinkRainbow");
    if (mode === "expand") return t("settings.special.brackets.summaryExpandRainbow");
    return t("settings.special.brackets.summaryBothRainbow");
  }

  if (mode === "shrink") return t("settings.special.autoSizeParens.shrink");
  if (mode === "expand") return t("settings.special.autoSizeParens.expand");
  return t("settings.special.autoSizeParens.both");
}

/**
 * Renders the clickable navigation entry row inside the Special Settings hub card.
 */
export function renderBracketSettingsNavRow(
  card: HTMLElement,
  host: GeneralSettingsHost,
  onOpen: () => void
): void {
  const anyEnabled =
    host.settings.autoSizeParens !== "off" || host.settings.rainbowBracketsEnabled;
  renderNavRow(card, {
    icon: "braces",
    title: t("settings.special.brackets.section"),
    desc: t("settings.special.brackets.navDesc"),
    summary: formatBracketSettingsSummary(host.settings),
    statusDot: anyEnabled ? "on" : "off",
    onClick: onOpen,
  });
}

/**
 * Renders the dedicated Bracket Behavior & Appearance sub-page combining
 * auto-sizing bracket behavior and rainbow bracket coloring.
 */
export function renderBracketSettingsPage(
  parent: HTMLElement,
  host: GeneralSettingsHost
): void {
  const behaviorCard = createSettingCard(
    parent,
    t("settings.special.brackets.behaviorSection")
  );

  new Setting(behaviorCard)
    .setName(t("settings.special.autoSizeParens.name"))
    .setDesc(t("settings.special.autoSizeParens.desc"))
    .addDropdown((dd) =>
      dd
        .addOption("both", t("settings.special.autoSizeParens.both"))
        .addOption("shrink", t("settings.special.autoSizeParens.shrink"))
        .addOption("expand", t("settings.special.autoSizeParens.expand"))
        .addOption("off", t("settings.special.autoSizeParens.off"))
        .setValue(host.settings.autoSizeParens)
        .onChange(async (v) => {
          host.settings.autoSizeParens = v as AutoSizeParensMode;
          await host.saveSettings();
        })
    );

  renderRainbowBracketsSection(parent, host);
}
