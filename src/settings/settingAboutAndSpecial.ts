import { PluginManifest, Setting } from "obsidian";
import { t } from "../i18n";
import { InlineMathPreviewPosition } from "../input/types";
import { renderRainbowBracketsSection } from "./rainbowColorSection";
import { GeneralSettingsHost } from "./settingGeneralSection";
import { createSettingCard, renderNavRow } from "./settingNavComponents";

const REPO_URL = "https://github.com/LinXruan/Struct-LaTeX";
export const BUILD_TAG = "143";
const LICENSE_URL = "https://github.com/LinXruan/Struct-LaTeX/blob/main/LICENSE";

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 343 94" fill="none" aria-label="Struct LaTeX">
  <path class="struct-latex-logo-text" d="M96.7,33.5L99.5,33.5 95.9,51C95.4,53.7 95.1,55.4 95.1,56.1 95.1,60.2 96.8,62.2 100.3,62.2 102,62.2 103.9,61.5 105.9,60 107.9,58.5 109.6,56.6 111.2,54.2 112.8,51.9 113.8,49.7 114.2,47.7L117.2,33.5 120,33.5 115.3,55.5C114.6,58.9,114.1,61.7,113.9,64L111.2,64 112.7,55.3 112.5,55.3C108.7,61.6 104.4,64.7 99.8,64.7 94.8,64.7 92.2,62 92.2,56.4 92.2,56 92.3,55.3 92.4,54.3 92.6,53.4 94,46.4 96.7,33.5z M140.4,32.8C141.7,32.8 143,32.9 144.1,33.2 145.2,33.5 146.3,34.1 147.5,34.8L146.8,37.9C145,36.1 142.8,35.3 140.1,35.3 137.7,35.3 135.5,36 133.4,37.5 131.4,39 129.7,41.1 128.6,43.8 127.4,46.4 126.9,49.4 126.9,52.5 126.9,55.6 127.6,57.9 129,59.7 130.5,61.4 132.5,62.2 135.1,62.2 136.4,62.2 137.6,62 138.8,61.5 140,61 141.3,60.1 142.8,59.1L142.1,62.5C140.6,63.3 139.3,63.9 138.2,64.3 137.1,64.6 136,64.7 134.7,64.7 131.5,64.7 128.9,63.7 127,61.5 125.1,59.4 124.1,56.4 124.1,52.7 124.1,48.9 124.8,45.6 126.3,42.5 127.7,39.4 129.7,37 132.2,35.3 134.7,33.6 137.4,32.8 140.4,32.8z M87.6,32.8C88.7,32.8,89.8,33,90.8,33.5L90.3,36.3 90.2,36.3C89.2,35.6 88.1,35.3 87,35.3 84.8,35.3 82.6,36.7 80.5,39.5 78.3,42.4 76.8,46.1 75.8,50.5L73,64 70.2,64 74.4,44.2C75.4,39.9,76,36.3,76.2,33.5L78.9,33.5 77.8,40.7 77.9,40.7C79.3,38 80.7,36 82.2,34.7 83.8,33.4 85.5,32.8 87.6,32.8z M160.3,24.7L158.4,33.5 166.5,33.5 165.9,36 157.9,36 153.8,55.2C153.4,57 153.2,58.4 153.2,59.2 153.2,60.2 153.4,60.9 153.8,61.4 154.2,61.9 154.9,62.1 155.9,62.1 156.7,62.1 158.3,61.6 160.7,60.6L160.1,63.2C159.3,63.6 158.5,63.9 157.5,64.2 156.5,64.5 155.8,64.6 155.3,64.6 152,64.6 150.4,62.9 150.4,59.4 150.4,58.2 150.6,56.7 151,55L155.1,36 149.6,36 150.1,33.5 155.6,33.5 157.3,25.6 160.3,24.7z M63.9,24.7L62,33.5 70.2,33.5 69.6,36 61.5,36 57.5,55.2C57.1,57 56.9,58.4 56.9,59.2 56.9,60.2 57.1,60.9 57.5,61.4 57.9,61.9 58.6,62.1 59.5,62.1 60.4,62.1 62,61.6 64.3,60.6L63.8,63.2C63,63.6 62.2,63.9 61.2,64.2 60.2,64.5 59.5,64.6 58.9,64.6 55.7,64.6 54.1,62.9 54.1,59.4 54.1,58.2 54.3,56.7 54.7,55L58.8,36 53.2,36 53.8,33.5 59.3,33.5 61,25.6 63.9,24.7z M41.4,20.6C44.3,20.6,47.1,21.1,50,22.2L49.4,25.2C47.1,23.9 44.3,23.3 41.1,23.3 38,23.3 35.5,24 33.7,25.6 31.8,27.2 30.9,29.2 30.9,31.9 30.9,33.8 31.3,35.5 32.2,36.9 33.1,38.2 34.9,39.9 37.5,41.8 40.4,43.9 42.4,45.8 43.5,47.4 44.7,49.1 45.3,51.1 45.3,53.3 45.3,56.9 44,59.6 41.6,61.7 39.2,63.7 35.9,64.7 31.8,64.7 29.8,64.7 28,64.5 26.1,64 24.3,63.6 22.7,63 21.3,62.2L21.9,59.1C23.2,60 24.7,60.7 26.5,61.2 28.3,61.8 30.1,62 31.9,62 35.1,62 37.6,61.3 39.5,59.8 41.3,58.4 42.2,56.3 42.2,53.7 42.2,51.8 41.7,50.2 40.6,48.7 39.6,47.3 37.9,45.6 35.4,43.8 32.6,41.8 30.6,39.9 29.5,38.1 28.4,36.4 27.8,34.4 27.8,32.1 27.8,28.7 29.1,26 31.7,23.8 34.3,21.7 37.5,20.6 41.4,20.6z"/>
  <path class="struct-latex-logo-brace" d="M 19.8 69 C 20.3 74.7, 24 75.6, 30.3 75.6 L 82.2 75.6 C 87.6 75.6, 90.2 78.3, 91.2 80.5 C 92.2 78.3, 94.8 75.6, 100.2 75.6 L 152 75.6 C 158.3 75.6, 162 74.7, 162.5 69 C 161 73.5, 157.5 73.4, 152 73.4 L 100.2 73.4 C 95 73.4, 92.4 75.7, 91.2 77.4 C 90 75.7, 87.4 73.4, 82.2 73.4 L 30.3 73.4 C 24.8 73.4, 21.3 73.5, 19.8 69 Z"/>
  <path class="struct-latex-logo-text" d="M187,21.2C189.4,21.4 192.4,21.5 196,21.5 198.6,21.5 200.7,21.4 202.2,21.2L202.5,21.5 202.3,22.8 202.1,23C199.6,23.2 198.3,23.4 198,23.5 197.8,23.5 197.6,23.7 197.4,23.8 197.3,24 197.1,24.2 197,24.5 196.7,25.4 196.1,28.2 195.3,33.1L191.6,54.4C191.1,57.5 190.9,59.8 190.8,61.3 193.1,61.5 195.2,61.7 197.1,61.7 199.7,61.7 201.7,61.6 203.2,61.6 204.7,61.5 205.9,61.4 206.8,61.2 207.7,61.1 208.3,60.9 208.5,60.7 208.7,60.6 208.9,60.4 209,60.1 209.2,59.9 209.4,59.2 209.8,58L210.9,54.1 211.2,53.9 212.5,53.9 212.7,54.1C212,58.9,211.5,62.2,211.3,64L211,64.2 200.3,64.1 186.4,64C185,64,183.6,64.1,182.2,64.2L182,64 182.1,62.7 182.4,62.5C183.5,62.3 184.2,62.1 184.4,62 184.5,61.9 184.7,61.7 184.9,61.4 185.2,61.1 185.4,60.5 185.7,59.5 185.9,58.5 186.6,55.1 187.7,49.3L189.5,39 190.6,32.4C191.3,27.9 191.6,25.3 191.6,24.7 191.6,24.2 191.5,23.8 191.3,23.6 191.1,23.4 190.6,23.3 190,23.2 189.4,23.1 188.3,23.1 186.7,23L186.5,22.7 186.7,21.5 187,21.2z"/>
  <path class="struct-latex-logo-text" d="M216.3,25.3L209,36.9 217.8,36.9 216.3,25.3z M216.8,21.2L218.7,21.2 222,45.4C222.2,46.7 222.4,47.5 222.5,47.8 222.7,48.1 222.9,48.3 223.2,48.3 223.5,48.4 224.2,48.5 225.5,48.6L225.6,48.7 225.4,49.6 225.3,49.8C223.4,49.6 221.8,49.6 220.4,49.6 219.5,49.6 217.9,49.6 215.7,49.8L215.5,49.6 215.7,48.7 215.8,48.6C217.5,48.5 218.4,48.4 218.7,48.3 218.9,48.1 219,47.9 219,47.4 219,47.3 218.9,46.3 218.7,44.3L218,38.4 208,38.4 205.2,43.1C204.9,43.5 204.5,44.3 203.9,45.3 203.3,46.4 203,47 202.9,47.2 202.8,47.5 202.8,47.6 202.8,47.8 202.8,48 202.9,48.2 203.2,48.3 203.4,48.4 204.4,48.5 206.1,48.6L206.2,48.7 206.1,49.6 205.9,49.8C204.3,49.6 202.9,49.6 201.5,49.6 200.4,49.6 199,49.6 197.4,49.8L197.3,49.6 197.4,48.7 197.6,48.6 198.7,48.4C199.1,48.3 199.3,48.3 199.4,48.2 199.5,48.2 199.7,48 199.8,47.9 199.9,47.7 200.2,47.3 200.7,46.6 201.2,45.9 201.8,45 202.5,43.7L203,43.1 216.8,21.2z"/>
  <path class="struct-latex-logo-text" d="M222.2,21.2L224.4,21.4C224.7,21.4,225.4,21.4,226.5,21.4L239.1,21.7 254.3,21.4C254.5,21.4,255.2,21.3,256.4,21.2L256.7,21.5C256.1,23.5,255.6,26.7,255.1,31.1L254.8,31.4 253.6,31.4 253.3,31.1C253.4,30.8 253.4,29.5 253.4,27.4 253.4,26.1 253.2,25.2 252.9,24.8 252.6,24.3 248.8,24.1 241.6,24.1 241.4,25 241,27.3 240.3,31.1L238.3,42.3C238.1,43.7 237.6,46.8 236.8,51.8 236,56.7 235.6,59.7 235.6,60.7 235.6,61.2 235.8,61.6 236.2,61.9 236.6,62.1 238.3,62.3 241.3,62.4L241.5,62.7 241.4,64 241.1,64.2C237.7,64.1 235,64 232.9,64 229.9,64 227.1,64.1 224.5,64.2L224.3,64 224.4,62.7 224.6,62.5C227.1,62.3 228.5,62.1 228.9,61.9 229.4,61.8 229.7,61.6 229.8,61.4 230,61.2 230.1,60.7 230.3,60.1 230.5,59.5 231,57 231.8,52.8 232.7,48.6 233.6,43.7 234.4,38.3 235.3,32.9 236,28.2 236.4,24.1 229.8,24.1 226,24.3 225.2,24.6 224.3,24.9 223.5,27.1 222.6,31.2L222.3,31.4 221.1,31.4 220.9,31.2C221.5,26,221.8,22.8,221.9,21.5L222.2,21.2z"/>
  <path class="struct-latex-logo-text" d="M254.4,30.3C256.4,30.4 258.5,30.5 260.7,30.5 271.3,30.5 278.3,30.4 281.8,30.3L282,30.5C282,31,281.8,32.2,281.5,34.2L280.9,39.5 280.7,39.8 279.6,39.8 279.4,39.5C279.2,36.4 279,34.7 278.9,34.4 278.9,34.1 278.7,33.8 278.4,33.6 278.1,33.4 277.1,33.2 275.4,33.1 273.8,32.9 272,32.9 270.3,32.9 267.9,32.9 265.9,32.9 264.4,33.1 263.6,36.6 262.6,42.2 261.3,49.8 263.3,49.8 265.1,49.9 266.7,49.9 269.4,49.9 272.8,49.7 276.8,49.5L277,49.8 275.8,52.7C271.1,52.4 267.5,52.3 265,52.3 264,52.3 262.6,52.3 260.8,52.4L259,63.4C258.4,66.6 258.1,68.9 258,70.2 260.7,70.4 263.4,70.5 266.1,70.5 268.6,70.5 270.8,70.5 272.6,70.3 274.4,70.2 275.5,70 275.8,69.9 276.2,69.7 276.5,69.4 276.8,69 277,68.6 277.3,67.6 277.7,66 278,64.9 278.3,64.1 278.5,63.4L278.8,63.2 280,63.2 280.2,63.4C280,64.3 279.7,65.9 279.3,68.1 279,70.4 278.8,72 278.8,73L278.4,73.3 257.3,73C253.8,73,251.1,73.1,249.2,73.3L249,73 249.1,71.7 249.4,71.5C250.7,71.3 251.6,71.2 251.8,71.1 251.9,71 252.1,70.9 252.2,70.7 252.5,70.3 252.8,69.6 253,68.5 253.3,67.6 254,63.6 255.3,56.5L257.7,42.8C258.6,37.5 259,34.4 259,33.5 259,33.1 259,32.8 258.8,32.6 258.6,32.5 258.1,32.3 257.4,32.2 256.7,32.2 255.6,32.1 254.2,32L254,31.8 254.1,30.5 254.4,30.3z"/>
  <path class="struct-latex-logo-text" d="M283.2,21.2C284.7,21.3 287.2,21.4 290.7,21.4 294.6,21.4 297.4,21.3 299.1,21.2L299.3,21.5 299.2,22.8 298.9,23 296.4,23.1C295.6,23.1 295.1,23.2 294.8,23.5 294.5,23.7 294.4,24 294.4,24.3 294.4,24.6 294.5,25.1 294.8,25.7 295.1,26.3 295.7,27.6 296.7,29.5L301.5,39.1 308.5,30.2C310.5,27.7 311.7,26.2 312.2,25.5 312.6,24.9 312.8,24.5 312.8,24.2 312.8,23.8 312.7,23.6 312.4,23.4 312.1,23.2 310.6,23.1 308.1,23L307.9,22.8 308,21.5 308.3,21.2C310.6,21.3 313,21.3 315.7,21.3 317.9,21.3 319.9,21.3 321.9,21.2L322.1,21.5 322,22.8 321.8,23C320.5,23.1 319.7,23.2 319.3,23.3 318.9,23.4 318.5,23.6 318.1,23.9 317.6,24.2 316.8,24.9 315.7,26.2 314.6,27.4 313.4,28.7 312.2,30.2L308,35.1 302.8,41.3 310.7,55.6 312.4,58.8C313.1,60 313.5,60.7 313.8,61.1 314.1,61.5 314.4,61.7 314.6,61.9 314.9,62 315.2,62.1 315.5,62.2 315.7,62.2 316.9,62.3 318.9,62.5L319.1,62.7 319,64 318.7,64.2 317.1,64.2C314.1,64.1 311.9,64 310.6,64 309.1,64 306.5,64.1 302.8,64.2L302.5,64 302.6,62.7 302.9,62.5C305,62.4 306.3,62.3 306.9,62.1 307.5,62 307.8,61.6 307.8,61.1 307.8,60.9 307.7,60.7 307.7,60.5 307.6,60.3 307.2,59.3 306.4,57.7 305.6,56.1 305,55 304.7,54.4L299.7,45.1 294,52.1C292.6,53.8 291.4,55.4 290.2,57 289.1,58.5 288.4,59.5 288.2,60 287.9,60.4 287.8,60.7 287.8,60.9 287.8,61.1 287.9,61.4 288,61.6 288.2,61.8 288.4,61.9 288.6,62 288.9,62 289.5,62.1 290.4,62.2L293.1,62.5 293.3,62.7 293.2,64 292.9,64.2C289.5,64.1 286.6,64 284.1,64 281.9,64 280,64.1 278.5,64.2L278.2,64 278.3,62.7 278.6,62.5C280,62.4 280.9,62.3 281.3,62.2 281.7,62.1 282,61.9 282.3,61.7 282.6,61.4 283.3,60.8 284.3,59.6 285.3,58.5 286.7,57 288.4,54.9L298.5,42.8 291.3,29.4 289.7,26.5C289.1,25.4 288.7,24.8 288.5,24.4 288.2,24.1 287.9,23.8 287.6,23.6 287.3,23.5 286.9,23.3 286.5,23.3 286,23.2 284.9,23.1 283,23L282.8,22.8 282.9,21.5 283.2,21.2z"/>
</svg>`;

/**
 * Renders special global parser/editor toggles inside grouped cards,
 * with Visual Math Editing exposed as a dedicated secondary page.
 */
export function renderSpecialSettingsPage(
  parent: HTMLElement,
  host: GeneralSettingsHost,
  onOpenVisualMath?: () => void
): void {
  const visualCard = createSettingCard(parent);
  renderNavRow(visualCard, {
    icon: "eye",
    title: t("settings.special.visualMath.name"),
    desc: t("settings.special.visualMath.desc"),
    summary: host.settings.visualMathEnabled
      ? t("settings.nav.summaryOn")
      : t("settings.nav.summaryOff"),
    statusDot: host.settings.visualMathEnabled ? "on" : "off",
    onClick: () => onOpenVisualMath?.(),
  });

  const card = createSettingCard(parent);

  new Setting(card)
    .setName(t("settings.special.parseAmbiguousBars.name"))
    .setDesc(t("settings.special.parseAmbiguousBars.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.parseAmbiguousBars).onChange(async (v) => {
        host.settings.parseAmbiguousBars = v;
        await host.saveSettings();
        host.onSpecialSettingsChanged?.();
      })
    );

  new Setting(card)
    .setName(t("settings.special.autoSizeParens.name"))
    .setDesc(t("settings.special.autoSizeParens.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.autoSizeParens).onChange(async (v) => {
        host.settings.autoSizeParens = v;
        await host.saveSettings();
      })
    );

  new Setting(card)
    .setName(t("settings.special.inlineMathPreview.name"))
    .setDesc(t("settings.special.inlineMathPreview.desc"))
    .addDropdown((dd) =>
      dd
        .addOption("below", t("settings.special.inlineMathPreview.below"))
        .addOption("above", t("settings.special.inlineMathPreview.above"))
        .addOption("off", t("settings.special.inlineMathPreview.off"))
        .setValue(host.settings.inlineMathPreview)
        .onChange(async (v) => {
          host.settings.inlineMathPreview = v as InlineMathPreviewPosition;
          await host.saveSettings();
          host.onSpecialSettingsChanged?.();
        })
    );

  renderRainbowBracketsSection(parent, host);
}

/**
 * Renders the Visual Math Editing secondary settings page.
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
    .setName(t("settings.special.visualMath.name"))
    .setDesc(t("settings.special.visualMath.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.visualMathEnabled).onChange(async (v) => {
        host.settings.visualMathEnabled = v;
        subWrap.toggleClass("struct-latex-hidden", !v);
        await host.saveSettings();
        host.onSpecialSettingsChanged?.();
      })
    );

  const behaviorCard = createSettingCard(
    subWrap,
    t("settings.special.visualMath.behaviorSection")
  );

  new Setting(behaviorCard)
    .setName(t("settings.special.visualMath.arrowEntry.name"))
    .setDesc(t("settings.special.visualMath.arrowEntry.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.visualMathArrowEntry).onChange(async (v) => {
        host.settings.visualMathArrowEntry = v;
        await host.saveSettings();
      })
    );

  new Setting(behaviorCard)
    .setName(t("settings.special.visualMath.disableJumpTriggers.name"))
    .setDesc(t("settings.special.visualMath.disableJumpTriggers.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.visualMathDisableSmartJumpTriggers).onChange(async (v) => {
        host.settings.visualMathDisableSmartJumpTriggers = v;
        await host.saveSettings();
      })
    );
}

/**
 * Renders plugin brand logo and metadata card.
 */
export function renderAboutPage(parent: HTMLElement, manifest: PluginManifest): void {
  const logoWrap = parent.createDiv({ cls: "struct-latex-about-logo" });
  const parsed = new DOMParser().parseFromString(LOGO_SVG, "image/svg+xml");
  const svgEl = parsed.documentElement;
  if (svgEl && svgEl.nodeName.toLowerCase() === "svg") {
    logoWrap.appendChild(parent.ownerDocument.importNode(svgEl, true));
  }

  const card = createSettingCard(parent);

  new Setting(card)
    .setName(t("settings.about.version"))
    .setDesc(`v${manifest.version} (${BUILD_TAG})`);

  new Setting(card)
    .setName(t("settings.about.author"))
    .setDesc(manifest.author || "LinXruan");

  const repoSetting = new Setting(card).setName(t("settings.about.repo"));
  repoSetting.descEl.createEl("a", {
    text: REPO_URL,
    href: REPO_URL,
    attr: { target: "_blank", rel: "noopener noreferrer" },
  });

  const licenseSetting = new Setting(card).setName(t("settings.about.license"));
  licenseSetting.descEl.createEl("a", {
    text: t("settings.about.licenseValue"),
    href: LICENSE_URL,
    attr: { target: "_blank", rel: "noopener noreferrer" },
  });
}
