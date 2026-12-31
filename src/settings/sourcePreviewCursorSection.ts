import { Setting } from "obsidian";
import { t } from "../i18n";
import { SourcePreviewCursorConfig, SourcePreviewTokenCaretMode } from "../input/types";
import { GeneralSettingsHost } from "./settingGeneralSection";
import { createSettingCard, renderNavRow } from "./settingNavComponents";

/**
 * Formats a concise status summary for the Source Preview Caret & Selection navigation row.
 */
export function formatSourcePreviewCursorSummary(config: SourcePreviewCursorConfig): string {
  const { inlinePreviewCursorEnabled: inlineOn, blockPreviewCursorEnabled: blockOn } = config;
  if (inlineOn && blockOn) return t("settings.special.previewCursor.summaryBoth");
  if (inlineOn) return t("settings.special.previewCursor.summaryInlineOnly");
  if (blockOn) return t("settings.special.previewCursor.summaryBlockOnly");
  return t("settings.nav.summaryOff");
}

/**
 * Renders the clickable navigation entry row inside a Special Settings navigation card.
 */
export function renderSourcePreviewCursorNavRow(
  card: HTMLElement,
  host: GeneralSettingsHost,
  onOpen: () => void
): void {
  const anyEnabled =
    host.settings.inlinePreviewCursorEnabled || host.settings.blockPreviewCursorEnabled;
  renderNavRow(card, {
    icon: "text-cursor-input",
    title: t("settings.special.previewCursor.section"),
    desc: t("settings.special.previewCursor.navDesc"),
    summary: formatSourcePreviewCursorSummary(host.settings),
    statusDot: anyEnabled ? "on" : "off",
    onClick: onOpen,
  });
}

/**
 * Renders the dedicated Source Preview Caret & Selection sub-page with independent
 * inline/display toggles and a collapsible token-caret behavior card.
 */
export function renderSourcePreviewCursorPage(
  parent: HTMLElement,
  host: GeneralSettingsHost
): void {
  const targetsCard = createSettingCard(
    parent,
    t("settings.special.previewCursor.targetsSection")
  );
  const behaviorWrap = parent.createDiv({
    cls:
      host.settings.inlinePreviewCursorEnabled || host.settings.blockPreviewCursorEnabled
        ? ""
        : "struct-latex-hidden",
  });

  const syncBehaviorVisibility = (): void => {
    const anyOn =
      host.settings.inlinePreviewCursorEnabled || host.settings.blockPreviewCursorEnabled;
    behaviorWrap.toggleClass("struct-latex-hidden", !anyOn);
  };

  new Setting(targetsCard)
    .setName(t("settings.special.previewCursor.inline.name"))
    .setDesc(t("settings.special.previewCursor.inline.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.inlinePreviewCursorEnabled).onChange(async (v) => {
        host.settings.inlinePreviewCursorEnabled = v;
        syncBehaviorVisibility();
        await host.saveSettings();
        host.onSpecialSettingsChanged?.(["inlineMathPreview"]);
      })
    );

  new Setting(targetsCard)
    .setName(t("settings.special.previewCursor.block.name"))
    .setDesc(t("settings.special.previewCursor.block.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.blockPreviewCursorEnabled).onChange(async (v) => {
        host.settings.blockPreviewCursorEnabled = v;
        syncBehaviorVisibility();
        await host.saveSettings();
        host.onSpecialSettingsChanged?.(["blockMathPreview"]);
      })
    );

  const behaviorCard = createSettingCard(
    behaviorWrap,
    t("settings.special.previewCursor.behaviorSection")
  );

  new Setting(behaviorCard)
    .setName(t("settings.special.previewCursor.tokenCaret.name"))
    .setDesc(t("settings.special.previewCursor.tokenCaret.desc"))
    .addDropdown((dd) =>
      dd
        .addOption("dim-boundary", t("settings.special.previewCursor.tokenCaret.dimBoundary"))
        .addOption("hide", t("settings.special.previewCursor.tokenCaret.hide"))
        .setValue(host.settings.sourcePreviewTokenCaretMode)
        .onChange(async (v) => {
          host.settings.sourcePreviewTokenCaretMode = v as SourcePreviewTokenCaretMode;
          await host.saveSettings();
          host.onSpecialSettingsChanged?.(["inlineMathPreview", "blockMathPreview"]);
        })
    );
}
