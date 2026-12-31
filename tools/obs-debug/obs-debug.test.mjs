import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  DEFAULT_VAULT_PATH,
  cleanTransientArtifacts,
  formatMarkedText,
  isAllowedVaultPath,
  normalizeVaultPath,
  parseContentMarkers,
} from "./config.mjs";
import { listObsidianPageTargets, prepareIsolatedProfileDir } from "./cdp.mjs";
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
  probeInspect,
  probeProfile,
  probeResolveRect,
  probeSetSandbox,
} from "./probes.mjs";
import { parseCliArgs } from "./cli.mjs";
import { evaluateAssertion, resolveProfileSpec, runScenarioObject } from "./scenarios.mjs";
import { listScenarioFiles } from "./suite.mjs";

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
