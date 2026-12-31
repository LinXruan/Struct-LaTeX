import { existsSync, readdirSync } from "fs";
import { basename, join } from "path";
import { LOCAL_SCENARIOS_DIR, SCENARIOS_DIR } from "./config.mjs";
import { runScenarioFile } from "./scenarios.mjs";

const PRIORITY_SCENARIOS = ["smoke.json"];

function readSortedJsonFiles(dir, prioritize = false) {
  if (!dir || !existsSync(dir)) return [];
  const entries = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort((a, b) => {
      if (prioritize) {
        const pa = PRIORITY_SCENARIOS.indexOf(a);
        const pb = PRIORITY_SCENARIOS.indexOf(b);
        if (pa !== -1 || pb !== -1) {
          if (pa === -1) return 1;
          if (pb === -1) return -1;
          return pa - pb;
        }
      }
      return a.localeCompare(b);
    });
  return entries.map((name) => join(dir, name));
}

/**
 * Discovers scenario JSON files inside `dir` (and optionally local private scenarios
 * under `localDir`), placing `PRIORITY_SCENARIOS` first followed by lexicographic order.
 */
export function listScenarioFiles(
  dir = SCENARIOS_DIR,
  { includeLocal = false, onlyLocal = false, localDir = LOCAL_SCENARIOS_DIR } = {}
) {
  if (onlyLocal) {
    return readSortedJsonFiles(localDir, false);
  }
  const official = readSortedJsonFiles(dir, true);
  if (!includeLocal) return official;
  return [...official, ...readSortedJsonFiles(localDir, false)];
}

/**
 * Runs discovered scenario JSON files sequentially over a single CDP session and
 * returns an aggregated pass/fail summary report.
 */
export async function runScenarioSuite(
  cdp,
  {
    dir = SCENARIOS_DIR,
    stopOnFail = false,
    includeLocal = false,
    onlyLocal = false,
    localDir = LOCAL_SCENARIOS_DIR,
  } = {}
) {
  const files = listScenarioFiles(dir, { includeLocal, onlyLocal, localDir });
  const startAt = Date.now();
  const scenarios = [];
  let passedScenarios = 0;
  let failedScenarios = 0;
  let totalSteps = 0;
  let passedSteps = 0;

  for (const file of files) {
    let res;
    try {
      res = await runScenarioFile(cdp, file);
    } catch (err) {
      res = {
        name: basename(file, ".json"),
        file,
        ok: false,
        durationMs: 0,
        focusEmulated: false,
        passedSteps: 0,
        totalSteps: 0,
        results: [],
        errors: [],
        failure: {
          index: -1,
          label: "load",
          error: err?.message || String(err),
          snapshot: null,
          failureShot: null,
        },
      };
    }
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
