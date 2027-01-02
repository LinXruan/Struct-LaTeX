import { EditorView } from "@codemirror/view";
import { isTableCellEditorDom } from "./editorHostContext";

const TABLE_WIDGET_SELECTOR = ".cm-table-widget";
const SCROLLER_CLASS = "cm-scroller";

export interface TableHostScrollObserverOptions {
  readonly includeOwnScroller: boolean;
  readonly includeHostScroller: boolean;
}

export interface HostScrollObserver {
  sync(): void;
  destroy(): void;
}

/**
 * Resolves the enclosing `.cm-table-widget` element for a nested Live Preview table cell
 * editor, or `null` when top-level or still detached from the table widget.
 */
export function resolveTableWidgetElement(
  editorDom: Pick<HTMLElement, "closest"> | null | undefined
): HTMLElement | null {
  if (!editorDom || typeof editorDom.closest !== "function") return null;
  const el = editorDom.closest(TABLE_WIDGET_SELECTOR);
  return el ? (el as HTMLElement) : null;
}

/**
 * Resolves the scrollable host container for a CM6 `EditorView`:
 * - Top-level editors and non-table nested editors (e.g. `.markdown-embed`) keep their own `scrollDOM`.
 * - Live Preview table cell editors promote to the nearest ancestor `.cm-scroller`
 *   (preventing vertical clipping inside single-line `overflow-y: hidden` cells while
 *   still honoring an embedded note's scroller rather than jumping past it).
 */
export function resolveHostScrollContainer(
  view: Pick<EditorView, "dom" | "scrollDOM">
): HTMLElement | null {
  const own = view.scrollDOM ?? null;
  if (!own || !isTableCellEditorDom(view.dom)) return own;
  let cur: HTMLElement | null = view.dom.parentElement;
  while (cur) {
    if (cur.classList?.contains(SCROLLER_CLASS)) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return own;
}

/**
 * Resolves the tooltip portal mount parent for a nested Live Preview table cell editor.
 * Mounting cell tooltips on `ownerDocument.body` prevents clipping inside `.table-cell-wrapper`
 * / `<td>` / `.cm-table-widget` overflow or transformed hosts while keeping top-level editors
 * on CM6's default parent.
 */
export function resolveTableTooltipPortalParent(
  editorDom:
    | {
        readonly ownerDocument?: { readonly body?: HTMLElement | null } | null;
        closest?: (s: string) => unknown;
      }
    | null
    | undefined
): HTMLElement | null {
  if (!isTableCellEditorDom(editorDom as Parameters<typeof isTableCellEditorDom>[0])) return null;
  return editorDom?.ownerDocument?.body ?? null;
}

function isScrollEventRelevantToEditor(
  target: EventTarget | null,
  tableWidget: HTMLElement,
  editorDom: HTMLElement
): boolean {
  if (!target || target === tableWidget) return true;
  const candidate = target as { contains?: (node: unknown) => boolean };
  return typeof candidate.contains === "function" && candidate.contains(editorDom);
}

/**
 * Observes horizontal and/or outer host scroll containers relevant to a nested Live Preview
 * table cell editor, self-healing via microtask and idempotent `sync()` calls when constructed
 * while detached. No-op for top-level and non-table editors.
 */
export function createTableHostScrollObserver(
  view: Pick<EditorView, "dom" | "scrollDOM">,
  onScroll: () => void,
  options: TableHostScrollObserverOptions
): HostScrollObserver {
  let destroyed = false;
  let microtaskScheduled = false;
  let boundOwn: HTMLElement | null = null;
  let boundTable: HTMLElement | null = null;
  let boundHost: HTMLElement | null = null;

  const onOwnOrHostScroll = (): void => {
    if (!destroyed) onScroll();
  };

  const onTableCaptureScroll = (event: Event): void => {
    if (destroyed || !boundTable) return;
    if (isScrollEventRelevantToEditor(event.target, boundTable, view.dom)) {
      onScroll();
    }
  };

  const unbindAll = (): void => {
    if (boundOwn) {
      boundOwn.removeEventListener("scroll", onOwnOrHostScroll);
      boundOwn = null;
    }
    if (boundTable) {
      boundTable.removeEventListener("scroll", onTableCaptureScroll, true);
      boundTable = null;
    }
    if (boundHost) {
      boundHost.removeEventListener("scroll", onOwnOrHostScroll);
      boundHost = null;
    }
  };

  const sync = (): void => {
    if (destroyed) return;
    if (!isTableCellEditorDom(view.dom)) {
      if (view.dom?.isConnected !== false) {
        unbindAll();
      }
      return;
    }

    const nextOwn = options.includeOwnScroller ? (view.scrollDOM ?? null) : null;
    if (boundOwn !== nextOwn) {
      boundOwn?.removeEventListener("scroll", onOwnOrHostScroll);
      boundOwn = nextOwn;
      boundOwn?.addEventListener("scroll", onOwnOrHostScroll, { passive: true });
    }

    const nextTable = resolveTableWidgetElement(view.dom);
    if (boundTable !== nextTable) {
      boundTable?.removeEventListener("scroll", onTableCaptureScroll, true);
      boundTable = nextTable;
      boundTable?.addEventListener("scroll", onTableCaptureScroll, { capture: true, passive: true });
    }

    const resolvedHost = options.includeHostScroller ? resolveHostScrollContainer(view) : null;
    const nextHost = resolvedHost && resolvedHost !== view.scrollDOM ? resolvedHost : null;
    if (boundHost !== nextHost) {
      boundHost?.removeEventListener("scroll", onOwnOrHostScroll);
      boundHost = nextHost;
      boundHost?.addEventListener("scroll", onOwnOrHostScroll, { passive: true });
    }

    if (!boundTable && !microtaskScheduled) {
      microtaskScheduled = true;
      queueMicrotask(() => {
        microtaskScheduled = false;
        if (!destroyed) sync();
      });
    }
  };

  sync();

  return {
    sync,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      unbindAll();
    },
  };
}
