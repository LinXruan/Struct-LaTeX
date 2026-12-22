import { LatexObject, MathTree } from "./types";

export const DEFAULT_RAINBOW_COLOR_LIST: readonly string[] = [
  "D98A16",
  "AC65ED",
  "2B8CEE",
  "1FA662",
  "E05896",
  "12A4AE",
];

export const DEFAULT_RAINBOW_BRACKET_COLORS = DEFAULT_RAINBOW_COLOR_LIST.join(",");

export interface RainbowBracketSpan {
  from: number;
  to: number;
  depth: number;
}

export interface HexPaletteSegment {
  text: string;
  kind: "valid" | "invalid" | "sep";
  hex?: string;
}

export interface ParsedRainbowColors {
  colors: string[];
  invalidTokens: string[];
}

const HEX_WORD_RE = /^#?([0-9a-fA-F]{6})$/;
const SEP_SPLIT_RE = /([,\uFF0C\s]+)/;
const SEP_ONLY_RE = /^[,\uFF0C\s]+$/;

const PREVIEW_WRAPPERS: ReadonlyArray<readonly [string, string]> = [
  ["\\left(", "\\right)"],
  ["[", "]"],
  ["\\sqrt{", "}"],
  ["(", ")"],
  ["\\{", "\\}"],
  ["x_{", "}"],
];

function walkObjects(
  objects: readonly LatexObject[],
  depth: number,
  out: RainbowBracketSpan[]
): void {
  for (const obj of objects) {
    if (obj.kind !== "bracket") continue;

    // Environments do not receive rainbow coloring and do not increment nesting depth
    if (obj.subtype === "env") {
      for (const slot of obj.slots) {
        walkObjects(slot.children, depth, out);
      }
      continue;
    }

    for (const slot of obj.slots) {
      if (slot.openCoreTo > slot.openFrom) {
        out.push({ from: slot.openFrom, to: slot.openCoreTo, depth });
      }
      if (!slot.raw) {
        walkObjects(slot.children, depth + 1, out);
      }
      if (slot.closeTo > slot.bodyTo) {
        out.push({ from: slot.bodyTo, to: slot.closeTo, depth });
      }
    }
  }
}

/**
 * Collects strictly ascending, non-overlapping rainbow bracket delimiter spans
 * from `tree` in O(N) time. Environments are transparent to nesting depth, and
 * unmatched delimiters (already degraded to atoms) are omitted automatically.
 */
export function collectRainbowBracketSpans(tree: MathTree): RainbowBracketSpan[] {
  const spans: RainbowBracketSpan[] = [];
  walkObjects(tree.roots, 0, spans);
  return spans;
}

/**
 * Tokenizes a raw comma-separated Hex palette string while preserving every
 * original character so an overlay backdrop aligns 1:1 with the input text.
 */
export function tokenizeHexPalette(raw: string): HexPaletteSegment[] {
  if (raw.length === 0) return [];
  const parts = raw.split(SEP_SPLIT_RE);
  const segments: HexPaletteSegment[] = [];

  for (const part of parts) {
    if (part.length === 0) continue;
    if (SEP_ONLY_RE.test(part)) {
      segments.push({ text: part, kind: "sep" });
      continue;
    }
    const match = HEX_WORD_RE.exec(part);
    if (match) {
      segments.push({ text: part, kind: "valid", hex: match[1].toUpperCase() });
    } else {
      segments.push({ text: part, kind: "invalid" });
    }
  }

  return segments;
}

export function parseRainbowColors(raw: string): ParsedRainbowColors {
  const colors: string[] = [];
  const invalidTokens: string[] = [];

  for (const seg of tokenizeHexPalette(raw)) {
    if (seg.kind === "valid" && seg.hex) {
      colors.push(seg.hex);
    } else if (seg.kind === "invalid") {
      invalidTokens.push(seg.text);
    }
  }

  return { colors, invalidTokens };
}

export function resolveEffectiveRainbowColors(raw: string): string[] {
  const { colors } = parseRainbowColors(raw);
  return colors.length > 0 ? colors : [...DEFAULT_RAINBOW_COLOR_LIST];
}

export function normalizeRainbowColors(raw: string): string {
  const { colors } = parseRainbowColors(raw);
  return colors.length > 0 ? colors.join(",") : DEFAULT_RAINBOW_BRACKET_COLORS;
}

/**
 * Builds a valid nested LaTeX sample containing exactly `colorCount` nested
 * bracket pairs (depths `0 .. colorCount - 1`) for the live settings preview.
 */
export function buildRainbowPreviewTex(colorCount: number): string {
  const depthCount = Math.max(1, Math.floor(colorCount));
  let tex = "a";
  for (let d = depthCount - 1; d >= 0; d--) {
    const [open, close] = PREVIEW_WRAPPERS[d % PREVIEW_WRAPPERS.length];
    tex = `${open}${tex}${close}`;
  }
  return tex;
}
