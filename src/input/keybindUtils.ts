import { t } from "../i18n";
import { InputRule } from "./types";

const MODIFIER_ORDER = ["Mod", "Ctrl", "Meta", "Alt", "Shift"] as const;

const MODIFIER_ALIASES: ReadonlyMap<string, string> = new Map([
  ["mod", "Mod"],
  ["cmd", "Mod"],
  ["command", "Mod"],
  ["ctrl", "Ctrl"],
  ["control", "Ctrl"],
  ["meta", "Meta"],
  ["alt", "Alt"],
  ["option", "Alt"],
  ["opt", "Alt"],
  ["shift", "Shift"],
]);

const BARE_MODIFIER_KEYS = new Set(["control", "ctrl", "shift", "alt", "meta", "os", "mod"]);

const NAMED_KEY_ALIASES: ReadonlyMap<string, string> = new Map([
  [" ", "Space"],
  ["space", "Space"],
  ["spacebar", "Space"],
  ["tab", "Tab"],
  ["enter", "Enter"],
  ["return", "Enter"],
  ["esc", "Escape"],
  ["escape", "Escape"],
  ["backspace", "Backspace"],
  ["delete", "Delete"],
  ["del", "Delete"],
  ["up", "ArrowUp"],
  ["arrowup", "ArrowUp"],
  ["down", "ArrowDown"],
  ["arrowdown", "ArrowDown"],
  ["left", "ArrowLeft"],
  ["arrowleft", "ArrowLeft"],
  ["right", "ArrowRight"],
  ["arrowright", "ArrowRight"],
]);

function normalizeMainKey(rawKey: string): string | null {
  const trimmed = rawKey === " " ? " " : rawKey.trim();
  if (trimmed.length === 0) return null;

  const lower = trimmed.toLowerCase();
  if (BARE_MODIFIER_KEYS.has(lower)) return null;

  const named = NAMED_KEY_ALIASES.get(lower);
  if (named) return named;

  if (/^[a-zA-Z]$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^f([1-9]|1[0-2])$/i.test(trimmed)) return trimmed.toUpperCase();
  if (trimmed.length === 1) return trimmed;
  return null;
}

function splitComboTokens(raw: string): string[] {
  const trimmed = raw === " " ? " " : raw.trim();
  if (trimmed === " " || trimmed === "+") return [trimmed];
  if (trimmed.endsWith("++")) return [...trimmed.slice(0, -2).split("+"), "+"];
  return trimmed.split("+");
}

/**
 * Normalizes a single key combination like `alt+f` or `ctrl+shift+m` into canonical form.
 * Returns `null` if the input is empty, contains only modifiers, or has an invalid key.
 */
export function normalizeKeyCombo(raw: string): string | null {
  if (typeof raw !== "string" || !raw || (raw !== " " && raw.trim().length === 0)) return null;

  const parts = splitComboTokens(raw);
  const mods = new Set<string>();
  let mainKey: string | null = null;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const mod = MODIFIER_ALIASES.get(part.trim().toLowerCase());
    if (mod && i < parts.length - 1) {
      mods.add(mod);
      continue;
    }
    if (mainKey !== null) return null;
    mainKey = normalizeMainKey(part);
    if (!mainKey) return null;
  }

  if (!mainKey) return null;

  const orderedMods = MODIFIER_ORDER.filter((m) => mods.has(m));
  return orderedMods.length > 0 ? `${orderedMods.join("+")}+${mainKey}` : mainKey;
}

/**
 * Normalizes a hotkey string supporting a single combo (`Alt+F`) or 2-step chord (`Mod+K F`).
 */
export function normalizeHotkey(raw: string): string | null {
  if (typeof raw !== "string") return null;
  if (raw === " ") return "Space";
  if (!raw || raw.trim().length === 0) return null;
  const steps = raw.trim().split(/\s+/);
  if (steps.length === 0 || steps.length > 2) return null;

  const normalized: string[] = [];
  for (const step of steps) {
    const combo = normalizeKeyCombo(step);
    if (!combo) return null;
    normalized.push(combo);
  }
  return normalized.join(" ");
}

export function isValidConfirmKey(raw: string | undefined): boolean {
  if (!raw) return false;
  return normalizeKeyCombo(raw) !== null;
}

export function splitHotkeySteps(hotkey: string): string[] {
  const norm = normalizeHotkey(hotkey);
  return norm ? norm.split(" ") : [];
}

export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const CODE_FALLBACK_KEYS: ReadonlyMap<string, string> = new Map([
  ["Tab", "Tab"],
  ["Space", "Space"],
  ["Enter", "Enter"],
  ["NumpadEnter", "Enter"],
  ["Escape", "Escape"],
  ["Backspace", "Backspace"],
  ["Delete", "Delete"],
  ["ArrowUp", "ArrowUp"],
  ["ArrowDown", "ArrowDown"],
  ["ArrowLeft", "ArrowLeft"],
  ["ArrowRight", "ArrowRight"],
]);

/**
 * Maps a single committed text character (e.g. `" "`, `"\n"`, `"\t"`, `";"`, `"a"`, `"A"`)
 * to its canonical confirm-key name (`"Space"`, `"Enter"`, `"Tab"`, `";"`, `"A"`, `"Shift+A"`).
 */
export function textCharToConfirmKey(ch: string): string | null {
  if (ch.length !== 1) return null;
  if (ch === " ") return "Space";
  if (ch === "\n" || ch === "\r") return "Enter";
  if (ch === "\t") return "Tab";
  if (ch >= "A" && ch <= "Z") return `Shift+${ch}`;
  return normalizeKeyCombo(ch);
}

/**
 * Returns true when a normalized combo carries at least one modifier (e.g. `Shift+Space`, `Meta+Tab`).
 */
export function hasModifierInCombo(combo: string): boolean {
  return splitComboTokens(combo).length > 1;
}

/**
 * Converts a browser KeyboardEvent-like object into a normalized key combo string.
 * Falls back to physical `event.code` for control keys when `event.key` is `"Unidentified"`
 * (common on Android WebView with external keyboards or active IME).
 * Returns `null` for bare modifier presses or dead keys.
 */
export function keyboardEventToCombo(ev: KeyEventLike, isMac = false): string | null {
  if (ev.key === "Dead" || ev.key === "Process") return null;

  let keyToken: string;
  if (ev.key === "Unidentified") {
    const fallback = ev.code ? CODE_FALLBACK_KEYS.get(ev.code) : undefined;
    if (!fallback) return null;
    keyToken = fallback;
  } else {
    keyToken = ev.code === "Space" || ev.key === " " ? "Space" : ev.key;
  }

  const mainKey = normalizeMainKey(keyToken);
  if (!mainKey) return null;

  const mods: string[] = [];
  const primaryPressed = isMac ? ev.metaKey : ev.ctrlKey;
  const secondaryCtrlPressed = isMac && ev.ctrlKey;
  const secondaryMetaPressed = !isMac && ev.metaKey;

  if (primaryPressed) mods.push("Mod");
  if (secondaryCtrlPressed) mods.push("Ctrl");
  if (secondaryMetaPressed) mods.push("Meta");
  if (ev.altKey) mods.push("Alt");

  // Only include Shift when paired with modifiers, letters, or special keys (avoid Shift+/ hiding `?`)
  const isPrintableSymbol = mainKey.length === 1 && !/^[A-Z]$/.test(mainKey);
  if (ev.shiftKey && (mods.length > 0 || !isPrintableSymbol)) {
    mods.push("Shift");
  }

  return mods.length > 0 ? `${mods.join("+")}+${mainKey}` : mainKey;
}

/**
 * Normalizes a combo for runtime matching on the current platform.
 * On non-macOS platforms, `Ctrl` aliases `Mod` while `Meta` remains distinct;
 * on macOS, `Meta` aliases `Mod` while `Ctrl` remains distinct.
 */
export function normalizeComboForPlatform(combo: string, isMac = false): string {
  const norm = normalizeKeyCombo(combo);
  if (!norm) return combo;

  const parts = splitComboTokens(norm);
  if (parts.length <= 1) return norm;
  const mainKey = parts[parts.length - 1];
  const primaryAlias = isMac ? "Meta" : "Ctrl";
  const mods = new Set(parts.slice(0, -1).map((m) => (m === primaryAlias ? "Mod" : m)));
  const orderedMods = MODIFIER_ORDER.filter((m) => mods.has(m));
  return orderedMods.length > 0 ? `${orderedMods.join("+")}+${mainKey}` : mainKey;
}

/**
 * Returns equivalent lookup keys for a pressed combo on the current platform so rules
 * authored with `Ctrl+...` still match `keyboardEventToCombo(..., false)` (`Mod+...`).
 */
export function expandPlatformComboVariants(combo: string, isMac = false): string[] {
  if (isMac || !combo.startsWith("Mod+")) return [combo];
  return [combo, `Ctrl+${combo.slice(4)}`];
}

export function resolveFeatureKeybind(raw: unknown, defaultKey: string): string {
  return typeof raw === "string" ? (normalizeKeyCombo(raw) ?? defaultKey) : defaultKey;
}

export function matchesKeyEventCombo(
  ev: KeyEventLike,
  configuredKey: string | undefined,
  defaultKey: string,
  isMac = false
): boolean {
  const target = normalizeComboForPlatform(
    resolveFeatureKeybind(configuredKey, defaultKey),
    isMac
  );
  const pressed = keyboardEventToCombo(ev, isMac);
  return pressed !== null && pressed === target;
}

export function formatTriggerBadge(rule: InputRule): string {
  if (rule.triggerMode === "auto") return "Auto";
  if (rule.triggerMode === "confirm") {
    const key = normalizeKeyCombo(rule.confirmKey ?? "") ?? rule.confirmKey ?? "?";
    return t("badge.confirm", { key });
  }
  const hk = normalizeHotkey(rule.hotkey ?? "") ?? rule.hotkey ?? "?";
  return t("badge.hotkey", { hotkey: hk });
}
