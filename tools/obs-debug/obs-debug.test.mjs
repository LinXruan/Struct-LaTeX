import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  DEFAULT_VAULT_PATH,
  ISOLATED_PROFILE_DIR,
  ISOLATED_STATE_FILE,
  OBS_DEBUG_DIR,
  ROOT_DIR,
  cleanTransientArtifacts,
  formatMarkedText,
  isAllowedVaultPath,
  normalizeVaultPath,
  parseContentMarkers,
  readJsonFile,
  resolveIsolatedPaths,
  resolveRealPathInside,
  stripUtf8Bom,
} from "./config.mjs";
import {
  CdpClient,
  connectObsidianCdp,
  ensureIsolatedVaultTrusted,
  isTrackedIsolatedProcess,
  launchObsidianDebug,
  listActiveIsolatedStates,
  listObsidianPageTargets,
  lowerProcessTreeWindowsWin32,
  prepareIsolatedProfileDir,
  readIsolatedState,
  stopObsidianDebug,
  writeIsolatedState,
} from "./cdp.mjs";
import {
  captureScreenshot,
  dispatchClick,
  dispatchDrag,
  dispatchIme,
  dispatchKeys,
  dispatchType,
  parseKeySpec,
} from "./actions.mjs";
import {
  assertAllowedVault,
  buildVaultGuardSnippet,
  probeCleanSandbox,
  probeFreezeCaret,
  probeHealth,
  probeInspect,
  probeProfile,
  probeResolveRect,
  probeSetSandbox,
  probeSettings,
} from "./probes.mjs";
import {
  assertCanCleanAllTmp,
  deployToVault,
  parseCliArgs,
  parseFiniteNumberArg,
  parseSettingsArgs,
  resolveShotOutPath,
} from "./cli.mjs";
import { evaluateAssertion, resolveProfileSpec, runScenarioObject } from "./scenarios.mjs";
import { listScenarioFiles, runScenarioSuite } from "./suite.mjs";

function runGuardSnippetAgainst(snippet, fakeWindow) {
  const fn = new Function("window", snippet);
  return fn(fakeWindow);
}

function createFakeCdp({ vaultPath, vaultName = "TestObsidian" }) {
  const sent = [];
  const evalCalls = [];
  const fakeWindow = {
    app: {
      vault: {
        adapter: { basePath: vaultPath },
        getName: () => vaultName,
      },
    },
    innerWidth: 1280,
    innerHeight: 800,
  };
  const fakeDocument = {
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    head: { appendChild() {} },
  };
  return {
    sent,
    evalCalls,
    async evalJs(expr) {
      evalCalls.push(expr);
      const runner = new Function("window", "document", `return (${expr});`);
      return runner(fakeWindow, fakeDocument);
    },
    async send(method, params) {
      sent.push({ method, params });
      if (method === "Page.captureScreenshot") {
        return { data: Buffer.from("png").toString("base64") };
      }
      return {};
    },
  };
}

test("normalizeVaultPath canonicalizes slashes, trailing separators, and case", () => {
  assert.equal(
    normalizeVaultPath("C:\\Users\\dev\\Desktop\\TestObsidian\\"),
    normalizeVaultPath("C:/Users/dev/Desktop/testobsidian")
  );
  assert.equal(normalizeVaultPath(""), "");
  assert.equal(normalizeVaultPath(null), "");
});

test("isAllowedVaultPath enforces strict full-path match without basename fallback", () => {
  const slashVariant = DEFAULT_VAULT_PATH.replace(/\\/g, "/") + "/";
  const upperVariant = DEFAULT_VAULT_PATH.toUpperCase();

  assert.equal(isAllowedVaultPath(DEFAULT_VAULT_PATH), true);
  assert.equal(isAllowedVaultPath(slashVariant), true);
  assert.equal(isAllowedVaultPath(upperVariant), true);

  // Same basename in different directory MUST be rejected
  assert.equal(isAllowedVaultPath("D:/Backup/TestObsidian"), false);
  assert.equal(isAllowedVaultPath("C:/Evil/testobsidian"), false);
  assert.equal(isAllowedVaultPath("C:\\Users\\dev\\Desktop\\MyNotes"), false);
  assert.equal(isAllowedVaultPath("D:\\Vaults\\Work"), false);
  assert.equal(isAllowedVaultPath(""), false);
  assert.equal(isAllowedVaultPath(undefined), false);

  // Explicit allowedPath override works strictly
  assert.equal(isAllowedVaultPath("D:/Custom/TestVault/", "D:\\Custom\\TestVault"), true);
  assert.equal(isAllowedVaultPath("E:/Other/TestVault", "D:\\Custom\\TestVault"), false);
});

test("buildVaultGuardSnippet rejects mismatched full path even when basename/name is TestObsidian", () => {
  const snippet = buildVaultGuardSnippet(DEFAULT_VAULT_PATH);

  // Exact path succeeds (case & separator insensitive)
  assert.doesNotThrow(() =>
    runGuardSnippetAgainst(snippet, {
      app: {
        vault: {
          adapter: { basePath: DEFAULT_VAULT_PATH.replace(/\\/g, "/") + "/" },
          getName: () => "TestObsidian",
        },
      },
    })
  );

  // Mismatched directory with same vault name MUST throw VAULT_GUARD_BLOCKED
  for (const badPath of ["D:/Backup/TestObsidian", "C:/Evil/testobsidian", ""]) {
    assert.throws(
      () =>
        runGuardSnippetAgainst(snippet, {
          app: {
            vault: {
              adapter: { basePath: badPath },
              getName: () => "TestObsidian",
            },
          },
        }),
      /VAULT_GUARD_BLOCKED/
    );
  }
});

test("all interactive actions, screenshot, and DOM probes block non-test vault before CDP side effects", async () => {
  const wrongVault = "D:\\Backup\\TestObsidian";

  const cases = [
    ["assertAllowedVault", (cdp) => assertAllowedVault(cdp)],
    ["dispatchKeys", (cdp) => dispatchKeys(cdp, ["Tab"], 0)],
    ["dispatchType(insertText)", (cdp) => dispatchType(cdp, "abc", { delayMs: 0 })],
    ["dispatchType(keyByKey)", (cdp) => dispatchType(cdp, "ab", { keyByKey: true, delayMs: 0 })],
    ["dispatchIme", (cdp) => dispatchIme(cdp, { composing: "ni", key: "Enter", commit: "你" })],
    ["dispatchClick", (cdp) => dispatchClick(cdp, { x: 10, y: 20 })],
    ["dispatchDrag", (cdp) => dispatchDrag(cdp, { fromX: 0, fromY: 0, toX: 20, toY: 20, steps: 2 })],
    ["captureScreenshot", (cdp) => captureScreenshot(cdp, { outPath: join("D:\\blocked", "shot.png") })],
    ["captureScreenshot(freeze)", (cdp) => captureScreenshot(cdp, { freezeCaret: true })],
    ["probeInspect", (cdp) => probeInspect(cdp)],
    ["probeResolveRect", (cdp) => probeResolveRect(cdp, { selector: ".cm-editor" })],
    ["probeFreezeCaret", (cdp) => probeFreezeCaret(cdp, true)],
  ];

  for (const [label, invoke] of cases) {
    const cdp = createFakeCdp({ vaultPath: wrongVault, vaultName: "TestObsidian" });
    await assert.rejects(() => invoke(cdp), /VAULT_GUARD_BLOCKED/, `${label} must reject wrong vault`);
    assert.equal(cdp.sent.length, 0, `${label} must not dispatch any CDP command after guard rejection`);
  }

  // Allowed vault proceeds normally
  const okCdp = createFakeCdp({ vaultPath: DEFAULT_VAULT_PATH });
  await dispatchKeys(okCdp, ["Tab"], 0);
  assert.ok(okCdp.sent.some((call) => call.method === "Input.dispatchKeyEvent"));
});

test("parseContentMarkers handles cursor/selection without touching LaTeX bars", () => {
  const abs = parseContentMarkers("$|x| + <|>y$");
  assert.equal(abs.text, "$|x| + y$");
  assert.equal(abs.anchor, 7);
  assert.equal(abs.head, 7);
  assert.equal(abs.hasMarker, true);

  const sel = parseContentMarkers("$<[>x+1<]>$");
  assert.equal(sel.text, "$x+1$");
  assert.equal(sel.anchor, 1);
  assert.equal(sel.head, 4);

  const rev = parseContentMarkers("$<]>x+1<[>$");
  assert.equal(rev.text, "$x+1$");
  assert.equal(rev.anchor, 4);
  assert.equal(rev.head, 1);

  const raw = parseContentMarkers("$<|>$", { markers: false });
  assert.equal(raw.text, "$<|>$");
  assert.equal(raw.hasMarker, false);
});

test("formatMarkedText round-trips with parseContentMarkers", () => {
  assert.equal(formatMarkedText("$|x| + y$", 7, 7), "$|x| + <|>y$");
  assert.equal(formatMarkedText("$x+1$", 1, 4), "$<[>x+1<]>$");
  assert.equal(formatMarkedText("$x+1$", 4, 1), "$<]>x+1<[>$");
});

test("parseKeySpec maps named, shifted, and edit-command keys", () => {
  const tab = parseKeySpec("Tab");
  assert.equal(tab.key, "Tab");
  assert.equal(tab.modifiers, 0);

  const shiftTab = parseKeySpec("Shift+Tab");
  assert.equal(shiftTab.key, "Tab");
  assert.equal(shiftTab.modifiers, 8);
  assert.equal(shiftTab.text, undefined);

  const undo = parseKeySpec("Ctrl+Z");
  assert.equal(undo.modifiers, 2);
  assert.deepEqual(undo.commands, ["undo"]);

  const plus = parseKeySpec("+");
  assert.equal(plus.key, "+");
  assert.equal(plus.code, "Equal");
  assert.equal(plus.modifiers, 8);
  assert.equal(plus.text, "+");
});

test("evaluateAssertion validates selection, mode, and line count assertions", () => {
  const snap = {
    mode: "source",
    doc: { text: "a\nb\nc", marked: "a\nb\n<|>c" },
    focus: { isProxyInput: false, isCmContent: true },
    visual: {
      editorActive: true,
      activeWidgets: [{ kind: "inline", hasSelection: true }],
      selectionRectCount: 2,
      doubleRenderDetected: false,
      caret: { isElongated: false, heightRatio: 1 },
    },
  };
  assert.deepEqual(
    evaluateAssertion(
      { activeMode: "source", docLineCount: 3, hasSelection: true, selectionRectMin: 1, zeroErrors: true },
      snap,
      []
    ),
    []
  );
  const errs = evaluateAssertion(
    { activeMode: "live", docLineCount: 2, hasSelection: false, selectionRectMin: 3 },
    snap,
    []
  );
  assert.equal(errs.length, 4);
});

test("listScenarioFiles places smoke.json first and sorts the rest deterministically", () => {
  const names = listScenarioFiles().map((p) => basename(p));
  assert.equal(names[0], "smoke.json");
  const rest = names.slice(1);
  assert.deepEqual(rest, [...rest].sort((a, b) => a.localeCompare(b)));
});

test("parseCliArgs preserves YAML frontmatter --- and supports -- stop delimiter", () => {
  const parsed = parseCliArgs(["---\ntitle: a\n---\n$x$", "--mode", "reading", "--no-markers"], {
    valueFlags: ["--b64", "--mode"],
    boolFlags: ["--no-markers"],
  });
  assert.deepEqual(parsed.positional, ["---\ntitle: a\n---\n$x$"]);
  assert.equal(parsed.flags["--mode"], "reading");
  assert.equal(parsed.flags["--no-markers"], true);

  const withStop = parseCliArgs(["--mode", "live", "--", "--mode", "literal"], {
    valueFlags: ["--mode"],
  });
  assert.equal(withStop.flags["--mode"], "live");
  assert.deepEqual(withStop.positional, ["--mode", "literal"]);
});

test("probeCleanSandbox snapshots matching leaves before detaching so mutating leaf list never skips tabs", async () => {
  const targetPath = "_sl_debug_sandbox.md";
  const detached = [];
  const leaves = [
    { id: 1, view: { file: { path: targetPath } } },
    { id: 2, view: { file: { path: targetPath } } },
    { id: 3, view: { file: { path: "other.md" } } },
    { id: 4, view: { file: { path: targetPath } } },
  ];
  for (const leaf of leaves) {
    leaf.detach = () => {
      detached.push(leaf.id);
      const idx = leaves.indexOf(leaf);
      if (idx !== -1) leaves.splice(idx, 1);
    };
  }
  let deleted = false;
  const cdp = {
    async evalJs(expr) {
      const fakeWindow = {
        app: {
          vault: {
            adapter: { basePath: DEFAULT_VAULT_PATH },
            getAbstractFileByPath: (p) => (p === targetPath ? { path: p } : null),
            delete: async () => { deleted = true; },
          },
          workspace: {
            iterateAllLeaves(cb) {
              for (let i = 0; i < leaves.length; i += 1) cb(leaves[i]);
            },
          },
        },
      };
      return new Function("window", `return (${expr});`)(fakeWindow);
    },
  };

  const res = await probeCleanSandbox(cdp, { notePath: targetPath });
  assert.equal(res.closedLeaves, 3);
  assert.equal(res.deleted, true);
  assert.equal(deleted, true);
  assert.deepEqual(detached, [1, 2, 4]);
});

test("probeSetSandbox in reading mode skips CM6 wait loop", async () => {
  const targetLeaf = {
    view: { file: { path: "_sl_debug_sandbox.md" }, editor: null },
    async openFile() {},
    getViewState: () => ({ type: "markdown", state: {} }),
    async setViewState() {},
  };
  const cdp = {
    async evalJs(expr) {
      const fakeWindow = {
        app: {
          vault: {
            adapter: { basePath: DEFAULT_VAULT_PATH },
            getAbstractFileByPath: () => ({ path: "_sl_debug_sandbox.md" }),
            modify: async () => {},
            create: async () => ({ path: "_sl_debug_sandbox.md" }),
          },
          workspace: {
            iterateAllLeaves: (cb) => cb(targetLeaf),
            getLeaf: () => targetLeaf,
            setActiveLeaf() {},
          },
        },
      };
      const origRaf = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
      try {
        return await new Function("window", `return (${expr});`)(fakeWindow);
      } finally {
        globalThis.requestAnimationFrame = origRaf;
      }
    },
  };

  const start = Date.now();
  const res = await probeSetSandbox(cdp, { text: "$$a$$", mode: "reading", settleMs: 10 });
  const elapsed = Date.now() - start;
  assert.equal(res.ok, true);
  assert.equal(res.mode, "reading");
  assert.ok(elapsed < 1500, `reading mode should not wait 4000ms for CM6 (elapsed=${elapsed}ms)`);
});

test("probeInspect doubleRenderDetected pairs visual block with same-position native math-block only", async () => {
  const makeEl = (cls, pos, { next = null, prev = null } = {}) => ({
    classList: { contains: (c) => cls.split(" ").includes(c) },
    querySelector: () => null,
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 30 }),
    nextElementSibling: next,
    previousElementSibling: prev,
    __pos: pos,
  });

  const runInspect = async (widgetEl, nativeEl) => {
    const fakeRoot = {
      classList: { contains: () => false },
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel === ".sl-visual-math") return [widgetEl];
        if (sel === ".math-block") return [nativeEl];
        return [];
      },
    };
    const fakeCm = {
      dom: fakeRoot,
      contentDOM: { querySelector: () => null },
      posAtDOM: (el) => el.__pos,
      state: {
        doc: {
          toString: () => "$$a$$\n\n$$b$$",
          lineAt: () => ({ number: 1, from: 0, text: "$$a$$" }),
        },
        selection: { main: { from: 2, to: 2, anchor: 2, head: 2 } },
      },
    };
    const fakeWindow = {
      app: {
        vault: { adapter: { basePath: DEFAULT_VAULT_PATH }, getName: () => "TestObsidian" },
        plugins: { plugins: {} },
        workspace: {
          activeLeaf: { view: { editor: { cm: fakeCm } }, getViewState: () => ({ type: "markdown", state: {} }) },
          getActiveFile: () => ({ path: "_sl_debug_sandbox.md" }),
        },
      },
    };
    const fakeDocument = { activeElement: null, querySelector: () => null, querySelectorAll: () => [] };
    const fakeGetComputedStyle = () => ({
      display: "block",
      visibility: "visible",
      opacity: "1",
      getPropertyValue: () => "",
    });
    const cdp = {
      async evalJs(expr) {
        return new Function("window", "document", "getComputedStyle", `return (${expr});`)(
          fakeWindow,
          fakeDocument,
          fakeGetComputedStyle
        );
      },
    };
    return probeInspect(cdp, { includeSyntax: false });
  };

  // Unpaired native block at another position ($$b$$) -> false
  const w1 = makeEl("sl-visual-math sl-visual-block", 0);
  const nOther = makeEl("math-block", 7);
  const resMulti = await runInspect(w1, nOther);
  assert.equal(resMulti.visual.doubleRenderDetected, false);

  // Paired native block at same position ($$a$$) -> true
  const nSame = makeEl("math-block", 0);
  const resDouble = await runInspect(w1, nSame);
  assert.equal(resDouble.visual.doubleRenderDetected, true);
});

test("prepareIsolatedProfileDir writes vault-bound obsidian.json and incrementally syncs asar files", () => {
  const root = mkdtempSync(join(tmpdir(), "sl-iso-profile-"));
  try {
    const profileDir = join(root, "profile");
    const fakeAppData = join(root, "appdata");
    mkdirSync(fakeAppData, { recursive: true });
    writeFileSync(join(fakeAppData, "obsidian-1.16.2.asar"), "asar-v1", "utf8");
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, "obsidian-1.15.0.asar"), "stale", "utf8");

    const info1 = prepareIsolatedProfileDir({
      profileDir,
      vaultPath: DEFAULT_VAULT_PATH,
      systemAppDataDir: fakeAppData,
    });
    assert.deepEqual(info1.syncedAsars, ["obsidian-1.16.2.asar"]);
    assert.equal(existsSync(join(profileDir, "obsidian-1.16.2.asar")), true);
    assert.equal(existsSync(join(profileDir, "obsidian-1.15.0.asar")), false);

    const cfg1 = JSON.parse(readFileSync(join(profileDir, "obsidian.json"), "utf8"));
    assert.equal(cfg1.vaults[info1.vaultId].open, true);
    assert.equal(normalizeVaultPath(cfg1.vaults[info1.vaultId].path), normalizeVaultPath(DEFAULT_VAULT_PATH));

    const info2 = prepareIsolatedProfileDir({
      profileDir,
      vaultPath: DEFAULT_VAULT_PATH,
      systemAppDataDir: fakeAppData,
    });
    const cfg2 = JSON.parse(readFileSync(join(profileDir, "obsidian.json"), "utf8"));
    assert.equal(cfg2.vaults[info2.vaultId].ts, cfg1.vaults[info1.vaultId].ts);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cleanTransientArtifacts removes screenshots/inline scenarios while preserving isolated profile", () => {
  const root = mkdtempSync(join(tmpdir(), "sl-clean-tmp-"));
  try {
    const profileDir = join(root, "obsidian-profile");
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, "obsidian.json"), "{}", "utf8");
    writeFileSync(join(root, "isolated-instance.json"), "{}", "utf8");
    writeFileSync(join(root, "shot-1.png"), "png", "utf8");
    writeFileSync(join(root, "inline-scenario-1.json"), "{}", "utf8");

    const res = cleanTransientArtifacts(root);
    assert.deepEqual(res.removedFiles.sort(), ["inline-scenario-1.json", "shot-1.png"]);
    assert.equal(existsSync(join(root, "shot-1.png")), false);
    assert.equal(existsSync(join(root, "inline-scenario-1.json")), false);
    assert.equal(existsSync(join(profileDir, "obsidian.json")), true);
    assert.equal(existsSync(join(root, "isolated-instance.json")), true);

    const full = cleanTransientArtifacts(root, { includeProfile: true });
    assert.equal(full.removedAll, true);
    assert.equal(existsSync(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listObsidianPageTargets filters devtools and prioritizes app://obsidian.md windows", () => {
  const targets = [
    { type: "page", url: "devtools://devtools/bundled/inspector.html", webSocketDebuggerUrl: "ws://1" },
    { type: "worker", url: "app://obsidian.md/worker.js", webSocketDebuggerUrl: "ws://2" },
    { type: "page", url: "app://obsidian.md/index.html", webSocketDebuggerUrl: "ws://3" },
    { type: "page", url: "app://obsidian.md/index.html#2", webSocketDebuggerUrl: "ws://4" },
  ];
  const pages = listObsidianPageTargets(targets);
  assert.deepEqual(pages.map((p) => p.webSocketDebuggerUrl), ["ws://3", "ws://4"]);
});

test("resolveProfileSpec resolves official aliases, vault-current, inline objects, and JSON files", () => {
  assert.deepEqual(resolveProfileSpec("official-default"), { base: "official", locale: "zh" });
  assert.deepEqual(resolveProfileSpec("official-en", { settingsPatch: { visualMathEnabled: false } }), {
    base: "official",
    locale: "en",
    settingsPatch: { visualMathEnabled: false },
  });
  assert.equal(resolveProfileSpec("vault-current"), null);
  assert.deepEqual(resolveProfileSpec("vault-current", { settingsPatch: { outputDialect: "unicode" } }), {
    base: "current",
    settingsPatch: { outputDialect: "unicode" },
  });

  const root = mkdtempSync(join(tmpdir(), "sl-profile-spec-"));
  try {
    const file = join(root, "custom.json");
    writeFileSync(
      file,
      JSON.stringify({
        base: "official",
        locale: "zh",
        settingsPatch: { outputDialect: "unicode" },
        rules: [{ id: "r1", type: "text", trigger: "aa", replacement: "a" }],
      }),
      "utf8"
    );
    const resolved = resolveProfileSpec(`file:${file}`, { settingsPatch: { visualMathEnabled: false } });
    assert.equal(resolved.base, "official");
    assert.equal(resolved.settingsPatch.outputDialect, "unicode");
    assert.equal(resolved.settingsPatch.visualMathEnabled, false);
    assert.equal(resolved.rules.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listScenarioFiles supports includeLocal and onlyLocal against a local scenarios directory", () => {
  const root = mkdtempSync(join(tmpdir(), "sl-local-scen-"));
  try {
    writeFileSync(join(root, "b-local.json"), "{}", "utf8");
    writeFileSync(join(root, "a-local.json"), "{}", "utf8");
    const onlyLocal = listScenarioFiles(undefined, { onlyLocal: true, localDir: root }).map((p) => basename(p));
    assert.deepEqual(onlyLocal, ["a-local.json", "b-local.json"]);

    const combined = listScenarioFiles(undefined, { includeLocal: true, localDir: root }).map((p) => basename(p));
    assert.equal(combined[0], "smoke.json");
    assert.deepEqual(combined.slice(-2), ["a-local.json", "b-local.json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("probeProfile enforces vault guard and runScenarioObject always clears ephemeral profile on failure", async () => {
  const wrongCdp = createFakeCdp({ vaultPath: "D:\\Other\\TestObsidian" });
  await assert.rejects(() => probeProfile(wrongCdp, { profile: { base: "official" } }), /VAULT_GUARD_BLOCKED/);

  const calls = [];
  const fakePlugin = {
    settings: { outputDialect: "unicode" },
    applyEphemeralProfile(req) {
      calls.push(["apply", req]);
      return { active: true };
    },
    clearEphemeralProfile() {
      calls.push(["clear"]);
      return { active: false };
    },
    getEphemeralProfileStatus() {
      return { active: false };
    },
  };
  const fakeWindow = {
    app: {
      vault: { adapter: { basePath: DEFAULT_VAULT_PATH } },
      plugins: { plugins: { "struct-latex": fakePlugin } },
      workspace: { iterateAllLeaves() {} },
    },
  };
  const okCdp = {
    clearCapturedErrors() {},
    getCapturedErrors() {
      return [];
    },
    async evalJs(expr) {
      return new Function("window", `return (${expr});`)(fakeWindow);
    },
  };

  const res = await runScenarioObject(okCdp, {
    name: "failing-profile-test",
    profile: "official-default",
    cleanup: false,
    steps: [{ action: "eval", expr: "1 + 1", expectEquals: 999 }],
  });
  assert.equal(res.ok, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "apply");
  assert.equal(calls[0][1].base, "official");
  assert.equal(calls[1][0], "clear");
});

test("BUG-23/45: stripUtf8Bom, readJsonFile, and resolveIsolatedPaths partition non-9222 ports", () => {
  assert.equal(stripUtf8Bom("\uFEFF{\"a\":1}"), '{"a":1}');
  assert.equal(stripUtf8Bom('{"a":1}'), '{"a":1}');

  const root = mkdtempSync(join(tmpdir(), "sl-bom-paths-"));
  try {
    const bomFile = join(root, "bom.json");
    writeFileSync(bomFile, "\uFEFF" + JSON.stringify({ pid: 123, ok: true }), "utf8");
    assert.deepEqual(readJsonFile(bomFile), { pid: 123, ok: true });
    assert.deepEqual(readIsolatedState(bomFile), { pid: 123, ok: true });

    const p9222 = resolveIsolatedPaths(9222);
    assert.equal(p9222.profileDir, ISOLATED_PROFILE_DIR);
    assert.equal(p9222.stateFile, ISOLATED_STATE_FILE);

    const p9223 = resolveIsolatedPaths(9223);
    assert.ok(p9223.profileDir.endsWith("obsidian-profile-9223"));
    assert.ok(p9223.stateFile.endsWith("isolated-instance-9223.json"));

    assert.throws(() => resolveIsolatedPaths("invalid"), /无效调试端口号/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("BUG-68: resolveRealPathInside blocks traversal, symlink escapes, and dangling symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "sl-confine-"));
  try {
    const allowed = join(root, "allowed");
    const outside = join(root, "outside");
    mkdirSync(allowed, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const insideFile = join(allowed, "ok.json");
    const outsideFile = join(outside, "secret.json");
    writeFileSync(insideFile, "{}", "utf8");
    writeFileSync(outsideFile, '{"secret":true}', "utf8");

    assert.equal(
      normalizeVaultPath(resolveRealPathInside(insideFile, allowed, { mustExist: true })),
      normalizeVaultPath(insideFile)
    );
    const futureFile = join(allowed, "sub", "new.png");
    assert.equal(
      normalizeVaultPath(resolveRealPathInside(futureFile, allowed, { mustExist: false })),
      normalizeVaultPath(futureFile)
    );

    assert.throws(() => resolveRealPathInside(outsideFile, allowed, { mustExist: true }), /路径越界/);
    assert.throws(() => resolveRealPathInside(join(allowed, "..", "outside", "new.png"), allowed, { mustExist: false }), /路径越界/);

    // Directory junction / symlink escape
    const dirLink = join(allowed, "escape-dir");
    symlinkSync(outside, dirLink, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => resolveRealPathInside(join(dirLink, "secret.json"), allowed, { mustExist: true }), /路径越界/);
    assert.throws(() => resolveRealPathInside(join(dirLink, "new.png"), allowed, { mustExist: false }), /路径越界/);

    // File symlink & dangling symlink if supported
    let fileSymlinkCreated = false;
    const fileLink = join(allowed, "escape.json");
    const danglingLink = join(allowed, "dangling.png");
    try {
      symlinkSync(outsideFile, fileLink, "file");
      symlinkSync(join(outside, "does-not-exist.png"), danglingLink, "file");
      fileSymlinkCreated = true;
    } catch {
      // Unprivileged Windows without Developer Mode may forbid file symlinks
    }
    if (fileSymlinkCreated) {
      assert.throws(() => resolveRealPathInside(fileLink, allowed, { mustExist: true }), /路径越界/);
      assert.throws(() => resolveRealPathInside(danglingLink, allowed, { mustExist: false }), /悬空符号链接/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("BUG-69: listObsidianPageTargets never falls back to non-Obsidian pages", () => {
  const chromeTargets = [
    { type: "page", url: "https://example.com/", webSocketDebuggerUrl: "ws://chrome-1" },
    { type: "page", url: "about:blank", webSocketDebuggerUrl: "ws://chrome-2" },
    { type: "page", url: "devtools://devtools/bundled/inspector.html", webSocketDebuggerUrl: "ws://dt" },
  ];
  assert.deepEqual(listObsidianPageTargets(chromeTargets), []);
});

test("BUG-41: CdpClient.send clears timer and pending entry when ws.send throws synchronously", async () => {
  const fakeWs = {
    addEventListener() {},
    send() {
      throw new Error("WebSocket is not open");
    },
    close() {},
  };
  const client = new CdpClient(fakeWs);
  await assert.rejects(() => client.send("Runtime.enable", {}, 15000), /WebSocket is not open/);
  assert.equal(client.pending.size, 0);
  client.close();
});

test("BUG-02/23: isTrackedIsolatedProcess is fail-closed and verifies Obsidian exe + --user-data-dir", () => {
  const profileDir = "C:\\Repo\\tools\\obs-debug\\.tmp\\obsidian-profile";
  const state = { pid: 4242, port: 9222, profileDir };

  assert.equal(
    isTrackedIsolatedProcess(state, {
      isAliveFn: () => true,
      getCmdLineFn: () => `"C:\\Program Files\\Obsidian\\Obsidian.exe" "--user-data-dir=${profileDir}" --remote-debugging-port=9222`,
    }),
    true
  );
  // Dead PID -> false
  assert.equal(
    isTrackedIsolatedProcess(state, { isAliveFn: () => false, getCmdLineFn: () => `Obsidian.exe --user-data-dir=${profileDir}` }),
    false
  );
  // Missing/failed cmdline query -> fail-closed false
  assert.equal(
    isTrackedIsolatedProcess(state, { isAliveFn: () => true, getCmdLineFn: () => null }),
    false
  );
  // Reused PID by node.exe even if profileDir appears in args -> false
  assert.equal(
    isTrackedIsolatedProcess(state, {
      isAliveFn: () => true,
      getCmdLineFn: () => `node.exe --user-data-dir=${profileDir}`,
    }),
    false
  );
  // Different port profile dir (prefix collision) -> false
  assert.equal(
    isTrackedIsolatedProcess(state, {
      isAliveFn: () => true,
      getCmdLineFn: () => `Obsidian.exe --user-data-dir=${profileDir}-9223`,
    }),
    false
  );
});

test("BUG-04: lowerProcessTreeWindowsWin32 aborts safely on error and targets only rootPid process tree", () => {
  if (process.platform !== "win32") return;
  assert.equal(lowerProcessTreeWindowsWin32(0, 12345), false);
  let capturedCmd = "";
  const ok = lowerProcessTreeWindowsWin32(7777, 8888, {
    spawnFn(_exe, args) {
      capturedCmd = args.join(" ");
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(ok, true);
  assert.match(capturedCmd, /Win32_Process/);
  assert.match(capturedCmd, /EnumWindows/);
  assert.match(capturedCmd, /GetWindowThreadProcessId/);
  assert.match(capturedCmd, /IsWindowVisible/);
  assert.match(capturedCmd, /pids\.Contains\(\(int\)fgPid\)/);
  assert.doesNotMatch(capturedCmd, /Get-Process Obsidian/);

  const fail = lowerProcessTreeWindowsWin32(7777, 8888, {
    spawnFn: () => ({ status: 1, error: new Error("timeout") }),
  });
  assert.equal(fail, false);
});

test("BUG-45/93: prepareIsolatedProfileDir handles BOM obsidian.json, preserves asar mtime, and tolerates locked asar", () => {
  const root = mkdtempSync(join(tmpdir(), "sl-asar-sync-"));
  try {
    const profileDir = join(root, "profile");
    const fakeAppData = join(root, "appdata");
    mkdirSync(profileDir, { recursive: true });
    mkdirSync(fakeAppData, { recursive: true });

    const fixedTs = 1700000000000;
    writeFileSync(
      join(profileDir, "obsidian.json"),
      "\uFEFF" + JSON.stringify({ vaults: { sltest0000000001: { path: DEFAULT_VAULT_PATH, ts: fixedTs, open: true } } }),
      "utf8"
    );
    const srcAsar = join(fakeAppData, "obsidian-1.16.2.asar");
    writeFileSync(srcAsar, "asar-payload", "utf8");
    const pastDate = new Date(Date.now() - 60_000);
    utimesSync(srcAsar, pastDate, pastDate);

    let copyCount = 0;
    const realCopy = (s, d) => {
      copyCount += 1;
      writeFileSync(d, readFileSync(s));
    };
    prepareIsolatedProfileDir({ profileDir, vaultPath: DEFAULT_VAULT_PATH, systemAppDataDir: fakeAppData, copyFileFn: realCopy });
    assert.equal(copyCount, 1);

    const cfg = readJsonFile(join(profileDir, "obsidian.json"));
    assert.equal(cfg.vaults.sltest0000000001.ts, fixedTs);
    const dstAsar = join(profileDir, "obsidian-1.16.2.asar");
    assert.ok(Math.abs(statSync(dstAsar).mtimeMs - statSync(srcAsar).mtimeMs) <= 1000);

    // Within 1000ms tolerance -> no recopy
    const slightShift = new Date(statSync(srcAsar).mtimeMs + 500);
    utimesSync(dstAsar, slightShift, slightShift);
    prepareIsolatedProfileDir({ profileDir, vaultPath: DEFAULT_VAULT_PATH, systemAppDataDir: fakeAppData, copyFileFn: realCopy });
    assert.equal(copyCount, 1);

    // Locked existing dstAsar (EBUSY) -> tolerated without throwing
    writeFileSync(srcAsar, "asar-payload-updated", "utf8");
    assert.doesNotThrow(() =>
      prepareIsolatedProfileDir({
        profileDir,
        vaultPath: DEFAULT_VAULT_PATH,
        systemAppDataDir: fakeAppData,
        copyFileFn: () => {
          const err = new Error("busy");
          err.code = "EBUSY";
          throw err;
        },
      })
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("BUG-02/40/69: connectObsidianCdp enforces strict vault probing on single and multi targets", async () => {
  const mkClient = (basePath) => ({
    closed: false,
    runtimeEnabled: false,
    async evalJs() { return basePath; },
    async enableRuntimeCapture() { this.runtimeEnabled = true; },
    close() { this.closed = true; },
  });

  // Single target with wrong vault MUST throw VAULT_GUARD_BLOCKED (no shortcut)
  await assert.rejects(
    () =>
      connectObsidianCdp({
        retries: 0,
        allowedVaultPath: DEFAULT_VAULT_PATH,
        listTargetsFn: async () => [{ type: "page", url: "app://obsidian.md/index.html", webSocketDebuggerUrl: "ws://1" }],
        connectFn: async () => mkClient("D:\\Personal\\Vault"),
      }),
    (err) => err.code === "VAULT_GUARD_BLOCKED"
  );

  // Multi targets with none matching MUST throw VAULT_GUARD_BLOCKED (no fallback)
  await assert.rejects(
    () =>
      connectObsidianCdp({
        retries: 0,
        allowedVaultPath: DEFAULT_VAULT_PATH,
        listTargetsFn: async () => [
          { type: "page", url: "app://obsidian.md/index.html#1", webSocketDebuggerUrl: "ws://1" },
          { type: "page", url: "app://obsidian.md/index.html#2", webSocketDebuggerUrl: "ws://2" },
        ],
        connectFn: async (wsUrl) => mkClient(wsUrl === "ws://1" ? "D:\\VaultA" : "D:\\VaultB"),
      }),
    (err) => err.code === "VAULT_GUARD_BLOCKED"
  );

  // Booting candidate (empty basePath) throws VAULT_NOT_READY
  await assert.rejects(
    () =>
      connectObsidianCdp({
        retries: 0,
        allowedVaultPath: DEFAULT_VAULT_PATH,
        listTargetsFn: async () => [{ type: "page", url: "app://obsidian.md/index.html", webSocketDebuggerUrl: "ws://1" }],
        connectFn: async () => mkClient(""),
      }),
    (err) => err.code === "VAULT_NOT_READY"
  );

  // Multi targets with second matching binds specifically to second
  const clients = { "ws://1": mkClient("D:\\Personal"), "ws://2": mkClient(DEFAULT_VAULT_PATH) };
  const conn = await connectObsidianCdp({
    retries: 0,
    allowedVaultPath: DEFAULT_VAULT_PATH,
    listTargetsFn: async () => [
      { type: "page", url: "app://obsidian.md/index.html#1", webSocketDebuggerUrl: "ws://1" },
      { type: "page", url: "app://obsidian.md/index.html#2", webSocketDebuggerUrl: "ws://2" },
    ],
    connectFn: async (wsUrl) => clients[wsUrl],
  });
  assert.equal(conn.target.webSocketDebuggerUrl, "ws://2");
  assert.equal(clients["ws://1"].closed, true);
  assert.equal(clients["ws://2"].runtimeEnabled, true);
});

test("BUG-89: ensureIsolatedVaultTrusted matches trust modal specifically and falls back to setEnable", async () => {
  const runWithModals = async (modals) => {
    let setEnableCalled = false;
    let enabled = false;
    const clicked = [];
    const fakeDoc = {
      querySelectorAll: (sel) => (sel === ".modal-container" ? modals : []),
    };
    const fakeWindow = {
      app: {
        vault: { adapter: { basePath: DEFAULT_VAULT_PATH } },
        plugins: {
          isEnabled: () => enabled,
          setEnable: async (val) => {
            setEnableCalled = true;
            enabled = val;
          },
          plugins: { "struct-latex": { manifest: { version: "1.2.7" } } },
        },
      },
    };
    for (const m of modals) {
      for (const b of m._buttons) {
        b.click = () => {
          clicked.push(b.textContent);
          enabled = true;
        };
      }
      m.querySelectorAll = (sel) => (sel === "button" ? m._buttons : []);
    }
    const client = {
      async evalJs(expr) {
        return new Function("window", "document", `return (${expr});`)(fakeWindow, fakeDoc);
      },
    };
    const res = await ensureIsolatedVaultTrusted(client, DEFAULT_VAULT_PATH);
    return { res, clicked, setEnableCalled };
  };

  // Unrelated modal (e.g. changelog) MUST NOT be clicked; falls back to setEnable(true)
  const mkBtn = (text, classes = []) => ({ textContent: text, classList: { contains: (c) => classes.includes(c) } });
  const unrelated = await runWithModals([
    { textContent: "Release notes v1.8", _buttons: [mkBtn("OK")] },
  ]);
  assert.deepEqual(unrelated.clicked, []);
  assert.equal(unrelated.setEnableCalled, true);
  assert.equal(unrelated.res.pluginLoaded, true);

  // Trust modal clicks trust button and skips mod-cancel / mod-warning
  const trusted = await runWithModals([
    {
      textContent: "Do you trust the author of this vault? Restricted mode is active.",
      _buttons: [
        mkBtn("Cancel", ["mod-cancel"]),
        mkBtn("Delete", ["mod-warning"]),
        mkBtn("Trust author and enable plugins", ["mod-cta"]),
      ],
    },
  ]);
  assert.deepEqual(trusted.clicked, ["Trust author and enable plugins"]);
  assert.equal(trusted.setEnableCalled, false);
});

test("BUG-02/23/40/69: stopObsidianDebug and launchObsidianDebug verify PID identity and break early on fatal errors", async () => {
  const root = mkdtempSync(join(tmpdir(), "sl-stop-launch-"));
  try {
    const profileDir = join(root, "obsidian-profile-9230");
    const stateFile = join(root, "isolated-instance-9230.json");
    const fakeExe = join(root, "Obsidian.exe");
    writeFileSync(fakeExe, "stub", "utf8");

    // Reused PID (not Obsidian) MUST NOT be killed or sent window.close()
    writeIsolatedState({ pid: 9991, port: 9230, profileDir }, stateFile);
    let killed = false;
    let connected = false;
    const stopReused = await stopObsidianDebug({
      port: 9230,
      stateFile,
      isAliveFn: () => true,
      getCmdLineFn: () => "notepad.exe notes.txt",
      connectFn: async () => { connected = true; throw new Error("should not connect"); },
      killFn: () => { killed = true; return true; },
    });
    assert.equal(stopReused.stopped, false);
    assert.equal(connected, false);
    assert.equal(killed, false);
    assert.equal(existsSync(stateFile), false);

    // Graceful close sends window.close() wrapped in vault guard and clears state once dead
    writeIsolatedState({ pid: 9993, port: 9230, profileDir }, stateFile);
    let gracefulAlive = true;
    let closeExpr = "";
    const stopGraceful = await stopObsidianDebug({
      port: 9230,
      stateFile,
      isAliveFn: () => gracefulAlive,
      getCmdLineFn: () => `"${fakeExe}" --user-data-dir="${profileDir}"`,
      connectFn: async () => ({
        client: {
          async evalJs(expr) {
            closeExpr = expr;
            gracefulAlive = false;
            return true;
          },
          close() {},
        },
      }),
      killFn: () => { throw new Error("should not force-kill after graceful close"); },
    });
    assert.equal(stopGraceful.stopped, true);
    assert.equal(stopGraceful.graceful, true);
    assert.match(closeExpr, /VAULT_GUARD_BLOCKED/);
    assert.match(closeExpr, /window\.close\(\)/);
    assert.equal(existsSync(stateFile), false);

    // Verified PID where kill fails stays alive -> stateFile MUST NOT be cleared
    writeIsolatedState({ pid: 9992, port: 9230, profileDir }, stateFile);
    const stopStillAlive = await stopObsidianDebug({
      port: 9230,
      stateFile,
      isAliveFn: () => true,
      getCmdLineFn: () => `"${fakeExe}" --user-data-dir="${profileDir}"`,
      connectFn: async () => { throw new Error("cdp offline"); },
      killFn: () => false,
    });
    assert.equal(stopStillAlive.stopped, false);
    assert.equal(existsSync(stateFile), true);
    rmSync(stateFile, { force: true });

    // launchObsidianDebug rejects occupied port with non-matching/Chrome target
    await assert.rejects(
      () =>
        launchObsidianDebug({
          port: 9230,
          profileDir,
          stateFile,
          obsidianExe: fakeExe,
          listTargetsFn: async () => [{ type: "page", url: "https://example.com", webSocketDebuggerUrl: "ws://c" }],
          connectFn: async () => { throw new Error("未找到 Obsidian 页面"); },
        }),
      (err) => err.code === "VAULT_GUARD_BLOCKED"
    );

    // launchObsidianDebug breaks immediately on VAULT_GUARD_BLOCKED (no 25s spin) and cleans up child
    let pollCount = 0;
    let childAlive = true;
    const t0 = Date.now();
    await assert.rejects(
      () =>
        launchObsidianDebug({
          port: 9230,
          waitMs: 25000,
          profileDir,
          stateFile,
          obsidianExe: fakeExe,
          listTargetsFn: async () => { throw new Error("port closed"); },
          spawnFn: () => ({ pid: 5555, on() {}, unref() {} }),
          captureHwndFn: () => null,
          isAliveFn: (p) => p === 5555 && childAlive,
          getCmdLineFn: () => `"${fakeExe}" --user-data-dir="${profileDir}"`,
          killFn: () => { childAlive = false; return true; },
          connectFn: async () => {
            pollCount += 1;
            const err = new Error("VAULT_GUARD_BLOCKED: wrong vault");
            err.code = "VAULT_GUARD_BLOCKED";
            throw err;
          },
        }),
      (err) => err.code === "VAULT_GUARD_BLOCKED"
    );
    assert.equal(pollCount, 1);
    assert.ok(Date.now() - t0 < 3000, "must abort immediately instead of spinning 25s");
    assert.equal(childAlive, false);
    assert.equal(existsSync(stateFile), false);

    // launchObsidianDebug throws when pluginLoaded === false
    let childAlive2 = true;
    await assert.rejects(
      () =>
        launchObsidianDebug({
          port: 9230,
          waitMs: 10000,
          profileDir,
          stateFile,
          obsidianExe: fakeExe,
          listTargetsFn: async () => { throw new Error("port closed"); },
          spawnFn: () => ({ pid: 5556, on() {}, unref() {} }),
          captureHwndFn: () => null,
          isAliveFn: (p) => p === 5556 && childAlive2,
          getCmdLineFn: () => `"${fakeExe}" --user-data-dir="${profileDir}"`,
          killFn: () => { childAlive2 = false; return true; },
          connectFn: async () => ({
            target: { url: "app://obsidian.md/index.html" },
            client: { async evalJs() { return true; }, close() {} },
          }),
          ensureTrustedFn: async () => ({ pluginLoaded: false, pluginVersion: null }),
        }),
      /未能加载成功/
    );
    assert.equal(childAlive2, false);

    // launchObsidianDebug propagates child spawn error immediately without 25s spin
    const tSpawn = Date.now();
    await assert.rejects(
      () =>
        launchObsidianDebug({
          port: 9230,
          waitMs: 25000,
          profileDir,
          stateFile,
          obsidianExe: fakeExe,
          listTargetsFn: async () => { throw new Error("port closed"); },
          captureHwndFn: () => null,
          spawnFn: () => ({
            pid: undefined,
            on(ev, cb) {
              if (ev === "error") setTimeout(() => cb(new Error("EACCES spawn failed")), 10);
            },
            unref() {},
          }),
        }),
      /EACCES spawn failed/
    );
    assert.ok(Date.now() - tSpawn < 2000, "spawn error must abort promptly");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("BUG-71/46: probeHealth compares sha256 (catching equal-size drift) and probeSettings requires patchEphemeralSettings", async () => {
  const root = mkdtempSync(join(tmpdir(), "sl-health-sha-"));
  try {
    const repoDir = join(root, "repo");
    const vaultDir = join(root, "vault");
    const pluginDir = join(vaultDir, ".obsidian", "plugins", "struct-latex");
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(pluginDir, { recursive: true });
    // Exact same byte length (10 bytes), different content!
    writeFileSync(join(repoDir, "main.js"), "build=0199", "utf8");
    writeFileSync(join(pluginDir, "main.js"), "build=0198", "utf8");

    const fakeWindow = {
      app: {
        vault: { adapter: { basePath: vaultDir }, getName: () => "TestObsidian" },
        plugins: { plugins: {}, enabledPlugins: new Set() },
        workspace: { activeLeaf: null, layoutReady: true, getActiveFile: () => null },
      },
    };
    const fakeDocument = { querySelectorAll: () => [], activeElement: null };
    const healthCdp = {
      async evalJs(expr) {
        return new Function("window", "document", `return (${expr});`)(fakeWindow, fakeDocument);
      },
    };
    const resDiff = await probeHealth(healthCdp, { rootDir: repoDir });
    assert.equal(resDiff.artifact.repoMain.size, resDiff.artifact.vaultMain.size);
    assert.notEqual(resDiff.artifact.repoMain.sha256, resDiff.artifact.vaultMain.sha256);
    assert.equal(resDiff.artifact.inSync, false);

    writeFileSync(join(pluginDir, "main.js"), "build=0199", "utf8");
    const resSame = await probeHealth(healthCdp, { rootDir: repoDir });
    assert.equal(resSame.artifact.inSync, true);

    // BUG-46: probeSettings without patchEphemeralSettings MUST throw instead of Object.assign fallback
    const legacyPlugin = { settings: { visualMathEnabled: true } };
    const settingsCdp = {
      async evalJs(expr) {
        return new Function("window", `return (${expr});`)({
          app: {
            vault: { adapter: { basePath: DEFAULT_VAULT_PATH } },
            plugins: { plugins: { "struct-latex": legacyPlugin } },
          },
        });
      },
    };
    await assert.rejects(
      () => probeSettings(settingsCdp, { patch: { visualMathEnabled: false } }),
      /patchEphemeralSettings/
    );
    assert.equal(legacyPlugin.settings.visualMathEnabled, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("BUG-24/45/68/91/95: resolveProfileSpec & runScenarioObject enforce cycles, plain objects, clear, restoreError, and shot metadata", async () => {
  const root = mkdtempSync(join(tmpdir(), "sl-scen-hardening-"));
  try {
    // Cycle detection (A -> B -> A)
    const fileA = join(root, "a.json");
    const fileB = join(root, "b.json");
    writeFileSync(fileA, "\uFEFF" + JSON.stringify("file:b.json"), "utf8");
    writeFileSync(fileB, JSON.stringify("file:a.json"), "utf8");
    assert.throws(() => resolveProfileSpec(`file:${fileA}`, { baseDir: root }), /循环引用/);

    // Array rejection for settings / settingsPatch / triggers
    assert.throws(() => resolveProfileSpec({ base: "official", settings: [] }), /普通对象/);
    assert.throws(() => resolveProfileSpec({ base: "official", settingsPatch: [] }), /普通对象/);
    assert.throws(() => resolveProfileSpec({ base: "official", triggers: [] }), /普通对象/);
    assert.throws(() => resolveProfileSpec("official-default", { settingsPatch: [] }), /普通对象/);

    // Confinement blocks reading outside allowedRootDir
    const confined = join(root, "confined");
    const outside = join(root, "outside");
    mkdirSync(confined, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const secretFile = join(outside, "secret.json");
    writeFileSync(secretFile, JSON.stringify({ base: "official" }), "utf8");
    assert.throws(
      () => resolveProfileSpec(`file:${secretFile}`, { baseDir: confined, allowedRootDir: confined }),
      /路径越界/
    );

    // Timeout during apply still clears in finally; vault-current explicitly calls clear;
    // read-only settings does not trigger clear; type:"shot" preserves shot metadata; restoreError sets ok:false
    const calls = [];
    let failApply = false;
    let failClear = false;
    const fakePlugin = {
      settings: { visualMathEnabled: true },
      applyEphemeralProfile(req) {
        calls.push(["apply", req]);
        if (failApply) throw new Error("apply timeout");
        return { active: true };
      },
      patchEphemeralSettings(patch) {
        calls.push(["patch", patch]);
      },
      clearEphemeralProfile() {
        calls.push(["clear"]);
        if (failClear) throw new Error("clear failed");
        return { active: false };
      },
    };
    const mkCdp = () => ({
      clearCapturedErrors() {},
      getCapturedErrors: () => [],
      async send(method) {
        if (method === "Page.captureScreenshot") return { data: Buffer.from("png").toString("base64") };
        return {};
      },
      async evalJs(expr) {
        return new Function("window", "document", `return (${expr});`)(
          {
            app: {
              vault: { adapter: { basePath: DEFAULT_VAULT_PATH } },
              plugins: { plugins: { "struct-latex": fakePlugin } },
              workspace: { iterateAllLeaves() {} },
            },
            innerWidth: 800,
            innerHeight: 600,
          },
          { querySelector: () => null, getElementById: () => null, head: { appendChild() {} } }
        );
      },
    });

    // 1. Timeout during apply still triggers clear in finally
    failApply = true;
    await assert.rejects(
      () => runScenarioObject(mkCdp(), { name: "t1", profile: "official-default", cleanup: false, steps: [] }),
      /apply timeout/
    );
    assert.deepEqual(calls.map((c) => c[0]), ["apply", "clear"]);

    // 2. Top-level vault-current explicitly calls clear; read-only settings does NOT set settingsTouched
    calls.length = 0;
    failApply = false;
    const resVaultCurrent = await runScenarioObject(mkCdp(), {
      name: "t2",
      profile: "vault-current",
      cleanup: false,
      steps: [
        { action: "settings" },
        { type: "shot", out: join(confined, "s.png") },
      ],
    }, { baseDir: confined, allowedRootDir: confined });
    assert.equal(resVaultCurrent.ok, true);
    assert.deepEqual(calls.map((c) => c[0]), ["clear"]);
    assert.ok(resVaultCurrent.results[1].shot?.path);

    // 3. Shot step outside allowedRootDir fails
    const resEscapeShot = await runScenarioObject(mkCdp(), {
      name: "t3",
      cleanup: false,
      steps: [{ action: "shot", out: join(outside, "leak.png") }],
    }, { baseDir: confined, allowedRootDir: confined });
    assert.equal(resEscapeShot.ok, false);
    assert.match(resEscapeShot.failure.error, /路径越界/);

    // 4. restoreError propagates and flips ok to false
    calls.length = 0;
    failClear = true;
    const resRestoreErr = await runScenarioObject(mkCdp(), {
      name: "t4",
      profile: "official-default",
      cleanup: false,
      steps: [{ action: "eval", expr: "1 + 1", expectEquals: 2 }],
    });
    assert.equal(resRestoreErr.ok, false);
    assert.match(resRestoreErr.restoreError, /clear failed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("BUG-92: runScenarioSuite isolates corrupt JSON scenarios and honors stopOnFail", async () => {
  const root = mkdtempSync(join(tmpdir(), "sl-suite-corrupt-"));
  try {
    writeFileSync(join(root, "01-bad.json"), "{ invalid json", "utf8");
    writeFileSync(
      join(root, "02-good.json"),
      JSON.stringify({ name: "good", cleanup: false, steps: [{ action: "eval", expr: "2 + 2", expectEquals: 4 }] }),
      "utf8"
    );
    const fakeCdp = {
      clearCapturedErrors() {},
      getCapturedErrors: () => [],
      async evalJs(expr) {
        return new Function("window", `return (${expr});`)({
          app: { vault: { adapter: { basePath: DEFAULT_VAULT_PATH } } },
        });
      },
    };
    const cont = await runScenarioSuite(fakeCdp, { dir: root, stopOnFail: false });
    assert.equal(cont.ok, false);
    assert.equal(cont.executedScenarios, 2);
    assert.equal(cont.failedScenarios, 1);
    assert.equal(cont.passedScenarios, 1);
    assert.equal(cont.scenarios[0].ok, false);
    assert.equal(cont.scenarios[1].ok, true);

    const stop = await runScenarioSuite(fakeCdp, { dir: root, stopOnFail: true });
    assert.equal(stop.executedScenarios, 1);
    assert.equal(stop.failedScenarios, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("BUG-23/68/90/94/44: CLI arg parsers, clean --all-tmp guard, pure-Node deployToVault, and bat files", () => {
  // BUG-90: strict finite numbers
  assert.equal(parseFiniteNumberArg("0", "--x"), 0);
  assert.equal(parseFiniteNumberArg("-12.5", "--y"), -12.5);
  for (const bad of ["", "   ", undefined, null, "NaN", "Infinity", "10px"]) {
    assert.throws(() => parseFiniteNumberArg(bad, "--x"), /有限数值/);
  }

  // BUG-90: strict settings --set parser
  assert.deepEqual(parseSettingsArgs([]), { patch: null });
  assert.deepEqual(parseSettingsArgs(["--get"]), { patch: null });
  assert.deepEqual(parseSettingsArgs(["--set", "a=1", "b=false", 'c=""']), { patch: { a: 1, b: false, c: "" } });
  assert.deepEqual(parseSettingsArgs(["--set", "a=1", "--set", "b=2"]), { patch: { a: 1, b: 2 } });
  for (const badArgs of [
    ["--set"],
    ["--set", "a="],
    ["--set", "=1"],
    ["--set", "noequals"],
    ["--set", "__proto__=1"],
    ["--unknown"],
    ["a=1"],
    ["--get", "--set", "a=1"],
  ]) {
    assert.throws(() => parseSettingsArgs(badArgs));
  }

  // BUG-23: clean --all-tmp refuses when an active isolated instance exists
  const root = mkdtempSync(join(tmpdir(), "sl-cli-deploy-"));
  try {
    writeIsolatedState({ pid: 3333, port: 9223, profileDir: join(root, "p") }, join(root, "isolated-instance-9223.json"));
    const active = listActiveIsolatedStates(root, { isTrackedFn: () => true });
    assert.equal(active.length, 1);
    assert.throws(() => assertCanCleanAllTmp(root, { listActiveFn: () => active }), /clean --all-tmp/);

    // BUG-68: resolveShotOutPath enforces confinedDir
    assert.throws(() => resolveShotOutPath(join(root, "leak.png"), { confinedDir: OBS_DEBUG_DIR }), /路径越界/);

    // BUG-94: pure-Node deployToVault handles paths containing `!` and spaces
    const fakeRepo = join(root, "repo");
    const bangVault = join(root, "Vault! With Spaces");
    mkdirSync(fakeRepo, { recursive: true });
    mkdirSync(join(bangVault, ".obsidian"), { recursive: true });
    writeFileSync(join(fakeRepo, "manifest.json"), '{"id":"struct-latex"}', "utf8");
    writeFileSync(join(fakeRepo, "main.js"), "console.log(1);", "utf8");
    writeFileSync(join(fakeRepo, "styles.css"), "body{}", "utf8");

    const dep = deployToVault(bangVault, { skipBuild: true, rootDir: fakeRepo });
    assert.equal(dep.deployed, true);
    assert.equal(readFileSync(join(bangVault, ".obsidian", "plugins", "struct-latex", "main.js"), "utf8"), "console.log(1);");

    // BUG-44: start_debug_obsidian.bat uses pure CRLF without BOM
    const startBatBuf = readFileSync(join(OBS_DEBUG_DIR, "start_debug_obsidian.bat"));
    assert.notEqual(startBatBuf[0] === 0xef && startBatBuf[1] === 0xbb && startBatBuf[2] === 0xbf, true);
    const startBatText = startBatBuf.toString("utf8");
    assert.ok(startBatText.includes("\r\n"));
    assert.equal(startBatText.replace(/\r\n/g, "").includes("\n"), false);

    // BUG-94: deploy_pc.bat has no enabledelayedexpansion and handles `!` in vault path on Windows
    const deployBatText = readFileSync(join(ROOT_DIR, "tools", "deploy_pc.bat"), "utf8");
    assert.doesNotMatch(deployBatText, /enabledelayedexpansion/i);
    assert.doesNotMatch(deployBatText, /![A-Za-z_][A-Za-z0-9_]*!/);
    if (process.platform === "win32" && existsSync(join(ROOT_DIR, "main.js"))) {
      const batVault = join(root, "Bat!Vault");
      mkdirSync(join(batVault, ".obsidian"), { recursive: true });
      const res = spawnSync(
        "cmd.exe",
        ["/c", join(ROOT_DIR, "tools", "deploy_pc.bat"), "--no-pause", "--skip-build", "--vault", batVault],
        { encoding: "utf8", windowsHide: true }
      );
      assert.equal(res.status, 0, `deploy_pc.bat failed: ${res.stdout} ${res.stderr}`);
      assert.equal(existsSync(join(batVault, ".obsidian", "plugins", "struct-latex", "main.js")), true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
