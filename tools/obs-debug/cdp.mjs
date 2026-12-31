import { existsSync } from "fs";
import { spawn } from "child_process";
import {
  DEFAULT_HOST, DEFAULT_PORT, DEFAULT_VAULT_PATH, OBSIDIAN_EXE, PLUGIN_ID,
  isAllowedVaultPath, resolveIsolatedPaths,
} from "./config.mjs";
import { CdpClient, listObsidianPageTargets, listTargets, sleep } from "./cdpClient.mjs";
import {
  captureForegroundHwndWin32, clearIsolatedState, getProcessCommandLine,
  isObsidianProcessRunning, isPidAlive, isTrackedIsolatedProcess, killPidTree,
  lowerProcessTreeWindowsWin32, prepareIsolatedProfileDir, readIsolatedState,
  writeIsolatedState,
} from "./isolatedInstance.mjs";
import { withVaultGuard } from "./probes.mjs";

export * from "./cdpClient.mjs";
export * from "./isolatedInstance.mjs";

const ANTI_OCCLUSION_FLAGS = [
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--disable-features=CalculateNativeWinOcclusion",
];

function makeCodedError(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

/** Connects strictly to the Obsidian CDP target matching `allowedVaultPath` (zero fallback). */
export async function connectObsidianCdp({
  port = DEFAULT_PORT, host = DEFAULT_HOST, captureRuntime = true,
  retries = 2, allowedVaultPath = DEFAULT_VAULT_PATH,
  listTargetsFn = listTargets, connectFn = CdpClient.connect,
} = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const candidates = listObsidianPageTargets(await listTargetsFn(port, host));
      if (candidates.length === 0) throw new Error(`未在 ${host}:${port} 找到 Obsidian 页面 target`);
      let bootingCount = 0;
      const mismatchedPaths = [];
      let lastProbeErr = null;
      for (const candidate of candidates) {
        let probeClient = null;
        try {
          probeClient = await connectFn(candidate.webSocketDebuggerUrl, 2500);
          const raw = await probeClient.evalJs("String(window.app?.vault?.adapter?.basePath || '')", {
            awaitPromise: false, timeoutMs: 2500,
          });
          const trimmed = typeof raw === "string" ? raw.trim() : "";
          if (!trimmed) { bootingCount += 1; probeClient.close(); continue; }
          if (isAllowedVaultPath(trimmed, allowedVaultPath)) {
            if (captureRuntime) await probeClient.enableRuntimeCapture();
            return { client: probeClient, target: candidate };
          }
          mismatchedPaths.push(trimmed);
          probeClient.close();
        } catch (probeErr) {
          lastProbeErr = probeErr;
          probeClient?.close();
        }
      }
      if (bootingCount > 0) throw makeCodedError(`Obsidian 窗口尚未完成仓库初始化 (${host}:${port})`, "VAULT_NOT_READY");
      if (mismatchedPaths.length > 0) {
        throw makeCodedError(
          `VAULT_GUARD_BLOCKED: 端口 ${host}:${port} 窗口不属于测试库 ${allowedVaultPath} (actual=${mismatchedPaths.join(", ")})`,
          "VAULT_GUARD_BLOCKED"
        );
      }
      throw lastProbeErr || new Error(`无法探测 ${host}:${port} 上的 Obsidian 仓库路径`);
    } catch (err) {
      lastErr = err;
      if (err?.code === "VAULT_GUARD_BLOCKED") break;
      if (attempt < retries) await sleep(250);
    }
  }
  throw lastErr;
}

export async function ensureIsolatedVaultTrusted(client, allowedVaultPath = DEFAULT_VAULT_PATH) {
  const vaultPath = await client.evalJs("String(window.app?.vault?.adapter?.basePath || '')", {
    awaitPromise: false, timeoutMs: 3000,
  });
  if (!isAllowedVaultPath(vaultPath, allowedVaultPath)) {
    throw makeCodedError(`VAULT_GUARD_BLOCKED: 隔离实例打开了非预期仓库 (${vaultPath})`, "VAULT_GUARD_BLOCKED");
  }
  return client.evalJs(
    `(async () => {
      const app = window.app;
      const pluginId = ${JSON.stringify(PLUGIN_ID)};
      if (typeof app?.plugins?.isEnabled === "function" && !app.plugins.isEnabled()) {
        const trustModal = Array.from(document.querySelectorAll(".modal-container")).find((m) =>
          /trust|restricted mode|community plugins|信任|受限模式|安全模式|启用社区插件/i.test(String(m.textContent || ""))
        );
        const trustBtn = trustModal
          ? Array.from(trustModal.querySelectorAll("button")).find((b) =>
              !b.classList.contains("mod-cancel") &&
              !b.classList.contains("mod-warning") &&
              /trust|turn on|enable|信任|启用|开启/i.test(String(b.textContent || "").trim())
            )
          : null;
        if (trustBtn) trustBtn.click();
        else if (typeof app.plugins.setEnable === "function") await app.plugins.setEnable(true);
      }
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const plugin = app?.plugins?.plugins?.[pluginId];
        if (plugin) return { pluginLoaded: true, pluginVersion: plugin.manifest?.version || null };
        await new Promise((r) => setTimeout(r, 150));
      }
      const plugin = app?.plugins?.plugins?.[pluginId];
      return { pluginLoaded: Boolean(plugin), pluginVersion: plugin?.manifest?.version || null };
    })()`,
    { awaitPromise: true, timeoutMs: 12000 }
  );
}

/** Gracefully stops ONLY the tracked isolated Obsidian instance after PID + cmdline verification. */
export async function stopObsidianDebug({
  port = DEFAULT_PORT, host = DEFAULT_HOST, stateFile = resolveIsolatedPaths(port).stateFile,
  allowedVaultPath = DEFAULT_VAULT_PATH, connectFn = connectObsidianCdp,
  isAliveFn = isPidAlive, getCmdLineFn = getProcessCommandLine, killFn = killPidTree,
} = {}) {
  const state = readIsolatedState(stateFile);
  if (!state || !isAliveFn(state.pid)) {
    clearIsolatedState(stateFile);
    return { stopped: false, reason: "no_isolated_instance" };
  }
  const verifyTracked = () => isTrackedIsolatedProcess(state, { getCmdLineFn, isAliveFn });
  if (!verifyTracked()) {
    const cmdLine = getCmdLineFn(state.pid);
    if (!isAliveFn(state.pid) || (typeof cmdLine === "string" && cmdLine.trim())) clearIsolatedState(stateFile);
    return { stopped: false, reason: "unverified_isolated_process", pid: state.pid };
  }

  let graceful = false;
  if (state.port === port) {
    try {
      const { client } = await connectFn({ port, host, captureRuntime: false, retries: 0, allowedVaultPath });
      try {
        await client.evalJs(withVaultGuard("window.close(); return true;", { allowedPath: allowedVaultPath }), {
          awaitPromise: false, timeoutMs: 2000,
        });
        graceful = true;
      } finally { client.close(); }
    } catch { /* fall through to verified kill */ }
  }
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline && isAliveFn(state.pid)) await sleep(150);

  let forced = false;
  if (isAliveFn(state.pid) && verifyTracked()) {
    forced = Boolean(killFn(state.pid));
    const killDeadline = Date.now() + 1000;
    while (Date.now() < killDeadline && isAliveFn(state.pid)) await sleep(100);
  }
  const stillOurProcess = isAliveFn(state.pid) && verifyTracked();
  if (!stillOurProcess) clearIsolatedState(stateFile);
  return { stopped: !stillOurProcess, pid: state.pid, port: state.port, graceful: graceful && !forced && !stillOurProcess, forced };
}

export async function launchObsidianDebug({
  port = DEFAULT_PORT, host = DEFAULT_HOST, obsidianExe = OBSIDIAN_EXE, restart = false,
  shared = false, waitMs = 25000, profileDir = resolveIsolatedPaths(port).profileDir,
  stateFile = resolveIsolatedPaths(port).stateFile, vaultPath = DEFAULT_VAULT_PATH,
  listTargetsFn = listTargets, connectFn = connectObsidianCdp, stopFn = stopObsidianDebug,
  ensureTrustedFn = ensureIsolatedVaultTrusted, isAliveFn = isPidAlive,
  getCmdLineFn = getProcessCommandLine, killFn = killPidTree, spawnFn = spawn,
  captureHwndFn = captureForegroundHwndWin32, lowerWindowsFn = lowerProcessTreeWindowsWin32,
} = {}) {
  const tracked = readIsolatedState(stateFile);
  const trackedAlive = Boolean(tracked && tracked.port === port && isTrackedIsolatedProcess(tracked, { getCmdLineFn, isAliveFn }));

  let activeTargets = null;
  try { activeTargets = await listTargetsFn(port, host); } catch { /* port closed */ }
  if (activeTargets !== null) {
    let matchedTarget = null;
    try {
      const { client, target } = await connectFn({ port, host, captureRuntime: false, retries: 0, allowedVaultPath: vaultPath });
      client.close();
      matchedTarget = target;
    } catch (err) {
      if (!(restart && trackedAlive)) {
        if (err?.code === "VAULT_GUARD_BLOCKED") throw err;
        throw makeCodedError(`VAULT_GUARD_BLOCKED: 端口 ${port} 已被非匹配或非 Obsidian 目标占用 (${err?.message || "unknown"})`, "VAULT_GUARD_BLOCKED");
      }
    }
    if (matchedTarget && !restart) {
      return { alreadyRunning: true, restarted: false, isolated: trackedAlive, port, pid: trackedAlive ? tracked.pid : null, targetUrl: matchedTarget.url };
    }
    if (!trackedAlive) {
      throw makeCodedError(`端口 ${port} 正被外部 Obsidian 进程占用，为保护个人窗口不执行强杀；请手动关闭或改用 OBS_DEBUG_PORT。`, "VAULT_GUARD_BLOCKED");
    }
    await stopFn({ port, host, stateFile, allowedVaultPath: vaultPath });
  } else if (tracked && !isAliveFn(tracked.pid)) {
    clearIsolatedState(stateFile);
  }

  if (shared && isObsidianProcessRunning()) {
    throw new Error("检测到已有普通 Obsidian 进程运行（shared 模式无法复用）；请移除 --shared 或先手动关闭 Obsidian。");
  }
  if (!existsSync(obsidianExe)) {
    throw new Error(`未找到 Obsidian 可执行文件: ${obsidianExe}（可通过环境变量 OBSIDIAN_EXE 指定）`);
  }

  const launchArgs = [`--remote-debugging-port=${port}`, `--remote-debugging-address=${host}`, ...ANTI_OCCLUSION_FLAGS];
  const isolatedInfo = shared ? null : prepareIsolatedProfileDir({ profileDir, vaultPath });
  if (isolatedInfo) launchArgs.unshift(`--user-data-dir=${isolatedInfo.profileDir}`);

  const prevHwnd = captureHwndFn();
  let spawnError = null;
  const child = spawnFn(obsidianExe, launchArgs, { detached: true, stdio: "ignore", windowsHide: false });
  child.on?.("error", (err) => { spawnError = err; });
  child.unref?.();

  const childState = !shared && child.pid
    ? { pid: child.pid, port, profileDir: isolatedInfo.profileDir, vaultPath: isolatedInfo.vaultPath, startedAt: new Date().toISOString() }
    : null;
  if (childState) writeIsolatedState(childState, stateFile);

  const deadline = Date.now() + waitMs;
  let lastErr = null;
  while (Date.now() < deadline && !spawnError) {
    await sleep(400);
    if (spawnError) break;
    try {
      const { client, target } = await connectFn({ port, host, captureRuntime: false, retries: 0, allowedVaultPath: vaultPath });
      try {
        const ready = await client.evalJs("Boolean(window.app && window.app.workspace && window.app.workspace.layoutReady)");
        if (ready) {
          const pluginStatus = shared ? { pluginLoaded: null, pluginVersion: null } : await ensureTrustedFn(client, vaultPath);
          if (!shared && !pluginStatus?.pluginLoaded) {
            throw makeCodedError(`隔离实例已启动但 ${PLUGIN_ID} 插件未能加载成功`, "PLUGIN_NOT_LOADED", { fatal: true });
          }
          const focusRestored = lowerWindowsFn(child.pid, prevHwnd);
          return { alreadyRunning: false, restarted: Boolean(restart), isolated: !shared, port, targetUrl: target.url, pid: child.pid, focusRestored, ...pluginStatus };
        }
      } finally { client.close(); }
    } catch (err) {
      lastErr = err;
      if (err?.code === "VAULT_GUARD_BLOCKED" || err?.fatal) break;
    }
  }

  if (childState) {
    if (isAliveFn(childState.pid) && isTrackedIsolatedProcess(childState, { getCmdLineFn, isAliveFn })) {
      killFn(childState.pid);
      const killDeadline = Date.now() + 1000;
      while (Date.now() < killDeadline && isAliveFn(childState.pid)) await sleep(100);
    }
    if (!isAliveFn(childState.pid)) clearIsolatedState(stateFile);
  }
  if (spawnError) throw spawnError;
  if (lastErr?.code === "VAULT_GUARD_BLOCKED" || lastErr?.fatal) throw lastErr;
  throw new Error(`等待 Obsidian 调试端口 ${port} 就绪超时 (${waitMs}ms)${lastErr ? `: ${lastErr.message}` : ""}`);
}
