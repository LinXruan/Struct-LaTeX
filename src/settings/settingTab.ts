import { App, Platform, Plugin, PluginSettingTab, Setting } from "obsidian";
import { Locale, t } from "../i18n";
import { TriggerCategory, TriggerRule } from "../input/triggerTypes";
import { InputRule, PluginSettings } from "../input/types";
import { DesktopSettingsNavigator } from "./desktopSettingsNavigator";
import { renderRuleEditorView } from "./ruleEditorView";
import { RuleStore } from "./ruleStore";
import {
  renderAboutPage,
  renderSpecialSettingsPage,
  renderVisualMathSettingsPage,
} from "./settingAboutAndSpecial";
import {
  renderFeatureCategoryPage,
  SettingsPage,
  SettingsSubPage,
} from "./settingGeneralSection";
import { renderSettingsHomePage } from "./settingHomeView";
import { SmartInputPageController } from "./settingInputPage";
import {
  getJumpModeSpec,
  getJumpModeSpecByCategory,
  JumpSubPage,
  renderJumpDetailPage,
  renderJumpHubPage,
} from "./settingJumpSection";
import { renderBreadcrumbHeader } from "./settingNavComponents";
import { MobileModalStack } from "./settingPageModal";
import { renderTriggerRuleEditorView } from "./triggerEditorView";
import { TriggerStore } from "./triggerStore";

export interface StructLatexSettingHost extends Plugin {
  settings: PluginSettings;
  ruleStore: RuleStore;
  triggerStore: TriggerStore;
  saveSettings(): Promise<void>;
  syncLocale(): Locale;
  onLanguageUpdated?: () => Promise<void>;
  onSpecialSettingsChanged?: () => void;
}

function formatRuleEditorTitle(type: "text" | "regex" | "js", isNew: boolean, isTrigger = false): string {
  const typeTitle =
    type === "text"
      ? t(isTrigger ? "trigger.addText.label" : "modal.title.text")
      : t(type === "regex" ? "modal.title.regex" : "modal.title.js");
  return `${isNew ? t("modal.newPrefix") : t("modal.editPrefix")}${typeTitle}`;
}

export class StructLatexSettingTab extends PluginSettingTab {
  private activePage: SettingsPage = "home";
  private activeJumpMode: JumpSubPage | null = null;
  private activeSpecialSubPage: "visualMath" | null = null;
  private disposeSubPage: (() => void) | null = null;
  private disposeEditor: (() => void) | null = null;
  private savedJumpScrollTop = 0;
  private savedSpecialScrollTop = 0;
  private readonly desktopNav: DesktopSettingsNavigator;
  private readonly mobileStack: MobileModalStack;
  private readonly inputPage: SmartInputPageController;

  constructor(app: App, private readonly host: StructLatexSettingHost) {
    super(app, host);
    this.desktopNav = new DesktopSettingsNavigator(
      app,
      () => this.containerEl,
      () => this.navigateBackOneLevel()
    );
    this.mobileStack = new MobileModalStack(app, () => this.renderHome());
    this.inputPage = new SmartInputPageController(host, (rule, isNew) =>
      this.openRuleEditor(rule, isNew)
    );
  }

  private syncNavScope(): void {
    if (Platform.isMobile) {
      this.desktopNav.popScope();
      return;
    }
    this.desktopNav.syncEscapeScope(this.activePage !== "home" || Boolean(this.disposeEditor));
  }

  private navigateBackOneLevel(): void {
    if (this.disposeEditor) return this.closeRuleEditor();
    if (this.activePage === "jump" && this.activeJumpMode) {
      this.activeJumpMode = null;
      this.renderSubPage("jump");
      this.desktopNav.scrollToY(this.savedJumpScrollTop);
      return;
    }
    if (this.activePage === "special" && this.activeSpecialSubPage) {
      this.activeSpecialSubPage = null;
      this.renderSubPage("special");
      this.desktopNav.scrollToY(this.savedSpecialScrollTop);
      return;
    }
    if (this.activePage !== "home") this.backToHome();
  }

  private clearSubPageState(): void {
    this.disposeSubPage?.();
    this.disposeSubPage = null;
    this.inputPage.destroy();
  }

  private resetTransientState(): void {
    this.desktopNav.popScope();
    this.mobileStack.closeAll();
    this.clearSubPageState();
    this.disposeEditor?.();
    this.disposeEditor = null;
  }

  private closeRuleEditor(): void {
    this.disposeEditor?.();
    this.disposeEditor = null;
    this.desktopNav.closeEditor();
    this.syncNavScope();
  }

  private presentEditor(
    breadcrumbParent: string,
    title: string,
    renderWithClose: (hostEl: HTMLElement, closeSelf: () => void) => () => void
  ): void {
    if (Platform.isMobile) {
      this.mobileStack.push(title, (bodyEl, page) => renderWithClose(bodyEl, () => page.close()));
      return;
    }
    const bodyEl = this.desktopNav.openEditor(breadcrumbParent, title, () => this.closeRuleEditor());
    if (!bodyEl) return;
    this.disposeEditor?.();
    this.disposeEditor = renderWithClose(bodyEl, () => this.closeRuleEditor());
    this.syncNavScope();
  }

  private openRuleEditor(target: InputRule, isNew: boolean): void {
    const title = formatRuleEditorTitle(target.type, isNew, false);
    this.presentEditor(t("settings.nav.input"), title, (el, closeSelf) =>
      renderRuleEditorView(el, {
        rule: target,
        dialect: this.host.settings.outputDialect,
        parseAmbiguousBars: this.host.settings.parseAmbiguousBars,
        isNew,
        hideHeader: true,
        onSave: async (saved) => {
          await this.inputPage.saveRule(saved, isNew);
          closeSelf();
        },
        onCancel: closeSelf,
      })
    );
  }

  private openTriggerEditor(
    target: TriggerRule,
    category: TriggerCategory,
    isNew: boolean,
    onSaved: (saved: TriggerRule, isNew: boolean) => Promise<void>
  ): void {
    const title = formatRuleEditorTitle(target.type, isNew, true);
    const jumpSpec = getJumpModeSpecByCategory(category);
    const parentLabel = jumpSpec ? t(jumpSpec.nameKey) : t("settings.nav.delete");

    this.presentEditor(parentLabel, title, (el, closeSelf) =>
      renderTriggerRuleEditorView(el, {
        rule: target,
        category,
        parseAmbiguousBars: this.host.settings.parseAmbiguousBars,
        isNew,
        hideHeader: true,
        onSave: async (saved) => {
          await onSaved(saved, isNew);
          closeSelf();
        },
        onCancel: closeSelf,
      })
    );
  }

  private openMobileSubPage(page: SettingsSubPage): void {
    const title = t(`settings.nav.${page}` as const);
    const openTrig = (r: TriggerRule, c: TriggerCategory, n: boolean, s: (sr: TriggerRule, sn: boolean) => Promise<void>) =>
      this.openTriggerEditor(r, c, n, s);

    if (page === "jump") {
      this.mobileStack.push(title, (bodyEl) => {
        const renderHub = () => {
          bodyEl.empty();
          renderJumpHubPage(bodyEl, this.host, (mode) => {
            this.mobileStack.push(
              t(getJumpModeSpec(mode).nameKey),
              (detailEl) => renderJumpDetailPage(detailEl, mode, this.host, openTrig),
              renderHub
            );
          });
        };
        renderHub();
      });
      return;
    }

    if (page === "special") {
      this.mobileStack.push(title, (bodyEl) => {
        const renderSpecial = () => {
          bodyEl.empty();
          renderSpecialSettingsPage(bodyEl, this.host, () => {
            this.mobileStack.push(
              t("settings.special.visualMath.navTitle"),
              (detailEl) => renderVisualMathSettingsPage(detailEl, this.host),
              renderSpecial
            );
          });
        };
        renderSpecial();
      });
      return;
    }

    this.mobileStack.push(title, (bodyEl, pageHandle) => {
      if (page === "input") return this.inputPage.render(bodyEl, (cb) => pageHandle.afterEnter(cb));
      if (page === "delete") return renderFeatureCategoryPage(bodyEl, "delete", this.host, openTrig);
      renderAboutPage(bodyEl, this.host.manifest);
    });
  }

  private openSubPage(page: SettingsSubPage): void {
    if (Platform.isMobile) {
      this.openMobileSubPage(page);
      return;
    }
    if (!this.desktopNav.showSubPage()) return;
    this.activePage = page;
    this.renderSubPage(page);
    this.desktopNav.scrollToY(0);
  }

  private backToHome(): void {
    this.clearSubPageState();
    this.inputPage.clearPendingDraft();
    this.activeJumpMode = null;
    this.activeSpecialSubPage = null;
    this.activePage = "home";
    this.desktopNav.showHome();
    this.renderHome();
    this.syncNavScope();
  }

  private renderSubPage(page: SettingsSubPage): void {
    const container = this.desktopNav.getSubPageEl();
    if (!container) return;
    this.clearSubPageState();
    container.empty();
    const openTrig = (r: TriggerRule, c: TriggerCategory, n: boolean, s: (sr: TriggerRule, sn: boolean) => Promise<void>) =>
      this.openTriggerEditor(r, c, n, s);

    if (page === "jump") {
      if (!this.activeJumpMode) {
        renderBreadcrumbHeader(container, [t("settings.nav.jump")], () => this.backToHome());
        renderJumpHubPage(container, this.host, (mode) => {
          this.savedJumpScrollTop = this.desktopNav.scrollToY(0);
          this.activeJumpMode = mode;
          this.renderSubPage("jump");
        });
      } else {
        const spec = getJumpModeSpec(this.activeJumpMode);
        renderBreadcrumbHeader(container, [t("settings.nav.jump"), t(spec.nameKey)], () => {
          this.activeJumpMode = null;
          this.renderSubPage("jump");
          this.desktopNav.scrollToY(this.savedJumpScrollTop);
        });
        this.disposeSubPage = renderJumpDetailPage(container, this.activeJumpMode, this.host, openTrig);
      }
      this.syncNavScope();
      return;
    }

    if (page === "special") {
      if (!this.activeSpecialSubPage) {
        renderBreadcrumbHeader(container, [t("settings.nav.special")], () => this.backToHome());
        renderSpecialSettingsPage(container, this.host, () => {
          this.savedSpecialScrollTop = this.desktopNav.scrollToY(0);
          this.activeSpecialSubPage = "visualMath";
          this.renderSubPage("special");
        });
      } else {
        renderBreadcrumbHeader(
          container,
          [t("settings.nav.special"), t("settings.special.visualMath.navTitle")],
          () => {
            this.activeSpecialSubPage = null;
            this.renderSubPage("special");
            this.desktopNav.scrollToY(this.savedSpecialScrollTop);
          }
        );
        renderVisualMathSettingsPage(container, this.host);
      }
      this.syncNavScope();
      return;
    }

    renderBreadcrumbHeader(container, [t(`settings.nav.${page}` as const)], () => this.backToHome());
    if (page === "input") this.disposeSubPage = this.inputPage.render(container);
    else if (page === "delete") this.disposeSubPage = renderFeatureCategoryPage(container, "delete", this.host, openTrig);
    else renderAboutPage(container, this.host.manifest);
    this.syncNavScope();
  }

  private renderHome(): void {
    const homeEl = this.desktopNav.getHomeEl();
    if (!homeEl) return;
    homeEl.empty();
    new Setting(homeEl).setName(t("settings.title")).setHeading();
    renderSettingsHomePage(homeEl, this.host, {
      onLanguageChanged: () => this.renderHome(),
      onOpenPage: (page) => this.openSubPage(page),
    });
  }

  display(): void {
    const { containerEl } = this;
    this.resetTransientState();
    containerEl.empty();
    containerEl.addClass("struct-latex-settings-root");
    this.desktopNav.mount(containerEl);
    this.renderHome();

    if (!Platform.isMobile && this.activePage !== "home") {
      this.openSubPage(this.activePage);
    }
  }

  hide(): void {
    this.resetTransientState();
    this.inputPage.clearPendingDraft();
    this.activeJumpMode = null;
    this.activeSpecialSubPage = null;
    this.activePage = "home";
  }
}
