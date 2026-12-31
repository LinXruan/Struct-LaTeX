import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { spawn, spawnSync } from "child_process";
import { dirname, join, resolve } from "path";
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_VAULT_PATH,
  ISOLATED_PROFILE_DIR,
  ISOLATED_STATE_FILE,
  ISOLATED_VAULT_ID,
  OBSIDIAN_EXE,
  PLUGIN_ID,
  isAllowedVaultPath,
  normalizeVaultPath,
  resolveSystemObsidianAppDataDir,
} from "./config.mjs";

const MAX_CAPTURED_ERRORS = 100;
const OBSIDIAN_ANTI_OCCLUSION_FLAGS = [
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--disable-features=CalculateNativeWinOcclusion",
];

export function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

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

function captureObsidianWindowHandlesWin32() {
  if (process.platform !== "win32") return [];
  const ps =
    "Get-Process Obsidian -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.MainWindowHandle.ToInt64() }";
  const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 3000,
  });
  return (res.stdout || "")
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
}

/**
 * Lowers ONLY newly spawned isolated Obsidian windows behind other windows and restores
 * the user's previous foreground window so their own Obsidian window is never disturbed.
 */
function restoreForegroundWindowWin32(prevHwnd, existingHandles = []) {
  if (process.platform !== "win32" || !prevHwnd) return false;
  const ignoreList = existingHandles.filter((n) => Number.isFinite(n) && n > 0).join(",");
  const ps = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class W { [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags); }'",
    `$ignore = @(${ignoreList})`,
    "Get-Process Obsidian -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and ($ignore -notcontains $_.MainWindowHandle.ToInt64()) } | ForEach-Object { [void][W]::SetWindowPos($_.MainWindowHandle, [IntPtr]1, 0, 0, 0, 0, 0x0013) }",
    `[void][W]::SetForegroundWindow([IntPtr]${prevHwnd})`,
  ].join("; ");
  const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 3000,
  });
  return res.status === 0;
}

export function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function killPidTree(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  if (process.platform === "win32") {
    const res = spawnSync("taskkill", ["/PID", String(num), "/T", "/F"], { windowsHide: true });
    return res.status === 0;
  }
  try {
    process.kill(num, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

export function readIsolatedState(stateFile = ISOLATED_STATE_FILE) {
  if (!existsSync(stateFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(stateFile, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeIsolatedState(state, stateFile = ISOLATED_STATE_FILE) {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function clearIsolatedState(stateFile = ISOLATED_STATE_FILE) {
  try {
    if (existsSync(stateFile)) rmSync(stateFile, { force: true });
  } catch {
    // Ignore cleanup error
  }
}

/**
 * Prepares a persistent isolated Obsidian `--user-data-dir` bound strictly to `vaultPath`
 * and mirrors the latest `obsidian-*.asar` bundle from the system AppData folder so the
 * isolated instance runs the exact same Obsidian version as the user's installation.
 */
export function prepareIsolatedProfileDir({
  profileDir = ISOLATED_PROFILE_DIR,
  vaultPath = DEFAULT_VAULT_PATH,
  systemAppDataDir = resolveSystemObsidianAppDataDir(),
  vaultId = ISOLATED_VAULT_ID,
} = {}) {
  const resolvedVault = resolve(vaultPath);
  mkdirSync(profileDir, { recursive: true });

  const cfgPath = join(profileDir, "obsidian.json");
  let existingTs = Date.now();
  if (existsSync(cfgPath)) {
    try {
      const existing = JSON.parse(readFileSync(cfgPath, "utf8"));
      const entry = existing?.vaults?.[vaultId];
      if (entry && normalizeVaultPath(entry.path) === normalizeVaultPath(resolvedVault) && typeof entry.ts === "number") {
        existingTs = entry.ts;
      }
    } catch {
      // Rewrite malformed config cleanly
    }
  }
  const obsidianJson = {
    vaults: {
      [vaultId]: {
        path: resolvedVault,
        ts: existingTs,
        open: true,
      },
    },
  };
  writeFileSync(cfgPath, JSON.stringify(obsidianJson), "utf8");

  const syncedAsars = [];
  if (systemAppDataDir && existsSync(systemAppDataDir)) {
    const srcAsars = readdirSync(systemAppDataDir).filter((name) => /^obsidian-.*\.asar$/i.test(name));
    const srcSet = new Set(srcAsars.map((n) => n.toLowerCase()));
    for (const existingName of readdirSync(profileDir)) {
      if (/^obsidian-.*\.asar$/i.test(existingName) && !srcSet.has(existingName.toLowerCase())) {
        try {
          rmSync(join(profileDir, existingName), { force: true });
        } catch {
          // Ignore locked stale asar
        }
      }
    }
    for (const name of srcAsars) {
      const srcPath = join(systemAppDataDir, name);
      const dstPath = join(profileDir, name);
      const srcStat = statSync(srcPath);
      const needsCopy =
        !existsSync(dstPath) ||
        statSync(dstPath).size !== srcStat.size ||
        Math.floor(statSync(dstPath).mtimeMs) !== Math.floor(srcStat.mtimeMs);
      if (needsCopy) {
        copyFileSync(srcPath, dstPath);
      }
      syncedAsars.push(name);
    }
  }

  return { profileDir, vaultPath: resolvedVault, vaultId, syncedAsars };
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

export function listObsidianPageTargets(targets) {
  const pages = (targets || []).filter(
    (t) => t && t.type === "page" && t.webSocketDebuggerUrl && !String(t.url || "").startsWith("devtools://")
  );
  const obsidianPages = pages.filter((t) => String(t.url || "").startsWith("app://obsidian.md"));
  return obsidianPages.length > 0 ? obsidianPages : pages;
}

export function findObsidianTarget(targets) {
  return listObsidianPageTargets(targets)[0] || null;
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

/**
 * Connects to the CDP page target belonging to `allowedVaultPath`. When multiple
 * Obsidian windows share the same debug port, probes each page's vault path and
 * binds specifically to `TestObsidian` instead of blindly picking the first window.
 */
export async function connectObsidianCdp({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  captureRuntime = true,
  retries = 2,
  allowedVaultPath = DEFAULT_VAULT_PATH,
} = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const targets = await listTargets(port, host);
      const candidates = listObsidianPageTargets(targets);
      if (candidates.length === 0) {
        throw new Error(`未在 ${host}:${port} 找到 Obsidian 页面 target`);
      }

      if (candidates.length === 1) {
        const client = await CdpClient.connect(candidates[0].webSocketDebuggerUrl);
        if (captureRuntime) await client.enableRuntimeCapture();
        return { client, target: candidates[0] };
      }

      let fallbackTarget = candidates[0];
      for (const candidate of candidates) {
        let probeClient = null;
        try {
          probeClient = await CdpClient.connect(candidate.webSocketDebuggerUrl, 2500);
          const vaultPath = await probeClient.evalJs(
            "String(window.app?.vault?.adapter?.basePath || '')",
            { awaitPromise: false, timeoutMs: 2500 }
          );
          if (isAllowedVaultPath(vaultPath, allowedVaultPath)) {
            if (captureRuntime) await probeClient.enableRuntimeCapture();
            return { client: probeClient, target: candidate };
          }
          probeClient.close();
        } catch {
          probeClient?.close();
        }
      }

      const client = await CdpClient.connect(fallbackTarget.webSocketDebuggerUrl);
      if (captureRuntime) await client.enableRuntimeCapture();
      return { client, target: fallbackTarget };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(250);
    }
  }
  throw lastErr;
}

async function ensureIsolatedVaultTrusted(client, allowedVaultPath) {
  const vaultPath = await client.evalJs("String(window.app?.vault?.adapter?.basePath || '')", {
    awaitPromise: false,
    timeoutMs: 3000,
  });
  if (!isAllowedVaultPath(vaultPath, allowedVaultPath)) {
    throw new Error(`VAULT_GUARD_BLOCKED: 隔离实例打开了非预期仓库 (${vaultPath})`);
  }

  return client.evalJs(
    `(async () => {
      const app = window.app;
      const pluginId = ${JSON.stringify(PLUGIN_ID)};
      if (typeof app?.plugins?.isEnabled === "function" && !app.plugins.isEnabled()) {
        const trustBtn = Array.from(document.querySelectorAll(".modal-container button"))
          .find((b) => !b.classList.contains("mod-cancel"));
        if (trustBtn) {
          trustBtn.click();
        } else if (typeof app.plugins.setEnable === "function") {
          await app.plugins.setEnable(true);
        }
      }
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const plugin = app?.plugins?.plugins?.[pluginId];
        if (plugin) {
          return { pluginLoaded: true, pluginVersion: plugin.manifest?.version || null };
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      return {
        pluginLoaded: Boolean(app?.plugins?.plugins?.[pluginId]),
        pluginVersion: app?.plugins?.plugins?.[pluginId]?.manifest?.version || null,
      };
    })()`,
    { awaitPromise: true, timeoutMs: 12000 }
  );
}

/**
 * Gracefully stops ONLY the isolated debug Obsidian instance tracked in `stateFile`.
 * Never kills external/user-owned Obsidian processes.
 */
export async function stopObsidianDebug({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  stateFile = ISOLATED_STATE_FILE,
  allowedVaultPath = DEFAULT_VAULT_PATH,
} = {}) {
  const state = readIsolatedState(stateFile);
  if (!state || !isPidAlive(state.pid)) {
    clearIsolatedState(stateFile);
    return { stopped: false, reason: "no_isolated_instance" };
  }

  let graceful = false;
  if (state.port === port) {
    try {
      const { client } = await connectObsidianCdp({
        port,
        host,
        captureRuntime: false,
        retries: 0,
        allowedVaultPath,
      });
      try {
        await client.evalJs("window.close(); true", { awaitPromise: false, timeoutMs: 2000 });
        graceful = true;
      } finally {
        client.close();
      }
    } catch {
      // Fall through to PID termination
    }
  }

  const deadline = Date.now() + 2500;
  while (Date.now() < deadline && isPidAlive(state.pid)) {
    await sleep(150);
  }

  let forced = false;
  if (isPidAlive(state.pid)) {
    forced = killPidTree(state.pid);
    await sleep(400);
  }

  clearIsolatedState(stateFile);
  return { stopped: true, pid: state.pid, port: state.port, graceful: graceful && !forced, forced };
}

export async function launchObsidianDebug({
  port = DEFAULT_PORT,
  host = DEFAULT_HOST,
  obsidianExe = OBSIDIAN_EXE,
  restart = false,
  shared = false,
  waitMs = 25000,
  profileDir = ISOLATED_PROFILE_DIR,
  stateFile = ISOLATED_STATE_FILE,
  vaultPath = DEFAULT_VAULT_PATH,
} = {}) {
  const tracked = readIsolatedState(stateFile);
  const trackedAlive = Boolean(tracked && isPidAlive(tracked.pid) && tracked.port === port);

  let portActiveTarget = null;
  try {
    const targets = await listTargets(port, host);
    portActiveTarget = findObsidianTarget(targets);
  } catch {
    // Debug port is not open yet
  }

  if (portActiveTarget && !restart) {
    return {
      alreadyRunning: true,
      restarted: false,
      isolated: trackedAlive,
      port,
      pid: trackedAlive ? tracked.pid : null,
      targetUrl: portActiveTarget.url,
    };
  }

  if (portActiveTarget && restart) {
    if (!trackedAlive) {
      throw new Error(
        `端口 ${port} 正被外部 Obsidian 进程占用，为保护个人窗口不执行强杀；请手动关闭该调试实例或设置 OBS_DEBUG_PORT 使用其他端口。`
      );
    }
    await stopObsidianDebug({ port, host, stateFile, allowedVaultPath: vaultPath });
  } else if (tracked && !isPidAlive(tracked.pid)) {
    clearIsolatedState(stateFile);
  }

  if (shared && isObsidianProcessRunning()) {
    throw new Error(
      `检测到已有普通 Obsidian 进程运行（shared 模式无法复用）；请移除 --shared 以默认独立分身模式启动，或先手动关闭 Obsidian。`
    );
  }

  if (!existsSync(obsidianExe)) {
    throw new Error(`未找到 Obsidian 可执行文件: ${obsidianExe}（可通过环境变量 OBSIDIAN_EXE 指定）`);
  }

  const launchArgs = [
    `--remote-debugging-port=${port}`,
    `--remote-debugging-address=${host}`,
    ...OBSIDIAN_ANTI_OCCLUSION_FLAGS,
  ];
  let isolatedInfo = null;
  if (!shared) {
    isolatedInfo = prepareIsolatedProfileDir({ profileDir, vaultPath });
    launchArgs.unshift(`--user-data-dir=${isolatedInfo.profileDir}`);
  }

  const prevHwnd = captureForegroundHwndWin32();
  const existingHandles = captureObsidianWindowHandlesWin32();

  const child = spawn(obsidianExe, launchArgs, {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.unref();

  if (!shared && child.pid) {
    writeIsolatedState(
      {
        pid: child.pid,
        port,
        profileDir: isolatedInfo.profileDir,
        vaultPath: isolatedInfo.vaultPath,
        startedAt: new Date().toISOString(),
      },
      stateFile
    );
  }

  const deadline = Date.now() + waitMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    await sleep(400);
    try {
      const { client, target } = await connectObsidianCdp({
        port,
        host,
        captureRuntime: false,
        retries: 0,
        allowedVaultPath: vaultPath,
      });
      try {
        const ready = await client.evalJs(
          "Boolean(window.app && window.app.workspace && window.app.workspace.layoutReady)"
        );
        if (ready) {
          let pluginStatus = { pluginLoaded: null, pluginVersion: null };
          if (!shared) {
            pluginStatus = await ensureIsolatedVaultTrusted(client, vaultPath);
          }
          const focusRestored = restoreForegroundWindowWin32(prevHwnd, existingHandles);
          return {
            alreadyRunning: false,
            restarted: Boolean(restart),
            isolated: !shared,
            port,
            targetUrl: target.url,
            pid: child.pid,
            focusRestored,
            ...pluginStatus,
          };
        }
      } finally {
        client.close();
      }
    } catch (err) {
      lastErr = err;
    }
  }

  if (!shared && child.pid && isPidAlive(child.pid)) {
    killPidTree(child.pid);
    clearIsolatedState(stateFile);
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
    await new Promise((resolvePromise, reject) => {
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
        resolvePromise();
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
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时: ${method} (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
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
