import { EditorState, Extension, StateEffect, StateField, Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

/**
 * Tri-state Vim modal classification:
 * - `"off"`: Obsidian Vim mode is disabled on this editor view.
 * - `"insert"`: Obsidian Vim mode is enabled and currently in genuine Insert mode.
 * - `"command"`: Obsidian Vim mode is enabled and currently in a non-insert modal state
 *   (Normal, Visual / Visual-Line / Visual-Block, Replace `R`, `<C-o>` temporary Normal, or dialog).
 */
export type VimModeState = "off" | "insert" | "command";

export const setVimModeEffect = StateEffect.define<VimModeState>();

export const vimModeField = StateField.define<VimModeState>({
  create() {
    return "off";
  },
  update(prev, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setVimModeEffect)) {
        return effect.value;
      }
    }
    return prev;
  },
});

export interface CmVimStateLike {
  insertMode?: boolean;
  visualMode?: boolean;
  mode?: string;
}

export interface VimPluginLike {
  handleKey?: (event: KeyboardEvent, view: EditorView) => boolean;
}

export interface CmAdapterStateLike {
  vim?: CmVimStateLike | null;
  overwrite?: boolean;
  vimPlugin?: VimPluginLike | null;
}

export interface CmAdapterLike {
  state?: CmAdapterStateLike | null;
  on?: (event: string, handler: () => void) => void;
  off?: (event: string, handler: () => void) => void;
}

export interface CodeMirrorVimGlobalLike {
  handleKey?: (cm: CmAdapterLike, key: string, origin?: string) => boolean;
  exitInsertMode?: (cm: CmAdapterLike) => void;
}

interface WindowWithCmAdapter {
  CodeMirrorAdapter?: {
    Vim?: CodeMirrorVimGlobalLike;
  };
}

export interface VimAwareViewLike {
  readonly state: EditorState;
  readonly dom?: {
    readonly isConnected?: boolean;
    readonly ownerDocument?: {
      readonly defaultView?: unknown;
    } | null;
  } | null;
  readonly scrollDOM?: {
    readonly classList?: {
      readonly contains?: (cls: string) => boolean;
    };
  } | null;
  readonly cm?: CmAdapterLike | null;
}

interface LiveViewBinding {
  view: EditorView;
  hasSeenLiveVim: boolean;
}

const bindingByState = new WeakMap<EditorState, LiveViewBinding>();
const bindingByView = new WeakMap<object, LiveViewBinding>();

/**
 * Reads the instantaneous `VimModeState` directly from `@replit/codemirror-vim`'s adapter
 * attached to `view` (`view.cm.state.vim`), mirroring Obsidian's own `cm-vimMode` predicate
 * `Boolean(vim.insertMode) && !Boolean(cmState.overwrite) && vim.mode !== "replace"`.
 */
export function readLiveVimMode(view: VimAwareViewLike | null | undefined): VimModeState {
  if (!view) return "off";
  const cmState = view.cm?.state;
  const vim = cmState?.vim;
  if (vim) {
    const isGenuineInsert =
      Boolean(vim.insertMode) && !cmState?.overwrite && vim.mode !== "replace";
    return isGenuineInsert ? "insert" : "command";
  }
  if (view.scrollDOM?.classList?.contains?.("cm-vimMode")) {
    return "command";
  }
  return "off";
}

export function getVimMode(state: EditorState): VimModeState {
  return state.field(vimModeField, false) ?? "off";
}

export function isVimCommandModeState(state: EditorState): boolean {
  return getVimMode(state) === "command";
}

/**
 * Resolves the effective `VimModeState` for `view`, preferring live CM6 Vim adapter state
 * when present while gracefully falling back to `vimModeField` in synthetic state-driven tests.
 */
export function resolveEffectiveVimMode(view: VimAwareViewLike): VimModeState {
  const live = readLiveVimMode(view);
  if (live !== "off") return live;
  const binding = bindingByView.get(view);
  if (binding?.hasSeenLiveVim) return "off";
  return getVimMode(view.state);
}

export function isVimCommandModeView(view: VimAwareViewLike): boolean {
  return resolveEffectiveVimMode(view) === "command";
}

/**
 * Returns true when `event` is a standard Vim Insert-mode exit key (`Escape`, `Ctrl+[`,
 * or unmodified `Ctrl+C`). Callers must handle non-empty selection copy/collapse beforehand.
 */
export function isVimInsertExitKeyEvent(event: KeyboardEvent): boolean {
  if (event.altKey || event.metaKey || event.shiftKey) return false;
  if (!event.ctrlKey && event.key === "Escape") return true;
  if (event.ctrlKey) {
    if (event.key === "[" || event.code === "BracketLeft" || event.key === "\x1b") return true;
    if (event.key.toLowerCase() === "c") return true;
  }
  return false;
}

/**
 * Bridges `Escape` / `Ctrl+[` / collapsed `Ctrl+C` pressed inside the visual math proxy
 * `<textarea>` back to Obsidian's `@replit/codemirror-vim` instance so focus returns cleanly
 * to `view.contentDOM`, Vim exits Insert mode into Normal mode, and the visual widget unmounts.
 */
export function tryExitVimInsertFromVisualProxy(
  event: KeyboardEvent,
  view: EditorView,
  returnFocus: () => void
): boolean {
  if (!isVimInsertExitKeyEvent(event)) return false;
  if (resolveEffectiveVimMode(view) !== "insert") return false;

  event.preventDefault();
  event.stopPropagation();
  returnFocus();

  const vimView: VimAwareViewLike = view;
  const cm = vimView.cm;
  const vimPlugin = cm?.state?.vimPlugin;
  let delegated = false;

  if (vimPlugin && typeof vimPlugin.handleKey === "function") {
    delegated = Boolean(vimPlugin.handleKey(event, view));
  }
  if (!delegated && cm) {
    const defaultView = vimView.dom?.ownerDocument?.defaultView as
      | WindowWithCmAdapter
      | null
      | undefined;
    const winVim = defaultView?.CodeMirrorAdapter?.Vim;
    if (typeof winVim?.handleKey === "function") {
      const vimKey = event.ctrlKey && event.key.toLowerCase() === "c" ? "<C-c>" : "<Esc>";
      winVim.handleKey(cm, vimKey, "user");
      delegated = true;
    } else if (typeof winVim?.exitInsertMode === "function") {
      winVim.exitInsertMode(cm);
      delegated = true;
    } else if (cm.state?.vim) {
      cm.state.vim.insertMode = false;
      cm.state.vim.mode = "normal";
    }
  }

  if (getVimMode(view.state) !== "command") {
    view.dispatch({
      effects: setVimModeEffect.of("command"),
      annotations: [Transaction.addToHistory.of(false)],
    });
  }
  return true;
}

/**
 * Synchronizes Obsidian's `@replit/codemirror-vim` modal state into `vimModeField`:
 * 1. `EditorState.transactionFilter` piggybacks `setVimModeEffect` onto in-flight CM6
 *    transactions (`i`, `a`, `o`, `v`, `R`, `<Esc>`, settings toggle) for zero-flicker updates.
 * 2. `ViewPlugin` subscribes to `cm.on("vim-mode-change")` and flushes a microtask for
 *    zero-transaction modal switches (such as `<C-o>` temporary Normal mode).
 */
export function createVimModeExtension(): Extension {
  const syncFilter = EditorState.transactionFilter.of((tr) => {
    if (tr.effects.some((e) => e.is(setVimModeEffect))) return tr;
    const binding = bindingByState.get(tr.startState);
    if (!binding) return tr;
    const live = readLiveVimMode(binding.view);
    if (live !== "off") {
      binding.hasSeenLiveVim = true;
    } else if (!binding.hasSeenLiveVim) {
      return tr;
    }
    const prev = getVimMode(tr.startState);
    if (live === prev) {
      if (live === "off") binding.hasSeenLiveVim = false;
      return tr;
    }
    if (live === "off") binding.hasSeenLiveVim = false;
    return [tr, { effects: setVimModeEffect.of(live) }];
  });

  const watcherPlugin = ViewPlugin.fromClass(
    class {
      private readonly binding: LiveViewBinding;
      private boundCm: CmAdapterLike | null = null;
      private readonly onModeChange: () => void;
      private syncScheduled = false;
      private destroyed = false;

      constructor(private readonly view: EditorView) {
        const initialLive = readLiveVimMode(view);
        this.binding = { view, hasSeenLiveVim: initialLive !== "off" };
        bindingByView.set(view, this.binding);
        bindingByState.set(view.state, this.binding);
        this.onModeChange = () => this.scheduleSync();
        this.rebindCmIfNeeded();
        // Always probe once after EditorView finishes constructing all ViewPlugins so late-mounted
        // `@replit/codemirror-vim` instances are bound even before the first transaction (e.g. a
        // newly opened note starting with math at offset 0). No-op for non-Vim views.
        this.scheduleSync();
      }

      update(update: ViewUpdate): void {
        bindingByState.set(update.state, this.binding);
        this.rebindCmIfNeeded();
        const live = readLiveVimMode(update.view);
        if (live !== "off") this.binding.hasSeenLiveVim = true;
        const reconfigured = update.transactions.some((tr) => tr.reconfigured);
        if (
          reconfigured ||
          ((live !== "off" || this.binding.hasSeenLiveVim) && live !== getVimMode(update.state))
        ) {
          this.scheduleSync();
        }
      }

      destroy(): void {
        this.destroyed = true;
        this.unbindCm();
        bindingByView.delete(this.view);
        bindingByState.delete(this.view.state);
      }

      private rebindCmIfNeeded(): void {
        const vimView: VimAwareViewLike = this.view;
        const nextCm = vimView.cm ?? null;
        if (nextCm === this.boundCm) return;
        this.unbindCm();
        if (nextCm && typeof nextCm.on === "function") {
          nextCm.on("vim-mode-change", this.onModeChange);
          this.boundCm = nextCm;
        }
      }

      private unbindCm(): void {
        if (this.boundCm && typeof this.boundCm.off === "function") {
          this.boundCm.off("vim-mode-change", this.onModeChange);
        }
        this.boundCm = null;
      }

      private scheduleSync(): void {
        if (this.destroyed || this.syncScheduled) return;
        this.syncScheduled = true;
        queueMicrotask(() => {
          this.syncScheduled = false;
          if (this.destroyed || this.view.dom?.isConnected === false) return;
          this.rebindCmIfNeeded();
          const live = readLiveVimMode(this.view);
          if (live !== "off") {
            this.binding.hasSeenLiveVim = true;
          } else if (!this.binding.hasSeenLiveVim) {
            return;
          }
          if (live === getVimMode(this.view.state)) {
            if (live === "off") this.binding.hasSeenLiveVim = false;
            return;
          }
          if (live === "off") this.binding.hasSeenLiveVim = false;
          this.view.dispatch({
            effects: setVimModeEffect.of(live),
            annotations: [Transaction.addToHistory.of(false)],
          });
        });
      }
    }
  );

  return [vimModeField, syncFilter, watcherPlugin];
}
