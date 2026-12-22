import { t } from "../i18n";
import { isValidConfirmKey, normalizeHotkey } from "./keybindUtils";
import { InputRule, InputRuleContext, ResolvedRuleAction, RulesFileData, ValidationResult } from "./types";

const VALID_TYPES = new Set(["text", "regex", "js"]);
const VALID_SCOPES = new Set(["math", "text", "any"]);
const VALID_MODES = new Set(["auto", "confirm", "hotkey"]);
const VALID_REGEX_FLAGS = /^[ius]*$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Compiles a JS rule or trigger snippet into a callable `(ctx) => ...` function.
 */
export function compileJsCallback<T extends (ctx: InputRuleContext) => unknown>(code: string): T {
  return new Function("ctx", code) as T;
}

/**
 * Returns true when `flags` only contains unique characters from `i`, `u`, `s`.
 */
export function hasUniqueValidRegexFlags(flags: string): boolean {
  return VALID_REGEX_FLAGS.test(flags) && new Set(flags).size === flags.length;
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

  return { replaceLength, deleteAfter, insert: raw.insert, cursorOffset };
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

  if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
    errors.push(t("val.missingId"));
  }
  if (typeof raw.type !== "string" || !VALID_TYPES.has(raw.type)) {
    errors.push(t("val.invalidType"));
  }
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
  if (raw.exampleInput !== undefined && typeof raw.exampleInput !== "string") {
    errors.push(t("val.invalidStringField", { field: "exampleInput" }));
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
    if (typeof flags !== "string" || !hasUniqueValidRegexFlags(flags)) {
      errors.push(t("val.regexInvalidFlags"));
    } else if (trigger !== null) {
      try {
        new RegExp(`(?:${trigger})$`, flags);
      } catch (err) {
        errors.push(t("val.regexSyntax", { msg: formatErrorMessage(err) }));
      }
    }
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
  return JSON.parse(JSON.stringify(rule)) as T;
}
