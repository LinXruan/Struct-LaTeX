import { t } from "../../i18n";
import { I18nKey } from "../../i18n/types";
import {
  ActionPillAnchor,
  computeActionPillPosition,
  getVisibleViewportRect,
} from "./selectionGeometry";

export interface VisualActionCallbacks {
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
  onShowSource: () => void;
}

interface PillButtonEntry {
  el: HTMLElement;
  labelKey: I18nKey;
  selectionOnly: boolean;
}

/**
 * Lightweight minimalist floating action capsule for mobile visual math editing
 * (`Cut | Copy | Paste | Select | Source` when selected; `Paste | Select | Source` when collapsed).
 * Uses `<span role="button">` items so Obsidian's global `<button>` styles never inject
 * extra backgrounds, shadows, or oversized heights, and preserves focus on `.sl-visual-proxy`.
 */
export class VisualActionPill {
  private pillEl: HTMLElement | null = null;
  private buttons: PillButtonEntry[] = [];
  private visible = false;
  private hasSelection = false;
  private readonly onGlobalDismiss: (ev: Event) => void;
  private readonly onViewportChange: () => void;

  constructor(
    private readonly doc: Document,
    private readonly ownerRoot: HTMLElement,
    private readonly callbacks: VisualActionCallbacks,
    private readonly isExtraOwnedNode?: (node: Node) => boolean
  ) {
    this.onGlobalDismiss = (ev: Event) => {
      if (!this.visible) return;
      const target = ev.target as Node | null;
      if (
        target &&
        (this.pillEl?.contains(target) ||
          this.ownerRoot.contains(target) ||
          this.isExtraOwnedNode?.(target))
      ) {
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
    if (!this.pillEl || this.buttons.length === 0) return;

    this.hasSelection = hasSelection;
    for (const btn of this.buttons) {
      btn.el.textContent = t(btn.labelKey);
      if (btn.selectionOnly) {
        btn.el.classList.toggle("is-hidden", !hasSelection);
      }
    }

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
      win.visualViewport?.addEventListener("resize", this.onViewportChange);
      win.visualViewport?.addEventListener("scroll", this.onViewportChange);
    }
  }

  reposition(anchor: ActionPillAnchor, hasSelection?: boolean): void {
    if (!this.pillEl || !this.pillEl.isConnected) return;
    if (hasSelection !== undefined && hasSelection !== this.hasSelection) {
      this.hasSelection = hasSelection;
      for (const btn of this.buttons) {
        if (btn.selectionOnly) {
          btn.el.classList.toggle("is-hidden", !hasSelection);
        }
      }
    }
    const win = this.doc.defaultView ?? window;
    const rect = this.pillEl.getBoundingClientRect();
    const vp = getVisibleViewportRect(win);
    const pos = computeActionPillPosition(
      anchor,
      rect.width || 200,
      rect.height || 32,
      vp.width,
      vp.height,
      8,
      10,
      30,
      vp.left,
      vp.top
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
    win.visualViewport?.removeEventListener("resize", this.onViewportChange);
    win.visualViewport?.removeEventListener("scroll", this.onViewportChange);
  }

  destroy(): void {
    this.hide();
    this.pillEl?.remove();
    this.pillEl = null;
    this.buttons = [];
  }

  private ensureDom(): void {
    if (this.pillEl) return;
    const pill = createDiv({
      cls: "sl-visual-action-pill",
      attr: { role: "toolbar", "aria-label": "Math selection actions" },
    });

    // Preserve focus on `.sl-visual-proxy` so mobile keyboard & toolbar stay open
    const keepFocus = (ev: Event): void => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    pill.addEventListener("mousedown", keepFocus);
    pill.addEventListener("touchstart", keepFocus, { passive: false });

    let lastTouchTriggerAt = 0;
    const makeBtn = (onTrigger: () => void): HTMLElement => {
      const btn = pill.createSpan({
        cls: "sl-visual-action-btn",
        attr: { role: "button", tabindex: "-1" },
      });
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

    const specs: Array<{
      labelKey: I18nKey;
      selectionOnly: boolean;
      hideOnTrigger: boolean;
      run: () => void;
    }> = [
      { labelKey: "visual.action.cut", selectionOnly: true, hideOnTrigger: true, run: () => this.callbacks.onCut() },
      { labelKey: "visual.action.copy", selectionOnly: true, hideOnTrigger: true, run: () => this.callbacks.onCopy() },
      { labelKey: "visual.action.paste", selectionOnly: false, hideOnTrigger: true, run: () => this.callbacks.onPaste() },
      { labelKey: "visual.action.selectAll", selectionOnly: false, hideOnTrigger: false, run: () => this.callbacks.onSelectAll() },
      { labelKey: "visual.action.source", selectionOnly: false, hideOnTrigger: true, run: () => this.callbacks.onShowSource() },
    ];

    this.buttons = specs.map((spec) => {
      const el = makeBtn(() => {
        if (spec.hideOnTrigger) this.hide();
        spec.run();
      });
      return { el, labelKey: spec.labelKey, selectionOnly: spec.selectionOnly };
    });
    this.pillEl = pill;
  }
}
