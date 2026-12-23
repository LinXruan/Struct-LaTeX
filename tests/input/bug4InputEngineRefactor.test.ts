import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defineLanguageFacet, Language, language } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Input, NodeSet, NodeType, Parser, PartialParse, Tree } from "@lezer/common";
import { runMathInputTriggers } from "../../src/editor/mathTriggerRunner";
import { extractLatexCommands, isKnownCommand } from "../../src/input/commandCatalog";
import { buildRuleContext, splitLastCodePoint } from "../../src/input/contextBuilder";
import { createDefaultRules } from "../../src/input/defaultRules";
import { evaluateRulePreview } from "../../src/input/previewEvaluator";
import { buildRuleHelpers, compileRules } from "../../src/input/ruleCompiler";
import { evaluateAutoInput } from "../../src/input/ruleEngine";
import {
  cloneTriggerRule,
  compileTriggerRules,
  evaluateTriggerPreview,
  validateTriggerFile,
  validateTriggerRule,
} from "../../src/input/triggerEngine";
import { TriggerRule } from "../../src/input/triggerTypes";
import { InputRule, RegexInputRule } from "../../src/input/types";
import {
  cloneRule,
  hasUnsafeRegexQuantifiers,
  runGuardedJsCallback,
  validateRule,
  validateRulesFile,
} from "../../src/input/validation";
import { buildMathTree } from "../../src/parser/builder";

const DEFAULT_RULES = createDefaultRules("zh");
const DEFAULT_COMPILED = compileRules(DEFAULT_RULES);

function makeMathCtx(before: string, key: string, after = "") {
  const tree = buildMathTree(before + after, { parseAmbiguousBars: true });
  return buildRuleContext({
    key,
    before,
    after,
    inMath: true,
    inBlockMath: false,
    inCode: false,
    tree,
    relPos: before.length,
    helpers: DEFAULT_COMPILED.helpers,
  });
}

function simulateMathTyping(sequence: string): string {
  let text = "";
  for (const ch of sequence) {
    const ctx = makeMathCtx(text, ch);
    const hit = evaluateAutoInput(DEFAULT_COMPILED, ctx, "latex");
    if (hit) {
      const full = text + ch;
      const start = Math.max(0, full.length - hit.action.replaceLength);
      text = full.slice(0, start) + hit.action.insert;
    } else {
      text += ch;
    }
  }
  return text;
}

describe("BUG 4 — Pure Input Engine Refactoring (PLAN 89)", () => {
  it("I-01: types all 30 previously missing AMS/MathJax commands char-by-char without splitting or false triggers", () => {
    const commands = [
      "\\cancelto",
      "\\circlearrowleft",
      "\\circlearrowright",
      "\\circeq",
      "\\circledast",
      "\\circledcirc",
      "\\bigtriangleup",
      "\\bigtriangledown",
      "\\leftarrowtail",
      "\\rightarrowtail",
      "\\rightsquigarrow",
      "\\rightrightarrows",
      "\\leftleftarrows",
      "\\leftrightarrows",
      "\\trianglelefteq",
      "\\trianglerighteq",
      "\\subseteqq",
      "\\supseteqq",
      "\\subsetneqq",
      "\\supsetneqq",
      "\\approxeq",
      "\\doteqdot",
      "\\divideontimes",
      "\\precsim",
      "\\succsim",
      "\\preccurlyeq",
      "\\succcurlyeq",
      "\\precapprox",
      "\\succapprox",
      "\\operatornamewithlimits",
    ];

    for (const cmd of commands) {
      assert.equal(isKnownCommand(cmd), true, `Expected catalog to include ${cmd}`);
      assert.equal(simulateMathTyping(cmd), cmd, `Typing ${cmd} must stay intact`);
    }
  });

  it("I-02: blocks math rules inside closed and unclosed raw slots (\\href, \\label, \\textcolor) while allowing math slots", () => {
    const blockedSamples: Array<[string, string, string]> = [
      ["\\href{https:", "/", "}{y}"],
      ["\\href{https:", "_", "}{y}"],
      ["\\label{sec:a", "_", "}"],
      ["\\label{sec:a", "/", "}"],
      ["\\textcolor{a", "_", "}{x}"],
      ["\\href{https:", "/", ""],
      ["\\label{sec:a", "_", ""],
      ["\\textcolor{a", "_", ""],
      ["\\textcolor[RGB]{255", "_", ""],
    ];

    for (const [before, key, after] of blockedSamples) {
      const ctx = makeMathCtx(before, key, after);
      assert.equal(ctx.inTextMode, true, `Expected non-math slot for ${before}|${after}`);
      const hit = evaluateAutoInput(DEFAULT_COMPILED, ctx, "latex");
      assert.equal(hit, null, `Expected no math rule trigger for "${before}" + "${key}"`);
    }

    // Second argument of \href and \textcolor IS a math slot and must still trigger math rules
    for (const [before, key, after] of [
      ["\\href{https://a.b}{x", "/", "}"],
      ["\\href{https://a.b}{x", "_", ""],
      ["\\textcolor{red}{x", "_", "}"],
      ["\\textcolor{red}{x", "/", ""],
    ]) {
      const ctx = makeMathCtx(before, key, after);
      assert.equal(ctx.inTextMode, false, `Expected math slot for ${before}|${after}`);
      const hit = evaluateAutoInput(DEFAULT_COMPILED, ctx, "latex");
      assert.ok(hit, `Expected math rule trigger inside math slot for "${before}" + "${key}"`);
    }
  });

  it("I-04: rx-chain-* enforces even preceding backslashes so align line-break \\\\ is never swallowed", () => {
    // Must NOT trigger after `\\` (line break)
    for (const [before, key] of [
      ["\\\\le", "="],
      ["\\\\le", ">"],
      ["\\\\leftarrow", ">"],
      ["a \\\\le", "="],
      ["\\\\\\\\le", "="],
    ]) {
      const hit = evaluateAutoInput(DEFAULT_COMPILED, makeMathCtx(before, key), "latex");
      assert.equal(hit, null, `Expected no chain arrow trigger for "${before}" + "${key}"`);
    }

    // MUST trigger on valid single-backslash or `\\` + `\cmd` (3 backslashes) or Unicode form
    const validCases: Array<[string, string, string]> = [
      ["\\le", "=", "\\Leftarrow"],
      ["\\le", ">", "\\Leftrightarrow"],
      ["\\leftarrow", ">", "\\leftrightarrow"],
      ["\\\\\\le", "=", "\\\\\\Leftarrow"],
      ["a \\le", "=", "a \\Leftarrow"],
      ["≤", "=", "\\Leftarrow"],
    ];
    for (const [before, key, expected] of validCases) {
      const full = before + key;
      const hit = evaluateAutoInput(DEFAULT_COMPILED, makeMathCtx(before, key), "latex");
      assert.ok(hit, `Expected chain arrow trigger for "${before}" + "${key}"`);
      const out = full.slice(0, full.length - hit.action.replaceLength) + hit.action.insert;
      assert.equal(out, expected);
    }
  });

  it("I-05 & I-11: fills all adjacent empty {} placeholders and canonicalizes Unicode rule.preview", () => {
    const fracRule: InputRule = {
      id: "t-frac-adj",
      name: "frac",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "/",
      replacement: "\\frac{$0}{}",
    };
    assert.equal(evaluateRulePreview(fracRule, "latex").tex, "\\frac{\\square}{\\square}");

    const tripleEmpty: InputRule = {
      ...fracRule,
      id: "t-triple",
      replacement: "x{}{}{}",
    };
    assert.equal(evaluateRulePreview(tripleEmpty, "latex").tex, "x{\\square}{\\square}{\\square}");

    const unicodePreviewRule: InputRule = {
      ...fracRule,
      id: "t-uni-preview",
      preview: "α + β",
    };
    const previewLatex = evaluateRulePreview(unicodePreviewRule, "latex");
    assert.equal(previewLatex.tex, "\\alpha + \\beta");
    assert.equal(previewLatex.rawOutput, "\\alpha + \\beta");

    const previewUnicode = evaluateRulePreview(unicodePreviewRule, "unicode");
    assert.equal(previewUnicode.tex, "\\alpha + \\beta");
    assert.equal(previewUnicode.rawOutput, "α + β");
  });

  it("I-08: upgrades empty inline $|$ after escaped \\$ to display $$...$$", () => {
    for (const key of ["$", "￥"]) {
      const ctx = buildRuleContext({
        key,
        before: "a \\$$",
        after: "$",
        inMath: true,
        inBlockMath: false,
        inCode: false,
        tree: buildMathTree("", { parseAmbiguousBars: true }),
        relPos: 0,
      });
      const hit = evaluateAutoInput(DEFAULT_COMPILED, ctx, "latex");
      assert.ok(hit, `Expected block upgrade for a \\$$|$ with key ${key}`);
      assert.equal(hit.action.replaceLength, 2);
      assert.equal(hit.action.deleteAfter, 1);
      assert.equal(hit.action.insert, "$$\n\n$$");
    }

    // Escaped backslash `\\` followed by real `$$` must NOT upgrade as single `$`
    const realDoubleCtx = buildRuleContext({
      key: "$",
      before: "a \\\\$$",
      after: "$",
      inMath: false,
      inBlockMath: false,
      inCode: false,
      tree: null,
      relPos: 0,
    });
    const realDoubleHit = evaluateAutoInput(DEFAULT_COMPILED, realDoubleCtx, "latex");
    assert.ok(realDoubleHit);
    assert.notEqual(realDoubleHit.action.insert, "$$\n\n$$");
  });

  it("I-10: previewEvaluator honors 100% of ruleEngine guards and matches runtime across all built-in regex rules", () => {
    const rxBf = DEFAULT_RULES.find((r) => r.id === "rx-bf") as RegexInputRule;
    const rxSup = DEFAULT_RULES.find((r) => r.id === "rx-fast-sup") as RegexInputRule;
    assert.ok(rxBf && rxSup);

    // Guarded mismatches must fail preview just like runtime
    assert.ok(evaluateRulePreview({ ...rxBf, exampleInput: "xbfy" }, "latex").error);
    assert.ok(evaluateRulePreview({ ...rxSup, exampleInput: "\\pw2" }, "latex").error);
    assert.ok(evaluateRulePreview({ ...rxBf, exampleInput: "\\text{bfx" }, "latex").error);

    // Every built-in regex rule preview must match runtime output on its exampleInput
    for (const rule of DEFAULT_RULES) {
      if (rule.type !== "regex" || !rule.exampleInput) continue;
      const preview = evaluateRulePreview(rule, "latex", { helpers: DEFAULT_COMPILED.helpers });
      assert.equal(preview.error, undefined, `Built-in regex ${rule.id} preview failed: ${preview.error}`);

      const { before, key } = splitLastCodePoint(rule.exampleInput);
      const singleCompiled = compileRules([rule]);
      const runtime = evaluateAutoInput(singleCompiled, makeMathCtx(before, key), "latex");
      assert.ok(runtime, `Built-in regex ${rule.id} runtime failed on ${rule.exampleInput}`);
      const prefixKeep = rule.exampleInput.slice(
        0,
        Math.max(0, rule.exampleInput.length - runtime.action.replaceLength)
      );
      assert.equal(preview.rawOutput, prefixKeep + runtime.action.insert);
    }
  });

  it("I-12: extractLatexCommands checks backslash parity, collectRuleHelpers skips text scope, and mathTriggerRunner injects helpers", () => {
    assert.deepEqual(extractLatexCommands("\\foo \\\\bar \\\\\\baz \\\\\\\\qux"), ["\\foo", "\\baz"]);

    const textScopeRule: InputRule = {
      id: "t-text-only",
      name: "text cmd",
      group: "g",
      type: "text",
      enabled: true,
      scope: "text",
      triggerMode: "auto",
      trigger: "tc",
      replacement: "\\myCustomTextWord",
    };
    const mathEscapedRule: InputRule = {
      id: "t-math-escaped",
      name: "escaped",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "me",
      replacement: "\\\\notACmd \\myRealMathCmd",
    };
    const helpers = buildRuleHelpers([textScopeRule, mathEscapedRule]);
    assert.ok(helpers);
    assert.equal(helpers.isKnownCommand("\\myCustomTextWord"), false);
    assert.equal(helpers.isKnownCommand("\\notACmd"), false);
    assert.equal(helpers.isKnownCommand("\\myRealMathCmd"), true);

    // Trigger preview & mathTriggerRunner both see injected helpers
    const jsTrigger: TriggerRule = {
      id: "trig-custom-cmd",
      name: "custom cmd trigger",
      group: "g",
      type: "js",
      enabled: true,
      exampleInput: "x",
      code: 'return ctx.helpers.isKnownCommand("\\\\myRealMathCmd") ? 1 : null;',
    };
    assert.equal(evaluateTriggerPreview(jsTrigger, true, null).matched, false);
    assert.equal(evaluateTriggerPreview(jsTrigger, true, helpers).matched, true);

    const nodeSet = new NodeSet([
      NodeType.none,
      NodeType.define({ id: 1, name: "Document", top: true }),
      NodeType.define({ id: 2, name: "formatting-math-begin" }),
      NodeType.define({ id: 3, name: "math" }),
      NodeType.define({ id: 4, name: "formatting-math-end" }),
    ]);
    const parser = new (class extends Parser {
      createParse(input: Input): PartialParse {
        const text = input.read(0, input.length);
        const buffer = [2, 0, 1, 4, 3, 1, text.length - 1, 4, 4, text.length - 1, text.length, 4];
        const tree = Tree.build({ buffer, nodeSet, topID: 1, length: text.length });
        return { parsedPos: text.length, stoppedAt: null, stopAt() {}, advance: () => tree };
      }
    })();
    const mockMathLang = new Language(defineLanguageFacet({}), parser, [], "mock-math");
    const state = EditorState.create({
      doc: "$a$",
      selection: { anchor: 2 },
      extensions: [language.of(mockMathLang)],
    });
    const fakeView = { state, composing: false } as unknown as EditorView;
    const compiledTriggers = compileTriggerRules([jsTrigger]);
    let dispatched = false;
    const ok = runMathInputTriggers(
      fakeView,
      2,
      "x",
      {
        getTriggerRules: () => compiledTriggers,
        getHelpers: () => helpers,
      },
      () => {
        dispatched = true;
        return true;
      }
    );
    assert.equal(ok, true);
    assert.equal(dispatched, true);
  });

  it("S-11: rejects malformed schema fields in rules/triggers and normalizes guards on clone", () => {
    const validBase = {
      id: "r1",
      name: "ok",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "a",
      replacement: "b",
    };
    assert.equal(validateRule(validBase).valid, true);
    assert.equal(validateRule({ ...validBase, guards: "invalid" }).valid, false);
    assert.equal(validateRule({ ...validBase, guards: 42 }).valid, false);
    assert.equal(validateRule({ ...validBase, guards: [] }).valid, false);
    assert.equal(validateRule({ ...validBase, guards: { wordBoundary: "yes" } }).valid, false);
    assert.equal(validateRule({ ...validBase, enabled: "false" }).valid, false);
    assert.equal(validateRule({ ...validBase, name: 123 }).valid, false);
    assert.equal(validateRule({ ...validBase, group: null }).valid, false);
    assert.equal(validateRule({ ...validBase, skipDialect: "true" }).valid, false);
    assert.equal(
      validateRulesFile({ version: 1, rules: [{ ...validBase, guards: "invalid" }] }).valid,
      false
    );

    const validTrig = {
      id: "t1",
      name: "ok",
      group: "g",
      type: "text",
      enabled: true,
      trigger: "o",
    };
    assert.equal(validateTriggerRule(validTrig).valid, true);
    assert.equal(validateTriggerRule({ ...validTrig, guards: "invalid" }).valid, false);
    assert.equal(validateTriggerRule({ ...validTrig, enabled: "false" }).valid, false);
    assert.equal(validateTriggerRule({ ...validTrig, name: 123 }).valid, false);
    assert.equal(validateTriggerRule({ ...validTrig, group: null }).valid, false);
    assert.equal(
      validateTriggerFile({ version: 1, jumpRules: [{ ...validTrig, guards: 42 }], deleteRules: [] }).valid,
      false
    );

    const clonedRule = cloneRule({ ...validBase, guards: "bad" } as unknown as InputRule);
    assert.equal(clonedRule.guards, undefined);
    const clonedTrig = cloneTriggerRule({ ...validTrig, guards: 42 } as unknown as TriggerRule);
    assert.equal(clonedTrig.guards, undefined);
  });

  it("I-14: blocks ReDoS nested quantifiers and guards JS callbacks with input clamping & slow circuit breaker", () => {
    for (const badPattern of ["(a+)+b", "(.*)*", "([a-z]+){2,}", "((a+))+", "(a{1,3})+"]) {
      assert.equal(hasUnsafeRegexQuantifiers(badPattern), true, `Expected ReDoS block for ${badPattern}`);
      assert.equal(
        validateRule({
          id: "redos",
          name: "redos",
          group: "g",
          type: "regex",
          enabled: true,
          scope: "math",
          triggerMode: "auto",
          trigger: badPattern,
          replacement: "x",
        }).valid,
        false
      );
      assert.equal(
        validateTriggerRule({
          id: "redos-t",
          name: "redos",
          group: "g",
          type: "regex",
          enabled: true,
          trigger: badPattern,
        }).valid,
        false
      );
    }

    for (const safePattern of ["(^|[^\\\\])((?:\\\\\\\\)*)(?:\\\\le|≤)=", "bf([a-zA-Z])", "(a|b)+"]) {
      assert.equal(hasUnsafeRegexQuantifiers(safePattern), false, `Expected safe pattern: ${safePattern}`);
    }

    // Input clamping on oversized context
    let seenBeforeLen = -1;
    let seenAfterLen = -1;
    const clampFn = (ctx: { before: string; after: string }) => {
      seenBeforeLen = ctx.before.length;
      seenAfterLen = ctx.after.length;
      return "ok";
    };
    const hugeCtx = buildRuleContext({
      key: "x",
      before: "a".repeat(8000),
      after: "b".repeat(3000),
      inMath: true,
      inBlockMath: false,
      inCode: false,
      tree: null,
      relPos: 8000,
    });
    const clampedRes = runGuardedJsCallback(clampFn, hugeCtx);
    assert.equal(clampedRes.ok, true);
    assert.equal(seenBeforeLen, 4096);
    assert.equal(seenAfterLen, 1024);

    // Consecutive slow execution circuit breaker
    let clock = 0;
    let calls = 0;
    const errors: string[] = [];
    const slowFn = () => {
      calls++;
      clock += 80;
      return "slow";
    };
    const cfg = { slowThresholdMs: 50, maxSlowStreak: 3, now: () => clock };
    const smallCtx = makeMathCtx("a", "b");

    assert.equal(runGuardedJsCallback(slowFn, smallCtx, (m) => errors.push(m), cfg).ok, true);
    assert.equal(runGuardedJsCallback(slowFn, smallCtx, (m) => errors.push(m), cfg).ok, true);
    assert.equal(errors.length, 0);
    // 3rd consecutive slow call trips the breaker and reports once
    assert.equal(runGuardedJsCallback(slowFn, smallCtx, (m) => errors.push(m), cfg).ok, true);
    assert.equal(errors.length, 1);
    assert.equal(calls, 3);
    // 4th call is short-circuited without executing slowFn
    assert.equal(runGuardedJsCallback(slowFn, smallCtx, (m) => errors.push(m), cfg).ok, false);
    assert.equal(calls, 3);
  });
});
