import { Extension, StateEffect, StateEffectType } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as obsidianApi from "obsidian";
import { editorInfoField, MarkdownView, Notice, Platform, Plugin, Scope, moment } from "obsidian";
import { createAutoParenSizeExtension } from "./editor/autoDelim";
import {
  buildScopedRefreshEffects,
  createSerialAsyncQueue,
  EditorRefreshScope,
} from "./editor/editorRefresh";
import {
  createInlineMathPreviewExtension,
  refreshInlineMathPreviewEffect,
} from "./editor/inlineMathPreview";
import { clearMathJaxCache } from "./editor/mathJaxCache";
import { createOddBarHighlightExtension, refreshOddBarsEffect } from "./editor/oddBarHighlight";
import {
  createRainbowBracketsExtension,
  refreshRainbowBracketsEffect,
} from "./editor/rainbowBrackets";
import {
  createSmartBackspaceExtension,
  executeSmartBackspace,
  SmartBackspaceOptions,
} from "./editor/smartBackspace";
import {
  createSmartInputKeydownExtension,
  createSmartInputTextExtension,
  SmartInputProvider,
} from "./editor/smartInput";
import { createSmartJumpExtension, executeSmartJump, SmartJumpOptions } from "./editor/smartJump";
import {
  VISUAL_PROXY_CLASS,
  VisualEditorFocusBridge,
} from "./editor/visual/visualEditorFocusBridge";
import { executeVisualDeleteSelectionIfInsideMath } from "./editor/visual/visualEditSession";
import { shouldBypassObsidianRootScope } from "./editor/visual/visualKeyboardController";
import {
  createVisualMathExtension,
  refreshVisualMathEffect,
} from "./editor/visual/visualMathField";
import { isVisualMathActive } from "./editor/visual/visualRegionLocator";
import { Locale, resolveAppLocale, setLocale, t } from "./i18n";
import { DEFAULT_PLUGIN_SETTINGS, PluginSettings } from "./input/types";
import { RuleStore } from "./settings/ruleStore";
import {
  JUMP_FEATURE_CONFIGS,
  normalizePluginSettings,
  SMART_BACKSPACE_COMMAND_ID,
} from "./settings/settingsNormalizer";
import { StructLatexSettingTab } from "./settings/settingTab";
import { TriggerStore } from "./settings/triggerStore";

const REFRESH_EFFECT_BY_SCOPE: Readonly<Record<EditorRefreshScope, StateEffectType<null>>> = {
  oddBars: refreshOddBarsEffect,
  rainbowBrackets: refreshRainbowBracketsEffect,
  inlineMathPreview: refreshInlineMathPreviewEffect,
  visualMath: refreshVisualMathEffect,
};

export function buildEditorRefreshEffects(
  scopes?: readonly EditorRefreshScope[]
): StateEffect<null>[] {
  return buildScopedRefreshEffects(REFRESH_EFFECT_BY_SCOPE, scopes);
}

export function detectObsidianLanguage(): string {
  const maybeGetLang = (obsidianApi as { getLanguage?: () => string }).getLanguage;
  if (typeof maybeGetLang === "function") {
    const lang = maybeGetLang();
    if (lang) return lang;
  }
  return moment?.locale?.() || "en";
}

export default class StructLatexPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS };
  ruleStore!: RuleStore;
  triggerStore!: TriggerStore;
  private editorExtensions: Extension[] = [];
  private visualFocusBridge = new VisualEditorFocusBridge();
  private visualKeymapScope: Scope | null = null;
  private visualKeymapScopePushed = false;
  private visualKeymapScopeWin: Window | null = null;
  private readonly enqueueSave = createSerialAsyncQueue();
  private lastJsErrorAt = 0;

  syncLocale(): Locale {
    const locale = resolveAppLocale(this.settings.language, detectObsidianLanguage());
    setLocale(locale);
    return locale;
  }

  async onLanguageUpdated(): Promise<void> {
    const locale = this.syncLocale();
    await this.ruleStore.syncRulesForLocale(locale);
  }

  private notifyJsError(name: string, message: string): void {
    const now = Date.now();
    if (now - this.lastJsErrorAt > 4000) {
      this.lastJsErrorAt = now;
      new Notice(t("notice.jsError", { name, message }));
    }
  }

  async onload(): Promise<void> {
    await this.loadSettings();
    const activeLocale = this.syncLocale();

    this.ruleStore = new RuleStore(this.app, this.manifest);
    this.triggerStore = new TriggerStore(this.app, this.manifest);

    const [{ loadError }, { loadError: trigErr }] = await Promise.all([
      this.ruleStore.load(activeLocale),
      this.triggerStore.load(),
    ]);
    if (loadError) new Notice(t("notice.loadError", { err: loadError }));
    if (trigErr) new Notice(t("notice.loadError", { err: trigErr }));

    this.setupEditorExtensions();
    this.registerCommands();
    this.registerFocusBridgeEvents();
    this.addSettingTab(new StructLatexSettingTab(this.app, this));
  }

  private setupEditorExtensions(): void {
    const jumpOptionsList: SmartJumpOptions[] = JUMP_FEATURE_CONFIGS.map((cfg) => ({
      mode: cfg.mode,
      defaultKeybind: DEFAULT_PLUGIN_SETTINGS[cfg.keybindKey],
      isEnabled: () => this.settings[cfg.enabledKey],
      getKeybind: () => this.settings[cfg.keybindKey],
      getTriggerRules: () => this.triggerStore.getCompiled(cfg.category),
      getParseAmbiguousBars: () => this.settings.parseAmbiguousBars,
      isMac: Platform.isMacOS,
      onJsError: (rule, message) => this.notifyJsError(rule.name, message),
    }));

    const backspaceOptions: SmartBackspaceOptions = {
      isEnabled: () => this.settings.smartBackspaceEnabled,
      getKeybind: () => this.settings.smartBackspaceKey,
      getTriggerRules: () => this.triggerStore.getCompiled("delete"),
      getParseAmbiguousBars: () => this.settings.parseAmbiguousBars,
      isMac: Platform.isMacOS,
      onJsError: (rule, message) => this.notifyJsError(rule.name, message),
    };

    const smartInputProvider: SmartInputProvider = {
      isEnabled: () => this.settings.smartInputEnabled,
      getCompiledRules: () => this.ruleStore.getCompiled(),
      getDialect: () => this.settings.outputDialect,
      getParseAmbiguousBars: () => this.settings.parseAmbiguousBars,
      isMac: Platform.isMacOS,
      onJsError: (rule, message) => this.notifyJsError(rule.name, message),
    };

    this.editorExtensions.push(
      createSmartInputKeydownExtension(smartInputProvider),
      ...jumpOptionsList.map((opts) => createSmartJumpExtension(opts)),
      createSmartBackspaceExtension(backspaceOptions),
      createSmartInputTextExtension(smartInputProvider),
      createVisualMathExtension({
        isEnabled: () => this.settings.visualMathEnabled,
        isArrowEntryEnabled: () => this.settings.visualMathArrowEntry,
        ensureFocusBridge: (view) => {
          const editor = view.state.field(editorInfoField, false)?.editor;
          this.visualFocusBridge.attachToEditor(editor);
        },
        onProxyFocusChanged: (focused, ownerDoc) => {
          this.syncVisualKeymapScope(focused, ownerDoc);
        },
        bridgeConfig: {
          getParseAmbiguousBars: () => this.settings.parseAmbiguousBars,
          isMac: Platform.isMacOS,
          isMobile: Platform.isMobile,
          isSmartJumpTriggerDisabled: () => this.settings.visualMathDisableSmartJumpTriggers,
          smartInput: smartInputProvider,
          smartJumps: jumpOptionsList,
          smartBackspace: backspaceOptions,
        },
      }),
      createAutoParenSizeExtension({
        getMode: () => this.settings.autoSizeParens,
        getParseAmbiguousBars: () => this.settings.parseAmbiguousBars,
      }),
      createOddBarHighlightExtension({
        isEnabled: () => this.settings.parseAmbiguousBars,
      }),
      createRainbowBracketsExtension({
        isEnabled: () => this.settings.rainbowBracketsEnabled,
        getColors: () => this.settings.rainbowBracketColors,
        getParseAmbiguousBars: () => this.settings.parseAmbiguousBars,
      }),
      createInlineMathPreviewExtension({
        getPosition: () => this.settings.inlineMathPreview,
      })
    );

    this.registerEditorExtension(this.editorExtensions);
  }

  private registerCommands(): void {
    for (const cfg of JUMP_FEATURE_CONFIGS) {
      this.addCommand({
        id: cfg.cmdId,
        name: t(cfg.cmdNameKey),
        icon: cfg.icon,
        editorCallback: (editor) => {
          if (!this.settings[cfg.enabledKey]) return;
          const cm = (editor as unknown as { cm?: EditorView })?.cm;
          if (cm) {
            executeSmartJump(
              cm,
              this.settings.parseAmbiguousBars,
              cfg.mode,
              isVisualMathActive(cm.state)
            );
          }
        },
      });
    }

    this.addCommand({
      id: SMART_BACKSPACE_COMMAND_ID,
      name: t("command.smartBackspace"),
      icon: "lucide-delete",
      editorCallback: (editor) => {
        if (!this.settings.smartBackspaceEnabled) return;
        const cm = (editor as unknown as { cm?: EditorView })?.cm;
        if (!cm) return;
        const visualActive = isVisualMathActive(cm.state);
        if (
          visualActive &&
          executeVisualDeleteSelectionIfInsideMath(cm, this.settings.parseAmbiguousBars)
        ) {
          return;
        }
        executeSmartBackspace(cm, this.settings.parseAmbiguousBars, visualActive);
      },
    });
  }

  private registerFocusBridgeEvents(): void {
    const attachFocusBridge = (): void => {
      if (this.visualFocusBridge.attachToEditor(this.app.workspace.activeEditor?.editor)) return;
      this.app.workspace.iterateAllLeaves((leaf) => {
        if (leaf.view instanceof MarkdownView) {
          this.visualFocusBridge.attachToEditor(leaf.view.editor);
        }
      });
    };

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf?.view instanceof MarkdownView) {
          this.visualFocusBridge.attachToEditor(leaf.view.editor);
        }
      })
    );

    this.app.workspace.onLayoutReady(() => {
      attachFocusBridge();
    });
  }

  onSpecialSettingsChanged(scopes?: readonly EditorRefreshScope[]): void {
    const effects = buildEditorRefreshEffects(scopes);
    if (effects.length === 0) return;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (!(leaf.view instanceof MarkdownView)) return;
      const cm = (leaf.view.editor as unknown as { cm?: EditorView })?.cm;
      cm?.dispatch({ effects });
    });
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<PluginSettings> | null;
    this.settings = normalizePluginSettings(loaded);
  }

  saveSettings(): Promise<void> {
    return this.enqueueSave(() => this.saveData(this.settings));
  }

  private popVisualKeymapScope(): void {
    if (!this.visualKeymapScopePushed || !this.visualKeymapScope) return;
    this.app.keymap.popScope(this.visualKeymapScope);
    this.visualKeymapScopePushed = false;
    this.visualKeymapScopeWin = null;
  }

  private syncVisualKeymapScope(focused: boolean, ownerDoc?: Document): void {
    if (!focused) {
      if (ownerDoc?.activeElement?.classList?.contains(VISUAL_PROXY_CLASS)) return;
      this.popVisualKeymapScope();
      return;
    }

    if (!this.visualKeymapScope) {
      this.visualKeymapScope = new Scope(this.app.scope);
      this.visualKeymapScope.register(null, null, (event) => {
        const target = event.target as HTMLElement | null;
        if (!target?.classList?.contains(VISUAL_PROXY_CLASS)) return undefined;
        return shouldBypassObsidianRootScope(event, Platform.isMacOS) ? true : undefined;
      });
    }
    const targetWin = ownerDoc?.defaultView ?? window;
    if (this.visualKeymapScopePushed && this.visualKeymapScopeWin !== targetWin) {
      this.popVisualKeymapScope();
    }
    if (!this.visualKeymapScopePushed) {
      this.app.keymap.pushScope(this.visualKeymapScope);
      this.visualKeymapScopePushed = true;
      this.visualKeymapScopeWin = targetWin;
    }
  }

  onunload(): void {
    this.popVisualKeymapScope();
    clearMathJaxCache();
    this.visualFocusBridge.uninstall();
    this.editorExtensions.length = 0;
  }
}
