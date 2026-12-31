import { Setting } from "obsidian";
import { t } from "../i18n";
import {
  InlineMathPreviewAlign,
  InlineMathPreviewConfig,
  InlineMathPreviewPosition,
} from "../input/types";
import { GeneralSettingsHost } from "./settingGeneralSection";
import { createSettingCard, renderNavRow } from "./settingNavComponents";

/**
 * Formats a concise status summary for the Inline Math Live Preview navigation row.
 */
export function formatInlineMathPreviewSummary(config: InlineMathPreviewConfig): string {
  const pos = config.inlineMathPreview;
  if (pos === "off") return t("settings.nav.summaryOff");

  if (pos === "above") {
    return config.inlineMathPreviewOccupyLine
      ? t("settings.special.inlineMathPreview.summaryAboveOccupy")
      : t("settings.special.inlineMathPreview.summaryAboveFloat");
  }

  return config.inlineMathPreviewOccupyLine
    ? t("settings.special.inlineMathPreview.summaryBelowOccupy")
    : t("settings.special.inlineMathPreview.summaryBelowFloat");
}

/**
 * Renders the clickable navigation entry row inside a Special Settings navigation card.
 */
export function renderInlineMathPreviewNavRow(
  card: HTMLElement,
  host: GeneralSettingsHost,
  onOpen: () => void
): void {
  renderNavRow(card, {
    icon: "panel-bottom",
    title: t("settings.special.inlineMathPreview.name"),
    desc: t("settings.special.inlineMathPreview.navDesc"),
    summary: formatInlineMathPreviewSummary(host.settings),
    statusDot: host.settings.inlineMathPreview === "off" ? "off" : "on",
    onClick: onOpen,
  });
}

/**
 * Renders the dedicated Inline Math Live Preview sub-page with a primary display-position
 * card and a collapsible layout card (line occupancy + horizontal alignment).
 */
export function renderInlineMathPreviewPage(
  parent: HTMLElement,
  host: GeneralSettingsHost
): void {
  const mainCard = createSettingCard(parent);
  const layoutWrap = parent.createDiv({
    cls: host.settings.inlineMathPreview === "off" ? "struct-latex-hidden" : "",
  });

  new Setting(mainCard)
    .setName(t("settings.special.inlineMathPreview.position.name"))
    .setDesc(t("settings.special.inlineMathPreview.desc"))
    .addDropdown((dd) =>
      dd
        .addOption("below", t("settings.special.inlineMathPreview.below"))
        .addOption("above", t("settings.special.inlineMathPreview.above"))
        .addOption("off", t("settings.special.inlineMathPreview.off"))
        .setValue(host.settings.inlineMathPreview)
        .onChange(async (v) => {
          const pos = v as InlineMathPreviewPosition;
          host.settings.inlineMathPreview = pos;
          layoutWrap.toggleClass("struct-latex-hidden", pos === "off");
          await host.saveSettings();
          host.onSpecialSettingsChanged?.(["inlineMathPreview"]);
        })
    );

  const layoutCard = createSettingCard(
    layoutWrap,
    t("settings.special.inlineMathPreview.layoutSection")
  );

  new Setting(layoutCard)
    .setName(t("settings.special.inlineMathPreview.occupyLine.name"))
    .setDesc(t("settings.special.inlineMathPreview.occupyLine.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.inlineMathPreviewOccupyLine).onChange(async (v) => {
        host.settings.inlineMathPreviewOccupyLine = v;
        await host.saveSettings();
        host.onSpecialSettingsChanged?.(["inlineMathPreview"]);
      })
    );

  new Setting(layoutCard)
    .setName(t("settings.special.inlineMathPreview.align.name"))
    .setDesc(t("settings.special.inlineMathPreview.align.desc"))
    .addDropdown((dd) =>
      dd
        .addOption("center", t("settings.special.inlineMathPreview.align.center"))
        .addOption("left", t("settings.special.inlineMathPreview.align.left"))
        .setValue(host.settings.inlineMathPreviewAlign)
        .onChange(async (v) => {
          host.settings.inlineMathPreviewAlign = v as InlineMathPreviewAlign;
          await host.saveSettings();
          host.onSpecialSettingsChanged?.(["inlineMathPreview"]);
        })
    );
}
