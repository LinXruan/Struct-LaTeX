import { App, Platform, Plugin, PluginSettingTab, Setting } from "obsidian";
import { Locale, t } from "../i18n";
import { TriggerCategory, TriggerRule } from "../input/triggerTypes";
import { InputRule, PluginSettings } from "../input/types";
import { DesktopSettingsNavigator } from "./desktopSettingsNavigator";
import { renderBracketSettingsPage } from "./bracketSettingsSection";
import { renderInlineMathPreviewPage } from "./inlineMathPreviewSection";
import { renderMathNormalizationPage } from "./mathNormalizationSection";
import { renderSourcePreviewCursorPage } from "./sourcePreviewCursorSection";
import { cancelActiveDragSort } from "./ruleDragSort";
import { renderRuleEditorView } from "./ruleEditorView";
import { cancelActiveKeyRecorder } from "./ruleInlinePanels";
import { RuleStore } from "./ruleStore";
import { renderAboutPage, renderSpecialSettingsPage, SpecialSubPage } from "./settingAboutAndSpecial";
import { renderVisualMathSettingsPage } from "./settingVisualMathPage";
import {
  EditorRefreshScope,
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
  onSpecialSettingsChanged?: (scopes?: readonly EditorRefreshScope[]) => void;
}

function formatRuleEditorTitle(type: "text" | "regex" | "js", isNew: boolean, isTrigger = false): string {
  const typeTitle =
    type === "text"
      ? t(isTrigger ? "trigger.addText.label" : "modal.title.text")
      : t(type === "regex" ? "modal.title.regex" : "modal.title.js");
  return `${isNew ? t("modal.newPrefix") : t("modal.editPrefix")}${typeTitle}`;
}

function isSpecialSubPage(detail: JumpSubPage | SpecialSubPage | null): detail is SpecialSubPage {
  return (
    detail === "inlineMathPreview" ||
    detail === "sourcePreviewCursor" ||
    detail === "normalization" ||
    detail === "brackets"
  );
}

function getSpecialSubPageTitle(detail: SpecialSubPage): string {
  if (detail === "inlineMathPreview") return t("settings.special.inlineMathPreview.name");
  if (detail === "sourcePreviewCursor") return t("settings.special.previewCursor.section");
  if (detail === "normalization") return t("settings.special.normalization.section");
  return t("settings.special.brackets.section");
}

export class StructLatexSettingTab extends PluginSettingTab {
  private activePage: SettingsPage = "home";
  private activeDetail: JumpSubPage | SpecialSubPage | null = null;
  private disposeSubPage: (() => void) | null = null;
  private disposeEditor: (() => void) | null = null;
  private savedSubScrollTop = 0;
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
    if (this.activeDetail && (this.activePage === "jump" || this.activePage === "special")) {
      this.activeDetail = null;
      this.renderSubPage(this.activePage);
      this.desktopNav.scrollToY(this.savedSubScrollTop);
      return;
    }
    if (this.activePage !== "home") this.backToHome();
  }

  private clearSubPageState(): void {
    cancelActiveDragSort();
    cancelActiveKeyRecorder();
    this.disposeSubPage?.();
    this.disposeSubPage = null;
    this.inputPage.destroy();
  }

  private resetTransientState(): void {
    cancelActiveDragSort();
    cancelActiveKeyRecorder();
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
        app: this.app,
        rule: target,
        dialect: this.host.settings.outputDialect,
        parseAmbiguousBars: this.host.settings.parseAmbiguousBars,
        helpers: this.host.ruleStore.getCompiled().helpers,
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

  private pushMobileHub(
    title: string,
    renderHub: (bodyEl: HTMLElement, refreshHub: () => void) => void
  ): void {
    this.mobileStack.push(title, (bodyEl) => {
      const refresh = () => {
        bodyEl.empty();
        renderHub(bodyEl, refresh);
      };
      refresh();
    });
  }

  private openMobileSubPage(page: SettingsSubPage): void {
    const title = t(`settings.nav.${page}` as const);
    const openTrig = (r: TriggerRule, c: TriggerCategory, n: boolean, s: (sr: TriggerRule, sn: boolean) => Promise<void>) =>
      this.openTriggerEditor(r, c, n, s);

    if (page === "jump") {
      this.pushMobileHub(title, (bodyEl, refresh) => {
        renderJumpHubPage(bodyEl, this.host, (mode) => {
          this.mobileStack.push(
            t(getJumpModeSpec(mode).nameKey),
            (detailEl) => renderJumpDetailPage(detailEl, mode, this.host, openTrig),
            refresh
          );
        });
      });
      return;
    }

    if (page === "special") {
      this.pushMobileHub(title, (bodyEl, refresh) => {
        renderSpecialSettingsPage(bodyEl, this.host, (detail) => {
          this.mobileStack.push(
            getSpecialSubPageTitle(detail),
            (detailEl) => this.renderSpecialDetailBody(detailEl, detail),
            refresh
          );
        });
      });
      return;
    }

    this.mobileStack.push(title, (bodyEl, pageHandle) => {
      if (page === "input") return this.inputPage.render(bodyEl, (cb) => pageHandle.afterEnter(cb));
      if (page === "delete") return renderFeatureCategoryPage(bodyEl, "delete", this.host, openTrig);
      if (page === "visualMath") return renderVisualMathSettingsPage(bodyEl, this.host);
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
    this.activeDetail = null;
    this.activePage = "home";
    this.desktopNav.showHome();
    this.renderHome();
    this.syncNavScope();
  }

  private enterDesktopDetail(page: "jump" | "special", detail: JumpSubPage | SpecialSubPage): void {
    this.savedSubScrollTop = this.desktopNav.scrollToY(0);
    this.activeDetail = detail;
    this.renderSubPage(page);
  }

  private renderSpecialDetailBody(container: HTMLElement, detail: SpecialSubPage): void {
    if (detail === "inlineMathPreview") {
      renderInlineMathPreviewPage(container, this.host);
    } else if (detail === "sourcePreviewCursor") {
      renderSourcePreviewCursorPage(container, this.host);
    } else if (detail === "normalization") {
      renderMathNormalizationPage(container, this.host);
    } else {
      renderBracketSettingsPage(container, this.host);
    }
  }

  private renderSubPage(page: SettingsSubPage): void {
    const container = this.desktopNav.getSubPageEl();
    if (!container) return;
    this.clearSubPageState();
    container.empty();
    const openTrig = (r: TriggerRule, c: TriggerCategory, n: boolean, s: (sr: TriggerRule, sn: boolean) => Promise<void>) =>
      this.openTriggerEditor(r, c, n, s);

    if (page === "jump") {
      if (!this.activeDetail || isSpecialSubPage(this.activeDetail)) {
        renderBreadcrumbHeader(container, [t("settings.nav.jump")], () => this.backToHome());
        renderJumpHubPage(container, this.host, (mode) => this.enterDesktopDetail("jump", mode));
      } else {
        const spec = getJumpModeSpec(this.activeDetail);
        renderBreadcrumbHeader(container, [t("settings.nav.jump"), t(spec.nameKey)], () => this.navigateBackOneLevel());
        this.disposeSubPage = renderJumpDetailPage(container, this.activeDetail, this.host, openTrig);
      }
      this.syncNavScope();
      return;
    }

    if (page === "special") {
      if (!isSpecialSubPage(this.activeDetail)) {
        renderBreadcrumbHeader(container, [t("settings.nav.special")], () => this.backToHome());
        renderSpecialSettingsPage(container, this.host, (detail) =>
          this.enterDesktopDetail("special", detail)
        );
      } else {
        renderBreadcrumbHeader(
          container,
          [t("settings.nav.special"), getSpecialSubPageTitle(this.activeDetail)],
          () => this.navigateBackOneLevel()
        );
        this.renderSpecialDetailBody(container, this.activeDetail);
      }
      this.syncNavScope();
      return;
    }

    renderBreadcrumbHeader(container, [t(`settings.nav.${page}` as const)], () => this.backToHome());
    if (page === "input") this.disposeSubPage = this.inputPage.render(container);
    else if (page === "delete") this.disposeSubPage = renderFeatureCategoryPage(container, "delete", this.host, openTrig);
    else if (page === "visualMath") renderVisualMathSettingsPage(container, this.host);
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
    this.activeDetail = null;
    this.activePage = "home";
  }
}
