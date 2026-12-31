import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TriggerFileData } from "../../src/input/triggerTypes";
import { DEFAULT_PLUGIN_SETTINGS, InputRule, PluginSettings } from "../../src/input/types";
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
});
