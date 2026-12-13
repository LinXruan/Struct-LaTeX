export const VISUAL_PROXY_CLASS = "sl-visual-proxy";

export interface FocusContainerLike {
  ownerDocument?: {
    hasFocus?: () => boolean;
    activeElement?: unknown;
  } | null;
  contains: (node: unknown) => boolean;
}

export interface ObsidianEditorLike {
  hasFocus?: () => boolean;
  cm?: { dom?: FocusContainerLike } | null;
  containerEl?: FocusContainerLike | null;
  editorComponent?: {
    activeCM?: { dom?: FocusContainerLike } | null;
  } | null;
}

interface EditorHasFocusProto {
  hasFocus?: (this: ObsidianEditorLike) => boolean;
}

/**
 * Returns true when the active element inside a focused document is this plugin's
 * visual math proxy textarea residing within `containerEl`.
 */
export function isVisualProxyFocusedInEditor(
  containerEl: FocusContainerLike | null | undefined
): boolean {
  if (!containerEl) return false;
  const doc = containerEl.ownerDocument;
  if (!doc || (typeof doc.hasFocus === "function" && !doc.hasFocus())) return false;
  const active = doc.activeElement as
    | { classList?: { contains?: (cls: string) => boolean } }
    | null
    | undefined;
  if (!active || typeof active.classList?.contains !== "function") return false;
  return active.classList.contains(VISUAL_PROXY_CLASS) && containerEl.contains(active);
}

/**
 * Wraps Obsidian's CM6 `Editor.prototype.hasFocus` so focusing `.sl-visual-proxy`
 * inside a `VisualMathWidget` still reports the editor as focused (preserving
 * Obsidian's mobile toolbar, keyboard scroll-into-view, and keyboard toggle).
 * Never patches CodeMirror's own `EditorView.prototype.hasFocus`.
 */
export class VisualEditorFocusBridge {
  private patchedProto: EditorHasFocusProto | null = null;
  private originalHasFocus: ((this: ObsidianEditorLike) => boolean) | null = null;
  private wrappedHasFocus: ((this: ObsidianEditorLike) => boolean) | null = null;
  private active = true;

  attachToEditor(editor: unknown): boolean {
    if (!this.active || !editor || typeof editor !== "object") return false;
    const proto = Object.getPrototypeOf(editor) as EditorHasFocusProto | null;
    if (!proto || proto === Object.prototype || typeof proto.hasFocus !== "function") {
      return false;
    }
    if (this.patchedProto === proto) return true;
    if (this.patchedProto !== null) return false;

    const orig = proto.hasFocus;
    const isBridgeActive = (): boolean => this.active;
    const wrapped = function (this: ObsidianEditorLike): boolean {
      if (orig.call(this)) return true;
      if (!isBridgeActive()) return false;
      const container = this.editorComponent?.activeCM?.dom ?? this.cm?.dom ?? this.containerEl;
      return isVisualProxyFocusedInEditor(container);
    };

    proto.hasFocus = wrapped;
    this.patchedProto = proto;
    this.originalHasFocus = orig;
    this.wrappedHasFocus = wrapped;
    return true;
  }

  uninstall(): void {
    this.active = false;
    if (
      this.patchedProto &&
      this.originalHasFocus &&
      this.patchedProto.hasFocus === this.wrappedHasFocus
    ) {
      this.patchedProto.hasFocus = this.originalHasFocus;
    }
    this.patchedProto = null;
    this.originalHasFocus = null;
    this.wrappedHasFocus = null;
  }
}
