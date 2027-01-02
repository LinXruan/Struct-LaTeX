import esbuild from "esbuild";
import { mkdirSync, readdirSync, rmdirSync, rmSync, statSync } from "fs";
import { isAbsolute, join, relative, resolve } from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

export function collectTestFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir).sort((a, b) => a.localeCompare(b))) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectTestFiles(full));
    } else if (entry.endsWith(".test.ts")) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Maps a test entry under `testsRoot` to a collision-free output path under `outRoot`,
 * preserving relative subdirectory hierarchy.
 */
export function resolveTestBundlePath(entry, outRoot, testsRoot = "tests") {
  const rel = relative(resolve(testsRoot), resolve(entry));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Test entry "${entry}" must reside inside "${testsRoot}"`);
  }
  return join(outRoot, rel.replace(/\.ts$/, ".mjs"));
}

/**
 * Generates an isolated temporary run directory so concurrent test runs never collide.
 */
export function createIsolatedRunDir(baseDir = ".tmp", pid = process.pid, now = Date.now()) {
  const rand = Math.random().toString(36).slice(2, 8);
  return join(baseDir, `run-${pid}-${now}-${rand}`);
}

const OBSIDIAN_TEST_STUB_SOURCE = `
import { StateField } from "@codemirror/state";
export const Platform = { isMacOS: false, isMobile: false, isDesktop: true };
export function setIcon(el, icon) {
  if (el && typeof el.setAttr === "function") el.setAttr("data-icon", icon);
}
export class Notice {
  constructor(message, timeout) {
    this.message = message;
    this.timeout = timeout;
    const onNotice = globalThis.__STRUCT_LATEX_ON_NOTICE__;
    if (typeof onNotice === "function") onNotice(message, timeout);
  }
}
export class Modal {
  constructor(app) {
    this.app = app;
    this.shouldRestoreSelection = true;
    const factory = globalThis.__STRUCT_LATEX_CREATE_MODAL_ELS__;
    const els = typeof factory === "function" ? factory(this) : null;
    this.modalEl = els?.modalEl ?? null;
    this.titleEl = els?.titleEl ?? null;
    this.contentEl = els?.contentEl ?? null;
  }
  open() { this.onOpen?.(); }
  close() { this.onClose?.(); }
}
export class Setting {
  constructor(containerEl) {
    this.containerEl = containerEl;
    const factory = globalThis.__STRUCT_LATEX_CREATE_SETTING__;
    if (typeof factory === "function") return factory(containerEl);
    this.settingEl = containerEl?.createDiv?.({ cls: "setting-item" }) ?? {};
    this.controlEl = this.settingEl?.createDiv?.({ cls: "setting-item-control" }) ?? {};
  }
  setName() { return this; }
  setDesc() { return this; }
  setClass() { return this; }
  setHeading() { return this; }
  addText(cb) {
    const inputEl = this.controlEl?.createEl?.("input", { type: "text" }) ?? {
      value: "",
      addClass() {},
      addEventListener() {},
    };
    const comp = {
      inputEl,
      setPlaceholder(p) { inputEl.placeholder = p; return this; },
      setValue(v) { inputEl.value = v; return this; },
      onChange(fn) {
        inputEl._onSettingChange = fn;
        return this;
      },
    };
    cb(comp);
    return this;
  }
  addToggle(cb) {
    const comp = {
      value: false,
      setValue(v) { this.value = v; return this; },
      onChange() { return this; },
    };
    cb(comp);
    return this;
  }
  addDropdown(cb) {
    const comp = {
      value: "",
      addOption() { return this; },
      setValue(v) { this.value = v; return this; },
      onChange() { return this; },
    };
    cb(comp);
    return this;
  }
  addButton(cb) {
    const btnEl = this.controlEl?.createEl?.("button", { type: "button" }) ?? {};
    const comp = {
      buttonEl: btnEl,
      setButtonText() { return this; },
      setCta() { return this; },
      setWarning() { return this; },
      onClick(fn) { btnEl.addEventListener?.("click", fn); return this; },
    };
    cb(comp);
    return this;
  }
}
export class Menu {
  addItem(cb) {
    cb({ setTitle() { return this; }, setIcon() { return this; }, setChecked() { return this; }, setWarning() { return this; }, onClick() { return this; } });
    return this;
  }
  addSeparator() { return this; }
  showAtMouseEvent() {}
  showAtPosition() {}
}
export class Component {
  load() {}
  unload() {}
}
export const MarkdownRenderer = {
  async render(_app, markdown, el) {
    const custom = globalThis.__STRUCT_LATEX_RENDER_MD__;
    if (typeof custom === "function") return custom(markdown, el);
    el?.setText?.(markdown);
  },
};
export class ToggleComponent {
  constructor(containerEl) {
    this.containerEl = containerEl;
    this.value = false;
    this.tooltip = "";
    this._onChange = null;
    this.toggleEl = containerEl?.createDiv?.({ cls: "checkbox-container" }) ?? null;
    if (this.toggleEl) {
      this.toggleEl._toggleComponent = this;
      this.toggleEl.addEventListener?.("click", () => {
        this.value = !this.value;
        this.toggleEl.toggleClass?.("is-enabled", this.value);
        return this._onChange?.(this.value);
      });
    }
  }
  setValue(v) {
    this.value = Boolean(v);
    this.toggleEl?.toggleClass?.("is-enabled", this.value);
    return this;
  }
  setTooltip(tip) {
    this.tooltip = tip;
    this.toggleEl?.setAttr?.("aria-label", tip);
    return this;
  }
  onChange(fn) {
    this._onChange = fn;
    return this;
  }
}
export class Plugin {}
export class PluginSettingTab {}
export class Scope { register() {} }
export class MarkdownView {}
export function loadMathJax() {
  const fn = globalThis.__STRUCT_LATEX_MATHJAX__?.loadMathJax;
  return typeof fn === "function" ? fn() : Promise.resolve();
}
export function renderMath(tex, display) {
  const fn = globalThis.__STRUCT_LATEX_MATHJAX__?.renderMath;
  if (typeof fn === "function") return fn(tex, display);
  const makeNode = () => ({ tex, display, querySelector() { return null; }, cloneNode: makeNode });
  return makeNode();
}
export function finishRenderMath() {
  const fn = globalThis.__STRUCT_LATEX_MATHJAX__?.finishRenderMath;
  return typeof fn === "function" ? fn() : Promise.resolve();
}
export const editorLivePreviewField = StateField.define({
  create: () => true,
  update: (value) => value,
});
export const editorInfoField = null;
export const moment = { locale: () => "en" };
export function getLanguage() { return "en"; }
`;

export function createObsidianTestStubPlugin() {
  return {
    name: "obsidian-test-stub",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({
        path: "obsidian",
        namespace: "obsidian-stub",
      }));
      build.onLoad({ filter: /.*/, namespace: "obsidian-stub" }, () => ({
        contents: OBSIDIAN_TEST_STUB_SOURCE,
        loader: "js",
        resolveDir: process.cwd(),
      }));
    },
  };
}

export async function runTests({ testsRoot = "tests", tmpBase = ".tmp", entries = null } = {}) {
  const testEntries = entries ?? collectTestFiles(testsRoot);
  if (!Array.isArray(testEntries) || testEntries.length === 0) {
    throw new Error(`No test files found under "${testsRoot}"`);
  }
  const runDir = createIsolatedRunDir(tmpBase);
  mkdirSync(runDir, { recursive: true });

  try {
    const outFiles = testEntries.map((entry) => resolveTestBundlePath(entry, runDir, testsRoot));
    await esbuild.build({
      entryPoints: testEntries,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node20",
      outdir: runDir,
      outbase: testsRoot,
      outExtension: { ".js": ".mjs" },
      loader: { ".md": "text" },
      plugins: [createObsidianTestStubPlugin()],
    });

    const result = spawnSync(process.execPath, ["--test", ...outFiles], {
      stdio: "inherit",
    });
    process.exitCode = result.status ?? 1;
    return process.exitCode;
  } finally {
    rmSync(runDir, { recursive: true, force: true });
    try {
      if (readdirSync(tmpBase).length === 0) {
        rmdirSync(tmpBase);
      }
    } catch {
      // Ignore if tmpBase was already removed or another run is using it
    }
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  await runTests();
}
