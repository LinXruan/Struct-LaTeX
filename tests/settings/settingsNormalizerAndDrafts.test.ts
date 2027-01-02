import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setLocale } from "../../src/i18n";
import {
  normalizeHotkey,
  normalizeKeyCombo,
  resolveFeatureKeybind,
} from "../../src/input/keybindUtils";
import { serializeRulesFile } from "../../src/input/ruleHash";
import { TriggerRule } from "../../src/input/triggerTypes";
import { DEFAULT_PLUGIN_SETTINGS, InputRule, RulesFileData } from "../../src/input/types";
import { validateRule } from "../../src/input/validation";
import { validateTriggerRule } from "../../src/input/triggerEngine";
import { formatBracketSettingsSummary } from "../../src/settings/bracketSettingsSection";
import { formatMathNormalizationSummary } from "../../src/settings/mathNormalizationSection";
import { RuleStore } from "../../src/settings/ruleStore";
import { normalizePluginSettings } from "../../src/settings/settingsNormalizer";
import { formatSourcePreviewCursorSummary } from "../../src/settings/sourcePreviewCursorSection";
import {
  InlineDraftRowGuard,
  ListDraftCoordinator,
  RuleStorageAdapter,
} from "../../src/settings/storeUtils";
import { serializeTriggerFile, TriggerStore } from "../../src/settings/triggerStore";

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createControllableStorage() {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const writeGates: Array<{ path: string; gate: Deferred<void> }> = [];
  let interceptWrites = false;

  const adapter: RuleStorageAdapter = {
    async exists(path: string): Promise<boolean> {
      return files.has(path) || dirs.has(path);
    },
    async mkdir(path: string): Promise<void> {
      dirs.add(path);
    },
    async read(path: string): Promise<string> {
      const val = files.get(path);
      if (val === undefined) throw new Error(`ENOENT: ${path}`);
      return val;
    },
    async write(path: string, data: string): Promise<void> {
      if (interceptWrites) {
        const gate = createDeferred<void>();
        writeGates.push({ path, gate });
        await gate.promise;
      }
      files.set(path, data);
    },
  };

  return {
    app: { vault: { configDir: ".obsidian", adapter } },
    files,
    writeGates,
    setInterceptWrites(enabled: boolean) {
      interceptWrites = enabled;
    },
  };
}

function makeTextRule(id: string, trigger: string, replacement: string): InputRule {
  return {
    id,
    name: trigger || "Draft",
    group: "Custom",
    type: "text",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger,
    replacement,
  };
}

function makeTextTrigger(id: string, trigger: string): TriggerRule {
  return {
    id,
    name: trigger || "Draft",
    group: "Custom",
    type: "text",
    enabled: true,
    trigger,
  };
}

describe("Keybind Type Guard & Strict PluginSettings Normalization [6.1, 6.5]", () => {
  it("[6.1] safely guards non-string keybind values across keybind helpers and all 5 setting fields", () => {
    const dirtyValues: readonly unknown[] = [123, true, false, {}, [], null, undefined];

    for (const bad of dirtyValues) {
      assert.equal(normalizeKeyCombo(bad as string), null);
      assert.equal(normalizeHotkey(bad as string), null);
      assert.equal(resolveFeatureKeybind(bad, "Tab"), "Tab");
      assert.equal(resolveFeatureKeybind(bad, ""), "");

      const normalized = normalizePluginSettings({
        smartBackspaceKey: bad,
        smartJumpKey: bad,
        smartJumpRightMultiKey: bad,
        smartJumpLeftSingleKey: bad,
        smartJumpLeftMultiKey: bad,
      });
      assert.equal(normalized.smartBackspaceKey, DEFAULT_PLUGIN_SETTINGS.smartBackspaceKey);
      assert.equal(normalized.smartJumpKey, DEFAULT_PLUGIN_SETTINGS.smartJumpKey);
      assert.equal(normalized.smartJumpRightMultiKey, DEFAULT_PLUGIN_SETTINGS.smartJumpRightMultiKey);
      assert.equal(normalized.smartJumpLeftSingleKey, DEFAULT_PLUGIN_SETTINGS.smartJumpLeftSingleKey);
      assert.equal(normalized.smartJumpLeftMultiKey, DEFAULT_PLUGIN_SETTINGS.smartJumpLeftMultiKey);
    }

    // Non-object root payloads never throw and return exact defaults
    for (const root of [null, undefined, [], ["bad"], "bad", 42, true]) {
      assert.deepEqual(normalizePluginSettings(root), DEFAULT_PLUGIN_SETTINGS);
    }
  });

  it("[6.5] validates language & outputDialect strictly and strips legacy or unknown keys", () => {
    const dirty = {
      language: 123,
      outputDialect: "unicodee",
      inlineMathPreview: "left",
      inlineMathPreviewOccupyLine: "yes",
      inlineMathPreviewAlign: "right",
      rainbowBracketColors: ["FF0000"],
      mobileToolbarInitialized: true,
      unknownDirtyKey: "should-not-leak",
      anotherExtra: 999,
    };

    const normalized = normalizePluginSettings(dirty);
    assert.equal(normalized.language, DEFAULT_PLUGIN_SETTINGS.language);
    assert.equal(normalized.outputDialect, DEFAULT_PLUGIN_SETTINGS.outputDialect);
    assert.equal(normalized.inlineMathPreview, DEFAULT_PLUGIN_SETTINGS.inlineMathPreview);
    assert.equal(
      normalized.inlineMathPreviewOccupyLine,
      DEFAULT_PLUGIN_SETTINGS.inlineMathPreviewOccupyLine
    );
    assert.equal(
      normalized.inlineMathPreviewAlign,
      DEFAULT_PLUGIN_SETTINGS.inlineMathPreviewAlign
    );
    assert.equal(normalized.rainbowBracketColors, DEFAULT_PLUGIN_SETTINGS.rainbowBracketColors);
    assert.equal("mobileToolbarInitialized" in normalized, false);
    assert.equal("unknownDirtyKey" in normalized, false);
    assert.equal("anotherExtra" in normalized, false);
    assert.deepEqual(
      Object.keys(normalized).sort(),
      Object.keys(DEFAULT_PLUGIN_SETTINGS).sort()
    );

    // Null and non-string dialect/language also fall back cleanly
    const nullEnums = normalizePluginSettings({ language: null, outputDialect: null });
    assert.equal(nullEnums.language, "auto");
    assert.equal(nullEnums.outputDialect, "latex");

    // Valid enum values are preserved
    const valid = normalizePluginSettings({
      language: "en",
      outputDialect: "unicode",
      inlineMathPreview: "above",
      inlineMathPreviewOccupyLine: false,
      inlineMathPreviewAlign: "left",
      smartJumpLeftSingleKey: "shift+left",
    });
    assert.equal(valid.language, "en");
    assert.equal(valid.outputDialect, "unicode");
    assert.equal(valid.inlineMathPreview, "above");
    assert.equal(valid.inlineMathPreviewOccupyLine, false);
    assert.equal(valid.inlineMathPreviewAlign, "left");
    assert.equal(valid.smartJumpLeftSingleKey, "Shift+ArrowLeft");
  });
});

describe("Inline Draft Blur-Save vs Delete Race [6.3]", () => {
  it("prevents mouse delete blur and eliminates keyboard blur-before-delete resurrection for InputRules", async () => {
    const env = createControllableStorage();
    const store = new RuleStore(env.app, { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" });
    await store.save([makeTextRule("existing-1", ";e", "\\eta")]);

    const evictedIds: string[] = [];
    const coordinator = new ListDraftCoordinator<InputRule>({
      getItems: () => store.getRules(),
      mutate: (updater) => store.mutate(updater),
      onBeforeDelete: (id) => evictedIds.push(id),
    });

    // Path A: mouse mousedown preventDefault prevents blur, then click deletes pending draft with zero disk writes
    const draftA = makeTextRule("draft-mouse", ";a", "\\alpha");
    coordinator.startDraft(draftA);
    const guardA = new InlineDraftRowGuard(true);
    let prevented = false;
    guardA.preventDeleteBlur({
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);

    env.setInterceptWrites(true);
    let deleteResultA: { wasPending: boolean; removedFromStore: boolean } | null = null;
    await guardA.discardAndDelete(async () => {
      deleteResultA = await coordinator.deleteItem(draftA.id);
    });
    assert.deepEqual(deleteResultA, { wasPending: true, removedFromStore: false });
    assert.equal(coordinator.pendingDraft, null);
    assert.equal(env.writeGates.length, 0);

    // Late blur commit after discard is strictly ignored
    let lateCommitCalled = false;
    const lateCommitted = await guardA.commitIfValid({
      isValid: () => validateRule(draftA).valid,
      onCommit: async () => {
        lateCommitCalled = true;
      },
    });
    assert.equal(lateCommitted, false);
    assert.equal(lateCommitCalled, false);
    assert.equal(guardA.canPersistToggle(() => true), false);

    // Path B: keyboard Tab blurs input (starting async save #1) right before delBtn click runs delete (save #2)
    const draftB = makeTextRule("draft-kbd", ";b", "\\beta");
    coordinator.startDraft(draftB);
    const guardB = new InlineDraftRowGuard(true);
    let domCommittedCalled = false;

    const blurCommitPromise = guardB.commitIfValid({
      isValid: () => validateRule(draftB).valid,
      onCommit: async (wasDraft) => {
        await coordinator.upsertAndSave(draftB, wasDraft);
      },
      onCommitted: () => {
        domCommittedCalled = true;
      },
    });

    // While write #1 is in flight, user activates delBtn via keyboard
    let deleteResultB: { wasPending: boolean; removedFromStore: boolean } | null = null;
    const deletePromise = guardB.discardAndDelete(async () => {
      deleteResultB = await coordinator.deleteItem(draftB.id);
    });

    // Drain serialized disk writes: write #1 (add draftB), then write #2 (remove draftB)
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(env.writeGates.length, 1);
    env.writeGates[0].gate.resolve();
    const committedB = await blurCommitPromise;

    await new Promise((r) => setTimeout(r, 0));
    assert.equal(env.writeGates.length, 2);
    env.writeGates[1].gate.resolve();
    await deletePromise;

    assert.equal(committedB, false);
    assert.equal(domCommittedCalled, false);
    assert.deepEqual(deleteResultB, { wasPending: true, removedFromStore: true });
    assert.equal(coordinator.pendingDraft, null);
    assert.equal(evictedIds.includes(draftB.id), true);
    assert.deepEqual(
      store.getRules().map((r) => r.id),
      ["existing-1"]
    );
    const persisted = JSON.parse(env.files.get(store.filePath)!) as RulesFileData;
    assert.deepEqual(
      persisted.rules.map((r) => r.id),
      ["existing-1"]
    );
  });

  it("eliminates blur-before-delete resurrection for TriggerRules and allows toggle after draft commit", async () => {
    const env = createControllableStorage();
    const store = new TriggerStore(env.app, { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" });
    await store.load();
    await store.saveCategory("jump", [makeTextTrigger("j-existing", "o")]);

    const coordinator = new ListDraftCoordinator<TriggerRule>({
      getItems: () => store.getRules("jump"),
      mutate: (updater) => store.mutateCategory("jump", updater),
    });

    // Verify committed draft allows toggling consistently
    const committedDraft = makeTextTrigger("j-commit", "qq");
    coordinator.startDraft(committedDraft);
    const guardCommit = new InlineDraftRowGuard(true);
    await guardCommit.commitIfValid({
      isValid: () => validateTriggerRule(committedDraft).valid,
      onCommit: async (wasDraft) => {
        await coordinator.upsertAndSave(committedDraft, wasDraft);
      },
    });
    assert.equal(guardCommit.isCommitted, true);
    assert.equal(guardCommit.canPersistToggle(() => false), true);
    const toggled = await coordinator.toggleEnabled(committedDraft.id, false);
    assert.equal(toggled?.enabled, false);

    // Keyboard blur-before-delete race on a new trigger draft
    env.setInterceptWrites(true);
    const draftTrig = makeTextTrigger("j-race", "zz");
    coordinator.startDraft(draftTrig);
    const guardRace = new InlineDraftRowGuard(true);

    const blurPromise = guardRace.commitIfValid({
      isValid: () => validateTriggerRule(draftTrig).valid,
      onCommit: async (wasDraft) => {
        await coordinator.upsertAndSave(draftTrig, wasDraft);
      },
    });
    const deletePromise = guardRace.discardAndDelete(async () => {
      await coordinator.deleteItem(draftTrig.id);
    });

    await new Promise((r) => setTimeout(r, 0));
    env.writeGates[0].gate.resolve();
    await blurPromise;

    await new Promise((r) => setTimeout(r, 0));
    env.writeGates[1].gate.resolve();
    await deletePromise;

    assert.equal(coordinator.pendingDraft, null);
    assert.deepEqual(
      store.getRules("jump").map((r) => r.id),
      ["j-commit", "j-existing"]
    );
    const persisted = JSON.parse(env.files.get(store.filePath)!) as { jumpRules: TriggerRule[] };
    assert.deepEqual(
      persisted.jumpRules.map((r) => r.id),
      ["j-commit", "j-existing"]
    );
  });
});

describe("Draft Lifecycle Invariants on Import, Reset & Teardown [6.6, 6.8]", () => {
  it("[6.6] clears pendingNewTextDraft on trigger reset/import and rule import/reset", async () => {
    const env = createControllableStorage();

    // TriggerStore: reset and import both clear pending draft, while failed import preserves it
    const triggerStore = new TriggerStore(env.app, {
      id: "struct-latex",
      dir: ".obsidian/plugins/struct-latex",
    });
    await triggerStore.load();
    await triggerStore.saveCategory("jump", [makeTextTrigger("j1", "o")]);

    const triggerDrafts = new ListDraftCoordinator<TriggerRule>({
      getItems: () => triggerStore.getRules("jump"),
      mutate: (updater) => triggerStore.mutateCategory("jump", updater),
    });

    triggerDrafts.startDraft(makeTextTrigger("pending-trig-1", ""));
    assert.ok(triggerDrafts.pendingDraft);
    await triggerDrafts.runBulkReplace(() => triggerStore.resetCategory("jump"));
    assert.equal(triggerDrafts.pendingDraft, null);
    assert.equal(triggerStore.getRules("jump").length, 0);

    triggerDrafts.startDraft(makeTextTrigger("pending-trig-2", ""));
    await assert.rejects(() =>
      triggerDrafts.runBulkReplace(() => triggerStore.importJson("{not valid json"))
    );
    assert.equal(triggerDrafts.isPendingDraft("pending-trig-2"), true);

    const validTriggerJson = serializeTriggerFile({
      version: 1,
      jumpRules: [makeTextTrigger("j-imp", "k")],
      deleteRules: [],
    });
    await triggerDrafts.runBulkReplace(() => triggerStore.importJson(validTriggerJson));
    assert.equal(triggerDrafts.pendingDraft, null);
    assert.deepEqual(
      triggerStore.getRules("jump").map((r) => r.id),
      ["j-imp"]
    );

    // RuleStore: import and reset both clear pending draft
    const ruleStore = new RuleStore(env.app, {
      id: "struct-latex",
      dir: ".obsidian/plugins/struct-latex",
    });
    await ruleStore.load("en");

    const ruleDrafts = new ListDraftCoordinator<InputRule>({
      getItems: () => ruleStore.getRules(),
      mutate: (updater) => ruleStore.mutate(updater),
    });

    ruleDrafts.startDraft(makeTextRule("pending-rule-1", "", ""));
    const validRulesJson = serializeRulesFile({
      version: 1,
      rules: [makeTextRule("r-imp", ";q", "\\theta")],
    });
    await ruleDrafts.runBulkReplace(() => ruleStore.importJson(validRulesJson));
    assert.equal(ruleDrafts.pendingDraft, null);
    assert.deepEqual(
      ruleStore.getRules().map((r) => r.id),
      ["r-imp"]
    );

    ruleDrafts.startDraft(makeTextRule("pending-rule-2", "", ""));
    await ruleDrafts.runBulkReplace(() => ruleStore.resetToDefaults("en"));
    assert.equal(ruleDrafts.pendingDraft, null);
    assert.equal(ruleStore.getRules()[0].group, "Delimiter Entry");
  });

  it("[6.8] clears pendingNewTextDraft on destroy() so mobile/desktop exit never leaks stale drafts", async () => {
    const env = createControllableStorage();
    const ruleStore = new RuleStore(env.app, {
      id: "struct-latex",
      dir: ".obsidian/plugins/struct-latex",
    });
    const triggerStore = new TriggerStore(env.app, {
      id: "struct-latex",
      dir: ".obsidian/plugins/struct-latex",
    });

    const ruleDrafts = new ListDraftCoordinator<InputRule>({
      getItems: () => ruleStore.getRules(),
      mutate: (updater) => ruleStore.mutate(updater),
    });
    const triggerDrafts = new ListDraftCoordinator<TriggerRule>({
      getItems: () => triggerStore.getRules("delete"),
      mutate: (updater) => triggerStore.mutateCategory("delete", updater),
    });

    ruleDrafts.startDraft(makeTextRule("mobile-draft-rule", "", ""));
    triggerDrafts.startDraft(makeTextTrigger("mobile-draft-trig", ""));
    assert.ok(ruleDrafts.pendingDraft);
    assert.ok(triggerDrafts.pendingDraft);

    // Exiting mobile modal / desktop page invokes destroy() on controllers
    ruleDrafts.destroy();
    triggerDrafts.destroy();
    assert.equal(ruleDrafts.pendingDraft, null);
    assert.equal(triggerDrafts.pendingDraft, null);
  });
});

describe("Settings Normalizer — Math Auto-Normalization Fields", () => {
  it("defaults and validates mathNormalizationScope and per-rule booleans safely", () => {
    const defaults = normalizePluginSettings({});
    assert.equal(defaults.mathNormalizationScope, DEFAULT_PLUGIN_SETTINGS.mathNormalizationScope);
    assert.equal(defaults.normalizeBlockMathNewlines, true);
    assert.equal(defaults.normalizeInlineMathOuterSpaces, true);
    assert.equal(defaults.normalizeBracelessScripts, true);

    const custom = normalizePluginSettings({
      mathNormalizationScope: "all",
      normalizeBlockMathNewlines: false,
      normalizeInlineMathOuterSpaces: true,
      normalizeBracelessScripts: false,
    });
    assert.equal(custom.mathNormalizationScope, "all");
    assert.equal(custom.normalizeBlockMathNewlines, false);
    assert.equal(custom.normalizeInlineMathOuterSpaces, true);
    assert.equal(custom.normalizeBracelessScripts, false);

    const malformed = normalizePluginSettings({
      mathNormalizationScope: "invalid-scope",
      normalizeBlockMathNewlines: "yes",
      normalizeInlineMathOuterSpaces: 0,
      normalizeBracelessScripts: null,
    });
    assert.equal(malformed.mathNormalizationScope, DEFAULT_PLUGIN_SETTINGS.mathNormalizationScope);
    assert.equal(malformed.normalizeBlockMathNewlines, true);
    assert.equal(malformed.normalizeInlineMathOuterSpaces, true);
    assert.equal(malformed.normalizeBracelessScripts, true);
  });

  it("formats concise normalization & canonical parsing summaries across off / visual / all scopes and bar parsing", () => {
    setLocale("zh");
    assert.equal(
      formatMathNormalizationSummary({
        mathNormalizationScope: "off",
        normalizeBlockMathNewlines: true,
        normalizeInlineMathOuterSpaces: true,
        normalizeBracelessScripts: true,
        parseAmbiguousBars: false,
      }),
      "已关闭"
    );
    assert.equal(
      formatMathNormalizationSummary({
        mathNormalizationScope: "off",
        normalizeBlockMathNewlines: true,
        normalizeInlineMathOuterSpaces: true,
        normalizeBracelessScripts: true,
        parseAmbiguousBars: true,
      }),
      "仅双竖线解析"
    );
    assert.equal(
      formatMathNormalizationSummary({
        mathNormalizationScope: "visual",
        normalizeBlockMathNewlines: true,
        normalizeInlineMathOuterSpaces: false,
        normalizeBracelessScripts: false,
        parseAmbiguousBars: true,
      }),
      "仅所见即所得 · 2/3"
    );
    assert.equal(
      formatMathNormalizationSummary({
        mathNormalizationScope: "all",
        normalizeBlockMathNewlines: true,
        normalizeInlineMathOuterSpaces: false,
        normalizeBracelessScripts: false,
        parseAmbiguousBars: false,
      }),
      "所有模式 · 1/3"
    );

    setLocale("en");
    assert.equal(
      formatMathNormalizationSummary({
        mathNormalizationScope: "off",
        normalizeBlockMathNewlines: false,
        normalizeInlineMathOuterSpaces: false,
        normalizeBracelessScripts: false,
        parseAmbiguousBars: true,
      }),
      "Bars only"
    );
    assert.equal(
      formatMathNormalizationSummary({
        mathNormalizationScope: "off",
        normalizeBlockMathNewlines: false,
        normalizeInlineMathOuterSpaces: false,
        normalizeBracelessScripts: false,
        parseAmbiguousBars: false,
      }),
      "Off"
    );
    setLocale("zh");
  });
});

describe("Settings Normalizer — Bracket Behavior & Appearance Summary", () => {
  it("formats concise summaries across all auto-size and rainbow combinations in zh and en", () => {
    setLocale("zh");
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "both", rainbowBracketsEnabled: true }),
      "自动伸缩 · 彩虹"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "shrink", rainbowBracketsEnabled: true }),
      "仅缩小 · 彩虹"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "expand", rainbowBracketsEnabled: true }),
      "仅放大 · 彩虹"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "both", rainbowBracketsEnabled: false }),
      "自动伸缩"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "shrink", rainbowBracketsEnabled: false }),
      "仅自动缩小"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "expand", rainbowBracketsEnabled: false }),
      "仅自动放大"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "off", rainbowBracketsEnabled: true }),
      "仅彩虹括号"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "off", rainbowBracketsEnabled: false }),
      "已关闭"
    );

    setLocale("en");
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "both", rainbowBracketsEnabled: true }),
      "Scale · Rainbow"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "shrink", rainbowBracketsEnabled: true }),
      "Shrink · Rainbow"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "expand", rainbowBracketsEnabled: true }),
      "Expand · Rainbow"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "both", rainbowBracketsEnabled: false }),
      "Auto-scale"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "off", rainbowBracketsEnabled: true }),
      "Rainbow only"
    );
    assert.equal(
      formatBracketSettingsSummary({ autoSizeParens: "off", rainbowBracketsEnabled: false }),
      "Off"
    );
    setLocale("zh");
  });
});

describe("Settings Normalizer — Source Preview Cursor & Selection Fields", () => {
  it("defaults, validates, and formats summaries for inline/block preview cursor settings", () => {
    const defaults = normalizePluginSettings({});
    assert.equal(defaults.inlinePreviewCursorEnabled, true);
    assert.equal(defaults.blockPreviewCursorEnabled, true);
    assert.equal(defaults.sourcePreviewTokenCaretMode, "dim-boundary");

    const custom = normalizePluginSettings({
      inlinePreviewCursorEnabled: false,
      blockPreviewCursorEnabled: true,
      sourcePreviewTokenCaretMode: "hide",
    });
    assert.equal(custom.inlinePreviewCursorEnabled, false);
    assert.equal(custom.blockPreviewCursorEnabled, true);
    assert.equal(custom.sourcePreviewTokenCaretMode, "hide");

    const malformed = normalizePluginSettings({
      inlinePreviewCursorEnabled: "yes",
      blockPreviewCursorEnabled: 0,
      sourcePreviewTokenCaretMode: "invalid-mode",
    });
    assert.equal(malformed.inlinePreviewCursorEnabled, true);
    assert.equal(malformed.blockPreviewCursorEnabled, true);
    assert.equal(malformed.sourcePreviewTokenCaretMode, "dim-boundary");

    setLocale("zh");
    assert.equal(
      formatSourcePreviewCursorSummary({
        inlinePreviewCursorEnabled: true,
        blockPreviewCursorEnabled: true,
        sourcePreviewTokenCaretMode: "dim-boundary",
      }),
      "行内 + 外显"
    );
    assert.equal(
      formatSourcePreviewCursorSummary({
        inlinePreviewCursorEnabled: true,
        blockPreviewCursorEnabled: false,
        sourcePreviewTokenCaretMode: "dim-boundary",
      }),
      "仅行内弹窗"
    );
    assert.equal(
      formatSourcePreviewCursorSummary({
        inlinePreviewCursorEnabled: false,
        blockPreviewCursorEnabled: true,
        sourcePreviewTokenCaretMode: "hide",
      }),
      "仅外显公式"
    );
    assert.equal(
      formatSourcePreviewCursorSummary({
        inlinePreviewCursorEnabled: false,
        blockPreviewCursorEnabled: false,
        sourcePreviewTokenCaretMode: "hide",
      }),
      "已关闭"
    );
  });
});
