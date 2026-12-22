/**
 * Headless CM6 editor harness for testing `src/editor/` integrations with real
 * `EditorState`, `@codemirror/commands` history/undo/redo, and the exact extension
 * stack registered in `src/main.ts` without Obsidian/DOM dependencies.
 */

import { history, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { language } from "@codemirror/language";
import {
  Compartment,
  EditorSelection,
  EditorState,
  Facet,
  TransactionSpec,
} from "@codemirror/state";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { createAutoParenSizeExtension } from "../../src/editor/autoDelim";
import { createSmartBackspaceExtension } from "../../src/editor/smartBackspace";
import {
  createSmartInputKeydownExtension,
  createSmartInputTextExtension,
  SmartInputProvider,
} from "../../src/editor/smartInput";
import { createSmartJumpExtension } from "../../src/editor/smartJump";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";
import { compileTriggerRules } from "../../src/input/triggerEngine";
import { TriggerRule } from "../../src/input/triggerTypes";
import { AutoSizeParensMode, InputRule, OutputDialect } from "../../src/input/types";
import { StructuralJumpMode } from "../../src/parser/types";
import { createFullHyperMdLanguage } from "./mockHyperMdLang";

export { createFullHyperMdLanguage } from "./mockHyperMdLang";

interface ViewPluginEntry {
  plugin: {
    domEventHandlers?: {
      keydown?: (event: KeyboardEvent, view: EditorView) => boolean | void;
    };
  };
}

function getViewPluginFacet(): Facet<unknown, readonly ViewPluginEntry[]> {
  const probe = EditorView.domEventHandlers({}) as unknown as {
    extension: Array<{ facet: Facet<unknown, readonly ViewPluginEntry[]> }>;
  };
  return probe.extension[0].facet;
}

const VIEW_PLUGIN_FACET = getViewPluginFacet();

export interface KeyEventOptions {
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  allowNativeFallback?: boolean;
}

export function createMockKeyEvent(key: string, opts: KeyEventOptions = {}): {
  event: KeyboardEvent;
  wasPrevented: () => boolean;
} {
  let prevented = false;
  const event = {
    key,
    code: opts.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key),
    ctrlKey: opts.ctrlKey ?? false,
    metaKey: opts.metaKey ?? false,
    altKey: opts.altKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    isComposing: opts.isComposing ?? false,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {},
  } as unknown as KeyboardEvent;
  return { event, wasPrevented: () => prevented };
}

export interface EditorHarnessOptions {
  doc: string;
  cursor?: number;
  selection?: EditorSelection;
  nested?: boolean;
  readOnly?: boolean;
  autoSizeParens?: AutoSizeParensMode;
  dialect?: OutputDialect;
  parseAmbiguousBars?: boolean;
  rules?: readonly InputRule[];
  jumpTriggers?: Partial<Record<StructuralJumpMode, readonly TriggerRule[]>>;
  deleteTriggers?: readonly TriggerRule[];
  isMac?: boolean;
}

export interface EditorHarness {
  readonly view: EditorView;
  readonly provider: SmartInputProvider;
  getState(): EditorState;
  getDoc(): string;
  getCursor(): number;
  setCursor(pos: number): void;
  setSelection(sel: EditorSelection): void;
  setComposing(composing: boolean): void;
  setReadOnly(readOnly: boolean): void;
  setAutoDelimMode(mode: AutoSizeParensMode): void;
  setDialect(dialect: OutputDialect): void;
  typeText(text: string): { handledByPlugin: boolean };
  pressKey(key: string, opts?: KeyEventOptions): { handledByPlugin: boolean; defaultPrevented: boolean };
  commitCompose(text: string): Promise<void>;
  undo(): boolean;
  redo(): boolean;
  undoDepth(): number;
  redoDepth(): number;
}

const JUMP_SPECS: ReadonlyArray<{ mode: StructuralJumpMode; keybind: string }> = [
  { mode: "rightSingle", keybind: "Tab" },
  { mode: "rightMulti", keybind: "Ctrl+Tab" },
  { mode: "leftSingle", keybind: "Shift+Tab" },
  { mode: "leftMulti", keybind: "Ctrl+Shift+Tab" },
];

export function createEditorHarness(opts: EditorHarnessOptions): EditorHarness {
  const compiled = compileRules(opts.rules ?? createDefaultRules("zh"));
  const compiledDeleteTriggers = compileTriggerRules(opts.deleteTriggers ?? []);
  const compiledJumpTriggers = new Map<StructuralJumpMode, ReturnType<typeof compileTriggerRules>>();
  for (const spec of JUMP_SPECS) {
    compiledJumpTriggers.set(spec.mode, compileTriggerRules(opts.jumpTriggers?.[spec.mode] ?? []));
  }

  let autoDelimMode: AutoSizeParensMode = opts.autoSizeParens ?? "both";
  let dialect: OutputDialect = opts.dialect ?? "latex";
  const parseAmbiguousBars = opts.parseAmbiguousBars ?? true;
  const readOnlyComp = new Compartment();

  const provider: SmartInputProvider = {
    isEnabled: () => true,
    getCompiledRules: () => compiled,
    getDialect: () => dialect,
    getParseAmbiguousBars: () => parseAmbiguousBars,
    isMac: opts.isMac ?? false,
  };

  let state = EditorState.create({
    doc: opts.doc,
    selection: opts.selection ?? EditorSelection.cursor(opts.cursor ?? 0),
    extensions: [
      history({ minDepth: 200, newGroupDelay: 500 }),
      EditorState.allowMultipleSelections.of(true),
      readOnlyComp.of(EditorState.readOnly.of(opts.readOnly ?? false)),
      language.of(createFullHyperMdLanguage(opts.nested ?? false)),
      createSmartInputKeydownExtension(provider),
      ...JUMP_SPECS.map((spec) =>
        createSmartJumpExtension({
          mode: spec.mode,
          defaultKeybind: spec.keybind,
          getKeybind: () => spec.keybind,
          getTriggerRules: () => compiledJumpTriggers.get(spec.mode) ?? [],
          getParseAmbiguousBars: () => parseAmbiguousBars,
          isMac: opts.isMac ?? false,
        })
      ),
      createSmartBackspaceExtension({
        getTriggerRules: () => compiledDeleteTriggers,
        getParseAmbiguousBars: () => parseAmbiguousBars,
        isMac: opts.isMac ?? false,
      }),
      createSmartInputTextExtension(provider),
      createAutoParenSizeExtension({
        getMode: () => autoDelimMode,
        getParseAmbiguousBars: () => parseAmbiguousBars,
      }),
    ],
  });

  let composing = false;
  let dispatchDepth = 0;

  const dispatch = (spec: TransactionSpec): void => {
    dispatchDepth++;
    if (dispatchDepth > 8) {
      dispatchDepth = 0;
      throw new Error("Re-entrant dispatch loop exceeded safety limit (8)");
    }
    try {
      const startState = state;
      const tr = startState.update(spec);
      state = tr.state;
      const update = {
        view,
        state,
        startState,
        transactions: [tr],
        changes: tr.changes,
        docChanged: tr.docChanged,
        selectionSet: Boolean(tr.selection),
      } as unknown as ViewUpdate;
      for (const listener of state.facet(EditorView.updateListener)) {
        listener(update);
      }
    } finally {
      dispatchDepth--;
    }
  };

  const view = {
    get state() {
      return state;
    },
    get composing() {
      return composing;
    },
    dispatch,
  } as unknown as EditorView;

  const target = {
    get state() {
      return state;
    },
    dispatch: (tr: TransactionSpec) => dispatch(tr),
  };

  return {
    view,
    provider,
    getState: () => state,
    getDoc: () => state.doc.toString(),
    getCursor: () => state.selection.main.head,
    setCursor(pos: number) {
      dispatch({ selection: EditorSelection.cursor(pos) });
    },
    setSelection(sel: EditorSelection) {
      dispatch({ selection: sel });
    },
    setComposing(next: boolean) {
      composing = next;
    },
    setReadOnly(ro: boolean) {
      dispatch({ effects: readOnlyComp.reconfigure(EditorState.readOnly.of(ro)) });
    },
    setAutoDelimMode(mode: AutoSizeParensMode) {
      autoDelimMode = mode;
    },
    setDialect(next: OutputDialect) {
      dialect = next;
    },
    typeText(text: string) {
      const sel = state.selection.main;
      const defaultInsert = () =>
        state.update({
          changes: { from: sel.from, to: sel.to, insert: text },
          selection: { anchor: sel.from + text.length },
          userEvent: "input.type",
        });
      for (const handler of state.facet(EditorView.inputHandler)) {
        if (handler(view, sel.from, sel.to, text, defaultInsert)) {
          return { handledByPlugin: true };
        }
      }
      if (!state.readOnly && !composing) {
        dispatch({
          changes: { from: sel.from, to: sel.to, insert: text },
          selection: { anchor: sel.from + text.length },
          userEvent: "input.type",
        });
      }
      return { handledByPlugin: false };
    },
    pressKey(key: string, keyOpts?: KeyEventOptions) {
      const { event, wasPrevented } = createMockKeyEvent(key, keyOpts);
      for (const entry of state.facet(VIEW_PLUGIN_FACET)) {
        const kd = entry.plugin.domEventHandlers?.keydown;
        if (kd && kd(event, view) === true) {
          return { handledByPlugin: true, defaultPrevented: wasPrevented() };
        }
      }
      const noMods = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      const allowNative = keyOpts?.allowNativeFallback ?? true;
      if (allowNative && key === "Backspace" && noMods && !state.readOnly && !composing && !event.isComposing) {
        const sel = state.selection.main;
        if (!sel.empty) {
          dispatch({
            changes: { from: sel.from, to: sel.to, insert: "" },
            selection: { anchor: sel.from },
            userEvent: "delete.backward",
          });
        } else if (sel.head > 0) {
          dispatch({
            changes: { from: sel.head - 1, to: sel.head, insert: "" },
            selection: { anchor: sel.head - 1 },
            userEvent: "delete.backward",
          });
        }
      }
      return { handledByPlugin: false, defaultPrevented: wasPrevented() };
    },
    async commitCompose(text: string) {
      if (state.readOnly) return;
      const sel = state.selection.main;
      dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
        userEvent: "input.type.compose",
      });
      await Promise.resolve();
      await Promise.resolve();
    },
    undo: () => undo(target),
    redo: () => redo(target),
    undoDepth: () => undoDepth(state),
    redoDepth: () => redoDepth(state),
  };
}
