import { Menu } from "obsidian";
import { t } from "../../i18n";
import { VisualActionCallbacks } from "./visualActionPill";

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
