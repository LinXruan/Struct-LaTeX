import { App, Modal, Platform, setIcon } from "obsidian";
import { t } from "../i18n";
import {
  MOBILE_ENTER_DURATION_MS,
  MOBILE_EXIT_DURATION_MS,
  prefersReducedMotion,
  startSlideTransition,
} from "./mobileTransition";

export interface MobilePageHandle {
  close(): void;
  setPageTitle(title: string): void;
  afterEnter(cb: () => void): void;
}

export type MobilePageRenderer = (bodyEl: HTMLElement, page: MobilePageHandle) => (() => void) | void;

interface MobilePageSpec {
  title: string;
  renderBody: MobilePageRenderer;
  onAfterClose?: () => void;
}

interface PageEntry {
  el: HTMLElement;
  titleEl: HTMLElement;
  disposeBody: (() => void) | null;
  onAfterClose?: () => void;
  enterCallbacks: Array<() => void>;
  entered: boolean;
  closed: boolean;
}

interface ModalInternals {
  dimBackground?: boolean;
}

/**
 * Single full-screen mobile settings host modal managing an internal horizontal page stack.
 * Overrides Obsidian's mobile bottom-sheet animation to prevent GPU layer-demotion flicker
 * over SettingModal and avoid stacking multiple full-screen modals.
 */
class MobilePageHostModal extends Modal {
  private readonly pages: PageEntry[] = [];
  private stageEl: HTMLElement | null = null;
  private initialSpec: MobilePageSpec | null = null;
  private finishActiveTransition: (() => void) | null = null;
  private openAnimStarted = false;
  private isClosingHost = false;
  private forceImmediateClose = false;
  private rootCloseNotified = false;
  private disposed = false;

  constructor(
    app: App,
    private readonly onBeforeHostEmpty: () => void,
    private readonly onHostDetached: (host: MobilePageHostModal) => void
  ) {
    super(app);
    this.shouldRestoreSelection = false;
    (this as unknown as ModalInternals).dimBackground = false;
    this.containerEl.addClass("struct-latex-page-modal-container");
    this.modalEl.addClass("struct-latex-page-modal");
  }

  private getWin(): Window {
    return this.modalEl.ownerDocument.defaultView ?? window;
  }

  private shouldPlaySlide(): boolean {
    return Platform.isPhone && !prefersReducedMotion(this.getWin());
  }

  private runTransition(
    targetEl: HTMLElement,
    durationMs: number,
    waitPaint: boolean,
    onStart: () => void,
    onComplete: () => void
  ): void {
    let finalize: (() => void) | null = null;
    finalize = startSlideTransition(this.getWin(), targetEl, durationMs, waitPaint, onStart, () => {
      if (this.finishActiveTransition === finalize) this.finishActiveTransition = null;
      onComplete();
    });
    this.finishActiveTransition = finalize;
  }

  isAcceptingPages(): boolean {
    return !this.disposed && !this.isClosingHost && this.stageEl !== null;
  }

  openWithRootPage(spec: MobilePageSpec): void {
    this.initialSpec = spec;
    this.open();
  }

  closeImmediately(): void {
    if (this.disposed) return;
    this.forceImmediateClose = true;
    this.finalizeActiveTransition();
    this.close();
  }

  onOpen(): void {
    this.contentEl.empty();
    this.stageEl = this.contentEl.createDiv({ cls: "struct-latex-mobile-stage" });
    const rootSpec = this.initialSpec;
    this.initialSpec = null;
    if (!rootSpec) return;

    const rootEntry = this.mountPageEntry(rootSpec);
    this.pages.push(rootEntry);
    queueMicrotask(() => {
      if (!this.openAnimStarted && !this.disposed) this.markPageEntered(rootEntry);
    });
  }

  animateOpen(): Promise<void> {
    this.openAnimStarted = true;
    const rootEntry = this.pages[0] ?? null;
    if (!this.shouldPlaySlide()) {
      if (rootEntry) this.markPageEntered(rootEntry);
      return Promise.resolve();
    }

    this.modalEl.addClass("is-entering");
    return new Promise((resolve) => {
      this.runTransition(
        this.modalEl,
        MOBILE_ENTER_DURATION_MS,
        true,
        () => {
          this.modalEl.addClass("is-animating-enter");
          this.modalEl.removeClass("is-entering");
        },
        () => {
          this.modalEl.removeClass("is-entering", "is-animating-enter");
          if (rootEntry && !this.disposed) this.markPageEntered(rootEntry);
          resolve();
        }
      );
    });
  }

  animateClose(): Promise<void> {
    if (this.forceImmediateClose || !this.shouldPlaySlide()) return Promise.resolve();
    return new Promise((resolve) => {
      this.runTransition(
        this.modalEl,
        MOBILE_EXIT_DURATION_MS,
        false,
        () => this.modalEl.addClass("is-animating-exit", "is-exiting"),
        () => {
          this.modalEl.removeClass("is-animating-exit");
          resolve();
        }
      );
    });
  }

  close(): void {
    this.finalizeActiveTransition();
    if (this.forceImmediateClose) {
      this.isClosingHost = true;
      super.close();
      return;
    }
    if (this.pages.length > 1) return this.popTopPage();
    if (this.isClosingHost) return;
    this.isClosingHost = true;
    this.notifyRootBeforeClose();
    super.close();
  }

  onClose(): void {
    this.disposed = true;
    this.finalizeActiveTransition();
    if (!this.forceImmediateClose) this.notifyRootBeforeClose();
    while (this.pages.length > 0) this.disposePageEntry(this.pages.pop()!);
    this.stageEl = null;
    this.modalEl.removeClass(
      "struct-latex-page-modal",
      "is-entering",
      "is-animating-enter",
      "is-animating-exit",
      "is-exiting"
    );
    this.containerEl.removeClass("struct-latex-page-modal-container");
    this.contentEl.empty();
    this.onHostDetached(this);
  }

  pushPage(spec: MobilePageSpec): void {
    if (!this.stageEl || this.isClosingHost || this.disposed) return;
    this.finalizeActiveTransition();

    const prev = this.pages[this.pages.length - 1];
    const next = this.mountPageEntry(spec);
    this.pages.push(next);

    if (!prev || !this.shouldPlaySlide()) {
      prev?.el.addClass("is-covered");
      this.markPageEntered(next);
      return;
    }

    next.el.addClass("is-entering");
    prev.el.removeClass("is-covered", "is-under");
    this.runTransition(
      next.el,
      MOBILE_ENTER_DURATION_MS,
      true,
      () => {
        next.el.addClass("is-animating-enter");
        prev.el.addClass("is-animating-enter", "is-under");
        next.el.removeClass("is-entering");
      },
      () => {
        next.el.removeClass("is-entering", "is-animating-enter");
        prev.el.removeClass("is-animating-enter");
        prev.el.addClass("is-under", "is-covered");
        this.markPageEntered(next);
      }
    );
  }

  private popTopPage(): void {
    const top = this.pages.pop();
    if (!top) return;
    top.closed = true;
    top.enterCallbacks.length = 0;

    const prev = this.pages[this.pages.length - 1];
    if (prev) {
      prev.el.removeClass("is-covered");
      top.onAfterClose?.();
    }
    if (!prev || !this.shouldPlaySlide()) {
      prev?.el.removeClass("is-under", "is-animating-exit");
      this.disposePageEntry(top);
      return;
    }

    prev.el.addClass("is-under");
    this.runTransition(
      top.el,
      MOBILE_EXIT_DURATION_MS,
      true,
      () => {
        top.el.addClass("is-animating-exit", "is-exiting");
        prev.el.addClass("is-animating-exit");
        prev.el.removeClass("is-under");
      },
      () => {
        prev.el.removeClass("is-under", "is-animating-exit");
        this.disposePageEntry(top);
      }
    );
  }

  private closePageEntry(entry: PageEntry): void {
    if (entry.closed || this.disposed) return;
    this.finalizeActiveTransition();
    const idx = this.pages.lastIndexOf(entry);
    if (idx < 0) return;
    if (idx === this.pages.length - 1) return this.close();
    this.pages.splice(idx, 1);
    entry.onAfterClose?.();
    this.disposePageEntry(entry);
  }

  private mountPageEntry(spec: MobilePageSpec): PageEntry {
    const pageEl = this.stageEl!.createDiv({ cls: "struct-latex-mobile-page" });
    const appBar = pageEl.createDiv({ cls: "struct-latex-mobile-appbar" });
    const backBtn = appBar.createEl("button", {
      type: "button",
      cls: "clickable-icon struct-latex-mobile-back-btn",
    });
    setIcon(backBtn, "arrow-left");
    backBtn.setAttr("aria-label", t("settings.nav.back"));

    const titleEl = appBar.createDiv({ cls: "struct-latex-mobile-appbar-title", text: spec.title });
    const bodyEl = pageEl.createDiv({ cls: "struct-latex-mobile-body" });
    const entry: PageEntry = {
      el: pageEl,
      titleEl,
      disposeBody: null,
      onAfterClose: spec.onAfterClose,
      enterCallbacks: [],
      entered: false,
      closed: false,
    };
    const handle: MobilePageHandle = {
      close: () => this.closePageEntry(entry),
      setPageTitle: (title: string) => entry.titleEl.setText(title),
      afterEnter: (cb: () => void) => {
        if (entry.closed) return;
        if (entry.entered) cb();
        else entry.enterCallbacks.push(cb);
      },
    };
    backBtn.addEventListener("click", () => handle.close());
    const maybeDispose = spec.renderBody(bodyEl, handle);
    entry.disposeBody = typeof maybeDispose === "function" ? maybeDispose : null;
    return entry;
  }

  private markPageEntered(entry: PageEntry): void {
    if (entry.closed || entry.entered) return;
    entry.entered = true;
    for (const cb of entry.enterCallbacks.splice(0, entry.enterCallbacks.length)) cb();
  }

  private disposePageEntry(entry: PageEntry): void {
    entry.closed = true;
    entry.enterCallbacks.length = 0;
    const dispose = entry.disposeBody;
    entry.disposeBody = null;
    dispose?.();
    entry.el.remove();
  }

  private finalizeActiveTransition(): void {
    const finish = this.finishActiveTransition;
    if (!finish) return;
    this.finishActiveTransition = null;
    finish();
  }

  private notifyRootBeforeClose(): void {
    if (this.rootCloseNotified) return;
    this.rootCloseNotified = true;
    this.onBeforeHostEmpty();
  }
}

/**
 * Manages mobile full-screen settings navigation inside a single host Modal page stack
 * and refreshes the root home screen cleanly before the host slides away.
 */
export class MobileModalStack {
  private host: MobilePageHostModal | null = null;

  constructor(private readonly app: App, private readonly onEmpty: () => void) {}

  push(title: string, renderBody: MobilePageRenderer, onAfterClose?: () => void): void {
    const spec: MobilePageSpec = { title, renderBody, onAfterClose };
    if (this.host?.isAcceptingPages()) return this.host.pushPage(spec);
    if (this.host) {
      this.host.closeImmediately();
      this.host = null;
    }
    const nextHost = new MobilePageHostModal(
      this.app,
      () => this.onEmpty(),
      (detached) => {
        if (this.host === detached) this.host = null;
      }
    );
    this.host = nextHost;
    nextHost.openWithRootPage(spec);
  }

  closeAll(): void {
    const current = this.host;
    this.host = null;
    current?.closeImmediately();
  }
}
