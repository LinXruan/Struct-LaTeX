import type { App, PluginManifest } from "obsidian";
import { t } from "../i18n";
import { stripUtf8Bom } from "../input/ruleHash";
import {
  cloneTriggerRule,
  compileTriggerRules,
  createDefaultTriggerFile,
  validateTriggerFile,
  validateTriggerRuleList,
} from "../input/triggerEngine";
import {
  CompiledTriggerRule,
  TriggerCategory,
  TriggerFileData,
  TriggerRule,
} from "../input/triggerTypes";
import {
  createSerialAsyncQueue,
  ensureStorageDir,
  normalizeVaultPath,
  RuleStorageAdapter,
  RuleStoreAppLike,
} from "./storeUtils";

const TRIGGER_CATEGORIES: readonly TriggerCategory[] = [
  "jump",
  "jumpRightMulti",
  "jumpLeftSingle",
  "jumpLeftMulti",
  "delete",
];

export function serializeTriggerFile(data: TriggerFileData): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

export class TriggerStore {
  readonly filePath: string;
  private readonly dirPath: string;
  private readonly adapter: RuleStorageAdapter;
  private readonly enqueue = createSerialAsyncQueue();
  private readonly rulesByCategory = new Map<TriggerCategory, TriggerRule[]>();
  private readonly compiledByCategory = new Map<TriggerCategory, CompiledTriggerRule[]>();
  private ephemeral: {
    rulesByCategory: Map<TriggerCategory, TriggerRule[]>;
    compiledByCategory: Map<TriggerCategory, CompiledTriggerRule[]>;
  } | null = null;
  private lastPersistedData: TriggerFileData;
  private loadError: string | null = null;
  private saveEpoch = 0;

  constructor(app: App | RuleStoreAppLike, manifest: Pick<PluginManifest, "id" | "dir">) {
    this.adapter = app.vault.adapter;
    this.dirPath = normalizeVaultPath(
      manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`
    );
    this.filePath = normalizeVaultPath(`${this.dirPath}/trigger.json`);
    const defaults = createDefaultTriggerFile();
    this.applyData(defaults);
    this.lastPersistedData = this.toPayload();
  }

  getRules(category: TriggerCategory): TriggerRule[] {
    const map = this.ephemeral ? this.ephemeral.rulesByCategory : this.rulesByCategory;
    return map.get(category) ?? [];
  }

  getCompiled(category: TriggerCategory): CompiledTriggerRule[] {
    const map = this.ephemeral ? this.ephemeral.compiledByCategory : this.compiledByCategory;
    return map.get(category) ?? [];
  }

  hasEphemeralOverride(): boolean {
    return this.ephemeral !== null;
  }

  getOfficialDefaultData(): TriggerFileData {
    return createDefaultTriggerFile();
  }

  /**
   * Installs or clears a pure in-memory trigger override without touching persisted disk state.
   */
  setEphemeralData(data: TriggerFileData | null): void {
    if (data === null) {
      this.ephemeral = null;
      return;
    }
    const validation = validateTriggerFile(data);
    if (!validation.valid) {
      throw new Error(validation.errors[0] ?? t("store.saveRejected"));
    }
    this.ephemeral = this.buildCategoryMaps(data);
  }

  getLoadError(): string | null {
    return this.loadError;
  }

  private buildCategoryMaps(data: TriggerFileData): {
    rulesByCategory: Map<TriggerCategory, TriggerRule[]>;
    compiledByCategory: Map<TriggerCategory, CompiledTriggerRule[]>;
  } {
    const rulesByCategory = new Map<TriggerCategory, TriggerRule[]>();
    const compiledByCategory = new Map<TriggerCategory, CompiledTriggerRule[]>();
    const rawMap: Record<TriggerCategory, readonly TriggerRule[]> = {
      jump: data.jumpRules,
      jumpRightMulti: data.jumpRightMultiRules ?? [],
      jumpLeftSingle: data.jumpLeftSingleRules ?? [],
      jumpLeftMulti: data.jumpLeftMultiRules ?? [],
      delete: data.deleteRules,
    };
    for (const cat of TRIGGER_CATEGORIES) {
      const cloned = rawMap[cat].map((r) => cloneTriggerRule(r));
      rulesByCategory.set(cat, cloned);
      compiledByCategory.set(cat, compileTriggerRules(cloned));
    }
    return { rulesByCategory, compiledByCategory };
  }

  private applyData(data: TriggerFileData): void {
    const built = this.buildCategoryMaps(data);
    for (const cat of TRIGGER_CATEGORIES) {
      this.rulesByCategory.set(cat, built.rulesByCategory.get(cat) ?? []);
      this.compiledByCategory.set(cat, built.compiledByCategory.get(cat) ?? []);
    }
  }

  private toPayload(overrides?: Partial<Record<TriggerCategory, TriggerRule[]>>): TriggerFileData {
    const pick = (cat: TriggerCategory) =>
      (overrides?.[cat] ?? this.getRules(cat)).map((r) => cloneTriggerRule(r));
    return {
      version: 1,
      jumpRules: pick("jump"),
      jumpRightMultiRules: pick("jumpRightMulti"),
      jumpLeftSingleRules: pick("jumpLeftSingle"),
      jumpLeftMultiRules: pick("jumpLeftMulti"),
      deleteRules: pick("delete"),
    };
  }

  private clonePayload(data: TriggerFileData): TriggerFileData {
    return {
      version: 1,
      jumpRules: data.jumpRules.map((r) => cloneTriggerRule(r)),
      jumpRightMultiRules: (data.jumpRightMultiRules ?? []).map((r) => cloneTriggerRule(r)),
      jumpLeftSingleRules: (data.jumpLeftSingleRules ?? []).map((r) => cloneTriggerRule(r)),
      jumpLeftMultiRules: (data.jumpLeftMultiRules ?? []).map((r) => cloneTriggerRule(r)),
      deleteRules: data.deleteRules.map((r) => cloneTriggerRule(r)),
    };
  }

  private recordPersisted(
    data: TriggerFileData,
    baseSaveEpoch: number,
    loadError: string | null = null
  ): void {
    const snapshot = this.clonePayload(data);
    this.lastPersistedData = snapshot;
    if (this.saveEpoch === baseSaveEpoch) {
      this.applyData(snapshot);
      this.loadError = loadError;
    }
  }

  private async writeTriggerFile(data: TriggerFileData): Promise<void> {
    await ensureStorageDir(this.adapter, this.dirPath);
    await this.adapter.write(this.filePath, serializeTriggerFile(data));
  }

  private async commitPayload(payload: TriggerFileData): Promise<void> {
    if (this.ephemeral !== null) {
      throw new Error("Cannot persist triggers while an ephemeral profile is active.");
    }
    const epoch = ++this.saveEpoch;
    this.applyData(payload);
    this.loadError = null;
    const diskPayload = this.toPayload();

    await this.enqueue(async () => {
      try {
        await this.writeTriggerFile(diskPayload);
        this.lastPersistedData = diskPayload;
      } catch (err) {
        if (this.saveEpoch === epoch) {
          this.applyData(this.lastPersistedData);
        }
        throw err;
      }
    });
  }

  async load(): Promise<{ loadError: string | null }> {
    const baseSaveEpoch = this.saveEpoch;
    return this.enqueue(async () => {
      if (!(await this.adapter.exists(this.filePath))) {
        const defaults = createDefaultTriggerFile();
        await this.writeTriggerFile(defaults);
        this.recordPersisted(defaults, baseSaveEpoch);
        return { loadError: null };
      }

      try {
        const raw = await this.adapter.read(this.filePath);
        const parsed: unknown = JSON.parse(stripUtf8Bom(raw));
        const validation = validateTriggerFile(parsed);
        if (!validation.valid) {
          const errMsg = validation.errors[0] ?? t("trigger.store.invalidFormat");
          this.recordPersisted(createDefaultTriggerFile(), baseSaveEpoch, errMsg);
          return { loadError: errMsg };
        }

        this.recordPersisted(parsed as TriggerFileData, baseSaveEpoch);
        return { loadError: null };
      } catch (err) {
        const errMsg = t("trigger.store.readError", { msg: (err as Error).message });
        this.recordPersisted(createDefaultTriggerFile(), baseSaveEpoch, errMsg);
        return { loadError: errMsg };
      }
    });
  }

  async saveCategory(category: TriggerCategory, nextRules: TriggerRule[]): Promise<void> {
    const check = validateTriggerRuleList(nextRules);
    if (!check.valid) {
      throw new Error(check.errors[0] ?? t("store.saveRejected"));
    }

    const payload = this.toPayload({ [category]: nextRules });
    const fullCheck = validateTriggerFile(payload);
    if (!fullCheck.valid) {
      throw new Error(fullCheck.errors[0] ?? t("store.saveRejected"));
    }

    await this.commitPayload(payload);
  }

  async mutateCategory(
    category: TriggerCategory,
    updater: (current: readonly TriggerRule[]) => TriggerRule[] | null
  ): Promise<boolean> {
    const next = updater(this.getRules(category).map((r) => cloneTriggerRule(r)));
    if (!next) return false;
    await this.saveCategory(category, next);
    return true;
  }

  exportJson(): string {
    return serializeTriggerFile(this.toPayload());
  }

  async importJson(raw: string): Promise<void> {
    const parsed: unknown = JSON.parse(stripUtf8Bom(raw));
    const validation = validateTriggerFile(parsed);
    if (!validation.valid) {
      throw new Error(validation.errors.slice(0, 3).join("\n"));
    }
    await this.commitPayload(parsed as TriggerFileData);
  }

  async resetCategory(category: TriggerCategory): Promise<void> {
    await this.saveCategory(category, []);
  }
}
