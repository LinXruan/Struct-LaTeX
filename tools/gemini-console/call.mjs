import { closeSync, existsSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const CONSOLE_DIR = dirname(fileURLToPath(import.meta.url));
const REQUEST_PATH = join(CONSOLE_DIR, "request.json");
const STATUS_PATH = join(CONSOLE_DIR, "status.json");
const RESPONSE_PATH = join(CONSOLE_DIR, "response.md");
const CALL_LOCK_PATH = join(CONSOLE_DIR, "call.lock");
const POLL_MS = 120;
const STALE_LOCK_MS = 180_000;
const TERMINAL_STATUSES = new Set([
  "success",
  "failed",
  "timeout",
  "rejected",
  "waiting_approval",
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function tryClearStaleLock() {
  try {
    if (!existsSync(CALL_LOCK_PATH)) return;
    const raw = readJsonSafe(CALL_LOCK_PATH);
    const st = statSync(CALL_LOCK_PATH);
    const expired = Date.now() - st.mtimeMs > STALE_LOCK_MS;
    const deadOwner = raw?.pid ? !isPidAlive(Number(raw.pid)) : expired;
    if (expired || deadOwner) {
      unlinkSync(CALL_LOCK_PATH);
    }
  } catch {
    // ignore race
  }
}

async function acquireCallLock(requestId, deadline) {
  while (Date.now() <= deadline) {
    try {
      const fd = openSync(CALL_LOCK_PATH, "wx");
      try {
        writeFileSync(
          fd,
          JSON.stringify({ pid: process.pid, id: requestId, createdAt: new Date().toISOString() }) + "\n",
          "utf8"
        );
      } finally {
        closeSync(fd);
      }
      return true;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      tryClearStaleLock();
      await sleep(POLL_MS);
    }
  }
  return false;
}

function releaseCallLock(requestId) {
  try {
    const raw = readJsonSafe(CALL_LOCK_PATH);
    if (!raw || raw.id === requestId || raw.pid === process.pid) {
      if (existsSync(CALL_LOCK_PATH)) unlinkSync(CALL_LOCK_PATH);
    }
  } catch {
    // ignore
  }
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

function coerceValue(key, raw) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  if (key === "skip" || key === "only" || key === "args") {
    return raw.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return raw;
}

function parseArgs(argv) {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    console.error(
      "Usage:\n" +
        "  node tools/gemini-console/call.mjs <action> [key=value ...] [timeout_sec]\n" +
        "  node tools/gemini-console/call.mjs --stdin   (recommended on Windows PowerShell for JSON/batch)\n" +
        "  node tools/gemini-console/call.mjs --json '<request_json>'"
    );
    process.exit(1);
  }

  let req;
  if (argv[0] === "--stdin") {
    const raw = readFileSync(0, "utf8").trim();
    req = JSON.parse(raw);
  } else if (argv[0] === "--json") {
    if (!argv[1]) throw new Error("--json 需要提供 JSON 字符串参数");
    req = JSON.parse(argv[1]);
  } else {
    const action = argv[0];
    let params = {};
    let timeoutSec = 90;
    const rest = argv.slice(1);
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
            params[k] = coerceValue(k, v);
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

main();
