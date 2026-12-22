import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { createDefaultRulesFile } from "../../src/input/defaultRules";
import { computeRulesHash, serializeRulesFile, sha256Hex } from "../../src/input/ruleHash";
import { TriggerFileData, TriggerRule } from "../../src/input/triggerTypes";
import { InputRule, RulesFileData } from "../../src/input/types";
import { RuleStorageAdapter, RuleStore, RuleStoreAppLike } from "../../src/settings/ruleStore";
import { serializeTriggerFile, TriggerStore } from "../../src/settings/triggerStore";

function createMemoryApp(): { app: RuleStoreAppLike; files: Map<string, string>; dirs: Set<string> } {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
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
      files.set(path, data);
    },
  };
  return {
    app: { vault: { configDir: ".obsidian", adapter } },
    files,
    dirs,
  };
}

function createStore(app: RuleStoreAppLike): RuleStore {
  return new RuleStore(app, { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" });
}

describe("Cross-Platform SHA-256 & Canonical Rules Hashing", () => {
  it("matches Node crypto SHA-256 identically for ASCII, CJK, and large JSON payloads", () => {
    const samples = [
      "",
      "abc",
      "希腊字母 · MathJax",
      serializeRulesFile(createDefaultRulesFile("zh")),
      serializeRulesFile(createDefaultRulesFile("en")),
    ];
    for (const s of samples) {
      const expected = createHash("sha256").update(s, "utf8").digest("hex");
      assert.equal(sha256Hex(s), expected);
    }
  });

  it("normalizes BOM, CRLF vs LF, and JSON formatting whitespace when hashing rules files", () => {
    const zhLf = serializeRulesFile(createDefaultRulesFile("zh"));
    const zhCrlf = zhLf.replace(/\n/g, "\r\n");
    const zhBomCrlf = "\uFEFF" + zhCrlf;
    const zhCompact = JSON.stringify(createDefaultRulesFile("zh"));

    const expected = computeRulesHash(zhLf);
    assert.equal(computeRulesHash(zhCrlf), expected);
    assert.equal(computeRulesHash(zhBomCrlf), expected);
    assert.equal(computeRulesHash(zhCompact), expected);

    const edited = createDefaultRulesFile("zh");
    edited.rules[0] = { ...edited.rules[0], name: "Modified" };
    assert.notEqual(computeRulesHash(serializeRulesFile(edited)), expected);
    assert.notEqual(computeRulesHash("{broken json"), expected);
  });
});

describe("RuleStore — Bilingual Templates, SHA-256 Switching & Upgrade Sync", () => {
  it("materializes rules_zh.json, rules_en.json, and locale-matched rules.json on first load", async () => {
    const { app, files } = createMemoryApp();
    const store = createStore(app);

    const { loadError } = await store.load("en");
    assert.equal(loadError, null);
    assert.equal(files.has(store.templatePaths.zh), true);
    assert.equal(files.has(store.templatePaths.en), true);
    assert.equal(files.get(store.filePath), files.get(store.templatePaths.en));
    assert.equal(store.getRules()[0].group, "Delimiter Entry");
  });

  it("switches unmodified rules.json across locales via SHA-256 check, including CRLF files", async () => {
    const { app, files } = createMemoryApp();
    const store = createStore(app);
    await store.load("zh");
    assert.equal(store.getRules()[0].group, "定界符入口");

    // Simulate Windows CRLF + BOM sync before switching language
    const currentRaw = files.get(store.filePath)!;
    files.set(store.filePath, "\uFEFF" + currentRaw.replace(/\n/g, "\r\n"));

    const switchedToEn = await store.syncRulesForLocale("en");
    assert.equal(switchedToEn, true);
    assert.equal(files.get(store.filePath), files.get(store.templatePaths.en));
    assert.equal(store.getRules()[0].group, "Delimiter Entry");

    // Switching again to same locale is a no-op
    assert.equal(await store.syncRulesForLocale("en"), false);

    // Switch back to zh
    assert.equal(await store.syncRulesForLocale("zh"), true);
    assert.equal(files.get(store.filePath), files.get(store.templatePaths.zh));
  });

  it("preserves user-modified rules.json when switching language or restarting", async () => {
    const { app, files } = createMemoryApp();
    const store = createStore(app);
    await store.load("zh");

    const customRules = [...store.getRules()];
    customRules[0] = { ...customRules[0], name: "我的自定义入口" };
    await store.save(customRules);

    assert.equal(await store.syncRulesForLocale("en"), false);
    assert.equal(store.getRules()[0].name, "我的自定义入口");
    assert.ok(files.get(store.filePath)!.includes("我的自定义入口"));

    // Restart under English locale still preserves customized rules.json
    const restarted = createStore(app);
    await restarted.load("en");
    assert.equal(restarted.getRules()[0].name, "我的自定义入口");
  });

  it("auto-switches rules.json on startup when auto mode detects an Obsidian locale change", async () => {
    const { app, files } = createMemoryApp();
    const store1 = createStore(app);
    await store1.load("en");
    assert.equal(files.get(store1.filePath), files.get(store1.templatePaths.en));

    const store2 = createStore(app);
    await store2.load("zh");
    assert.equal(files.get(store2.filePath), files.get(store2.templatePaths.zh));
    assert.equal(store2.getRules()[0].group, "定界符入口");
  });

  it("upgrades disk templates on plugin update and upgrades unmodified rules.json while protecting customized ones", async () => {
    const legacyData: RulesFileData = {
      version: 1,
      rules: [
        {
          id: "legacy-1",
          name: "旧版规则",
          group: "旧版分组",
          type: "text",
          enabled: true,
          scope: "math",
          triggerMode: "auto",
          trigger: ";z",
          replacement: "\\zeta",
        },
      ],
    };
    const legacyText = serializeRulesFile(legacyData);

    // Case A: unmodified legacy rules.json -> templates AND rules.json upgrade to latest
    const envA = createMemoryApp();
    const storeA = createStore(envA.app);
    envA.files.set(storeA.templatePaths.zh, legacyText);
    envA.files.set(storeA.templatePaths.en, legacyText);
    envA.files.set(storeA.filePath, legacyText);

    await storeA.load("zh");
    assert.equal(envA.files.get(storeA.templatePaths.zh), serializeRulesFile(createDefaultRulesFile("zh")));
    assert.equal(envA.files.get(storeA.templatePaths.en), serializeRulesFile(createDefaultRulesFile("en")));
    assert.equal(envA.files.get(storeA.filePath), envA.files.get(storeA.templatePaths.zh));

    // Case B: customized rules.json -> templates upgrade, customized rules.json stays intact
    const envB = createMemoryApp();
    const storeB = createStore(envB.app);
    const customData: RulesFileData = {
      version: 1,
      rules: [{ ...legacyData.rules[0], name: "用户改过" }],
    };
    envB.files.set(storeB.templatePaths.zh, legacyText);
    envB.files.set(storeB.templatePaths.en, legacyText);
    envB.files.set(storeB.filePath, serializeRulesFile(customData));

    await storeB.load("zh");
    assert.equal(envB.files.get(storeB.templatePaths.zh), serializeRulesFile(createDefaultRulesFile("zh")));
    assert.equal(storeB.getRules()[0].name, "用户改过");
  });

  it("rebuilds missing or corrupted template file when resetting to defaults", async () => {
    const { app, files } = createMemoryApp();
    const store = createStore(app);
    await store.load("en");

    const custom = [...store.getRules()];
    custom[0] = { ...custom[0], name: "Temp" };
    await store.save(custom);

    // Simulate user deleting or corrupting rules_en.json
    files.set(store.templatePaths.en, "{corrupted");
    await store.resetToDefaults("en");

    assert.equal(files.get(store.templatePaths.en), serializeRulesFile(createDefaultRulesFile("en")));
    assert.equal(files.get(store.filePath), files.get(store.templatePaths.en));
    assert.equal(store.getRules()[0].group, "Delimiter Entry");
  });
});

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

function createControllableApp() {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const writeGates: Array<{ path: string; data: string; gate: Deferred<void> }> = [];
  let activeWrites = 0;
  let maxConcurrentWrites = 0;
  let interceptWrites = false;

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
      activeWrites++;
      maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
      try {
        if (interceptWrites) {
          const gate = createDeferred<void>();
          writeGates.push({ path, data, gate });
          await gate.promise;
        }
        files.set(path, data);
      } finally {
        activeWrites--;
      }
    },
  };

  return {
    app: { vault: { configDir: ".obsidian", adapter } },
    files,
    writeGates,
    setInterceptWrites(enabled: boolean) {
      interceptWrites = enabled;
    },
    getMaxConcurrentWrites: () => maxConcurrentWrites,
  };
}

function makeTextRule(id: string, trigger: string, replacement: string, enabled = true): InputRule {
  return {
    id,
    name: id,
    group: "Test",
    type: "text",
    enabled,
    scope: "math",
    triggerMode: "auto",
    trigger,
    replacement,
  };
}

function makeTextTrigger(id: string, trigger: string, enabled = true): TriggerRule {
  return {
    id,
    name: id,
    group: "Test",
    type: "text",
    enabled,
    trigger,
  };
}

describe("RuleStore & TriggerStore — Serialized Concurrency, Atomic Mutate & Rollback [6.2]", () => {
  it("preserves both concurrent RuleStore.mutate updates when adapter.write is slow", async () => {
    const env = createControllableApp();
    const store = createStore(env.app);
    await store.save([makeTextRule("r1", ";a", "\\alpha", true), makeTextRule("r2", ";b", "\\beta", true)]);

    env.setInterceptWrites(true);

    // First toggle starts writing r1=false and blocks on disk I/O
    const p1 = store.mutate((rules) =>
      rules.map((r) => (r.id === "r1" ? { ...r, enabled: false } : r))
    );
    // Immediate in-memory visibility before disk write finishes
    assert.equal(store.getRules().find((r) => r.id === "r1")?.enabled, false);
    assert.equal(store.getRules().find((r) => r.id === "r2")?.enabled, true);

    // Second toggle runs while write #1 is still in flight
    const p2 = store.mutate((rules) =>
      rules.map((r) => (r.id === "r2" ? { ...r, enabled: false } : r))
    );
    assert.equal(store.getRules().find((r) => r.id === "r1")?.enabled, false);
    assert.equal(store.getRules().find((r) => r.id === "r2")?.enabled, false);

    // Only write #1 is executing because queue serializes disk writes
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(env.writeGates.length, 1);
    env.writeGates[0].gate.resolve();
    await p1;

    await new Promise((r) => setTimeout(r, 0));
    assert.equal(env.writeGates.length, 2);
    env.writeGates[1].gate.resolve();
    await p2;

    assert.equal(env.getMaxConcurrentWrites(), 1);
    const persisted = JSON.parse(env.files.get(store.filePath)!) as RulesFileData;
    assert.equal(persisted.rules.find((r) => r.id === "r1")?.enabled, false);
    assert.equal(persisted.rules.find((r) => r.id === "r2")?.enabled, false);
    assert.equal(store.getRules().find((r) => r.id === "r1")?.enabled, false);
    assert.equal(store.getRules().find((r) => r.id === "r2")?.enabled, false);
  });

  it("rolls back RuleStore memory & compiled set on write failure and respects newer queued saves", async () => {
    const env = createControllableApp();
    const store = createStore(env.app);
    await store.save([makeTextRule("r1", ";a", "\\alpha", true)]);
    assert.equal(store.getCompiled().autoRules.length, 1);

    env.setInterceptWrites(true);

    // Single failing write -> rolls back to last persisted state
    const failSave = store.mutate((rules) =>
      rules.map((r) => (r.id === "r1" ? { ...r, enabled: false } : r))
    );
    assert.equal(store.getRules()[0].enabled, false);
    assert.equal(store.getCompiled().autoRules.length, 0);

    await new Promise((r) => setTimeout(r, 0));
    env.writeGates[0].gate.reject(new Error("disk full"));
    await assert.rejects(() => failSave, /disk full/);

    assert.equal(store.getRules()[0].enabled, true);
    assert.equal(store.getCompiled().autoRules.length, 1);

    // Write #1 fails while newer write #2 is queued -> write #1 must NOT clobber write #2
    const p1 = store.mutate((rules) => [...rules, makeTextRule("r2", ";b", "\\beta", true)]);
    const p2 = store.mutate((rules) => [...rules, makeTextRule("r3", ";g", "\\gamma", true)]);

    await new Promise((r) => setTimeout(r, 0));
    env.writeGates[1].gate.reject(new Error("transient glitch"));
    await assert.rejects(() => p1, /transient glitch/);
    assert.deepEqual(
      store.getRules().map((r) => r.id),
      ["r1", "r2", "r3"]
    );

    await new Promise((r) => setTimeout(r, 0));
    env.writeGates[2].gate.resolve();
    await p2;

    const persisted = JSON.parse(env.files.get(store.filePath)!) as RulesFileData;
    assert.deepEqual(
      persisted.rules.map((r) => r.id),
      ["r1", "r2", "r3"]
    );

    // No-op mutate returns false without writing; invalid save throws without mutating state
    const gatesBefore = env.writeGates.length;
    assert.equal(await store.mutate(() => null), false);
    assert.equal(env.writeGates.length, gatesBefore);
    await assert.rejects(() => store.save([makeTextRule("bad", "", "\\x")]));
    assert.deepEqual(
      store.getRules().map((r) => r.id),
      ["r1", "r2", "r3"]
    );
  });

  it("serializes concurrent TriggerStore.mutateCategory calls and rolls back on write failure", async () => {
    const env = createControllableApp();
    const store = new TriggerStore(env.app, { id: "struct-latex", dir: ".obsidian/plugins/struct-latex" });
    await store.load();
    await store.saveCategory("jump", [makeTextTrigger("j1", "o", true), makeTextTrigger("j2", "p", true)]);

    env.setInterceptWrites(true);

    // Concurrent toggles in same category AND another category
    const p1 = store.mutateCategory("jump", (rules) =>
      rules.map((r) => (r.id === "j1" ? { ...r, enabled: false } : r))
    );
    const p2 = store.mutateCategory("jump", (rules) =>
      rules.map((r) => (r.id === "j2" ? { ...r, enabled: false } : r))
    );
    const p3 = store.mutateCategory("delete", (rules) => [...rules, makeTextTrigger("d1", "dd", true)]);

    // All three updates are immediately reflected in memory
    assert.equal(store.getRules("jump").find((r) => r.id === "j1")?.enabled, false);
    assert.equal(store.getRules("jump").find((r) => r.id === "j2")?.enabled, false);
    assert.equal(store.getRules("delete").length, 1);

    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(env.writeGates.length, i + 1);
      env.writeGates[i].gate.resolve();
    }
    await Promise.all([p1, p2, p3]);

    assert.equal(env.getMaxConcurrentWrites(), 1);
    const persisted = JSON.parse(env.files.get(store.filePath)!) as TriggerFileData;
    assert.equal(persisted.jumpRules.find((r) => r.id === "j1")?.enabled, false);
    assert.equal(persisted.jumpRules.find((r) => r.id === "j2")?.enabled, false);
    assert.equal(persisted.deleteRules.length, 1);

    // Failed importJson rolls back memory & compiled trigger rules cleanly
    const badDiskImport = store.importJson(
      serializeTriggerFile({
        version: 1,
        jumpRules: [makeTextTrigger("imported-j", "qq", true)],
        deleteRules: [],
      })
    );
    assert.equal(store.getRules("jump")[0].id, "imported-j");
    assert.equal(store.getCompiled("jump").length, 1);

    await new Promise((r) => setTimeout(r, 0));
    env.writeGates[3].gate.reject(new Error("permission denied"));
    await assert.rejects(() => badDiskImport, /permission denied/);

    assert.deepEqual(
      store.getRules("jump").map((r) => r.id),
      ["j1", "j2"]
    );
    assert.equal(store.getCompiled("jump").length, 0);
    assert.equal(store.getRules("delete").length, 1);
  });

  it("keeps memory and disk consistent when save arrives during in-flight resetToDefaults", async () => {
    const env = createControllableApp();
    const store = createStore(env.app);
    await store.load("en");

    env.setInterceptWrites(true);
    const resetPromise = store.resetToDefaults("zh");
    await new Promise((r) => setTimeout(r, 0));
    // resetToDefaults is paused while writing rules.json
    assert.equal(env.writeGates.length, 1);

    // User triggers a save while resetToDefaults is still writing
    const customRule = makeTextRule("after-reset", ";z", "\\zeta", true);
    const savePromise = store.save([customRule]);
    assert.deepEqual(
      store.getRules().map((r) => r.id),
      ["after-reset"]
    );

    // Complete reset write first -> must NOT clobber newer in-memory save
    env.writeGates[0].gate.resolve();
    await resetPromise;
    assert.deepEqual(
      store.getRules().map((r) => r.id),
      ["after-reset"]
    );

    // Complete queued save write -> memory and disk both have customRule
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(env.writeGates.length, 2);
    env.writeGates[1].gate.resolve();
    await savePromise;

    const persisted = JSON.parse(env.files.get(store.filePath)!) as RulesFileData;
    assert.deepEqual(
      persisted.rules.map((r) => r.id),
      ["after-reset"]
    );
  });
});
