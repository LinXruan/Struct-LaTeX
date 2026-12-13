import { Menu } from "obsidian";
import { t } from "../../i18n";
import { ActionPillAnchor, computeActionPillPosition } from "./selectionGeometry";

export interface VisualActionCallbacks {
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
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

  menu.addSeparator();

  menu.addItem((item) =>
    item
      .setTitle(t("visual.action.selectAll"))
      .setIcon("text-select")
      .onClick(() => callbacks.onSelectAll())
  );

  menu.showAtMouseEvent(event);
}

/**
 * Lightweight floating action pill for mobile visual math editing (`Cut | Copy | Paste | Select all`
 * when selected; `Paste | Select all` when collapsed). Mounted on `document.body` so it is never
 * clipped by narrow inline boxes or `overflow-x: auto` display equations, and preserves focus on
 * `.sl-visual-proxy` so the mobile keyboard and toolbar never bounce.
 */
export class VisualActionPill {
  private pillEl: HTMLElement | null = null;
  private cutBtn: HTMLButtonElement | null = null;
  private copyBtn: HTMLButtonElement | null = null;
  private pasteBtn: HTMLButtonElement | null = null;
  private selectAllBtn: HTMLButtonElement | null = null;
  private visible = false;
  private hasSelection = false;
  private readonly onGlobalDismiss: (ev: Event) => void;
  private readonly onViewportChange: () => void;

  constructor(
    private readonly doc: Document,
    private readonly ownerRoot: HTMLElement,
    private readonly callbacks: VisualActionCallbacks
  ) {
    this.onGlobalDismiss = (ev: Event) => {
      if (!this.visible) return;
      const target = ev.target as Node | null;
      if (target && (this.pillEl?.contains(target) || this.ownerRoot.contains(target))) {
        return;
      }
      this.hide();
    };
    this.onViewportChange = () => {
      if (this.visible) this.hide();
    };
  }

  isVisible(): boolean {
    return this.visible;
  }

  show(anchor: ActionPillAnchor, hasSelection: boolean): void {
    this.ensureDom();
    if (!this.pillEl || !this.cutBtn || !this.copyBtn || !this.pasteBtn || !this.selectAllBtn) {
      return;
    }

    this.hasSelection = hasSelection;
    this.cutBtn.textContent = t("visual.action.cut");
    this.copyBtn.textContent = t("visual.action.copy");
    this.pasteBtn.textContent = t("visual.action.paste");
    this.selectAllBtn.textContent = t("visual.action.selectAll");

    this.cutBtn.classList.toggle("is-hidden", !hasSelection);
    this.copyBtn.classList.toggle("is-hidden", !hasSelection);

    if (!this.pillEl.isConnected) {
      this.doc.body.appendChild(this.pillEl);
    }

    this.pillEl.classList.add("is-visible");
    this.reposition(anchor);

    if (!this.visible) {
      this.visible = true;
      const win = this.doc.defaultView ?? window;
      this.doc.addEventListener("pointerdown", this.onGlobalDismiss, true);
      this.doc.addEventListener("touchstart", this.onGlobalDismiss, true);
      win.addEventListener("scroll", this.onViewportChange, true);
      win.addEventListener("resize", this.onViewportChange);
    }
  }

  reposition(anchor: ActionPillAnchor, hasSelection?: boolean): void {
    if (!this.pillEl || !this.pillEl.isConnected) return;
    if (hasSelection !== undefined && hasSelection !== this.hasSelection) {
      this.hasSelection = hasSelection;
      this.cutBtn?.classList.toggle("is-hidden", !hasSelection);
      this.copyBtn?.classList.toggle("is-hidden", !hasSelection);
    }
    const win = this.doc.defaultView ?? window;
    const rect = this.pillEl.getBoundingClientRect();
    const pos = computeActionPillPosition(
      anchor,
      rect.width || 160,
      rect.height || 38,
      win.innerWidth || 390,
      win.innerHeight || 844
    );
    this.pillEl.style.transform = `translate3d(${Math.round(pos.left)}px, ${Math.round(pos.top)}px, 0)`;
    this.pillEl.setAttribute("data-placement", pos.placement);
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.pillEl?.classList.remove("is-visible");
    const win = this.doc.defaultView ?? window;
    this.doc.removeEventListener("pointerdown", this.onGlobalDismiss, true);
    this.doc.removeEventListener("touchstart", this.onGlobalDismiss, true);
    win.removeEventListener("scroll", this.onViewportChange, true);
    win.removeEventListener("resize", this.onViewportChange);
  }

  destroy(): void {
    this.hide();
    this.pillEl?.remove();
    this.pillEl = null;
    this.cutBtn = null;
    this.copyBtn = null;
    this.pasteBtn = null;
    this.selectAllBtn = null;
  }

  private ensureDom(): void {
    if (this.pillEl) return;
    const pill = this.doc.createElement("div");
    pill.className = "sl-visual-action-pill";
    pill.setAttribute("role", "toolbar");
    pill.setAttribute("aria-label", "Math selection actions");

    // Preserve focus on `.sl-visual-proxy` so mobile keyboard & toolbar stay open
    const keepFocus = (ev: Event): void => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    pill.addEventListener("mousedown", keepFocus);
    pill.addEventListener("touchstart", keepFocus, { passive: false });

    let lastTouchTriggerAt = 0;
    const makeBtn = (onTrigger: () => void): HTMLButtonElement => {
      const btn = this.doc.createElement("button");
      btn.type = "button";
      btn.className = "sl-visual-action-btn";
      btn.addEventListener("touchend", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const touch = ev.changedTouches?.[0];
        if (touch) {
          const r = btn.getBoundingClientRect();
          if (
            touch.clientX < r.left - 8 ||
            touch.clientX > r.right + 8 ||
            touch.clientY < r.top - 8 ||
            touch.clientY > r.bottom + 8
          ) {
            return;
          }
        }
        lastTouchTriggerAt = Date.now();
        onTrigger();
      });
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (Date.now() - lastTouchTriggerAt < 400) return;
        onTrigger();
      });
      return btn;
    };

    this.cutBtn = makeBtn(() => {
      this.hide();
      this.callbacks.onCut();
    });
    this.copyBtn = makeBtn(() => {
      this.hide();
      this.callbacks.onCopy();
    });
    this.pasteBtn = makeBtn(() => {
      this.hide();
      this.callbacks.onPaste();
    });
    this.selectAllBtn = makeBtn(() => {
      this.callbacks.onSelectAll();
    });

    pill.appendChild(this.cutBtn);
    pill.appendChild(this.copyBtn);
    pill.appendChild(this.pasteBtn);
    pill.appendChild(this.selectAllBtn);
    this.pillEl = pill;
  }
}
