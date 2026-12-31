import { LanguageSetting } from "../i18n/types";
import { resolveFeatureKeybind } from "../input/keybindUtils";
import { TriggerCategory } from "../input/triggerTypes";
import {
  AutoSizeParensMode,
  DEFAULT_PLUGIN_SETTINGS,
  InlineMathPreviewAlign,
  InlineMathPreviewPosition,
  MathNormalizationScope,
  OutputDialect,
  PluginSettings,
  SourcePreviewTokenCaretMode,
} from "../input/types";
import { normalizeRainbowColors } from "../parser/rainbowResolver";
import { StructuralJumpMode } from "../parser/types";
export const SMART_JUMP_COMMAND_ID = "smart-jump";
export const SMART_JUMP_RIGHT_MULTI_COMMAND_ID = "smart-jump-right-multi";
export const SMART_JUMP_LEFT_SINGLE_COMMAND_ID = "smart-jump-left-single";
export const SMART_JUMP_LEFT_MULTI_COMMAND_ID = "smart-jump-left-multi";
export const SMART_BACKSPACE_COMMAND_ID = "smart-backspace";

export interface JumpFeatureConfig {
  mode: StructuralJumpMode;
  category: TriggerCategory;
  cmdId: string;
  cmdNameKey:
    | "command.smartJump"
    | "command.smartJumpRightMulti"
    | "command.smartJumpLeftSingle"
    | "command.smartJumpLeftMulti";
  icon: string;
  enabledKey:
    | "smartJumpEnabled"
    | "smartJumpRightMultiEnabled"
    | "smartJumpLeftSingleEnabled"
    | "smartJumpLeftMultiEnabled";
  keybindKey:
    | "smartJumpKey"
    | "smartJumpRightMultiKey"
    | "smartJumpLeftSingleKey"
    | "smartJumpLeftMultiKey";
}

export const JUMP_FEATURE_CONFIGS: readonly JumpFeatureConfig[] = [
  {
    mode: "rightSingle",
    category: "jump",
    cmdId: SMART_JUMP_COMMAND_ID,
    cmdNameKey: "command.smartJump",
    icon: "lucide-arrow-right-to-line",
    enabledKey: "smartJumpEnabled",
    keybindKey: "smartJumpKey",
  },
  {
    mode: "rightMulti",
    category: "jumpRightMulti",
    cmdId: SMART_JUMP_RIGHT_MULTI_COMMAND_ID,
    cmdNameKey: "command.smartJumpRightMulti",
    icon: "lucide-chevrons-right",
    enabledKey: "smartJumpRightMultiEnabled",
    keybindKey: "smartJumpRightMultiKey",
  },
  {
    mode: "leftSingle",
    category: "jumpLeftSingle",
    cmdId: SMART_JUMP_LEFT_SINGLE_COMMAND_ID,
    cmdNameKey: "command.smartJumpLeftSingle",
    icon: "lucide-arrow-left-to-line",
    enabledKey: "smartJumpLeftSingleEnabled",
    keybindKey: "smartJumpLeftSingleKey",
  },
  {
    mode: "leftMulti",
    category: "jumpLeftMulti",
    cmdId: SMART_JUMP_LEFT_MULTI_COMMAND_ID,
    cmdNameKey: "command.smartJumpLeftMulti",
    icon: "lucide-chevrons-left",
    enabledKey: "smartJumpLeftMultiEnabled",
    keybindKey: "smartJumpLeftMultiKey",
  },
];

const LANGUAGE_VALUES: readonly LanguageSetting[] = ["auto", "zh", "en"];
const DIALECT_VALUES: readonly OutputDialect[] = ["latex", "unicode", "raw"];
const INLINE_PREVIEW_VALUES: readonly InlineMathPreviewPosition[] = ["above", "below", "off"];
const INLINE_PREVIEW_ALIGN_VALUES: readonly InlineMathPreviewAlign[] = ["center", "left"];
const TOKEN_CARET_MODE_VALUES: readonly SourcePreviewTokenCaretMode[] = ["dim-boundary", "hide"];
const NORMALIZATION_SCOPE_VALUES: readonly MathNormalizationScope[] = ["off", "visual", "all"];

function boolOrDefault(val: unknown, fallback: boolean): boolean {
  return typeof val === "boolean" ? val : fallback;
}

function enumOrDefault<T extends string>(val: unknown, allowed: readonly T[], fallback: T): T {
  return typeof val === "string" && (allowed as readonly string[]).includes(val)
    ? (val as T)
    : fallback;
}

function normalizeAutoSizeParens(val: unknown, fallback: AutoSizeParensMode): AutoSizeParensMode {
  if (val === "both" || val === "shrink" || val === "expand" || val === "off") return val;
  if (val === true) return "both";
  if (val === false) return "off";
  return fallback;
}

/**
 * Normalizes a persisted `data.json` value into a complete, strictly typed `PluginSettings`
 * snapshot with safe defaults for missing, legacy, or malformed fields.
 */
export function normalizePluginSettings(loaded: unknown): PluginSettings {
  const src: Record<string, unknown> =
    loaded && typeof loaded === "object" && !Array.isArray(loaded)
      ? (loaded as Record<string, unknown>)
      : {};
  const d = DEFAULT_PLUGIN_SETTINGS;

  return {
    language: enumOrDefault(src.language, LANGUAGE_VALUES, d.language),
    smartInputEnabled: boolOrDefault(src.smartInputEnabled, d.smartInputEnabled),
    smartBackspaceEnabled: boolOrDefault(src.smartBackspaceEnabled, d.smartBackspaceEnabled),
    smartBackspaceKey: resolveFeatureKeybind(src.smartBackspaceKey, d.smartBackspaceKey),
    smartJumpEnabled: boolOrDefault(src.smartJumpEnabled, d.smartJumpEnabled),
    smartJumpKey: resolveFeatureKeybind(src.smartJumpKey, d.smartJumpKey),
    smartJumpRightMultiEnabled: boolOrDefault(
      src.smartJumpRightMultiEnabled,
      d.smartJumpRightMultiEnabled
    ),
    smartJumpRightMultiKey: resolveFeatureKeybind(
      src.smartJumpRightMultiKey,
      d.smartJumpRightMultiKey
    ),
    smartJumpLeftSingleEnabled: boolOrDefault(
      src.smartJumpLeftSingleEnabled,
      d.smartJumpLeftSingleEnabled
    ),
    smartJumpLeftSingleKey: resolveFeatureKeybind(
      src.smartJumpLeftSingleKey,
      d.smartJumpLeftSingleKey
    ),
    smartJumpLeftMultiEnabled: boolOrDefault(
      src.smartJumpLeftMultiEnabled,
      d.smartJumpLeftMultiEnabled
    ),
    smartJumpLeftMultiKey: resolveFeatureKeybind(
      src.smartJumpLeftMultiKey,
      d.smartJumpLeftMultiKey
    ),
    outputDialect: enumOrDefault(src.outputDialect, DIALECT_VALUES, d.outputDialect),
    parseAmbiguousBars: boolOrDefault(src.parseAmbiguousBars, d.parseAmbiguousBars),
    autoSizeParens: normalizeAutoSizeParens(src.autoSizeParens, d.autoSizeParens),
    inlineMathPreview: enumOrDefault(
      src.inlineMathPreview,
      INLINE_PREVIEW_VALUES,
      d.inlineMathPreview
    ),
    inlineMathPreviewOccupyLine: boolOrDefault(
      src.inlineMathPreviewOccupyLine,
      d.inlineMathPreviewOccupyLine
    ),
    inlineMathPreviewAlign: enumOrDefault(
      src.inlineMathPreviewAlign,
      INLINE_PREVIEW_ALIGN_VALUES,
      d.inlineMathPreviewAlign
    ),
    inlinePreviewCursorEnabled: boolOrDefault(
      src.inlinePreviewCursorEnabled,
      d.inlinePreviewCursorEnabled
    ),
    blockPreviewCursorEnabled: boolOrDefault(
      src.blockPreviewCursorEnabled,
      d.blockPreviewCursorEnabled
    ),
    sourcePreviewTokenCaretMode: enumOrDefault(
      src.sourcePreviewTokenCaretMode,
      TOKEN_CARET_MODE_VALUES,
      d.sourcePreviewTokenCaretMode
    ),
    visualMathEnabled: boolOrDefault(src.visualMathEnabled, d.visualMathEnabled),
    visualMathArrowEntry: boolOrDefault(src.visualMathArrowEntry, d.visualMathArrowEntry),
    visualMathDisableSmartJumpTriggers: boolOrDefault(
      src.visualMathDisableSmartJumpTriggers,
      d.visualMathDisableSmartJumpTriggers
    ),
    rainbowBracketsEnabled: boolOrDefault(src.rainbowBracketsEnabled, d.rainbowBracketsEnabled),
    rainbowBracketColors:
      typeof src.rainbowBracketColors === "string"
        ? normalizeRainbowColors(src.rainbowBracketColors)
        : d.rainbowBracketColors,
    mathNormalizationScope: enumOrDefault(
      src.mathNormalizationScope,
      NORMALIZATION_SCOPE_VALUES,
      d.mathNormalizationScope
    ),
    normalizeBlockMathNewlines: boolOrDefault(
      src.normalizeBlockMathNewlines,
      d.normalizeBlockMathNewlines
    ),
    normalizeInlineMathOuterSpaces: boolOrDefault(
      src.normalizeInlineMathOuterSpaces,
      d.normalizeInlineMathOuterSpaces
    ),
    normalizeBracelessScripts: boolOrDefault(
      src.normalizeBracelessScripts,
      d.normalizeBracelessScripts
    ),
  };
}
