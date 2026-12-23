import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { acquireLockFile, DEFAULT_MAX_STALE_MS, releaseLockFile } from "./lock.mjs";

const CALL_PATH = fileURLToPath(import.meta.url);
const CONSOLE_DIR = dirname(CALL_PATH);
const REQUEST_PATH = join(CONSOLE_DIR, "request.json");
const STATUS_PATH = join(CONSOLE_DIR, "status.json");
const RESPONSE_PATH = join(CONSOLE_DIR, "response.md");
const CALL_LOCK_PATH = join(CONSOLE_DIR, "call.lock");
const POLL_MS = 120;
export const STALE_LOCK_MS = DEFAULT_MAX_STALE_MS;
const TERMINAL_STATUSES = new Set([
  "success",
  "failed",
  "timeout",
  "rejected",
  "waiting_approval",
]);

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function acquireCallLock(requestId, deadline) {
  while (Date.now() <= deadline) {
    const res = acquireLockFile(CALL_LOCK_PATH, { id: requestId }, { maxStaleMs: STALE_LOCK_MS });
    if (res.acquired) return true;
    await sleep(POLL_MS);
  }
  return false;
}

function releaseCallLock(requestId) {
  releaseLockFile(CALL_LOCK_PATH, (meta) => meta?.id === requestId || meta?.pid === process.pid);
}

function makeId(action) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rand = Math.random().toString(36).slice(2, 6);
  const safeAction = String(action || "req").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20) || "req";
  return `${stamp}-${safeAction}-${rand}`;
}

function atomicWrite(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, filePath);
  } catch {
    writeFileSync(filePath, content, "utf8");
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export const ACTION_PARAM_SCHEMAS = {
  verify: { deploy: "boolean", continue_on_error: "boolean", skip: "string[]", only: "string[]" },
  history: { limit: "number" },
  git_diff: { file: "string", staged: "boolean" },
  git_commit: { message: "string", message_b64: "string", all: "boolean", amend: "boolean", files: "string[]" },
  deploy_pc: { skip_build: "boolean" },
  obs_launch: { restart: "boolean" },
  obs_reload: { skip_build: "boolean" },
  obs_inspect: { no_syntax: "boolean", brief: "boolean" },
  obs_shot: { selector: "string", full: "boolean", freeze_caret: "boolean", out: "string" },
  obs_eval: { expr: "string" },
  obs_run: { file: "string", scenario: "string" },
  obs_cmd: { args: "string[]" },
  ps: { script: "string", command: "string", cwd: "string" },
  custom: { command: "string" },
  batch: { stop_on_error: "boolean" },
};

export function coerceParam(action, key, raw) {
  const type = ACTION_PARAM_SCHEMAS[action]?.[key] ?? "string";
  if (type === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    throw new Error(`参数 ${action}.${key} 需要布尔值 true/false，收到: ${raw}`);
  }
  if (type === "number") {
    const n = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(n)) {
      throw new Error(`参数 ${action}.${key} 需要数值，收到: ${raw}`);
    }
    return n;
  }
  if (type === "string[]") {
    return raw.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return raw;
}

const GARBLED_QUESTION_RUN_RE = /\?{4,}/;

export function parseArgs(argv) {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    console.error(
      "Usage:\n" +
        "  node tools/gemini-console/call.mjs <action> [key=value ...] [timeout_sec]\n" +
        "  node tools/gemini-console/call.mjs --file <utf8_json_path> [--delete]\n" +
        "  node tools/gemini-console/call.mjs --b64 <base64_utf8_json>\n" +
        "  node tools/gemini-console/call.mjs --stdin [--allow-question-marks]\n" +
        "  node tools/gemini-console/call.mjs --json '<request_json>'"
    );
    process.exit(1);
  }

  const allowQuestionMarks = argv.includes("--allow-question-marks");
  const filteredArgv = argv.filter((a) => a !== "--allow-question-marks");

  let req;
  if (filteredArgv[0] === "--file") {
    const filePath = filteredArgv[1];
    if (!filePath) throw new Error("--file 需要提供 UTF-8 JSON 文件路径");
    const shouldDelete = filteredArgv.includes("--delete");
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").trim();
    if (shouldDelete) {
      try {
        unlinkSync(filePath);
      } catch {
        // ignore cleanup error
      }
    }
    req = JSON.parse(raw);
  } else if (filteredArgv[0] === "--b64") {
    if (!filteredArgv[1]) throw new Error("--b64 需要提供 UTF-8 Base64 字符串参数");
    const raw = Buffer.from(filteredArgv[1], "base64").toString("utf8").trim();
    req = JSON.parse(raw);
  } else if (filteredArgv[0] === "--stdin") {
    const raw = readFileSync(0, "utf8").replace(/^\uFEFF/, "").trim();
    if (!allowQuestionMarks && GARBLED_QUESTION_RUN_RE.test(raw)) {
      throw new Error(
        "检测到 --stdin 内容包含连续 ????（Windows PowerShell 5.1 管道默认 ASCII 会破坏中文）。" +
          "请改用 --file <utf8.json> --delete、--b64 <base64>、git_commit 预设动作，或先设置 $OutputEncoding=[System.Text.Encoding]::UTF8。"
      );
    }
    req = JSON.parse(raw);
  } else if (filteredArgv[0] === "--json") {
    if (!filteredArgv[1]) throw new Error("--json 需要提供 JSON 字符串参数");
    if (!allowQuestionMarks && GARBLED_QUESTION_RUN_RE.test(filteredArgv[1])) {
      throw new Error(
        "检测到 --json 内容包含连续 ????（可能被终端代码页破坏中文）。请改用 --file 或 --b64。"
      );
    }
    req = JSON.parse(filteredArgv[1]);
  } else {
    const action = filteredArgv[0];
    let params = {};
    let timeoutSec = 90;
    const rest = filteredArgv.slice(1);
    if (rest.length > 0 && rest[0].trim().startsWith("{")) {
      params = JSON.parse(rest[0]);
      if (rest[1] !== undefined && /^\d+$/.test(rest[1])) {
        timeoutSec = Number(rest[1]);
      }
    } else {
      for (const token of rest) {
        if (/^\d+$/.test(token)) {
          timeoutSec = Number(token);
        } else if (token.includes("=")) {
          const idx = token.indexOf("=");
          const k = token.slice(0, idx).trim();
          const v = token.slice(idx + 1);
          if (k === "timeout_sec") {
            timeoutSec = Number(v) || timeoutSec;
          } else if (k) {
            params[k] = coerceParam(action, k, v);
          }
        }
      }
    }
    req = { action, params, timeout_sec: timeoutSec };
  }

  if (!req || typeof req !== "object" || typeof req.action !== "string" || !req.action.trim()) {
    throw new Error("请求必须包含非空字符串 action");
  }
  const id = typeof req.id === "string" && req.id.trim() ? req.id.trim() : makeId(req.action);
  const timeoutSec = Math.max(5, Math.min(Number(req.timeout_sec) || 90, 300));
  return {
    id,
    action: req.action.trim(),
    params: req.params && typeof req.params === "object" ? req.params : {},
    timeout_sec: timeoutSec,
  };
}

async function main() {
  let req;
  try {
    req = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[call.mjs] 参数解析失败: ${err?.message || err}`);
    process.exit(1);
  }

  const waitSec = Math.min(req.timeout_sec + 10, 310);
  const deadline = Date.now() + waitSec * 1000;
  const acquired = await acquireCallLock(req.id, deadline);
  if (!acquired) {
    console.error(JSON.stringify({ error: `call.lock wait timeout for request_id=${req.id}` }, null, 2));
    process.exit(124);
  }

  const onSignal = () => {
    releaseCallLock(req.id);
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  let exitCode = 124;
  let lastStatus = null;
  try {
    atomicWrite(REQUEST_PATH, JSON.stringify(req, null, 2) + "\n");

    while (Date.now() <= deadline) {
      const st = readJsonSafe(STATUS_PATH);
      if (st) {
        lastStatus = st;
        if (st.request_id === req.id && TERMINAL_STATUSES.has(st.status)) {
          console.log(JSON.stringify(st, null, 2));
          if (st.need_read_response && existsSync(RESPONSE_PATH)) {
            console.log("\n--- RESPONSE.MD ---");
            console.log(readFileSync(RESPONSE_PATH, "utf8").trimEnd());
          }
          if (st.status === "success") exitCode = 0;
          else if (st.status === "waiting_approval") exitCode = 2;
          else exitCode = 1;
          return;
        }
      }
      await sleep(POLL_MS);
    }

    console.error(
      JSON.stringify(
        {
          error: `wait timeout after ${waitSec}s for request_id=${req.id} (控制台可能未启动)`,
          last_status: lastStatus,
        },
        null,
        2
      )
    );
  } finally {
    releaseCallLock(req.id);
    process.exit(exitCode);
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(CALL_PATH);

if (isDirectRun) {
  main();
}
