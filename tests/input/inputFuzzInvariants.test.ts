import assert from "node:assert/strict";
import test from "node:test";
import { buildRuleContext, expandTemplate, slicesBackslashToken } from "../../src/input/contextBuilder";
import { createDefaultRules } from "../../src/input/defaultRules";
import {
  convertOutputDialect,
  convertSourceForMathJaxRender,
  convertTokenTextToLatex,
} from "../../src/input/dialectConverter";
import {
  expandPlatformComboVariants,
  keyboardEventToCombo,
  normalizeComboForPlatform,
  normalizeHotkey,
  normalizeKeyCombo,
  textCharToConfirmKey,
} from "../../src/input/keybindUtils";
import { compileRules } from "../../src/input/ruleCompiler";
import {
  evaluateAutoInput,
  evaluateConfirmKey,
  evaluateHotkey,
  expandRegexReplacement,
  expandRegexTemplate,
} from "../../src/input/ruleEngine";
import {
  compileTriggerRules,
  evaluateTriggerRules,
  resolvePureStructuralDeleteWithTrigger,
  resolvePureStructuralJumpWithTrigger,
  validateTriggerFile,
  validateTriggerRule,
} from "../../src/input/triggerEngine";
import { InputRule, OutputDialect } from "../../src/input/types";
import { validateRule, validateRulesFile } from "../../src/input/validation";
import { buildMathTree } from "../../src/parser/builder";
import { createRng, generateFuzzFormulas } from "../helpers/fuzzGenerator";

const DIALECTS: readonly OutputDialect[] = ["latex", "unicode", "raw"];

const INPUT_EXTREME_SAMPLES: readonly string[] = [
  "",
  "\\",
  "\\\\",
  "\\\\\\",
  "\\\\\\\\",
  "\\$0",
  "\\\\$0",
  "\\\\\\$0",
  "$0$0$0",
  "\\text{α + β = $0}",
  "\\text{未闭合 中文 测试 {嵌套}",
  "\\begin{aligned} a & b \\\\ c & d \\end{aligned}",
  "\\begin{mat",
  "| a | b | c |",
  "> \\alpha + \\beta",
  "（中文括号）α≤β⇒γ∈ℝ",
  "ℝ𝔸ℤ∑∏∫∥⟨x⟩",
  "`inline code` \\alpha",
  "\\frac{a}{b} \\left(x\\right) \\left|y\\right|",
  "x\\mathbb{R}y\\mathbb{z}",
  "\\alpha x \\beta y",
  "\\text{\\alpha \\mathbb{R} ⇔}",
  "\\text {\\alpha \\mathbb{R} ⇔}",
  "\\label{sec:α} + \\href{http://x/α}{y + α}",
  "\\textcolor[RGB]{1,0,0}{α} + \\enclose{circle}[padding:2px]{α} + \\raisebox{1pt}[2pt][3pt]{α}",
];

function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

test("input fuzz: expandTemplate and expandRegexTemplate cursor safety", () => {
  const rng = createRng(0x7501);
  const tokens = [
    "$0",
    "\\$0",
    "\\\\$0",
    "${0}",
    "${1}",
    "${2}",
    "\\${1}",
    "\\\\${2}",
    "${foo}",
    "${9999999}",
    "$1",
    "$2",
    "$99",
    "α",
    "ℝ",
    "中文",
    "\\frac{",
    "}",
    " ",
  ];
  for (let i = 0; i < 250; i++) {
    let tpl = "";
    const len = rng.int(0, 10);
    for (let j = 0; j < len; j++) tpl += rng.pick(tokens);

    const expanded = expandTemplate(tpl);
    assert.ok(
      expanded.cursorOffset >= 0 && expanded.cursorOffset <= expanded.insert.length,
      `expandTemplate cursor out of bounds for ${JSON.stringify(tpl)}`
    );
    for (const stop of expanded.nextCursorOffsets ?? []) {
      assert.ok(
        stop >= 0 && stop <= expanded.insert.length,
        `expandTemplate nextCursorOffset out of bounds for ${JSON.stringify(tpl)}`
      );
    }

    const sub = expandRegexTemplate(tpl, [tpl, "A", "ℝ", ""]);
    const expandedSub = expandTemplate(sub);
    assert.ok(
      expandedSub.cursorOffset >= 0 && expandedSub.cursorOffset <= expandedSub.insert.length,
      `expandRegexTemplate cursor out of bounds for ${JSON.stringify(tpl)}`
    );

    const singlePass = expandRegexReplacement(tpl, [tpl, "q$0${1}r", "ℝ", ""]);
    assert.ok(
      singlePass.cursorOffset >= 0 && singlePass.cursorOffset <= singlePass.insert.length,
      `expandRegexReplacement cursor out of bounds for ${JSON.stringify(tpl)}`
    );
    for (const stop of singlePass.nextCursorOffsets ?? []) {
      assert.ok(
        stop >= 0 && stop <= singlePass.insert.length,
        `expandRegexReplacement nextCursorOffset out of bounds for ${JSON.stringify(tpl)}`
      );
    }
  }
});

test("input fuzz: convertOutputDialect bounds, surrogate safety, and idempotency", () => {
  const samples = [...INPUT_EXTREME_SAMPLES, ...generateFuzzFormulas(0x7502, 200)];
  for (const sample of samples) {
    const offsets = [-5, 0, Math.floor(sample.length / 2), sample.length, sample.length + 10];
    const sampleHasLone = hasLoneSurrogate(sample);

    for (const dialect of DIALECTS) {
      for (const offset of offsets) {
        const res = convertOutputDialect(sample, offset, dialect);
        assert.ok(
          res.cursorOffset >= 0 && res.cursorOffset <= res.insert.length,
          `dialect=${dialect} cursor OOB for ${JSON.stringify(sample)}`
        );
        if (!sampleHasLone) {
          assert.equal(
            hasLoneSurrogate(res.insert),
            false,
            `dialect=${dialect} split surrogate pair for ${JSON.stringify(sample)}`
          );
        }
      }

      const once = convertOutputDialect(sample, sample.length, dialect);
      const twice = convertOutputDialect(once.insert, once.cursorOffset, dialect);
      assert.equal(
        twice.insert,
        once.insert,
        `dialect=${dialect} not idempotent for ${JSON.stringify(sample)} -> ${JSON.stringify(once.insert)} -> ${JSON.stringify(twice.insert)}`
      );
    }

    const renderOnce = convertSourceForMathJaxRender(sample);
    const renderTwice = convertSourceForMathJaxRender(renderOnce);
    assert.equal(renderTwice, renderOnce, `MathJax render convert not idempotent for ${JSON.stringify(sample)}`);
    assert.equal(typeof convertTokenTextToLatex(sample.slice(0, 4)), "string");
  }
});

test("input fuzz: contextBuilder and slicesBackslashToken under extreme inputs", () => {
  const samples = [...INPUT_EXTREME_SAMPLES, ...generateFuzzFormulas(0x7503, 180)];
  for (const sample of samples) {
    const tree = buildMathTree(sample, { parseAmbiguousBars: true });
    const positions = [0, Math.floor(sample.length / 2), sample.length];
    for (const pos of positions) {
      const before = sample.slice(0, pos);
      const after = sample.slice(pos);
      const ctx = buildRuleContext({
        key: "a",
        before,
        after,
        inMath: true,
        inBlockMath: false,
        inCode: false,
        tree,
        relPos: pos,
      });
      assert.equal(ctx.text, before + "a");
      assert.equal(typeof ctx.inTextMode, "boolean");
      assert.equal(typeof ctx.inCommandTyping, "boolean");
      assert.equal(typeof ctx.inEnvName, "boolean");
      assert.equal(typeof slicesBackslashToken(before, Math.max(0, pos - 1)), "boolean");
    }
  }

  // Known backslash escape/command boundaries
  assert.equal(buildRuleContext({ key: "a", before: "\\", after: "", inMath: true, inBlockMath: false, inCode: false, tree: null, relPos: 1 }).inCommandTyping, true);
  assert.equal(buildRuleContext({ key: "a", before: "\\\\", after: "", inMath: true, inBlockMath: false, inCode: false, tree: null, relPos: 2 }).inCommandTyping, false);
  assert.equal(buildRuleContext({ key: "a", before: "\\\\\\", after: "", inMath: true, inBlockMath: false, inCode: false, tree: null, relPos: 3 }).inCommandTyping, true);
  assert.equal(buildRuleContext({ key: "x", before: "\\begin{alig", after: "", inMath: true, inBlockMath: false, inCode: false, tree: null, relPos: 11 }).inEnvName, true);
  assert.equal(buildRuleContext({ key: "x", before: "\\text{中文 ", after: "", inMath: true, inBlockMath: false, inCode: false, tree: null, relPos: 9 }).inTextMode, true);
});

test("input fuzz: default rules compile cleanly and respect scope/action invariants", () => {
  const zhSet = compileRules(createDefaultRules("zh"));
  const enSet = compileRules(createDefaultRules("en"));
  assert.deepEqual(zhSet.compileErrors, []);
  assert.deepEqual(enSet.compileErrors, []);

  const samples = [...INPUT_EXTREME_SAMPLES, ...generateFuzzFormulas(0x7504, 180)];
  const keys = ["a", " ", "/", "_", "^", ">", "=", ";", ")", "]", "}", "|", "α"];
  const modes = [
    { inMath: true, inCode: false },
    { inMath: false, inCode: false },
    { inMath: true, inCode: true },
    { inMath: false, inCode: true },
  ];

  for (const sample of samples) {
    const tree = buildMathTree(sample, { parseAmbiguousBars: true });
    for (const mode of modes) {
      const key = keys[sample.length % keys.length];
      const ctx = buildRuleContext({
        key,
        before: sample,
        after: "tail",
        inMath: mode.inMath,
        inBlockMath: false,
        inCode: mode.inCode,
        tree: mode.inMath ? tree : null,
        relPos: sample.length,
      });

      const autoHit = evaluateAutoInput(zhSet, ctx, "latex");
      if (autoHit) {
        if (!mode.inMath || mode.inCode) assert.notEqual(autoHit.rule.scope, "math");
        if (mode.inMath || mode.inCode) assert.notEqual(autoHit.rule.scope, "text");
        assert.ok(autoHit.action.replaceLength >= 0 && autoHit.action.replaceLength <= ctx.text.length);
        assert.ok(autoHit.action.deleteAfter >= 0 && autoHit.action.deleteAfter <= ctx.after.length);
        assert.ok(autoHit.action.cursorOffset >= 0 && autoHit.action.cursorOffset <= autoHit.action.insert.length);
      }

      const confirmHit = evaluateConfirmKey(zhSet, ctx, "Space", "unicode");
      if (confirmHit) {
        assert.ok(confirmHit.action.replaceLength >= 0 && confirmHit.action.replaceLength <= ctx.text.length);
        assert.ok(confirmHit.action.cursorOffset >= 0 && confirmHit.action.cursorOffset <= confirmHit.action.insert.length);
      }

      const hotkeyHit = evaluateHotkey(zhSet, ctx, "Alt+F", "raw");
      if (hotkeyHit) {
        assert.ok(hotkeyHit.action.replaceLength >= 0 && hotkeyHit.action.replaceLength <= ctx.text.length);
        assert.ok(hotkeyHit.action.cursorOffset >= 0 && hotkeyHit.action.cursorOffset <= hotkeyHit.action.insert.length);
      }
    }
  }
});

test("input fuzz: multi-step typing simulation with default rules and dialect switching", () => {
  const rng = createRng(0x7505);
  const compiled = compileRules(createDefaultRules("zh"));
  const alphabet = [
    ..."abcxyz0123456789",
    "/", "_", "^", "(", ")", "[", "]", "{", "}", "|", ";", "<", ">", "=", "-", "+", " ", "\\", "α",
  ];

  for (let run = 0; run < 150; run++) {
    let buffer = "";
    let cursor = 0;
    const dialect = rng.pick(DIALECTS);

    for (let step = 0; step < 25; step++) {
      const ch = rng.pick(alphabet);
      const before = buffer.slice(0, cursor);
      const after = buffer.slice(cursor);
      const tree = buildMathTree(before, { parseAmbiguousBars: true });
      const ctx = buildRuleContext({
        key: ch,
        before,
        after,
        inMath: true,
        inBlockMath: false,
        inCode: false,
        tree,
        relPos: before.length,
      });

      const match = evaluateAutoInput(compiled, ctx, dialect);
      if (match) {
        const nextText = before + ch;
        const repFrom = nextText.length - match.action.replaceLength;
        const delTo = Math.min(after.length, match.action.deleteAfter);
        buffer = nextText.slice(0, repFrom) + match.action.insert + after.slice(delTo);
        cursor = repFrom + match.action.cursorOffset;
      } else {
        buffer = before + ch + after;
        cursor = before.length + ch.length;
      }

      assert.ok(cursor >= 0 && cursor <= buffer.length, `run=${run} step=${step} cursor OOB`);
      assert.equal(hasLoneSurrogate(buffer), false, `run=${run} step=${step} lone surrogate in buffer`);
      if (buffer.length > 500) {
        buffer = buffer.slice(-200);
        cursor = Math.min(cursor, buffer.length);
      }
    }
  }
});

test("input fuzz: malformed rules, throwing JS callbacks, and trigger engine isolation", () => {
  assert.equal(validateRule(null).valid, false);
  assert.equal(validateRule({ id: "bad", type: "regex", scope: "math", triggerMode: "auto", trigger: "[", replacement: "x" }).valid, false);
  assert.equal(validateRule({ id: "bad", type: "regex", scope: "math", triggerMode: "auto", trigger: "a", flags: "g", replacement: "x" }).valid, false);
  assert.equal(validateRule({ id: "bad", type: "js", scope: "math", triggerMode: "auto", name: "x", code: "if (" }).valid, false);
  assert.equal(validateRulesFile({ version: 2, rules: [] }).valid, false);
  assert.equal(validateTriggerRule({ id: "bad", type: "regex", trigger: "(unclosed" }).valid, false);
  assert.equal(validateTriggerFile({ version: 1, jumpRules: "nope", deleteRules: [] }).valid, false);

  const jsRules: InputRule[] = [
    { id: "js-throw", group: "test", name: "throw", type: "js", enabled: true, scope: "math", triggerMode: "auto", code: "throw new Error('boom');" },
    { id: "js-oob", group: "test", name: "oob", type: "js", enabled: true, scope: "math", triggerMode: "auto", code: "return { replaceLength: 9999, deleteAfter: 9999, insert: 'ok', cursorOffset: 9999 };" },
    { id: "js-neg", group: "test", name: "neg", type: "js", enabled: true, scope: "math", triggerMode: "auto", code: "return { replaceLength: -5, deleteAfter: -3, insert: 'ok', cursorOffset: -2 };" },
  ];
  const ruleSet = compileRules(jsRules);
  assert.deepEqual(ruleSet.compileErrors, []);

  const errors: string[] = [];
  const ctx = buildRuleContext({
    key: "x",
    before: "ab",
    after: "cd",
    inMath: true,
    inBlockMath: false,
    inCode: false,
    tree: null,
    relPos: 2,
  });
  const hit = evaluateAutoInput(ruleSet, ctx, "raw", (rule, msg) => errors.push(`${rule.id}:${msg}`));
  assert.ok(errors.some((e) => e.startsWith("js-throw:")));
  assert.ok(hit);
  assert.equal(hit.rule.id, "js-oob");
  assert.equal(hit.action.replaceLength, ctx.text.length);
  assert.equal(hit.action.deleteAfter, ctx.after.length);
  assert.equal(hit.action.cursorOffset, 2);

  const triggers = compileTriggerRules([
    { id: "t-throw", group: "test", name: "t-throw", type: "js", enabled: true, code: "throw new Error('tboom');" },
    { id: "t-nan", group: "test", name: "t-nan", type: "js", enabled: true, code: "return NaN;" },
    { id: "t-inf", group: "test", name: "t-inf", type: "js", enabled: true, code: "return Infinity;" },
    { id: "t-neg", group: "test", name: "t-neg", type: "js", enabled: true, code: "return -4;" },
    { id: "t-big", group: "test", name: "t-big", type: "js", enabled: true, code: "return { replaceLength: 500, deleteAfter: 500 };" },
  ]);
  const tErrors: string[] = [];
  const tMatches = evaluateTriggerRules(triggers, ctx, (rule, msg) => tErrors.push(`${rule.id}:${msg}`));
  assert.equal(tErrors.length, 1);
  assert.equal(tMatches.length, 1);
  assert.equal(tMatches[0].action.replaceLength, ctx.text.length);
  assert.equal(tMatches[0].action.deleteAfter, ctx.after.length);

  for (const formula of generateFuzzFormulas(0x7506, 120)) {
    const from = Math.min(formula.length, Math.floor(formula.length / 2));
    const to = Math.min(formula.length, from + 2);
    const jumpRes = resolvePureStructuralJumpWithTrigger(formula, from, to);
    if (jumpRes.targetCleanRelPos !== null) {
      assert.ok(jumpRes.targetCleanRelPos >= 0 && jumpRes.targetCleanRelPos <= jumpRes.cleanSource.length);
    }
    const delRes = resolvePureStructuralDeleteWithTrigger(formula, from, to);
    if (delRes !== null) {
      assert.ok(delRes.from >= 0 && delRes.from <= delRes.to && delRes.to <= formula.length);
    }
  }
});

test("input fuzz: keybindUtils normalization robustness and idempotency", () => {
  const inputs = [
    "", "   ", "Ctrl", "Mod+", "++", "Ctrl++", "cmd+shift+k f", "opt+alt+x",
    "a b c", "F13", "F12", "space", "Tab", "Enter", "Esc", "中文", "Shift+/",
  ];
  for (const raw of inputs) {
    const norm = normalizeKeyCombo(raw);
    if (norm !== null) {
      assert.equal(normalizeKeyCombo(norm), norm);
      const pNorm = normalizeComboForPlatform(norm, false);
      assert.equal(typeof pNorm, "string");
      assert.ok(expandPlatformComboVariants(pNorm, false).length >= 1);
    }
    const hk = normalizeHotkey(raw);
    if (hk !== null) assert.equal(normalizeHotkey(hk), hk);
    if (raw.length === 1) {
      const ck = textCharToConfirmKey(raw);
      assert.ok(ck === null || ck.length > 0);
    }
  }

  assert.equal(keyboardEventToCombo({ key: "Dead", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), null);
  assert.equal(keyboardEventToCombo({ key: "Process", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), null);
  assert.equal(keyboardEventToCombo({ key: "Unidentified", code: "Tab", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), "Tab");
  assert.equal(keyboardEventToCombo({ key: "Unidentified", code: "UnknownCode", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), null);
});
