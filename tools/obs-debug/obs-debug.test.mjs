import test from "node:test";
import assert from "node:assert/strict";
import { basename, join } from "node:path";
import {
  DEFAULT_VAULT_PATH,
  formatMarkedText,
  isAllowedVaultPath,
  normalizeVaultPath,
  parseContentMarkers,
} from "./config.mjs";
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
  probeFreezeCaret,
  probeResolveRect,
} from "./probes.mjs";
import { evaluateAssertion } from "./scenarios.mjs";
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
