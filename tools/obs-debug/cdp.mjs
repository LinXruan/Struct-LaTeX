import { existsSync } from "fs";
import { spawn, spawnSync } from "child_process";
import { DEFAULT_HOST, DEFAULT_PORT, OBSIDIAN_EXE } from "./config.mjs";

const MAX_CAPTURED_ERRORS = 100;
const OBSIDIAN_ANTI_OCCLUSION_FLAGS = [
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--disable-features=CalculateNativeWinOcclusion",
];

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Captures the current Windows foreground window handle so launching Obsidian
 * can immediately hand foreground focus back to the user's active window.
 */
function captureForegroundHwndWin32() {
  if (process.platform !== "win32") return null;
  const ps = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class W { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }'",
    "[W]::GetForegroundWindow().ToInt64()",
  ].join("; ");
  const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 3000,
  });
  const num = Number((res.stdout || "").trim());
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * Lowers Obsidian's Z-order behind other windows and restores the user's previous
 * foreground window on Windows so automated launches never steal focus.
 */
function restoreForegroundWindowWin32(prevHwnd) {
  if (process.platform !== "win32" || !prevHwnd) return false;
  const ps = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class W { [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags); }'",
    "Get-Process Obsidian -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void][W]::SetWindowPos($_.MainWindowHandle, [IntPtr]1, 0, 0, 0, 0, 0x0013) }",
    `[void][W]::SetForegroundWindow([IntPtr]${prevHwnd})`,
  ].join("; ");
  const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 3000,
  });
  return res.status === 0;
}

export async function listTargets(port = DEFAULT_PORT, host = DEFAULT_HOST) {
  const url = `http://${host}:${port}/json/list`;
  const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
  if (!res.ok) {
    throw new Error(`CDP HTTP ${res.status} from ${url}`);
  }
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

export function findObsidianTarget(targets) {
  const pages = (targets || []).filter(
    (t) => t && t.type === "page" && t.webSocketDebuggerUrl && !String(t.url || "").startsWith("devtools://")
  );
  if (pages.length === 0) return null;
  const preferred = pages.find((t) => String(t.url || "").startsWith("app://obsidian.md"));
  return preferred || pages[0];
}

export function isObsidianProcessRunning() {
  if (process.platform === "win32") {
    const res = spawnSync("tasklist", ["/FI", "IMAGENAME eq Obsidian.exe", "/FO", "CSV", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
    });
    return /"Obsidian\.exe"/i.test(res.stdout || "");
  }
  const exactName = process.platform === "darwin" ? "Obsidian" : "obsidian";
  const res = spawnSync("pgrep", ["-x", exactName], { encoding: "utf8" });
  return res.status === 0;
}

function stopObsidianProcesses() {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/IM", "Obsidian.exe", "/T", "/F"], { windowsHide: true });
    return;
  }
  const exactName = process.platform === "darwin" ? "Obsidian" : "obsidian";
  spawnSync("pkill", ["-x", exactName], { windowsHide: true });
}

export async function connectObsidianCdp({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  captureRuntime = true,
  retries = 2,
} = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const targets = await listTargets(port, host);
      const target = findObsidianTarget(targets);
      if (!target) {
        throw new Error(`未在 ${host}:${port} 找到 Obsidian 页面 target`);
      }
      const client = await CdpClient.connect(target.webSocketDebuggerUrl);
      if (captureRuntime) {
        await client.enableRuntimeCapture();
      }
      return { client, target };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(250);
    }
  }
  throw lastErr;
}

export async function launchObsidianDebug({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  obsidianExe = OBSIDIAN_EXE,
  restart = false,
  waitMs = 25000,
} = {}) {
  try {
    const targets = await listTargets(port, host);
    const existing = findObsidianTarget(targets);
    if (existing && !restart) {
      return { alreadyRunning: true, restarted: false, port, targetUrl: existing.url };
    }
  } catch {
    // Debug port is not open yet
  }

  if (isObsidianProcessRunning()) {
    if (!restart) {
      throw new Error(
        `检测到已有普通 Obsidian 进程运行但未开启调试端口 ${port}；请先关闭 Obsidian，或显式传入 --restart 重启。`
      );
    }
    stopObsidianProcesses();
    await sleep(1200);
  }

  if (!existsSync(obsidianExe)) {
    throw new Error(`未找到 Obsidian 可执行文件: ${obsidianExe}（可通过环境变量 OBSIDIAN_EXE 指定）`);
  }

  const prevHwnd = captureForegroundHwndWin32();
  const child = spawn(
    obsidianExe,
    [
      `--remote-debugging-port=${port}`,
      `--remote-debugging-address=${host}`,
      ...OBSIDIAN_ANTI_OCCLUSION_FLAGS,
    ],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    }
  );
  child.unref();

  const deadline = Date.now() + waitMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    await sleep(450);
    try {
      const { client, target } = await connectObsidianCdp({
        port,
        host,
        captureRuntime: false,
        retries: 0,
      });
      try {
        const ready = await client.evalJs(
          "Boolean(window.app && window.app.workspace && window.app.workspace.layoutReady)"
        );
        if (ready) {
          const focusRestored = restoreForegroundWindowWin32(prevHwnd);
          return {
            alreadyRunning: false,
            restarted: restart,
            port,
            targetUrl: target.url,
            pid: child.pid,
            focusRestored,
          };
        }
      } finally {
        client.close();
      }
    } catch (err) {
      lastErr = err;
    }
  }

  throw new Error(
    `等待 Obsidian 调试端口 ${port} 就绪超时 (${waitMs}ms)${lastErr ? `: ${lastErr.message}` : ""}`
  );
}

/**
 * Minimal zero-dependency Chrome DevTools Protocol client built on Node 24 WebSocket.
 */
export class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.runtimeErrors = [];
    this.consoleWarnings = [];
    this.closed = false;

    ws.addEventListener("message", (event) => this.handleMessage(event.data));
    ws.addEventListener("close", () => this.handleClose(new Error("CDP WebSocket closed")));
    ws.addEventListener("error", () => this.handleClose(new Error("CDP WebSocket error")));
  }

  static async connect(wsUrl, timeoutMs = 5000) {
    if (typeof WebSocket === "undefined") {
      throw new Error("当前 Node 版本不支持原生 WebSocket（需要 Node 22+）");
    }
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`连接 CDP WebSocket 超时: ${wsUrl}`));
      }, timeoutMs);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error(`连接 CDP WebSocket 失败: ${wsUrl}`));
      }, { once: true });
    });
    return new CdpClient(ws);
  }

  handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.id) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method === "Runtime.consoleAPICalled") {
      this.recordConsoleEvent(msg.params);
    } else if (msg.method === "Runtime.exceptionThrown") {
      this.recordExceptionEvent(msg.params);
    }
  }

  recordConsoleEvent(params) {
    const type = params?.type;
    if (type !== "error" && type !== "warning") return;
    const text = (params.args || [])
      .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type || ""))
      .join(" ")
      .slice(0, 600);
    const entry = { kind: type, text, ts: Date.now() };
    if (type === "error") {
      this.runtimeErrors.push(entry);
      if (this.runtimeErrors.length > MAX_CAPTURED_ERRORS) this.runtimeErrors.shift();
    } else {
      this.consoleWarnings.push(entry);
      if (this.consoleWarnings.length > MAX_CAPTURED_ERRORS) this.consoleWarnings.shift();
    }
  }

  recordExceptionEvent(params) {
    const detail = params?.exceptionDetails || {};
    const text = (
      detail.exception?.description ||
      detail.text ||
      "Uncaught exception"
    ).slice(0, 800);
    this.runtimeErrors.push({
      kind: "exception",
      text,
      url: detail.url || "",
      line: detail.lineNumber ?? null,
      ts: Date.now(),
    });
    if (this.runtimeErrors.length > MAX_CAPTURED_ERRORS) this.runtimeErrors.shift();
  }

  handleClose(err) {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (this.closed) return Promise.reject(new Error("CDP 连接已关闭"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时: ${method} (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async enableRuntimeCapture() {
    await this.send("Runtime.enable");
  }

  /**
   * Emulates page focus and visibility via CDP so backgrounded Electron windows keep
   * `document.hasFocus() === true` without stealing OS foreground focus.
   */
  async setFocusEmulation(enabled) {
    try {
      await this.send("Emulation.setFocusEmulationEnabled", { enabled: Boolean(enabled) });
      return { ok: true, enabled: Boolean(enabled) };
    } catch (err) {
      return { ok: false, enabled: Boolean(enabled), error: err?.message || String(err) };
    }
  }

  getCapturedErrors() {
    return this.runtimeErrors.slice();
  }

  getCapturedWarnings() {
    return this.consoleWarnings.slice();
  }

  clearCapturedErrors() {
    this.runtimeErrors.length = 0;
    this.consoleWarnings.length = 0;
  }

  async evalJs(expression, { awaitPromise = true, timeoutMs = 15000 } = {}) {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        returnByValue: true,
        awaitPromise,
        userGesture: false,
      },
      timeoutMs
    );
    if (res?.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        "Runtime.evaluate exception";
      throw new Error(desc);
    }
    return res?.result?.value;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // ignore
    }
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("CDP 连接已关闭"));
    }
    this.pending.clear();
  }
}
