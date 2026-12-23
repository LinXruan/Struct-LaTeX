import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { evaluateLintResult } from "./bridge.mjs";
import { parseArgs, STALE_LOCK_MS } from "./call.mjs";
import { acquireLockFile, releaseLockFile, tryClearStaleLock } from "./lock.mjs";
import { runTests } from "../../scripts/run-tests.mjs";

const FAKE_ROOT = "C:\\Repo\\Struct-LaTeX";

function makeBaselineReport(rootPrefix = FAKE_ROOT) {
  return [
    {
      filePath: `${rootPrefix}\\src\\input\\validation.ts`,
      messages: [
        { severity: 2, ruleId: "@typescript-eslint/no-implied-eval", line: 18, column: 10, message: "implied eval" },
        { severity: 2, ruleId: "obsidianmd/rule-custom-message", line: 18, column: 10, message: "custom msg" },
      ],
    },
    {
      filePath: `${rootPrefix}\\src\\settings\\settingTab.ts`,
      messages: [
        {
          severity: 1,
          ruleId: "obsidianmd/settings-tab/prefer-setting-definitions",
          line: 48,
          column: 5,
          message: "prefer setting definitions",
        },
      ],
    },
  ];
}

test("evaluateLintResult passes exact baseline regardless of Windows drive letter case", () => {
  const report = makeBaselineReport("c:\\repo\\struct-latex");
  const res = evaluateLintResult({ exitCode: 1, timedOut: false, durationMs: 120, output: JSON.stringify(report) }, FAKE_ROOT);
  assert.equal(res.ok, true);
  assert.equal(res.exitCode, 0);
  assert.match(res.summary, /baseline 2E\/1W, \+0/);
});

test("evaluateLintResult fails on parse/syntax error without ruleId even if total <= 3", () => {
  const report = [
    {
      filePath: `${FAKE_ROOT}\\src\\main.ts`,
      messages: [{ severity: 2, ruleId: null, line: 1, column: 1, message: "Parsing error: Unexpected token" }],
    },
  ];
  const res = evaluateLintResult({ exitCode: 1, timedOut: false, durationMs: 80, output: JSON.stringify(report) }, FAKE_ROOT);
  assert.equal(res.ok, false);
  assert.equal(res.unexpectedDiagnostics.length, 1);
  assert.match(res.unexpectedDiagnostics[0], /<parse>/);
});

test("evaluateLintResult fails when a baseline rule count increases even if another baseline diagnostic is removed", () => {
  const report = [
    {
      filePath: `${FAKE_ROOT}\\src\\input\\validation.ts`,
      messages: [
        { severity: 2, ruleId: "@typescript-eslint/no-implied-eval", line: 18, column: 10, message: "eval 1" },
        { severity: 2, ruleId: "@typescript-eslint/no-implied-eval", line: 42, column: 10, message: "eval 2" },
        { severity: 2, ruleId: "obsidianmd/rule-custom-message", line: 18, column: 10, message: "custom msg" },
      ],
    },
  ];
  const res = evaluateLintResult({ exitCode: 1, timedOut: false, durationMs: 90, output: JSON.stringify(report) }, FAKE_ROOT);
  assert.equal(res.ok, false);
  assert.equal(res.unexpectedDiagnostics.length, 1);
  assert.match(res.unexpectedDiagnostics[0], /no-implied-eval/);
});

test("evaluateLintResult fails on new warning even when eslint exits with code 0", () => {
  const report = [
    {
      filePath: `${FAKE_ROOT}\\src\\main.ts`,
      messages: [{ severity: 1, ruleId: "no-console", line: 10, column: 1, message: "Unexpected console" }],
    },
  ];
  const res = evaluateLintResult({ exitCode: 0, timedOut: false, durationMs: 70, output: JSON.stringify(report) }, FAKE_ROOT);
  assert.equal(res.ok, false);
  assert.equal(res.unexpectedDiagnostics.length, 1);
});

test("acquireLockFile never preempts an alive PID even after >180s, and clears dead PID locks", () => {
  const dir = mkdtempSync(join(tmpdir(), "sl-lock-test-"));
  const lockPath = join(dir, "test.lock");
  try {
    assert.ok(STALE_LOCK_MS >= 300_000, "STALE_LOCK_MS must be >= max request timeout (300s)");

    // Simulate an old lock (> 200s old) owned by an ALIVE pid
    writeFileSync(lockPath, JSON.stringify({ pid: 999991, id: "req-a" }) + "\n", "utf8");
    const oldTime = new Date(Date.now() - 400_000);
    utimesSync(lockPath, oldTime, oldTime);

    const aliveRes = acquireLockFile(lockPath, { id: "req-b" }, { maxStaleMs: 180_000, isAliveFn: () => true });
    assert.equal(aliveRes.acquired, false);
    assert.equal(aliveRes.owner?.pid, 999991);

    // Same lock with DEAD pid is cleared and acquired atomically
    const deadRes = acquireLockFile(lockPath, { id: "req-b" }, { maxStaleMs: 180_000, isAliveFn: () => false });
    assert.equal(deadRes.acquired, true);
    releaseLockFile(lockPath);

    // Corrupted lock without PID is kept until maxStaleMs expires, then cleared
    writeFileSync(lockPath, "{corrupt", "utf8");
    assert.equal(tryClearStaleLock(lockPath, 60_000), false);
    utimesSync(lockPath, oldTime, oldTime);
    assert.equal(tryClearStaleLock(lockPath, 60_000), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseArgs applies declarative action schemas without blind coercion", () => {
  const commitFiles = parseArgs(["git_commit", "files=a.ts,b.ts", "message=1234"]);
  assert.deepEqual(commitFiles.params.files, ["a.ts", "b.ts"]);
  assert.strictEqual(commitFiles.params.message, "1234");

  const evalBoolStr = parseArgs(["obs_eval", "expr=true"]);
  assert.strictEqual(evalBoolStr.params.expr, "true");

  const verifyArgs = parseArgs(["verify", "deploy=true", "skip=lint,build", "120"]);
  assert.strictEqual(verifyArgs.params.deploy, true);
  assert.deepEqual(verifyArgs.params.skip, ["lint", "build"]);
  assert.strictEqual(verifyArgs.timeout_sec, 120);

  const histArgs = parseArgs(["history", "limit=5"]);
  assert.strictEqual(histArgs.params.limit, 5);
});

test("runTests rejects empty test entries explicitly instead of running argless node --test", async () => {
  await assert.rejects(() => runTests({ entries: [] }), /No test files found/);
});
