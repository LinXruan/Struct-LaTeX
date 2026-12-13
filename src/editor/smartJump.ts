import { isolateHistory } from "@codemirror/commands";
import { ChangeSpec, EditorState, Extension, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { buildRuleContext } from "../input/contextBuilder";
import {
  evaluateTriggerRules,
  resolvePureStructuralJumpWithTrigger,
} from "../input/triggerEngine";
import { CompiledTriggerRule, TriggerJsErrorReporter } from "../input/triggerTypes";
import { buildMathTree } from "../parser/builder";
import { resolveStructuralJump } from "../parser/jumpResolver";
import { StructuralJumpMode } from "../parser/types";
import { collectCaretStops, resolveVisualJumpTarget } from "../visual/caretModel";
import { createKeybindHijackExtension } from "./keybindHijack";
import { AnalyzedMathBlock, getAnalyzedMathBlock, isInCodeOrFrontmatter, MathRegion } from "./mathRegion";

export { resolvePureStructuralJumpWithTrigger } from "../input/triggerEngine";

export interface SmartJumpOptions {
  mode?: StructuralJumpMode;
  defaultKeybind?: string;
  isEnabled?: () => boolean;
  getKeybind?: () => string;
  getTriggerRules?: () => readonly CompiledTriggerRule[];
  getParseAmbiguousBars?: () => boolean;
  isMac?: boolean;
  onJsError?: TriggerJsErrorReporter;
}

type JumpAction =
  | { kind: "move"; anchor: number }
  | { kind: "insert"; pos: number; text: string; anchor: number };

function isLeftJumpMode(mode: StructuralJumpMode): boolean {
  return mode === "leftSingle" || mode === "leftMulti";
}

export function resolveMathBlockLeftExit(state: EditorState, region: MathRegion): JumpAction | null {
  const doc = state.doc;
  const exitPos = region.blockFrom;
  const startLine = doc.lineAt(exitPos);
  const beforeOnLine = doc.sliceString(startLine.from, exitPos);

  if (region.isBlock) {
    if (beforeOnLine.trim().length === 0) {
      if (startLine.number > 1) {
        return { kind: "move", anchor: doc.line(startLine.number - 1).to };
      }
      return { kind: "insert", pos: startLine.from, text: "\n", anchor: 0 };
    }
    return { kind: "insert", pos: exitPos, text: "\n", anchor: exitPos };
  }

  let beforeSpace = exitPos;
  while (beforeSpace > startLine.from) {
    const ch = doc.sliceString(beforeSpace - 1, beforeSpace);
    if (ch === " " || ch === "\t") {
      beforeSpace--;
    } else {
      break;
    }
  }

  if (beforeSpace === startLine.from) {
    return { kind: "move", anchor: startLine.from };
  }
  if (beforeSpace < exitPos) {
    return { kind: "move", anchor: beforeSpace };
  }
  return { kind: "insert", pos: exitPos, text: " ", anchor: exitPos };
}

function resolveMathBlockExit(state: EditorState, region: MathRegion): JumpAction | null {
  if (!region.isClosed) return null;

  const doc = state.doc;
  const exitPos = region.blockTo;

  if (region.isBlock) {
    const endLine = doc.lineAt(exitPos);
    const restOfLine = doc.sliceString(exitPos, endLine.to);
    if (restOfLine.trim().length === 0) {
      if (endLine.number < doc.lines) {
        return { kind: "move", anchor: doc.line(endLine.number + 1).from };
      }
      return { kind: "insert", pos: endLine.to, text: "\n", anchor: endLine.to + 1 };
    }
    return { kind: "insert", pos: exitPos, text: "\n", anchor: exitPos + 1 };
  }

  let afterSpace = exitPos;
  while (afterSpace < doc.length) {
    const ch = doc.sliceString(afterSpace, afterSpace + 1);
    if (ch === " " || ch === "\t") {
      afterSpace++;
    } else {
      break;
    }
  }

  if (afterSpace > exitPos) {
    return { kind: "move", anchor: afterSpace };
  }
  return { kind: "insert", pos: exitPos, text: " ", anchor: exitPos + 1 };
}

function dispatchJumpAction(view: EditorView, action: JumpAction): boolean {
  if (action.kind === "move") {
    view.dispatch({
      selection: { anchor: action.anchor },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
    return true;
  }

  view.dispatch({
    changes: { from: action.pos, to: action.pos, insert: action.text },
    selection: { anchor: action.anchor },
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: "struct-latex.jump",
  });
  return true;
}

export function executeSmartJump(
  view: EditorView,
  parseAmbiguousBars: boolean,
  mode: StructuralJumpMode = "rightSingle",
  visualMode = false
): boolean {
  const { state } = view;
  if (state.readOnly || view.composing) return false;
  if (state.selection.ranges.length > 1) return false;

  const sel = state.selection.main;
  if (!sel.empty) return false;

  const pos = sel.head;
  const analyzed = getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  if (!analyzed) return false;

  const relPos = pos - analyzed.region.contentFrom;
  const targetRelPos = visualMode
    ? resolveVisualJumpTarget(
        analyzed.tree,
        relPos,
        collectCaretStops(analyzed.tree),
        analyzed.jumpSegments,
        mode
      )
    : resolveStructuralJump(analyzed.tree, relPos, analyzed.jumpSegments, mode);

  if (targetRelPos !== null) {
    return dispatchJumpAction(view, {
      kind: "move",
      anchor: analyzed.region.contentFrom + targetRelPos,
    });
  }

  const exitAction = isLeftJumpMode(mode)
    ? resolveMathBlockLeftExit(state, analyzed.region)
    : resolveMathBlockExit(state, analyzed.region);
  if (!exitAction) return false;

  return dispatchJumpAction(view, exitAction);
}

function tryDispatchTriggerJump(
  view: EditorView,
  analyzed: AnalyzedMathBlock,
  pos: number,
  docDeleteBefore: number,
  docDeleteAfter: number,
  parseAmbiguousBars: boolean,
  mode: StructuralJumpMode,
  visualMode = false
): boolean {
  const { state } = view;
  if (docDeleteBefore === 0 && docDeleteAfter === 0) {
    return executeSmartJump(view, parseAmbiguousBars, mode, visualMode);
  }

  const contentFrom = analyzed.region.contentFrom;
  const contentTo = analyzed.region.contentTo;
  const trigFrom = Math.max(contentFrom, pos - docDeleteBefore);
  const trigTo = Math.min(contentTo, pos + docDeleteAfter);
  const removedLen = trigTo - trigFrom;

  const mathSource = state.doc.sliceString(contentFrom, contentTo);
  const relTrigFrom = trigFrom - contentFrom;
  const relTrigTo = trigTo - contentFrom;
  let targetCleanRelPos: number | null;
  if (visualMode) {
    const cleanSource = mathSource.slice(0, relTrigFrom) + mathSource.slice(relTrigTo);
    const cleanTree = buildMathTree(cleanSource, { parseAmbiguousBars });
    targetCleanRelPos = resolveVisualJumpTarget(
      cleanTree,
      relTrigFrom,
      collectCaretStops(cleanTree),
      undefined,
      mode
    );
  } else {
    targetCleanRelPos = resolvePureStructuralJumpWithTrigger(
      mathSource,
      relTrigFrom,
      relTrigTo,
      parseAmbiguousBars,
      mode
    ).targetCleanRelPos;
  }

  if (targetCleanRelPos !== null) {
    view.dispatch({
      changes: { from: trigFrom, to: trigTo, insert: "" },
      selection: { anchor: contentFrom + targetCleanRelPos },
      scrollIntoView: true,
      annotations: [isolateHistory.of("full")],
      userEvent: "struct-latex.jump",
    });
    return true;
  }

  const exitAction = isLeftJumpMode(mode)
    ? resolveMathBlockLeftExit(state, analyzed.region)
    : resolveMathBlockExit(state, analyzed.region);
  if (!exitAction) return false;

  const delSpec: ChangeSpec = { from: trigFrom, to: trigTo, insert: "" };
  const changes: ChangeSpec[] =
    exitAction.kind === "insert"
      ? exitAction.pos <= trigFrom
        ? [{ from: exitAction.pos, to: exitAction.pos, insert: exitAction.text }, delSpec]
        : [delSpec, { from: exitAction.pos, to: exitAction.pos, insert: exitAction.text }]
      : [delSpec];
  const finalAnchor =
    exitAction.anchor <= trigFrom ? exitAction.anchor : exitAction.anchor - removedLen;

  view.dispatch({
    changes,
    selection: { anchor: finalAnchor },
    scrollIntoView: true,
    annotations: [isolateHistory.of("full")],
    userEvent: "struct-latex.jump",
  });
  return true;
}

/**
 * Evaluates input-trigger jump rules at `pos` for incoming `text` and dispatches
 * the matched jump action. Shared by CM6 `inputHandler` and visual math input proxy.
 */
export function tryExecuteSmartJumpTrigger(
  view: EditorView,
  pos: number,
  text: string,
  options: SmartJumpOptions,
  visualMode = false
): boolean {
  const mode = options.mode ?? "rightSingle";
  const isEnabled = options.isEnabled ?? (() => true);
  if (!isEnabled()) return false;
  const compiled = options.getTriggerRules?.() ?? [];
  if (compiled.length === 0) return false;

  const { state } = view;
  if (state.readOnly || view.composing) return false;
  if (state.selection.ranges.length > 1) return false;
  if (text.length === 0 || text.length > 2) return false;
  if (isInCodeOrFrontmatter(state, pos)) return false;

  const parseAmbiguousBars = options.getParseAmbiguousBars?.() ?? true;
  const analyzed = getAnalyzedMathBlock(state, pos, { parseAmbiguousBars });
  if (!analyzed) return false;

  const ctx = buildRuleContext({
    key: text,
    before: state.doc.sliceString(analyzed.region.contentFrom, pos),
    after: state.doc.sliceString(pos, analyzed.region.contentTo),
    inMath: true,
    inBlockMath: analyzed.region.isBlock,
    inCode: false,
    tree: analyzed.tree,
    relPos: pos - analyzed.region.contentFrom,
  });

  const matches = evaluateTriggerRules(compiled, ctx, options.onJsError);
  for (const match of matches) {
    const docDeleteBefore = Math.max(0, match.action.replaceLength - text.length);
    const docDeleteAfter = Math.max(0, match.action.deleteAfter);
    if (
      tryDispatchTriggerJump(
        view,
        analyzed,
        pos,
        docDeleteBefore,
        docDeleteAfter,
        parseAmbiguousBars,
        mode,
        visualMode
      )
    ) {
      return true;
    }
  }
  return false;
}

export function createSmartJumpExtension(options: SmartJumpOptions = {}): Extension {
  const mode = options.mode ?? "rightSingle";
  const defaultKeybind = options.defaultKeybind ?? "Tab";
  const isEnabled = options.isEnabled ?? (() => true);
  const getBars = () => options.getParseAmbiguousBars?.() ?? true;

  const keybindExt = createKeybindHijackExtension({
    isEnabled,
    getKeybind: options.getKeybind ?? (() => defaultKeybind),
    defaultKeybind,
    isMac: options.isMac,
    run: (view) => executeSmartJump(view, getBars(), mode),
  });

  const inputTriggerExt = Prec.highest(
    EditorView.inputHandler.of((view, from, to, text) => {
      if (from !== to) return false;
      return tryExecuteSmartJumpTrigger(view, from, text, options);
    })
  );

  return [keybindExt, inputTriggerExt];
}
