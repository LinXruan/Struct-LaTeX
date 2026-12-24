import { EditorView, WidgetType } from "@codemirror/view";
import { CaretStop } from "../../visual/caretModel";
import { MathRegion } from "../mathRegion";
import { VisualBridgeConfig } from "./visualEditSession";
import { VisualWidgetSession } from "./visualWidgetSession";

export interface PendingClickCoords {
  clientX: number;
  clientY: number;
  at: number;
  regionBlockFrom?: number;
  pointerDown?: boolean;
  dragClientX?: number;
  dragClientY?: number;
}

export interface VisualWidgetSelection {
  anchor: number;
  head: number;
  from: number;
  to: number;
}

export interface VisualActiveSessionHandle {
  focusProxy(): boolean;
  isProxyComposing(): boolean;
}

export interface VisualWidgetRuntime {
  bridgeConfig: VisualBridgeConfig;
  registerSession: (view: EditorView, session: VisualActiveSessionHandle) => void;
  unregisterSession: (view: EditorView, session: VisualActiveSessionHandle) => void;
  scheduleViewFocusSync: (view: EditorView) => void;
  focusContentDom: (view: EditorView) => void;
  getPendingClick: (view: EditorView) => PendingClickCoords | null;
  clearPendingClick: (view: EditorView) => void;
  setWantsFocus: (view: EditorView, wants: boolean) => void;
  getWantsFocus: (view: EditorView) => boolean;
  enterSourceMode: (view: EditorView, region: MathRegion, anchorPos?: number) => void;
  isVisualActive: (view: EditorView) => boolean;
  isViewDestroyed: (view: EditorView) => boolean;
  onProxyFocusChanged?: (focused: boolean, ownerDoc?: Document) => void;
}

export interface VisualMathWidgetData {
  region: MathRegion;
  source: string;
  annotatedTex: string;
  stops: readonly CaretStop[];
  caretStopIdx: number;
  selection: VisualWidgetSelection | null;
  isBlockWidget: boolean;
  runtime: VisualWidgetRuntime;
}

const widgetSessions = new WeakMap<HTMLElement, VisualWidgetSession>();

function selectionsEqual(
  a: VisualWidgetSelection | null,
  b: VisualWidgetSelection | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.anchor === b.anchor && a.head === b.head && a.from === b.from && a.to === b.to;
}

/**
 * CodeMirror 6 `WidgetType` adapter for active hidden-source WYSIWYG math editing.
 * Delegates all live DOM lifecycle and interaction state to `VisualWidgetSession`.
 */
export class VisualMathWidget extends WidgetType {
  constructor(readonly data: VisualMathWidgetData) {
    super();
  }

  eq(other: VisualMathWidget): boolean {
    return (
      this.data.isBlockWidget === other.data.isBlockWidget &&
      this.data.region.isBlock === other.data.region.isBlock &&
      this.data.source === other.data.source &&
      this.data.annotatedTex === other.data.annotatedTex &&
      this.data.caretStopIdx === other.data.caretStopIdx &&
      this.data.region.contentFrom === other.data.region.contentFrom &&
      this.data.region.contentTo === other.data.region.contentTo &&
      selectionsEqual(this.data.selection, other.data.selection)
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const session = new VisualWidgetSession(this.data, view);
    widgetSessions.set(session.root, session);
    return session.root;
  }

  updateDOM(dom: HTMLElement, view: EditorView, from: VisualMathWidget): boolean {
    const session = widgetSessions.get(dom);
    if (!session || !session.canReuseFor(this.data, from.data.region.blockFrom)) {
      return false;
    }
    session.update(this.data, view);
    return true;
  }

  destroy(dom: HTMLElement): void {
    const session = widgetSessions.get(dom);
    if (!session) return;
    session.destroy();
    widgetSessions.delete(dom);
  }

  ignoreEvent(): boolean {
    return true;
  }
}
