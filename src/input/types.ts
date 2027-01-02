import { LanguageSetting } from "../i18n/types";
import { DEFAULT_RAINBOW_BRACKET_COLORS } from "../parser/rainbowResolver";
import { LatexObject, MathTree, Slot } from "../parser/types";
import { SourcePreviewTokenCaretMode } from "../visual/sourcePreviewModel";

export type { SourcePreviewTokenCaretMode };

export type RuleType = "text" | "regex" | "js";
export type RuleScope = "math" | "text" | "any";
export type TriggerMode = "auto" | "confirm" | "hotkey";
export type OutputDialect = "latex" | "unicode" | "raw";
export type AutoSizeParensMode = "both" | "shrink" | "expand" | "off";
export type InlineMathPreviewPosition = "above" | "below" | "off";
export type InlineMathPreviewAlign = "center" | "left";
export type MathNormalizationScope = "off" | "visual" | "all";

export interface InlineMathPreviewConfig {
  inlineMathPreview: InlineMathPreviewPosition;
  inlineMathPreviewOccupyLine: boolean;
  inlineMathPreviewAlign: InlineMathPreviewAlign;
}

export interface SourcePreviewCursorConfig {
  inlinePreviewCursorEnabled: boolean;
  blockPreviewCursorEnabled: boolean;
  sourcePreviewTokenCaretMode: SourcePreviewTokenCaretMode;
}

export interface MathNormalizationConfig {
  mathNormalizationScope: MathNormalizationScope;
  normalizeBlockMathNewlines: boolean;
  normalizeInlineMathOuterSpaces: boolean;
  normalizeBracelessScripts: boolean;
}

export interface MathNormalizationPageSummaryConfig extends MathNormalizationConfig {
  parseAmbiguousBars: boolean;
}

export interface BracketSettingsConfig {
  autoSizeParens: AutoSizeParensMode;
  rainbowBracketsEnabled: boolean;
}

export interface RuleGuardOptions {
  /** Disallow triggering when immediately preceded by an ASCII letter `[a-zA-Z]` */
  wordBoundary?: boolean;
  /** Skip triggering inside `\text{...}` / `\mathrm{...}`-like text slots (default true for math) */
  excludeInTextMode?: boolean;
  /** Skip triggering while typing a `\command` name (default true for math) */
  excludeInCommand?: boolean;
  /** Skip triggering inside `\begin{...}` / `\end{...}` env names (default true for math) */
  excludeInEnvName?: boolean;
}

export interface BaseInputRule {
  id: string;
  name: string;
  group: string;
  type: RuleType;
  enabled: boolean;
  scope: RuleScope;
  triggerMode: TriggerMode;
  confirmKey?: string;
  hotkey?: string;
  guards?: RuleGuardOptions;
  preview?: string;
  exampleInput?: string;
  skipDialect?: boolean;
}

export interface TextInputRule extends BaseInputRule {
  type: "text";
  trigger: string;
  replacement: string;
}

export interface RegexInputRule extends BaseInputRule {
  type: "regex";
  trigger: string;
  flags?: string;
  replacement: string;
}

export interface JsInputRule extends BaseInputRule {
  type: "js";
  code: string;
}

export type InputRule = TextInputRule | RegexInputRule | JsInputRule;

export interface RulesFileData {
  version: 1;
  rules: InputRule[];
}

export interface PluginSettings {
  language: LanguageSetting;
  smartInputEnabled: boolean;
  smartBackspaceEnabled: boolean;
  smartBackspaceKey: string;
  smartJumpEnabled: boolean;
  smartJumpKey: string;
  smartJumpRightMultiEnabled: boolean;
  smartJumpRightMultiKey: string;
  smartJumpLeftSingleEnabled: boolean;
  smartJumpLeftSingleKey: string;
  smartJumpLeftMultiEnabled: boolean;
  smartJumpLeftMultiKey: string;
  outputDialect: OutputDialect;
  parseAmbiguousBars: boolean;
  autoSizeParens: AutoSizeParensMode;
  inlineMathPreview: InlineMathPreviewPosition;
  inlineMathPreviewOccupyLine: boolean;
  inlineMathPreviewAlign: InlineMathPreviewAlign;
  inlinePreviewCursorEnabled: boolean;
  blockPreviewCursorEnabled: boolean;
  sourcePreviewTokenCaretMode: SourcePreviewTokenCaretMode;
  visualMathEnabled: boolean;
  visualMathArrowEntry: boolean;
  visualMathDisableSmartJumpTriggers: boolean;
  rainbowBracketsEnabled: boolean;
  rainbowBracketColors: string;
  mathNormalizationScope: MathNormalizationScope;
  normalizeBlockMathNewlines: boolean;
  normalizeInlineMathOuterSpaces: boolean;
  normalizeBracelessScripts: boolean;
}

export const DEFAULT_PLUGIN_SETTINGS: PluginSettings = {
  language: "auto",
  smartInputEnabled: true,
  smartBackspaceEnabled: true,
  smartBackspaceKey: "Backspace",
  smartJumpEnabled: true,
  smartJumpKey: "Tab",
  smartJumpRightMultiEnabled: true,
  smartJumpRightMultiKey: "Shift+Tab",
  smartJumpLeftSingleEnabled: true,
  smartJumpLeftSingleKey: "",
  smartJumpLeftMultiEnabled: true,
  smartJumpLeftMultiKey: "",
  outputDialect: "latex",
  parseAmbiguousBars: true,
  autoSizeParens: "both",
  inlineMathPreview: "below",
  inlineMathPreviewOccupyLine: true,
  inlineMathPreviewAlign: "center",
  inlinePreviewCursorEnabled: true,
  blockPreviewCursorEnabled: true,
  sourcePreviewTokenCaretMode: "dim-boundary",
  visualMathEnabled: true,
  visualMathArrowEntry: true,
  visualMathDisableSmartJumpTriggers: false,
  rainbowBracketsEnabled: true,
  rainbowBracketColors: DEFAULT_RAINBOW_BRACKET_COLORS,
  mathNormalizationScope: "visual",
  normalizeBlockMathNewlines: true,
  normalizeInlineMathOuterSpaces: true,
  normalizeBracelessScripts: true,
};

export interface ExpandedTemplate {
  insert: string;
  cursorOffset: number;
  /** Optional ordered follow-up caret offsets relative to `insert` for one-shot tabstop jumps */
  nextCursorOffsets?: number[];
}

export interface RuleAction {
  /** Number of characters at the end of `ctx.text` (`before + key`) to replace */
  replaceLength: number;
  /** Optional number of characters immediately after the cursor to delete */
  deleteAfter?: number;
  /** Replacement text to insert */
  insert: string;
  /** Caret offset relative to the start of `insert` (defaults to `insert.length`) */
  cursorOffset?: number;
  /** Optional ordered follow-up caret offsets relative to `insert` for one-shot tabstop jumps */
  nextCursorOffsets?: readonly number[];
}

export interface ResolvedRuleAction {
  replaceLength: number;
  deleteAfter: number;
  insert: string;
  cursorOffset: number;
  nextCursorOffsets?: readonly number[];
}

export interface InputRuleHelpers {
  isKnownCommand(cmd: string): boolean;
  isCommandPrefix(prefix: string): boolean;
  expandTemplate(tpl: string): ExpandedTemplate;
}

export interface InputRuleContext {
  key: string;
  before: string;
  text: string;
  after: string;
  inMath: boolean;
  inBlockMath: boolean;
  inCode: boolean;
  inTextMode: boolean;
  inCommandTyping: boolean;
  inEnvName: boolean;
  tree: MathTree | null;
  relPos: number;
  prevObject: LatexObject | null;
  currentSlot: Slot | null;
  helpers: InputRuleHelpers;
}

export interface MatchResult {
  rule: InputRule;
  action: ResolvedRuleAction;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export interface RulePreviewResult {
  tex: string;
  rawOutput: string;
  error?: string;
}

export type JsRuleFn = (ctx: InputRuleContext) => RuleAction | null | undefined;
