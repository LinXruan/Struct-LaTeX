import { existsSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const CONSOLE_DIR = dirname(fileURLToPath(import.meta.url));
const STATUS_PATH = join(CONSOLE_DIR, "status.json");
const RESPONSE_PATH = join(CONSOLE_DIR, "response.md");
const POLL_MS = 150;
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

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

async function main() {
  const requestId = process.argv[2];
  const timeoutSec = Math.max(1, Math.min(Number(process.argv[3]) || 90, 300));
  if (!requestId) {
    console.error("Usage: node tools/gemini-console/wait.mjs <request_id> [timeout_sec]");
    process.exit(1);
  }

  const deadline = Date.now() + timeoutSec * 1000;
  let lastStatus = null;

  while (Date.now() <= deadline) {
    const st = readJsonSafe(STATUS_PATH);
    if (st) {
      lastStatus = st;
      if (st.request_id === requestId && TERMINAL_STATUSES.has(st.status)) {
        console.log(JSON.stringify(st, null, 2));
        if (st.need_read_response && existsSync(RESPONSE_PATH)) {
          console.log("\n--- RESPONSE.MD ---");
          console.log(readFileSync(RESPONSE_PATH, "utf8").trimEnd());
        }
        if (st.status === "success") process.exit(0);
        if (st.status === "waiting_approval") process.exit(2);
        process.exit(1);
      }
    }
    await sleep(POLL_MS);
  }

  console.error(
    JSON.stringify(
      {
        error: `wait timeout after ${timeoutSec}s for request_id=${requestId}`,
        last_status: lastStatus,
      },
      null,
      2
    )
  );
  process.exit(124);
}

main();
