import { Extension, StateEffect, StateEffectType } from "@codemirror/state";
import * as obsidianApi from "obsidian";
import { Command, Notice, Platform, Plugin, Scope, moment } from "obsidian";
import { createAutoParenSizeExtension } from "./editor/autoDelim";
import {
  createBlockMathPreviewExtension,
  refreshBlockMathPreviewEffect,
} from "./editor/blockMathPreview";
import {
  createEditorHostContextExtension,
  resolveActiveEditorView,
} from "./editor/editorHostContext";
import {
  buildScopedRefreshEffects,
  createLiveEditorViewRegistry,
  createSerialAsyncQueue,
  EditorRefreshScope,
} from "./editor/editorRefresh";
import {
  createInlineMathPreviewExtension,
  refreshInlineMathPreviewEffect,
} from "./editor/inlineMathPreview";
import { clearMathJaxCache } from "./editor/mathJaxCache";
import { createMathNormalizationExtension } from "./editor/mathNormalization";
import { emptyInlinePairField } from "./editor/mathRegion";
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
import { createTabstopExtension } from "./editor/tabstopField";
import { createVimModeExtension } from "./editor/vimMode";
import {
  VISUAL_PROXY_CLASS,
  VisualKeymapScopeManager,
} from "./editor/visual/visualEditorFocusBridge";
import { executeVisualDeleteSelectionIfInsideMath } from "./editor/visual/visualSelectionActions";
import { shouldBypassObsidianRootScope } from "./editor/visual/visualKeyboardController";
import {
  createVisualMathExtension,
  isVisualProxyComposing,
  refreshVisualMathEffect,
} from "./editor/visual/visualMathField";
import { isVisualMathActive } from "./editor/visual/visualRegionLocator";
import { Locale, resolveAppLocale, setLocale, t } from "./i18n";
import { I18nKey } from "./i18n/types";
import { DEFAULT_PLUGIN_SETTINGS, PluginSettings } from "./input/types";
import {
  EphemeralProfileController,
  EphemeralProfileRequest,
  EphemeralProfileStatus,
} from "./settings/ephemeralProfile";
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
  blockMathPreview: refreshBlockMathPreviewEffect,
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

export interface RegisteredCommandEntry {
  readonly command: Pick<Command, "name">;
  readonly nameKey: I18nKey;
}

export function formatPrefixedCommandName(pluginName: string, commandName: string): string {
  return pluginName ? `${pluginName}: ${commandName}` : commandName;
}

export function refreshRegisteredCommandNames(
  entries: readonly RegisteredCommandEntry[],
  pluginName: string,
  translate: (key: I18nKey) => string = t
): void {
  for (const entry of entries) {
    entry.command.name = formatPrefixedCommandName(pluginName, translate(entry.nameKey));
  }
}

export default class StructLatexPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS };
  ruleStore!: RuleStore;
  triggerStore!: TriggerStore;
  private editorExtensions: Extension[] = [];
  private readonly registeredCommands: RegisteredCommandEntry[] = [];
  private readonly liveViews = createLiveEditorViewRegistry();
  private unloaded = false;
  private ephemeralProfile: EphemeralProfileController | null = null;
  private visualKeymapManager: VisualKeymapScopeManager<Scope> | null = null;
  private readonly enqueueSave = createSerialAsyncQueue();
  private lastJsErrorAt = 0;

  syncLocale(): Locale {
    const locale = resolveAppLocale(this.settings.language, detectObsidianLanguage());
    setLocale(locale);
    return locale;
  }

  private syncLocaleAndCommandNames(): Locale {
    const locale = this.syncLocale();
    refreshRegisteredCommandNames(this.registeredCommands, this.manifest.name);
    return locale;
  }

  async onLanguageUpdated(): Promise<void> {
    if (this.unloaded) return;
    const locale = this.syncLocaleAndCommandNames();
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
    this.unloaded = false;
    await this.loadSettings();
    if (this.unloaded) return;
    const activeLocale = this.syncLocale();

    this.ruleStore = new RuleStore(this.app, this.manifest);
    this.triggerStore = new TriggerStore(this.app, this.manifest);
    this.ephemeralProfile = new EphemeralProfileController({
      settings: this.settings,
      ruleStore: this.ruleStore,
      triggerStore: this.triggerStore,
      onProfileChanged: () => {
        if (this.unloaded) return;
        this.syncLocaleAndCommandNames();
        this.onSpecialSettingsChanged();
      },
    });

    const [{ loadError }, { loadError: trigErr }] = await Promise.all([
      this.ruleStore.load(activeLocale),
      this.triggerStore.load(),
    ]);
    if (this.unloaded) return;
    if (loadError) new Notice(t("notice.loadError", { err: loadError }));
    if (trigErr) new Notice(t("notice.loadError", { err: trigErr }));

    this.setupEditorExtensions();
    this.registerCommands();
    this.addSettingTab(new StructLatexSettingTab(this.app, this));
  }

  private setupEditorExtensions(): void {
    const jumpOptionsList: SmartJumpOptions[] = JUMP_FEATURE_CONFIGS.map((cfg) => ({
      mode: cfg.mode,
      defaultKeybind: DEFAULT_PLUGIN_SETTINGS[cfg.keybindKey],
      isEnabled: () => this.settings[cfg.enabledKey],
      getKeybind: () => this.settings[cfg.keybindKey],
      getTriggerRules: () => this.triggerStore.getCompiled(cfg.category),
      getHelpers: () => this.ruleStore.getCompiled().helpers,
      getParseAmbiguousBars: () => this.settings.parseAmbiguousBars,
      isMac: Platform.isMacOS,
      onJsError: (rule, message) => this.notifyJsError(rule.name, message),
    }));

    const backspaceOptions: SmartBackspaceOptions = {
      isEnabled: () => this.settings.smartBackspaceEnabled,
      getKeybind: () => this.settings.smartBackspaceKey,
      getTriggerRules: () => this.triggerStore.getCompiled("delete"),
      getHelpers: () => this.ruleStore.getCompiled().helpers,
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
      this.liveViews.extension,
      createEditorHostContextExtension(),
      createVimModeExtension(),
      emptyInlinePairField,
      createSmartInputKeydownExtension(smartInputProvider),
      createTabstopExtension(),
      ...jumpOptionsList.map((opts) => createSmartJumpExtension(opts)),
      createSmartBackspaceExtension(backspaceOptions),
      createSmartInputTextExtension(smartInputProvider),
      createMathNormalizationExtension({
        getConfig: () => this.settings,
        getParseAmbiguousBars: () => this.settings.parseAmbiguousBars,
        isVisualEnabled: () => this.settings.visualMathEnabled,
      }),
      createVisualMathExtension({
        isEnabled: () => this.settings.visualMathEnabled,
        isArrowEntryEnabled: () => this.settings.visualMathArrowEntry,
        getNormalizationConfig: () => this.settings,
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
        getConfig: () => this.settings,
      }),
      createBlockMathPreviewExtension({
        getConfig: () => this.settings,
      })
    );

    this.registerEditorExtension(this.editorExtensions);
  }

  private registerCommands(): void {
    this.registeredCommands.length = 0;
    for (const cfg of JUMP_FEATURE_CONFIGS) {
      const command = this.addCommand({
        id: cfg.cmdId,
        name: t(cfg.cmdNameKey),
        icon: cfg.icon,
        editorCallback: (editor) => {
          if (!this.settings[cfg.enabledKey]) return;
          const cm = resolveActiveEditorView(editor);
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
      this.registeredCommands.push({ command, nameKey: cfg.cmdNameKey });
    }

    const backspaceCmd = this.addCommand({
      id: SMART_BACKSPACE_COMMAND_ID,
      name: t("command.smartBackspace"),
      icon: "lucide-delete",
      editorCallback: (editor) => {
        if (!this.settings.smartBackspaceEnabled) return;
        const cm = resolveActiveEditorView(editor);
        if (!cm) return;
        const visualActive = isVisualMathActive(cm.state);
        if (cm.composing || (visualActive && isVisualProxyComposing(cm))) return;
        if (
          visualActive &&
          executeVisualDeleteSelectionIfInsideMath(cm, this.settings.parseAmbiguousBars)
        ) {
          return;
        }
        executeSmartBackspace(cm, this.settings.parseAmbiguousBars, visualActive);
      },
    });
    this.registeredCommands.push({ command: backspaceCmd, nameKey: "command.smartBackspace" });
  }

  onSpecialSettingsChanged(scopes?: readonly EditorRefreshScope[]): void {
    if (this.unloaded) return;
    const effects = buildEditorRefreshEffects(scopes);
    this.liveViews.dispatchEffects(effects);
  }

  private requireEphemeralProfile(): EphemeralProfileController {
    if (!this.ephemeralProfile) {
      throw new Error("Ephemeral profile controller is not initialized.");
    }
    return this.ephemeralProfile;
  }

  applyEphemeralProfile(request?: EphemeralProfileRequest): EphemeralProfileStatus {
    return this.requireEphemeralProfile().apply(request);
  }

  patchEphemeralSettings(patch: Partial<PluginSettings>): EphemeralProfileStatus {
    return this.requireEphemeralProfile().patchSettings(patch);
  }

  clearEphemeralProfile(): EphemeralProfileStatus {
    return this.requireEphemeralProfile().clear();
  }

  getEphemeralProfileStatus(): EphemeralProfileStatus {
    return this.requireEphemeralProfile().getStatus();
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<PluginSettings> | null;
    this.settings = normalizePluginSettings(loaded);
  }

  saveSettings(): Promise<void> {
    if (this.unloaded || this.ephemeralProfile?.isActive()) return Promise.resolve();
    const snapshot: PluginSettings = { ...this.settings };
    return this.enqueueSave(async () => {
      if (this.unloaded || this.ephemeralProfile?.isActive()) return;
      await this.saveData(snapshot);
    });
  }

  private getVisualKeymapManager(): VisualKeymapScopeManager<Scope> {
    if (!this.visualKeymapManager) {
      this.visualKeymapManager = new VisualKeymapScopeManager(this.app.keymap, () => {
        const scope = new Scope(this.app.scope);
        scope.register(null, null, (event) => {
          const target = event.target as HTMLElement | null;
          if (!target?.classList?.contains(VISUAL_PROXY_CLASS)) return undefined;
          return shouldBypassObsidianRootScope(event, Platform.isMacOS) ? true : undefined;
        });
        return scope;
      });
    }
    return this.visualKeymapManager;
  }

  private syncVisualKeymapScope(focused: boolean, ownerDoc?: Document): void {
    this.getVisualKeymapManager().sync(focused, ownerDoc);
  }

  onunload(): void {
    this.unloaded = true;
    this.ephemeralProfile?.clear({ silent: true });
    this.syncLocale();
    this.ephemeralProfile = null;
    this.visualKeymapManager?.pop();
    this.liveViews.clear();
    this.registeredCommands.length = 0;
    clearMathJaxCache();
    this.editorExtensions.length = 0;
  }
}
