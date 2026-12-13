import { convertTokenTextToLatex } from "../input/dialectConverter";
import { COMMAND_SIGNATURES } from "../parser/commandTable";
import { BracketObject, LatexObject, MathTree, Slot } from "../parser/types";
import {
  INVISIBLE_MODIFIER_COMMANDS,
  isAlignBreakWord,
  isEnvSeparator,
  objectMarker,
  parseBracelessScript,
  placeholderMarker,
  RAW_FIRST_SLOT_COMMANDS,
  scriptMarker,
  textSpaceMarker,
} from "./caretModel";

export interface AnnotatedRenderTexResult {
  ok: boolean;
  tex: string;
  fallbackReason?: string;
}

/**
 * Plain TeX infix operators and macro definitions that alter surrounding grouping
 * and cannot be safely wrapped with `\class{...}{...}`.
 */
const UNSAFE_BLOCK_COMMANDS: ReadonlySet<string> = new Set([
  "\\over",
  "\\choose",
  "\\atop",
  "\\above",
  "\\overwithdelims",
  "\\atopwithdelims",
  "\\abovewithdelims",
  "\\def",
  "\\gdef",
  "\\edef",
  "\\xdef",
  "\\let",
  "\\newcommand",
  "\\renewcommand",
  "\\newenvironment",
  "\\renewenvironment",
]);

/**
 * Commands that require a following delimiter/argument token and would throw a TeX
 * parse error if emitted standalone when incomplete.
 */
const INCOMPLETE_PREFIX_COMMANDS: ReadonlySet<string> = new Set([
  "\\",
  "\\left",
  "\\right",
  "\\middle",
  "\\begin",
  "\\end",
  "\\big",
  "\\Big",
  "\\bigg",
  "\\Bigg",
  "\\bigl",
  "\\bigr",
  "\\bigm",
  "\\Bigl",
  "\\Bigr",
  "\\Bigm",
  "\\biggl",
  "\\biggr",
  "\\biggm",
  "\\Biggl",
  "\\Biggr",
  "\\Biggm",
]);

/** Bare characters that break TeX math mode when degraded/unmatched. */
const DANGEROUS_BARE_ATOMS: ReadonlySet<string> = new Set([
  "{",
  "}",
  "\\",
  "_",
  "^",
  "%",
  "#",
  "$",
  "~",
]);

export function escapeLatexLiteralText(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    switch (ch) {
      case "\\":
        out += "\\textbackslash{}";
        break;
      case "{":
        out += "\\{";
        break;
      case "}":
        out += "\\}";
        break;
      case "$":
        out += "\\$";
        break;
      case "%":
        out += "\\%";
        break;
      case "#":
        out += "\\#";
        break;
      case "&":
        out += "\\&";
        break;
      case "_":
        out += "\\_";
        break;
      case "^":
        out += "\\textasciicircum{}";
        break;
      case "~":
        out += "\\textasciitilde{}";
        break;
      case " ":
      case "\t":
      case "\r":
      case "\n":
        out += "\\ ";
        break;
      default:
        out += ch;
        break;
    }
  }
  return out;
}

function wrapClass(classes: string, body: string): string {
  return `\\class{${classes}}{${body}}`;
}

function wrapRawLiteral(classes: string, raw: string): string {
  return wrapClass(`${classes} mjx-sl-raw`, `\\text{\\texttt{${escapeLatexLiteralText(raw)}}}`);
}

function renderPlaceholder(slotKey: string): string {
  return wrapClass(`mjx-sl-ph ${placeholderMarker(slotKey)}`, "\\phantom{x}");
}

function isIncompleteCommandWord(text: string): boolean {
  if (INCOMPLETE_PREFIX_COMMANDS.has(text)) return true;
  const sig = COMMAND_SIGNATURES.get(text);
  return sig !== undefined && sig.mandatory > 0;
}

function renderTextSlotBody(slot: Slot, slotKey: string, source: string): string {
  if (slot.bodyFrom === slot.bodyTo) {
    return renderPlaceholder(slotKey);
  }

  let out = "";
  let cursor = slot.bodyFrom;

  const emitSpaces = (from: number, to: number): void => {
    for (let pos = from; pos < to; pos++) {
      out += wrapClass(`mjx-sl-o ${textSpaceMarker(slotKey, pos)}`, "\\ ");
    }
  };

  for (const child of slot.children) {
    if (child.coreFrom > cursor) emitSpaces(cursor, child.coreFrom);
    if (child.kind === "bracket") {
      out += renderBracket(child, source);
    } else {
      const raw = source.slice(child.coreFrom, child.coreTo);
      out += wrapClass(`mjx-sl-o ${objectMarker(child.id)}`, escapeLatexLiteralText(raw));
    }
    cursor = child.to;
  }

  if (slot.bodyTo > cursor) emitSpaces(cursor, slot.bodyTo);
  return out;
}

function renderDelimText(raw: string): string {
  if (raw.startsWith("\\left") || raw.startsWith("\\right")) {
    return `${raw} `;
  }
  const converted = convertTokenTextToLatex(raw);
  if (/^\\[a-zA-Z]+$/.test(converted)) {
    return `${converted} `;
  }
  return converted;
}

function renderBracket(node: BracketObject, source: string): string {
  const idCls = objectMarker(node.id);

  if (node.subtype === "script") {
    const op = node.name ?? "_";
    const slot = node.slots[0];
    const body = renderSlotBody(slot, `${node.id}:0`, false, source);
    return `${op}{${wrapClass(`mjx-sl-sc ${scriptMarker(node.id)}`, body)}}`;
  }

  if (node.subtype === "delim") {
    const slot = node.slots[0];
    const openRaw = source.slice(slot.openFrom, slot.openCoreTo);
    const closeRaw = source.slice(slot.bodyTo, slot.closeTo);
    const openTex = renderDelimText(openRaw);
    const closeTex = renderDelimText(closeRaw);
    const body = renderSlotBody(slot, `${node.id}:0`, false, source);

    if (openRaw.startsWith("\\left") || closeRaw.startsWith("\\right")) {
      return wrapClass(`mjx-sl-o ${idCls}`, `${openTex}${body}${closeTex}`);
    }
    return `${wrapClass(`mjx-sl-o ${idCls}`, openTex.trim())}${body}${wrapClass(`mjx-sl-o ${idCls}`, closeTex.trim())}`;
  }

  if (node.subtype === "group") {
    const slot = node.slots[0];
    const body = renderSlotBody(slot, `${node.id}:0`, false, source);
    return wrapClass(`mjx-sl-o ${idCls}`, `{${body}}`);
  }

  if (node.subtype === "env") {
    const slot = node.slots[0];
    const openTex = source.slice(slot.openFrom, slot.openCoreTo);
    const closeTex = source.slice(slot.bodyTo, slot.closeTo);
    const body = renderSlotBody(slot, `${node.id}:0`, true, source);
    return wrapClass(`mjx-sl-o ${idCls}`, `${openTex}${body}${closeTex}`);
  }

  // subtype === "cmd"
  const cmdName = node.name ?? "";
  const skipFirst = RAW_FIRST_SLOT_COMMANDS.has(cmdName);
  let renderedSlots = "";

  for (let s = 0; s < node.slots.length; s++) {
    const slot = node.slots[s];
    const isBracketSlot = source[slot.openFrom] === "[";
    const openCh = isBracketSlot ? "[" : "{";
    const closeCh = isBracketSlot ? "]" : "}";
    if (skipFirst && s === 0) {
      renderedSlots += `${openCh}${source.slice(slot.bodyFrom, slot.bodyTo)}${closeCh}`;
      continue;
    }
    const slotKey = `${node.id}:${s}`;
    const body = slot.textMode
      ? renderTextSlotBody(slot, slotKey, source)
      : renderSlotBody(slot, slotKey, false, source);
    renderedSlots += `${openCh}${body}${closeCh}`;
  }

  return wrapClass(`mjx-sl-o ${idCls}`, `${cmdName}${renderedSlots}`);
}

function renderSingleScriptBody(bodyText: string, classes: string): string {
  if (DANGEROUS_BARE_ATOMS.has(bodyText) || isIncompleteCommandWord(bodyText)) {
    return wrapRawLiteral(classes, bodyText);
  }
  const converted = convertTokenTextToLatex(bodyText);
  return wrapClass(classes, converted);
}

function renderObject(obj: LatexObject, inEnv: boolean, source: string): string {
  if (isEnvSeparator(obj, inEnv)) {
    if (isAlignBreakWord(obj)) {
      return `${convertTokenTextToLatex(obj.text)} `;
    }
    return " & ";
  }

  if (obj.kind === "word" && INVISIBLE_MODIFIER_COMMANDS.has(obj.text)) {
    return `${obj.text} `;
  }

  if (obj.kind === "bracket") {
    return renderBracket(obj, source);
  }

  const idCls = objectMarker(obj.id);

  if (obj.kind === "word") {
    const vscript = parseBracelessScript(obj);
    if (vscript) {
      const bodyText = source.slice(vscript.bodyFrom, vscript.bodyTo);
      const cls = `mjx-sl-sc mjx-sl-o ${scriptMarker(obj.id)} ${idCls}`;
      return `${vscript.op}{${renderSingleScriptBody(bodyText, cls)}}`;
    }

    if (isIncompleteCommandWord(obj.text)) {
      return wrapRawLiteral(`mjx-sl-o ${idCls}`, obj.text);
    }

    const converted = convertTokenTextToLatex(obj.text);
    return wrapClass(`mjx-sl-o ${idCls}`, converted);
  }

  // AtomObject
  if (obj.text === "'" && obj.host) {
    return "'";
  }

  if (DANGEROUS_BARE_ATOMS.has(obj.text) || (obj.text === "&" && !inEnv)) {
    return wrapRawLiteral(`mjx-sl-o ${idCls}`, obj.text);
  }

  const converted = convertTokenTextToLatex(obj.text);
  return wrapClass(`mjx-sl-o ${idCls}`, converted);
}

function renderSlotBody(
  slot: Slot,
  slotKey: string,
  inEnv: boolean,
  source: string
): string {
  if (slot.children.length === 0) {
    return renderPlaceholder(slotKey);
  }
  let out = "";
  for (const child of slot.children) {
    out += renderObject(child, inEnv, source);
  }
  return out;
}

/**
 * Transforms a parsed `MathTree` into MathJax 4 CHTML-annotated TeX with object markers,
 * empty-slot placeholders, and safe raw-text exposure for incomplete/degraded syntax.
 */
export function buildAnnotatedRenderTex(tree: MathTree): AnnotatedRenderTexResult {
  for (const obj of tree.allObjects) {
    if (obj.kind === "word" && UNSAFE_BLOCK_COMMANDS.has(obj.text)) {
      return { ok: false, tex: "", fallbackReason: obj.text };
    }
  }

  if (tree.roots.length === 0) {
    return { ok: true, tex: renderPlaceholder("root") };
  }

  let out = "";
  for (const root of tree.roots) {
    out += renderObject(root, false, tree.source);
  }
  return { ok: true, tex: out };
}
