import { createHash } from "crypto";
import { existsSync, readFileSync, statSync } from "fs";
import { join } from "path";
import {
  CONFLICT_PLUGIN_IDS,
  DEFAULT_VAULT_PATH,
  PLUGIN_ID,
  ROOT_DIR,
  SANDBOX_NOTE,
  isAllowedVaultPath,
  normalizeVaultPath,
} from "./config.mjs";

export function buildVaultGuardSnippet(allowedPath = DEFAULT_VAULT_PATH) {
  const expected = normalizeVaultPath(allowedPath);
  const safeExpected = JSON.stringify(expected);
  const safeDisplay = JSON.stringify(String(allowedPath || ""));
  return `
    const __app = window.app;
    if (!__app || !__app.vault) throw new Error("VAULT_GUARD_BLOCKED: Obsidian app not ready");
    const __vaultPath = String(__app.vault.adapter?.basePath || "").trim();
    const __norm = __vaultPath
      .replace(/\\\\/g, "/")
      .replace(/\\/+/g, "/")
      .replace(/\\/+$/, "")
      .toLowerCase();
    if (!${safeExpected} || !__norm || __norm !== ${safeExpected}) {
      throw new Error("VAULT_GUARD_BLOCKED: 当前仓库不是允许的测试库 " + ${safeDisplay} + " (actual=" + __vaultPath + ")");
    }
  `;
}

export function withVaultGuard(body, { async = false, allowedPath = DEFAULT_VAULT_PATH } = {}) {
  const prefix = async ? "(async () => {" : "(() => {";
  return `${prefix}
    ${buildVaultGuardSnippet(allowedPath)}
    ${body}
  })()`;
}

export async function assertAllowedVault(cdp, allowedPath = DEFAULT_VAULT_PATH) {
  return cdp.evalJs(withVaultGuard("return { allowed: true };", { allowedPath }));
}

/**
 * Bounded paint-wait helper: awaits two rAF ticks when visible, or falls back
 * after `fallbackMs` so occluded/backgrounded Electron windows never hang CDP.
 */
const WAIT_PAINT_SNIPPET = `
  const __waitPaint = (fallbackMs = 80) => new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    const timer = setTimeout(finish, fallbackMs);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); finish(); }));
  });
`;

export function getFileStatSummary(filePath) {
  if (!existsSync(filePath)) return null;
  const st = statSync(filePath);
  const sha256 = createHash("sha256").update(readFileSync(filePath)).digest("hex");
  return { size: st.size, sha256, mtimeMs: Math.round(st.mtimeMs), mtime: st.mtime.toISOString() };
}

export async function probeHealth(cdp, { rootDir = ROOT_DIR } = {}) {
  const info = await cdp.evalJs(`(() => {
    const app = window.app;
    const vaultPath = String(app?.vault?.adapter?.basePath || "");
    const vaultName = String(app?.vault?.getName?.() || "");
    const pluginId = ${JSON.stringify(PLUGIN_ID)};
    const plugin = app?.plugins?.plugins?.[pluginId] || null;
    const enabledPlugins = Array.from(app?.plugins?.enabledPlugins || []);
    const activeLeaf = app?.workspace?.activeLeaf || null;
    const viewState = activeLeaf?.getViewState?.() || null;
    const conflicts = ${JSON.stringify(CONFLICT_PLUGIN_IDS)}.filter((id) => enabledPlugins.includes(id));
    return {
      vaultName,
      vaultPath,
      layoutReady: Boolean(app?.workspace?.layoutReady),
      pluginLoaded: Boolean(plugin),
      pluginVersion: plugin?.manifest?.version || null,
      ephemeralProfileActive: Boolean(plugin?.getEphemeralProfileStatus?.()?.active),
      enabledPlugins,
      conflictPlugins: conflicts,
      hasEasyTypingConflict: conflicts.includes("easy-typing-obsidian"),
      activeFile: app?.workspace?.getActiveFile?.()?.path || null,
      activeMode: viewState?.type === "markdown"
        ? (viewState.state?.source ? "source" : "live")
        : (viewState?.type || null),
      isMobile: Boolean(app?.isMobile),
      openModals: document.querySelectorAll(".modal-container").length,
      activeElement: {
        tag: document.activeElement?.tagName?.toLowerCase() || null,
        className: String(document.activeElement?.className || "").slice(0, 80),
      },
    };
  })()`);

  const repoMain = getFileStatSummary(join(rootDir, "main.js"));
  const vaultMain = info.vaultPath
    ? getFileStatSummary(join(info.vaultPath, ".obsidian", "plugins", PLUGIN_ID, "main.js"))
    : null;

  return {
    ...info,
    vaultAllowed: isAllowedVaultPath(info.vaultPath),
    artifact: {
      repoMain,
      vaultMain,
      inSync: Boolean(repoMain && vaultMain && repoMain.sha256 === vaultMain.sha256),
    },
  };
}

export async function probeReloadPlugin(cdp) {
  return cdp.evalJs(withVaultGuard(`
    ${WAIT_PAINT_SNIPPET}
    const id = ${JSON.stringify(PLUGIN_ID)};
    const pm = window.app.plugins;
    await pm.disablePlugin(id);
    await new Promise((r) => setTimeout(r, 80));
    await pm.enablePlugin(id);
    await __waitPaint(100);
    const plugin = pm.plugins?.[id];
    if (!plugin) throw new Error("插件重载后未出现在 app.plugins.plugins 中");
    return {
      reloaded: true,
      pluginId: id,
      version: plugin.manifest?.version || null,
      enabledCount: pm.enabledPlugins ? pm.enabledPlugins.size : 0,
    };
  `, { async: true }));
}

export async function probeEval(cdp, expr) {
  const code = String(expr || "").trim();
  if (!code) throw new Error("eval 表达式不能为空");
  return cdp.evalJs(withVaultGuard(`return await (${code});`, { async: true }));
}

export async function probeSetSandbox(
  cdp,
  { text, anchor = null, head = null, mode = "live", notePath = SANDBOX_NOTE, settleMs = 220 }
) {
  const payload = JSON.stringify({ text, anchor, head, mode, notePath, settleMs });
  return cdp.evalJs(withVaultGuard(`
    ${WAIT_PAINT_SNIPPET}
    const opts = ${payload};
    const app = window.app;
    const vault = app.vault;
    const existing = vault.getAbstractFileByPath(opts.notePath);
    let file;
    if (existing) {
      await vault.modify(existing, opts.text);
      file = existing;
    } else {
      file = await vault.create(opts.notePath, opts.text);
    }

    let targetLeaf = null;
    app.workspace.iterateAllLeaves((leaf) => {
      if (!targetLeaf && leaf.view?.file?.path === opts.notePath) targetLeaf = leaf;
    });
    if (!targetLeaf) {
      targetLeaf = app.workspace.getLeaf(false);
    }
    await targetLeaf.openFile(file, { active: true });

    const viewState = targetLeaf.getViewState();
    if (opts.mode === "reading") {
      await targetLeaf.setViewState({ ...viewState, type: "markdown", state: { ...viewState.state, mode: "preview" } });
    } else {
      const source = opts.mode === "source";
      await targetLeaf.setViewState({ ...viewState, type: "markdown", state: { ...viewState.state, mode: "source", source } });
    }
    app.workspace.setActiveLeaf(targetLeaf, { focus: false });

    let cm = null;
    if (opts.mode !== "reading") {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        cm = targetLeaf.view?.editor?.cm || null;
        if (cm && cm.state && cm.contentDOM) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      if (!cm) {
        throw new Error("沙盒编辑器 CM6 实例未就绪");
      }
    }

    if (cm) {
      const currentText = cm.state.doc.toString();
      const hasSel = typeof opts.anchor === "number" && typeof opts.head === "number";
      const clamp = (n) => Math.max(0, Math.min(opts.text.length, n));
      if (currentText !== opts.text) {
        cm.dispatch({
          changes: { from: 0, to: currentText.length, insert: opts.text },
          selection: hasSel ? { anchor: clamp(opts.anchor), head: clamp(opts.head) } : undefined,
        });
      } else if (hasSel) {
        cm.dispatch({
          selection: { anchor: clamp(opts.anchor), head: clamp(opts.head) },
        });
      }
      // Do not call window.focus() so we never steal desktop foreground focus or pointer.
      cm.contentDOM.focus({ preventScroll: true });
    }

    await __waitPaint(80);
    await new Promise((r) => setTimeout(r, opts.settleMs));
    await __waitPaint(80);
    return {
      ok: true,
      notePath: opts.notePath,
      mode: opts.mode,
      length: cm ? cm.state.doc.length : opts.text.length,
    };
  `, { async: true }));
}

export async function probeCleanSandbox(cdp, { notePath = SANDBOX_NOTE } = {}) {
  return cdp.evalJs(withVaultGuard(`
    const app = window.app;
    const targetPath = ${JSON.stringify(notePath)};
    const leavesToClose = [];
    app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view?.file?.path === targetPath) {
        leavesToClose.push(leaf);
      }
    });
    for (const leaf of leavesToClose) {
      leaf.detach();
    }
    const closedLeaves = leavesToClose.length;
    const file = app.vault.getAbstractFileByPath(targetPath);
    let deleted = false;
    if (file) {
      await app.vault.delete(file, true);
      deleted = true;
    }
    return { ok: true, notePath: targetPath, closedLeaves, deleted };
  `, { async: true }));
}

export async function probeInspect(cdp, { includeSyntax = true } = {}) {
  return cdp.evalJs(withVaultGuard(`
    const app = window.app;
    const plugin = app?.plugins?.plugins?.[${JSON.stringify(PLUGIN_ID)}] || null;
    const activeLeaf = app?.workspace?.activeLeaf || null;
    const view = activeLeaf?.view || null;
    const cm = view?.editor?.cm || null;
    const vs = activeLeaf?.getViewState?.() || null;
    const roundRect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 };
    };
    const isVisible = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const formatMarked = (src, a, h) => {
      const c = (n) => Math.max(0, Math.min(src.length, n));
      const ca = c(a), ch = c(h);
      if (ca === ch) return src.slice(0, ca) + "<|>" + src.slice(ca);
      const lo = Math.min(ca, ch), hi = Math.max(ca, ch);
      return src.slice(0, lo) + (ca <= ch ? "<[>" : "<]>") + src.slice(lo, hi) + (ca <= ch ? "<]>" : "<[>") + src.slice(hi);
    };

    const activeEl = document.activeElement;
    const focus = {
      activeTag: activeEl ? activeEl.tagName.toLowerCase() : null,
      activeClass: activeEl ? String(activeEl.className || "").slice(0, 120) : "",
      isProxyInput: Boolean(activeEl?.classList?.contains("sl-visual-proxy")),
      isCmContent: Boolean(activeEl?.classList?.contains("cm-content")),
    };

    let doc = null;
    let syntax = null;
    const root = cm?.dom || document.body;
    if (cm && cm.state) {
      const text = cm.state.doc.toString();
      const sel = cm.state.selection.main;
      const lineObj = cm.state.doc.lineAt(sel.head);
      doc = {
        length: text.length,
        text,
        marked: formatMarked(text, sel.anchor, sel.head),
        cursor: {
          from: sel.from, to: sel.to, anchor: sel.anchor, head: sel.head,
          line: lineObj.number, col: sel.head - lineObj.from, lineText: lineObj.text,
        },
      };
      if (${JSON.stringify(Boolean(includeSyntax))}) {
        const lineDom = cm.contentDOM.querySelector(".cm-activeLine") || null;
        const domTokens = lineDom
          ? Array.from(lineDom.querySelectorAll("span")).slice(0, 30).map((s) => ({
              cls: String(s.className || ""), text: (s.textContent || "").slice(0, 40),
            }))
          : [];
        syntax = { activeLineClass: lineDom ? String(lineDom.className || "") : null, domTokens };
      }
    }

    const activeWidgetEls = Array.from(root.querySelectorAll(".sl-visual-math"));
    const activeWidgets = activeWidgetEls.map((el) => ({
      kind: el.classList.contains("sl-visual-block") ? "block" : "inline",
      focused: el.classList.contains("is-focused"),
      hasSelection: el.classList.contains("has-selection"),
      hasDisplayMjx: Boolean(el.querySelector('mjx-container[display="true"]')),
      rect: roundRect(el),
    }));

    const caretEl = root.querySelector(".sl-visual-caret");
    let caret = null;
    if (caretEl) {
      const cs = getComputedStyle(caretEl);
      const r = caretEl.getBoundingClientRect();
      const lineEl = caretEl.closest(".cm-line");
      const lineH = lineEl ? parseFloat(getComputedStyle(lineEl).lineHeight) || lineEl.getBoundingClientRect().height : 0;
      const widgetEl = caretEl.closest(".sl-visual-math");
      const isInline = Boolean(widgetEl?.classList.contains("sl-visual-inline"));
      const heightRatio = lineH > 0 ? Math.round((r.height / lineH) * 100) / 100 : null;
      const widgetH = widgetEl ? widgetEl.getBoundingClientRect().height : 0;
      caret = {
        rect: roundRect(caretEl),
        cssVarX: cs.getPropertyValue("--sl-caret-x").trim(),
        cssVarY: cs.getPropertyValue("--sl-caret-y").trim(),
        cssVarH: cs.getPropertyValue("--sl-caret-h").trim(),
        lineHeight: Math.round(lineH * 10) / 10,
        heightRatio,
        isElongated: Boolean(
          (isInline && heightRatio !== null && heightRatio > 2.2) ||
          (widgetH > 0 && r.height > Math.max(widgetH * 1.4, 80))
        ),
      };
    }

    const nativeMathBlockEls = Array.from(root.querySelectorAll(".math-block"));
    const nativeMathBlocks = nativeMathBlockEls.map((el) => ({
      visible: isVisible(el),
      rect: roundRect(el),
    }));
    const visibleNativeEls = nativeMathBlockEls.filter((el, idx) => nativeMathBlocks[idx].visible);
    const isPairedDoubleRender = (widgetEl, nativeEl) => {
      const widgetLine = widgetEl.closest?.(".cm-line") || null;
      const nativeLine = nativeEl.closest?.(".cm-line") || null;
      if (widgetLine && nativeLine && widgetLine === nativeLine) return true;
      const widgetRoot = widgetEl.classList?.contains("sl-visual-block")
        ? widgetEl
        : (widgetLine || widgetEl);
      const nativeRoot = nativeEl.closest?.(".cm-embed-block, .cm-preview-code-block") || nativeEl;
      const isImmediateSibling =
        widgetRoot.nextElementSibling === nativeRoot ||
        widgetRoot.previousElementSibling === nativeRoot ||
        widgetRoot.nextElementSibling === nativeEl ||
        widgetRoot.previousElementSibling === nativeEl;
      if (cm && typeof cm.posAtDOM === "function") {
        try {
          const wPos = cm.posAtDOM(widgetEl);
          const nPos = cm.posAtDOM(nativeRoot);
          if (typeof wPos === "number" && typeof nPos === "number") {
            return wPos === nPos;
          }
        } catch {
          // Fall back to DOM adjacency
        }
      }
      return isImmediateSibling;
    };
    const doubleRenderDetected = activeWidgetEls.some((widgetEl, idx) => {
      const meta = activeWidgets[idx];
      const isBlockLike = meta.kind === "block" || (meta.kind === "inline" && meta.hasDisplayMjx);
      if (!isBlockLike || !isVisible(widgetEl)) return false;
      return visibleNativeEls.some((nativeEl) => isPairedDoubleRender(widgetEl, nativeEl));
    });

    const visual = {
      editorActive: Boolean(root.classList?.contains("sl-visual-active") || root.querySelector(".cm-editor.sl-visual-active")),
      editorBlockActive: Boolean(root.classList?.contains("sl-visual-block-active") || root.querySelector(".cm-editor.sl-visual-block-active")),
      activeWidgets,
      passiveInlineCount: root.querySelectorAll(".sl-passive-inline").length,
      passiveBlockCount: root.querySelectorAll(".sl-passive-block").length,
      caret,
      nativeMathBlocks,
      doubleRenderDetected,
      selectionRectCount: root.querySelectorAll(".sl-visual-sel-rect").length,
      actionPillVisible: Boolean(document.querySelector(".sl-visual-action-pill.is-visible")),
      inlinePreviewVisible: Boolean(document.querySelector(".struct-latex-inline-preview-tooltip")),
      blockPreviewVisible: Boolean(root.querySelector(".sl-block-preview")),
      previewCaretCount: document.querySelectorAll(".sl-preview-caret.is-positioned").length,
      previewSelRectCount: document.querySelectorAll(".sl-preview-sel-rect").length,
      rainbowCount: root.querySelectorAll(".struct-latex-rb").length,
      oddBarCount: root.querySelectorAll(".struct-latex-odd-bar").length,
    };

    const s = plugin?.settings || null;
    const settings = s ? {
      visualMathEnabled: s.visualMathEnabled,
      visualMathArrowEntry: s.visualMathArrowEntry,
      smartInputEnabled: s.smartInputEnabled,
      smartBackspaceEnabled: s.smartBackspaceEnabled,
      parseAmbiguousBars: s.parseAmbiguousBars,
      autoSizeParens: s.autoSizeParens,
      rainbowBracketsEnabled: s.rainbowBracketsEnabled,
      inlineMathPreview: s.inlineMathPreview,
      inlineMathPreviewOccupyLine: s.inlineMathPreviewOccupyLine,
      inlineMathPreviewAlign: s.inlineMathPreviewAlign,
      inlinePreviewCursorEnabled: s.inlinePreviewCursorEnabled,
      blockPreviewCursorEnabled: s.blockPreviewCursorEnabled,
      sourcePreviewTokenCaretMode: s.sourcePreviewTokenCaretMode,
      outputDialect: s.outputDialect,
    } : null;

    return {
      vault: String(app?.vault?.getName?.() || ""),
      file: app?.workspace?.getActiveFile?.()?.path || null,
      mode: vs?.type === "markdown" ? (vs.state?.mode === "preview" ? "reading" : (vs.state?.source ? "source" : "live")) : (vs?.type || null),
      isMobile: Boolean(app?.isMobile),
      doc,
      focus,
      visual,
      syntax,
      settings,
    };
  `));
}

export async function probeResolveRect(cdp, { selector, index = 0 }) {
  return cdp.evalJs(withVaultGuard(`
    const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
    const el = els[${Number(index) || 0}];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.left, y: r.top, width: r.width, height: r.height,
      cx: r.left + r.width / 2, cy: r.top + r.height / 2,
      count: els.length,
    };
  `));
}

export async function probeSettings(cdp, { patch = null } = {}) {
  const payload = JSON.stringify({ patch });
  return cdp.evalJs(withVaultGuard(`
    const plugin = window.app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    if (!plugin) throw new Error("struct-latex 插件未加载");
    const opts = ${payload};
    const previous = JSON.parse(JSON.stringify(plugin.settings || {}));
    if (opts.patch !== null && opts.patch !== undefined) {
      if (typeof opts.patch !== "object" || Array.isArray(opts.patch)) {
        throw new Error("settings patch 必须是普通对象");
      }
    }
    const hasPatch = Boolean(opts.patch && Object.keys(opts.patch).length > 0);
    if (hasPatch) {
      if (typeof plugin.patchEphemeralSettings !== "function") {
        throw new Error("当前插件版本不支持 patchEphemeralSettings，请重新构建并部署");
      }
      plugin.patchEphemeralSettings(opts.patch);
    }
    return {
      previous,
      current: JSON.parse(JSON.stringify(plugin.settings || {})),
      applied: hasPatch,
    };
  `));
}

export async function probeProfile(cdp, { profile = null, clear = false } = {}) {
  const payload = JSON.stringify({ profile, clear: Boolean(clear) });
  return cdp.evalJs(withVaultGuard(`
    const plugin = window.app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    if (!plugin) throw new Error("struct-latex 插件未加载");
    const opts = ${payload};
    if (opts.clear) {
      if (typeof plugin.clearEphemeralProfile !== "function") {
        throw new Error("当前插件版本不支持 clearEphemeralProfile，请重新构建并部署");
      }
      return plugin.clearEphemeralProfile();
    }
    if (opts.profile) {
      if (typeof plugin.applyEphemeralProfile !== "function") {
        throw new Error("当前插件版本不支持 applyEphemeralProfile，请重新构建并部署");
      }
      return plugin.applyEphemeralProfile(opts.profile);
    }
    if (typeof plugin.getEphemeralProfileStatus !== "function") {
      return { active: false, supported: false };
    }
    return plugin.getEphemeralProfileStatus();
  `));
}

export async function probeFreezeCaret(cdp, enable) {
  return cdp.evalJs(withVaultGuard(`
    const id = "sl-debug-freeze-caret";
    const existing = document.getElementById(id);
    if (${JSON.stringify(Boolean(enable))}) {
      if (!existing) {
        const st = document.createElement("style");
        st.id = id;
        st.textContent =
          ".sl-visual-math.is-focused .sl-visual-caret.sl-caret-blink, .sl-preview-stage.is-focused .sl-preview-caret.sl-caret-blink { animation: none !important; opacity: var(--sl-caret-opacity, 1) !important; }";
        document.head.appendChild(st);
      }
      return { frozen: true };
    }
    if (existing) existing.remove();
    return { frozen: false };
  `));
}
