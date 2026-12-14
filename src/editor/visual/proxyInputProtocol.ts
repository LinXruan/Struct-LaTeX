export const PROXY_SENTINEL = "\u200B";

export type ProxyActionKind = "backspace" | "enter";

export type ProxyBeforeInputDecision =
  | { kind: "none" }
  | { kind: "handle"; action: ProxyActionKind; suppressInput: ProxyActionKind };

export type ProxyInputDecision =
  | { kind: "ignore" }
  | { kind: "backspace" }
  | { kind: "enter" }
  | { kind: "text"; text: string };

/**
 * Copies `text` to the system clipboard via the standard Clipboard API.
 */
export async function writeClipboardText(text: string): Promise<boolean> {
  if (!text || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads plain text from the system clipboard (used by the mobile action pill and desktop
 * right-click Paste action; `Ctrl/Cmd+V` uses the native DOM `paste` event directly).
 */
export async function readClipboardText(): Promise<string> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.readText) return "";
  try {
    return (await navigator.clipboard.readText()) ?? "";
  } catch {
    return "";
  }
}

export function resetProxyTextarea(textarea: HTMLTextAreaElement): void {
  textarea.value = PROXY_SENTINEL;
  try {
    textarea.setSelectionRange(1, 1);
  } catch {
    // Ignore selection range errors when detached
  }
}

export function stripProxySentinel(raw: string): string {
  return raw.replace(/\u200B/g, "");
}

/**
 * Decides whether a proxy `beforeinput` event should be handled immediately.
 * Only cancelable events are handled here; non-cancelable events (common on Android IME)
 * defer to the ensuing `input` event to prevent double-backspace / double-enter.
 */
export function classifyProxyBeforeInput(
  inputType: string,
  cancelable: boolean,
  composing: boolean
): ProxyBeforeInputDecision {
  if (composing || !cancelable) return { kind: "none" };
  if (inputType === "deleteContentBackward") {
    return { kind: "handle", action: "backspace", suppressInput: "backspace" };
  }
  if (inputType === "insertLineBreak" || inputType === "insertParagraph") {
    return { kind: "handle", action: "enter", suppressInput: "enter" };
  }
  return { kind: "none" };
}

/**
 * Classifies a proxy `input` event after sentinel stripping, deduplicating against
 * any action already executed during the corresponding `beforeinput` event.
 */
export function classifyProxyInput(
  rawValue: string,
  inputType: string,
  composing: boolean,
  suppressedKind: ProxyActionKind | null
): ProxyInputDecision {
  if (composing) return { kind: "ignore" };

  if (rawValue.length === 0 || inputType === "deleteContentBackward") {
    return suppressedKind === "backspace" ? { kind: "ignore" } : { kind: "backspace" };
  }

  const text = stripProxySentinel(rawValue);
  if (
    inputType === "insertLineBreak" ||
    inputType === "insertParagraph" ||
    text === "\n" ||
    text === "\r\n" ||
    text === "\r"
  ) {
    return suppressedKind === "enter" ? { kind: "ignore" } : { kind: "enter" };
  }

  return text ? { kind: "text", text } : { kind: "ignore" };
}
