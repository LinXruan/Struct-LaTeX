import { setIcon, Setting } from "obsidian";
import { t } from "../i18n";
import { buildMathTree } from "../parser/builder";
import {
  buildRainbowPreviewTex,
  collectRainbowBracketSpans,
  DEFAULT_RAINBOW_BRACKET_COLORS,
  normalizeRainbowColors,
  parseRainbowColors,
  resolveEffectiveRainbowColors,
  tokenizeHexPalette,
} from "../parser/rainbowResolver";
import { hexRelativeLuminance } from "./colorMath";
import { createInlineColorPicker } from "./inlineColorPicker";
import { GeneralSettingsHost } from "./settingGeneralSection";
import { createSettingCard } from "./settingNavComponents";

const BRIGHT_LUMINANCE_THRESHOLD = 0.52;
const DARK_LUMINANCE_THRESHOLD = 0.09;

function contrastClassForHex(hex: string): string {
  const lum = hexRelativeLuminance(hex);
  if (lum > BRIGHT_LUMINANCE_THRESHOLD) return " is-bright";
  if (lum < DARK_LUMINANCE_THRESHOLD) return " is-dark";
  return "";
}

function renderHexBackdrop(backdropEl: HTMLElement, raw: string): void {
  backdropEl.empty();
  const segments = tokenizeHexPalette(raw);

  for (const seg of segments) {
    if (seg.kind === "valid" && seg.hex) {
      const span = backdropEl.createSpan({
        cls: `struct-latex-hex-token${contrastClassForHex(seg.hex)}`,
        text: seg.text,
      });
      span.style.setProperty("--struct-latex-token-color", `#${seg.hex}`);
    } else if (seg.kind === "invalid") {
      backdropEl.createSpan({ cls: "struct-latex-hex-invalid", text: seg.text });
    } else {
      backdropEl.createSpan({ cls: "struct-latex-hex-sep", text: seg.text });
    }
  }

  // Keep empty or trailing-newline lines from collapsing the shared grid cell
  backdropEl.appendText("\u200b");
}

function renderRainbowPreview(
  previewCodeEl: HTMLElement,
  labelEl: HTMLElement,
  colors: readonly string[]
): void {
  labelEl.setText(t("settings.special.rainbow.previewLabel", { count: colors.length }));
  previewCodeEl.empty();

  const tex = buildRainbowPreviewTex(colors.length);
  const tree = buildMathTree(tex, { parseAmbiguousBars: true });
  const spans = collectRainbowBracketSpans(tree);

  let cursor = 0;
  for (const span of spans) {
    if (span.from > cursor) {
      previewCodeEl.appendText(tex.slice(cursor, span.from));
    }
    const hex = colors[span.depth % colors.length];
    const tokEl = previewCodeEl.createSpan({
      cls: `struct-latex-rb-preview-tok${contrastClassForHex(hex)}`,
      text: tex.slice(span.from, span.to),
    });
    tokEl.style.setProperty("--struct-latex-token-color", `#${hex}`);
    cursor = span.to;
  }

  if (cursor < tex.length) {
    previewCodeEl.appendText(tex.slice(cursor));
  }
}

/**
 * Renders the Rainbow Brackets grouped card inside Special Settings, featuring:
 * - Enable toggle
 * - Colorized Hex-word editor (each Hex token renders in its own color)
 * - Dynamic N-pair live nested-bracket preview matching the configured color count
 * - Inline collapsible HSV color picker with icon-only copy and append actions
 */
export function renderRainbowBracketsSection(
  parent: HTMLElement,
  host: GeneralSettingsHost
): void {
  const card = createSettingCard(parent, t("settings.special.rainbow.section"));
  let configWrap: HTMLElement | null = null;

  new Setting(card)
    .setName(t("settings.special.rainbow.enable.name"))
    .setDesc(t("settings.special.rainbow.enable.desc"))
    .addToggle((toggle) =>
      toggle.setValue(host.settings.rainbowBracketsEnabled).onChange(async (v) => {
        host.settings.rainbowBracketsEnabled = v;
        configWrap?.toggleClass("struct-latex-hidden", !v);
        await host.saveSettings();
        host.onSpecialSettingsChanged?.(["rainbowBrackets"]);
      })
    );

  configWrap = card.createDiv({
    cls: `struct-latex-rainbow-config${host.settings.rainbowBracketsEnabled ? "" : " struct-latex-hidden"}`,
  });

  const headerRow = configWrap.createDiv({ cls: "struct-latex-rainbow-header" });
  const headerInfo = headerRow.createDiv({ cls: "struct-latex-rainbow-header-info" });
  headerInfo.createDiv({
    cls: "setting-item-name",
    text: t("settings.special.rainbow.colors.name"),
  });
  headerInfo.createDiv({
    cls: "setting-item-description",
    text: t("settings.special.rainbow.colors.desc"),
  });

  const actions = headerRow.createDiv({ cls: "struct-latex-rainbow-actions" });

  const pickerBtn = actions.createEl("button", {
    type: "button",
    cls: "clickable-icon struct-latex-rainbow-icon-btn",
  });
  setIcon(pickerBtn, "palette");
  const pickerTip = t("settings.special.rainbow.pickerTooltip");
  pickerBtn.setAttr("aria-label", pickerTip);
  pickerBtn.setAttr("title", pickerTip);

  const resetBtn = actions.createEl("button", {
    type: "button",
    cls: "clickable-icon struct-latex-rainbow-icon-btn",
  });
  setIcon(resetBtn, "rotate-ccw");
  const resetTip = t("settings.special.rainbow.resetTooltip");
  resetBtn.setAttr("aria-label", resetTip);
  resetBtn.setAttr("title", resetTip);

  const hexEditor = configWrap.createDiv({ cls: "struct-latex-hex-editor" });
  const backdrop = hexEditor.createDiv({
    cls: "struct-latex-hex-backdrop",
    attr: { "aria-hidden": "true" },
  });
  const textarea = hexEditor.createEl("textarea", {
    cls: "struct-latex-hex-input",
    attr: {
      rows: "1",
      spellcheck: "false",
      autocomplete: "off",
      autocorrect: "off",
      autocapitalize: "characters",
    },
  });

  const errEl = configWrap.createDiv({
    cls: "struct-latex-field-error struct-latex-rainbow-error struct-latex-hidden",
  });

  const previewRow = configWrap.createDiv({ cls: "struct-latex-rainbow-preview" });
  const previewLabel = previewRow.createSpan({ cls: "struct-latex-rainbow-preview-label" });
  const previewCode = previewRow.createSpan({ cls: "struct-latex-rainbow-preview-code" });

  const updateErrorAndPreview = (raw: string): void => {
    const parsed = parseRainbowColors(raw);
    const effective = resolveEffectiveRainbowColors(raw);
    renderHexBackdrop(backdrop, raw);
    renderRainbowPreview(previewCode, previewLabel, effective);

    if (parsed.invalidTokens.length > 0 || parsed.colors.length === 0) {
      errEl.removeClass("struct-latex-hidden");
      errEl.setText(t("settings.special.rainbow.invalidHint"));
    } else {
      errEl.addClass("struct-latex-hidden");
      errEl.empty();
    }
  };

  const commitColors = async (raw: string, normalizeInput: boolean): Promise<void> => {
    const normalized = normalizeRainbowColors(raw);
    const displayText = normalizeInput ? normalized : raw;
    if (normalizeInput) {
      textarea.value = displayText;
    }
    updateErrorAndPreview(displayText);

    if (host.settings.rainbowBracketColors !== normalized) {
      host.settings.rainbowBracketColors = normalized;
      await host.saveSettings();
      host.onSpecialSettingsChanged?.(["rainbowBrackets"]);
    }
  };

  textarea.value = host.settings.rainbowBracketColors;
  updateErrorAndPreview(textarea.value);

  textarea.addEventListener("input", () => {
    void commitColors(textarea.value, false);
  });
  textarea.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      textarea.blur();
    }
  });
  textarea.addEventListener("blur", () => {
    void commitColors(textarea.value, true);
  });

  const initialColor = resolveEffectiveRainbowColors(host.settings.rainbowBracketColors)[0];
  const pickerPanel = createInlineColorPicker(configWrap, initialColor, (hex) => {
    const { colors } = parseRainbowColors(textarea.value);
    const next = colors.length > 0 ? `${colors.join(",")},${hex}` : hex;
    void commitColors(next, true);
  });

  pickerBtn.addEventListener("click", () => {
    const opening = pickerPanel.hasClass("struct-latex-hidden");
    pickerPanel.toggleClass("struct-latex-hidden", !opening);
    pickerBtn.toggleClass("is-active", opening);
  });

  resetBtn.addEventListener("click", () => {
    void commitColors(DEFAULT_RAINBOW_BRACKET_COLORS, true);
  });
}
