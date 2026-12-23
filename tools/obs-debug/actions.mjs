import { mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { sleep } from "./cdp.mjs";
import { SHOT_DIR } from "./config.mjs";
import { assertAllowedVault, buildVaultGuardSnippet, probeFreezeCaret } from "./probes.mjs";

const MODIFIER_BITS = {
  alt: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

const NAMED_KEYS = {
  tab: { key: "Tab", code: "Tab", vk: 9, text: "\t" },
  enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  del: { key: "Delete", code: "Delete", vk: 46 },
  escape: { key: "Escape", code: "Escape", vk: 27 },
  esc: { key: "Escape", code: "Escape", vk: 27 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  space: { key: " ", code: "Space", vk: 32, text: " " },
};

const PUNCT_MAP = {
  "`": { code: "Backquote", vk: 192 },
  "-": { code: "Minus", vk: 189 },
  "=": { code: "Equal", vk: 187 },
  "[": { code: "BracketLeft", vk: 219 },
  "]": { code: "BracketRight", vk: 221 },
  "\\": { code: "Backslash", vk: 220 },
  ";": { code: "Semicolon", vk: 186 },
  "'": { code: "Quote", vk: 222 },
  ",": { code: "Comma", vk: 188 },
  ".": { code: "Period", vk: 190 },
  "/": { code: "Slash", vk: 191 },
};

const SHIFT_PUNCT_BASE = {
  "~": "`",
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "-",
  "+": "=",
  "{": "[",
  "}": "]",
  "|": "\\",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
};

const EDIT_COMMANDS = {
  "ctrl+z": "undo",
  "cmd+z": "undo",
  "ctrl+y": "redo",
  "ctrl+shift+z": "redo",
  "cmd+shift+z": "redo",
  "ctrl+a": "selectAll",
  "cmd+a": "selectAll",
  "ctrl+c": "copy",
  "cmd+c": "copy",
  "ctrl+x": "cut",
  "cmd+x": "cut",
  "ctrl+v": "paste",
  "cmd+v": "paste",
};

/**
 * Parses a human-readable key spec (e.g. `Tab`, `Shift+Tab`, `Ctrl+Z`, `+`)
 * into CDP `Input.dispatchKeyEvent` parameters.
 */
export function parseKeySpec(spec) {
  const raw = String(spec || "");
  if (!raw) throw new Error("按键描述符不能为空");

  let modifiers = 0;
  let mainToken = raw;

  if (raw.length > 1 && raw.includes("+")) {
    const parts = raw.split("+");
    mainToken = parts.pop();
    if (mainToken === "") {
      // Handle e.g. `Ctrl++`
      mainToken = "+";
      parts.pop();
    }
    for (const part of parts) {
      const bit = MODIFIER_BITS[part.trim().toLowerCase()];
      if (!bit) throw new Error(`未知修饰键: "${part}" (spec="${raw}")`);
      modifiers |= bit;
    }
  }

  const lower = mainToken.toLowerCase();
  const named = NAMED_KEYS[lower];
  if (named) {
    const out = {
      key: named.key,
      code: named.code,
      windowsVirtualKeyCode: named.vk,
      modifiers,
    };
    const isPlain = (modifiers & (2 | 4 | 1)) === 0;
    if (named.text && isPlain && !(named.key === "Tab" && (modifiers & 8))) {
      out.text = named.text;
    }
    return out;
  }

  if (mainToken.length === 1) {
    const ch = mainToken;
    const isUpper = ch >= "A" && ch <= "Z";
    const isLower = ch >= "a" && ch <= "z";
    const isDigit = ch >= "0" && ch <= "9";
    const isCtrlOrMeta = (modifiers & (2 | 4)) !== 0;

    if (isUpper && !isCtrlOrMeta) modifiers |= MODIFIER_BITS.shift;
    let code = "";
    let vk = 0;

    if (isUpper || isLower) {
      const upper = ch.toUpperCase();
      code = `Key${upper}`;
      vk = upper.charCodeAt(0);
    } else if (isDigit) {
      code = `Digit${ch}`;
      vk = ch.charCodeAt(0);
    } else if (PUNCT_MAP[ch]) {
      code = PUNCT_MAP[ch].code;
      vk = PUNCT_MAP[ch].vk;
    } else if (SHIFT_PUNCT_BASE[ch]) {
      modifiers |= MODIFIER_BITS.shift;
      const base = SHIFT_PUNCT_BASE[ch];
      if (base >= "0" && base <= "9") {
        code = `Digit${base}`;
        vk = base.charCodeAt(0);
      } else {
        code = PUNCT_MAP[base].code;
        vk = PUNCT_MAP[base].vk;
      }
    } else {
      vk = ch.charCodeAt(0);
    }

    const out = { key: ch, code, windowsVirtualKeyCode: vk, modifiers };
    if (!isCtrlOrMeta && (modifiers & 1) === 0) {
      out.text = ch;
    }
    const comboKey = raw.toLowerCase();
    if (EDIT_COMMANDS[comboKey]) {
      out.commands = [EDIT_COMMANDS[comboKey]];
    }
    return out;
  }

  throw new Error(`无法识别的按键描述符: "${raw}"`);
}

async function dispatchKeysRaw(cdp, keySpecs, delayMs = 30) {
  const specs = Array.isArray(keySpecs) ? keySpecs : [keySpecs];
  for (const spec of specs) {
    const evt = parseKeySpec(spec);
    const hasPrintable = Boolean(evt.text && evt.text.length === 1 && evt.key.length === 1);
    await cdp.send("Input.dispatchKeyEvent", {
      type: hasPrintable ? "keyDown" : "rawKeyDown",
      key: evt.key,
      code: evt.code,
      windowsVirtualKeyCode: evt.windowsVirtualKeyCode,
      nativeVirtualKeyCode: evt.windowsVirtualKeyCode,
      modifiers: evt.modifiers,
      ...(evt.text ? { text: evt.text, unmodifiedText: evt.text } : {}),
      ...(evt.commands ? { commands: evt.commands } : {}),
    });
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: evt.key,
      code: evt.code,
      windowsVirtualKeyCode: evt.windowsVirtualKeyCode,
      nativeVirtualKeyCode: evt.windowsVirtualKeyCode,
      modifiers: evt.modifiers,
    });
    if (delayMs > 0) await sleep(delayMs);
  }
  await sleep(60);
  return { dispatched: specs.length };
}

export async function dispatchKeys(cdp, keySpecs, delayMs = 30) {
  await assertAllowedVault(cdp);
  return dispatchKeysRaw(cdp, keySpecs, delayMs);
}

export async function dispatchType(cdp, text, { keyByKey = false, delayMs = 15 } = {}) {
  await assertAllowedVault(cdp);
  const str = String(text ?? "");
  if (!keyByKey) {
    await cdp.send("Input.insertText", { text: str });
    await sleep(80);
    return { typed: str.length, mode: "insertText" };
  }
  for (const ch of str) {
    if (ch === "\n") {
      await dispatchKeysRaw(cdp, ["Enter"], delayMs);
    } else if (/^[\x20-\x7e]$/.test(ch)) {
      await dispatchKeysRaw(cdp, [ch], delayMs);
    } else {
      await cdp.send("Input.insertText", { text: ch });
      if (delayMs > 0) await sleep(delayMs);
    }
  }
  await sleep(80);
  return { typed: str.length, mode: "keyByKey" };
}

export async function dispatchIme(cdp, { composing = "", key = null, commit = null } = {}) {
  await assertAllowedVault(cdp);
  const comp = String(composing || "");
  await cdp.send("Input.imeSetComposition", {
    text: comp,
    selectionStart: comp.length,
    selectionEnd: comp.length,
  });
  await sleep(40);
  if (key) {
    await dispatchKeysRaw(cdp, [key], 20);
  }
  if (commit !== null && commit !== undefined) {
    await cdp.send("Input.imeSetComposition", {
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
    });
    if (String(commit).length > 0) {
      await cdp.send("Input.insertText", { text: String(commit) });
    }
  } else {
    await cdp.send("Input.imeSetComposition", {
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
    });
  }
  await sleep(80);
  return { ok: true, composing: comp, key: key || null, commit: commit ?? null };
}

export async function dispatchClick(
  cdp,
  { x, y, button = "left", clickCount = 1, modifiers = 0 }
) {
  await assertAllowedVault(cdp);
  const px = Math.round(Number(x) * 10) / 10;
  const py = Math.round(Number(y) * 10) / 10;
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: px, y: py, modifiers });
  for (let i = 1; i <= clickCount; i++) {
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed", x: px, y: py, button, clickCount: i, modifiers,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased", x: px, y: py, button, clickCount: i, modifiers,
    });
  }
  await sleep(120);
  return { clicked: true, x: px, y: py, button, clickCount };
}

export async function dispatchDrag(cdp, { fromX, fromY, toX, toY, steps = 8 }) {
  await assertAllowedVault(cdp);
  const n = Math.max(2, Number(steps) || 8);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: fromX, y: fromY });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: fromX, y: fromY, button: "left", clickCount: 1,
  });
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: fromX + (toX - fromX) * t,
      y: fromY + (toY - fromY) * t,
      button: "left",
    });
    await sleep(16);
  }
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased", x: toX, y: toY, button: "left", clickCount: 1,
  });
  await sleep(100);
  return { dragged: true, from: [fromX, fromY], to: [toX, toY], steps: n };
}

export async function runObsidianCommand(cdp, commandId) {
  return cdp.evalJs(`(() => {
    ${buildVaultGuardSnippet()}
    const ok = window.app.commands.executeCommandById(${JSON.stringify(commandId)});
    return { commandId: ${JSON.stringify(commandId)}, executed: Boolean(ok) };
  })()`);
}

export async function setMobileMode(cdp, enabled) {
  return cdp.evalJs(`(() => {
    ${buildVaultGuardSnippet()}
    if (typeof window.app.emulateMobile !== "function") {
      throw new Error("当前 Obsidian 版本不支持 app.emulateMobile API");
    }
    window.app.emulateMobile(${JSON.stringify(Boolean(enabled))});
    return { isMobile: Boolean(window.app.isMobile) };
  })()`);
}

export async function captureScreenshot(
  cdp,
  { outPath = null, selector = null, padding = 16, full = false, freezeCaret = false } = {}
) {
  await assertAllowedVault(cdp);
  const filePath = outPath || join(SHOT_DIR, `shot-${Date.now()}.png`);
  mkdirSync(dirname(filePath), { recursive: true });

  if (freezeCaret) await probeFreezeCaret(cdp, true);
  try {
    let clip = undefined;
    if (!full) {
      const box = await cdp.evalJs(`(() => {
        const vw = window.innerWidth, vh = window.innerHeight;
        const pad = ${Number(padding) || 16};
        const sel = ${JSON.stringify(selector || null)};
        const el = sel
          ? document.querySelector(sel)
          : (document.querySelector(".sl-visual-math.is-focused")
            || document.querySelector(".sl-visual-math")
            || document.querySelector(".cm-activeLine")
            || document.querySelector(".workspace-leaf.mod-active .cm-editor"));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        const x = Math.max(0, Math.floor(r.left - pad));
        const y = Math.max(0, Math.floor(r.top - pad));
        const right = Math.min(vw, Math.ceil(r.right + pad));
        const bottom = Math.min(vh, Math.ceil(r.bottom + pad));
        return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y), scale: 1 };
      })()`);
      if (box) clip = box;
    }

    const res = await cdp.send("Page.captureScreenshot", {
      format: "png",
      ...(clip ? { clip } : {}),
    });
    const buf = Buffer.from(res.data, "base64");
    writeFileSync(filePath, buf);
    return { path: filePath, bytes: buf.length, clip: clip || null, frozenCaret: Boolean(freezeCaret) };
  } finally {
    if (freezeCaret) {
      try {
        await probeFreezeCaret(cdp, false);
      } catch {
        // ignore cleanup error
      }
    }
  }
}
