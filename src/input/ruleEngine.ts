import { wouldMergeControlWord } from "../parser/tokenizer";
import {
  expandTemplate,
  finalizeExpandedStops,
  parseTabstopMarker,
  slicesBackslashToken,
} from "./contextBuilder";
import { convertOutputDialectWithOffsets } from "./dialectConverter";
import { CompiledRule, CompiledRuleSet } from "./ruleCompiler";
import {
  ExpandedTemplate,
  InputRule,
  InputRuleContext,
  InputRuleHelpers,
  MatchResult,
  OutputDialect,
  ResolvedRuleAction,
} from "./types";
import { runGuardedJsCallback, sanitizeJsRuleAction } from "./validation";

export { evaluateRulePreview } from "./previewEvaluator";
export type { RulePreviewOptions } from "./previewEvaluator";

export type JsErrorReporter = (rule: InputRule, message: string) => void;

export type EvaluationContext =
  | InputRuleContext
  | { math: InputRuleContext | null; line: InputRuleContext };

function pickContext(rule: InputRule, input: EvaluationContext): InputRuleContext {
  if ("text" in input) return input;
  if (rule.scope === "math" && input.math) return input.math;
  return input.line;
}

function isExcludedInCommand(rule: InputRule): boolean {
  return rule.guards?.excludeInCommand ?? rule.scope === "math";
}

function passesContextGuards(rule: InputRule, ctx: InputRuleContext): boolean {
  if (rule.scope === "math" && (!ctx.inMath || ctx.inCode)) return false;
  if (rule.scope === "text" && (ctx.inMath || ctx.inCode)) return false;

  const isMathRule = rule.scope === "math";
  const guards = rule.guards ?? {};
  const excludeText = guards.excludeInTextMode ?? isMathRule;
  const excludeEnv = guards.excludeInEnvName ?? isMathRule;
  const excludeCmd = isExcludedInCommand(rule);

  if (excludeText && ctx.inTextMode) return false;
  if (excludeEnv && ctx.inEnvName) return false;
  if (excludeCmd && ctx.inCommandTyping) return false;
  return true;
}

function passesWordBoundary(rule: InputRule, text: string, matchStart: number): boolean {
  if (!rule.guards?.wordBoundary || matchStart <= 0) return true;
  return !/[a-zA-Z]/.test(text[matchStart - 1]);
}

export function expandRegexTemplate(replacement: string, groups: readonly string[]): string {
  return replacement.replace(/\$([1-9]\d*)/g, (_, idxStr: string) => {
    const idx = Number(idxStr);
    return groups[idx] ?? "";
  });
}

/**
 * Expands a regex replacement template in a single pass:
 * - Unescaped `$0` and `${N}` (`N >= 0`) record ordered cursor/tabstop positions and are stripped.
 * - `$1`, `$2`, ... append captured group text verbatim without re-scanning captured content.
 */
export function expandRegexReplacement(
  replacement: string,
  groups: readonly string[]
): ExpandedTemplate {
  let out = "";
  const stops = new Map<number, number>();
  let i = 0;

  while (i < replacement.length) {
    if (replacement[i] === "$" && i + 1 < replacement.length) {
      const marker = parseTabstopMarker(replacement, i);
      if (marker) {
        if (!stops.has(marker.stopIndex)) stops.set(marker.stopIndex, out.length);
        i = marker.end;
        continue;
      }
      const next = replacement[i + 1];
      if (next >= "1" && next <= "9") {
        let end = i + 2;
        while (end < replacement.length && replacement[end] >= "0" && replacement[end] <= "9") {
          end++;
        }
        const idx = Number(replacement.slice(i + 1, end));
        out += groups[idx] ?? "";
        i = end;
        continue;
      }
    }
    out += replacement[i];
    i++;
  }

  return finalizeExpandedStops(out, stops);
}

function resolveRawRuleAction(
  compiled: CompiledRule,
  ctx: InputRuleContext,
  allowTextMatchWithoutTrigger: boolean,
  onJsError?: JsErrorReporter
): ResolvedRuleAction | null {
  if (compiled.kind === "text") {
    const trigger = compiled.rule.trigger;
    if (trigger.length === 0) {
      if (!allowTextMatchWithoutTrigger) return null;
      const expanded = expandTemplate(compiled.rule.replacement);
      return { replaceLength: 0, deleteAfter: 0, ...expanded };
    }

    if (ctx.text.length < trigger.length) return null;
    if (ctx.text[ctx.text.length - 1] !== compiled.lastChar) return null;
    if (!ctx.text.endsWith(trigger)) return null;

    const matchStart = ctx.text.length - trigger.length;
    if (!passesWordBoundary(compiled.rule, ctx.text, matchStart)) return null;

    const expanded = expandTemplate(compiled.rule.replacement);
    return { replaceLength: trigger.length, deleteAfter: 0, ...expanded };
  }

  if (compiled.kind === "regex") {
    if (compiled.rule.trigger.length === 0) {
      if (!allowTextMatchWithoutTrigger) return null;
      const expanded = expandTemplate(compiled.rule.replacement);
      return { replaceLength: 0, deleteAfter: 0, ...expanded };
    }

    const match = compiled.pattern.exec(ctx.text);
    if (!match || match[0].length === 0) return null;
    if (!passesWordBoundary(compiled.rule, ctx.text, match.index)) return null;

    const expanded = expandRegexReplacement(compiled.rule.replacement, match);
    return { replaceLength: match[0].length, deleteAfter: 0, ...expanded };
  }

  const res = runGuardedJsCallback(compiled.fn, ctx, (msg) => onJsError?.(compiled.rule, msg));
  if (!res.ok) return null;
  return sanitizeJsRuleAction(res.value, res.ctx.text.length, res.ctx.after.length);
}

function evaluateCompiledRule(
  compiled: CompiledRule,
  ctx: InputRuleContext,
  allowTextMatchWithoutTrigger: boolean,
  onJsError?: JsErrorReporter
): ResolvedRuleAction | null {
  if (!passesContextGuards(compiled.rule, ctx)) return null;

  const action = resolveRawRuleAction(compiled, ctx, allowTextMatchWithoutTrigger, onJsError);
  if (!action) return null;

  if (
    isExcludedInCommand(compiled.rule) &&
    slicesBackslashToken(ctx.before, ctx.text.length - action.replaceLength)
  ) {
    return null;
  }
  return action;
}

function finalizeDialect(
  rule: InputRule,
  action: ResolvedRuleAction,
  ctx: InputRuleContext,
  dialect: OutputDialect
): ResolvedRuleAction {
  if (rule.skipDialect || dialect === "raw") return action;
  if (rule.scope === "text" || (!ctx.inMath && rule.scope !== "math")) return action;
  const converted = convertOutputDialectWithOffsets(
    action.insert,
    action.cursorOffset,
    action.nextCursorOffsets,
    dialect
  );
  return {
    replaceLength: action.replaceLength,
    deleteAfter: action.deleteAfter,
    insert: converted.insert,
    cursorOffset: converted.cursorOffset,
    ...(converted.nextCursorOffsets ? { nextCursorOffsets: converted.nextCursorOffsets } : {}),
  };
}

function applyControlWordBoundarySpacing(
  rule: InputRule,
  action: ResolvedRuleAction,
  ctx: InputRuleContext
): ResolvedRuleAction {
  if (!ctx.inMath || ctx.inCode || ctx.inTextMode || ctx.inEnvName) return action;

  const leftBefore = ctx.text.slice(0, Math.max(0, ctx.text.length - action.replaceLength));
  const rightAfter = ctx.after.slice(action.deleteAfter);

  let { insert, cursorOffset, nextCursorOffsets } = action;
  let changed = false;

  if (isExcludedInCommand(rule) && wouldMergeControlWord(leftBefore, insert)) {
    insert = " " + insert;
    cursorOffset += 1;
    if (nextCursorOffsets) {
      nextCursorOffsets = nextCursorOffsets.map((pos) => pos + 1);
    }
    changed = true;
  }

  if (wouldMergeControlWord(leftBefore + insert, rightAfter)) {
    insert = insert + " ";
    changed = true;
  }

  return changed
    ? {
        replaceLength: action.replaceLength,
        deleteAfter: action.deleteAfter,
        insert,
        cursorOffset,
        ...(nextCursorOffsets ? { nextCursorOffsets } : {}),
      }
    : action;
}

function finalizeRuleAction(
  rule: InputRule,
  rawAction: ResolvedRuleAction,
  ctx: InputRuleContext,
  dialect: OutputDialect
): ResolvedRuleAction {
  return applyControlWordBoundarySpacing(
    rule,
    finalizeDialect(rule, rawAction, ctx, dialect),
    ctx
  );
}

/**
 * Evaluates a single compiled rule against `ctx`, returning both raw and dialect-converted actions.
 * Shared directly by `previewEvaluator` so previews honor 100% of runtime guards.
 */
export function evaluateSingleRule(
  compiled: CompiledRule,
  ctx: InputRuleContext,
  dialect: OutputDialect,
  allowEmptyTrigger: boolean,
  onJsError?: JsErrorReporter
): { rawAction: ResolvedRuleAction; finalAction: ResolvedRuleAction } | null {
  const rawAction = evaluateCompiledRule(compiled, ctx, allowEmptyTrigger, onJsError);
  if (!rawAction) return null;
  return {
    rawAction,
    finalAction: finalizeRuleAction(compiled.rule, rawAction, ctx, dialect),
  };
}

function matchFirstFromList(
  list: readonly CompiledRule[] | undefined,
  input: EvaluationContext,
  dialect: OutputDialect,
  allowEmptyTrigger: boolean,
  helpersOverride: InputRuleHelpers | null,
  onJsError?: JsErrorReporter
): MatchResult | null {
  if (!list || list.length === 0) return null;
  for (const compiled of list) {
    const baseCtx = pickContext(compiled.rule, input);
    const ctx = helpersOverride ? { ...baseCtx, helpers: helpersOverride } : baseCtx;
    const rawAction = evaluateCompiledRule(compiled, ctx, allowEmptyTrigger, onJsError);
    if (!rawAction) continue;
    return {
      rule: compiled.rule,
      action: finalizeRuleAction(compiled.rule, rawAction, ctx, dialect),
    };
  }
  return null;
}

export function evaluateAutoInput(
  compiledSet: CompiledRuleSet,
  input: EvaluationContext,
  dialect: OutputDialect,
  onJsError?: JsErrorReporter
): MatchResult | null {
  return matchFirstFromList(compiledSet.autoRules, input, dialect, false, compiledSet.helpers, onJsError);
}

export function evaluateConfirmKey(
  compiledSet: CompiledRuleSet,
  input: EvaluationContext,
  confirmKey: string,
  dialect: OutputDialect,
  onJsError?: JsErrorReporter
): MatchResult | null {
  return matchFirstFromList(
    compiledSet.confirmRulesByKey.get(confirmKey),
    input,
    dialect,
    false,
    compiledSet.helpers,
    onJsError
  );
}

export function evaluateHotkey(
  compiledSet: CompiledRuleSet,
  input: EvaluationContext,
  hotkeyComboOrChord: string,
  dialect: OutputDialect,
  onJsError?: JsErrorReporter
): MatchResult | null {
  const list = hotkeyComboOrChord.includes(" ")
    ? compiledSet.chordRules.get(hotkeyComboOrChord)
    : compiledSet.hotkeyRules.get(hotkeyComboOrChord);
  return matchFirstFromList(list, input, dialect, true, compiledSet.helpers, onJsError);
}

/**
 * Returns true if at least one compiled chord rule under `prefix` passes scope and context guards.
 */
export function hasEligibleChordPrefix(
  compiledSet: CompiledRuleSet,
  input: EvaluationContext,
  prefix: string
): boolean {
  const candidates = compiledSet.chordPrefixes.get(prefix);
  if (!candidates || candidates.length === 0) return false;
  for (const compiled of candidates) {
    const ctx = pickContext(compiled.rule, input);
    if (passesContextGuards(compiled.rule, ctx)) return true;
  }
  return false;
}
