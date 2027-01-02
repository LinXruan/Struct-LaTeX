import { EditorState, Extension, StateEffect, StateField, Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

const EDITOR_SELECTOR = ".cm-editor";
const TABLE_WIDGET_SELECTOR = ".cm-table-widget";
const TABLE_CELL_HOST_SELECTOR = ".table-cell-wrapper, .cm-table-widget";
const TABLE_CELL_EDITOR_SELECTOR = ".table-cell-wrapper .cm-editor";

export interface EditorDomContainerLike {
  contains(node: unknown): boolean;
  readonly isConnected?: boolean;
  readonly parentElement?: {
    closest?: (selector: string) => unknown;
  } | null;
  closest?: (selector: string) => unknown;
  querySelector?: (selector: string) => unknown;
  readonly ownerDocument?: {
    readonly activeElement?: unknown;
  } | null;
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
 * Returns the first descendant matching `selector` inside `container` that is directly owned
 * by `editorDom` (skipping matches inside nested child `.cm-editor` instances such as tables).
 */
export function findOwnedElementBySelector<T = HTMLElement>(
  container: { readonly querySelectorAll?: (selector: string) => ArrayLike<unknown> } | null | undefined,
  editorDom: EditorDomContainerLike | null | undefined,
  selector: string
): T | null {
  if (!container || !editorDom || typeof container.querySelectorAll !== "function") return null;
  const matches = container.querySelectorAll(selector);
  for (let i = 0; i < matches.length; i++) {
    const el = matches[i];
    if (el && isNodeOwnedByEditorDom(el, editorDom)) {
      return el as T;
    }
  }
  return null;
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
 * Computes the next table-cell flag without downgrading an already-identified table cell
 * editor (`true -> false`) when `editorDom` detaches before `ViewPlugin.destroy()`, while
 * still permitting detached initial `false -> true` promotion inside `.table-cell-wrapper`.
 */
export function resolveNextTableCellFlag(
  editorDom: EditorDomContainerLike | null | undefined,
  prev: boolean
): boolean {
  const isCell = isTableCellEditorDom(editorDom);
  if (!isCell && prev && editorDom?.isConnected === false) return true;
  return isCell;
}

export interface ObsidianEditorCmCarrier {
  readonly activeCM?: EditorView | null;
  readonly cm?: EditorView | null;
}

const viewByDom = new WeakMap<object, EditorView>();

function isConnectedEditorView(view: EditorView | null | undefined): view is EditorView {
  return Boolean(view && view.dom?.isConnected !== false);
}

function findEditorViewFromDom(el: unknown): EditorView | null {
  if (!el || typeof el !== "object") return null;
  const registered = viewByDom.get(el);
  if (registered) return registered;
  try {
    return EditorView.findFromDOM(el as HTMLElement);
  } catch {
    return null;
  }
}

/**
 * Resolves the active connected CodeMirror `EditorView` for an Obsidian `Editor` command
 * callback using public DOM + CM6 APIs first (`activeElement` ownership, `viewByDom` /
 * `EditorView.findFromDOM`, and live `.table-cell-wrapper .cm-editor`), falling back to
 * connected `editor.activeCM` and finally the outer `editor.cm`.
 */
export function resolveActiveEditorView(editor: unknown): EditorView | null {
  const carrier = editor as ObsidianEditorCmCarrier | null | undefined;
  if (!carrier) return null;

  const outer = isConnectedEditorView(carrier.cm) ? carrier.cm : null;
  if (outer) {
    const outerDom = outer.dom as EditorDomContainerLike;
    const active = outerDom.ownerDocument?.activeElement ?? null;
    if (active && outerDom.contains(active)) {
      if (isNodeOwnedByEditorDom(active, outerDom)) return outer;
      const activeEl = getClosestCapableElement(active);
      const nearestEditorEl = activeEl?.closest?.(EDITOR_SELECTOR) ?? null;
      const nestedView = findEditorViewFromDom(nearestEditorEl);
      if (isConnectedEditorView(nestedView)) return nestedView;
    }

    if (typeof outerDom.querySelector === "function") {
      const mountedCellEl = outerDom.querySelector(TABLE_CELL_EDITOR_SELECTOR);
      const mountedCellView = findEditorViewFromDom(mountedCellEl);
      if (isConnectedEditorView(mountedCellView)) return mountedCellView;
    }
  }

  if (isConnectedEditorView(carrier.activeCM)) return carrier.activeCM;
  return outer;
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
    const prev = Boolean(tr.startState.field(tableCellEditorField, false));
    const isCell = resolveNextTableCellFlag(view.dom, prev);
    if (isCell === prev) return tr;
    return [tr, { effects: setTableCellEditorEffect.of(isCell) }];
  });

  const watcherPlugin = ViewPlugin.fromClass(
    class {
      private syncScheduled = false;
      private destroyed = false;

      constructor(private readonly view: EditorView) {
        if (view.dom) viewByDom.set(view.dom, view);
        this.bindState(view.state);
      }

      update(update: ViewUpdate): void {
        this.bindState(update.state);
      }

      destroy(): void {
        this.destroyed = true;
        if (this.view.dom && viewByDom.get(this.view.dom) === this.view) {
          viewByDom.delete(this.view.dom);
        }
        boundViewByState.delete(this.view.state);
      }

      private bindState(state: EditorState): void {
        boundViewByState.set(state, this.view);
        const prev = Boolean(state.field(tableCellEditorField, false));
        const isCell = resolveNextTableCellFlag(this.view.dom, prev);
        if (isCell) {
          tableCellHintByState.set(state, true);
        }
        if (isCell !== prev) {
          this.scheduleSync();
        }
      }

      private scheduleSync(): void {
        if (this.destroyed || this.syncScheduled) return;
        this.syncScheduled = true;
        queueMicrotask(() => {
          this.syncScheduled = false;
          if (this.destroyed) return;
          const prev = Boolean(this.view.state.field(tableCellEditorField, false));
          const isCell = resolveNextTableCellFlag(this.view.dom, prev);
          if (isCell) {
            tableCellHintByState.set(this.view.state, true);
          }
          if (isCell === prev) return;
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
