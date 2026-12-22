import { Setting } from "obsidian";
import { t } from "../i18n";
import { GeneralSettingsHost } from "./settingGeneralSection";
import { createSettingCard } from "./settingNavComponents";

/**
 * Renders the top-level Visual Math Editing settings page.
 */
export function renderVisualMathSettingsPage(
  parent: HTMLElement,
  host: GeneralSettingsHost
): void {
  const mainCard = createSettingCard(parent);
  const subWrap = parent.createDiv({
    cls: host.settings.visualMathEnabled ? "" : "struct-latex-hidden",
  });

  new Setting(mainCard)
    .setName(t("settings.visualMath.name"))
    .setDesc(t("settings.visualMath.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.visualMathEnabled).onChange(async (v) => {
        host.settings.visualMathEnabled = v;
        subWrap.toggleClass("struct-latex-hidden", !v);
        await host.saveSettings();
        host.onSpecialSettingsChanged?.(["visualMath", "inlineMathPreview"]);
      })
    );

  const behaviorCard = createSettingCard(subWrap, t("settings.visualMath.behaviorSection"));

  new Setting(behaviorCard)
    .setName(t("settings.visualMath.arrowEntry.name"))
    .setDesc(t("settings.visualMath.arrowEntry.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.visualMathArrowEntry).onChange(async (v) => {
        host.settings.visualMathArrowEntry = v;
        await host.saveSettings();
      })
    );

  new Setting(behaviorCard)
    .setName(t("settings.visualMath.disableJumpTriggers.name"))
    .setDesc(t("settings.visualMath.disableJumpTriggers.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.visualMathDisableSmartJumpTriggers).onChange(async (v) => {
        host.settings.visualMathDisableSmartJumpTriggers = v;
        await host.saveSettings();
      })
    );
}
