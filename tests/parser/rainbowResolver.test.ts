import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import {
  buildRainbowPreviewTex,
  collectRainbowBracketSpans,
  DEFAULT_RAINBOW_BRACKET_COLORS,
  DEFAULT_RAINBOW_COLOR_LIST,
  normalizeRainbowColors,
  parseRainbowColors,
  resolveEffectiveRainbowColors,
  tokenizeHexPalette,
} from "../../src/parser/rainbowResolver";
import { hexRelativeLuminance, hexToHsv, hsvToHex } from "../../src/settings/colorMath";

function spanTexts(source: string, parseAmbiguousBars = true): Array<[string, number]> {
  const tree = buildMathTree(source, { parseAmbiguousBars });
  const spans = collectRainbowBracketSpans(tree);

  // Verify strict ascending, non-overlapping invariant for CM6 RangeSetBuilder
  for (let i = 0; i < spans.length; i++) {
    assert.ok(spans[i].from < spans[i].to, `Empty or inverted span at ${i}`);
    if (i > 0) {
      assert.ok(
        spans[i].from >= spans[i - 1].to,
        `Overlapping or out-of-order spans at ${i}: [${spans[i - 1].from},${spans[i - 1].to}) vs [${spans[i].from},${spans[i].to})`
      );
    }
  }

  return spans.map((s) => [source.slice(s.from, s.to), s.depth]);
}

describe("Rainbow Brackets — AST Span Resolution", () => {
  it("colors nested delimiters, whole \\left/\\right tokens, multi-slot commands, and braced scripts by depth", () => {
    const src = "\\left(\\frac{a+(b+c)}{d_{i+1}}\\right)";
    assert.deepEqual(spanTexts(src), [
      ["\\left(", 0],
      ["{", 1],
      ["(", 2],
      [")", 2],
      ["}", 1],
      ["{", 1],
      ["{", 2],
      ["}", 2],
      ["}", 1],
      ["\\right)", 0],
    ]);
  });

  it("assigns the same depth to optional and mandatory slots of commands like \\sqrt[n]{x} and skips bare scripts", () => {
    const src = "\\sqrt[n]{x_2 + y^{k+1}}";
    assert.deepEqual(spanTexts(src), [
      ["[", 0],
      ["]", 0],
      ["{", 0],
      ["{", 1],
      ["}", 1],
      ["}", 0],
    ]);
  });

  it("handles half-open intervals, escaped braces, and named delimiters cleanly", () => {
    assert.deepEqual(spanTexts("[0, 1) + \\{x \\in \\langle a, b \\rangle\\}"), [
      ["[", 0],
      [")", 0],
      ["\\{", 0],
      ["\\langle", 1],
      ["\\rangle", 1],
      ["\\}", 0],
    ]);
  });

  it("excludes \\begin...\\end environments from coloring and depth counting", () => {
    const src = "\\begin{aligned} f(x) &= \\begin{pmatrix} [a] \\end{pmatrix} \\end{aligned}";
    assert.deepEqual(spanTexts(src), [
      ["(", 0],
      [")", 0],
      ["[", 0],
      ["]", 0],
    ]);

    const nestedEnv = "\\left(\\begin{pmatrix} (x) \\end{pmatrix}\\right)";
    assert.deepEqual(spanTexts(nestedEnv), [
      ["\\left(", 0],
      ["(", 1],
      [")", 1],
      ["\\right)", 0],
    ]);
  });

  it("respects parseAmbiguousBars for even vs odd vertical bars and omits unmatched brackets", () => {
    // Even `|` pairs as delim when enabled
    assert.deepEqual(spanTexts("|x + (y)|", true), [
      ["|", 0],
      ["(", 1],
      [")", 1],
      ["|", 0],
    ]);
    // Odd `|` stays atom (highlighted red by oddBarHighlight, not rainbow-colored)
    assert.deepEqual(spanTexts("\\{x | x > 0\\}", true), [
      ["\\{", 0],
      ["\\}", 0],
    ]);
    // Disabled ambiguous bars -> `|` not paired
    assert.deepEqual(spanTexts("|x + (y)|", false), [
      ["(", 0],
      [")", 0],
    ]);
    // Unmatched `(` inside strong `{...}` stays uncolored without breaking outer braces
    assert.deepEqual(spanTexts("{(a + b}", true), [
      ["{", 0],
      ["}", 0],
    ]);
  });

  it("[1.2] omits inner brackets inside raw slots while coloring outer command braces", () => {
    assert.deepEqual(spanTexts("\\href{https://a.com/(x)}{y}"), [
      ["{", 0],
      ["}", 0],
      ["{", 0],
      ["}", 0],
    ]);
    assert.deepEqual(spanTexts("\\href{https://a.com/(x)}{(y)}"), [
      ["{", 0],
      ["}", 0],
      ["{", 0],
      ["(", 1],
      [")", 1],
      ["}", 0],
    ]);
    assert.deepEqual(spanTexts("\\label{eq:(1)}"), [
      ["{", 0],
      ["}", 0],
    ]);
    assert.deepEqual(spanTexts("\\textcolor{rgb(1,0,0)}{(x)}"), [
      ["{", 0],
      ["}", 0],
      ["{", 0],
      ["(", 1],
      [")", 1],
      ["}", 0],
    ]);
  });

  it("[1.6] does not emit whitespace spans for braceless command scripts with spaces or newlines", () => {
    const withSpace = spanTexts("a_ \\mathbb{R}");
    const withoutSpace = spanTexts("a_\\mathbb{R}");
    assert.deepEqual(withSpace, withoutSpace);
    assert.deepEqual(withSpace, [
      ["{", 1],
      ["}", 1],
    ]);
    assert.deepEqual(spanTexts("a^\n\\frac{1}{2}"), [
      ["{", 1],
      ["}", 1],
      ["{", 1],
      ["}", 1],
    ]);
  });
});

describe("Rainbow Brackets — Hex Palette Parsing & Dynamic Preview", () => {
  it("tokenizes raw Hex palette strings preserving exact original text and classifying tokens", () => {
    const raw = "ff7f00, #00FF00， BAD, 8b00ff ";
    const segments = tokenizeHexPalette(raw);
    assert.equal(segments.map((s) => s.text).join(""), raw);
    assert.deepEqual(
      segments.filter((s) => s.kind !== "sep"),
      [
        { text: "ff7f00", kind: "valid", hex: "FF7F00" },
        { text: "#00FF00", kind: "valid", hex: "00FF00" },
        { text: "BAD", kind: "invalid" },
        { text: "8b00ff", kind: "valid", hex: "8B00FF" },
      ]
    );
  });

  it("parses, normalizes, and falls back to default 6 colors when empty or all invalid", () => {
    assert.equal(
      DEFAULT_RAINBOW_BRACKET_COLORS,
      "D98A16,AC65ED,2B8CEE,1FA662,E05896,12A4AE"
    );
    assert.deepEqual(parseRainbowColors("ff7f00， #00ff00, xyz"), {
      colors: ["FF7F00", "00FF00"],
      invalidTokens: ["xyz"],
    });
    assert.equal(normalizeRainbowColors("ff7f00， #00ff00, xyz"), "FF7F00,00FF00");
    assert.equal(normalizeRainbowColors("   ,,, invalid "), DEFAULT_RAINBOW_BRACKET_COLORS);
    assert.deepEqual(resolveEffectiveRainbowColors(""), [...DEFAULT_RAINBOW_COLOR_LIST]);
  });

  it("generates a preview formula whose nested bracket pair count equals the configured color count", () => {
    for (const count of [1, 2, 3, 6, 8, 12]) {
      const tex = buildRainbowPreviewTex(count);
      const tree = buildMathTree(tex, { parseAmbiguousBars: true });
      const spans = collectRainbowBracketSpans(tree);
      assert.equal(spans.length, count * 2, `Expected ${count} bracket pairs for count=${count}`);
      const uniqueDepths = new Set(spans.map((s) => s.depth));
      assert.equal(uniqueDepths.size, count);
      for (let d = 0; d < count; d++) {
        assert.ok(uniqueDepths.has(d), `Missing depth ${d} for count=${count}`);
      }
    }
  });
});

describe("Color Math — HSV <-> Hex Conversion & Luminance", () => {
  it("converts primary and arbitrary colors accurately between HSV and 6-digit uppercase Hex", () => {
    assert.equal(hsvToHex(0, 1, 1), "FF0000");
    assert.equal(hsvToHex(30, 1, 1), "FF8000");
    assert.equal(hsvToHex(60, 1, 1), "FFFF00");
    assert.equal(hsvToHex(120, 1, 1), "00FF00");
    assert.equal(hsvToHex(180, 1, 1), "00FFFF");
    assert.equal(hsvToHex(240, 1, 1), "0000FF");
    assert.equal(hsvToHex(0, 0, 0), "000000");
    assert.equal(hsvToHex(0, 0, 1), "FFFFFF");

    for (const hex of ["FF7F00", "FFFF00", "00FF00", "00FFFF", "0000FF", "8B00FF", "3A7BD5"]) {
      const hsv = hexToHsv(hex);
      assert.ok(hsv, `Failed to parse ${hex}`);
      assert.equal(hsvToHex(hsv.h, hsv.s, hsv.v), hex);
    }

    assert.deepEqual(hexToHsv("#ff7f00"), hexToHsv("FF7F00"));
    assert.equal(hexToHsv("nothex"), null);
  });

  it("distinguishes bright and dark colors via WCAG relative luminance", () => {
    assert.ok(hexRelativeLuminance("FFFF00") > 0.9);
    assert.ok(hexRelativeLuminance("00FFFF") > 0.75);
    assert.ok(hexRelativeLuminance("0000FF") < 0.08);
    assert.equal(hexRelativeLuminance("000000"), 0);
    assert.ok(Math.abs(hexRelativeLuminance("FFFFFF") - 1) < 1e-6);
  });
});
