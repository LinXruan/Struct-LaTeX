import type { App, PluginManifest } from "obsidian";
import { Locale, t } from "../i18n";
import { createDefaultRulesFile } from "../input/defaultRules";
import { CompiledRuleSet, compileRules } from "../input/ruleCompiler";
import {
  parseRuleImportPayload,
  RuleImportMode,
  summarizeMergeImport,
} from "../input/ruleGuide";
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
  private writeLocked = false;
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

  isWriteLocked(): boolean {
    return this.writeLocked || this.ephemeral !== null;
  }

  setWriteLocked(locked: boolean): void {
    this.writeLocked = locked;
  }

  private assertWritable(action = "persist rules"): void {
    if (this.isWriteLocked()) {
      throw new Error(`Cannot ${action} while an ephemeral profile is active.`);
    }
  }

  private validateAndCloneRules(nextRules: readonly InputRule[]): InputRule[] {
    const validation = validateRulesFile({ version: 1, rules: nextRules });
    if (!validation.valid) {
      throw new Error(validation.errors[0] ?? t("store.saveRejected"));
    }
    return nextRules.map((r) => cloneRule(r));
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
    const cloned = this.validateAndCloneRules(nextRules);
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
    this.assertWritable("persist rules");
    await ensureStorageDir(this.adapter, this.dirPath);
    this.assertWritable("persist rules");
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
        if (this.isWriteLocked()) continue;
        await ensureStorageDir(this.adapter, this.dirPath);
        if (this.isWriteLocked()) continue;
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
    if (!this.isWriteLocked()) {
      await this.writeRulesFile(fallback, this.templatePaths[locale]);
    }
    return fallback;
  }

  async load(activeLocale: Locale = "zh"): Promise<{ loadError: string | null }> {
    const baseSaveEpoch = this.saveEpoch;
    return this.enqueue(async () => {
      const { latestHashes, officialHashes } = await this.syncOfficialTemplates();

      if (!(await this.adapter.exists(this.filePath))) {
        const initialData = await this.loadRulesFromTemplate(activeLocale);
        if (!this.isWriteLocked()) {
          await this.writeRulesFile(initialData);
        }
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
          if (!this.isWriteLocked()) {
            await this.writeRulesFile(targetData);
          }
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
    if (this.isWriteLocked()) return false;
    const baseSaveEpoch = this.saveEpoch;
    return this.enqueue(async () => {
      if (this.isWriteLocked()) return false;
      const { latestHashes, officialHashes } = await this.syncOfficialTemplates();
      if (this.isWriteLocked()) return false;

      if (await this.adapter.exists(this.filePath)) {
        const existing = await this.readValidRulesFile(this.filePath);
        if (
          !existing ||
          this.isWriteLocked() ||
          !officialHashes.has(existing.hash) ||
          existing.hash === latestHashes[targetLocale]
        ) {
          return false;
        }
      } else if (this.isWriteLocked()) {
        return false;
      }

      const targetData = await this.loadRulesFromTemplate(targetLocale);
      if (this.isWriteLocked()) return false;
      await this.writeRulesFile(targetData);
      this.recordPersisted(targetData.rules, baseSaveEpoch);
      return true;
    });
  }

  async save(nextRules: InputRule[]): Promise<void> {
    this.assertWritable("persist rules");
    const payload: RulesFileData = {
      version: 1,
      rules: this.validateAndCloneRules(nextRules),
    };

    const epoch = ++this.saveEpoch;
    this.applyRules(payload.rules);
    this.loadError = null;

    await this.enqueue(async () => {
      try {
        this.assertWritable("persist rules");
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
    this.assertWritable("persist rules");
    const next = updater(this.rules.map((r) => cloneRule(r)));
    if (!next) return false;
    await this.save(next);
    return true;
  }

  exportJson(): string {
    return serializeRulesFile({ version: 1, rules: this.rules });
  }

  async importJson(raw: string): Promise<void> {
    this.assertWritable("import rules");
    const parsed: unknown = JSON.parse(stripUtf8Bom(raw));
    const validation = validateRulesFile(parsed);
    if (!validation.valid) {
      throw new Error(validation.errors.slice(0, 3).join("\n"));
    }
    await this.save((parsed as RulesFileData).rules);
  }

  async importRules(
    raw: string,
    mode: RuleImportMode = "merge"
  ): Promise<{ mode: RuleImportMode; added: number; updated: number; total: number }> {
    this.assertWritable("import rules");
    const parsed = parseRuleImportPayload(raw);
    if (!parsed.ok) {
      throw new Error(parsed.errors.slice(0, 3).join("\n"));
    }
    if (mode === "replace") {
      if (parsed.payload.sourceKind !== "file") {
        throw new Error(t("import.errReplaceRequiresFile"));
      }
      await this.save(parsed.payload.rules);
      return {
        mode: "replace",
        added: parsed.payload.rules.length,
        updated: 0,
        total: parsed.payload.rules.length,
      };
    }
    const summary = summarizeMergeImport(this.rules, parsed.payload.rules);
    await this.save(summary.mergedRules);
    return {
      mode: "merge",
      added: summary.addedCount,
      updated: summary.updatedCount,
      total: summary.totalCount,
    };
  }

  async resetToDefaults(activeLocale: Locale = "zh"): Promise<void> {
    this.assertWritable("reset persisted rules");
    const baseSaveEpoch = this.saveEpoch;
    await this.enqueue(async () => {
      this.assertWritable("reset persisted rules");
      await this.syncOfficialTemplates();
      this.assertWritable("reset persisted rules");
      const templateData = await this.loadRulesFromTemplate(activeLocale);
      const validation = validateRulesFile(templateData);
      if (!validation.valid) {
        throw new Error(validation.errors[0] ?? t("store.saveRejected"));
      }
      this.assertWritable("reset persisted rules");
      await this.writeRulesFile(templateData);
      this.recordPersisted(templateData.rules, baseSaveEpoch);
    });
  }
}
