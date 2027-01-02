import { t } from "../i18n";
import { stripUtf8Bom } from "./ruleHash";
import { InputRule, RulesFileData } from "./types";
import { cloneRule, formatErrorMessage, isRecord, validateRule, validateRulesFile } from "./validation";

export type RuleImportMode = "merge" | "replace";
export type RuleImportSourceKind = "file" | "array" | "single";

export interface ParsedRuleImportPayload {
  readonly sourceKind: RuleImportSourceKind;
  readonly rules: InputRule[];
  readonly counts: {
    readonly text: number;
    readonly regex: number;
    readonly js: number;
  };
}

export type RuleImportParseResult =
  | { readonly ok: true; readonly payload: ParsedRuleImportPayload }
  | { readonly ok: false; readonly errors: string[] };

export interface MergeRuleImportSummary {
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly preservedCount: number;
  readonly totalCount: number;
  readonly mergedRules: InputRule[];
}

/**
 * Strips UTF-8 BOM, outer whitespace, and an optional outer Markdown fenced code block
 * (e.g. ```json ... ```) commonly produced by AI chat responses.
 */
export function stripJsonCodeFence(raw: string): string {
  const trimmed = stripUtf8Bom(raw).trim();
  const match = /^```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

function countRuleTypes(rules: readonly InputRule[]): { text: number; regex: number; js: number } {
  let text = 0;
  let regex = 0;
  let js = 0;
  for (const rule of rules) {
    if (rule.type === "text") text++;
    else if (rule.type === "regex") regex++;
    else js++;
  }
  return { text, regex, js };
}

function validateRuleBatch(
  items: readonly unknown[]
): { ok: true; rules: InputRule[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const validated: InputRule[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const res = validateRule(item);
    if (!res.valid) {
      const label = isRecord(item) && typeof item.id === "string" && item.id ? item.id : `#${i + 1}`;
      for (const msg of res.errors) {
        errors.push(t("val.rulePrefix", { label, msg }));
      }
      continue;
    }
    const rule = cloneRule(item as InputRule);
    if (seenIds.has(rule.id)) {
      errors.push(t("val.duplicateId", { id: rule.id }));
      continue;
    }
    seenIds.add(rule.id);
    validated.push(rule);
  }

  return errors.length === 0 ? { ok: true, rules: validated } : { ok: false, errors };
}

/**
 * Parses and strictly validates user/AI-pasted JSON in any of three supported shapes:
 * full `rules.json` object, array of `InputRule`, or a single `InputRule` object.
 */
export function parseRuleImportPayload(raw: string): RuleImportParseResult {
  const cleaned = stripJsonCodeFence(raw);
  if (cleaned.length === 0) {
    return { ok: false, errors: [t("import.errEmpty")] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return { ok: false, errors: [t("import.errJsonSyntax", { msg: formatErrorMessage(err) })] };
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return { ok: false, errors: [t("import.errEmptyArray")] };
    }
    const batch = validateRuleBatch(parsed);
    if (!batch.ok) return batch;
    return {
      ok: true,
      payload: { sourceKind: "array", rules: batch.rules, counts: countRuleTypes(batch.rules) },
    };
  }

  if (!isRecord(parsed)) {
    return { ok: false, errors: [t("val.fileRoot")] };
  }

  if ("version" in parsed || "rules" in parsed) {
    const fileVal = validateRulesFile(parsed);
    if (!fileVal.valid) {
      return { ok: false, errors: fileVal.errors };
    }
    const rules = (parsed as unknown as RulesFileData).rules.map((r) => cloneRule(r));
    return {
      ok: true,
      payload: { sourceKind: "file", rules, counts: countRuleTypes(rules) },
    };
  }

  const single = validateRule(parsed);
  if (!single.valid) {
    return { ok: false, errors: single.errors };
  }
  const cloned = cloneRule(parsed as unknown as InputRule);
  return {
    ok: true,
    payload: { sourceKind: "single", rules: [cloned], counts: countRuleTypes([cloned]) },
  };
}

/**
 * Merges incoming validated rules into `existing`:
 * - Rules whose `id` matches an existing rule replace that rule in-place;
 * - Brand-new rules are prepended to the top in their incoming order so they take immediate priority.
 */
export function summarizeMergeImport(
  existing: readonly InputRule[],
  incoming: readonly InputRule[]
): MergeRuleImportSummary {
  const incomingById = new Map<string, InputRule>();
  for (const rule of incoming) {
    incomingById.set(rule.id, cloneRule(rule));
  }

  const existingIds = new Set<string>();
  const updatedExisting: InputRule[] = [];
  let updatedCount = 0;

  for (const rule of existing) {
    existingIds.add(rule.id);
    const replacement = incomingById.get(rule.id);
    if (replacement) {
      updatedExisting.push(replacement);
      updatedCount++;
    } else {
      updatedExisting.push(cloneRule(rule));
    }
  }

  const brandNew: InputRule[] = [];
  for (const rule of incoming) {
    if (!existingIds.has(rule.id)) {
      brandNew.push(cloneRule(rule));
    }
  }

  const mergedRules = [...brandNew, ...updatedExisting];
  return {
    addedCount: brandNew.length,
    updatedCount,
    preservedCount: existing.length - updatedCount,
    totalCount: mergedRules.length,
    mergedRules,
  };
}
