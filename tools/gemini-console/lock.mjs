import { closeSync, existsSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "fs";

export const DEFAULT_MAX_STALE_MS = 360_000;

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function readLockMeta(lockPath) {
  try {
    if (!existsSync(lockPath)) return null;
    const parsed = JSON.parse(readFileSync(lockPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function tryClearStaleLock(lockPath, maxStaleMs = DEFAULT_MAX_STALE_MS, isAliveFn = isPidAlive) {
  try {
    if (!existsSync(lockPath)) return false;
    const meta = readLockMeta(lockPath);
    const pid = Number(meta?.pid);
    if (Number.isInteger(pid) && pid > 0) {
      if (isAliveFn(pid)) return false;
      unlinkSync(lockPath);
      return true;
    }
    const st = statSync(lockPath);
    if (Date.now() - st.mtimeMs > maxStaleMs) {
      unlinkSync(lockPath);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function acquireLockFile(
  lockPath,
  ownerMeta = {},
  { maxStaleMs = DEFAULT_MAX_STALE_MS, isAliveFn = isPidAlive } = {}
) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, "wx");
      try {
        const payload = { pid: process.pid, ...ownerMeta, createdAt: new Date().toISOString() };
        writeFileSync(fd, JSON.stringify(payload, null, 2) + "\n", "utf8");
      } finally {
        closeSync(fd);
      }
      return { acquired: true, owner: null };
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      if (attempt === 0 && tryClearStaleLock(lockPath, maxStaleMs, isAliveFn)) {
        continue;
      }
      return { acquired: false, owner: readLockMeta(lockPath) };
    }
  }
  return { acquired: false, owner: readLockMeta(lockPath) };
}

export function releaseLockFile(lockPath, isOwner = (meta) => meta?.pid === process.pid) {
  try {
    if (!existsSync(lockPath)) return;
    const meta = readLockMeta(lockPath);
    if (!meta || isOwner(meta)) {
      unlinkSync(lockPath);
    }
  } catch {
    // Ignore cleanup race
  }
}
