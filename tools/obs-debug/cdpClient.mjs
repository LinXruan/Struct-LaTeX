import { DEFAULT_HOST, DEFAULT_PORT } from "./config.mjs";

const MAX_CAPTURED_ERRORS = 100;

export function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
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

/**
 * Strictly selects Obsidian page targets (`app://obsidian.md*`).
 * Never falls back to arbitrary Chrome/Electron pages sharing the debug port.
 */
export function listObsidianPageTargets(targets) {
  return (targets || []).filter(
    (t) =>
      t &&
      t.type === "page" &&
      Boolean(t.webSocketDebuggerUrl) &&
      String(t.url || "").startsWith("app://obsidian.md")
  );
}

export function findObsidianTarget(targets) {
  return listObsidianPageTargets(targets)[0] || null;
}

/**
 * Minimal zero-dependency Chrome DevTools Protocol client built on Node native WebSocket.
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
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`连接 CDP WebSocket 超时: ${wsUrl}`));
      }, timeoutMs);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolvePromise();
        },
        { once: true }
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error(`连接 CDP WebSocket 失败: ${wsUrl}`));
        },
        { once: true }
      );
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
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时: ${method} (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async enableRuntimeCapture() {
    await this.send("Runtime.enable");
  }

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
