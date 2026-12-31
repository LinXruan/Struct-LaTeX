import type { App, PluginManifest } from "obsidian";
import { Locale, t } from "../i18n";
import { createDefaultRulesFile } from "../input/defaultRules";
import { CompiledRuleSet, compileRules } from "../input/ruleCompiler";
import { computeRulesHash, serializeRulesFile, stripUtf8Bom } from "../input/ruleHash";
import { InputRule, RulesFileData } from "../input/types";
import { cloneRule, validateRulesFile } from "../input/validation";
import {
  createSerialAsyncQueue,
  ensureStorageDir,
  normalizeVaultPath,
  RuleStorageAdapter,
  RuleStoreAppLike,
} from "./storeUtils";

export type { RuleStorageAdapter, RuleStoreAppLike } from "./storeUtils";

const SUPPORTED_LOCALES: readonly Locale[] = ["zh", "en"];

export class RuleStore {
  readonly filePath: string;
  readonly templatePaths: Record<Locale, string>;
  private readonly dirPath: string;
  private readonly adapter: RuleStorageAdapter;
  private readonly enqueue = createSerialAsyncQueue();
  private rules: InputRule[] = [];
  private lastPersistedRules: InputRule[] = [];
  private compiled: CompiledRuleSet;
  private ephemeral: { rules: InputRule[]; compiled: CompiledRuleSet } | null = null;
  private loadError: string | null = null;
  private saveEpoch = 0;

  constructor(app: App | RuleStoreAppLike, manifest: Pick<PluginManifest, "id" | "dir">) {
    this.adapter = app.vault.adapter;
    this.dirPath = normalizeVaultPath(
      manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`
    );
    this.filePath = normalizeVaultPath(`${this.dirPath}/rules.json`);
    this.templatePaths = {
      zh: normalizeVaultPath(`${this.dirPath}/rules_zh.json`),
      en: normalizeVaultPath(`${this.dirPath}/rules_en.json`),
    };
    const defaults = createDefaultRulesFile("zh");
    this.rules = defaults.rules.map((r) => cloneRule(r));
    this.lastPersistedRules = this.rules.map((r) => cloneRule(r));
    this.compiled = compileRules(this.rules);
  }

  getRules(): InputRule[] {
    return this.ephemeral ? this.ephemeral.rules : this.rules;
  }

  getCompiled(): CompiledRuleSet {
    return this.ephemeral ? this.ephemeral.compiled : this.compiled;
  }

  hasEphemeralOverride(): boolean {
    return this.ephemeral !== null;
  }

  getOfficialDefaultRules(locale: Locale = "zh"): InputRule[] {
    return createDefaultRulesFile(locale).rules.map((r) => cloneRule(r));
  }

  /**
   * Installs or clears a pure in-memory rule override without touching persisted disk state.
   */
  setEphemeralRules(nextRules: readonly InputRule[] | null): void {
    if (nextRules === null) {
      this.ephemeral = null;
      return;
    }
    const cloned = nextRules.map((r) => cloneRule(r));
    const validation = validateRulesFile({ version: 1, rules: cloned });
    if (!validation.valid) {
      throw new Error(validation.errors[0] ?? t("store.saveRejected"));
    }
    this.ephemeral = {
      rules: cloned,
      compiled: compileRules(cloned),
    };
  }

  getLoadError(): string | null {
    return this.loadError;
  }

  private applyRules(nextRules: readonly InputRule[]): void {
    this.rules = nextRules.map((r) => cloneRule(r));
    this.compiled = compileRules(this.rules);
  }

  private recordPersisted(
    nextRules: readonly InputRule[],
    baseSaveEpoch: number,
    loadError: string | null = null
  ): void {
    this.lastPersistedRules = nextRules.map((r) => cloneRule(r));
    if (this.saveEpoch === baseSaveEpoch) {
      this.applyRules(nextRules);
      this.loadError = loadError;
    }
  }

  private async writeRulesFile(data: RulesFileData, targetPath = this.filePath): Promise<void> {
    await ensureStorageDir(this.adapter, this.dirPath);
    await this.adapter.write(targetPath, serializeRulesFile(data));
  }

  private async readValidRulesFile(
    path: string
  ): Promise<{ raw: string; data: RulesFileData; hash: string } | null> {
    if (!(await this.adapter.exists(path))) return null;
    try {
      const raw = await this.adapter.read(path);
      const parsed: unknown = JSON.parse(stripUtf8Bom(raw));
      if (!validateRulesFile(parsed).valid) return null;
      return {
        raw,
        data: parsed as RulesFileData,
        hash: computeRulesHash(raw),
      };
    } catch {
      return null;
    }
  }

  /**
   * Ensures `rules_zh.json` and `rules_en.json` exist and stay synced with the
   * latest built-in defaults on plugin upgrade, while collecting prior template hashes.
   */
  private async syncOfficialTemplates(): Promise<{
    latestHashes: Record<Locale, string>;
    officialHashes: Set<string>;
  }> {
    const latestHashes = {} as Record<Locale, string>;
    const officialHashes = new Set<string>();

    for (const locale of SUPPORTED_LOCALES) {
      const tplPath = this.templatePaths[locale];
      const existing = await this.readValidRulesFile(tplPath);
      if (existing) {
        officialHashes.add(existing.hash);
      }

      const expectedData = createDefaultRulesFile(locale);
      const expectedText = serializeRulesFile(expectedData);
      const expectedHash = computeRulesHash(expectedText);

      latestHashes[locale] = expectedHash;
      officialHashes.add(expectedHash);

      if (!existing || existing.hash !== expectedHash) {
        await ensureStorageDir(this.adapter, this.dirPath);
        await this.adapter.write(tplPath, expectedText);
      }
    }

    return { latestHashes, officialHashes };
  }

  private async loadRulesFromTemplate(locale: Locale): Promise<RulesFileData> {
    const existing = await this.readValidRulesFile(this.templatePaths[locale]);
    if (existing) {
      return {
        version: 1,
        rules: existing.data.rules.map((r) => cloneRule(r)),
      };
    }
    const fallback = createDefaultRulesFile(locale);
    await this.writeRulesFile(fallback, this.templatePaths[locale]);
    return fallback;
  }

  async load(activeLocale: Locale = "zh"): Promise<{ loadError: string | null }> {
    const baseSaveEpoch = this.saveEpoch;
    return this.enqueue(async () => {
      const { latestHashes, officialHashes } = await this.syncOfficialTemplates();

      if (!(await this.adapter.exists(this.filePath))) {
        const initialData = await this.loadRulesFromTemplate(activeLocale);
        await this.writeRulesFile(initialData);
        this.recordPersisted(initialData.rules, baseSaveEpoch);
        return { loadError: null };
      }

      try {
        const raw = await this.adapter.read(this.filePath);
        const parsed: unknown = JSON.parse(stripUtf8Bom(raw));
        const validation = validateRulesFile(parsed);
        if (!validation.valid) {
          const errMsg = validation.errors[0] ?? t("store.invalidFormat");
          this.recordPersisted(createDefaultRulesFile(activeLocale).rules, baseSaveEpoch, errMsg);
          return { loadError: errMsg };
        }

        const currentHash = computeRulesHash(raw);
        if (officialHashes.has(currentHash) && currentHash !== latestHashes[activeLocale]) {
          const targetData = await this.loadRulesFromTemplate(activeLocale);
          await this.writeRulesFile(targetData);
          this.recordPersisted(targetData.rules, baseSaveEpoch);
          return { loadError: null };
        }

        this.recordPersisted((parsed as RulesFileData).rules, baseSaveEpoch);
        return { loadError: null };
      } catch (err) {
        const errMsg = t("store.readError", { msg: (err as Error).message });
        this.recordPersisted(createDefaultRulesFile(activeLocale).rules, baseSaveEpoch, errMsg);
        return { loadError: errMsg };
      }
    });
  }

  /**
   * Switches `rules.json` to `targetLocale` when its SHA-256 matches any official
   * template (`rules_zh.json` or `rules_en.json`), preserving user-edited files.
   */
  async syncRulesForLocale(targetLocale: Locale): Promise<boolean> {
    if (this.ephemeral !== null) return false;
    const baseSaveEpoch = this.saveEpoch;
    return this.enqueue(async () => {
      const { latestHashes, officialHashes } = await this.syncOfficialTemplates();

      if (!(await this.adapter.exists(this.filePath))) {
        const targetData = await this.loadRulesFromTemplate(targetLocale);
        await this.writeRulesFile(targetData);
        this.recordPersisted(targetData.rules, baseSaveEpoch);
        return true;
      }

      const existing = await this.readValidRulesFile(this.filePath);
      if (!existing) return false;
      if (!officialHashes.has(existing.hash) || existing.hash === latestHashes[targetLocale]) {
        return false;
      }

      const targetData = await this.loadRulesFromTemplate(targetLocale);
      await this.writeRulesFile(targetData);
      this.recordPersisted(targetData.rules, baseSaveEpoch);
      return true;
    });
  }

  async save(nextRules: InputRule[]): Promise<void> {
    if (this.ephemeral !== null) {
      throw new Error("Cannot persist rules while an ephemeral profile is active.");
    }
    const payload: RulesFileData = {
      version: 1,
      rules: nextRules.map((r) => cloneRule(r)),
    };
    const validation = validateRulesFile(payload);
    if (!validation.valid) {
      throw new Error(validation.errors[0] ?? t("store.saveRejected"));
    }

    const epoch = ++this.saveEpoch;
    this.applyRules(payload.rules);
    this.loadError = null;

    await this.enqueue(async () => {
      try {
        await this.writeRulesFile(payload);
        this.lastPersistedRules = payload.rules.map((r) => cloneRule(r));
      } catch (err) {
        if (this.saveEpoch === epoch) {
          this.applyRules(this.lastPersistedRules);
        }
        throw err;
      }
    });
  }

  async mutate(updater: (current: readonly InputRule[]) => InputRule[] | null): Promise<boolean> {
    const next = updater(this.rules.map((r) => cloneRule(r)));
    if (!next) return false;
    await this.save(next);
    return true;
  }

  exportJson(): string {
    return serializeRulesFile({ version: 1, rules: this.rules });
  }

  async importJson(raw: string): Promise<void> {
    const parsed: unknown = JSON.parse(stripUtf8Bom(raw));
    const validation = validateRulesFile(parsed);
    if (!validation.valid) {
      throw new Error(validation.errors.slice(0, 3).join("\n"));
    }
    await this.save((parsed as RulesFileData).rules);
  }

  async resetToDefaults(activeLocale: Locale = "zh"): Promise<void> {
    if (this.ephemeral !== null) {
      throw new Error("Cannot reset persisted rules while an ephemeral profile is active.");
    }
    const baseSaveEpoch = this.saveEpoch;
    await this.enqueue(async () => {
      await this.syncOfficialTemplates();
      const templateData = await this.loadRulesFromTemplate(activeLocale);
      const validation = validateRulesFile(templateData);
      if (!validation.valid) {
        throw new Error(validation.errors[0] ?? t("store.saveRejected"));
      }
      await this.writeRulesFile(templateData);
      this.recordPersisted(templateData.rules, baseSaveEpoch);
    });
  }
}
