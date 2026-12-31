import { Locale } from "../i18n/types";
import { TriggerCategory, TriggerFileData, TriggerRule } from "../input/triggerTypes";
import { DEFAULT_PLUGIN_SETTINGS, InputRule, PluginSettings } from "../input/types";
import { normalizePluginSettings } from "./settingsNormalizer";

const TRIGGER_CATEGORIES: readonly TriggerCategory[] = [
  "jump",
  "jumpRightMulti",
  "jumpLeftSingle",
  "jumpLeftMulti",
  "delete",
];

export type EphemeralProfileBase = "official" | "current";

export interface EphemeralProfileRequest {
  /** Base configuration source: `"official"` (built-in defaults) or `"current"` (persisted vault state). */
  base?: EphemeralProfileBase;
  /** Locale for built-in official rules when `base === "official"` (defaults to `"zh"`). */
  locale?: Locale;
  /** Optional partial settings overrides applied on top of the selected base. */
  settingsPatch?: Partial<PluginSettings>;
  /** Optional explicit smart-input rule list override (pure in-memory, never persisted). */
  rules?: readonly InputRule[];
  /** Optional explicit trigger rules payload override (pure in-memory, never persisted). */
  triggers?: TriggerFileData;
}

export interface EphemeralProfileStatus {
  active: boolean;
  base: EphemeralProfileBase | null;
  locale: Locale | null;
  ruleCount: number;
  triggerRuleCount: number;
  settings: PluginSettings;
}

export interface RuleStoreOverlayLike {
  getRules(): InputRule[];
  hasEphemeralOverride(): boolean;
  isWriteLocked(): boolean;
  setWriteLocked(locked: boolean): void;
  getOfficialDefaultRules(locale?: Locale): InputRule[];
  setEphemeralRules(nextRules: readonly InputRule[] | null): void;
}

export interface TriggerStoreOverlayLike {
  getRules(category: TriggerCategory): TriggerRule[];
  hasEphemeralOverride(): boolean;
  isWriteLocked(): boolean;
  setWriteLocked(locked: boolean): void;
  getOfficialDefaultData(): TriggerFileData;
  setEphemeralData(data: TriggerFileData | null): void;
}

export interface EphemeralProfileHost {
  settings: PluginSettings;
  ruleStore: RuleStoreOverlayLike;
  triggerStore: TriggerStoreOverlayLike;
  onProfileChanged: () => void;
}

function resolveLocale(raw: unknown): Locale {
  return raw === "en" ? "en" : "zh";
}

function resolveBase(raw: unknown): EphemeralProfileBase {
  return raw === "current" ? "current" : "official";
}

/**
 * Coordinates pure in-memory runtime overrides across `PluginSettings`, `RuleStore`,
 * and `TriggerStore` without ever modifying persisted vault files on disk.
 *
 * Repeated `apply()` calls preserve the original `persistedSettingsBackup` so even an
 * interrupted run remains idempotently restorable via `clear()`.
 */
export class EphemeralProfileController {
  private persistedSettingsBackup: PluginSettings | null = null;
  private activeMeta: { base: EphemeralProfileBase; locale: Locale | null } | null = null;

  constructor(private readonly host: EphemeralProfileHost) {}

  isActive(): boolean {
    return (
      this.persistedSettingsBackup !== null ||
      this.host.ruleStore.isWriteLocked() ||
      this.host.triggerStore.isWriteLocked()
    );
  }

  private countTriggerRules(): number {
    let total = 0;
    for (const cat of TRIGGER_CATEGORIES) {
      total += this.host.triggerStore.getRules(cat).length;
    }
    return total;
  }

  getStatus(): EphemeralProfileStatus {
    return {
      active: this.isActive(),
      base: this.activeMeta?.base ?? null,
      locale: this.activeMeta?.locale ?? null,
      ruleCount: this.host.ruleStore.getRules().length,
      triggerRuleCount: this.countTriggerRules(),
      settings: { ...this.host.settings },
    };
  }

  apply(request: EphemeralProfileRequest = {}): EphemeralProfileStatus {
    const base = resolveBase(request.base);
    const explicitLocale: Locale | null =
      request.locale === "en" || request.locale === "zh" ? request.locale : null;
    const locale = resolveLocale(request.locale);
    const originalSettings = this.persistedSettingsBackup ?? { ...this.host.settings };
    const baseSettings = base === "official" ? DEFAULT_PLUGIN_SETTINGS : originalSettings;
    const localePatch: Partial<PluginSettings> =
      base === "official" &&
      explicitLocale !== null &&
      request.settingsPatch?.language === undefined
        ? { language: explicitLocale }
        : {};
    const nextSettings = normalizePluginSettings({
      ...baseSettings,
      ...localePatch,
      ...(request.settingsPatch ?? {}),
    });

    const nextRules: readonly InputRule[] | null =
      request.rules !== undefined
        ? request.rules
        : base === "official"
          ? this.host.ruleStore.getOfficialDefaultRules(locale)
          : null;

    const nextTriggers: TriggerFileData | null =
      request.triggers !== undefined
        ? request.triggers
        : base === "official"
          ? this.host.triggerStore.getOfficialDefaultData()
          : null;

    const prevRuleOverlay = this.host.ruleStore.hasEphemeralOverride()
      ? this.host.ruleStore.getRules()
      : null;

    this.host.ruleStore.setEphemeralRules(nextRules);
    try {
      this.host.triggerStore.setEphemeralData(nextTriggers);
    } catch (err) {
      this.host.ruleStore.setEphemeralRules(prevRuleOverlay);
      throw err;
    }

    this.host.ruleStore.setWriteLocked(true);
    this.host.triggerStore.setWriteLocked(true);

    if (this.persistedSettingsBackup === null) {
      this.persistedSettingsBackup = originalSettings;
    }
    Object.assign(this.host.settings, nextSettings);
    this.activeMeta = {
      base,
      locale: base === "official" && request.rules === undefined ? locale : null,
    };
    this.host.onProfileChanged();
    return this.getStatus();
  }

  patchSettings(patch: Partial<PluginSettings>): EphemeralProfileStatus {
    if (this.persistedSettingsBackup === null) {
      this.persistedSettingsBackup = { ...this.host.settings };
    }
    this.host.ruleStore.setWriteLocked(true);
    this.host.triggerStore.setWriteLocked(true);
    if (this.activeMeta === null) {
      this.activeMeta = { base: "current", locale: null };
    }
    const nextSettings = normalizePluginSettings({
      ...this.host.settings,
      ...patch,
    });
    Object.assign(this.host.settings, nextSettings);
    this.host.onProfileChanged();
    return this.getStatus();
  }

  clear(options?: { silent?: boolean }): EphemeralProfileStatus {
    const wasActive = this.isActive();
    if (this.persistedSettingsBackup !== null) {
      Object.assign(this.host.settings, this.persistedSettingsBackup);
      this.persistedSettingsBackup = null;
    }
    this.activeMeta = null;
    this.host.ruleStore.setEphemeralRules(null);
    this.host.triggerStore.setEphemeralData(null);
    this.host.ruleStore.setWriteLocked(false);
    this.host.triggerStore.setWriteLocked(false);
    if (wasActive && !options?.silent) {
      this.host.onProfileChanged();
    }
    return this.getStatus();
  }
}
