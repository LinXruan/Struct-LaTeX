import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildObsDebugArgs, evaluateLintResult } from "./bridge.mjs";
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

test("BUG-68: buildObsDebugArgs enforces realpath confinement on obs_shot, obs_run, and per-subcommand obs_cmd", () => {
  const root = mkdtempSync(join(tmpdir(), "sl-bridge-confine-"));
  try {
    const fakeRepo = join(root, "repo");
    const fakeObsDir = join(fakeRepo, "tools", "obs-debug");
    const outsideDir = join(root, "outside");
    mkdirSync(join(fakeObsDir, "scenarios"), { recursive: true });
    mkdirSync(join(fakeObsDir, ".tmp"), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const validScenario = join(fakeObsDir, "scenarios", "smoke.json");
    const validProfile = join(fakeObsDir, "scenarios", "custom-profile.json");
    const outsideFile = join(outsideDir, "secret.json");
    writeFileSync(validScenario, "{}", "utf8");
    writeFileSync(validProfile, '{"base":"official"}', "utf8");
    writeFileSync(outsideFile, '{"secret":true}', "utf8");

    const dirEscape = join(fakeObsDir, "escape-dir");
    symlinkSync(outsideDir, dirEscape, process.platform === "win32" ? "junction" : "dir");
    const opts = { obsDebugDir: fakeObsDir, rootDir: fakeRepo };

    // obs_shot confinement
    const shotOk = buildObsDebugArgs("obs_shot", { out: "tools/obs-debug/.tmp/ok.png" }, opts);
    assert.ok(Array.isArray(shotOk.args) && shotOk.args.includes("--out"));
    assert.ok(buildObsDebugArgs("obs_shot", { out: "README.md" }, opts).error);
    assert.ok(buildObsDebugArgs("obs_shot", { out: "tools/obs-debug/escape-dir/leak.png" }, opts).error);

    // obs_run confinement
    const runOk = buildObsDebugArgs("obs_run", { file: "tools/obs-debug/scenarios/smoke.json" }, opts);
    assert.equal(runOk.args[0], "run");
    assert.ok(buildObsDebugArgs("obs_run", { file: outsideFile }, opts).error);
    assert.ok(buildObsDebugArgs("obs_run", { file: "tools/obs-debug/escape-dir/secret.json" }, opts).error);

    // obs_cmd clean: reject --all-tmp, allow bare clean
    assert.deepEqual(buildObsDebugArgs("obs_cmd", { args: ["clean"] }, opts).args, ["clean"]);
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["clean", "--all-tmp"] }, opts).error);

    // obs_cmd shot: confine --out
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["shot", "--out", join(outsideDir, "leak.png")] }, opts).error);
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["shot", "--out", "tools/obs-debug/escape-dir/leak.png"] }, opts).error);
    const cmdShotOk = buildObsDebugArgs("obs_cmd", { args: ["shot", "--out", "tools/obs-debug/.tmp/cmd.png", "--full"] }, opts);
    assert.equal(cmdShotOk.args[0], "shot");
    assert.ok(cmdShotOk.args.includes("--full"));

    // obs_cmd profile use: allow aliases & confined files, reject outside & symlink escapes
    assert.deepEqual(
      buildObsDebugArgs("obs_cmd", { args: ["profile", "use", "official-default"] }, opts).args,
      ["profile", "use", "official-default"]
    );
    const cmdProfOk = buildObsDebugArgs("obs_cmd", { args: ["profile", "use", "scenarios/custom-profile.json"] }, opts);
    assert.equal(cmdProfOk.args[0], "profile");
    assert.equal(cmdProfOk.args[1], "use");
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["profile", "use", outsideFile] }, opts).error);
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["profile", "use", "file:tools/obs-debug/escape-dir/secret.json"] }, opts).error);

    // obs_cmd run: confine single file, validate --all flags
    assert.deepEqual(
      buildObsDebugArgs("obs_cmd", { args: ["run", "--all", "--with-local"] }, opts).args,
      ["run", "--all", "--with-local"]
    );
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["run", outsideFile] }, opts).error);
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["run", "--all", "--evil"] }, opts).error);

    // obs_cmd strict flag checks for other subcommands
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["launch", "--evil"] }, opts).error);
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["stop", "--force"] }, opts).error);
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["mobile", "invalid"] }, opts).error);
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["settings", "--set", "a="] }, opts).error);
    assert.ok(buildObsDebugArgs("obs_cmd", { args: ["act", "click", "--x", "NaN", "--y", "1"] }, opts).error);
    assert.deepEqual(
      buildObsDebugArgs("obs_cmd", { args: ["act", "click", "--x", "10", "--y", "20", "--double"] }, opts).args,
      ["act", "click", "--x", "10", "--y", "20", "--double"]
    );

    // Verify bridge.mjs passes OBS_DEBUG_CONFINED_DIR for all OBS_DEBUG_CLI spawns
    const bridgeSrc = readFileSync(new URL("./bridge.mjs", import.meta.url), "utf8");
    const spawnMatches = bridgeSrc.match(/runProcess\(process\.execPath,\s*\[OBS_DEBUG_CLI/g) || [];
    const envMatches = bridgeSrc.match(/OBS_DEBUG_CONFINED_DIR:\s*OBS_DEBUG_DIR/g) || [];
    assert.equal(spawnMatches.length, 2);
    assert.equal(envMatches.length, spawnMatches.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
