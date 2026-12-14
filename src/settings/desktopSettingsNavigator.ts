import { App, Scope } from "obsidian";
import { renderBreadcrumbHeader } from "./settingNavComponents";

/**
 * Manages desktop settings tab navigation layers (`home`, `subPage`, `editor`),
 * scroll container capture/restore, breadcrumb headers, and the Obsidian `Escape` keymap scope.
 */
export class DesktopSettingsNavigator {
  private homeViewEl: HTMLElement | null = null;
  private subPageEl: HTMLElement | null = null;
  private editorViewEl: HTMLElement | null = null;
  private navScope: Scope | null = null;
  private scopePushed = false;
  private savedEditorScrollTop = 0;

  constructor(
    private readonly app: App,
    private readonly getContainerEl: () => HTMLElement,
    private readonly onEscapeBack: () => void
  ) {}

  mount(containerEl: HTMLElement): void {
    this.homeViewEl = containerEl.createDiv({ cls: "struct-latex-home-view" });
    this.subPageEl = containerEl.createDiv({
      cls: "struct-latex-subpage-view struct-latex-hidden",
    });
    this.editorViewEl = containerEl.createDiv({ cls: "struct-latex-hidden" });
  }

  getHomeEl(): HTMLElement | null {
    return this.homeViewEl;
  }

  getSubPageEl(): HTMLElement | null {
    return this.subPageEl;
  }

  scrollToY(top = 0): number {
    const containerEl = this.getContainerEl();
    const win = containerEl.ownerDocument.defaultView ?? window;
    for (let cur: HTMLElement | null = containerEl; cur; cur = cur.parentElement) {
      const overflowY = win.getComputedStyle(cur).overflowY;
      if (overflowY === "auto" || overflowY === "scroll") {
        const prev = cur.scrollTop;
        cur.scrollTop = top;
        return prev;
      }
    }
    return 0;
  }

  syncEscapeScope(needed: boolean): void {
    if (needed && !this.scopePushed) {
      if (!this.navScope) {
        this.navScope = new Scope(this.app.scope);
        this.navScope.register([], "Escape", (ev) => {
          ev.preventDefault();
          this.onEscapeBack();
          return false;
        });
      }
      this.app.keymap.pushScope(this.navScope);
      this.scopePushed = true;
    } else if (!needed && this.scopePushed) {
      this.popScope();
    }
  }

  popScope(): void {
    if (this.scopePushed && this.navScope) {
      this.app.keymap.popScope(this.navScope);
      this.scopePushed = false;
    }
  }

  showSubPage(): HTMLElement | null {
    if (!this.homeViewEl || !this.subPageEl) return null;
    this.homeViewEl.addClass("struct-latex-hidden");
    this.subPageEl.removeClass("struct-latex-hidden");
    return this.subPageEl;
  }

  showHome(): void {
    this.subPageEl?.empty();
    this.subPageEl?.addClass("struct-latex-hidden");
    this.homeViewEl?.removeClass("struct-latex-hidden");
    this.scrollToY(0);
  }

  openEditor(
    breadcrumbParent: string,
    title: string,
    onClose: () => void
  ): HTMLElement | null {
    if (!this.subPageEl || !this.editorViewEl) return null;
    this.savedEditorScrollTop = this.scrollToY(0);
    this.subPageEl.addClass("struct-latex-hidden");
    this.editorViewEl.removeClass("struct-latex-hidden");
    this.editorViewEl.empty();
    renderBreadcrumbHeader(this.editorViewEl, [breadcrumbParent, title], onClose);
    return this.editorViewEl.createDiv();
  }

  closeEditor(): void {
    this.editorViewEl?.empty();
    this.editorViewEl?.addClass("struct-latex-hidden");
    this.subPageEl?.removeClass("struct-latex-hidden");
    this.scrollToY(this.savedEditorScrollTop);
  }
}
