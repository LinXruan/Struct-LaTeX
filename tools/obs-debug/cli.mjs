import { copyFileSync, existsSync, mkdirSync } from "fs";
import { spawnSync } from "child_process";
import { join, resolve } from "path";
import { fileURLToPath } from "url";
import {
  captureScreenshot,
  dispatchClick,
  dispatchDrag,
  dispatchIme,
  dispatchKeys,
  dispatchType,
  runObsidianCommand,
  setMobileMode,
} from "./actions.mjs";
import {
  connectObsidianCdp,
  launchObsidianDebug,
  listActiveIsolatedStates,
  stopObsidianDebug,
} from "./cdp.mjs";
import {
  DEFAULT_VAULT_PATH,
  PLUGIN_ID,
  ROOT_DIR,
  SHOT_DIR,
  cleanTransientArtifacts,
  parseContentMarkers,
  resolveRealPathInside,
} from "./config.mjs";
import {
  assertAllowedVault,
  probeCleanSandbox,
  probeEval,
  probeHealth,
  probeInspect,
  probeProfile,
  probeReloadPlugin,
  probeResolveRect,
  probeSetSandbox,
  probeSettings,
} from "./probes.mjs";
import { resolveProfileSpec, runScenarioFile } from "./scenarios.mjs";
import { runScenarioSuite } from "./suite.mjs";

const DEPLOY_FILES = ["manifest.json", "main.js", "styles.css"];
const FORBIDDEN_SETTING_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function printJson(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
}

function getFlagValue(args, name) {
  const idx = args.indexOf(name);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function hasFlag(args, name) {
  return args.includes(name);
}

export function parseCliArgs(args, { valueFlags = [], boolFlags = [] } = {}) {
  const valueSet = new Set(valueFlags);
  const boolSet = new Set(boolFlags);
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (valueSet.has(a)) {
      flags[a] = i + 1 < args.length ? args[i + 1] : undefined;
      i += 1;
      continue;
    }
    if (boolSet.has(a)) {
      flags[a] = true;
      continue;
    }
    positional.push(a);
  }
  return { flags, positional };
}

export function parseFiniteNumberArg(raw, label = "数值参数") {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw new Error(`${label} 必须是有限数值`);
    return raw;
  }
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error(`${label} 必须是有限数值 (actual=${JSON.stringify(raw)})`);
  }
  const num = Number(raw.trim());
  if (!Number.isFinite(num)) {
    throw new Error(`${label} 必须是有限数值 (actual=${JSON.stringify(raw)})`);
  }
  return num;
}

export function parseSettingsArgs(args) {
  const list = Array.isArray(args) ? args : [];
  if (list.length === 0 || (list.length === 1 && list[0] === "--get")) {
    return { patch: null };
  }
  const pairs = [];
  let inSet = false;
  let countSinceSet = 0;
  for (let i = 0; i < list.length; i += 1) {
    const tok = list[i];
    if (tok === "--set") {
      if (inSet && countSinceSet === 0) {
        throw new Error("--set 后缺少 key=jsonVal 参数");
      }
      inSet = true;
      countSinceSet = 0;
      continue;
    }
    if (tok === "--get") {
      throw new Error("settings 不能混用 --get 与其他参数");
    }
    if (!inSet || tok.startsWith("-")) {
      throw new Error(`未知或非法的 settings 参数: "${tok}"`);
    }
    pairs.push(tok);
    countSinceSet += 1;
  }
  if (inSet && countSinceSet === 0) {
    throw new Error("--set 后缺少 key=jsonVal 参数");
  }
  if (pairs.length === 0) {
    throw new Error("settings --set 至少需要一个 key=jsonVal 参数");
  }

  const patch = {};
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq === -1) throw new Error(`无效 --set 参数: "${pair}"（格式 key=jsonVal）`);
    const key = pair.slice(0, eq).trim();
    if (!key || FORBIDDEN_SETTING_KEYS.has(key)) {
      throw new Error(`无效 --set 参数键名: "${pair}"`);
    }
    const rawVal = pair.slice(eq + 1);
    if (rawVal.trim() === "") {
      throw new Error(`无效 --set 参数，值不能为空: "${pair}"`);
    }
    try {
      patch[key] = JSON.parse(rawVal);
    } catch {
      patch[key] = rawVal;
    }
  }
  return { patch };
}

export function resolveShotOutPath(
  rawOut,
  { confinedDir = process.env.OBS_DEBUG_CONFINED_DIR || null, cwd = process.cwd() } = {}
) {
  if (!rawOut) return null;
  const candidate = resolve(cwd, rawOut);
  if (confinedDir) {
    return resolveRealPathInside(candidate, confinedDir, { mustExist: false });
  }
  return candidate;
}

export function assertCanCleanAllTmp(
  tmpDir = SHOT_DIR,
  { listActiveFn = listActiveIsolatedStates } = {}
) {
  const active = listActiveFn(tmpDir);
  if (active.length > 0) {
    const desc = active.map((a) => `port=${a.state.port} pid=${a.state.pid}`).join(", ");
    throw new Error(`检测到运行中的隔离调试实例 (${desc})，请先执行 stop 后再运行 clean --all-tmp`);
  }
}

/**
 * Pure-Node build & deploy helper (no `cmd.exe` / batch shell interpolation,
 * safe for paths containing spaces, `!`, `&`, or Unicode characters).
 */
export function deployToVault(
  vaultPath = DEFAULT_VAULT_PATH,
  { skipBuild = false, rootDir = ROOT_DIR, spawnFn = spawnSync } = {}
) {
  if (!skipBuild) {
    const tscBin = join(rootDir, "node_modules", "typescript", "bin", "tsc");
    const esbuildScript = join(rootDir, "esbuild.config.mjs");
    const steps = [
      { label: "tsc", args: [tscBin, "--noEmit", "--skipLibCheck"] },
      { label: "esbuild", args: [esbuildScript, "production"] },
    ];
    for (const step of steps) {
      const res = spawnFn(process.execPath, step.args, {
        cwd: rootDir,
        shell: false,
        encoding: "utf8",
        windowsHide: true,
      });
      if (res.error || res.status !== 0) {
        const detail = (res.error?.message || res.stderr || res.stdout || "").trim();
        throw new Error(`构建步骤 ${step.label} 失败 (exit=${res.status}): ${detail}`);
      }
    }
  }

  for (const file of DEPLOY_FILES) {
    const src = join(rootDir, file);
    if (!existsSync(src)) {
      throw new Error(`缺少构建产物: ${src}`);
    }
  }

  const resolvedVault = resolve(vaultPath);
  if (!existsSync(join(resolvedVault, ".obsidian"))) {
    throw new Error(`目标目录不是有效的 Obsidian 仓库（缺少 .obsidian）: ${resolvedVault}`);
  }

  const pluginDir = join(resolvedVault, ".obsidian", "plugins", PLUGIN_ID);
  mkdirSync(pluginDir, { recursive: true });
  for (const file of DEPLOY_FILES) {
    copyFileSync(join(rootDir, file), join(pluginDir, file));
  }
  return { deployed: true, vaultPath: resolvedVault, pluginDir, files: [...DEPLOY_FILES] };
}

function decodeTextArg(flags, positionalFallback) {
  const b64 = flags["--b64"];
  if (b64 !== undefined) return Buffer.from(b64, "base64").toString("utf8");
  return positionalFallback ?? "";
}

async function withCdp(fn) {
  const { client } = await connectObsidianCdp({ captureRuntime: true });
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

function printHelp() {
  printJson({
    commands: [
      "health | status",
      "launch [--restart] [--shared]",
      "stop",
      "reload [--skip-build]",
      "profile [status | use <official-default|official-en|vault-current|filePath> | clear]",
      "sandbox set <content> [--b64 <base64>] [--mode live|source|reading] [--no-markers]",
      "sandbox clean",
      "inspect [--no-syntax]",
      "act keys <k1> [k2...]",
      "act type <text> [--b64 <base64>] [--key-by-key]",
      "act ime <composing> [--key <k>] [--commit <text>]",
      "act click [--selector <css> [--index <n>] | --x <n> --y <n>] [--double]",
      "act drag --from-x <n> --from-y <n> --to-x <n> --to-y <n> [--steps <n>]",
      "act cmd <commandId>",
      "shot [--out <path>] [--selector <css>] [--full] [--freeze-caret]",
      "settings [--get] [--set key=jsonVal ...]",
      "mobile <on|off>",
      "eval <expr> [--b64 <base64>]",
      "run <scenario.json> | run --all [--with-local | --only-local] [--stop-on-fail]",
      "clean [--all-tmp]",
    ],
  });
}

async function handleAct(args) {
  const sub = args[0];
  const rest = args.slice(1);
  return withCdp(async (cdp) => {
    if (sub === "keys") {
      return dispatchKeys(cdp, rest);
    }
    if (sub === "type") {
      const { flags, positional } = parseCliArgs(rest, { valueFlags: ["--b64"], boolFlags: ["--key-by-key"] });
      const text = decodeTextArg(flags, positional.join(" "));
      return dispatchType(cdp, text, { keyByKey: Boolean(flags["--key-by-key"]) });
    }
    if (sub === "ime") {
      const { flags, positional } = parseCliArgs(rest, { valueFlags: ["--key", "--commit"] });
      return dispatchIme(cdp, {
        composing: positional[0] || "",
        key: flags["--key"] ?? null,
        commit: flags["--commit"] ?? null,
      });
    }
    if (sub === "click") {
      const selector = getFlagValue(rest, "--selector");
      let x;
      let y;
      if (selector) {
        const indexRaw = getFlagValue(rest, "--index");
        const index = indexRaw !== undefined ? parseFiniteNumberArg(indexRaw, "--index") : 0;
        const rect = await probeResolveRect(cdp, { selector, index });
        if (!rect) throw new Error(`未找到匹配选择器元素: ${selector}`);
        x = rect.cx;
        y = rect.cy;
      } else {
        const xRaw = getFlagValue(rest, "--x");
        const yRaw = getFlagValue(rest, "--y");
        if (xRaw === undefined || yRaw === undefined) {
          throw new Error("act click 需要 --selector 或同时指定 --x 与 --y");
        }
        x = parseFiniteNumberArg(xRaw, "--x");
        y = parseFiniteNumberArg(yRaw, "--y");
      }
      return dispatchClick(cdp, { x, y, clickCount: hasFlag(rest, "--double") ? 2 : 1 });
    }
    if (sub === "drag") {
      const fromX = parseFiniteNumberArg(getFlagValue(rest, "--from-x"), "--from-x");
      const fromY = parseFiniteNumberArg(getFlagValue(rest, "--from-y"), "--from-y");
      const toX = parseFiniteNumberArg(getFlagValue(rest, "--to-x"), "--to-x");
      const toY = parseFiniteNumberArg(getFlagValue(rest, "--to-y"), "--to-y");
      const stepsRaw = getFlagValue(rest, "--steps");
      const steps = stepsRaw !== undefined ? parseFiniteNumberArg(stepsRaw, "--steps") : 8;
      return dispatchDrag(cdp, { fromX, fromY, toX, toY, steps });
    }
    if (sub === "cmd") {
      if (!rest[0]) throw new Error("act cmd 需要 <commandId>");
      return runObsidianCommand(cdp, rest[0]);
    }
    throw new Error(`未知 act 子命令: "${sub || ""}"`);
  });
}

async function handleSettings(args) {
  const { patch } = parseSettingsArgs(args);
  return withCdp((cdp) => (patch ? probeSettings(cdp, { patch }) : probeSettings(cdp)));
}

async function handleProfile(args) {
  const sub = args[0] || "status";
  if (sub === "status") {
    return withCdp((cdp) => probeProfile(cdp));
  }
  if (sub === "clear" || sub === "reset") {
    return withCdp((cdp) => probeProfile(cdp, { clear: true }));
  }
  if (sub === "use") {
    const spec = args[1];
    if (!spec) throw new Error("profile use 需要指定配置名或文件路径（如 official-default）");
    const profile = resolveProfileSpec(spec, {
      baseDir: process.cwd(),
      allowedRootDir: process.env.OBS_DEBUG_CONFINED_DIR || null,
    });
    return withCdp((cdp) =>
      profile ? probeProfile(cdp, { profile }) : probeProfile(cdp, { clear: true })
    );
  }
  throw new Error(`未知 profile 子命令: "${sub}"（可用 status | use <spec> | clear）`);
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || "help";
  const rest = argv.slice(1);

  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }

  let result;
  if (cmd === "launch") {
    result = await launchObsidianDebug({
      restart: hasFlag(rest, "--restart"),
      shared: hasFlag(rest, "--shared"),
    });
  } else if (cmd === "stop") {
    result = await stopObsidianDebug();
  } else if (cmd === "health" || cmd === "status") {
    result = await withCdp((cdp) => probeHealth(cdp));
  } else if (cmd === "reload") {
    deployToVault(DEFAULT_VAULT_PATH, { skipBuild: hasFlag(rest, "--skip-build") });
    result = await withCdp((cdp) => probeReloadPlugin(cdp));
  } else if (cmd === "profile") {
    result = await handleProfile(rest);
  } else if (cmd === "sandbox") {
    const sub = rest[0];
    const subArgs = rest.slice(1);
    if (sub === "set") {
      const { flags, positional } = parseCliArgs(subArgs, {
        valueFlags: ["--b64", "--mode"],
        boolFlags: ["--no-markers"],
      });
      const raw = decodeTextArg(flags, positional.join(" "));
      const parsed = parseContentMarkers(raw, { markers: !flags["--no-markers"] });
      const mode = flags["--mode"] || "live";
      result = await withCdp((cdp) =>
        probeSetSandbox(cdp, { text: parsed.text, anchor: parsed.anchor, head: parsed.head, mode })
      );
    } else if (sub === "clean") {
      result = await withCdp((cdp) => probeCleanSandbox(cdp));
    } else {
      throw new Error(`未知 sandbox 子命令: "${sub || ""}"（可用 set | clean）`);
    }
  } else if (cmd === "inspect") {
    result = await withCdp((cdp) => probeInspect(cdp, { includeSyntax: !hasFlag(rest, "--no-syntax") }));
  } else if (cmd === "act") {
    result = await handleAct(rest);
  } else if (cmd === "shot") {
    const outPath = resolveShotOutPath(getFlagValue(rest, "--out") || null);
    result = await withCdp((cdp) =>
      captureScreenshot(cdp, {
        outPath,
        selector: getFlagValue(rest, "--selector") || null,
        full: hasFlag(rest, "--full"),
        freezeCaret: hasFlag(rest, "--freeze-caret"),
      })
    );
  } else if (cmd === "settings") {
    result = await handleSettings(rest);
  } else if (cmd === "mobile") {
    const val = (rest[0] || "").toLowerCase();
    if (val !== "on" && val !== "off") throw new Error("mobile 参数必须是 on 或 off");
    result = await withCdp((cdp) => setMobileMode(cdp, val === "on"));
  } else if (cmd === "eval") {
    const { flags, positional } = parseCliArgs(rest, { valueFlags: ["--b64"] });
    const expr = decodeTextArg(flags, positional.join(" "));
    result = await withCdp((cdp) => probeEval(cdp, expr));
  } else if (cmd === "run") {
    if (hasFlag(rest, "--all")) {
      const stopOnFail = hasFlag(rest, "--stop-on-fail");
      const includeLocal = hasFlag(rest, "--with-local");
      const onlyLocal = hasFlag(rest, "--only-local");
      result = await withCdp(async (cdp) => {
        await assertAllowedVault(cdp);
        return runScenarioSuite(cdp, { stopOnFail, includeLocal, onlyLocal });
      });
    } else {
      if (!rest[0]) throw new Error("run 需要 <scenario.json> 路径或 --all");
      result = await withCdp(async (cdp) => {
        await assertAllowedVault(cdp);
        return runScenarioFile(cdp, rest[0]);
      });
    }
    if (!result.ok) process.exitCode = 1;
  } else if (cmd === "clean") {
    const includeProfile = hasFlag(rest, "--all-tmp");
    if (includeProfile) {
      assertCanCleanAllTmp(SHOT_DIR);
    }
    const sandbox = await withCdp((cdp) => probeCleanSandbox(cdp));
    const cleaned = cleanTransientArtifacts(SHOT_DIR, { includeProfile });
    result = { ok: true, sandbox, ...cleaned };
  } else {
    throw new Error(`未知命令: "${cmd}"（运行 help 查看可用命令）`);
  }

  printJson(result);
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    printJson({ ok: false, error: err?.message || String(err) });
    process.exit(1);
  });
}
