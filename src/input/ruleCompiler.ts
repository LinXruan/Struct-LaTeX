import { createCommandLookup, extractLatexCommands } from "./commandCatalog";
import { expandTemplate } from "./contextBuilder";
import { isValidConfirmKey, normalizeHotkey, normalizeKeyCombo } from "./keybindUtils";
import {
  InputRule,
  InputRuleHelpers,
  JsInputRule,
  JsRuleFn,
  RegexInputRule,
  TextInputRule,
} from "./types";
import { compileJsCallback, validateRule } from "./validation";

export interface CompiledTextRule {
  kind: "text";
  rule: TextInputRule;
  lastChar: string;
}

export interface CompiledRegexRule {
  kind: "regex";
  rule: RegexInputRule;
  pattern: RegExp;
}

export interface CompiledJsRule {
  kind: "js";
  rule: JsInputRule;
  fn: JsRuleFn;
}

export type CompiledRule = CompiledTextRule | CompiledRegexRule | CompiledJsRule;

export interface CompiledRuleSet {
  autoRules: CompiledRule[];
  confirmRulesByKey: Map<string, CompiledRule[]>;
  hotkeyRules: Map<string, CompiledRule[]>;
  chordPrefixes: Map<string, CompiledRule[]>;
  chordRules: Map<string, CompiledRule[]>;
  /** Rule-aware helper set (includes commands harvested from compiled rule replacements). */
  helpers: InputRuleHelpers | null;
  compileErrors: string[];
}

export function compileValidatedRule(rule: InputRule): CompiledRule {
  if (rule.type === "text") {
    const trigger = rule.trigger;
    return {
      kind: "text",
      rule,
      lastChar: trigger.length > 0 ? trigger[trigger.length - 1] : "",
    };
  }

  if (rule.type === "regex") {
    const pattern = new RegExp(`(?:${rule.trigger})$`, rule.flags ?? "");
    return { kind: "regex", rule, pattern };
  }

  const fn = compileJsCallback<JsRuleFn>(rule.code);
  return { kind: "js", rule, fn };
}

function collectRuleHelpers(
  rules: readonly InputRule[],
  skipValidation: boolean
): InputRuleHelpers | null {
  const harvestedCommands: string[] = [];
  for (const rule of rules) {
    if (!rule.enabled || rule.scope === "text" || (rule.type !== "text" && rule.type !== "regex")) {
      continue;
    }
    if (!skipValidation && !validateRule(rule).valid) continue;
    for (const cmd of extractLatexCommands(rule.replacement)) {
      harvestedCommands.push(cmd);
    }
  }

  const lookup = createCommandLookup(harvestedCommands);
  return lookup.hasExtras
    ? {
        isKnownCommand: lookup.isKnownCommand,
        isCommandPrefix: lookup.isCommandPrefix,
        expandTemplate,
      }
    : null;
}

/**
 * Builds rule-aware helpers including LaTeX commands harvested from enabled, valid text/regex rules.
 */
export function buildRuleHelpers(rules: readonly InputRule[]): InputRuleHelpers | null {
  return collectRuleHelpers(rules, false);
}

function pushToMap<T>(map: Map<string, T[]>, key: string, item: T): void {
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

/**
 * Compiles enabled and valid rules into runtime indices preserving rule list priority order.
 */
export function compileRules(rules: readonly InputRule[]): CompiledRuleSet {
  const autoRules: CompiledRule[] = [];
  const confirmRulesByKey = new Map<string, CompiledRule[]>();
  const hotkeyRules = new Map<string, CompiledRule[]>();
  const chordPrefixes = new Map<string, CompiledRule[]>();
  const chordRules = new Map<string, CompiledRule[]>();
  const validRules: InputRule[] = [];
  const compileErrors: string[] = [];

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const validation = validateRule(rule);
    if (!validation.valid) {
      compileErrors.push(`[${rule.id}] ${validation.errors.join("; ")}`);
      continue;
    }

    validRules.push(rule);
    const compiled = compileValidatedRule(rule);

    if (rule.triggerMode === "auto") {
      autoRules.push(compiled);
      continue;
    }

    if (rule.triggerMode === "confirm") {
      if (isValidConfirmKey(rule.confirmKey)) {
        const key = normalizeKeyCombo(rule.confirmKey!)!;
        pushToMap(confirmRulesByKey, key, compiled);
      }
      continue;
    }

    if (rule.triggerMode === "hotkey" && rule.hotkey) {
      const normalized = normalizeHotkey(rule.hotkey);
      if (!normalized) continue;
      const steps = normalized.split(" ");
      if (steps.length === 1) {
        pushToMap(hotkeyRules, steps[0], compiled);
      } else if (steps.length === 2) {
        pushToMap(chordPrefixes, steps[0], compiled);
        pushToMap(chordRules, normalized, compiled);
      }
    }
  }

  return {
    autoRules,
    confirmRulesByKey,
    hotkeyRules,
    chordPrefixes,
    chordRules,
    helpers: collectRuleHelpers(validRules, true),
    compileErrors,
  };
}
