import { spawnSync } from "child_process";
import { resolve } from "path";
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
import { connectObsidianCdp, launchObsidianDebug, stopObsidianDebug } from "./cdp.mjs";
import {
  DEFAULT_VAULT_PATH,
  DEPLOY_PC_BAT,
  SHOT_DIR,
  cleanTransientArtifacts,
  parseContentMarkers,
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

function decodeTextArg(flags, positionalFallback) {
  const b64 = flags["--b64"];
  if (b64 !== undefined) return Buffer.from(b64, "base64").toString("utf8");
  return positionalFallback ?? "";
}

function runDeploy(skipBuild) {
  const batArgs = ["/c", DEPLOY_PC_BAT, "--no-pause", "--vault", DEFAULT_VAULT_PATH];
  if (skipBuild) batArgs.push("--skip-build");
  const res = spawnSync("cmd.exe", batArgs, { encoding: "utf8", windowsHide: true });
  if (res.status !== 0) {
    throw new Error(`deploy_pc.bat 失败 (exit=${res.status}): ${(res.stderr || res.stdout || "").trim()}`);
  }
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
      let x = getFlagValue(rest, "--x");
      let y = getFlagValue(rest, "--y");
      if (selector) {
        const rect = await probeResolveRect(cdp, {
          selector,
          index: Number(getFlagValue(rest, "--index") || 0),
        });
        if (!rect) throw new Error(`未找到匹配选择器元素: ${selector}`);
        x = rect.cx;
        y = rect.cy;
      }
      if (x === undefined || y === undefined) {
        throw new Error("act click 需要 --selector 或同时指定 --x 与 --y");
      }
      return dispatchClick(cdp, { x: Number(x), y: Number(y), clickCount: hasFlag(rest, "--double") ? 2 : 1 });
    }
    if (sub === "drag") {
      const fromX = Number(getFlagValue(rest, "--from-x"));
      const fromY = Number(getFlagValue(rest, "--from-y"));
      const toX = Number(getFlagValue(rest, "--to-x"));
      const toY = Number(getFlagValue(rest, "--to-y"));
      const steps = Number(getFlagValue(rest, "--steps") || 8);
      if ([fromX, fromY, toX, toY].some((n) => Number.isNaN(n))) {
        throw new Error("act drag 需要 --from-x --from-y --to-x --to-y 数值参数");
      }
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
  return withCdp(async (cdp) => {
    const pairs = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--set" && args[i + 1]) {
        pairs.push(args[i + 1]);
        i += 1;
      }
    }
    if (pairs.length === 0) {
      return probeSettings(cdp);
    }
    const patch = {};
    for (const pair of pairs) {
      const eq = pair.indexOf("=");
      if (eq === -1) throw new Error(`无效 --set 参数: "${pair}"（格式 key=jsonVal）`);
      const k = pair.slice(0, eq).trim();
      const rawVal = pair.slice(eq + 1);
      try {
        patch[k] = JSON.parse(rawVal);
      } catch {
        patch[k] = rawVal;
      }
    }
    return probeSettings(cdp, { patch });
  });
}

async function handleProfile(args) {
  const sub = args[0] || "status";
  return withCdp(async (cdp) => {
    if (sub === "status") {
      return probeProfile(cdp);
    }
    if (sub === "clear" || sub === "reset") {
      return probeProfile(cdp, { clear: true });
    }
    if (sub === "use") {
      const spec = args[1];
      if (!spec) throw new Error("profile use 需要指定配置名或文件路径（如 official-default）");
      const profile = resolveProfileSpec(spec);
      if (!profile) {
        return probeProfile(cdp, { clear: true });
      }
      return probeProfile(cdp, { profile });
    }
    throw new Error(`未知 profile 子命令: "${sub}"（可用 status | use <spec> | clear）`);
  });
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
    runDeploy(hasFlag(rest, "--skip-build"));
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
    result = await withCdp((cdp) =>
      captureScreenshot(cdp, {
        outPath: getFlagValue(rest, "--out") || null,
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
    const sandbox = await withCdp((cdp) => probeCleanSandbox(cdp));
    const cleaned = cleanTransientArtifacts(SHOT_DIR, { includeProfile: hasFlag(rest, "--all-tmp") });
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
