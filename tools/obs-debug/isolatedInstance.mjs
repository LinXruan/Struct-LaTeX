import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync,
  statSync, utimesSync, writeFileSync,
} from "fs";
import { spawnSync } from "child_process";
import { basename, dirname, join, resolve } from "path";
import {
  DEFAULT_VAULT_PATH, ISOLATED_PROFILE_DIR, ISOLATED_STATE_FILE,
  ISOLATED_VAULT_ID, SHOT_DIR, normalizeVaultPath, readJsonFile,
  resolveSystemObsidianAppDataDir,
} from "./config.mjs";

const ASAR_MTIME_TOLERANCE_MS = 1000;
const LOCKED_FILE_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
const STATE_FILE_RE = /^isolated-instance(?:-\d+)?\.json$/;

export function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try { process.kill(num, 0); return true; } catch (err) { return err?.code === "EPERM"; }
}

export function killPidTree(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  if (process.platform === "win32") {
    return spawnSync("taskkill", ["/PID", String(num), "/T", "/F"], { windowsHide: true }).status === 0;
  }
  try { process.kill(num, "SIGTERM"); return true; } catch { return false; }
}

export function readIsolatedState(stateFile = ISOLATED_STATE_FILE) {
  if (!existsSync(stateFile)) return null;
  try {
    const parsed = readJsonFile(stateFile);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

export function writeIsolatedState(state, stateFile = ISOLATED_STATE_FILE) {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", "utf8");
}

export function clearIsolatedState(stateFile = ISOLATED_STATE_FILE) {
  try { if (existsSync(stateFile)) rmSync(stateFile, { force: true }); } catch { /* ignore */ }
}

export function isObsidianProcessRunning() {
  if (process.platform === "win32") {
    const res = spawnSync("tasklist", ["/FI", "IMAGENAME eq Obsidian.exe", "/FO", "CSV", "/NH"], {
      encoding: "utf8", windowsHide: true,
    });
    return /"Obsidian\.exe"/i.test(res.stdout || "");
  }
  const name = process.platform === "darwin" ? "Obsidian" : "obsidian";
  return spawnSync("pgrep", ["-x", name], { encoding: "utf8" }).status === 0;
}

export function captureForegroundHwndWin32() {
  if (process.platform !== "win32") return null;
  const ps = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class SlFgHwnd { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }'",
    "[SlFgHwnd]::GetForegroundWindow().ToInt64()",
  ].join("; ");
  const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8", windowsHide: true, timeout: 4000,
  });
  if (res.status !== 0 || res.error) return null;
  const num = Number((res.stdout || "").trim());
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function getProcessCommandLine(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return null;
  if (process.platform === "win32") {
    const ps = [
      "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${num}" -ErrorAction SilentlyContinue`,
      "if ($p -and $p.CommandLine) { [Console]::Out.Write($p.CommandLine) }",
    ].join("; ");
    const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      encoding: "utf8", windowsHide: true, timeout: 4000,
    });
    return res.status === 0 && !res.error ? (res.stdout || "").trim() || null : null;
  }
  if (process.platform === "linux") {
    try { return readFileSync(`/proc/${num}/cmdline`, "utf8").replace(/\0+/g, " ").trim() || null; } catch { return null; }
  }
  const res = spawnSync("ps", ["-p", String(num), "-o", "command="], { encoding: "utf8", timeout: 4000 });
  return res.status === 0 && !res.error ? (res.stdout || "").trim() || null : null;
}

function extractExecutableToken(cmdLine) {
  const trimmed = cmdLine.trim();
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end > 1 ? trimmed.slice(1, end) : trimmed.slice(1);
  }
  const space = trimmed.search(/\s/);
  return space === -1 ? trimmed : trimmed.slice(0, space);
}

function extractUserDataDir(cmdLine) {
  const m =
    cmdLine.match(/"--user-data-dir=([^"]+)"/i) ||
    cmdLine.match(/--user-data-dir="([^"]+)"/i) ||
    cmdLine.match(/--user-data-dir=([^\s"]+)/i) ||
    cmdLine.match(/--user-data-dir\s+"([^"]+)"/i) ||
    cmdLine.match(/--user-data-dir\s+([^\s"]+)/i);
  return m ? m[1] : "";
}

/** Fail-closed PID verification: requires alive + Obsidian executable + matching `--user-data-dir`. */
export function isTrackedIsolatedProcess(
  state,
  { getCmdLineFn = getProcessCommandLine, isAliveFn = isPidAlive } = {}
) {
  if (!state || typeof state !== "object") return false;
  const pid = Number(state.pid);
  const expectedDir = normalizeVaultPath(state.profileDir);
  if (!Number.isInteger(pid) || pid <= 0 || !expectedDir || !isAliveFn(pid)) return false;

  const cmdLine = getCmdLineFn(pid);
  if (typeof cmdLine !== "string" || !cmdLine.trim()) return false;
  const exeName = basename(extractExecutableToken(cmdLine).replace(/\\/g, "/"));
  if (!/obsidian/i.test(exeName)) return false;

  const actualDir = normalizeVaultPath(extractUserDataDir(cmdLine));
  return Boolean(actualDir && actualDir === expectedDir);
}

export function listActiveIsolatedStates(tmpDir = SHOT_DIR, { isTrackedFn = isTrackedIsolatedProcess } = {}) {
  if (!tmpDir || !existsSync(tmpDir)) return [];
  const active = [];
  for (const entry of readdirSync(tmpDir, { withFileTypes: true })) {
    if (!entry.isFile() || !STATE_FILE_RE.test(entry.name)) continue;
    const stateFile = join(tmpDir, entry.name);
    const state = readIsolatedState(stateFile);
    if (state && isTrackedFn(state)) active.push({ stateFile, state });
  }
  return active;
}

const WIN32_LOWER_CSHARP = [
  "using System; using System.Collections.Generic; using System.Runtime.InteropServices;",
  "public static class SlWin32TreeLower {",
  "  public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);",
  '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
  '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
  '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int ht, uint f);',
  "  public static int LowerPids(HashSet<int> pids, long prev) {",
  "    int n = 0; IntPtr fg = GetForegroundWindow(); uint fgPid = 0;",
  "    if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out fgPid);",
  "    EnumWindows((h, l) => { if (!IsWindowVisible(h)) return true; uint wp = 0; GetWindowThreadProcessId(h, out wp);",
  "      if (pids.Contains((int)wp)) { SetWindowPos(h, new IntPtr(1), 0, 0, 0, 0, 0x0013); n++; } return true; }, IntPtr.Zero);",
  "    if (prev > 0 && fg != IntPtr.Zero && pids.Contains((int)fgPid)) SetForegroundWindow(new IntPtr(prev));",
  "    return n;",
  "  } }",
].join(" ");

/** Lowers ONLY visible windows in `rootPid`'s process tree; aborts returning `false` on error. */
export function lowerProcessTreeWindowsWin32(rootPid, prevHwnd = null, { spawnFn = spawnSync } = {}) {
  if (process.platform !== "win32") return false;
  const pid = Number(rootPid);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const safePrev = Number.isFinite(Number(prevHwnd)) && Number(prevHwnd) > 0 ? Math.trunc(Number(prevHwnd)) : 0;

  const ps = [
    "$ErrorActionPreference = 'Stop'",
    "$procs = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId",
    "$map = @{}",
    "foreach ($p in $procs) { $pp = [int]$p.ParentProcessId; if (-not $map.ContainsKey($pp)) { $map[$pp] = New-Object System.Collections.Generic.List[int] }; $map[$pp].Add([int]$p.ProcessId) }",
    "$tree = New-Object 'System.Collections.Generic.HashSet[int]'",
    "$q = New-Object 'System.Collections.Generic.Queue[int]'",
    `[void]$tree.Add(${pid}); $q.Enqueue(${pid})`,
    "while ($q.Count -gt 0) { $c = $q.Dequeue(); if ($map.ContainsKey($c)) { foreach ($ch in $map[$c]) { if ($tree.Add($ch)) { $q.Enqueue($ch) } } } }",
    `if (-not ('SlWin32TreeLower' -as [type])) { Add-Type -TypeDefinition '${WIN32_LOWER_CSHARP}' }`,
    `[void][SlWin32TreeLower]::LowerPids($tree, ${safePrev})`,
  ].join("; ");

  const res = spawnFn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
    encoding: "utf8", windowsHide: true, timeout: 5000,
  });
  return Boolean(res && res.status === 0 && !res.error);
}

/** Prepares an isolated `--user-data-dir` bound to `vaultPath` and mirrors `obsidian-*.asar`. */
export function prepareIsolatedProfileDir({
  profileDir = ISOLATED_PROFILE_DIR, vaultPath = DEFAULT_VAULT_PATH,
  systemAppDataDir = resolveSystemObsidianAppDataDir(), vaultId = ISOLATED_VAULT_ID,
  copyFileFn = copyFileSync,
} = {}) {
  const resolvedVault = resolve(vaultPath);
  mkdirSync(profileDir, { recursive: true });
  const cfgPath = join(profileDir, "obsidian.json");
  let existingTs = Date.now();
  if (existsSync(cfgPath)) {
    try {
      const entry = readJsonFile(cfgPath)?.vaults?.[vaultId];
      if (entry && normalizeVaultPath(entry.path) === normalizeVaultPath(resolvedVault) && typeof entry.ts === "number") {
        existingTs = entry.ts;
      }
    } catch { /* rewrite malformed config */ }
  }
  writeFileSync(cfgPath, JSON.stringify({ vaults: { [vaultId]: { path: resolvedVault, ts: existingTs, open: true } } }), "utf8");

  const syncedAsars = [];
  if (systemAppDataDir && existsSync(systemAppDataDir)) {
    const srcAsars = readdirSync(systemAppDataDir).filter((name) => /^obsidian-.*\.asar$/i.test(name));
    const srcSet = new Set(srcAsars.map((n) => n.toLowerCase()));
    for (const name of readdirSync(profileDir)) {
      if (/^obsidian-.*\.asar$/i.test(name) && !srcSet.has(name.toLowerCase())) {
        try { rmSync(join(profileDir, name), { force: true }); } catch { /* locked */ }
      }
    }
    for (const name of srcAsars) {
      const srcPath = join(systemAppDataDir, name);
      const dstPath = join(profileDir, name);
      const srcStat = statSync(srcPath);
      const dstExists = existsSync(dstPath);
      const dstStat = dstExists ? statSync(dstPath) : null;
      const needsCopy = !dstStat || dstStat.size !== srcStat.size || Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) > ASAR_MTIME_TOLERANCE_MS;
      if (needsCopy) {
        try {
          copyFileFn(srcPath, dstPath);
          try { utimesSync(dstPath, srcStat.atime, srcStat.mtime); } catch { /* ignore */ }
        } catch (err) {
          if (!dstExists || !LOCKED_FILE_CODES.has(err?.code)) throw err;
        }
      }
      syncedAsars.push(name);
    }
  }
  return { profileDir, vaultPath: resolvedVault, vaultId, syncedAsars };
}
