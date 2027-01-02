import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildRuleContext, expandTemplate, splitLastCodePoint } from "../../src/input/contextBuilder";
import {
  convertOutputDialect,
  convertOutputDialectWithOffsets,
  convertSourceForMathJaxRender,
  convertTokenForMathJaxRender,
} from "../../src/input/dialectConverter";
import { createDefaultRules } from "../../src/input/defaultRules";
import { buildRuleHelpers, compileRules } from "../../src/input/ruleCompiler";
import {
  evaluateAutoInput,
  evaluateConfirmKey,
  evaluateHotkey,
  evaluateRulePreview,
  expandRegexReplacement,
} from "../../src/input/ruleEngine";
import { InputRule } from "../../src/input/types";
import {
  formatErrorMessage,
  hasUniqueValidRegexFlags,
  validateRule,
  validateRulesFile,
} from "../../src/input/validation";
import { buildMathTree } from "../../src/parser/builder";

function makeMathCtx(before: string, key: string, after = "") {
  const tree = buildMathTree(before);
  return buildRuleContext({
    key,
    before,
    after,
    inMath: true,
    inBlockMath: false,
    inCode: false,
    tree,
    relPos: before.length,
  });
}

describe("Rule Validation — Completeness & Syntax Guards", () => {
  it("rejects incomplete or syntactically invalid rules", () => {
    assert.equal(
      validateRule({
        id: "t1",
        name: "empty trigger",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "",
        replacement: "\\alpha",
      }).valid,
      false
    );

    assert.equal(
      validateRule({
        id: "t2",
        name: "empty replacement",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "aa",
        replacement: "",
      }).valid,
      false
    );

    assert.equal(
      validateRule({
        id: "r1",
        name: "bad regex",
        group: "g",
        type: "regex",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "([unclosed",
        replacement: "$1",
      }).valid,
      false
    );

    assert.equal(
      validateRule({
        id: "r2",
        name: "stateful g flag disallowed",
        group: "g",
        type: "regex",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "a",
        flags: "g",
        replacement: "b",
      }).valid,
      false
    );

    assert.equal(
      validateRule({
        id: "j1",
        name: "bad js",
        group: "g",
        type: "js",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        code: "return {;",
      }).valid,
      false
    );

    assert.equal(
      validateRule({
        id: "c1",
        name: "missing confirm key",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        trigger: "sin",
        replacement: "\\sin",
      }).valid,
      false
    );

    assert.equal(
      validateRule({
        id: "h1",
        name: "missing hotkey",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        trigger: "",
        replacement: "\\frac{$0}{}",
        hotkey: "Ctrl+",
      }).valid,
      false
    );
  });

  it("allows hotkey rules with empty text trigger and rejects duplicate rule IDs", () => {
    const hotkeyRule: InputRule = {
      id: "hk-frac",
      name: "分式快捷键",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "hotkey",
      hotkey: "Alt+F",
      trigger: "",
      replacement: "\\frac{$0}{}",
    };
    assert.equal(validateRule(hotkeyRule).valid, true);
    assert.equal(
      validateRulesFile({ version: 1, rules: [hotkeyRule, { ...hotkeyRule }] }).valid,
      false
    );
  });
});

describe("Output Dialect Converter — Token-Level & Cursor Remapping", () => {
  it("converts between latex and unicode safely without harming protected scopes", () => {
    const res1 = convertOutputDialect("\\int_{}^{}", 6, "unicode");
    assert.equal(res1.insert, "∫_{}^{}");
    assert.equal(res1.cursorOffset, 3);

    // \sum and \prod stay canonical LaTeX in unicode mode so MathJax keeps display limits
    const resSum = convertOutputDialect("\\sum_{}^{}", 7, "unicode");
    assert.equal(resSum.insert, "\\sum_{}^{}");
    assert.equal(resSum.cursorOffset, 7);
    assert.equal(convertOutputDialect("\\prod_{k=1}^{\\infty}", 20, "unicode").insert, "\\prod_{k=1}^{∞}");

    // Render-fidelity helpers preserve raw Unicode ∑/∏ while normalizing other Unicode symbols
    assert.equal(convertTokenForMathJaxRender("∑"), "∑");
    assert.equal(convertTokenForMathJaxRender("∏"), "∏");
    assert.equal(convertTokenForMathJaxRender("α"), "\\alpha");
    assert.equal(convertSourceForMathJaxRender("∑_{i=1}^{∞} + α"), "∑_{i=1}^{\\infty} + \\alpha");
    assert.equal(convertOutputDialect("∑_{i=1}^{∞}", 11, "latex").insert, "\\sum_{i=1}^{\\infty}");

    // BMP blackboard bold ℝ (length 1) and surrogate-pair 𝔸 (length 2) cursor remapping
    const resBB = convertOutputDialect("\\mathbb{R}", 10, "unicode");
    assert.equal(resBB.insert, "ℝ");
    assert.equal(resBB.cursorOffset, 1);

    const resSurr = convertOutputDialect("\\mathbb{A} + x", 10, "unicode");
    assert.equal(resSurr.insert, "𝔸 + x");
    assert.equal(resSurr.cursorOffset, 2);

    const resBack = convertOutputDialect("ℝ", 1, "latex");
    assert.equal(resBack.insert, "\\mathbb{R}");
    assert.equal(resBack.cursorOffset, 10);

    // Preserves inner cursor offset inside unchanged whitespace chunk
    const resWs = convertOutputDialect("\\left\\Vert  \\right\\Vert_{2}", 11, "latex");
    assert.equal(resWs.insert, "\\left\\Vert  \\right\\Vert_{2}");
    assert.equal(resWs.cursorOffset, 11);

    // Preserves \left\langle...\right\rangle, \begin{...}, \text{...}, and \bigcup/\bigcap
    const protectedSrc = "\\left\\langle\\alpha\\right\\rangle + \\text{\\alpha} + \\bigcup";
    const protUni = convertOutputDialect(protectedSrc, protectedSrc.length, "unicode");
    assert.equal(protUni.insert, "\\left\\langleα\\right\\rangle + \\text{\\alpha} + \\bigcup");

    // Separates letter command from following letter atom when converting Unicode -> LaTeX
    const sep = convertOutputDialect("αx", 1, "latex");
    assert.equal(sep.insert, "\\alpha x");
    assert.equal(sep.cursorOffset, 7);

    // Raw preserves untouched
    assert.equal(convertOutputDialect("α + \\beta", 2, "raw").insert, "α + \\beta");
  });

  it("protects text slots with leading whitespace and command raw slots via COMMAND_SIGNATURES (Bugs 2.6, 2.7)", () => {
    // Bug 2.6: whitespace between text command and `{` must preserve text-mode protection
    assert.equal(convertOutputDialect("\\text {\\alpha}", 14, "unicode").insert, "\\text {\\alpha}");
    assert.equal(convertOutputDialect("\\text {α}", 9, "latex").insert, "\\text {α}");
    assert.equal(convertOutputDialect("\\text\n{\\alpha}", 14, "unicode").insert, "\\text\n{\\alpha}");
    assert.equal(convertOutputDialect("\\texttt {\\alpha}", 16, "unicode").insert, "\\texttt {\\alpha}");
    assert.equal(convertOutputDialect("\\textsf {α}", 11, "latex").insert, "\\textsf {α}");
    assert.equal(convertOutputDialect("\\hbox {\\alpha}", 14, "unicode").insert, "\\hbox {\\alpha}");
    assert.equal(convertOutputDialect("\\text {\\alpha", 13, "unicode").insert, "\\text {\\alpha");

    // contextBuilder also delegates text-mode commands to commandTable (including \texttt / \textsf / \hbox)
    assert.equal(makeMathCtx("\\texttt {a", "a").inTextMode, true);
    assert.equal(makeMathCtx("\\textsf{a", "a").inTextMode, true);
    assert.equal(makeMathCtx("\\hbox {a", "a").inTextMode, true);

    // Bug 2.7: raw slots stay verbatim while sibling math slots still convert (including nested protected slots)
    assert.equal(convertOutputDialect("\\label{sec:α}", 13, "latex").insert, "\\label{sec:α}");
    assert.equal(convertOutputDialect("\\label{sec:\\alpha}", 18, "unicode").insert, "\\label{sec:\\alpha}");
    assert.equal(convertOutputDialect("\\ref {eq:α}", 11, "latex").insert, "\\ref {eq:α}");
    assert.equal(convertOutputDialect("\\label{sec:α", 12, "latex").insert, "\\label{sec:α");

    assert.equal(
      convertOutputDialect("\\href{http://x/α}{y + α}", 24, "latex").insert,
      "\\href{http://x/α}{y + \\alpha}"
    );
    assert.equal(
      convertOutputDialect("\\href{http://x/\\alpha}{y + \\alpha}", 34, "unicode").insert,
      "\\href{http://x/\\alpha}{y + α}"
    );
    assert.equal(
      convertOutputDialect("\\href{http://x/α}{y + \\text {α} + α}", 36, "latex").insert,
      "\\href{http://x/α}{y + \\text {α} + \\alpha}"
    );
    assert.equal(
      convertOutputDialect("\\href{http://x/α}{y + α", 23, "latex").insert,
      "\\href{http://x/α}{y + \\alpha"
    );

    // Optional bracket raw slots + mandatory raw/math slots
    assert.equal(
      convertOutputDialect("\\textcolor[RGB]{1,0,0}{α}", 25, "latex").insert,
      "\\textcolor[RGB]{1,0,0}{\\alpha}"
    );
    assert.equal(
      convertOutputDialect("\\textcolor{red}{α}", 18, "latex").insert,
      "\\textcolor{red}{\\alpha}"
    );
    assert.equal(
      convertOutputDialect("\\textcolor[α]{β}{γ}", 19, "latex").insert,
      "\\textcolor[α]{β}{\\gamma}"
    );
    assert.equal(
      convertOutputDialect("\\enclose{circle}[padding:2px]{α}", 32, "latex").insert,
      "\\enclose{circle}[padding:2px]{\\alpha}"
    );
    assert.equal(
      convertOutputDialect("\\enclose{α}[β]{γ}", 17, "latex").insert,
      "\\enclose{α}[β]{\\gamma}"
    );
    assert.equal(
      convertOutputDialect("\\raisebox{1pt}[2pt][3pt]{α}", 27, "latex").insert,
      "\\raisebox{1pt}[2pt][3pt]{\\alpha}"
    );

    // Render helper also protects raw & text slots
    assert.equal(
      convertSourceForMathJaxRender("\\href{http://x/α}{y + α} + \\label{sec:α}"),
      "\\href{http://x/α}{y + \\alpha} + \\label{sec:α}"
    );

    // Cursor offset remapping stays exact inside and across protected slots
    const insideText = convertOutputDialect("α + \\text {α}", 11, "latex");
    assert.equal(insideText.insert, "\\alpha + \\text {α}");
    assert.equal(insideText.cursorOffset, 16);

    const insideHrefUrl = convertOutputDialect("\\href{http://x/α}{y + α}", 15, "latex");
    assert.equal(insideHrefUrl.insert, "\\href{http://x/α}{y + \\alpha}");
    assert.equal(insideHrefUrl.cursorOffset, 15);

    const afterHrefMath = convertOutputDialect("\\href{http://x/α}{y + α}", 23, "latex");
    assert.equal(afterHrefMath.cursorOffset, 28);
  });
});

describe("Rule Engine — Triggers, Guards, Structural JS Context & Error Isolation", () => {
  it("supports confirm key, single hotkey, and 2-step chord triggers", () => {
    const rules: InputRule[] = [
      {
        id: "confirm-sin",
        name: "sin confirm",
        group: "fn",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "confirm",
        confirmKey: "Tab",
        trigger: "sin",
        replacement: "\\sin",
        guards: { wordBoundary: true },
      },
      {
        id: "hk-frac",
        name: "frac hotkey",
        group: "struct",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Alt+F",
        trigger: "",
        replacement: "\\frac{$0}{}",
      },
      {
        id: "chord-mat",
        name: "chord bmatrix",
        group: "env",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Mod+K M",
        trigger: "",
        replacement: "\\begin{bmatrix}$0\\end{bmatrix}",
      },
    ];
    const compiled = compileRules(rules);
    assert.equal(compiled.chordPrefixes.has("Mod+K"), true);

    const ctxConfirm = makeMathCtx("sin", "");
    const m1 = evaluateConfirmKey(compiled, ctxConfirm, "Tab", "latex");
    assert.ok(m1);
    assert.equal(m1.action.insert, "\\sin");
    assert.equal(evaluateConfirmKey(compiled, makeMathCtx("arcsin", ""), "Tab", "latex"), null);

    const m2 = evaluateHotkey(compiled, makeMathCtx("x+", ""), "Alt+F", "latex");
    assert.ok(m2);
    assert.equal(m2.action.insert, "\\frac{}{}");
    assert.equal(m2.action.cursorOffset, 6);

    const m3 = evaluateHotkey(compiled, makeMathCtx("", ""), "Mod+K M", "latex");
    assert.ok(m3);
    assert.equal(m3.action.insert, "\\begin{bmatrix}\\end{bmatrix}");

    // Hotkey rules (empty key) right after a complete LaTeX command must not be blocked
    const mAfterCmd = evaluateHotkey(compiled, makeMathCtx("\\sum", ""), "Alt+F", "latex");
    assert.ok(mAfterCmd);
    assert.equal(mAfterCmd.action.insert, "\\frac{}{}");
  });

  it("enforces textMode, envName, commandTyping guards and exposes prevObject to JS rules", () => {
    const wrapPrevJs: InputRule = {
      id: "js-wrap-prev",
      name: "wrap prev object",
      group: "custom",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "\\frac{a}{b}!",
      code: [
        'if (ctx.key !== "!" || !ctx.prevObject) return null;',
        "var len = ctx.before.length - ctx.prevObject.from + 1;",
        'var body = ctx.before.slice(ctx.prevObject.from, ctx.prevObject.coreTo);',
        'return { replaceLength: len, insert: "\\\\boxed{" + body + "}" };',
      ].join("\n"),
    };
    const textRule: InputRule = {
      id: "t-alpha",
      name: "alpha",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "aa",
      replacement: "\\alpha",
    };
    const subRule: InputRule = {
      id: "t-sub",
      name: "sub",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "_",
      replacement: "_{$0}",
    };
    const sliceTextRule: InputRule = {
      id: "t-slice",
      name: "slice",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "m_",
      replacement: "X",
    };

    const compiled = compileRules([wrapPrevJs, textRule, subRule, sliceTextRule]);

    // prevObject wraps nested \frac{a}{b}
    const wrapped = evaluateAutoInput(compiled, makeMathCtx("\\frac{a}{b}", "!"), "latex");
    assert.ok(wrapped);
    assert.equal(wrapped.action.insert, "\\boxed{\\frac{a}{b}}");

    // Guard blocks inside \text{...}, \begin{...}, while typing \cmd letters, and escaped \_
    assert.equal(evaluateAutoInput(compiled, makeMathCtx("\\text{a", "a"), "latex"), null);
    assert.equal(evaluateAutoInput(compiled, makeMathCtx("\\begin{aa", "a"), "latex"), null);
    assert.equal(evaluateAutoInput(compiled, makeMathCtx("\\a", "a"), "latex"), null);
    assert.equal(evaluateAutoInput(compiled, makeMathCtx("\\", "_"), "latex"), null);

    // Non-letter operator `_` triggers after complete `\sum`, while `m_` cannot slice `\sum`
    const subAfterCmd = evaluateAutoInput(compiled, makeMathCtx("\\sum", "_"), "latex");
    assert.ok(subAfterCmd);
    assert.equal(subAfterCmd.rule.id, "t-sub");
    assert.equal(subAfterCmd.action.insert, "_{}");
  });

  it("isolates JS runtime errors without crashing evaluation", () => {
    const buggy: InputRule = {
      id: "js-bug",
      name: "buggy",
      group: "g",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "x",
      code: "throw new Error('boom');",
    };
    const fallback: InputRule = {
      id: "t-ok",
      name: "ok",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "x",
      replacement: "\\chi",
    };

    const compiled = compileRules([buggy, fallback]);
    const reported: string[] = [];
    const res = evaluateAutoInput(compiled, makeMathCtx("", "x"), "latex", (r, msg) =>
      reported.push(`${r.id}:${msg}`)
    );

    assert.deepEqual(reported, ["js-bug:boom"]);
    assert.ok(res);
    assert.equal(res.action.insert, "\\chi");

    const previewErr = evaluateRulePreview(buggy, "latex");
    assert.ok(previewErr.error?.includes("boom"));
  });

  it("syncs ambiguous-bar parsing option into rule preview sandbox (enabled by default)", () => {
    const checkPrevBracketJs: InputRule = {
      id: "js-check-bar",
      name: "check prev bracket",
      group: "custom",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "|x|!",
      code: [
        'if (ctx.key !== "!") return null;',
        'var kind = ctx.prevObject ? ctx.prevObject.kind : "none";',
        'return { replaceLength: 1, insert: kind };',
      ].join("\n"),
    };

    const defaultPreview = evaluateRulePreview(checkPrevBracketJs, "latex");
    assert.equal(defaultPreview.rawOutput, "|x|bracket");

    const disabledPreview = evaluateRulePreview(checkPrevBracketJs, "latex", {
      parseAmbiguousBars: false,
    });
    assert.equal(disabledPreview.rawOutput, "|x|atom");
  });

  it("rejects zero-length regex matches while preserving empty-trigger hotkey regex rules (Bug 2.1)", () => {
    const zeroLenRule: InputRule = {
      id: "re-zero",
      name: "optional a",
      group: "g",
      type: "regex",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "a?",
      replacement: "X",
    };
    const emptyHotkeyRegex: InputRule = {
      id: "re-hk-empty",
      name: "empty trigger hotkey regex",
      group: "g",
      type: "regex",
      enabled: true,
      scope: "math",
      triggerMode: "hotkey",
      hotkey: "Alt+R",
      trigger: "",
      replacement: "\\frac{$0}{}",
    };

    const compiled = compileRules([zeroLenRule, emptyHotkeyRegex]);
    assert.deepEqual(compiled.compileErrors, []);

    // Non-matching char must NOT trigger zero-length match on `a?`
    assert.equal(evaluateAutoInput(compiled, makeMathCtx("", "x"), "latex"), null);
    assert.equal(evaluateAutoInput(compiled, makeMathCtx("bc", "d"), "latex"), null);
    // Genuine non-empty match on `a` still triggers
    const hitA = evaluateAutoInput(compiled, makeMathCtx("", "a"), "latex");
    assert.ok(hitA);
    assert.equal(hitA.action.replaceLength, 1);
    assert.equal(hitA.action.insert, "X");

    // Empty-trigger hotkey regex branch remains intact
    const hkHit = evaluateHotkey(compiled, makeMathCtx("x+", ""), "Alt+R", "latex");
    assert.ok(hkHit);
    assert.equal(hkHit.action.replaceLength, 0);
    assert.equal(hkHit.action.insert, "\\frac{}{}");
    assert.equal(hkHit.action.cursorOffset, 6);

    // Preview also rejects zero-length match
    const badPrev = evaluateRulePreview({ ...zeroLenRule, exampleInput: "x" }, "latex");
    assert.ok(badPrev.error);
    const okPrev = evaluateRulePreview({ ...zeroLenRule, exampleInput: "a" }, "latex");
    assert.equal(okPrev.error, undefined);
    assert.equal(okPrev.rawOutput, "X");
  });

  it("rejects duplicate regex flags, non-string trigger/replacement, and non-string optional fields (Bugs 2.2, 2.10, 2.9)", () => {
    assert.equal(hasUniqueValidRegexFlags(""), true);
    assert.equal(hasUniqueValidRegexFlags("ius"), true);
    assert.equal(hasUniqueValidRegexFlags("ii"), false);
    assert.equal(hasUniqueValidRegexFlags("iui"), false);
    assert.equal(hasUniqueValidRegexFlags("g"), false);

    // Bug 2.2: duplicate regex flags with empty hotkey trigger must fail validation & not crash compileRules
    const dupFlagsHotkey = {
      id: "re-dup-flags",
      name: "dup flags",
      group: "g",
      type: "regex",
      enabled: true,
      scope: "math",
      triggerMode: "hotkey",
      hotkey: "Alt+R",
      trigger: "",
      flags: "ii",
      replacement: "x",
    };
    assert.equal(validateRule(dupFlagsHotkey).valid, false);
    const dupCompiled = compileRules([dupFlagsHotkey as unknown as InputRule]);
    assert.equal(dupCompiled.compileErrors.length, 1);

    // Valid empty-trigger hotkey regex with unique flags still passes
    assert.equal(validateRule({ ...dupFlagsHotkey, flags: "iu" }).valid, true);

    // Bug 2.10: non-string trigger or replacement rejected even in hotkey mode
    for (const badVal of [null, undefined, 123, {}]) {
      const badTextHk = {
        id: "t-hk-bad",
        name: "bad",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Alt+X",
        trigger: badVal,
        replacement: "y",
      };
      const badRegexHk = { ...badTextHk, id: "r-hk-bad", type: "regex" };
      const badReplace = { ...badTextHk, id: "t-rep-bad", trigger: "", replacement: badVal };
      assert.equal(validateRule(badTextHk).valid, false);
      assert.equal(validateRule(badRegexHk).valid, false);
      assert.equal(validateRule(badReplace).valid, false);
      assert.doesNotThrow(() => compileRules([badTextHk, badRegexHk, badReplace] as unknown as InputRule[]));
    }

    // Bug 2.9: non-string preview / exampleInput rejected and preview does not throw
    const badPreviewRule = {
      id: "t-bad-prev",
      name: "bad prev",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "aa",
      replacement: "b",
      preview: 123,
    };
    const badExampleRule = {
      id: "j-bad-ex",
      name: "bad ex",
      group: "g",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: 123,
      code: "return null;",
    };
    assert.equal(validateRule(badPreviewRule).valid, false);
    assert.equal(validateRule(badExampleRule).valid, false);
    assert.ok(evaluateRulePreview(badPreviewRule as unknown as InputRule, "latex").error);
    assert.ok(evaluateRulePreview(badExampleRule as unknown as InputRule, "latex").error);
  });

  it("isolates JS throws of null/undefined/primitives and guards non-finite numeric returns (Bugs 2.3, 2.5)", () => {
    assert.equal(formatErrorMessage(new Error("boom")), "boom");
    assert.equal(formatErrorMessage(new Error("")), "Error");
    assert.equal(formatErrorMessage(null), "null");
    assert.equal(formatErrorMessage(undefined), "undefined");
    assert.equal(formatErrorMessage("raw"), "raw");
    assert.equal(typeof formatErrorMessage(Object.create(null)), "string");

    // Bug 2.3: throw null / undefined / primitive never escapes runtime or preview
    const throwNull: InputRule = {
      id: "js-null",
      name: "null",
      group: "g",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "x",
      code: "throw null;",
    };
    const throwUndef: InputRule = {
      ...throwNull,
      id: "js-undef",
      name: "undef",
      code: "throw undefined;",
    };
    const fallback: InputRule = {
      id: "t-fb",
      name: "fb",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "x",
      replacement: "\\chi",
    };

    const reported: string[] = [];
    const hit = evaluateAutoInput(
      compileRules([throwNull, throwUndef, fallback]),
      makeMathCtx("", "x"),
      "latex",
      (r, msg) => reported.push(`${r.id}:${msg}`)
    );
    assert.deepEqual(reported, ["js-null:null", "js-undef:undefined"]);
    assert.equal(hit?.action.insert, "\\chi");
    assert.equal(evaluateRulePreview(throwNull, "latex").error, "null");
    assert.equal(evaluateRulePreview(throwUndef, "latex").error, "undefined");

    // Bug 2.5: NaN / Infinity / negative / non-string insert rejected in runtime & preview
    const badReturnCodes = [
      'return { replaceLength: Number("x"), insert: "ok" };',
      'return { replaceLength: Infinity, insert: "ok" };',
      'return { replaceLength: -1, insert: "ok" };',
      'return { replaceLength: 1, deleteAfter: NaN, insert: "ok" };',
      'return { replaceLength: 1, deleteAfter: -1, insert: "ok" };',
      'return { replaceLength: 1, deleteAfter: "1", insert: "ok" };',
      'return { replaceLength: 1, cursorOffset: NaN, insert: "ok" };',
      'return { replaceLength: 1, cursorOffset: Infinity, insert: "ok" };',
      "return { replaceLength: 1, insert: 42 };",
    ];
    for (let i = 0; i < badReturnCodes.length; i++) {
      const rule: InputRule = {
        id: `js-bad-num-${i}`,
        name: "bad num",
        group: "g",
        type: "js",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        exampleInput: "x",
        code: badReturnCodes[i],
      };
      assert.equal(evaluateAutoInput(compileRules([rule]), makeMathCtx("ab", "x", "cd"), "raw"), null);
      assert.ok(evaluateRulePreview(rule, "raw").error);
    }

    // Valid fractional numbers floor & clamp cleanly; finite negative cursorOffset clamps to 0
    const clampRule: InputRule = {
      id: "js-clamp",
      name: "clamp",
      group: "g",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "abx",
      code: 'return { replaceLength: 1.9, deleteAfter: 1.7, insert: "abc", cursorOffset: -3 };',
    };
    const clamped = evaluateAutoInput(compileRules([clampRule]), makeMathCtx("ab", "x", "cd"), "raw");
    assert.deepEqual(clamped?.action, {
      replaceLength: 1,
      deleteAfter: 1,
      insert: "abc",
      cursorOffset: 0,
    });
    const clampedPreview = evaluateRulePreview(clampRule, "raw");
    assert.equal(clampedPreview.error, undefined);
    assert.equal(clampedPreview.rawOutput, "ababc");
  });

  it("preserves literal $0 in regex capture groups while expanding template $0 in single pass (Bug 2.11)", () => {
    assert.deepEqual(expandRegexReplacement("$1", ["q$0r", "q$0r"]), {
      insert: "q$0r",
      cursorOffset: 4,
    });
    assert.deepEqual(expandRegexReplacement("\\frac{$1}{$0}", ["q$0r", "q$0r"]), {
      insert: "\\frac{q$0r}{}",
      cursorOffset: 12,
    });
    assert.deepEqual(expandRegexReplacement("\\$0$1", ["a", "b"]), {
      insert: "\\$0b",
      cursorOffset: 4,
    });
    assert.deepEqual(expandRegexReplacement("\\\\$0$1", ["a", "b"]), {
      insert: "\\\\b",
      cursorOffset: 2,
    });
    assert.deepEqual(expandRegexReplacement("\\$1", ["det", "det"]), {
      insert: "\\det",
      cursorOffset: 4,
    });
    assert.deepEqual(expandRegexReplacement("$1$0", ["\\", "\\"]), {
      insert: "\\",
      cursorOffset: 1,
    });
    assert.deepEqual(expandRegexReplacement("$1-$2", ["$2", "$2", "x"]), {
      insert: "$2-x",
      cursorOffset: 4,
    });

    const echoRule: InputRule = {
      id: "rx-echo",
      name: "echo",
      group: "g",
      type: "regex",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "(.*)",
      replacement: "$1",
      exampleInput: "q$0r",
    };
    const fracRule: InputRule = {
      ...echoRule,
      id: "rx-frac-cap",
      replacement: "\\frac{$1}{$0}",
    };

    const echoHit = evaluateAutoInput(compileRules([echoRule]), makeMathCtx("q$0", "r"), "raw");
    assert.ok(echoHit);
    assert.equal(echoHit.action.insert, "q$0r");
    assert.equal(echoHit.action.cursorOffset, 4);
    assert.equal(evaluateRulePreview(echoRule, "raw").rawOutput, "q$0r");

    const fracHit = evaluateAutoInput(compileRules([fracRule]), makeMathCtx("q$0", "r"), "raw");
    assert.ok(fracHit);
    assert.equal(fracHit.action.insert, "\\frac{q$0r}{}");
    assert.equal(fracHit.action.cursorOffset, 12);
    assert.equal(evaluateRulePreview(fracRule, "raw").rawOutput, "\\frac{q$0r}{}");
  });

  it("injects harvested rule commands into rule preview helpers to match runtime (Bug 2.12)", () => {
    const customCmdRule: InputRule = {
      id: "t-mycmd",
      name: "mycmd",
      group: "g",
      type: "text",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "mc",
      replacement: "\\mycmd",
    };
    const jsCheckRule: InputRule = {
      id: "j-check-mycmd",
      name: "check mycmd",
      group: "g",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "x",
      code:
        'if (!ctx.helpers.isKnownCommand("\\\\mycmd") || !ctx.helpers.isCommandPrefix("\\\\myc")) return null; return { replaceLength: 1, insert: "OK" };',
    };

    const compiled = compileRules([customCmdRule, jsCheckRule]);
    assert.ok(compiled.helpers);
    assert.equal(compiled.helpers.isKnownCommand("\\mycmd"), true);
    assert.equal(buildRuleHelpers([customCmdRule, jsCheckRule])?.isKnownCommand("\\mycmd"), true);
    assert.equal(buildRuleHelpers([{ ...customCmdRule, enabled: false }, jsCheckRule]), null);

    // Runtime match
    const runtimeHit = evaluateAutoInput(compiled, makeMathCtx("", "x"), "latex");
    assert.equal(runtimeHit?.action.insert, "OK");

    // Preview with `allRules` or precompiled `helpers` matches runtime
    const previewByRules = evaluateRulePreview(jsCheckRule, "latex", {
      allRules: [customCmdRule, jsCheckRule],
    });
    assert.equal(previewByRules.error, undefined);
    assert.equal(previewByRules.rawOutput, "OK");

    const previewByHelpers = evaluateRulePreview(jsCheckRule, "latex", {
      helpers: compiled.helpers,
    });
    assert.equal(previewByHelpers.error, undefined);
    assert.equal(previewByHelpers.rawOutput, "OK");

    // Without custom helpers, unknown command is not recognized
    assert.ok(evaluateRulePreview(jsCheckRule, "latex").error);
  });

  it("splits trailing surrogate pairs intact in JS auto rule preview (Bug 2.15)", () => {
    assert.deepEqual(splitLastCodePoint(""), { before: "", key: "" });
    assert.deepEqual(splitLastCodePoint("a"), { before: "", key: "a" });
    assert.deepEqual(splitLastCodePoint("𝔸"), { before: "", key: "𝔸" });
    assert.deepEqual(splitLastCodePoint("x𝔸"), { before: "x", key: "𝔸" });
    assert.deepEqual(splitLastCodePoint("𝔸x"), { before: "𝔸", key: "x" });
    assert.deepEqual(splitLastCodePoint("𝔸𝔹"), { before: "𝔸", key: "𝔹" });

    const singlePairRule: InputRule = {
      id: "j-surr-1",
      name: "surrogate key",
      group: "g",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      exampleInput: "𝔸",
      code:
        'if (ctx.before !== "" || ctx.key !== "𝔸" || ctx.key.length !== 2) return null; return { replaceLength: 2, insert: "OK1" };',
    };
    const prefixedPairRule: InputRule = {
      ...singlePairRule,
      id: "j-surr-2",
      exampleInput: "x𝔸",
      code:
        'if (ctx.before !== "x" || ctx.key !== "𝔸" || ctx.key.length !== 2) return null; return { replaceLength: 2, insert: "OK2" };',
    };

    const p1 = evaluateRulePreview(singlePairRule, "raw");
    assert.equal(p1.error, undefined);
    assert.equal(p1.rawOutput, "OK1");

    const p2 = evaluateRulePreview(prefixedPairRule, "raw");
    assert.equal(p2.error, undefined);
    assert.equal(p2.rawOutput, "xOK2");
  });

  it("auto-separates trailing control words from following ASCII letters across dialects and rule types (PLAN 107)", () => {
    const defaults = compileRules(createDefaultRules("zh"));

    // Core bug: `a+|x` + `sum` -> `a+\sum| x` (cursor before the inserted space) in all 3 dialects
    for (const dialect of ["latex", "unicode", "raw"] as const) {
      const hit = evaluateAutoInput(defaults, makeMathCtx("a+su", "m", "x"), dialect);
      assert.ok(hit, `op-sum should match in ${dialect}`);
      assert.equal(hit.action.insert, "\\sum ", `dialect=${dialect}`);
      assert.equal(hit.action.cursorOffset, 4, `dialect=${dialect}`);
    }

    // `unicode` dialect skips space when output converts to a Unicode symbol (`\int` -> `∫`)
    const intUni = evaluateAutoInput(defaults, makeMathCtx("a+in", "t", "x"), "unicode");
    assert.ok(intUni);
    assert.equal(intUni.action.insert, "∫");
    assert.equal(intUni.action.cursorOffset, 1);

    const intLatex = evaluateAutoInput(defaults, makeMathCtx("a+in", "t", "x"), "latex");
    assert.ok(intLatex);
    assert.equal(intLatex.action.insert, "\\int ");
    assert.equal(intLatex.action.cursorOffset, 4);

    // Must NOT skip when `cmd + after[0]` forms a longer command prefix (`\sinh`, `\top`, `\leq`, `\int`, `\neg`)
    for (const [before, key, after, expected] of [
      ["a+si", "n", "h", "\\sin "],
      ["a+-", ">", "p", "\\to "],
      ["a+<", "=", "q", "\\le "],
      ["a+in", "n", "t", "\\in "],
      ["a+!", "=", "g", "\\ne "],
      ["a+de", "t", "x", "\\det "],
      ["a+;", "a", "x", "\\alpha "],
    ] as const) {
      const hit = evaluateAutoInput(defaults, makeMathCtx(before, key, after), "latex");
      assert.ok(hit, `Expected match for ${before}${key}|${after}`);
      assert.equal(hit.action.insert, expected, `Input ${before}${key}|${after}`);
      assert.equal(hit.action.cursorOffset, expected.length - 1);
    }

    // Interior `$0` placeholder rules ending in a control word (`lra` -> `\left\langle$0\right\rangle`)
    const lra = evaluateAutoInput(defaults, makeMathCtx("a+lr", "a", "x"), "latex");
    assert.ok(lra);
    assert.equal(lra.action.insert, "\\left\\langle\\right\\rangle ");
    assert.equal(lra.action.cursorOffset, 12);

    // No extra space when already spaced or followed by non-letter / Unicode / `\` / `$`
    for (const after of ["", " x", "2", "_", "^", "\\alpha", "α", ")", "$"]) {
      const hit = evaluateAutoInput(defaults, makeMathCtx("a+su", "m", after), "latex");
      assert.ok(hit);
      assert.equal(hit.action.insert, "\\sum", `after=${JSON.stringify(after)}`);
      assert.equal(hit.action.cursorOffset, 4);
    }

    // `deleteAfter` checks the character remaining AFTER deletion
    const jsDelAfter: InputRule = {
      id: "js-del-after",
      name: "del after",
      group: "g",
      type: "js",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      code: 'if (ctx.key !== "!") return null; return { replaceLength: 1, deleteAfter: 1, insert: "\\\\sum" };',
    };
    const jsCompiled = compileRules([jsDelAfter]);
    assert.equal(evaluateAutoInput(jsCompiled, makeMathCtx("a+", "!", "xy"), "latex")?.action.insert, "\\sum ");
    assert.equal(evaluateAutoInput(jsCompiled, makeMathCtx("a+", "!", "x+"), "latex")?.action.insert, "\\sum");

    // Left-seam protection (hotkey / non-letter rule inserting letter-leading text after `\sin`)
    // and both-seam protection (`\sin|y` + hotkey `x\sum` -> `" x\\sum "`)
    const seamRules: InputRule[] = [
      {
        id: "hk-dx",
        name: "dx",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Alt+D",
        trigger: "",
        replacement: "dx",
      },
      {
        id: "hk-xsum",
        name: "xsum",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Alt+S",
        trigger: "",
        replacement: "x\\sum",
      },
      {
        id: "unicode-alpha-raw",
        name: "raw unicode alpha",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "ua",
        replacement: "α",
      },
    ];
    const seamCompiled = compileRules(seamRules);
    const leftHit = evaluateHotkey(seamCompiled, makeMathCtx("\\sin", "", ""), "Alt+D", "latex");
    assert.deepEqual(leftHit?.action, { replaceLength: 0, deleteAfter: 0, insert: " dx", cursorOffset: 3 });

    const bothHit = evaluateHotkey(seamCompiled, makeMathCtx("\\sin", "", "y"), "Alt+S", "latex");
    assert.deepEqual(bothHit?.action, { replaceLength: 0, deleteAfter: 0, insert: " x\\sum ", cursorOffset: 6 });

    // Custom Unicode replacement converted to LaTeX still gets trailing separator before `x`
    assert.equal(evaluateAutoInput(seamCompiled, makeMathCtx("a+u", "a", "x"), "latex")?.action.insert, "\\alpha ");
    assert.equal(evaluateAutoInput(seamCompiled, makeMathCtx("a+u", "a", "x"), "unicode")?.action.insert, "α");

    // `rx-chain-leftrightarrow` (`excludeInCommand: false`) must NOT split `\sin` on `\sin\leftarrow>`
    const chainHit = evaluateAutoInput(defaults, makeMathCtx("\\sin\\leftarrow", ">", "x"), "latex");
    assert.ok(chainHit);
    assert.equal(chainHit.action.insert, "n\\leftrightarrow ");
    assert.equal(chainHit.action.cursorOffset, "n\\leftrightarrow".length);

    // Non-math / text-mode / env-name contexts stay untouched
    const allowInText: InputRule = {
      id: "text-slot-sum",
      name: "sum in text",
      group: "g",
      type: "text",
      enabled: true,
      scope: "any",
      triggerMode: "auto",
      trigger: "sum",
      replacement: "\\sum",
      guards: { excludeInTextMode: false, excludeInEnvName: false },
    };
    const anyCompiled = compileRules([allowInText]);
    assert.equal(evaluateAutoInput(anyCompiled, makeMathCtx("\\text{su", "m", "x}"), "latex")?.action.insert, "\\sum");
    assert.equal(evaluateAutoInput(anyCompiled, makeMathCtx("\\begin{su", "m", "x}"), "latex")?.action.insert, "\\sum");
    const proseCtx = buildRuleContext({
      key: "m",
      before: "su",
      after: "x",
      inMath: false,
      inBlockMath: false,
      inCode: false,
      tree: null,
      relPos: 0,
    });
    assert.equal(evaluateAutoInput(anyCompiled, proseCtx, "latex")?.action.insert, "\\sum");
  });
});

describe("Multi-Stop Template Placeholders (${1}, ${2}, ...)", () => {
  it("parses ordered, out-of-order, escaped, non-numeric, and duplicate stops in expandTemplate", () => {
    assert.deepEqual(expandTemplate("\\sum_{$0=${1}}^{${2}}${3}"), {
      insert: "\\sum_{=}^{}",
      cursorOffset: 6,
      nextCursorOffsets: [7, 10, 11],
    });

    // ${0} is equivalent to $0; out-of-order indices sort numerically ascending
    assert.deepEqual(expandTemplate("\\frac{${2}}{${1}}${3}"), {
      insert: "\\frac{}{}",
      cursorOffset: 8,
      nextCursorOffsets: [6, 9],
    });
    assert.deepEqual(expandTemplate("\\frac{${0}}{${1}}"), {
      insert: "\\frac{}{}",
      cursorOffset: 6,
      nextCursorOffsets: [8],
    });

    // Escaped markers stay literal; even backslashes (e.g. LaTeX line break `\\`) expand normally
    assert.deepEqual(expandTemplate("\\$0\\${1}${1}"), {
      insert: "\\$0\\${1}",
      cursorOffset: 8,
    });
    assert.deepEqual(expandTemplate("$0\\\\${1}"), {
      insert: "\\\\",
      cursorOffset: 0,
      nextCursorOffsets: [2],
    });

    // Non-numeric braces like `${foo}` stay untouched; duplicate indices keep first occurrence
    assert.deepEqual(expandTemplate("${foo}$0a${1}b${1}c$0"), {
      insert: "${foo}abc",
      cursorOffset: 6,
      nextCursorOffsets: [7],
    });

    // Coincident adjacent stops collapse without emitting empty `nextCursorOffsets`
    assert.deepEqual(expandTemplate("a$0${1}b"), {
      insert: "ab",
      cursorOffset: 1,
    });
  });

  it("mixes regex capture groups ($1/$2) and tabstop markers ($0/${1}/${2}) without collision", () => {
    assert.deepEqual(
      expandRegexReplacement("\\left\\Vert $0 \\right\\Vert_{$1}${1}", ["lv2", "2"]),
      {
        insert: "\\left\\Vert  \\right\\Vert_{2}",
        cursorOffset: 11,
        nextCursorOffsets: [27],
      }
    );

    // Captured text containing literal `${1}` or `$0` is never re-parsed
    assert.deepEqual(
      expandRegexReplacement("\\frac{$1}{$0}${1}", ["x", "a${1}$0b"]),
      {
        insert: "\\frac{a${1}$0b}{}",
        cursorOffset: 16,
        nextCursorOffsets: [17],
      }
    );

    // Escaped `\${1}` remains literal while `\$1` still expands regex capture group 1
    assert.deepEqual(
      expandRegexReplacement("\\$1\\${1}${1}", ["det", "det"]),
      {
        insert: "\\det\\${1}",
        cursorOffset: 9,
      }
    );
  });

  it("remaps nextCursorOffsets accurately across dialect conversion, boundary spacing, JS rules, and preview", () => {
    // Unicode -> LaTeX dialect conversion shifts UTF-16 lengths including surrogate pairs
    const uToL = convertOutputDialectWithOffsets("∫_{}^{}ℝ", 3, [6, 7, 9], "latex");
    assert.equal(uToL.insert, "\\int_{}^{}\\mathbb{R}");
    assert.equal(uToL.cursorOffset, "\\int_{".length);
    assert.deepEqual(uToL.nextCursorOffsets, [
      "\\int_{}^{".length,
      "\\int_{}^{}".length,
      "\\int_{}^{}\\mathbb{R}".length,
    ]);

    // LaTeX -> Unicode dialect conversion shrinks lengths
    const lToU = convertOutputDialectWithOffsets("\\int_{}^{}", 6, [9, 10], "unicode");
    assert.equal(lToU.insert, "∫_{}^{}");
    assert.equal(lToU.cursorOffset, 3);
    assert.deepEqual(lToU.nextCursorOffsets, [6, 7]);

    // Left-seam auto spacing shifts both cursorOffset and nextCursorOffsets by +1; right-seam keeps them intact
    const rules: InputRule[] = [
      {
        id: "hk-multi",
        name: "multi hotkey",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Alt+M",
        trigger: "",
        replacement: "f($0,${1})\\sum${2}",
      },
      {
        id: "js-multi",
        name: "js multi",
        group: "g",
        type: "js",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        code: 'if (!ctx.text.endsWith("jm")) return null; return Object.assign({ replaceLength: 2 }, ctx.helpers.expandTemplate("\\\\sum_{$0=${1}}^{${2}}${3}"));',
      },
      {
        id: "js-bad-stops",
        name: "js bad stops",
        group: "g",
        type: "js",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        code: 'if (!ctx.text.endsWith("jb")) return null; return { replaceLength: 2, insert: "ab", cursorOffset: 0, nextCursorOffsets: [NaN] };',
      },
    ];
    const compiled = compileRules(rules);

    const hk = evaluateHotkey(compiled, makeMathCtx("\\sin", "", "x"), "Alt+M", "latex");
    assert.ok(hk);
    assert.equal(hk.action.insert, " f(,)\\sum ");
    assert.equal(hk.action.cursorOffset, 3);
    assert.deepEqual(hk.action.nextCursorOffsets, [4, 10]);

    const jsHit = evaluateAutoInput(compiled, makeMathCtx("j", "m", ""), "latex");
    assert.ok(jsHit);
    assert.equal(jsHit.action.insert, "\\sum_{=}^{}");
    assert.equal(jsHit.action.cursorOffset, 6);
    assert.deepEqual(jsHit.action.nextCursorOffsets, [7, 10, 11]);

    // Malformed JS `nextCursorOffsets` is rejected safely
    assert.equal(evaluateAutoInput(compiled, makeMathCtx("j", "b", ""), "latex"), null);

    // Preview strips `${1}` / `${2}` cleanly
    const preview = evaluateRulePreview(
      {
        id: "p-multi",
        name: "sum preview",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "msu",
        replacement: "\\sum_{$0=${1}}^{${2}}${3}",
      },
      "latex"
    );
    assert.equal(preview.error, undefined);
    assert.equal(preview.rawOutput, "\\sum_{=}^{}");
    assert.ok(!preview.tex.includes("${"));
  });

  it("PLAN 118 — BUG-16, BUG-39, BUG-53, BUG-54, BUG-96 lexical seam, dialect dedupe, and regex preview parity", () => {
    // BUG-16: scope "any" hotkey without explicit excludeInCommand separates after `\sin`,
    // while scope "any" chain rule does not slice `\sin` in `\sin\leftarrow>`
    const anyRules: InputRule[] = [
      {
        id: "any-dx",
        name: "any dx",
        group: "g",
        type: "text",
        enabled: true,
        scope: "any",
        triggerMode: "hotkey",
        hotkey: "Alt+D",
        trigger: "",
        replacement: "dx",
      },
      {
        id: "any-chain-lr",
        name: "any chain",
        group: "g",
        type: "regex",
        enabled: true,
        scope: "any",
        triggerMode: "auto",
        trigger: "(^|[^\\\\])\\\\leftarrow>$",
        replacement: "$1\\leftrightarrow",
      },
      {
        id: "to-stop",
        name: "to stop",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "hotkey",
        hotkey: "Alt+T",
        trigger: "",
        replacement: "f($0)\\to${1}",
      },
    ];
    const compiled = compileRules(anyRules);

    const dxHit = evaluateHotkey(compiled, makeMathCtx("\\sin", "", ""), "Alt+D", "latex");
    assert.ok(dxHit);
    assert.equal(dxHit.action.insert, " dx");
    assert.equal(dxHit.action.cursorOffset, 3);

    // Must NOT insert a leading space slicing `\sin` when matchStart falls inside `\sin` (`n` captured by $1)
    const chainHit = evaluateAutoInput(compiled, makeMathCtx("\\sin\\leftarrow", ">", "x"), "latex");
    assert.ok(chainHit);
    assert.equal(chainHit.action.insert, "n\\leftrightarrow ");

    // BUG-39: % comment lines never get boundary spaces, whereas after newline they do
    const commentHit = evaluateHotkey(compiled, makeMathCtx("a % \\sin", "", "x"), "Alt+D", "latex");
    assert.ok(commentHit);
    assert.equal(commentHit.action.insert, "dx");
    const afterNewlineHit = evaluateHotkey(compiled, makeMathCtx("a % c\n\\sin", "", "x"), "Alt+D", "latex");
    assert.ok(afterNewlineHit);
    assert.equal(afterNewlineHit.action.insert, " dx");

    // BUG-53: right-seam trailing space shifts final nextCursorOffsets past the space
    const toHit = evaluateHotkey(compiled, makeMathCtx("", "", "x"), "Alt+T", "latex");
    assert.ok(toHit);
    assert.equal(toHit.action.insert, "f()\\to ");
    assert.equal(toHit.action.cursorOffset, 2);
    assert.deepEqual(toHit.action.nextCursorOffsets, [7]);

    // BUG-54: dialectConverter early-return dedupes and omits empty nextCursorOffsets
    assert.deepEqual(convertOutputDialectWithOffsets("", 0, [1, 2], "raw"), {
      insert: "",
      cursorOffset: 0,
    });
    assert.deepEqual(convertOutputDialectWithOffsets("ab", 2, [2, 5, 10], "raw"), {
      insert: "ab",
      cursorOffset: 2,
    });
    assert.deepEqual(convertOutputDialectWithOffsets("ab", 0, [1, 1, 5, 9], "raw"), {
      insert: "ab",
      cursorOffset: 0,
      nextCursorOffsets: [1, 2],
    });

    // BUG-96: empty-trigger regex hotkey preview keeps literal `$1` just like runtime `evaluateHotkey`
    const emptyRegexRule: InputRule = {
      id: "rx-empty-hk",
      name: "empty regex hk",
      group: "g",
      type: "regex",
      enabled: true,
      scope: "math",
      triggerMode: "hotkey",
      hotkey: "Alt+R",
      trigger: "",
      replacement: "$1 + \\frac{$0}{}",
    };
    const runtimeEmpty = evaluateHotkey(compileRules([emptyRegexRule]), makeMathCtx("", "", ""), "Alt+R", "latex");
    const previewEmpty = evaluateRulePreview(emptyRegexRule, "latex");
    assert.equal(runtimeEmpty?.action.insert, "$1 + \\frac{}{}");
    assert.equal(previewEmpty.rawOutput, "$1 + \\frac{}{}");

    // Non-empty regex without exampleInput still uses mock capture groups x/n/k
    const samplelessRegex: InputRule = {
      id: "rx-sampleless",
      name: "sampleless",
      group: "g",
      type: "regex",
      enabled: true,
      scope: "math",
      triggerMode: "auto",
      trigger: "([a-z])2$",
      replacement: "$1^{2}",
    };
    assert.equal(evaluateRulePreview(samplelessRegex, "latex").rawOutput, "x^{2}");
  });
});
