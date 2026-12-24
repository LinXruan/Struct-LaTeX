export const PROXY_SENTINEL = "\u200B";

export type ProxyActionKind = "backspace" | "enter";

export type ProxyBeforeInputDecision =
  | { kind: "none" }
  | { kind: "handle"; action: ProxyActionKind; suppressInput: ProxyActionKind };

export type ProxyInputDecision =
  | { kind: "ignore" }
  | { kind: "backspace" }
  | { kind: "enter" }
  | { kind: "text"; text: string; isPaste: boolean };

const PASTE_OR_DROP_INPUT_TYPES = new Set([
  "insertFromPaste",
  "insertFromPasteAsQuotation",
  "insertFromDrop",
  "insertFromYank",
]);

const COMPOSITION_INPUT_TYPES = new Set([
  "insertCompositionText",
  "deleteCompositionText",
]);

const IGNORED_PROXY_INPUT_TYPES = new Set([
  "deleteContentForward",
  "deleteByCut",
  "deleteByDrag",
  "historyUndo",
  "historyRedo",
]);

export interface AsyncPasteElementLike {
  readonly classList?: { contains: (cls: string) => boolean };
  closest?: (selector: string) => AsyncPasteElementLike | null;
}

export interface AsyncVisualPasteGuardContext<
  TSelection extends { eq(other: TSelection): boolean },
  TElement extends AsyncPasteElementLike,
> {
  destroyed: boolean;
  rootConnected: boolean;
  text: string;
  readOnly: boolean;
  doc: unknown;
  expectedDoc: unknown;
  selection: TSelection;
  expectedSelection: TSelection;
  viewDestroyed: boolean;
  visualActive: boolean;
  ownerDocument: {
    readonly activeElement: TElement | null;
    readonly body: unknown;
    hasFocus?: () => boolean;
  } | null;
  workspaceLeaf: AsyncPasteElementLike | null;
  isInsideEditor: (el: TElement) => boolean;
  proxyIsActiveElement: boolean;
  wantsFocus: boolean;
}

export interface AsyncVisualCutGuardContext<
  TSelection extends { eq(other: TSelection): boolean },
> {
  destroyed: boolean;
  readOnly: boolean;
  doc: unknown;
  expectedDoc: unknown;
  selection: TSelection;
  expectedSelection: TSelection;
  viewDestroyed?: boolean;
}

/**
 * Verifies that an async clipboard cut is still safe to delete after `writeClipboardText()`
 * succeeds, preventing stale deletions when document, selection, or session state changed.
 */
export function canCommitAsyncVisualCut<
  TSelection extends { eq(other: TSelection): boolean },
>(ctx: AsyncVisualCutGuardContext<TSelection>): boolean {
  if (ctx.destroyed || ctx.readOnly || ctx.viewDestroyed) return false;
  return ctx.doc === ctx.expectedDoc && ctx.selection.eq(ctx.expectedSelection);
}

/**
 * Verifies that an async clipboard paste initiated from a visual math action pill or
 * context menu is still safe to commit after `readClipboardText()` resolves, preventing
 * mutations or focus theft against background panes, modified documents, or closed modals.
 */
export function canCommitAsyncVisualPaste<
  TSelection extends { eq(other: TSelection): boolean },
  TElement extends AsyncPasteElementLike,
>(ctx: AsyncVisualPasteGuardContext<TSelection, TElement>): boolean {
  if (ctx.destroyed || !ctx.rootConnected || !ctx.text) return false;
  if (ctx.readOnly) return false;
  if (ctx.doc !== ctx.expectedDoc || !ctx.selection.eq(ctx.expectedSelection)) return false;
  if (ctx.viewDestroyed || !ctx.visualActive) return false;

  const ownerDoc = ctx.ownerDocument;
  if (ownerDoc && typeof ownerDoc.hasFocus === "function" && !ownerDoc.hasFocus()) {
    return false;
  }

  if (ctx.workspaceLeaf && !ctx.workspaceLeaf.classList?.contains("mod-active")) {
    return false;
  }

  const active = ownerDoc?.activeElement ?? null;
  const focusInEditor =
    ctx.proxyIsActiveElement || (active !== null && ctx.isInsideEditor(active));
  if (!focusInEditor) {
    const isNeutralActive =
      active === null ||
      active === ownerDoc?.body ||
      (typeof active.closest === "function" && active.closest(".menu") !== null);
    if (!isNeutralActive || !ctx.wantsFocus) {
      return false;
    }
  }

  return true;
}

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
 * Returns true when an `input` / `beforeinput` event signals IME composition even if
 * the host omitted a paired `compositionstart` event (e.g. Samsung / Android keyboards).
 */
export function isProxyCompositionInput(inputType: string, isEventComposing: boolean): boolean {
  return isEventComposing || COMPOSITION_INPUT_TYPES.has(inputType);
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
  if (composing || COMPOSITION_INPUT_TYPES.has(inputType) || !cancelable) {
    return { kind: "none" };
  }
  if (inputType === "deleteContentBackward") {
    return { kind: "handle", action: "backspace", suppressInput: "backspace" };
  }
  if (inputType === "insertLineBreak" || inputType === "insertParagraph") {
    return { kind: "handle", action: "enter", suppressInput: "enter" };
  }
  return { kind: "none" };
}

/**
 * Classifies a proxy `input` event using an explicit `inputType` whitelist, deduplicating
 * against any action already executed during the corresponding `beforeinput` event.
 */
export function classifyProxyInput(
  rawValue: string,
  inputType: string,
  composing: boolean,
  suppressedKind: ProxyActionKind | null,
  isEventComposing = false
): ProxyInputDecision {
  if (composing || isProxyCompositionInput(inputType, isEventComposing)) {
    return { kind: "ignore" };
  }
  if (IGNORED_PROXY_INPUT_TYPES.has(inputType)) {
    return { kind: "ignore" };
  }

  const isPaste = PASTE_OR_DROP_INPUT_TYPES.has(inputType);
  if (inputType === "deleteContentBackward" || (inputType === "" && rawValue.length === 0)) {
    return suppressedKind === "backspace" ? { kind: "ignore" } : { kind: "backspace" };
  }

  const text = stripProxySentinel(rawValue);
  if (
    !isPaste &&
    (inputType === "insertLineBreak" ||
      inputType === "insertParagraph" ||
      text === "\n" ||
      text === "\r\n" ||
      text === "\r")
  ) {
    return suppressedKind === "enter" ? { kind: "ignore" } : { kind: "enter" };
  }

  return text ? { kind: "text", text, isPaste } : { kind: "ignore" };
}
