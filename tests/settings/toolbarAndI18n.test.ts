import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getLocale, mapRawLanguageToLocale, resolveAppLocale, setLocale, t } from "../../src/i18n";
import { EN_MESSAGES } from "../../src/i18n/en";
import { ZH_MESSAGES } from "../../src/i18n/zh";
import { formatTriggerBadge, matchesKeyEventCombo, resolveFeatureKeybind } from "../../src/input/keybindUtils";
import { evaluateRulePreview } from "../../src/input/previewEvaluator";
import { DEFAULT_PLUGIN_SETTINGS, InputRule, RuleType } from "../../src/input/types";
import { compileJsCallback, validateRule } from "../../src/input/validation";
import { reorderItemsById } from "../../src/settings/ruleDragSort";
import { createDefaultFilterState, filterRules } from "../../src/settings/ruleFilter";
import { normalizePluginSettings } from "../../src/settings/settingsNormalizer";

const SAMPLE_RULES: InputRule[] = [
  {
    id: "t-1",
    name: "alpha",
    group: "希腊字母",
    type: "text",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: ";a",
    replacement: "\\alpha",
  },
  {
    id: "r-1",
    name: "bf",
    group: "字母与字体",
    type: "regex",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    trigger: "bf([a-zA-Z])",
    replacement: "\\mathbf{$1}",
    exampleInput: "bfx",
  },
  {
    id: "j-1",
    name: "sum",
    group: "大型算子与微积分",
    type: "js",
    enabled: true,
    scope: "math",
    triggerMode: "auto",
    exampleInput: "smkn",
    code: 'return { replaceLength: 4, insert: "\\\\sum_{k=1}^{n}" };',
  },
];

describe("Settings Toolbar — Multi-Select Type Filter", () => {
  it("filters rules via multi-select JS/Regex/Text toggle buttons, group, and search", () => {
    const filter = createDefaultFilterState();
    assert.equal(filterRules(SAMPLE_RULES, filter).length, 3);

    // Disable text -> shows JS and Regex
    filter.enabledTypes.delete("text");
    assert.deepEqual(
      filterRules(SAMPLE_RULES, filter).map((r) => r.id),
      ["r-1", "j-1"]
    );

    // Combine with group filter
    filter.groupFilter = "字母与字体";
    assert.deepEqual(
      filterRules(SAMPLE_RULES, filter).map((r) => r.id),
      ["r-1"]
    );

    // Reset group and turn all three toggles off -> yields 0 rules
    filter.groupFilter = "all";
    filter.enabledTypes.clear();
    assert.equal(filterRules(SAMPLE_RULES, filter).length, 0);

    // Re-enable single type with search query
    filter.enabledTypes = new Set<RuleType>(["text"]);
    filter.searchQuery = ";a";
    assert.deepEqual(
      filterRules(SAMPLE_RULES, filter).map((r) => r.id),
      ["t-1"]
    );
  });
});

describe("I18n — Dictionary Parity, Obsidian Language Resolution & Localized Messages", () => {
  it("has identical keys and non-empty translations across zh and en dictionaries", () => {
    const zhKeys = Object.keys(ZH_MESSAGES).sort();
    const enKeys = Object.keys(EN_MESSAGES).sort();
    assert.deepEqual(enKeys, zhKeys);

    for (const k of zhKeys) {
      const key = k as keyof typeof ZH_MESSAGES;
      assert.ok(ZH_MESSAGES[key].length > 0, `Empty zh key: ${k}`);
      assert.ok(EN_MESSAGES[key].length > 0, `Empty en key: ${k}`);
    }
  });

  it("maps Obsidian language codes cleanly with auto/zh/en override support", () => {
    assert.equal(mapRawLanguageToLocale("zh"), "zh");
    assert.equal(mapRawLanguageToLocale("zh-CN"), "zh");
    assert.equal(mapRawLanguageToLocale("zh-TW"), "zh");
    assert.equal(mapRawLanguageToLocale("en"), "en");
    assert.equal(mapRawLanguageToLocale("en-GB"), "en");
    assert.equal(mapRawLanguageToLocale("ja"), "en");
    assert.equal(mapRawLanguageToLocale(undefined), "en");

    assert.equal(resolveAppLocale("auto", "zh-CN"), "zh");
    assert.equal(resolveAppLocale("auto", "en"), "en");
    assert.equal(resolveAppLocale("en", "zh-CN"), "en");
    assert.equal(resolveAppLocale("zh", "en"), "zh");
  });

  it("localizes validation, preview, and trigger badges when switching locale", () => {
    const prev = getLocale();
    try {
      setLocale("en");
      const val = validateRule({
        id: "t1",
        name: "bad",
        group: "g",
        type: "text",
        enabled: true,
        scope: "math",
        triggerMode: "auto",
        trigger: "",
        replacement: "x",
      });
      assert.equal(val.valid, false);
      assert.equal(val.errors[0], t("val.textEmptyTrigger", undefined, "en"));

      const jsNoSample = evaluateRulePreview(
        {
          id: "j0",
          name: "js",
          group: "g",
          type: "js",
          enabled: true,
          scope: "math",
          triggerMode: "auto",
          code: "return null;",
        },
        "latex"
      );
      assert.equal(jsNoSample.rawOutput, "(No example input)");

      assert.equal(t("row.editBtn", undefined, "zh"), "编辑");
      assert.equal(t("row.editBtn", undefined, "en"), "Edit");
      assert.equal(t("settings.nav.input", undefined, "zh"), "智能输入");
      assert.equal(t("settings.nav.delete", undefined, "zh"), "结构删除");
      assert.equal(t("settings.nav.jump", undefined, "zh"), "光标跳转");
      assert.equal(t("settings.nav.visualMath", undefined, "zh"), "所见即所得");
      assert.equal(t("settings.nav.visualMath", undefined, "en"), "Visual Math Editing");
      assert.equal(t("settings.visualMath.behaviorSection", undefined, "zh"), "交互与触发");
      assert.equal(t("settings.nav.special", undefined, "zh"), "特殊设置");
      assert.equal(t("settings.nav.about", undefined, "zh"), "关于");
      assert.equal(t("settings.group.core", undefined, "zh"), "核心功能");
      assert.equal(t("settings.group.general", undefined, "zh"), "通用与关于");
      assert.equal(t("settings.addRule.btn", undefined, "zh"), "+ 新增");
      assert.equal(t("settings.keybind.recordShort", undefined, "en"), "Record");
      assert.equal(t("settings.keybind.name", undefined, "zh"), "按键绑定");
      assert.equal(t("trigger.addRule.name", undefined, "zh"), "输入触发规则");

      assert.equal(
        formatTriggerBadge({
          id: "c",
          name: "c",
          group: "g",
          type: "text",
          enabled: true,
          scope: "math",
          triggerMode: "confirm",
          confirmKey: "Tab",
          trigger: "a",
          replacement: "b",
        }),
        "Trigger+Tab"
      );
    } finally {
      setLocale(prev);
    }
  });

  it("[3.9] interpolates variables in a single pass without expanding $ replacement patterns or cross-variable placeholders", () => {
    assert.equal(
      t("preview.regexMismatch", { sample: "$&" }, "zh"),
      '示例 "$&" 未匹配当前正则'
    );
    assert.equal(
      t("preview.regexMismatch", { sample: "$'" }, "zh"),
      '示例 "$\'" 未匹配当前正则'
    );
    assert.equal(
      t("preview.regexMismatch", { sample: "$$" }, "zh"),
      '示例 "$$" 未匹配当前正则'
    );
    assert.equal(
      t("trigger.preview.matched", { sample: "{count}", count: 99 }, "zh"),
      '示例 "{count}" 命中：删除末尾 99 个字符并触发'
    );
    assert.equal(
      t("trigger.preview.matched", { sample: "{count}" }, "en"),
      'Example "{count}" matched: deletes {count} char(s) and triggers'
    );
  });
});

describe("Feature Keybind Matching & Plugin Settings Defaults", () => {
  it("provides Backspace, Tab, and Special Settings defaults and normalizes invalid keybinds safely", () => {
    assert.equal(DEFAULT_PLUGIN_SETTINGS.smartBackspaceKey, "Backspace");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.smartJumpKey, "Tab");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.smartJumpRightMultiEnabled, true);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.smartJumpRightMultiKey, "Shift+Tab");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.smartJumpLeftSingleEnabled, true);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.smartJumpLeftSingleKey, "");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.smartJumpLeftMultiEnabled, true);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.smartJumpLeftMultiKey, "");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.parseAmbiguousBars, true);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.autoSizeParens, "both");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.inlineMathPreview, "below");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.inlineMathPreviewOccupyLine, true);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.inlineMathPreviewAlign, "center");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.inlinePreviewCursorEnabled, true);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.blockPreviewCursorEnabled, true);
    assert.equal(DEFAULT_PLUGIN_SETTINGS.sourcePreviewTokenCaretMode, "dim-boundary");
    assert.equal(DEFAULT_PLUGIN_SETTINGS.rainbowBracketsEnabled, true);
    assert.equal(
      DEFAULT_PLUGIN_SETTINGS.rainbowBracketColors,
      "D98A16,AC65ED,2B8CEE,1FA662,E05896,12A4AE"
    );
    assert.equal(normalizePluginSettings({ autoSizeParens: true as unknown as "both" }).autoSizeParens, "both");
    assert.equal(normalizePluginSettings({ autoSizeParens: false as unknown as "off" }).autoSizeParens, "off");
    assert.equal(normalizePluginSettings({ autoSizeParens: "shrink" }).autoSizeParens, "shrink");
    assert.equal(normalizePluginSettings({ autoSizeParens: "expand" }).autoSizeParens, "expand");
    assert.equal(normalizePluginSettings({ autoSizeParens: "invalid" as unknown as "both" }).autoSizeParens, "both");
    assert.ok(t("settings.special.parseAmbiguousBars.name", undefined, "zh").includes("双竖线"));
    assert.ok(t("settings.special.parseAmbiguousBars.name", undefined, "en").includes("Bar"));
    assert.ok(t("settings.special.autoSizeParens.name", undefined, "zh").includes("括号"));
    assert.ok(t("settings.special.autoSizeParens.name", undefined, "en").includes("Brackets"));
    assert.equal(t("settings.special.autoSizeParens.both", undefined, "zh"), "自动伸缩");
    assert.equal(t("settings.special.autoSizeParens.shrink", undefined, "zh"), "仅自动缩小");
    assert.equal(t("settings.special.autoSizeParens.expand", undefined, "zh"), "仅自动放大");
    assert.equal(t("settings.special.autoSizeParens.off", undefined, "zh"), "关闭功能");
    assert.ok(t("settings.special.inlineMathPreview.name", undefined, "zh").includes("行内公式"));
    assert.ok(t("settings.special.inlineMathPreview.name", undefined, "en").includes("Inline Math"));
    assert.ok(t("settings.special.inlineMathPreview.occupyLine.name", undefined, "zh").includes("行占据"));
    assert.ok(t("settings.special.inlineMathPreview.occupyLine.name", undefined, "en").includes("Reserve"));
    assert.ok(t("settings.special.inlineMathPreview.align.center", undefined, "zh").includes("居中"));
    assert.ok(t("settings.special.inlineMathPreview.align.center", undefined, "en").includes("Centered"));
    assert.ok(t("settings.special.rainbow.enable.name", undefined, "zh").includes("彩虹括号"));
    assert.ok(t("settings.special.rainbow.enable.name", undefined, "en").toLowerCase().includes("rainbow"));
    assert.equal(t("settings.special.normalization.section", undefined, "zh"), "规范化与规范解析");
    assert.equal(
      t("settings.special.normalization.section", undefined, "en"),
      "Normalization & canonical parsing"
    );
    assert.equal(t("settings.special.brackets.section", undefined, "zh"), "括号行为与外观");
    assert.equal(
      t("settings.special.brackets.section", undefined, "en"),
      "Bracket behavior & appearance"
    );

    assert.equal(resolveFeatureKeybind("alt+d", "Backspace"), "Alt+D");
    assert.equal(resolveFeatureKeybind("shift+tab", "Tab"), "Shift+Tab");
    assert.equal(resolveFeatureKeybind("", "Backspace"), "Backspace");
    assert.equal(resolveFeatureKeybind("Shift+", "Tab"), "Tab");
  });

  it("matches keyboard events against configured delete/jump keybinds accurately", () => {
    const baseEv = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };

    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "Backspace" }, undefined, "Backspace"), true);
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "Tab" }, undefined, "Tab"), true);
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "Tab", shiftKey: true }, "Tab", "Tab"), false);
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "Tab", shiftKey: true }, "shift+tab", "Tab"), true);
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "Tab" }, "", ""), false);
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "o" }, "", ""), false);

    // Single printable key `o` matches `o` (blocking auto/JS rules) but not `Shift+O`
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "o" }, "o", "Tab"), true);
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "O", shiftKey: true }, "o", "Tab"), false);

    // Platform Mod key handling (non-Mac Ctrl vs Mac Meta)
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "j", ctrlKey: true }, "Mod+J", "Tab", false), true);
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "j", metaKey: true }, "Mod+J", "Tab", true), true);
    assert.equal(matchesKeyEventCombo({ ...baseEv, key: "j", ctrlKey: true }, "Mod+J", "Tab", true), false);
  });

  it("normalizes partial, legacy, and malformed persisted settings cleanly", () => {
    const emptyNorm = normalizePluginSettings(null);
    assert.deepEqual(emptyNorm, DEFAULT_PLUGIN_SETTINGS);

    const legacyLoaded = {
      smartJumpKey: "shift+space",
      smartBackspaceKey: "",
      inlineMathPreview: "invalid" as unknown as "below",
      visualMathArrowEntry: false,
      visualMathDisableSmartJumpTriggers: true,
      rainbowBracketColors: "#ff0000, #00ff00",
      parseAmbiguousBars: "yes" as unknown as boolean,
      mobileToolbarInitialized: true,
    };
    const partial = normalizePluginSettings(legacyLoaded);
    assert.equal(partial.smartJumpKey, "Shift+Space");
    assert.equal(partial.smartBackspaceKey, "Backspace");
    assert.equal(partial.inlineMathPreview, "below");
    assert.equal(partial.visualMathArrowEntry, false);
    assert.equal(partial.visualMathDisableSmartJumpTriggers, true);
    assert.equal(partial.parseAmbiguousBars, true);
    assert.equal(partial.rainbowBracketColors, "FF0000,00FF00");
    assert.equal("mobileToolbarInitialized" in partial, false);
  });

  it("reorders rule items cleanly by beforeId / afterId and returns null on no-op", () => {
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
    assert.deepEqual(
      reorderItemsById(items, "c", "a", null)?.map((x) => x.id),
      ["c", "a", "b"]
    );
    assert.deepEqual(
      reorderItemsById(items, "a", null, "b")?.map((x) => x.id),
      ["b", "a", "c"]
    );
    assert.equal(reorderItemsById(items, "b", "c", null), null);
    assert.equal(reorderItemsById(items, "missing", "a", null), null);
  });

  it("compiles valid JS callbacks and throws SyntaxError on malformed code via compileJsCallback", () => {
    const fn = compileJsCallback<(ctx: { key: string }) => string>('return "k:" + ctx.key;');
    assert.equal(fn({ key: "$" }), "k:$");
    assert.throws(() => compileJsCallback("return {;"), SyntaxError);
  });
});
