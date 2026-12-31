import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { App, Command, PluginManifest } from "obsidian";
import { getLocale, setLocale } from "../../src/i18n";
import { TriggerFileData } from "../../src/input/triggerTypes";
import { DEFAULT_PLUGIN_SETTINGS, InputRule, PluginSettings } from "../../src/input/types";
import StructLatexPlugin from "../../src/main";
import { EphemeralProfileController } from "../../src/settings/ephemeralProfile";
import { RuleStorageAdapter, RuleStore, RuleStoreAppLike } from "../../src/settings/ruleStore";
import { TriggerStore } from "../../src/settings/triggerStore";

function createTrackedMemoryApp(): {
  app: RuleStoreAppLike;
  files: Map<string, string>;
  getWriteCount: () => number;
  resetWriteCount: () => void;
} {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  let writeCount = 0;
  const adapter: RuleStorageAdapter = {
    async exists(path: string): Promise<boolean> {
      return files.has(path) || dirs.has(path);
    },
    async mkdir(path: string): Promise<void> {
      dirs.add(path);
    },
    async read(path: string): Promise<string> {
      const content = files.get(path);
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return content;
    },
    async write(path: string, data: string): Promise<void> {
      writeCount += 1;
      files.set(path, data);
    },
  };
  return {
    app: { vault: { configDir: ".obsidian", adapter } },
    files,
    getWriteCount: () => writeCount,
    resetWriteCount: () => {
      writeCount = 0;
    },
  };
}

const CUSTOM_USER_RULES: InputRule[] = [
  {
    id: "user-qqa",
    name: "User Alpha",
    group: "Greek",
    type: "text",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: "qqa",
    replacement: "\\alpha",
  },
];

const CUSTOM_USER_TRIGGERS: TriggerFileData = {
  version: 1,
  jumpRules: [
    {
      id: "user-jump-o",
      name: "Jump with o",
      group: "Jump",
      type: "text",
      enabled: true,
      trigger: "o",
    },
  ],
  jumpRightMultiRules: [],
  jumpLeftSingleRules: [],
  jumpLeftMultiRules: [],
  deleteRules: [],
};

describe("EphemeralProfileController & Store Overlays", () => {
  it("isolates settings, rules, and triggers in memory with zero disk writes and full restore", async () => {
    const { app, files, getWriteCount, resetWriteCount } = createTrackedMemoryApp();
    const manifest = { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" };
    const ruleStore = new RuleStore(app, manifest);
    const triggerStore = new TriggerStore(app, manifest);

    await ruleStore.load("zh");
    await triggerStore.load();
    await ruleStore.save(CUSTOM_USER_RULES);
    await triggerStore.saveCategory("jump", CUSTOM_USER_TRIGGERS.jumpRules);

    const diskRulesBefore = files.get(ruleStore.filePath);
    const diskTriggersBefore = files.get(triggerStore.filePath);
    resetWriteCount();

    const userSettings: PluginSettings = {
      ...DEFAULT_PLUGIN_SETTINGS,
      outputDialect: "unicode",
      mathNormalizationScope: "all",
      smartJumpRightMultiKey: "Tab",
      smartJumpLeftSingleKey: "ArrowLeft",
      visualMathEnabled: false,
    };
    let refreshCount = 0;
    const ctrl = new EphemeralProfileController({
      settings: userSettings,
      ruleStore,
      triggerStore,
      onProfileChanged: () => {
        refreshCount += 1;
      },
    });

    assert.equal(ctrl.isActive(), false);
    assert.equal(ruleStore.getRules().length, 1);
    assert.equal(triggerStore.getRules("jump").length, 1);

    const applied = ctrl.apply({
      base: "official",
      locale: "zh",
      settingsPatch: { visualMathEnabled: true, smartJumpLeftSingleKey: "Shift+Tab" },
    });

    assert.equal(applied.active, true);
    assert.equal(applied.base, "official");
    assert.equal(applied.locale, "zh");
    assert.equal(applied.triggerRuleCount, 0);
    assert.ok(applied.ruleCount > 50);

    // Every non-patched setting resets cleanly to official DEFAULT_PLUGIN_SETTINGS
    assert.equal(userSettings.outputDialect, "latex");
    assert.equal(userSettings.mathNormalizationScope, "visual");
    assert.equal(userSettings.smartJumpRightMultiKey, DEFAULT_PLUGIN_SETTINGS.smartJumpRightMultiKey);
    assert.equal(userSettings.smartJumpLeftSingleKey, "Shift+Tab");
    assert.equal(userSettings.visualMathEnabled, true);
    assert.equal(ruleStore.getRules().some((r) => r.id === "user-qqa"), false);
    assert.equal(ruleStore.getRules().some((r) => r.id === "frac-slash"), true);
    assert.equal(triggerStore.getRules("jump").length, 0);
    assert.equal(triggerStore.getCompiled("jump").length, 0);
    assert.equal(refreshCount, 1);

    // Disk persistence is strictly blocked while ephemeral override is active
    await assert.rejects(() => ruleStore.save(CUSTOM_USER_RULES), /ephemeral profile/i);
    await assert.rejects(() => ruleStore.resetToDefaults("zh"), /ephemeral profile/i);
    assert.equal(await ruleStore.syncRulesForLocale("en"), false);
    await assert.rejects(() => triggerStore.saveCategory("jump", []), /ephemeral profile/i);
    assert.equal(getWriteCount(), 0);

    // Mid-scenario patchSettings keeps official rules/triggers while updating settings
    ctrl.patchSettings({ visualMathEnabled: false });
    assert.equal(userSettings.visualMathEnabled, false);
    assert.equal(ruleStore.getRules().some((r) => r.id === "frac-slash"), true);
    assert.equal(refreshCount, 2);

    // Repeated apply() (simulating recovery after a crashed run) still preserves original backup
    ctrl.apply({ base: "official", locale: "en" });
    assert.equal(userSettings.visualMathEnabled, true);
    assert.equal(refreshCount, 3);

    // Clearing restores user's exact settings, rules, and triggers with zero disk writes
    const cleared = ctrl.clear();
    assert.equal(cleared.active, false);
    assert.equal(userSettings.outputDialect, "unicode");
    assert.equal(userSettings.mathNormalizationScope, "all");
    assert.equal(userSettings.smartJumpRightMultiKey, "Tab");
    assert.equal(userSettings.smartJumpLeftSingleKey, "ArrowLeft");
    assert.equal(userSettings.visualMathEnabled, false);
    assert.equal(ruleStore.getRules().length, 1);
    assert.equal(ruleStore.getRules()[0].id, "user-qqa");
    assert.equal(triggerStore.getRules("jump").length, 1);
    assert.equal(triggerStore.getRules("jump")[0].id, "user-jump-o");
    assert.equal(refreshCount, 4);
    assert.equal(getWriteCount(), 0);
    assert.equal(files.get(ruleStore.filePath), diskRulesBefore);
    assert.equal(files.get(triggerStore.filePath), diskTriggersBefore);
  });

  it("rolls back ruleStore override transactionally if trigger payload validation fails", async () => {
    const { app } = createTrackedMemoryApp();
    const manifest = { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" };
    const ruleStore = new RuleStore(app, manifest);
    const triggerStore = new TriggerStore(app, manifest);
    await ruleStore.save(CUSTOM_USER_RULES);

    const userSettings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS, outputDialect: "unicode" };
    let refreshCount = 0;
    const ctrl = new EphemeralProfileController({
      settings: userSettings,
      ruleStore,
      triggerStore,
      onProfileChanged: () => {
        refreshCount += 1;
      },
    });

    assert.throws(() =>
      ctrl.apply({
        base: "official",
        triggers: { version: 999 } as unknown as TriggerFileData,
      })
    );

    assert.equal(ctrl.isActive(), false);
    assert.equal(ruleStore.hasEphemeralOverride(), false);
    assert.equal(ruleStore.getRules()[0].id, "user-qqa");
    assert.equal(userSettings.outputDialect, "unicode");
    assert.equal(refreshCount, 0);
  });

  it("supports base='current' with settingsPatch without overwriting user rules or triggers", async () => {
    const { app } = createTrackedMemoryApp();
    const manifest = { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" };
    const ruleStore = new RuleStore(app, manifest);
    const triggerStore = new TriggerStore(app, manifest);
    await ruleStore.save(CUSTOM_USER_RULES);
    await triggerStore.saveCategory("jump", CUSTOM_USER_TRIGGERS.jumpRules);

    const userSettings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS, outputDialect: "unicode" };
    const ctrl = new EphemeralProfileController({
      settings: userSettings,
      ruleStore,
      triggerStore,
      onProfileChanged: () => {},
    });

    ctrl.apply({ base: "current", settingsPatch: { visualMathEnabled: false } });
    assert.equal(userSettings.outputDialect, "unicode");
    assert.equal(userSettings.visualMathEnabled, false);
    assert.equal(ruleStore.getRules()[0].id, "user-qqa");
    assert.equal(triggerStore.getRules("jump")[0].id, "user-jump-o");

    ctrl.clear();
    assert.equal(userSettings.visualMathEnabled, true);
  });

  it("[BUG-03] keeps both stores write-locked on base='current' and when transitioning from official to current", async () => {
    const { app, files, getWriteCount, resetWriteCount } = createTrackedMemoryApp();
    const manifest = { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" };
    const ruleStore = new RuleStore(app, manifest);
    const triggerStore = new TriggerStore(app, manifest);
    await ruleStore.load("zh");
    await triggerStore.load();
    await ruleStore.save(CUSTOM_USER_RULES);
    await triggerStore.saveCategory("jump", CUSTOM_USER_TRIGGERS.jumpRules);
    const rulesBefore = files.get(ruleStore.filePath);
    const triggersBefore = files.get(triggerStore.filePath);
    resetWriteCount();

    const userSettings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS, outputDialect: "unicode" };
    const ctrl = new EphemeralProfileController({
      settings: userSettings,
      ruleStore,
      triggerStore,
      onProfileChanged: () => {},
    });

    ctrl.apply({ base: "current", settingsPatch: { visualMathEnabled: false } });
    assert.equal(ctrl.isActive(), true);
    assert.equal(ruleStore.hasEphemeralOverride(), false);
    assert.equal(ruleStore.isWriteLocked(), true);
    assert.equal(triggerStore.hasEphemeralOverride(), false);
    assert.equal(triggerStore.isWriteLocked(), true);

    await assert.rejects(() => ruleStore.save(CUSTOM_USER_RULES), /ephemeral profile/i);
    await assert.rejects(() => ruleStore.mutate(() => CUSTOM_USER_RULES), /ephemeral profile/i);
    await assert.rejects(() => ruleStore.importJson("{}"), /ephemeral profile/i);
    await assert.rejects(() => ruleStore.resetToDefaults("zh"), /ephemeral profile/i);
    assert.equal(await ruleStore.syncRulesForLocale("en"), false);
    await assert.rejects(() => triggerStore.saveCategory("jump", []), /ephemeral profile/i);
    await assert.rejects(() => triggerStore.mutateCategory("jump", () => []), /ephemeral profile/i);
    await assert.rejects(() => triggerStore.importJson("{}"), /ephemeral profile/i);
    await assert.rejects(() => triggerStore.resetCategory("jump"), /ephemeral profile/i);
    assert.equal(getWriteCount(), 0);

    // Transitioning official -> current clears overlays while keeping write locks intact
    ctrl.apply({ base: "official", locale: "zh" });
    assert.equal(ruleStore.hasEphemeralOverride(), true);
    ctrl.apply({ base: "current" });
    assert.equal(ruleStore.hasEphemeralOverride(), false);
    assert.equal(triggerStore.hasEphemeralOverride(), false);
    assert.equal(ruleStore.isWriteLocked(), true);
    assert.equal(triggerStore.isWriteLocked(), true);
    assert.equal(ruleStore.getRules()[0].id, "user-qqa");
    await assert.rejects(() => ruleStore.save(CUSTOM_USER_RULES), /ephemeral profile/i);
    await assert.rejects(() => triggerStore.saveCategory("jump", []), /ephemeral profile/i);
    assert.equal(getWriteCount(), 0);

    // Clearing unlocks both stores cleanly
    ctrl.clear();
    assert.equal(ruleStore.isWriteLocked(), false);
    assert.equal(triggerStore.isWriteLocked(), false);
    assert.equal(files.get(ruleStore.filePath), rulesBefore);
    assert.equal(files.get(triggerStore.filePath), triggersBefore);
  });

  it("[BUG-20] re-checks write lock inside async queues and rolls back optimistic in-memory writes", async () => {
    const { app, getWriteCount, resetWriteCount } = createTrackedMemoryApp();
    const manifest = { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" };
    const ruleStore = new RuleStore(app, manifest);
    const triggerStore = new TriggerStore(app, manifest);
    await ruleStore.load("zh");
    await triggerStore.load();
    await ruleStore.save(CUSTOM_USER_RULES);
    await triggerStore.saveCategory("jump", CUSTOM_USER_TRIGGERS.jumpRules);
    resetWriteCount();

    const nextRules: InputRule[] = [
      ...CUSTOM_USER_RULES,
      {
        id: "user-qqb",
        name: "User Beta",
        group: "Greek",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "qqb",
        replacement: "\\beta",
      },
    ];

    // Queue save while unlocked, then lock synchronously before queued task executes
    const pendingRuleSave = ruleStore.save(nextRules);
    assert.equal(ruleStore.getRules().length, 2);
    ruleStore.setWriteLocked(true);
    await assert.rejects(() => pendingRuleSave, /ephemeral profile/i);
    assert.equal(getWriteCount(), 0);
    assert.equal(ruleStore.getRules().length, 1);
    assert.equal(ruleStore.getRules()[0].id, "user-qqa");
    assert.equal(ruleStore.getCompiled().autoRules.length, 1);

    // Queue syncRulesForLocale while unlocked, then lock before queue drains
    ruleStore.setWriteLocked(false);
    await ruleStore.resetToDefaults("zh");
    resetWriteCount();
    const pendingLocaleSync = ruleStore.syncRulesForLocale("en");
    ruleStore.setWriteLocked(true);
    assert.equal(await pendingLocaleSync, false);
    assert.equal(getWriteCount(), 0);

    // Queue resetToDefaults while unlocked, then lock before queue drains
    ruleStore.setWriteLocked(false);
    await ruleStore.save(CUSTOM_USER_RULES);
    resetWriteCount();
    const pendingReset = ruleStore.resetToDefaults("en");
    ruleStore.setWriteLocked(true);
    await assert.rejects(() => pendingReset, /ephemeral profile/i);
    assert.equal(getWriteCount(), 0);
    assert.equal(ruleStore.getRules()[0].id, "user-qqa");

    // Symmetrical check for TriggerStore.saveCategory optimistic write rollback
    const pendingTrigSave = triggerStore.saveCategory("jump", [
      ...CUSTOM_USER_TRIGGERS.jumpRules,
      { id: "user-jump-p", name: "Jump p", group: "Jump", type: "text", enabled: true, trigger: "p" },
    ]);
    assert.equal(triggerStore.getRules("jump").length, 2);
    triggerStore.setWriteLocked(true);
    await assert.rejects(() => pendingTrigSave, /ephemeral profile/i);
    assert.equal(getWriteCount(), 0);
    assert.equal(triggerStore.getRules("jump").length, 1);
    assert.equal(triggerStore.getRules("jump")[0].id, "user-jump-o");
    assert.equal(triggerStore.getCompiled("jump").length, 1);

    // Mid-flight lock during ensureStorageDir (right before adapter.write) also blocks & rolls back
    const files2 = new Map<string, string>();
    let writes2 = 0;
    let lockOnExists: (() => void) | null = null;
    const midFlightApp: RuleStoreAppLike = {
      vault: {
        configDir: ".obsidian",
        adapter: {
          async exists(path: string): Promise<boolean> {
            if (lockOnExists && path === ".obsidian/plugins/struct-latex") {
              const fn = lockOnExists;
              lockOnExists = null;
              fn();
            }
            return files2.has(path);
          },
          async mkdir(): Promise<void> {},
          async read(path: string): Promise<string> {
            const v = files2.get(path);
            if (v === undefined) throw new Error(`ENOENT: ${path}`);
            return v;
          },
          async write(path: string, data: string): Promise<void> {
            writes2 += 1;
            files2.set(path, data);
          },
        },
      },
    };
    const rStore2 = new RuleStore(midFlightApp, manifest);
    const tStore2 = new TriggerStore(midFlightApp, manifest);
    await rStore2.save(CUSTOM_USER_RULES);
    await tStore2.saveCategory("jump", CUSTOM_USER_TRIGGERS.jumpRules);
    writes2 = 0;

    lockOnExists = () => rStore2.setWriteLocked(true);
    await assert.rejects(() => rStore2.save(nextRules), /ephemeral profile/i);
    assert.equal(writes2, 0);
    assert.equal(rStore2.getRules().length, 1);

    lockOnExists = () => tStore2.setWriteLocked(true);
    await assert.rejects(() => tStore2.saveCategory("jump", []), /ephemeral profile/i);
    assert.equal(writes2, 0);
    assert.equal(tStore2.getRules("jump").length, 1);
  });

  it("[BUG-22] enforces symmetrical mutate rejection and persisted-only exportJson across both stores", async () => {
    const { app } = createTrackedMemoryApp();
    const manifest = { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" };
    const ruleStore = new RuleStore(app, manifest);
    const triggerStore = new TriggerStore(app, manifest);
    await ruleStore.save(CUSTOM_USER_RULES);
    await triggerStore.saveCategory("jump", CUSTOM_USER_TRIGGERS.jumpRules);

    const ctrl = new EphemeralProfileController({
      settings: { ...DEFAULT_PLUGIN_SETTINGS },
      ruleStore,
      triggerStore,
      onProfileChanged: () => {},
    });
    ctrl.apply({ base: "official", locale: "zh" });

    // Both stores reject mutate immediately even when updater would return null
    let ruleUpdaterCalled = false;
    let triggerUpdaterCalled = false;
    await assert.rejects(
      () =>
        ruleStore.mutate(() => {
          ruleUpdaterCalled = true;
          return null;
        }),
      /ephemeral profile/i
    );
    await assert.rejects(
      () =>
        triggerStore.mutateCategory("jump", () => {
          triggerUpdaterCalled = true;
          return null;
        }),
      /ephemeral profile/i
    );
    assert.equal(ruleUpdaterCalled, false);
    assert.equal(triggerUpdaterCalled, false);

    // Both exportJson() calls serialize persisted user data, never ephemeral overlays
    const exportedRules = JSON.parse(ruleStore.exportJson()) as { rules: InputRule[] };
    const exportedTriggers = JSON.parse(triggerStore.exportJson()) as TriggerFileData;
    assert.deepEqual(
      exportedRules.rules.map((r) => r.id),
      ["user-qqa"]
    );
    assert.deepEqual(
      exportedTriggers.jumpRules.map((r) => r.id),
      ["user-jump-o"]
    );
  });

  it("[BUG-88] validates before cloning in RuleStore.setEphemeralRules and save for malformed inputs", async () => {
    const { app } = createTrackedMemoryApp();
    const ruleStore = new RuleStore(app, { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" });
    await ruleStore.save(CUSTOM_USER_RULES);

    const assertValidationError = (err: unknown): boolean => {
      assert.ok(err instanceof Error);
      assert.equal(err instanceof TypeError, false);
      return true;
    };

    assert.throws(
      () => ruleStore.setEphemeralRules([null as unknown as InputRule]),
      assertValidationError
    );
    assert.throws(
      () => ruleStore.setEphemeralRules("bad" as unknown as InputRule[]),
      assertValidationError
    );
    await assert.rejects(
      () => ruleStore.save([null as unknown as InputRule]),
      assertValidationError
    );
    await assert.rejects(
      () => ruleStore.save("bad" as unknown as InputRule[]),
      assertValidationError
    );
    assert.deepEqual(
      ruleStore.getRules().map((r) => r.id),
      ["user-qqa"]
    );
  });

  it("[BUG-42] patchSettings captures settings backup and locks both stores even with external store overrides", async () => {
    const { app } = createTrackedMemoryApp();
    const manifest = { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" };
    const ruleStore = new RuleStore(app, manifest);
    const triggerStore = new TriggerStore(app, manifest);
    await ruleStore.save(CUSTOM_USER_RULES);

    const externalRules = ruleStore.getOfficialDefaultRules("en");
    ruleStore.setEphemeralRules(externalRules);

    const userSettings: PluginSettings = {
      ...DEFAULT_PLUGIN_SETTINGS,
      visualMathEnabled: true,
      outputDialect: "unicode",
    };
    const ctrl = new EphemeralProfileController({
      settings: userSettings,
      ruleStore,
      triggerStore,
      onProfileChanged: () => {},
    });

    const status = ctrl.patchSettings({ visualMathEnabled: false });
    assert.equal(status.active, true);
    assert.equal(userSettings.visualMathEnabled, false);
    assert.equal(userSettings.outputDialect, "unicode");
    assert.equal(ruleStore.hasEphemeralOverride(), true);
    assert.equal(ruleStore.getRules().length, externalRules.length);
    assert.equal(triggerStore.isWriteLocked(), true);

    ctrl.clear();
    assert.equal(userSettings.visualMathEnabled, true);
    assert.equal(ruleStore.hasEphemeralOverride(), false);
    assert.equal(ruleStore.isWriteLocked(), false);
    assert.equal(triggerStore.isWriteLocked(), false);
  });
});

describe("StructLatexPlugin — Ephemeral Isolation, Locale Sync & Unload Guards [BUG-01, BUG-21, BUG-43]", () => {
  async function createLoadedPlugin(initialSettings: Partial<PluginSettings>) {
    const mem = createTrackedMemoryApp();
    const manifest = {
      id: "struct-latex",
      name: "Struct LaTeX",
      dir: ".obsidian/plugins/struct-latex",
      version: "1.2.7",
    } as PluginManifest;
    const savedSnapshots: PluginSettings[] = [];
    const commands: Command[] = [];
    const app = {
      vault: mem.app.vault,
      keymap: { pushScope() {}, popScope() {} },
      scope: {},
    } as unknown as App;

    const plugin = new StructLatexPlugin(app, manifest);
    Object.assign(plugin, {
      app,
      manifest,
      loadData: async () => ({ ...initialSettings }),
      saveData: async (data: PluginSettings) => {
        savedSnapshots.push({ ...data });
      },
      registerEditorExtension: () => {},
      addCommand: (cmd: Command) => {
        const registered: Command = { ...cmd, name: `${manifest.name}: ${cmd.name}` };
        commands.push(registered);
        return registered;
      },
      addSettingTab: () => {},
    });

    await plugin.onload();
    mem.resetWriteCount();
    return { plugin, mem, savedSnapshots, commands };
  }

  it("[BUG-01] snapshots settings before queueing and blocks in-flight saveSettings when ephemeral profile activates", async () => {
    const { plugin, savedSnapshots } = await createLoadedPlugin({
      language: "zh",
      outputDialect: "unicode",
      visualMathEnabled: false,
    });

    // Synchronous race: saveSettings() queued immediately before applyEphemeralProfile()
    const racedSave = plugin.saveSettings();
    plugin.applyEphemeralProfile({ base: "official", locale: "en" });
    await racedSave;
    assert.equal(savedSnapshots.length, 0);

    // Same protection for patchEphemeralSettings()
    plugin.clearEphemeralProfile();
    const racedPatchSave = plugin.saveSettings();
    plugin.patchEphemeralSettings({ visualMathEnabled: true });
    await racedPatchSave;
    assert.equal(savedSnapshots.length, 0);

    // Unlocked save snapshots settings at call time rather than reading later mutations
    plugin.clearEphemeralProfile();
    const snapshotSave = plugin.saveSettings();
    plugin.settings.outputDialect = "raw";
    await snapshotSave;
    assert.equal(savedSnapshots.length, 1);
    assert.equal(savedSnapshots[0].outputDialect, "unicode");

    plugin.onunload();
    setLocale("zh");
  });

  it("[BUG-43] syncs UI locale and command names for official-en without writing rules to disk", async () => {
    const { plugin, mem, commands } = await createLoadedPlugin({
      language: "zh",
      outputDialect: "unicode",
    });
    assert.equal(getLocale(), "zh");
    const zhCommandName = commands[0].name;

    plugin.applyEphemeralProfile({ base: "official", locale: "en" });
    assert.equal(plugin.settings.language, "en");
    assert.equal(getLocale(), "en");
    assert.notEqual(commands[0].name, zhCommandName);
    assert.equal(mem.getWriteCount(), 0);

    // Explicit settingsPatch.language overrides official locale
    plugin.applyEphemeralProfile({
      base: "official",
      locale: "en",
      settingsPatch: { language: "zh" },
    });
    assert.equal(plugin.settings.language, "zh");
    assert.equal(getLocale(), "zh");
    assert.equal(mem.getWriteCount(), 0);

    // Omitting locale preserves DEFAULT_PLUGIN_SETTINGS.language ("auto")
    plugin.applyEphemeralProfile({ base: "official" });
    assert.equal(plugin.settings.language, DEFAULT_PLUGIN_SETTINGS.language);
    assert.equal(mem.getWriteCount(), 0);

    // Clearing restores persisted language and Chinese command names with zero disk writes
    plugin.clearEphemeralProfile();
    assert.equal(plugin.settings.language, "zh");
    assert.equal(getLocale(), "zh");
    assert.equal(commands[0].name, zhCommandName);
    assert.equal(mem.getWriteCount(), 0);

    plugin.onunload();
    setLocale("zh");
  });

  it("[BUG-21] silently clears ephemeral overlay on onunload and blocks queued or post-unload saveSettings", async () => {
    const { plugin, savedSnapshots } = await createLoadedPlugin({
      language: "zh",
      outputDialect: "unicode",
    });

    let specialChangedCount = 0;
    const origOnSpecial = plugin.onSpecialSettingsChanged.bind(plugin);
    plugin.onSpecialSettingsChanged = (scopes) => {
      specialChangedCount += 1;
      origOnSpecial(scopes);
    };

    plugin.applyEphemeralProfile({ base: "official", locale: "en" });
    assert.equal(getLocale(), "en");
    assert.equal(specialChangedCount, 1);

    plugin.onunload();
    assert.equal(specialChangedCount, 1);
    assert.equal(plugin.settings.language, "zh");
    assert.equal(plugin.settings.outputDialect, "unicode");
    assert.equal(getLocale(), "zh");
    assert.equal(plugin.ruleStore.isWriteLocked(), false);
    assert.equal(plugin.triggerStore.isWriteLocked(), false);

    // saveSettings after onunload must be a no-op
    await plugin.saveSettings();
    assert.equal(savedSnapshots.length, 0);

    // Queued saveSettings canceled when onunload fires before queue executes
    const env2 = await createLoadedPlugin({ language: "zh", outputDialect: "unicode" });
    const queuedBeforeUnload = env2.plugin.saveSettings();
    env2.plugin.onunload();
    await queuedBeforeUnload;
    assert.equal(env2.savedSnapshots.length, 0);

    setLocale("zh");
  });
});
