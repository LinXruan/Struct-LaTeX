import { existsSync, readdirSync, rmSync } from "fs";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

export const OBS_DEBUG_DIR = dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = resolve(OBS_DEBUG_DIR, "..", "..");
export const SHOT_DIR = join(OBS_DEBUG_DIR, ".tmp");
export const ISOLATED_PROFILE_DIR = join(SHOT_DIR, "obsidian-profile");
export const ISOLATED_STATE_FILE = join(SHOT_DIR, "isolated-instance.json");
export const ISOLATED_VAULT_ID = "sltest0000000001";
export const SCENARIOS_DIR = join(OBS_DEBUG_DIR, "scenarios");
export const LOCAL_DIR = join(OBS_DEBUG_DIR, "local");
export const LOCAL_SCENARIOS_DIR = join(LOCAL_DIR, "scenarios");
export const DEPLOY_PC_BAT = join(ROOT_DIR, "tools", "deploy_pc.bat");

/**
 * Resolves the OS-default Obsidian AppData directory (used to mirror the latest
 * `obsidian-*.asar` bundle into the isolated debug profile so versions match).
 */
export function resolveSystemObsidianAppDataDir() {
  if (process.platform === "win32") {
    return process.env.APPDATA ? join(process.env.APPDATA, "obsidian") : "";
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "obsidian");
  }
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "obsidian");
}

/**
 * Removes transient debug screenshots and temporary inline scenario files inside `tmpDir`
 * while preserving the persistent isolated Obsidian profile and PID state by default.
 */
export function cleanTransientArtifacts(tmpDir = SHOT_DIR, { includeProfile = false } = {}) {
  if (!existsSync(tmpDir)) {
    return { removedFiles: [], removedAll: false };
  }
  if (includeProfile) {
    rmSync(tmpDir, { recursive: true, force: true });
    return { removedFiles: [], removedAll: true };
  }
  const removedFiles = [];
  for (const entry of readdirSync(tmpDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".png") || entry.name.startsWith("inline-scenario-")) {
      rmSync(join(tmpDir, entry.name), { force: true });
      removedFiles.push(entry.name);
    }
  }
  return { removedFiles, removedAll: false };
}

/**
 * Resolves the Obsidian executable path from `OBSIDIAN_EXE` or common install locations.
 */
function resolveDefaultObsidianExe() {
  if (process.env.OBSIDIAN_EXE) return process.env.OBSIDIAN_EXE;
  const candidates =
    process.platform === "win32"
      ? [
          process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "Obsidian", "Obsidian.exe") : "",
          process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Obsidian", "Obsidian.exe") : "",
          process.env.ProgramFiles ? join(process.env.ProgramFiles, "Obsidian", "Obsidian.exe") : "",
          "D:\\Install\\Obsidian\\Obsidian.exe",
        ]
      : process.platform === "darwin"
        ? ["/Applications/Obsidian.app/Contents/MacOS/Obsidian"]
        : ["/usr/bin/obsidian", "/usr/local/bin/obsidian"];
  const found = candidates.find((p) => p && existsSync(p));
  return found || candidates.find(Boolean) || "obsidian";
}

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = Number(process.env.OBS_DEBUG_PORT) || 9222;
export const OBSIDIAN_EXE = resolveDefaultObsidianExe();
export const DEFAULT_VAULT_PATH =
  process.env.OBS_TEST_VAULT || join(homedir(), "Desktop", "TestObsidian");
export const PLUGIN_ID = "struct-latex";
export const CONFLICT_PLUGIN_IDS = ["easy-typing-obsidian"];
export const SANDBOX_NOTE = "_sl_debug_sandbox.md";

export const CURSOR_MARKER = "<|>";
export const SEL_START_MARKER = "<[>";
export const SEL_END_MARKER = "<]>";

/**
 * Resolves and canonicalizes a vault path for case-insensitive full-path comparison.
 */
export function normalizeVaultPath(p) {
  const trimmed = typeof p === "string" ? p.trim() : "";
  if (!trimmed) return "";
  return resolve(trimmed)
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/**
 * Validates that a vault directory strictly matches the full allowed test vault path.
 */
export function isAllowedVaultPath(vaultPath, allowedPath = DEFAULT_VAULT_PATH) {
  const normalized = normalizeVaultPath(vaultPath);
  const allowedNormalized = normalizeVaultPath(allowedPath);
  return Boolean(normalized && allowedNormalized && normalized === allowedNormalized);
}

/**
 * Parses cursor/selection markers without conflicting with LaTeX `|x|` bars.
 * - `<|>` marks a collapsed cursor.
 * - `<[>` and `<]>` mark selection anchor/head (order preserved: `[>` before `<[` reverses).
 */
export function parseContentMarkers(raw, { markers = true } = {}) {
  const input = String(raw ?? "");
  if (!markers) {
    return { text: input, anchor: null, head: null, hasMarker: false };
  }

  const startIdx = input.indexOf(SEL_START_MARKER);
  const endIdx = input.indexOf(SEL_END_MARKER);
  if (startIdx !== -1 && endIdx !== -1) {
    if (startIdx < endIdx) {
      const before = input.slice(0, startIdx);
      const middle = input.slice(startIdx + SEL_START_MARKER.length, endIdx);
      const after = input.slice(endIdx + SEL_END_MARKER.length);
      return {
        text: before + middle + after,
        anchor: before.length,
        head: before.length + middle.length,
        hasMarker: true,
      };
    }
    const before = input.slice(0, endIdx);
    const middle = input.slice(endIdx + SEL_END_MARKER.length, startIdx);
    const after = input.slice(startIdx + SEL_START_MARKER.length);
    return {
      text: before + middle + after,
      anchor: before.length + middle.length,
      head: before.length,
      hasMarker: true,
    };
  }

  const cursorIdx = input.indexOf(CURSOR_MARKER);
  if (cursorIdx !== -1) {
    const text = input.slice(0, cursorIdx) + input.slice(cursorIdx + CURSOR_MARKER.length);
    return { text, anchor: cursorIdx, head: cursorIdx, hasMarker: true };
  }

  return { text: input, anchor: null, head: null, hasMarker: false };
}

/**
 * Inserts `<|>` or `<[>...<]>` markers back into text for compact snapshots.
 */
export function formatMarkedText(text, anchor, head) {
  const src = String(text ?? "");
  const clamp = (n) => Math.max(0, Math.min(src.length, Number(n) || 0));
  const a = clamp(anchor);
  const h = clamp(head);
  if (a === h) {
    return src.slice(0, a) + CURSOR_MARKER + src.slice(a);
  }
  const lo = Math.min(a, h);
  const hi = Math.max(a, h);
  const startTag = a <= h ? SEL_START_MARKER : SEL_END_MARKER;
  const endTag = a <= h ? SEL_END_MARKER : SEL_START_MARKER;
  return src.slice(0, lo) + startTag + src.slice(lo, hi) + endTag + src.slice(hi);
}
