import { readdirSync } from "fs";
import { join } from "path";
import { SCENARIOS_DIR } from "./config.mjs";
import { runScenarioFile } from "./scenarios.mjs";

const PRIORITY_SCENARIOS = ["smoke.json"];

/**
 * Discovers scenario JSON files inside `dir`, placing `PRIORITY_SCENARIOS` first
 * followed by remaining files in deterministic lexicographic order.
 */
export function listScenarioFiles(dir = SCENARIOS_DIR) {
  const entries = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort((a, b) => {
      const pa = PRIORITY_SCENARIOS.indexOf(a);
      const pb = PRIORITY_SCENARIOS.indexOf(b);
      if (pa !== -1 || pb !== -1) {
        if (pa === -1) return 1;
        if (pb === -1) return -1;
        return pa - pb;
      }
      return a.localeCompare(b);
    });
  return entries.map((name) => join(dir, name));
}

/**
 * Runs all scenario JSON files in `dir` sequentially over a single CDP session and
 * returns an aggregated pass/fail summary report.
 */
export async function runScenarioSuite(
  cdp,
  { dir = SCENARIOS_DIR, stopOnFail = false } = {}
) {
  const files = listScenarioFiles(dir);
  const startAt = Date.now();
  const scenarios = [];
  let passedScenarios = 0;
  let failedScenarios = 0;
  let totalSteps = 0;
  let passedSteps = 0;

  for (const file of files) {
    const res = await runScenarioFile(cdp, file);
    scenarios.push(res);
    totalSteps += res.totalSteps;
    passedSteps += res.passedSteps;
    if (res.ok) {
      passedScenarios += 1;
    } else {
      failedScenarios += 1;
      if (stopOnFail) break;
    }
  }

  return {
    ok: failedScenarios === 0 && files.length > 0,
    totalScenarios: files.length,
    executedScenarios: scenarios.length,
    passedScenarios,
    failedScenarios,
    totalSteps,
    passedSteps,
    durationMs: Date.now() - startAt,
    scenarios,
  };
}
