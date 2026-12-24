import { Notice, setIcon } from "obsidian";
import { t } from "../i18n";
import { clamp01, hexToHsv, hsvToHex } from "./colorMath";

import { bindSinglePointerDrag, SinglePointerDragHandle } from "./pointerDrag";

async function copyHexToClipboard(
  hex: string,
  fallbackInput: HTMLInputElement
): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(hex);
      return true;
    } catch {
      // Fall through to input selection for restricted mobile WebViews
    }
  }
  fallbackInput.focus();
  fallbackInput.select();
  return false;
}

function bindPointerDrag(
  el: HTMLElement,
  onMove: (clientX: number, clientY: number) => void
): void {
  let activeDrag: SinglePointerDragHandle | null = null;

  el.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    if (activeDrag) return;
    ev.preventDefault();
    const win = el.ownerDocument.defaultView ?? window;
    onMove(ev.clientX, ev.clientY);
    activeDrag = bindSinglePointerDrag(
      win,
      ev,
      {
        onMove: (moveEv) => {
          moveEv.preventDefault();
          onMove(moveEv.clientX, moveEv.clientY);
        },
        onEnd: () => {
          activeDrag = null;
        },
        onCancel: () => {
          activeDrag = null;
        },
      },
      el
    );
  });
}

/**
 * Renders a collapsible inline HSV color picker (2D saturation/value square +
 * horizontal hue bar + bidirectional Hex input + icon-only copy & append buttons).
 */
export function createInlineColorPicker(
  parent: HTMLElement,
  initialHex: string,
  onAppendHex: (hex: string) => void
): HTMLElement {
  const initial = hexToHsv(initialHex) ?? { h: 30, s: 1, v: 1 };
  let hue = initial.h;
  let sat = initial.s;
  let val = initial.v;
  let copyTimer: number | null = null;

  const panel = parent.createDiv({ cls: "struct-latex-cp-panel struct-latex-hidden" });

  const svBoard = panel.createDiv({ cls: "struct-latex-cp-sv" });
  const svCursor = svBoard.createDiv({ cls: "struct-latex-cp-cursor" });

  const hueTrack = panel.createDiv({ cls: "struct-latex-cp-hue" });
  const hueThumb = hueTrack.createDiv({ cls: "struct-latex-cp-hue-thumb" });

  const bar = panel.createDiv({ cls: "struct-latex-cp-bar" });
  const swatch = bar.createDiv({ cls: "struct-latex-cp-swatch" });

  const hexWrap = bar.createDiv({ cls: "struct-latex-cp-hex-wrap" });
  hexWrap.createSpan({ cls: "struct-latex-cp-hash", text: "#" });
  const hexInput = hexWrap.createEl("input", {
    type: "text",
    cls: "struct-latex-cp-hex-input",
    attr: { maxlength: "7", spellcheck: "false", autocomplete: "off" },
  });

  const copyBtn = bar.createEl("button", {
    type: "button",
    cls: "clickable-icon struct-latex-cp-icon-btn",
  });
  setIcon(copyBtn, "copy");
  const copyTip = t("settings.special.rainbow.copyTooltip");
  copyBtn.setAttr("aria-label", copyTip);
  copyBtn.setAttr("title", copyTip);

  const appendBtn = bar.createEl("button", {
    type: "button",
    cls: "clickable-icon struct-latex-cp-icon-btn",
  });
  setIcon(appendBtn, "plus");
  const appendTip = t("settings.special.rainbow.appendTooltip");
  appendBtn.setAttr("aria-label", appendTip);
  appendBtn.setAttr("title", appendTip);

  const syncVisuals = (updateInput: boolean): void => {
    const hex = hsvToHex(hue, sat, val);
    const hueCss = `hsl(${hue.toFixed(1)}, 100%, 50%)`;
    svBoard.style.setProperty("--cp-hue-color", hueCss);
    svCursor.style.setProperty("--cp-x", `${(sat * 100).toFixed(2)}%`);
    svCursor.style.setProperty("--cp-y", `${((1 - val) * 100).toFixed(2)}%`);
    svCursor.style.setProperty("--cp-hex", `#${hex}`);
    hueThumb.style.setProperty("--cp-hue-x", `${((hue / 360) * 100).toFixed(2)}%`);
    hueThumb.style.setProperty("--cp-hue-color", hueCss);
    swatch.style.setProperty("--cp-hex", `#${hex}`);
    if (updateInput) {
      hexInput.value = hex;
    }
  };

  bindPointerDrag(svBoard, (clientX, clientY) => {
    const rect = svBoard.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    sat = clamp01((clientX - rect.left) / rect.width);
    val = clamp01(1 - (clientY - rect.top) / rect.height);
    syncVisuals(true);
  });

  bindPointerDrag(hueTrack, (clientX) => {
    const rect = hueTrack.getBoundingClientRect();
    if (rect.width <= 0) return;
    // Clamp slightly below 360 so dragging to the far right edge stays visually at 100%
    hue = clamp01((clientX - rect.left) / rect.width) * 359.99;
    syncVisuals(true);
  });

  hexInput.addEventListener("input", () => {
    const parsed = hexToHsv(hexInput.value);
    if (!parsed) return;
    hue = parsed.h;
    sat = parsed.s;
    val = parsed.v;
    syncVisuals(false);
  });

  hexInput.addEventListener("blur", () => {
    syncVisuals(true);
  });

  copyBtn.addEventListener("click", () => {
    const hex = hsvToHex(hue, sat, val);
    void copyHexToClipboard(hex, hexInput).then((copied) => {
      if (!copied) return;
      new Notice(t("settings.special.rainbow.copiedNotice", { hex }));
      setIcon(copyBtn, "check");
      copyBtn.addClass("is-copied");
      const win = copyBtn.ownerDocument.defaultView ?? window;
      if (copyTimer !== null) win.clearTimeout(copyTimer);
      copyTimer = win.setTimeout(() => {
        copyTimer = null;
        if (!copyBtn.isConnected) return;
        setIcon(copyBtn, "copy");
        copyBtn.removeClass("is-copied");
      }, 1200);
    });
  });

  appendBtn.addEventListener("click", () => {
    const hex = hsvToHex(hue, sat, val);
    onAppendHex(hex);
    new Notice(t("settings.special.rainbow.appendedNotice", { hex }));
  });

  syncVisuals(true);
  return panel;
}
