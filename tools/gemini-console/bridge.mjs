import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
} from "fs";
import { dirname, isAbsolute, join, relative, resolve } from "path";
import { spawn, spawnSync } from "child_process";
import readline from "readline";
import { fileURLToPath } from "url";
import { acquireLockFile, DEFAULT_MAX_STALE_MS, releaseLockFile } from "./lock.mjs";
import { resolveRealPathInside } from "../obs-debug/config.mjs";

const BRIDGE_VERSION = "2.9";
export const LINT_BASELINE_COUNTS = new Map([
  ["src/input/validation.ts|error|@typescript-eslint/no-implied-eval", 1],
  ["src/input/validation.ts|error|obsidianmd/rule-custom-message", 1],
  ["src/settings/settingtab.ts|warning|obsidianmd/settings-tab/prefer-setting-definitions", 1],
]);
const RESTART_EXIT_CODE = 75;
const BRIDGE_PATH = fileURLToPath(import.meta.url);
const CONSOLE_DIR = dirname(BRIDGE_PATH);
const ROOT_DIR = resolve(CONSOLE_DIR, "..", "..");
const OBS_DEBUG_DIR = join(ROOT_DIR, "tools", "obs-debug");
const OBS_DEBUG_CLI = join(OBS_DEBUG_DIR, "cli.mjs");
const OBS_DEBUG_ALLOWED_SUBCOMMANDS = new Set([
  "health",
  "status",
  "launch",
  "stop",
  "reload",
  "profile",
  "sandbox",
  "inspect",
  "act",
  "shot",
  "settings",
  "mobile",
  "eval",
  "run",
  "clean",
  "help",
]);
const OBS_ACTIONS = new Set([
  "obs_status",
  "obs_launch",
  "obs_reload",
  "obs_inspect",
  "obs_shot",
  "obs_eval",
  "obs_run",
  "obs_cmd",
  "obs_clean",
]);
const REQUEST_PATH = join(CONSOLE_DIR, "request.json");
const STATUS_PATH = join(CONSOLE_DIR, "status.json");
const RESPONSE_PATH = join(CONSOLE_DIR, "response.md");
const FULL_LOG_PATH = join(CONSOLE_DIR, "last_full.log");
const STATE_PATH = join(CONSOLE_DIR, "state.json");
const LOCK_PATH = join(CONSOLE_DIR, "bridge.lock");
const HISTORY_PATH = join(CONSOLE_DIR, "history.jsonl");

const DEBOUNCE_MS = 40;
const POLL_INTERVAL_MS = 400;
const INVALID_JSON_GRACE_MS = 500;
const APPROVAL_TIMEOUT_SEC = 120;
const MAX_LINES = 80;
const HEAD_LINES = 15;
const TAIL_LINES = 65;
const MAX_CHARS = 5000;
const MAX_CAPTURE_CHARS = 2 * 1024 * 1024; // 2 MB in-memory cap
const CAPTURE_HEAD_CHARS = 512 * 1024;
const CAPTURE_TAIL_CHARS = 1024 * 1024;
const DEFAULT_TIMEOUT_SEC = 90;
const MAX_TIMEOUT_SEC = 300;
const MAX_HISTORY_LINES = 500;

const SILENT_ON_SUCCESS_ACTIONS = new Set([
  "ping",
  "restart",
  "typecheck",
  "test",
  "lint",
  "build",
  "verify",
  "deploy_pc",
  "obs_reload",
  "obs_clean",
]);
const BATCH_FORBIDDEN_ACTIONS = new Set(["batch", "restart", "custom", "verify"]);

const DANGEROUS_PS_PATTERNS = [
  /\b(format-volume|clear-disk|initialize-disk|diskpart|bcdedit)\b/i,
  /\bformat\s+[a-z]:/i,
  /\breg\s+delete\b/i,
  /\bgit\s+push\b[^\n]*(\s--force\b|\s-f\b|\s--force-with-lease\b)/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\b[^\n]*(\s-[a-z]*f[a-z]*\b|\s--force\b)/i,
  /\b(shutdown|restart-computer|stop-computer)\b/i,
  /\b(remove-item|del|erase|rd|rmdir|rm|ri)\b[^\n]*([a-z]:\\($|\s|windows\b|program\s*files\b|users\\[^\\\s]+($|\s)))/i,
  /\b(remove-item|rm|ri)\b[^\n]*(-recurse|-r|-rf)\b[^\n]*(\s\.(\s|$|\\)|\*)/i,
];

function detectPowerShellExe() {
  try {
    const res = spawnSync("where", ["pwsh"], { encoding: "utf8", windowsHide: true });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first) return { exe: first, isPwsh7: true };
    }
  } catch {
    // Fallback to Windows PowerShell 5.1
  }
  return { exe: "powershell.exe", isPwsh7: false };
}

const PS_INFO = detectPowerShellExe();
const PS_EXE = PS_INFO.exe;

let isRunning = false;
let pendingRecheck = false;
let debounceTimer = null;
let lastHandledId = loadLastHandledId();
let lastInvalidRequestKey = "";

function nowIso() {
  return new Date().toISOString();
}

function setConsoleTitle(title) {
  if (process.stdout.isTTY) {
    process.stdout.write(`\x1b]0;${title}\x07`);
  }
}

function atomicWrite(filePath, content) {
  const tmpPath = `${filePath}.tmp`;
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, filePath);
  } catch {
    writeFileSync(filePath, content, "utf8");
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
  }
}

function acquireInstanceLock() {
  const res = acquireLockFile(
    LOCK_PATH,
    { version: BRIDGE_VERSION, startedAt: nowIso() },
    { maxStaleMs: DEFAULT_MAX_STALE_MS }
  );
  if (!res.acquired) {
    const existing = res.owner;
    console.error(
      `[提示] 检测到已有运行中的 Gemini Console 实例 (PID=${existing?.pid ?? "unknown"}, startedAt=${existing?.startedAt || "unknown"})。`
    );
    console.error("请勿重复启动，如需重启请先关闭旧窗口。");
    process.exit(0);
  }

  process.on("exit", releaseInstanceLock);
  process.on("SIGINT", () => {
    releaseInstanceLock();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    releaseInstanceLock();
    process.exit(0);
  });
}

function releaseInstanceLock() {
  releaseLockFile(LOCK_PATH, (meta) => meta?.pid === process.pid);
}

function loadLastHandledId() {
  try {
    if (existsSync(STATE_PATH)) {
      const data = JSON.parse(readFileSync(STATE_PATH, "utf8"));
      if (typeof data.lastHandledId === "string") return data.lastHandledId;
    }
  } catch {
    // Ignore corrupted state file
  }
  return "";
}

function saveLastHandledId(id) {
  lastHandledId = id;
  atomicWrite(STATE_PATH, JSON.stringify({ lastHandledId: id, updatedAt: nowIso() }, null, 2) + "\n");
}

function appendHistory(statusObj) {
  try {
    const entry = JSON.stringify({
      at: statusObj.updated_at,
      id: statusObj.request_id,
      action: statusObj.action,
      status: statusObj.status,
      exit_code: statusObj.exit_code,
      duration_ms: statusObj.duration_ms,
      summary: statusObj.summary,
    });
    appendFileSync(HISTORY_PATH, entry + "\n", "utf8");
    const content = readFileSync(HISTORY_PATH, "utf8");
    const lines = content.split("\n").filter(Boolean);
    if (lines.length > MAX_HISTORY_LINES) {
      atomicWrite(HISTORY_PATH, lines.slice(-MAX_HISTORY_LINES).join("\n") + "\n");
    }
  } catch {
    // Non-fatal audit log error
  }
}

function cleanTerminalText(text) {
  if (!text) return "";
  const cleaned = text
    .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, "")
    .replace(/\r\n/g, "\n")
    // Remove PowerShell -EncodedCommand CLIXML progress noise
    .replace(/^#<\s*CLIXML\n<Objs[\s\S]*?<\/Objs>\n?/gm, "");
  // Collapse carriage-return progress overwrites within each line
  return cleaned
    .split("\n")
    .map((line) => (line.includes("\r") ? line.slice(line.lastIndexOf("\r") + 1) : line))
    .join("\n")
    .trim();
}

function filterNoisyStackFrames(text) {
  const lines = text.split("\n");
  const out = [];
  let skipped = 0;

  const flushSkipped = () => {
    if (skipped > 0) {
      out.push(`    ... [已折叠 ${skipped} 行 node_modules/node:internal 堆栈] ...`);
      skipped = 0;
    }
  };

  for (const line of lines) {
    const isInternalFrame = /^\s*at\s+.*(node:internal|node_modules[\\/])/i.test(line);
    if (isInternalFrame) {
      skipped += 1;
    } else {
      flushSkipped();
      out.push(line);
    }
  }
  flushSkipped();
  return out.join("\n");
}

function truncateOutput(cleanText) {
  const lines = cleanText.split("\n");
  if (lines.length <= MAX_LINES && cleanText.length <= MAX_CHARS) {
    return cleanText;
  }
  if (lines.length > MAX_LINES) {
    const omitted = lines.length - HEAD_LINES - TAIL_LINES;
    const combined = [
      ...lines.slice(0, HEAD_LINES),
      `\n... [已省略中间 ${omitted} 行，完整日志见 tools/gemini-console/last_full.log] ...\n`,
      ...lines.slice(-TAIL_LINES),
    ].join("\n");
    if (combined.length <= MAX_CHARS) return combined;
  }
  const head = cleanText.slice(0, 1200);
  const tail = cleanText.slice(-3400);
  return `${head}\n\n... [输出超长已截断，完整日志见 tools/gemini-console/last_full.log] ...\n\n${tail}`;
}

function parseNodeTestSummary(output) {
  const testsMatch = output.match(/# tests\s+(\d+)/);
  const passMatch = output.match(/# pass\s+(\d+)/);
  const failMatch = output.match(/# fail\s+(\d+)/);
  if (testsMatch && passMatch && failMatch) {
    return `${passMatch[1]}/${testsMatch[1]} pass, ${failMatch[1]} fail`;
  }
  return "";
}

function getMainJsSummary() {
  const mainJsPath = join(ROOT_DIR, "main.js");
  if (!existsSync(mainJsPath)) return "main.js 不存在";
  const st = statSync(mainJsPath);
  const kb = (st.size / 1024).toFixed(1);
  return `main.js ${kb} KB (${st.size} B, ${st.mtime.toISOString()})`;
}

function sanitizeRelativeFile(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return null;
  const trimmed = filePath.trim();
  if (trimmed.includes("..") || /[;&|<>^%$`"\r\n]/.test(trimmed)) return null;
  const resolved = resolve(ROOT_DIR, trimmed);
  const rel = relative(ROOT_DIR, resolved);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return trimmed;
}

function isDangerousPsCommand(script) {
  return DANGEROUS_PS_PATTERNS.some((re) => re.test(script));
}

function writeStatusOnly({ id, action, status, exitCode = null, durationMs = 0, summary }) {
  const statusObj = {
    bridge_version: BRIDGE_VERSION,
    bridge_pid: process.pid,
    request_id: id,
    action,
    status,
    exit_code: exitCode,
    duration_ms: durationMs,
    summary: summary || `${action}: ${status}`,
    log_lines: 0,
    need_read_response: false,
    updated_at: nowIso(),
  };
  atomicWrite(STATUS_PATH, JSON.stringify(statusObj, null, 2) + "\n");
}

function writeStatusAndResponse({
  id,
  action,
  commandLabel,
  status,
  exitCode,
  durationMs,
  rawOutput,
  summary,
  displayOverride = null,
  needReadResponseOverride = null,
}) {
  const cleanFull = cleanTerminalText(rawOutput);
  const logLines = cleanFull ? cleanFull.split("\n").length : 0;
  atomicWrite(FULL_LOG_PATH, cleanFull + "\n");

  const isFinal = status !== "running" && status !== "waiting_approval" && status !== "restarting";
  const needReadResponse = needReadResponseOverride !== null
    ? Boolean(needReadResponseOverride)
    : !isFinal
      ? false
      : status !== "success" || !SILENT_ON_SUCCESS_ACTIONS.has(action);

  const statusObj = {
    bridge_version: BRIDGE_VERSION,
    bridge_pid: process.pid,
    request_id: id,
    action,
    status,
    exit_code: exitCode === undefined ? null : exitCode,
    duration_ms: durationMs,
    summary: summary || `${action}: ${status}`,
    log_lines: logLines,
    need_read_response: needReadResponse,
    updated_at: nowIso(),
  };
  atomicWrite(STATUS_PATH, JSON.stringify(statusObj, null, 2) + "\n");

  if (isFinal) {
    appendHistory(statusObj);
  }

  let bodyText;
  if (displayOverride !== null) {
    bodyText = displayOverride;
  } else if (status === "failed" || status === "timeout") {
    bodyText = truncateOutput(filterNoisyStackFrames(cleanFull));
  } else {
    bodyText = truncateOutput(cleanFull);
  }

  const mdLines = [
    "# Gemini Console Response",
    "",
    `- **request_id**: \`${id}\``,
    `- **action**: \`${action}\``,
    `- **status**: \`${status}\``,
    `- **exit_code**: \`${exitCode === null || exitCode === undefined ? "N/A" : exitCode}\``,
    `- **duration_ms**: \`${durationMs}\``,
    `- **summary**: ${statusObj.summary}`,
    `- **log_lines**: \`${logLines}\` (完整日志: \`tools/gemini-console/last_full.log\`)`,
    `- **command**: \`${commandLabel}\``,
    "",
    "## Output",
    "",
    "```text",
    bodyText || "(无输出)",
    "```",
    "",
  ];
  atomicWrite(RESPONSE_PATH, mdLines.join("\n"));
}

function runProcess(command, args, { shell = false, timeoutSec = DEFAULT_TIMEOUT_SEC, cwd = ROOT_DIR, env = null }) {
  return new Promise((resolvePromise) => {
    const start = Date.now();
    let headBuf = "";
    let tailBuf = "";
    let overflowed = false;
    let totalBytes = 0;
    let timedOut = false;

    const appendOutput = (text) => {
      totalBytes += text.length;
      if (!overflowed) {
        if (headBuf.length + text.length <= MAX_CAPTURE_CHARS) {
          headBuf += text;
        } else {
          overflowed = true;
          const combined = headBuf + text;
          headBuf = combined.slice(0, CAPTURE_HEAD_CHARS);
          tailBuf = combined.slice(-CAPTURE_TAIL_CHARS);
        }
      } else {
        tailBuf += text;
        if (tailBuf.length > CAPTURE_TAIL_CHARS) {
          tailBuf = tailBuf.slice(-CAPTURE_TAIL_CHARS);
        }
      }
    };

    const getCapturedOutput = () => {
      if (!overflowed) return headBuf.trimEnd();
      const omittedKb = Math.max(0, Math.round((totalBytes - headBuf.length - tailBuf.length) / 1024));
      return `${headBuf}\n\n... [输出超过 2MB 上限，内存中已丢弃约 ${omittedKb} KB 中间日志] ...\n\n${tailBuf}`.trimEnd();
    };

    const child = spawn(command, args, {
      cwd,
      shell,
      windowsHide: true,
      env: {
        ...process.env,
        FORCE_COLOR: "0",
        NO_COLOR: "1",
        ...(env || {}),
      },
    });

    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      } else {
        child.kill("SIGKILL");
      }
    }, timeoutSec * 1000);

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      appendOutput(text);
      process.stdout.write(text);
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      appendOutput(text);
      process.stderr.write(text);
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolvePromise({
        exitCode: 1,
        timedOut,
        durationMs: Date.now() - start,
        output: `${getCapturedOutput()}\n[Spawn Error] ${err.message}`.trim(),
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const combined = getCapturedOutput();
      resolvePromise({
        exitCode: timedOut ? 124 : (code ?? 1),
        timedOut,
        durationMs: Date.now() - start,
        output: timedOut ? `${combined}\n\n[超时终止] 命令超过 ${timeoutSec} 秒未结束。` : combined,
      });
    });
  });
}

function runShellCommand(command, timeoutSec) {
  return runProcess(command, [], { shell: true, timeoutSec });
}

function runPowerShell(script, timeoutSec, cwd = ROOT_DIR) {
  const header = [
    PS_INFO.isPwsh7 ? "$ErrorActionPreference = 'Stop'" : "$ErrorActionPreference = 'Continue'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::InputEncoding = [System.Text.Encoding]::UTF8",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$OutputEncoding = [System.Text.Encoding]::UTF8",
  ];
  const wrapped = [
    ...header,
    script,
    "if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
  ].join("\n");
  const encoded = Buffer.from(wrapped, "utf16le").toString("base64");
  return runProcess(
    PS_EXE,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
    { shell: false, timeoutSec, cwd }
  );
}

function askUserConfirmation(label, command, timeoutSec = APPROVAL_TIMEOUT_SEC) {
  return new Promise((resolvePromise) => {
    let settled = false;
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      setConsoleTitle("Gemini Indirect Console - Struct-LaTeX");
      try {
        rl.close();
      } catch {
        // Ignore
      }
      resolvePromise(result);
    };

    const timer = setTimeout(() => {
      console.log(`\n[确认超时] 超过 ${timeoutSec} 秒未响应，已自动拒绝。`);
      finish({ approved: false, timedOut: true });
    }, timeoutSec * 1000);

    setConsoleTitle("[需要确认] Gemini Indirect Console");
    process.stdout.write("\x07"); // Terminal bell
    console.log("\n========================================");
    console.log(`[人工确认] ${label}`);
    console.log(`  > ${command}`);
    console.log(`  (超时 ${timeoutSec}s 自动拒绝)`);
    console.log("========================================");
    rl.question("是否允许执行？输入 y 后回车同意，直接回车或输入其他拒绝: ", (answer) => {
      finish({ approved: answer.trim().toLowerCase() === "y", timedOut: false });
    });
  });
}

const OBS_PROFILE_BUILTIN_ALIASES = new Set([
  "official-default",
  "official",
  "official-zh",
  "official-en",
  "vault-current",
  "current",
]);

function confineObsPath(rawPath, { mustExist, obsDebugDir = OBS_DEBUG_DIR, rootDir = ROOT_DIR, allowObsRelative = false }) {
  if (typeof rawPath !== "string" || !rawPath.trim() || /[\r\n\0]/.test(rawPath)) {
    throw new Error(`非法路径参数: ${rawPath}`);
  }
  const trimmed = rawPath.trim();
  if (isAbsolute(trimmed)) {
    return resolveRealPathInside(trimmed, obsDebugDir, { mustExist });
  }
  const primary = resolve(rootDir, trimmed);
  if (allowObsRelative && !existsSync(primary)) {
    const secondary = resolve(obsDebugDir, trimmed);
    if (existsSync(secondary)) {
      return resolveRealPathInside(secondary, obsDebugDir, { mustExist });
    }
  }
  return resolveRealPathInside(primary, obsDebugDir, { mustExist });
}

function isStrictFiniteNumber(raw) {
  return typeof raw === "string" && raw.trim() !== "" && Number.isFinite(Number(raw.trim()));
}

function validateSettingsCmdArgs(rest) {
  if (rest.length === 0 || (rest.length === 1 && rest[0] === "--get")) return rest;
  let inSet = false;
  let countSinceSet = 0;
  let totalPairs = 0;
  for (const tok of rest) {
    if (tok === "--set") {
      if (inSet && countSinceSet === 0) throw new Error("--set 后缺少 key=jsonVal 参数");
      inSet = true;
      countSinceSet = 0;
      continue;
    }
    if (tok === "--get" || !inSet || tok.startsWith("-")) {
      throw new Error(`非法的 settings 参数: ${tok}`);
    }
    const eq = tok.indexOf("=");
    if (eq === -1) throw new Error(`无效 --set 参数: ${tok}`);
    const key = tok.slice(0, eq).trim();
    const val = tok.slice(eq + 1).trim();
    if (!key || !val) throw new Error(`--set 键名或值不能为空: ${tok}`);
    countSinceSet += 1;
    totalPairs += 1;
  }
  if ((inSet && countSinceSet === 0) || totalPairs === 0) {
    throw new Error("--set 后缺少 key=jsonVal 参数");
  }
  return rest;
}

function validateActCmdArgs(rest) {
  const sub = rest[0];
  const actRest = rest.slice(1);
  if (sub === "keys") {
    if (actRest.length === 0) throw new Error("act keys 至少需要 1 个按键参数");
    return rest;
  }
  if (sub === "cmd") {
    if (actRest.length !== 1 || !actRest[0].trim()) throw new Error("act cmd 需要且仅需要 1 个 commandId");
    return rest;
  }
  if (sub === "type") {
    let stopFlags = false;
    for (let i = 0; i < actRest.length; i += 1) {
      const a = actRest[i];
      if (!stopFlags && a === "--") { stopFlags = true; continue; }
      if (!stopFlags && a === "--key-by-key") continue;
      if (!stopFlags && a === "--b64") {
        if (i + 1 >= actRest.length) throw new Error("act type --b64 缺少参数");
        i += 1;
        continue;
      }
      if (!stopFlags && /^--[a-z]/i.test(a)) throw new Error(`不允许的 act type 参数: ${a}`);
    }
    return rest;
  }
  if (sub === "ime") {
    let pos = 0;
    for (let i = 0; i < actRest.length; i += 1) {
      const a = actRest[i];
      if (a === "--key" || a === "--commit") {
        if (i + 1 >= actRest.length) throw new Error(`act ime ${a} 缺少参数`);
        i += 1;
        continue;
      }
      if (/^--[a-z]/i.test(a)) throw new Error(`不允许的 act ime 参数: ${a}`);
      pos += 1;
      if (pos > 1) throw new Error("act ime 仅允许至多 1 个位置参数");
    }
    return rest;
  }
  if (sub === "click") {
    let hasSelector = false;
    let hasX = false;
    let hasY = false;
    for (let i = 0; i < actRest.length; i += 1) {
      const a = actRest[i];
      if (a === "--double") continue;
      if (a === "--selector") {
        if (i + 1 >= actRest.length || !actRest[i + 1].trim()) throw new Error("act click --selector 缺少参数");
        hasSelector = true;
        i += 1;
        continue;
      }
      if (a === "--index" || a === "--x" || a === "--y") {
        if (i + 1 >= actRest.length || !isStrictFiniteNumber(actRest[i + 1])) {
          throw new Error(`act click ${a} 必须是有限数值`);
        }
        if (a === "--x") hasX = true;
        if (a === "--y") hasY = true;
        i += 1;
        continue;
      }
      throw new Error(`不允许的 act click 参数: ${a}`);
    }
    if (!hasSelector && !(hasX && hasY)) {
      throw new Error("act click 需要 --selector 或同时指定 --x 与 --y");
    }
    return rest;
  }
  if (sub === "drag") {
    const required = new Set(["--from-x", "--from-y", "--to-x", "--to-y"]);
    const seen = new Set();
    for (let i = 0; i < actRest.length; i += 1) {
      const a = actRest[i];
      if (required.has(a) || a === "--steps") {
        if (i + 1 >= actRest.length || !isStrictFiniteNumber(actRest[i + 1])) {
          throw new Error(`act drag ${a} 必须是有限数值`);
        }
        seen.add(a);
        i += 1;
        continue;
      }
      throw new Error(`不允许的 act drag 参数: ${a}`);
    }
    for (const req of required) {
      if (!seen.has(req)) throw new Error(`act drag 缺少必要参数 ${req}`);
    }
    return rest;
  }
  throw new Error(`不允许的 act 子命令: ${sub || ""}`);
}

function validateObsCmdArgs(rawArgs, { obsDebugDir = OBS_DEBUG_DIR, rootDir = ROOT_DIR } = {}) {
  const [sub, ...rest] = rawArgs;
  if (!OBS_DEBUG_ALLOWED_SUBCOMMANDS.has(sub)) {
    throw new Error(`不允许的 obs-debug 子命令: ${sub}`);
  }
  if (sub === "health" || sub === "status" || sub === "stop" || sub === "help") {
    if (rest.length > 0) throw new Error(`${sub} 不允许附加参数: ${rest.join(" ")}`);
    return [sub];
  }
  if (sub === "clean") {
    if (rest.length > 0) throw new Error(`obs_cmd clean 禁止附加参数（含 --all-tmp）: ${rest.join(" ")}`);
    return [sub];
  }
  if (sub === "launch") {
    for (const a of rest) {
      if (a !== "--restart" && a !== "--shared") throw new Error(`不允许的 launch 参数: ${a}`);
    }
    return [sub, ...rest];
  }
  if (sub === "reload") {
    for (const a of rest) {
      if (a !== "--skip-build") throw new Error(`不允许的 reload 参数: ${a}`);
    }
    return [sub, ...rest];
  }
  if (sub === "inspect") {
    for (const a of rest) {
      if (a !== "--no-syntax") throw new Error(`不允许的 inspect 参数: ${a}`);
    }
    return [sub, ...rest];
  }
  if (sub === "mobile") {
    if (rest.length !== 1 || !["on", "off"].includes(rest[0].toLowerCase())) {
      throw new Error("mobile 仅允许单一参数 on 或 off");
    }
    return [sub, rest[0].toLowerCase()];
  }
  if (sub === "shot") {
    const outArgs = [sub];
    for (let i = 0; i < rest.length; i += 1) {
      const a = rest[i];
      if (a === "--full" || a === "--freeze-caret") {
        outArgs.push(a);
      } else if (a === "--selector") {
        if (i + 1 >= rest.length || !rest[i + 1].trim()) throw new Error("shot --selector 缺少参数");
        outArgs.push(a, rest[i + 1]);
        i += 1;
      } else if (a === "--out") {
        if (i + 1 >= rest.length || !rest[i + 1].trim()) throw new Error("shot --out 缺少路径参数");
        const safeOut = confineObsPath(rest[i + 1], { mustExist: false, obsDebugDir, rootDir });
        outArgs.push(a, safeOut);
        i += 1;
      } else {
        throw new Error(`不允许的 shot 参数: ${a}`);
      }
    }
    return outArgs;
  }
  if (sub === "profile") {
    if (rest.length === 0) return [sub];
    if (rest.length === 1 && ["status", "clear", "reset"].includes(rest[0])) return [sub, rest[0]];
    if (rest.length === 2 && rest[0] === "use") {
      const spec = rest[1].trim();
      if (!spec) throw new Error("profile use 缺少配置名或路径");
      if (OBS_PROFILE_BUILTIN_ALIASES.has(spec)) return [sub, "use", spec];
      const rawPath = spec.startsWith("file:") ? spec.slice(5).trim() : spec;
      const safePath = confineObsPath(rawPath, {
        mustExist: true,
        obsDebugDir,
        rootDir,
        allowObsRelative: true,
      });
      return [sub, "use", safePath];
    }
    throw new Error(`不允许的 profile 参数: ${rest.join(" ")}`);
  }
  if (sub === "run") {
    if (rest.includes("--all")) {
      const allowed = new Set(["--all", "--with-local", "--only-local", "--stop-on-fail"]);
      for (const a of rest) {
        if (!allowed.has(a)) throw new Error(`不允许的 run --all 参数: ${a}`);
      }
      return [sub, ...rest];
    }
    if (rest.length === 1 && !rest[0].startsWith("-")) {
      const safeFile = confineObsPath(rest[0], {
        mustExist: true,
        obsDebugDir,
        rootDir,
        allowObsRelative: true,
      });
      return [sub, safeFile];
    }
    throw new Error(`不允许的 run 参数: ${rest.join(" ")}`);
  }
  if (sub === "sandbox") {
    if (rest.length === 1 && rest[0] === "clean") return [sub, "clean"];
    if (rest[0] === "set") {
      let stopFlags = false;
      for (let i = 1; i < rest.length; i += 1) {
        const a = rest[i];
        if (!stopFlags && a === "--") { stopFlags = true; continue; }
        if (!stopFlags && a === "--no-markers") continue;
        if (!stopFlags && a === "--b64") {
          if (i + 1 >= rest.length) throw new Error("sandbox set --b64 缺少参数");
          i += 1;
          continue;
        }
        if (!stopFlags && a === "--mode") {
          if (i + 1 >= rest.length || !["live", "source", "reading"].includes(rest[i + 1])) {
            throw new Error("sandbox set --mode 必须是 live|source|reading");
          }
          i += 1;
          continue;
        }
        if (!stopFlags && /^--[a-z]/i.test(a)) throw new Error(`不允许的 sandbox set 参数: ${a}`);
      }
      return [sub, ...rest];
    }
    throw new Error(`不允许的 sandbox 参数: ${rest.join(" ")}`);
  }
  if (sub === "settings") return [sub, ...validateSettingsCmdArgs(rest)];
  if (sub === "act") return [sub, ...validateActCmdArgs(rest)];
  if (sub === "eval") {
    if (rest.length === 2 && rest[0] === "--b64" && rest[1].trim()) return [sub, ...rest];
    if (rest.length >= 1 && !/^--[a-z]/i.test(rest[0])) return [sub, ...rest];
    throw new Error(`不允许的 eval 参数: ${rest.join(" ")}`);
  }
  throw new Error(`不允许的 obs-debug 子命令: ${sub}`);
}

export function buildObsDebugArgs(
  action,
  params = {},
  { obsDebugDir = OBS_DEBUG_DIR, rootDir = ROOT_DIR } = {}
) {
  if (action === "obs_status") return { args: ["health"] };
  if (action === "obs_launch") {
    return { args: params.restart ? ["launch", "--restart"] : ["launch"] };
  }
  if (action === "obs_reload") {
    return { args: params.skip_build ? ["reload", "--skip-build"] : ["reload"] };
  }
  if (action === "obs_inspect") {
    return { args: params.no_syntax ? ["inspect", "--no-syntax"] : ["inspect"] };
  }
  if (action === "obs_clean") return { args: ["clean"] };
  if (action === "obs_shot") {
    const args = ["shot"];
    if (typeof params.selector === "string" && params.selector.trim()) {
      args.push("--selector", params.selector.trim());
    }
    if (params.full) args.push("--full");
    if (params.freeze_caret !== false) args.push("--freeze-caret");
    if (typeof params.out === "string" && params.out.trim()) {
      try {
        const safeOut = confineObsPath(params.out, { mustExist: false, obsDebugDir, rootDir });
        args.push("--out", safeOut);
      } catch (err) {
        return { error: `非法截图输出路径: ${err?.message || params.out}` };
      }
    }
    return { args };
  }
  if (action === "obs_eval") {
    if (typeof params.expr !== "string" || !params.expr.trim()) {
      return { error: 'obs_eval 需要非空字符串 params.expr' };
    }
    const b64 = Buffer.from(params.expr, "utf8").toString("base64");
    return { args: ["eval", "--b64", b64] };
  }
  if (action === "obs_run") {
    if (params.scenario && typeof params.scenario === "object" && !Array.isArray(params.scenario)) {
      const tmpDir = join(obsDebugDir, ".tmp");
      mkdirSync(tmpDir, { recursive: true });
      const tmpFile = join(tmpDir, `inline-scenario-${Date.now()}.json`);
      atomicWrite(tmpFile, JSON.stringify(params.scenario, null, 2) + "\n");
      return { args: ["run", tmpFile], cleanupFile: tmpFile };
    }
    const fileArg = typeof params.file === "string" && params.file.trim()
      ? params.file
      : typeof params.scenario === "string" && params.scenario.trim()
        ? params.scenario
        : null;
    if (fileArg) {
      try {
        const safeFile = confineObsPath(fileArg, {
          mustExist: true,
          obsDebugDir,
          rootDir,
          allowObsRelative: true,
        });
        return { args: ["run", safeFile] };
      } catch (err) {
        return { error: `非法剧本路径: ${err?.message || fileArg}` };
      }
    }
    return { error: "obs_run 需要 params.file（路径）或 params.scenario（对象）" };
  }
  if (action === "obs_cmd") {
    if (!Array.isArray(params.args) || params.args.length === 0 || !params.args.every((a) => typeof a === "string")) {
      return { error: "obs_cmd 需要非空字符串数组 params.args" };
    }
    try {
      const validated = validateObsCmdArgs(params.args, { obsDebugDir, rootDir });
      return { args: validated };
    } catch (err) {
      return { error: err?.message || String(err) };
    }
  }
  return { error: `未知 Obsidian 调试指令: ${action}` };
}

async function handleObsDebugAction(id, action, params, timeoutSec) {
  const spec = buildObsDebugArgs(action, params);
  if (spec.error) {
    writeStatusAndResponse({
      id,
      action,
      commandLabel: `${action} (rejected)`,
      status: "rejected",
      exitCode: 1,
      durationMs: 0,
      summary: spec.error,
      rawOutput: spec.error,
    });
    return;
  }

  writeStatusAndResponse({
    id,
    action,
    commandLabel: `node tools/obs-debug/cli.mjs ${spec.args.join(" ")}`.slice(0, 140),
    status: "running",
    exitCode: null,
    durationMs: 0,
    summary: `正在执行 ${action}...`,
    rawOutput: "正在执行 Obsidian 调试指令...",
  });

  try {
    const res = await runProcess(process.execPath, [OBS_DEBUG_CLI, ...spec.args], {
      shell: false,
      timeoutSec,
      cwd: ROOT_DIR,
      env: { OBS_DEBUG_CONFINED_DIR: OBS_DEBUG_DIR },
    });
    const status = res.timedOut ? "timeout" : res.exitCode === 0 ? "success" : "failed";
    const { summary, silent } = summarizeObsResult(action, status, res, params);
    writeStatusAndResponse({
      id,
      action,
      commandLabel: `node tools/obs-debug/cli.mjs ${spec.args[0]}`,
      status,
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      summary,
      rawOutput: res.output,
      needReadResponseOverride: !silent,
    });
    console.log(`\n[完成] ${action} exit=${res.exitCode} (${res.durationMs}ms)`);
  } finally {
    if (spec.cleanupFile) {
      try {
        if (existsSync(spec.cleanupFile)) unlinkSync(spec.cleanupFile);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function probeObsidianProcessRunning() {
  if (process.platform !== "win32") return null;
  try {
    const out = spawnSync("tasklist", ["/FI", "IMAGENAME eq Obsidian.exe", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
    });
    if (out.status !== 0) return null;
    return /obsidian\.exe/i.test(out.stdout || "");
  } catch {
    return null;
  }
}

function normalizeLintRelPath(filePath, rootDir = ROOT_DIR) {
  const normFile = String(filePath || "").replace(/\\/g, "/");
  const normRoot = String(rootDir || "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (normRoot && normFile.toLowerCase().startsWith(normRoot.toLowerCase() + "/")) {
    return normFile.slice(normRoot.length + 1).toLowerCase();
  }
  return relative(rootDir, String(filePath || "")).replace(/\\/g, "/").toLowerCase();
}

function parseEslintJsonOutput(rawOutput) {
  const text = String(rawOutput || "").trim();
  if (!text) return null;
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function runLintJson(timeoutSec) {
  const eslintBin = join(ROOT_DIR, "node_modules", "eslint", "bin", "eslint.js");
  if (existsSync(eslintBin)) {
    return runProcess(process.execPath, [eslintBin, ".", "--format", "json"], {
      shell: false,
      timeoutSec,
      cwd: ROOT_DIR,
    });
  }
  return runShellCommand("npx eslint . --format json", timeoutSec);
}

export function evaluateLintResult(res, rootDir = ROOT_DIR, baselineCounts = LINT_BASELINE_COUNTS) {
  if (res.timedOut) {
    return { ok: false, exitCode: 124, summary: `lint TIMEOUT (${res.durationMs}ms)`, unexpectedDiagnostics: [] };
  }
  const report = parseEslintJsonOutput(res.output);
  if (!report) {
    return {
      ok: false,
      exitCode: res.exitCode || 1,
      summary: `lint FAIL(${res.exitCode || 1}, unparseable JSON output, ${res.durationMs}ms)`,
      unexpectedDiagnostics: [],
    };
  }

  const seenCounts = new Map();
  const unexpectedDiagnostics = [];
  let errors = 0;
  let warnings = 0;

  for (const fileEntry of report) {
    const relPath = normalizeLintRelPath(fileEntry?.filePath || "", rootDir);
    const messages = Array.isArray(fileEntry?.messages) ? fileEntry.messages : [];
    for (const msg of messages) {
      const severity = msg?.severity === 2 ? "error" : "warning";
      if (severity === "error") errors += 1;
      else warnings += 1;
      const ruleId = msg?.ruleId ? String(msg.ruleId) : "<parse>";
      const key = `${relPath}|${severity}|${ruleId}`;
      const nextCount = (seenCounts.get(key) || 0) + 1;
      seenCounts.set(key, nextCount);
      const allowed = baselineCounts.get(key) || 0;
      if (nextCount > allowed) {
        unexpectedDiagnostics.push(
          `${relPath}:${msg?.line ?? 0}:${msg?.column ?? 0} ${severity} ${ruleId} ${msg?.message || ""}`.trim()
        );
      }
    }
  }

  const totalMessages = errors + warnings;
  if (unexpectedDiagnostics.length > 0) {
    return {
      ok: false,
      exitCode: res.exitCode || 1,
      summary: `lint FAIL(${res.exitCode || 1}, +${unexpectedDiagnostics.length} new, ${res.durationMs}ms)`,
      unexpectedDiagnostics,
    };
  }
  if (res.exitCode !== 0 && totalMessages === 0) {
    return {
      ok: false,
      exitCode: res.exitCode,
      summary: `lint FAIL(${res.exitCode}, no diagnostics, ${res.durationMs}ms)`,
      unexpectedDiagnostics: [],
    };
  }
  if (totalMessages === 0) {
    return {
      ok: true,
      exitCode: 0,
      summary: `lint OK (0E/0W, ${res.durationMs}ms)`,
      unexpectedDiagnostics: [],
    };
  }
  return {
    ok: true,
    exitCode: 0,
    summary: `lint OK (baseline ${errors}E/${warnings}W, +0, ${res.durationMs}ms)`,
    unexpectedDiagnostics: [],
  };
}

function summarizeObsResult(action, status, res, params = {}) {
  const defaultSummary = `${action} ${status === "success" ? "OK" : status.toUpperCase()} (exit=${res.exitCode}, ${res.durationMs}ms)`;
  if (status !== "success") {
    if (action === "obs_status" && /fetch failed|ECONNREFUSED/i.test(res.output || "")) {
      const running = probeObsidianProcessRunning();
      if (running === true) {
        return { summary: `obs_status: cdp_down (running_without_9222, ${res.durationMs}ms)`, silent: true };
      }
      if (running === false) {
        return { summary: `obs_status: cdp_down (obsidian_not_running, ${res.durationMs}ms)`, silent: true };
      }
    }
    return { summary: defaultSummary, silent: false };
  }
  if (action === "obs_reload") return { summary: `obs_reload OK (${res.durationMs}ms)`, silent: true };
  if (action === "obs_clean") return { summary: `obs_clean OK (${res.durationMs}ms)`, silent: true };
  try {
    const parsed = JSON.parse(res.output);
    if (action === "obs_status") {
      const conflicts = Array.isArray(parsed.conflictPlugins) ? parsed.conflictPlugins.length : 0;
      const inSync = Boolean(parsed.artifact?.inSync);
      const healthy = Boolean(parsed.pluginLoaded && parsed.vaultAllowed && !parsed.hasEasyTypingConflict && inSync);
      return {
        summary: `obs_status OK: ${parsed.vaultName || "?"} | v${parsed.pluginVersion || "?"} | inSync=${inSync} | conflicts=${conflicts} (${res.durationMs}ms)`,
        silent: healthy,
      };
    }
    if (action === "obs_launch") {
      return {
        summary: `obs_launch OK: port=${parsed.port} pid=${parsed.pid ?? "?"} alreadyRunning=${Boolean(parsed.alreadyRunning)} (${res.durationMs}ms)`,
        silent: true,
      };
    }
    if (action === "obs_shot") {
      const relPath = parsed.path ? relative(ROOT_DIR, parsed.path).replace(/\\/g, "/") : "?";
      const w = parsed.clip?.width ?? "?";
      const h = parsed.clip?.height ?? "?";
      return {
        summary: `obs_shot OK: ${relPath} (${w}x${h}, ${parsed.bytes ?? 0}B, frozenCaret=${Boolean(parsed.frozenCaret)}, ${res.durationMs}ms)`,
        silent: true,
      };
    }
    if (action === "obs_run" && parsed?.name) {
      const cleanPass = Boolean(parsed.ok && (!Array.isArray(parsed.errors) || parsed.errors.length === 0));
      return {
        summary: `obs_run OK: ${parsed.name} (${parsed.passedSteps}/${parsed.totalSteps} steps, ${parsed.durationMs}ms)`,
        silent: cleanPass,
      };
    }
    if (action === "obs_inspect") {
      const marked = parsed.doc?.marked ?? "";
      const focusCls = parsed.focus?.activeClass || parsed.focus?.activeTag || "none";
      const kind = parsed.visual?.activeWidgets?.[0]?.kind || (parsed.visual?.editorActive ? "active" : "none");
      const dbl = Boolean(parsed.visual?.doubleRenderDetected);
      const elong = Boolean(parsed.visual?.caret?.isElongated);
      return {
        summary: `obs_inspect OK: ${JSON.stringify(marked)} | focus=${focusCls} | visual=${kind} | doubleRender=${dbl} | elongated=${elong} (${res.durationMs}ms)`,
        silent: Boolean(params.brief),
      };
    }
    if (action === "obs_eval") {
      const preview = JSON.stringify(parsed);
      return {
        summary: `obs_eval OK: ${preview.length > 140 ? preview.slice(0, 140) + "..." : preview} (${res.durationMs}ms)`,
        silent: preview.length <= 140,
      };
    }
  } catch {
    // Fallback to default summary
  }
  return { summary: defaultSummary, silent: false };
}

async function runBatchStep(action, params, timeoutSec) {
  if (action === "ping") {
    const artifact = getMainJsSummary();
    const summary = `ping OK (v${BRIDGE_VERSION})`;
    return {
      status: "success",
      exitCode: 0,
      durationMs: 0,
      summary,
      output: `pong! Bridge v${BRIDGE_VERSION} | ${artifact}`,
      silent: true,
    };
  }

  if (OBS_ACTIONS.has(action)) {
    const spec = buildObsDebugArgs(action, params);
    if (spec.error) {
      return { status: "rejected", exitCode: 1, durationMs: 0, summary: `${action} REJECTED`, output: spec.error, silent: false };
    }
    try {
      const res = await runProcess(process.execPath, [OBS_DEBUG_CLI, ...spec.args], {
        shell: false,
        timeoutSec,
        cwd: ROOT_DIR,
        env: { OBS_DEBUG_CONFINED_DIR: OBS_DEBUG_DIR },
      });
      const status = res.timedOut ? "timeout" : res.exitCode === 0 ? "success" : "failed";
      const { summary, silent } = summarizeObsResult(action, status, res, params);
      return { status, exitCode: res.exitCode, durationMs: res.durationMs, summary, output: res.output, silent };
    } finally {
      if (spec.cleanupFile) {
        try {
          if (existsSync(spec.cleanupFile)) unlinkSync(spec.cleanupFile);
        } catch {
          // ignore cleanup error
        }
      }
    }
  }

  if (action === "ps") {
    const script = typeof params.script === "string"
      ? params.script.trim()
      : typeof params.command === "string"
        ? params.command.trim()
        : "";
    let cwd = ROOT_DIR;
    if (params.cwd !== undefined && params.cwd !== null && String(params.cwd).trim() !== "") {
      const requestedCwd = resolve(ROOT_DIR, String(params.cwd).trim());
      if (!existsSync(requestedCwd)) {
        return {
          status: "rejected",
          exitCode: 1,
          durationMs: 0,
          summary: "ps REJECTED (invalid cwd)",
          output: `指定的 cwd 目录不存在: ${requestedCwd}`,
        };
      }
      cwd = requestedCwd;
    }
    const res = await runPowerShell(script, timeoutSec, cwd);
    const status = res.timedOut ? "timeout" : res.exitCode === 0 ? "success" : "failed";
    return {
      status,
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      summary: `ps ${status === "success" ? "OK" : status.toUpperCase()} (${res.durationMs}ms)`,
      output: res.output,
    };
  }

  const commandMap = {
    typecheck: "npm run typecheck",
    test: "npm test",
    lint: "npm run lint",
    build: "npm run build",
    git_info: "git status --short && echo ---GIT-LOG--- && git log -n 15 --oneline",
  };
  let cmd = commandMap[action];
  if (action === "git_diff") {
    const stagedFlag = params.staged ? " --cached" : "";
    if (params.file) {
      const safeFile = sanitizeRelativeFile(params.file);
      if (!safeFile) {
        return { status: "rejected", exitCode: 1, durationMs: 0, summary: "git_diff REJECTED", output: `非法相对路径: ${params.file}` };
      }
      cmd = `git diff${stagedFlag} -- "${safeFile}"`;
    } else {
      cmd = `git diff${stagedFlag} --stat`;
    }
  } else if (action === "deploy_pc") {
    const skipFlag = params.skip_build ? " --skip-build" : "";
    cmd = `"${join(ROOT_DIR, "tools", "deploy_pc.bat")}" --no-pause${skipFlag}`;
  }

  if (!cmd) {
    return { status: "rejected", exitCode: 1, durationMs: 0, summary: `${action} UNKNOWN`, output: `未知或不支持的 batch 步骤动作: ${action}` };
  }

  const res = action === "lint" ? await runLintJson(timeoutSec) : await runShellCommand(cmd, timeoutSec);
  if (action === "lint") {
    const lintEval = evaluateLintResult(res);
    const formattedOutput = lintEval.unexpectedDiagnostics.length > 0
      ? lintEval.unexpectedDiagnostics.join("\n")
      : res.output;
    return {
      status: res.timedOut ? "timeout" : lintEval.ok ? "success" : "failed",
      exitCode: lintEval.exitCode,
      durationMs: res.durationMs,
      summary: lintEval.summary,
      output: formattedOutput,
      silent: lintEval.ok,
    };
  }
  const status = res.timedOut ? "timeout" : res.exitCode === 0 ? "success" : "failed";
  let summary = `${action} ${status === "success" ? "OK" : status.toUpperCase()} (${res.durationMs}ms)`;
  if (status === "success" && action === "test") {
    const info = parseNodeTestSummary(res.output);
    if (info) summary = `test OK (${info})`;
  }
  return { status, exitCode: res.exitCode, durationMs: res.durationMs, summary, output: res.output };
}

async function executeAction(req) {
  const id = String(req.id);
  const action = String(req.action || "");
  const params = req.params && typeof req.params === "object" ? req.params : {};
  const timeoutSec = Math.min(
    Math.max(Number(req.timeout_sec) || DEFAULT_TIMEOUT_SEC, 5),
    MAX_TIMEOUT_SEC
  );

  console.log(`\n[${nowIso()}] 收到请求 id=${id} action=${action}`);

  if (action === "noop") return;

  if (OBS_ACTIONS.has(action)) {
    await handleObsDebugAction(id, action, params, timeoutSec);
    return;
  }

  if (action === "ping") {
    const artifact = getMainJsSummary();
    writeStatusAndResponse({
      id,
      action,
      commandLabel: "internal:ping",
      status: "success",
      exitCode: 0,
      durationMs: 0,
      summary: `pong v${BRIDGE_VERSION} | Node ${process.version} | PS: ${PS_EXE} | ${artifact}`,
      rawOutput: `pong! Bridge v${BRIDGE_VERSION}\nNode: ${process.version}\nPowerShell: ${PS_EXE}\nROOT_DIR: ${ROOT_DIR}\n${artifact}`,
    });
    console.log(`[完成] ping -> pong v${BRIDGE_VERSION}`);
    return;
  }

  if (action === "restart") {
    const check = spawnSync(process.execPath, ["--check", BRIDGE_PATH], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (check.status !== 0) {
      const errText = (check.stderr || check.stdout || "bridge.mjs 语法检查失败").trim();
      writeStatusAndResponse({
        id,
        action,
        commandLabel: "node --check bridge.mjs",
        status: "failed",
        exitCode: check.status ?? 1,
        durationMs: 0,
        summary: "拒绝重启：bridge.mjs 语法检查未通过，旧实例保持运行",
        rawOutput: errText,
      });
      console.log("[拒绝重启] bridge.mjs 语法检查未通过，保持当前实例运行。");
      return;
    }
    writeStatusOnly({
      id,
      action,
      status: "restarting",
      exitCode: null,
      durationMs: 0,
      summary: `语法校验通过，正在原地重启控制台 (from v${BRIDGE_VERSION})...`,
    });
    console.log(`\n[重启] bridge.mjs 语法校验通过，正在以退出码 ${RESTART_EXIT_CODE} 原地重启...`);
    releaseInstanceLock();
    setTimeout(() => process.exit(RESTART_EXIT_CODE), 80);
    return;
  }

  if (action === "batch") {
    const steps = Array.isArray(params.steps) ? params.steps : null;
    if (!steps || steps.length === 0 || steps.length > 20) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: "batch (invalid)",
        status: "rejected",
        exitCode: 1,
        durationMs: 0,
        summary: "batch 需要 1~20 个步骤的 params.steps 数组",
        rawOutput: "拒绝执行：params.steps 必须为包含 1~20 个步骤的非空数组。",
      });
      return;
    }
    for (let i = 0; i < steps.length; i += 1) {
      const st = steps[i];
      const stepAction = typeof st?.action === "string" ? st.action.trim() : "";
      const stepParams = st?.params && typeof st.params === "object" ? st.params : {};
      if (!stepAction) {
        writeStatusAndResponse({
          id,
          action,
          commandLabel: "batch (invalid step)",
          status: "rejected",
          exitCode: 1,
          durationMs: 0,
          summary: `batch 第 ${i + 1} 步缺少有效 action`,
          rawOutput: `拒绝执行：batch 第 ${i + 1} 步缺少非空字符串 action。`,
        });
        return;
      }
      if (BATCH_FORBIDDEN_ACTIONS.has(stepAction)) {
        writeStatusAndResponse({
          id,
          action,
          commandLabel: "batch (forbidden step)",
          status: "rejected",
          exitCode: 1,
          durationMs: 0,
          summary: `batch 内禁止包含动作: ${stepAction}`,
          rawOutput: `拒绝执行：batch 内不允许嵌套或执行交互/重启类动作 (${stepAction})。`,
        });
        return;
      }
      if (stepAction === "ps") {
        const script = typeof stepParams.script === "string"
          ? stepParams.script.trim()
          : typeof stepParams.command === "string"
            ? stepParams.command.trim()
            : "";
        if (!script || isDangerousPsCommand(script)) {
          writeStatusAndResponse({
            id,
            action,
            commandLabel: "batch (rejected ps)",
            status: "rejected",
            exitCode: 1,
            durationMs: 0,
            summary: `batch 第 ${i + 1} 步 ps 被拒绝（空脚本或命中高危黑名单）`,
            rawOutput: "拒绝执行：batch 内的 ps 步骤不能为空，且不得包含高危命令（高危命令请单独调用以人工确认）。",
          });
          return;
        }
      }
    }

    const stopOnError = params.stop_on_error !== false;
    const totalStart = Date.now();
    const stepSummaries = [];
    const sections = [];
    let failedCount = 0;
    let timedOut = false;
    let lastFailedCode = 0;
    let needsResponse = false;

    for (let i = 0; i < steps.length; i += 1) {
      const st = steps[i];
      const stepAction = st.action.trim();
      const stepParams = st.params && typeof st.params === "object" ? st.params : {};
      const stepTimeout = Math.min(Math.max(Number(st.timeout_sec) || timeoutSec, 5), MAX_TIMEOUT_SEC);
      writeStatusOnly({
        id,
        action,
        status: "running",
        durationMs: Date.now() - totalStart,
        summary: `batch [${i + 1}/${steps.length}] 正在执行 ${stepAction}...`,
      });
      console.log(`\n--- [batch ${i + 1}/${steps.length}] ${stepAction} ---`);
      const stepRes = await runBatchStep(stepAction, stepParams, stepTimeout);
      const stepSilent = stepRes.silent !== undefined ? stepRes.silent : SILENT_ON_SUCCESS_ACTIONS.has(stepAction);
      if (!stepSilent) needsResponse = true;
      stepSummaries.push(stepRes.summary);
      sections.push(
        `=== [${i + 1}/${steps.length} ${stepAction}] ${stepRes.status} (exit=${stepRes.exitCode}, ${stepRes.durationMs}ms) ===\n${stepRes.output || "(无输出)"}`
      );
      if (stepRes.status !== "success") {
        failedCount += 1;
        lastFailedCode = stepRes.exitCode || 1;
        if (stepRes.status === "timeout") timedOut = true;
        if (stopOnError) break;
      }
    }

    const totalMs = Date.now() - totalStart;
    const finalStatus = failedCount === 0 ? "success" : timedOut ? "timeout" : "failed";
    const summaryText = `batch ${finalStatus === "success" ? "OK" : "FAIL"} (${stepSummaries.length}/${steps.length} steps, ${totalMs}ms): ${stepSummaries.join(" | ")}`;
    writeStatusAndResponse({
      id,
      action,
      commandLabel: `batch (${steps.map((s) => s.action).join(" -> ")})`.slice(0, 140),
      status: finalStatus,
      exitCode: failedCount === 0 ? 0 : lastFailedCode,
      durationMs: totalMs,
      summary: summaryText,
      rawOutput: sections.join("\n\n"),
      needReadResponseOverride: finalStatus !== "success" || needsResponse,
    });
    console.log(`\n[完成] ${summaryText}`);
    return;
  }

  if (action === "history") {
    const limit = Math.max(1, Math.min(Number(params.limit) || 10, 50));
    let entries = [];
    try {
      if (existsSync(HISTORY_PATH)) {
        entries = readFileSync(HISTORY_PATH, "utf8")
          .split("\n")
          .filter(Boolean)
          .slice(-limit)
          .map((line) => {
            try {
              const e = JSON.parse(line);
              return `[${e.at}] ${e.action} ${e.status} (${e.duration_ms}ms) id=${e.id} :: ${e.summary}`;
            } catch {
              return line;
            }
          });
      }
    } catch {
      // ignore
    }
    writeStatusAndResponse({
      id,
      action,
      commandLabel: `history (limit=${limit})`,
      status: "success",
      exitCode: 0,
      durationMs: 0,
      summary: `history OK (${entries.length} entries)`,
      rawOutput: entries.join("\n") || "(暂无历史记录)",
      needReadResponseOverride: true,
    });
    console.log(`[完成] history (${entries.length} entries)`);
    return;
  }

  if (action === "verify") {
    const allSteps = [
      { name: "typecheck", cmd: "npm run typecheck" },
      { name: "test", cmd: "npm test" },
      { name: "lint", cmd: "npm run lint" },
      { name: "build", cmd: "npm run build" },
    ];
    if (params.deploy) {
      allSteps.push({
        name: "deploy_pc",
        cmd: `"${join(ROOT_DIR, "tools", "deploy_pc.bat")}" --no-pause --skip-build`,
      });
    }
    const skipSet = new Set(Array.isArray(params.skip) ? params.skip.map(String) : []);
    const onlySet = Array.isArray(params.only) && params.only.length > 0 ? new Set(params.only.map(String)) : null;
    const continueOnError = Boolean(params.continue_on_error);
    const steps = allSteps.filter((s) => !skipSet.has(s.name) && (!onlySet || onlySet.has(s.name)));
    if (steps.length === 0) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: "verify (empty)",
        status: "rejected",
        exitCode: 1,
        durationMs: 0,
        summary: "verify 过滤后无可执行步骤，请检查 params.skip / params.only",
        rawOutput: "可用步骤: typecheck, test, lint, build, deploy_pc",
      });
      return;
    }
    const planLabel = steps.map((s) => s.name).join(" -> ");
    writeStatusAndResponse({
      id,
      action,
      commandLabel: planLabel,
      status: "running",
      exitCode: null,
      durationMs: 0,
      summary: `正在执行 verify: ${steps[0].name}...`,
      rawOutput: "正在执行...",
    });

    const totalStart = Date.now();
    const fullSections = [];
    const stepSummaries = [];
    const failedOutputs = [];
    let finalCode = 0;
    let timedOut = false;

    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      console.log(`\n--- [verify] ${step.name}: ${step.cmd} ---`);
      const res = step.name === "lint" ? await runLintJson(timeoutSec) : await runShellCommand(step.cmd, timeoutSec);
      fullSections.push(`=== [${step.name}] exit=${res.exitCode} (${res.durationMs}ms) ===\n${res.output || "(无输出)"}`);

      if (step.name === "lint") {
        const lintEval = evaluateLintResult(res);
        if (!lintEval.ok) {
          if (finalCode === 0) finalCode = lintEval.exitCode;
          if (res.timedOut) timedOut = true;
          stepSummaries.push(lintEval.summary);
          const lintDetail = lintEval.unexpectedDiagnostics.length > 0
            ? lintEval.unexpectedDiagnostics.join("\n")
            : res.output;
          failedOutputs.push(`=== 失败步骤: lint (exit=${res.exitCode}) ===\n${lintDetail}`);
          if (!continueOnError) break;
        } else {
          stepSummaries.push(lintEval.summary);
        }
      } else if (res.exitCode !== 0 || res.timedOut) {
        if (finalCode === 0) finalCode = res.exitCode || 1;
        if (res.timedOut) timedOut = true;
        stepSummaries.push(`${step.name} FAIL(${res.exitCode})`);
        failedOutputs.push(`=== 失败步骤: ${step.name} (exit=${res.exitCode}) ===\n${res.output}`);
        if (!continueOnError) break;
      } else if (step.name === "test") {
        const testInfo = parseNodeTestSummary(res.output);
        stepSummaries.push(testInfo ? `test OK (${testInfo})` : "test OK");
      } else if (step.name === "build") {
        stepSummaries.push(`build OK (${getMainJsSummary()})`);
      } else {
        stepSummaries.push(`${step.name} OK`);
      }

      const nextStep = steps[i + 1];
      if (nextStep) {
        writeStatusOnly({
          id,
          action,
          status: "running",
          durationMs: Date.now() - totalStart,
          summary: `${stepSummaries.join(" | ")} | 正在执行 ${nextStep.name}...`,
        });
      }
    }

    const totalMs = Date.now() - totalStart;
    const summaryText = stepSummaries.join(" | ");
    writeStatusAndResponse({
      id,
      action,
      commandLabel: planLabel,
      status: timedOut ? "timeout" : finalCode === 0 ? "success" : "failed",
      exitCode: finalCode,
      durationMs: totalMs,
      summary: summaryText,
      rawOutput: fullSections.join("\n\n"),
      displayOverride:
        finalCode === 0
          ? `[全检通过] ${summaryText}`
          : truncateOutput(filterNoisyStackFrames(cleanTerminalText(failedOutputs.join("\n\n")))),
    });
    console.log(`\n[完成] verify exit=${finalCode} (${totalMs}ms) -> ${summaryText}`);
    return;
  }

  if (action === "ps") {
    const script = typeof params.script === "string"
      ? params.script.trim()
      : typeof params.command === "string"
        ? params.command.trim()
        : "";
    if (!script) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: "ps (empty)",
        status: "rejected",
        exitCode: 1,
        durationMs: 0,
        summary: "拒绝执行：params.script 不能为空",
        rawOutput: "拒绝执行：请在 params.script 或 params.command 中提供 PowerShell 脚本。",
      });
      return;
    }

    let cwd = ROOT_DIR;
    if (params.cwd !== undefined && params.cwd !== null && String(params.cwd).trim() !== "") {
      const requestedCwd = resolve(ROOT_DIR, String(params.cwd).trim());
      if (!existsSync(requestedCwd)) {
        writeStatusAndResponse({
          id,
          action,
          commandLabel: `powershell (invalid cwd: ${params.cwd})`,
          status: "rejected",
          exitCode: 1,
          durationMs: 0,
          summary: `拒绝执行：指定的 cwd 不存在 (${params.cwd})`,
          rawOutput: `拒绝执行：指定的 cwd 目录不存在: ${requestedCwd}`,
        });
        return;
      }
      cwd = requestedCwd;
    }

    if (isDangerousPsCommand(script)) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: `powershell: ${script}`,
        status: "waiting_approval",
        exitCode: null,
        durationMs: 0,
        summary: "触发高危黑名单，等待用户在控制台窗口人工确认 (Y/N)",
        rawOutput: `高危命令需确认:\n${script}`,
      });
      const { approved, timedOut } = await askUserConfirmation("检测到高危 PowerShell 命令，需要确认：", script);
      if (!approved) {
        writeStatusAndResponse({
          id,
          action,
          commandLabel: `powershell: ${script}`,
          status: timedOut ? "timeout" : "rejected",
          exitCode: timedOut ? 124 : 1,
          durationMs: 0,
          summary: timedOut ? "高危 PowerShell 命令等待确认超时" : "用户拒绝了高危 PowerShell 命令",
          rawOutput: timedOut ? "高危 PowerShell 命令等待确认超时，已自动拒绝。" : "用户拒绝了该高危 PowerShell 命令。",
        });
        console.log(timedOut ? "[已超时拒绝] 高危 PowerShell 命令未执行。" : "[已拒绝] 高危 PowerShell 命令未执行。");
        return;
      }
    }

    writeStatusAndResponse({
      id,
      action,
      commandLabel: `powershell: ${script}`,
      status: "running",
      exitCode: null,
      durationMs: 0,
      summary: "正在执行 PowerShell...",
      rawOutput: `正在执行 PowerShell:\n${script}`,
    });

    const res = await runPowerShell(script, timeoutSec, cwd);
    const status = res.timedOut ? "timeout" : res.exitCode === 0 ? "success" : "failed";
    writeStatusAndResponse({
      id,
      action,
      commandLabel: `powershell: ${script.replace(/\s+/g, " ").slice(0, 120)}`,
      status,
      exitCode: res.exitCode,
      durationMs: res.durationMs,
      summary: `ps ${status} (exit=${res.exitCode}, ${res.durationMs}ms)`,
      rawOutput: res.output,
    });
    console.log(`\n[完成] ps exit=${res.exitCode} (${res.durationMs}ms)`);
    return;
  }

  if (action === "git_commit") {
    const rawMsg =
      typeof params.message_b64 === "string" && params.message_b64.trim()
        ? Buffer.from(params.message_b64.trim(), "base64").toString("utf8").trim()
        : typeof params.message === "string"
          ? params.message.trim()
          : "";
    if (!rawMsg) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: "git commit (empty message)",
        status: "rejected",
        exitCode: 1,
        durationMs: 0,
        summary: "git_commit 缺少提交信息 (message / message_b64)",
        rawOutput: "拒绝执行：请提供 params.message 或 params.message_b64。",
      });
      return;
    }
    if (/\?{4,}/.test(rawMsg)) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: "git commit (garbled message)",
        status: "rejected",
        exitCode: 1,
        durationMs: 0,
        summary: "拒绝提交：检测到疑似乱码 (????)，请改用 --file / --b64 / message_b64",
        rawOutput: `拒绝执行：提交信息疑似被终端代码页破坏为问号：\n${rawMsg}`,
      });
      return;
    }

    const stageAll = Boolean(params.all);
    const files = Array.isArray(params.files)
      ? params.files.map((f) => sanitizeRelativeFile(f)).filter(Boolean)
      : [];
    if (Array.isArray(params.files) && files.length !== params.files.length) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: "git commit (invalid files)",
        status: "rejected",
        exitCode: 1,
        durationMs: 0,
        summary: "git_commit 包含非法相对路径",
        rawOutput: `拒绝执行：params.files 包含非法相对路径：${JSON.stringify(params.files)}`,
      });
      return;
    }

    const amend = Boolean(params.amend);
    const label = `git commit${amend ? " --amend" : ""} (${stageAll ? "-A" : files.length > 0 ? `${files.length} files` : "staged"})`;
    writeStatusAndResponse({
      id,
      action,
      commandLabel: label,
      status: "running",
      exitCode: null,
      durationMs: 0,
      summary: `正在执行 ${label}...`,
      rawOutput: "(running)",
    });

    const startedAt = Date.now();
    const outputs = [];
    if (stageAll) {
      const addRes = await runProcess("git", ["add", "-A"], { shell: false, timeoutSec });
      if (addRes.output) outputs.push(addRes.output);
      if (addRes.exitCode !== 0) {
        writeStatusAndResponse({
          id,
          action,
          commandLabel: label,
          status: addRes.timedOut ? "timeout" : "failed",
          exitCode: addRes.exitCode,
          durationMs: Date.now() - startedAt,
          summary: `git add -A FAIL(${addRes.exitCode})`,
          rawOutput: outputs.join("\n"),
        });
        return;
      }
    } else if (files.length > 0) {
      const addRes = await runProcess("git", ["add", "--", ...files], { shell: false, timeoutSec });
      if (addRes.output) outputs.push(addRes.output);
      if (addRes.exitCode !== 0) {
        writeStatusAndResponse({
          id,
          action,
          commandLabel: label,
          status: addRes.timedOut ? "timeout" : "failed",
          exitCode: addRes.exitCode,
          durationMs: Date.now() - startedAt,
          summary: `git add FAIL(${addRes.exitCode})`,
          rawOutput: outputs.join("\n"),
        });
        return;
      }
    }

    const tmpMsgPath = join(CONSOLE_DIR, `.git_commit_msg_${process.pid}.tmp`);
    let commitRes;
    try {
      writeFileSync(tmpMsgPath, rawMsg + "\n", "utf8");
      const commitArgs = ["commit"];
      if (amend) commitArgs.push("--amend");
      commitArgs.push("-F", tmpMsgPath);
      commitRes = await runProcess("git", commitArgs, { shell: false, timeoutSec });
    } finally {
      try {
        if (existsSync(tmpMsgPath)) unlinkSync(tmpMsgPath);
      } catch {
        // Ignore cleanup failure
      }
    }
    if (commitRes.output) outputs.push(commitRes.output);

    if (commitRes.exitCode === 0) {
      const logRes = await runProcess("git", ["log", "-n", "2", "--oneline"], { shell: false, timeoutSec: 15 });
      const stRes = await runProcess("git", ["status", "--short"], { shell: false, timeoutSec: 15 });
      if (logRes.output) outputs.push("---GIT-LOG---\n" + logRes.output.trim());
      if (stRes.output.trim()) outputs.push("---GIT-STATUS---\n" + stRes.output.trim());
    }

    const durationMs = Date.now() - startedAt;
    const status = commitRes.timedOut ? "timeout" : commitRes.exitCode === 0 ? "success" : "failed";
    const firstLogLine = commitRes.exitCode === 0 ? (outputs.find((s) => s.startsWith("---GIT-LOG---"))?.split("\n")[1] || "OK") : `FAIL(${commitRes.exitCode})`;
    writeStatusAndResponse({
      id,
      action,
      commandLabel: label,
      status,
      exitCode: commitRes.exitCode,
      durationMs,
      summary: `git_commit ${firstLogLine} (${durationMs}ms)`,
      rawOutput: outputs.join("\n"),
    });
    console.log(`\n[完成] git_commit exit=${commitRes.exitCode} (${durationMs}ms)`);
    return;
  }

  const commandMap = {
    typecheck: "npm run typecheck",
    test: "npm test",
    lint: "npm run lint",
    build: "npm run build",
    git_info: "git status --short && echo ---GIT-LOG--- && git log -n 15 --oneline",
  };

  let cmd = commandMap[action];

  if (action === "git_diff") {
    const stagedFlag = params.staged ? " --cached" : "";
    if (params.file) {
      const safeFile = sanitizeRelativeFile(params.file);
      if (!safeFile) {
        writeStatusAndResponse({
          id,
          action,
          commandLabel: "git diff (invalid file)",
          status: "rejected",
          exitCode: 1,
          durationMs: 0,
          summary: `非法相对路径: ${params.file}`,
          rawOutput: `拒绝执行：非法的相对路径参数 "${params.file}"`,
        });
        return;
      }
      cmd = `git diff${stagedFlag} -- "${safeFile}"`;
    } else {
      cmd = `git diff${stagedFlag} --stat`;
    }
  } else if (action === "deploy_pc") {
    const skipFlag = params.skip_build ? " --skip-build" : "";
    cmd = `"${join(ROOT_DIR, "tools", "deploy_pc.bat")}" --no-pause${skipFlag}`;
  } else if (action === "custom") {
    const rawCmd = typeof params.command === "string" ? params.command.trim() : "";
    if (!rawCmd) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: "custom (empty)",
        status: "rejected",
        exitCode: 1,
        durationMs: 0,
        summary: "params.command 不能为空",
        rawOutput: "拒绝执行：params.command 不能为空。",
      });
      return;
    }
    writeStatusAndResponse({
      id,
      action,
      commandLabel: rawCmd,
      status: "waiting_approval",
      exitCode: null,
      durationMs: 0,
      summary: "等待用户在控制台窗口人工确认 (Y/N)",
      rawOutput: `等待确认:\n${rawCmd}`,
    });
    const { approved, timedOut } = await askUserConfirmation("Gemini 请求执行自定义命令：", rawCmd);
    if (!approved) {
      writeStatusAndResponse({
        id,
        action,
        commandLabel: rawCmd,
        status: timedOut ? "timeout" : "rejected",
        exitCode: timedOut ? 124 : 1,
        durationMs: 0,
        summary: timedOut ? "自定义命令等待确认超时" : "用户拒绝了自定义命令",
        rawOutput: timedOut ? "自定义命令等待确认超时，已自动拒绝。" : "用户拒绝了该自定义命令。",
      });
      console.log(timedOut ? "[已超时拒绝] 自定义命令未执行。" : "[已拒绝] 自定义命令未执行。");
      return;
    }
    cmd = rawCmd;
  }

  if (!cmd) {
    writeStatusAndResponse({
      id,
      action,
      commandLabel: "unknown",
      status: "rejected",
      exitCode: 1,
      durationMs: 0,
      summary: `未知 action: ${action || "(空，请使用 action 而非 cmd)"}`,
      rawOutput: `未知的 action: "${action}"。可用: ping, restart, batch, history, typecheck, test, lint, build, verify, git_info, git_diff, git_commit, deploy_pc, obs_status, obs_launch, obs_reload, obs_inspect, obs_shot, obs_eval, obs_run, obs_cmd, obs_clean, ps, custom`,
    });
    console.log(`[拒绝] 未知 action: ${action}`);
    return;
  }

  writeStatusAndResponse({
    id,
    action,
    commandLabel: cmd,
    status: "running",
    exitCode: null,
    durationMs: 0,
    summary: `正在执行 ${action}...`,
    rawOutput: `正在执行: ${cmd} ...`,
  });

  const res = action === "lint" ? await runLintJson(timeoutSec) : await runShellCommand(cmd, timeoutSec);
  let status = res.timedOut ? "timeout" : res.exitCode === 0 ? "success" : "failed";
  let exitCode = res.exitCode;
  let summary = `${action} ${status} (exit=${res.exitCode}, ${res.durationMs}ms)`;
  let displayOverride = null;

  if (action === "lint") {
    const lintEval = evaluateLintResult(res);
    status = res.timedOut ? "timeout" : lintEval.ok ? "success" : "failed";
    exitCode = lintEval.exitCode;
    summary = lintEval.summary;
    if (lintEval.ok) {
      displayOverride = `[lint 通过] ${lintEval.summary}`;
    } else if (lintEval.unexpectedDiagnostics.length > 0) {
      displayOverride = lintEval.unexpectedDiagnostics.join("\n");
    }
  } else if (status === "success") {
    if (action === "test") {
      const testInfo = parseNodeTestSummary(res.output);
      summary = testInfo ? `test OK (${testInfo}, ${res.durationMs}ms)` : summary;
      if (testInfo) displayOverride = `[单测通过] ${testInfo} (完整日志见 last_full.log)`;
    } else if (action === "build") {
      const artifact = getMainJsSummary();
      summary = `build OK (${artifact}, ${res.durationMs}ms)`;
      displayOverride = `[构建通过] ${artifact}`;
    } else if (action === "typecheck") {
      summary = `${action} OK (${res.durationMs}ms)`;
      displayOverride = `[${action} 通过] 零报错 (${res.durationMs}ms)`;
    }
  }

  writeStatusAndResponse({
    id,
    action,
    commandLabel: cmd,
    status,
    exitCode,
    durationMs: res.durationMs,
    summary,
    rawOutput: res.output,
    displayOverride,
  });
  console.log(`\n[完成] ${action} exit=${res.exitCode} (${res.durationMs}ms)`);
}

function reportInvalidRequestIfStable(reason, st) {
  const ageMs = Date.now() - st.mtimeMs;
  if (ageMs < INVALID_JSON_GRACE_MS) return;
  const key = `${st.mtimeMs}:${st.size}:${reason}`;
  if (key === lastInvalidRequestKey) return;
  lastInvalidRequestKey = key;
  writeStatusAndResponse({
    id: `invalid-${Math.floor(st.mtimeMs)}`,
    action: "invalid_request",
    commandLabel: "request.json validation",
    status: "rejected",
    exitCode: 1,
    durationMs: 0,
    summary: `request.json 格式错误: ${reason}`,
    rawOutput: `无法解析 tools/gemini-console/request.json：${reason}\n请检查 JSON 语法及非空字符串字段 id。`,
  });
  console.log(`[拒绝] request.json 格式错误: ${reason}`);
}

async function checkRequestFile() {
  if (isRunning) {
    pendingRecheck = true;
    return;
  }
  if (!existsSync(REQUEST_PATH)) return;

  let st;
  let req;
  try {
    st = statSync(REQUEST_PATH);
    const raw = readFileSync(REQUEST_PATH, "utf8").trim();
    if (!raw) return;
    req = JSON.parse(raw);
  } catch (err) {
    if (st) reportInvalidRequestIfStable(err?.message || "JSON parse error", st);
    return;
  }

  if (!req || typeof req.id !== "string" || !req.id.trim()) {
    reportInvalidRequestIfStable("缺少非空字符串字段 id", st);
    return;
  }
  lastInvalidRequestKey = "";
  if (req.id === lastHandledId) return;

  isRunning = true;
  saveLastHandledId(req.id);
  try {
    await executeAction(req);
  } catch (err) {
    writeStatusAndResponse({
      id: req.id,
      action: String(req.action || "unknown"),
      commandLabel: "internal-error",
      status: "failed",
      exitCode: 1,
      durationMs: 0,
      summary: `Bridge 内部异常: ${err?.message || err}`,
      rawOutput: `Bridge 内部异常: ${err?.stack || err}`,
    });
  } finally {
    isRunning = false;
    if (pendingRecheck) {
      pendingRecheck = false;
      setTimeout(checkRequestFile, 40);
    }
  }
}

function scheduleCheck() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(checkRequestFile, DEBOUNCE_MS);
}

function finalizePendingRestartStatus() {
  try {
    if (!existsSync(STATUS_PATH)) return;
    const prev = JSON.parse(readFileSync(STATUS_PATH, "utf8"));
    if (prev?.action === "restart" && prev?.status === "restarting" && typeof prev?.request_id === "string") {
      const startedAt = Date.parse(prev.updated_at || "");
      const elapsedMs = Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : 0;
      writeStatusAndResponse({
        id: prev.request_id,
        action: "restart",
        commandLabel: "internal:restart",
        status: "success",
        exitCode: 0,
        durationMs: elapsedMs,
        summary: `restart OK -> Bridge v${BRIDGE_VERSION} (PID=${process.pid}, Node ${process.version})`,
        rawOutput: `控制台已原地重启至 v${BRIDGE_VERSION}\nPID: ${process.pid}\nNode: ${process.version}`,
      });
      console.log(`[重启完成] 已原地切换至 Bridge v${BRIDGE_VERSION} (PID=${process.pid}, ${elapsedMs}ms)`);
    }
  } catch {
    // Ignore invalid previous status
  }
}

function bootstrap() {
  mkdirSync(CONSOLE_DIR, { recursive: true });
  acquireInstanceLock();
  setConsoleTitle("Gemini Indirect Console - Struct-LaTeX");

  if (!existsSync(REQUEST_PATH)) {
    atomicWrite(
      REQUEST_PATH,
      JSON.stringify({ id: "init-000", action: "noop", params: {} }, null, 2) + "\n"
    );
  }
  if (!lastHandledId) {
    try {
      const initial = JSON.parse(readFileSync(REQUEST_PATH, "utf8"));
      if (initial?.id === "init-000") saveLastHandledId("init-000");
    } catch {
      // ignore
    }
  }

  console.log("==================================================");
  console.log(`  Gemini 间接控制台 v${BRIDGE_VERSION} (Struct-LaTeX Bridge)`);
  console.log("==================================================");
  console.log(`项目目录: ${ROOT_DIR}`);
  console.log(`PowerShell: ${PS_EXE} (${PS_INFO.isPwsh7 ? "7.x" : "5.1"})`);
  console.log(`监听文件: ${REQUEST_PATH}`);
  console.log(`状态摘要: ${STATUS_PATH}`);
  console.log(`详细输出: ${RESPONSE_PATH}`);
  console.log(`审计记录: ${HISTORY_PATH}`);
  console.log("预设动作: ping, restart, batch, history, typecheck, test, lint, build, verify, git_info, git_diff, git_commit, deploy_pc");
  console.log("真机调试: obs_status, obs_launch, obs_reload, obs_inspect, obs_shot, obs_run, obs_cmd, obs_clean");
  console.log("通用通道: ps (优先 pwsh 7.x 免确认 + 高危黑名单拦截), custom (强制人工确认)");
  console.log("按 Ctrl+C 可随时停止。等待 Gemini 写入指令...\n");

  finalizePendingRestartStatus();

  watch(CONSOLE_DIR, (_eventType, filename) => {
    if (!filename || filename === "request.json") {
      scheduleCheck();
    }
  });

  setInterval(checkRequestFile, POLL_INTERVAL_MS);
  checkRequestFile();
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(BRIDGE_PATH);

if (isDirectRun) {
  bootstrap();
}
