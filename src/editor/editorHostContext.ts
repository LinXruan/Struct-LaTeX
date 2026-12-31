import { EditorState, Extension, StateEffect, StateField, Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

const EDITOR_SELECTOR = ".cm-editor";
const TABLE_WIDGET_SELECTOR = ".cm-table-widget";
const TABLE_CELL_HOST_SELECTOR = ".table-cell-wrapper, .cm-table-widget";
const SCROLLER_CLASS = "cm-scroller";

export interface EditorDomContainerLike {
  contains(node: unknown): boolean;
  readonly isConnected?: boolean;
  readonly parentElement?: {
    closest?: (selector: string) => unknown;
  } | null;
  closest?: (selector: string) => unknown;
}

interface ClosestCapableNodeLike {
  readonly parentElement?: {
    closest?: (selector: string) => unknown;
  } | null;
  closest?: (selector: string) => unknown;
}

function getClosestCapableElement(
  node: unknown
): { closest?: (selector: string) => unknown } | null {
  if (!node || typeof node !== "object") return null;
  const candidate = node as ClosestCapableNodeLike;
  if (typeof candidate.closest === "function") return candidate;
  if (candidate.parentElement && typeof candidate.parentElement.closest === "function") {
    return candidate.parentElement;
  }
  return null;
}

/**
 * Returns true when `node` lies inside a nested `.cm-editor` distinct from `editorDom`
 * (such as an Obsidian Live Preview table cell `EditorView` inside an outer Markdown view).
 */
export function isNodeInNestedEditor(
  node: unknown,
  editorDom: EditorDomContainerLike | null | undefined
): boolean {
  if (!node || !editorDom) return false;
  const el = getClosestCapableElement(node);
  if (!el || typeof el.closest !== "function") return false;
  const nearestEditor = el.closest(EDITOR_SELECTOR);
  return Boolean(nearestEditor && nearestEditor !== editorDom);
}

/**
 * Returns true when `node` lies inside `editorDom` AND is not owned by a nested child
 * `.cm-editor` descendant.
 */
export function isNodeOwnedByEditorDom(
  node: unknown,
  editorDom: EditorDomContainerLike | null | undefined
): boolean {
  if (!node || !editorDom) return false;
  if (!editorDom.contains(node)) return false;
  return !isNodeInNestedEditor(node, editorDom);
}

/**
 * Returns true when `editorDom` is nested inside an outer `.cm-editor` ancestor.
 */
export function isNestedEditorDom(
  editorDom: EditorDomContainerLike | null | undefined
): boolean {
  const parent = editorDom?.parentElement;
  if (!parent || typeof parent.closest !== "function") return false;
  return Boolean(parent.closest(EDITOR_SELECTOR));
}

/**
 * Returns true when `target` resides inside a `.cm-table-widget` that is NOT the same
 * table widget hosting `editorDom` (so an outer Markdown editor ignores clicks inside
 * embedded tables while a nested table-cell editor still handles clicks in its own cell).
 */
export function isTargetInChildTableWidget(
  target: unknown,
  editorDom: EditorDomContainerLike | null | undefined
): boolean {
  const targetEl = getClosestCapableElement(target);
  if (!targetEl || typeof targetEl.closest !== "function") return false;
  const targetTable = targetEl.closest(TABLE_WIDGET_SELECTOR);
  if (!targetTable) return false;
  const editorTable =
    typeof editorDom?.closest === "function" ? editorDom.closest(TABLE_WIDGET_SELECTOR) : null;
  return targetTable !== editorTable;
}

/**
 * Returns true when `editorDom` is mounted inside an Obsidian Live Preview Markdown table
 * cell editor (matching `.table-cell-wrapper` during initial detached `HM` construction as
 * well as `.cm-table-widget` once attached to the document).
 */
export function isTableCellEditorDom(
  editorDom: EditorDomContainerLike | null | undefined
): boolean {
  if (!editorDom || typeof editorDom.closest !== "function") return false;
  return Boolean(editorDom.closest(TABLE_CELL_HOST_SELECTOR));
}

/**
 * Resolves the scroll container that hosts visual selection teardrop handles.
 * Top-level editors keep their own `view.scrollDOM`; nested editors (such as single-line
 * `overflow-y: hidden` table cells) promote handles to the outermost ancestor `.cm-scroller`
 * (mirroring Obsidian's `HM.scrollEl`) so handles are never vertically clipped.
 */
export function resolveVisualHandleScrollContainer(
  view: Pick<EditorView, "dom" | "scrollDOM">
): HTMLElement | null {
  const own = view.scrollDOM ?? null;
  if (!own || !isNestedEditorDom(view.dom)) return own;
  let cur: HTMLElement | null = view.dom.parentElement;
  let outerScroller: HTMLElement | null = null;
  while (cur) {
    if (cur.classList?.contains(SCROLLER_CLASS)) {
      outerScroller = cur;
    }
    cur = cur.parentElement;
  }
  return outerScroller ?? own;
}

export interface ObsidianEditorCmCarrier {
  readonly activeCM?: EditorView | null;
  readonly cm?: EditorView | null;
}

/**
 * Resolves the active CodeMirror `EditorView` for an Obsidian `Editor` command callback,
 * preferring `editor.activeCM` (the focused Live Preview table cell editor) and falling
 * back to the outer `editor.cm`.
 */
export function resolveActiveEditorView(editor: unknown): EditorView | null {
  const carrier = editor as ObsidianEditorCmCarrier | null | undefined;
  return carrier?.activeCM ?? carrier?.cm ?? null;
}

export const setTableCellEditorEffect = StateEffect.define<boolean>();

export const tableCellEditorField = StateField.define<boolean>({
  create: () => false,
  update(prev, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setTableCellEditorEffect)) {
        return effect.value;
      }
    }
    return prev;
  },
});

const boundViewByState = new WeakMap<EditorState, EditorView>();
const tableCellHintByState = new WeakMap<EditorState, boolean>();

/**
 * Returns true when `state` belongs to an Obsidian Live Preview table cell `EditorView`.
 */
export function isTableCellEditorState(state: EditorState): boolean {
  if (state.field(tableCellEditorField, false)) return true;
  if (tableCellHintByState.get(state)) return true;
  const boundView = boundViewByState.get(state);
  if (boundView && isTableCellEditorDom(boundView.dom)) {
    tableCellHintByState.set(state, true);
    return true;
  }
  return false;
}

/**
 * Synchronizes host-container metadata (currently whether an `EditorView` is an Obsidian
 * Live Preview table cell editor) into `tableCellEditorField` so pure `EditorState` queries
 * like `isPosInMarkdownTable` recognize nested cell editors whose `state.doc` lacks pipes.
 */
export function createEditorHostContextExtension(): Extension {
  const syncFilter = EditorState.transactionFilter.of((tr) => {
    if (tr.effects.some((e) => e.is(setTableCellEditorEffect))) return tr;
    const view = boundViewByState.get(tr.startState);
    if (!view) return tr;
    const isCell = isTableCellEditorDom(view.dom);
    const prev = Boolean(tr.startState.field(tableCellEditorField, false));
    if (isCell === prev) return tr;
    return [tr, { effects: setTableCellEditorEffect.of(isCell) }];
  });

  const watcherPlugin = ViewPlugin.fromClass(
    class {
      private syncScheduled = false;
      private destroyed = false;

      constructor(private readonly view: EditorView) {
        this.bindState(view.state);
      }

      update(update: ViewUpdate): void {
        this.bindState(update.state);
      }

      destroy(): void {
        this.destroyed = true;
        boundViewByState.delete(this.view.state);
      }

      private bindState(state: EditorState): void {
        boundViewByState.set(state, this.view);
        const isCell = isTableCellEditorDom(this.view.dom);
        if (isCell) {
          tableCellHintByState.set(state, true);
        }
        if (isCell !== Boolean(state.field(tableCellEditorField, false))) {
          this.scheduleSync();
        }
      }

      private scheduleSync(): void {
        if (this.destroyed || this.syncScheduled) return;
        this.syncScheduled = true;
        queueMicrotask(() => {
          this.syncScheduled = false;
          if (this.destroyed) return;
          const isCell = isTableCellEditorDom(this.view.dom);
          if (isCell) {
            tableCellHintByState.set(this.view.state, true);
          }
          if (isCell === Boolean(this.view.state.field(tableCellEditorField, false))) return;
          this.view.dispatch({
            effects: setTableCellEditorEffect.of(isCell),
            annotations: [Transaction.addToHistory.of(false)],
          });
        });
      }
    }
  );

  return [tableCellEditorField, syncFilter, watcherPlugin];
}
