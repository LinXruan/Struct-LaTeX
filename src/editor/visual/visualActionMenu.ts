import { EditorView } from "@codemirror/view";
import { Menu } from "obsidian";
import { t } from "../../i18n";
import { MathRegion } from "../mathRegion";
import { canCommitAsyncVisualPaste, readClipboardText } from "./proxyInputProtocol";
import { VisualActionCallbacks } from "./visualActionPill";
import { VisualEditSession } from "./visualEditSession";
import type { VisualWidgetRuntime } from "./visualMathWidget";

export interface VisualActionCallbackHost {
  isDestroyed: () => boolean;
  getRoot: () => HTMLElement;
  getView: () => EditorView;
  getRegion: () => MathRegion;
  getRuntime: () => VisualWidgetRuntime;
  createEditSession: () => VisualEditSession;
  isProxyActiveElement: () => boolean;
  focusProxy: () => boolean;
  hideTransientUi: () => void;
  requestActionPillRefresh: () => void;
  returnFocusToEditor: () => void;
}

/**
 * Builds the shared cut / copy / guarded-async-paste / select-all / show-source callbacks
 * used by both the desktop context menu and mobile floating action pill.
 */
export function createVisualActionCallbacks(
  host: VisualActionCallbackHost
): VisualActionCallbacks {
  return {
    onCut: () => {
      if (host.isDestroyed()) return;
      const curView = host.getView();
      const curRuntime = host.getRuntime();
      void host.createEditSession().copyOrCutSelectionAsync("cut", {
        isDestroyed: () => host.isDestroyed(),
        isViewDestroyed: () => curRuntime.isViewDestroyed(curView),
        onAfterDelete: () => {
          host.hideTransientUi();
          host.focusProxy();
        },
      });
    },
    onCopy: () => {
      if (host.isDestroyed()) return;
      void host.createEditSession().copyOrCutSelectionAsync("copy", {
        isDestroyed: () => host.isDestroyed(),
      });
      host.focusProxy();
    },
    onPaste: () => {
      if (host.isDestroyed()) return;
      const view = host.getView();
      const runtime = host.getRuntime();
      const expectedDoc = view.state.doc;
      const expectedSelection = view.state.selection;
      runtime.setWantsFocus(view, true);
      host.hideTransientUi();
      void readClipboardText().then((text) => {
        const curView = host.getView();
        const root = host.getRoot();
        const curRuntime = host.getRuntime();
        if (
          !canCommitAsyncVisualPaste({
            destroyed: host.isDestroyed(),
            rootConnected: root.isConnected,
            text,
            readOnly: curView.state.readOnly,
            doc: curView.state.doc,
            expectedDoc,
            selection: curView.state.selection,
            expectedSelection,
            viewDestroyed: curRuntime.isViewDestroyed(curView),
            visualActive: curRuntime.isVisualActive(curView),
            ownerDocument: root.ownerDocument,
            workspaceLeaf: curView.dom.closest?.(".workspace-leaf") ?? null,
            isInsideEditor: (el) => root.contains(el) || curView.dom.contains(el),
            proxyIsActiveElement: host.isProxyActiveElement(),
            wantsFocus: curRuntime.getWantsFocus(curView),
          })
        ) {
          return;
        }
        host.createEditSession().commitTextInput(text, true);
        host.focusProxy();
      });
    },
    onSelectAll: () => {
      if (host.isDestroyed()) return;
      host.requestActionPillRefresh();
      host.createEditSession().selectAll(() => host.returnFocusToEditor());
    },
    onShowSource: () => {
      if (host.isDestroyed()) return;
      host.hideTransientUi();
      host.getRuntime().enterSourceMode(host.getView(), host.getRegion());
    },
  };
}

/**
 * Displays Obsidian's native context menu for desktop right-click inside a visual math widget.
 */
export function showVisualContextMenu(
  event: MouseEvent,
  hasSelection: boolean,
  callbacks: VisualActionCallbacks
): void {
  const menu = new Menu();

  if (hasSelection) {
    menu.addItem((item) =>
      item
        .setTitle(t("visual.action.cut"))
        .setIcon("scissors")
        .onClick(() => callbacks.onCut())
    );
    menu.addItem((item) =>
      item
        .setTitle(t("visual.action.copy"))
        .setIcon("copy")
        .onClick(() => callbacks.onCopy())
    );
  }

  menu.addItem((item) =>
    item
      .setTitle(t("visual.action.paste"))
      .setIcon("clipboard-paste")
      .onClick(() => callbacks.onPaste())
  );

  menu.addItem((item) =>
    item
      .setTitle(t("visual.action.selectAll"))
      .setIcon("text-select")
      .onClick(() => callbacks.onSelectAll())
  );

  menu.addItem((item) =>
    item
      .setTitle(t("visual.action.source"))
      .setIcon("code-2")
      .onClick(() => callbacks.onShowSource())
  );

  menu.showAtMouseEvent(event);
}
