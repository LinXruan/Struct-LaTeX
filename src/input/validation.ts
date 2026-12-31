import { t } from "../i18n";
import { isValidConfirmKey, normalizeHotkey } from "./keybindUtils";
import {
  InputRule,
  InputRuleContext,
  ResolvedRuleAction,
  RuleGuardOptions,
  RulesFileData,
  ValidationResult,
} from "./types";

const VALID_TYPES = new Set(["text", "regex", "js"]);
const VALID_SCOPES = new Set(["math", "text", "any"]);
const VALID_MODES = new Set(["auto", "confirm", "hotkey"]);
const VALID_REGEX_FLAGS = /^[ius]*$/;
const GUARD_KEYS: readonly (keyof RuleGuardOptions)[] = [
  "wordBoundary",
  "excludeInTextMode",
  "excludeInCommand",
  "excludeInEnvName",
];
const GUARD_KEY_SET: ReadonlySet<string> = new Set(GUARD_KEYS);

/**
 * Compiles a JS rule or trigger snippet into a callable `(ctx) => ...` function.
 */
export function compileJsCallback<T extends (ctx: InputRuleContext) => unknown>(code: string): T {
  return new Function("ctx", code) as T;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Returns true when `flags` only contains unique characters from `i`, `u`, `s`.
 */
export function hasUniqueValidRegexFlags(flags: string): boolean {
  return VALID_REGEX_FLAGS.test(flags) && new Set(flags).size === flags.length;
}

function readBraceQuantifier(
  pattern: string,
  start: number
): { end: number; variable: boolean; repeats: boolean } | null {
  if (pattern[start] !== "{") return null;
  let i = start + 1;
  let minStr = "";
  while (i < pattern.length && pattern[i] >= "0" && pattern[i] <= "9") minStr += pattern[i++];
  if (minStr.length === 0) return null;
  const min = Number(minStr);
  if (pattern[i] === "}") {
    return { end: i + 1, variable: false, repeats: min >= 2 };
  }
  if (pattern[i] !== ",") return null;
  i++;
  let maxStr = "";
  while (i < pattern.length && pattern[i] >= "0" && pattern[i] <= "9") maxStr += pattern[i++];
  if (pattern[i] !== "}") return null;
  const max = maxStr.length === 0 ? Infinity : Number(maxStr);
  return { end: i + 1, variable: max > min, repeats: max >= 2 };
}

function readQuantifier(
  pattern: string,
  start: number
): { end: number; variable: boolean; repeats: boolean } | null {
  const ch = pattern[start];
  if (ch === "+" || ch === "*") {
    const end = pattern[start + 1] === "?" ? start + 2 : start + 1;
    return { end, variable: true, repeats: true };
  }
  if (ch === "?") {
    const end = pattern[start + 1] === "?" ? start + 2 : start + 1;
    return { end, variable: false, repeats: false };
  }
  if (ch === "{") {
    const q = readBraceQuantifier(pattern, start);
    if (!q) return null;
    const end = pattern[q.end] === "?" ? q.end + 1 : q.end;
    return { end, variable: q.variable, repeats: q.repeats };
  }
  return null;
}

/**
 * Static single-pass ReDoS guard: rejects nested variable quantifiers such as
 * `(a+)+`, `(.*)*`, `([a-z]+){2,}`, or `((a+))+` that can trigger exponential backtracking.
 */
export function hasUnsafeRegexQuantifiers(pattern: string): boolean {
  const stack: Array<{ hasVariableQuantifier: boolean }> = [{ hasVariableQuantifier: false }];
  let inCharClass = false;
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      i++;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      i++;
      continue;
    }
    if (ch === "(") {
      stack.push({ hasVariableQuantifier: false });
      i++;
      continue;
    }
    if (ch === ")") {
      const closed = stack.length > 1 ? stack.pop()! : { hasVariableQuantifier: false };
      i++;
      const q = readQuantifier(pattern, i);
      if (q) {
        if (closed.hasVariableQuantifier && q.repeats) return true;
        if (q.variable || closed.hasVariableQuantifier) {
          stack[stack.length - 1].hasVariableQuantifier = true;
        }
        i = q.end;
      } else if (closed.hasVariableQuantifier) {
        stack[stack.length - 1].hasVariableQuantifier = true;
      }
      continue;
    }
    const q = readQuantifier(pattern, i);
    if (q) {
      if (q.variable) stack[stack.length - 1].hasVariableQuantifier = true;
      i = q.end;
      continue;
    }
    i++;
  }
  return false;
}

/**
 * Validates regex `flags` and `trigger` syntax + static ReDoS safety.
 */
export function validateRegexTrigger(
  trigger: string | null,
  flags: unknown,
  errors: string[]
): void {
  if (typeof flags !== "string" || !hasUniqueValidRegexFlags(flags)) {
    errors.push(t("val.regexInvalidFlags"));
    return;
  }
  if (trigger === null) return;
  try {
    new RegExp(`(?:${trigger})$`, flags);
  } catch (err) {
    errors.push(t("val.regexSyntax", { msg: formatErrorMessage(err) }));
    return;
  }
  if (hasUnsafeRegexQuantifiers(trigger)) {
    errors.push(t("val.regexUnsafe"));
  }
}

/**
 * Validates fields shared by both `InputRule` and `TriggerRule` at the entry schema boundary.
 */
export function validateCommonRuleFields(
  raw: Record<string, unknown>,
  errors: string[]
): void {
  if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
    errors.push(t("val.missingId"));
  }
  if (typeof raw.type !== "string" || !VALID_TYPES.has(raw.type)) {
    errors.push(t("val.invalidType"));
  }
  if (typeof raw.enabled !== "boolean") {
    errors.push(t("val.invalidBooleanField", { field: "enabled" }));
  }
  if (typeof raw.name !== "string") {
    errors.push(t("val.invalidStringField", { field: "name" }));
  }
  if (typeof raw.group !== "string") {
    errors.push(t("val.invalidStringField", { field: "group" }));
  }
  if (raw.exampleInput !== undefined && typeof raw.exampleInput !== "string") {
    errors.push(t("val.invalidStringField", { field: "exampleInput" }));
  }
  if (raw.guards !== undefined) {
    if (!isRecord(raw.guards)) {
      errors.push(t("val.invalidGuards"));
    } else {
      for (const key of GUARD_KEYS) {
        const val = raw.guards[key];
        if (val !== undefined && typeof val !== "boolean") {
          errors.push(t("val.invalidBooleanField", { field: `guards.${key}` }));
        }
      }
    }
  }
}

/**
 * Normalizes a `guards` value into a clean plain object (or `undefined` if absent/invalid).
 */
export function sanitizeGuards(raw: unknown): RuleGuardOptions | undefined {
  if (!isRecord(raw)) return undefined;
  const clean: Record<string, boolean> = {};
  let hasAny = false;
  for (const key of Object.keys(raw)) {
    if (!GUARD_KEY_SET.has(key)) continue;
    const val = raw[key];
    if (typeof val === "boolean") {
      clean[key] = val;
      hasAny = true;
    }
  }
  return hasAny ? clean : undefined;
}

/**
 * Safely formats any thrown value (including `null` / `undefined` / primitives) as an error message.
 */
export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || String(err);
  try {
    return String(err);
  } catch {
    return "[unprintable error]";
  }
}

export interface JsGuardConfig {
  readonly maxBeforeLength?: number;
  readonly maxAfterLength?: number;
  readonly slowThresholdMs?: number;
  readonly maxSlowStreak?: number;
  readonly now?: () => number;
}

const DEFAULT_MAX_BEFORE_LEN = 4096;
const DEFAULT_MAX_AFTER_LEN = 1024;
const DEFAULT_SLOW_THRESHOLD_MS = 50;
const DEFAULT_MAX_SLOW_STREAK = 3;

interface JsCircuitState {
  slowStreak: number;
  tripped: boolean;
}

const jsCircuitStates = new WeakMap<object, JsCircuitState>();

function clampJsContext(
  ctx: InputRuleContext,
  maxBefore: number,
  maxAfter: number
): InputRuleContext {
  const clampBefore = ctx.before.length > maxBefore;
  const clampAfter = ctx.after.length > maxAfter;
  if (!clampBefore && !clampAfter) return ctx;
  const before = clampBefore ? ctx.before.slice(ctx.before.length - maxBefore) : ctx.before;
  const after = clampAfter ? ctx.after.slice(0, maxAfter) : ctx.after;
  return {
    ...ctx,
    before,
    text: before + ctx.key,
    after,
    relPos: clampBefore ? before.length : ctx.relPos,
  };
}

/**
 * Executes a user JS rule/trigger callback with input length clamping, error isolation,
 * and a per-function consecutive slow-execution circuit breaker.
 */
export function runGuardedJsCallback<T>(
  fn: (ctx: InputRuleContext) => T,
  ctx: InputRuleContext,
  onError?: (message: string) => void,
  config?: JsGuardConfig
): { ok: true; value: T; ctx: InputRuleContext } | { ok: false } {
  let state = jsCircuitStates.get(fn);
  if (!state) {
    state = { slowStreak: 0, tripped: false };
    jsCircuitStates.set(fn, state);
  }
  if (state.tripped) return { ok: false };

  const safeCtx = clampJsContext(
    ctx,
    config?.maxBeforeLength ?? DEFAULT_MAX_BEFORE_LEN,
    config?.maxAfterLength ?? DEFAULT_MAX_AFTER_LEN
  );
  const now = config?.now ?? Date.now;
  const slowMs = config?.slowThresholdMs ?? DEFAULT_SLOW_THRESHOLD_MS;
  const maxStreak = config?.maxSlowStreak ?? DEFAULT_MAX_SLOW_STREAK;

  const t0 = now();
  try {
    const value = fn(safeCtx);
    const elapsed = now() - t0;
    if (elapsed >= slowMs) {
      state.slowStreak++;
      if (state.slowStreak >= maxStreak) {
        state.tripped = true;
        onError?.(t("val.jsSlowCircuitBreak", { ms: Math.round(elapsed) }));
      }
    } else {
      state.slowStreak = 0;
    }
    return { ok: true, value, ctx: safeCtx };
  } catch (err) {
    onError?.(formatErrorMessage(err));
    return { ok: false };
  }
}

/**
 * Validates and clamps a JS rule return payload into a safe `ResolvedRuleAction`.
 */
export function sanitizeJsRuleAction(
  raw: unknown,
  maxReplace: number,
  maxDeleteAfter: number
): ResolvedRuleAction | null {
  if (!isRecord(raw) || typeof raw.insert !== "string") return null;
  if (
    typeof raw.replaceLength !== "number" ||
    !Number.isFinite(raw.replaceLength) ||
    raw.replaceLength < 0
  ) {
    return null;
  }
  const replaceLength = Math.max(0, Math.min(Math.floor(raw.replaceLength), maxReplace));

  let deleteAfter = 0;
  if (raw.deleteAfter !== undefined) {
    if (
      typeof raw.deleteAfter !== "number" ||
      !Number.isFinite(raw.deleteAfter) ||
      raw.deleteAfter < 0
    ) {
      return null;
    }
    deleteAfter = Math.max(0, Math.min(Math.floor(raw.deleteAfter), maxDeleteAfter));
  }

  let cursorOffset = raw.insert.length;
  if (raw.cursorOffset !== undefined) {
    if (typeof raw.cursorOffset !== "number" || !Number.isFinite(raw.cursorOffset)) {
      return null;
    }
    cursorOffset = Math.max(0, Math.min(Math.floor(raw.cursorOffset), raw.insert.length));
  }

  let nextCursorOffsets: number[] | undefined;
  if (raw.nextCursorOffsets !== undefined) {
    if (!Array.isArray(raw.nextCursorOffsets)) return null;
    const cleaned: number[] = [];
    let prev = cursorOffset;
    for (const item of raw.nextCursorOffsets) {
      if (typeof item !== "number" || !Number.isFinite(item)) return null;
      const clamped = Math.max(0, Math.min(Math.floor(item), raw.insert.length));
      if (clamped !== prev) {
        cleaned.push(clamped);
        prev = clamped;
      }
    }
    if (cleaned.length > 0) nextCursorOffsets = cleaned;
  }

  return nextCursorOffsets
    ? { replaceLength, deleteAfter, insert: raw.insert, cursorOffset, nextCursorOffsets }
    : { replaceLength, deleteAfter, insert: raw.insert, cursorOffset };
}

/**
 * Strictly validates a single rule for completeness and syntactic correctness.
 * Incomplete rules (missing trigger head or missing replacement/code) are rejected.
 */
export function validateRule(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isRecord(raw)) {
    return { valid: false, errors: [t("val.ruleObject")] };
  }

  validateCommonRuleFields(raw, errors);

  if (typeof raw.scope !== "string" || !VALID_SCOPES.has(raw.scope)) {
    errors.push(t("val.invalidScope"));
  }
  if (typeof raw.triggerMode !== "string" || !VALID_MODES.has(raw.triggerMode)) {
    errors.push(t("val.invalidMode"));
  }

  const triggerMode = raw.triggerMode;
  const type = raw.type;

  if (triggerMode === "confirm") {
    if (typeof raw.confirmKey !== "string" || !isValidConfirmKey(raw.confirmKey)) {
      errors.push(t("val.invalidConfirmKey"));
    }
  } else if (triggerMode === "hotkey") {
    if (typeof raw.hotkey !== "string" || normalizeHotkey(raw.hotkey) === null) {
      errors.push(t("val.invalidHotkey"));
    }
  }

  if (raw.preview !== undefined && typeof raw.preview !== "string") {
    errors.push(t("val.invalidStringField", { field: "preview" }));
  }
  if (raw.skipDialect !== undefined && typeof raw.skipDialect !== "boolean") {
    errors.push(t("val.invalidBooleanField", { field: "skipDialect" }));
  }

  if (type === "text") {
    if (typeof raw.trigger !== "string") {
      errors.push(t("val.invalidStringField", { field: "trigger" }));
    } else if (triggerMode !== "hotkey" && raw.trigger.length === 0) {
      errors.push(t("val.textEmptyTrigger"));
    }
    if (typeof raw.replacement !== "string") {
      errors.push(t("val.invalidStringField", { field: "replacement" }));
    } else if (raw.replacement.length === 0) {
      errors.push(t("val.textEmptyReplace"));
    }
  } else if (type === "regex") {
    const trigger = typeof raw.trigger === "string" ? raw.trigger : null;
    const flags = raw.flags === undefined ? "" : raw.flags;

    if (trigger === null) {
      errors.push(t("val.invalidStringField", { field: "trigger" }));
    } else if (triggerMode !== "hotkey" && trigger.length === 0) {
      errors.push(t("val.regexEmptyTrigger"));
    }
    if (typeof raw.replacement !== "string") {
      errors.push(t("val.invalidStringField", { field: "replacement" }));
    } else if (raw.replacement.length === 0) {
      errors.push(t("val.regexEmptyReplace"));
    }
    validateRegexTrigger(trigger, flags, errors);
  } else if (type === "js") {
    const name = typeof raw.name === "string" ? raw.name : "";
    const code = typeof raw.code === "string" ? raw.code : "";
    if (name.trim().length === 0) {
      errors.push(t("val.jsEmptyName"));
    }
    if (code.trim().length === 0) {
      errors.push(t("val.jsEmptyCode"));
    } else {
      try {
        compileJsCallback(code);
      } catch (err) {
        errors.push(t("val.jsSyntax", { msg: formatErrorMessage(err) }));
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validates an entire `rules.json` structure including rule completeness and ID uniqueness.
 */
export function validateRulesFile(raw: unknown): ValidationResult {
  if (!isRecord(raw)) {
    return { valid: false, errors: [t("val.fileRoot")] };
  }
  if (raw.version !== 1) {
    return { valid: false, errors: [t("val.fileVersion")] };
  }
  if (!Array.isArray(raw.rules)) {
    return { valid: false, errors: [t("val.fileRulesArray")] };
  }

  const errors: string[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < raw.rules.length; i++) {
    const item: unknown = raw.rules[i];
    const res = validateRule(item);
    if (!res.valid) {
      const label = isRecord(item) && typeof item.id === "string" && item.id ? item.id : `#${i + 1}`;
      for (const msg of res.errors) {
        errors.push(t("val.rulePrefix", { label, msg }));
      }
    }
    if (isRecord(item) && typeof item.id === "string" && item.id.trim().length > 0) {
      if (seenIds.has(item.id)) {
        errors.push(t("val.duplicateId", { id: item.id }));
      }
      seenIds.add(item.id);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function isValidRulesFileData(raw: unknown): raw is RulesFileData {
  return validateRulesFile(raw).valid;
}

export function cloneRule<T extends InputRule>(rule: T): T {
  const copy = JSON.parse(JSON.stringify(rule)) as T;
  const cleanGuards = sanitizeGuards(copy.guards);
  if (cleanGuards) copy.guards = cleanGuards;
  else delete copy.guards;
  return copy;
}
