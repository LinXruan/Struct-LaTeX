import { convertTokenForMathJaxRender } from "../input/dialectConverter";
import { BracketObject, LatexObject, MathTree, Slot } from "../parser/types";
import {
  DANGEROUS_BARE_ATOMS,
  isIncompleteCommandWord,
  isSafeSingleScriptBody,
  parseBracelessScript,
} from "./bracelessNormalizer";
import {
  collectTextSlotSegments,
  delimCloseMarker,
  delimOpenMarker,
  isAlignBreakWord,
  isAttachedPrime,
  isEnvSeparator,
  isInvisibleModifier,
  isMiddleDelimWord,
  isPlainSplitDelim,
  objectMarker,
  placeholderMarker,
  scriptMarker,
  splitSeparatedCells,
  textSpaceMarker,
} from "./visualTreeModel";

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

function renderDelimText(raw: string): string {
  if (raw.startsWith("\\left") || raw.startsWith("\\right")) {
    return `${raw} `;
  }
  const converted = convertTokenForMathJaxRender(raw);
  return /^\\[a-zA-Z]+$/.test(converted) ? `${converted} ` : converted;
}

function renderSingleScriptBody(bodyText: string, classes: string): string {
  if (!isSafeSingleScriptBody(bodyText)) {
    return wrapRawLiteral(classes, bodyText);
  }
  return wrapClass(classes, convertTokenForMathJaxRender(bodyText));
}

function findUnsafeInList(objects: readonly LatexObject[]): string | null {
  for (const obj of objects) {
    if (obj.kind === "word") {
      if (UNSAFE_BLOCK_COMMANDS.has(obj.text)) return obj.text;
      continue;
    }
    if (obj.kind === "bracket") {
      if (obj.subtype === "cmd" && obj.name && UNSAFE_BLOCK_COMMANDS.has(obj.name)) {
        return obj.name;
      }
      for (let s = 0; s < obj.slots.length; s++) {
        const slot = obj.slots[s];
        if (slot.mode !== "math") continue;
        const found = findUnsafeInList(slot.children);
        if (found !== null) return found;
      }
    }
  }
  return null;
}

/**
 * Returns the first unsupported plain-TeX macro in `tree` that prevents safe visual wrapping,
 * or `null` when `tree` can be rendered in visual mode.
 */
export function findUnsafeVisualCommand(tree: MathTree): string | null {
  return findUnsafeInList(tree.roots);
}

/**
 * Fast O(N) guard checking whether `tree` can be safely rendered in visual math mode
 * without building the full annotated TeX string.
 */
export function canRenderVisualTree(tree: MathTree): boolean {
  return findUnsafeVisualCommand(tree) === null;
}

/**
 * Transforms a parsed `MathTree` into MathJax 4 CHTML-annotated TeX with object markers,
 * empty-slot/empty-cell placeholders, and safe raw-text exposure for incomplete/degraded syntax.
 */
export class AnnotatedTexRenderer {
  private readonly source: string;

  constructor(private readonly tree: MathTree) {
    this.source = tree.source;
  }

  render(): AnnotatedRenderTexResult {
    const unsafe = findUnsafeVisualCommand(this.tree);
    if (unsafe !== null) {
      return { ok: false, tex: "", fallbackReason: unsafe };
    }
    return {
      ok: true,
      tex: this.renderObjectList(this.tree.roots, "root", 0, false),
    };
  }

  private renderTextSlotBody(slot: Slot, slotKey: string): string {
    if (slot.bodyFrom === slot.bodyTo) {
      return renderPlaceholder(slotKey);
    }

    let out = "";
    for (const seg of collectTextSlotSegments(slot)) {
      if (seg.kind === "space") {
        out += wrapClass(`mjx-sl-o ${textSpaceMarker(slotKey, seg.offset)}`, "\\ ");
      } else if (seg.child.kind === "bracket") {
        out += this.renderBracket(seg.child);
      } else {
        const raw = this.source.slice(seg.child.coreFrom, seg.child.coreTo);
        out += wrapClass(`mjx-sl-o ${objectMarker(seg.child.id)}`, escapeLatexLiteralText(raw));
      }
    }
    return out;
  }

  private renderSlot(slot: Slot, slotKey: string, inEnv: boolean): string {
    return slot.mode === "text"
      ? this.renderTextSlotBody(slot, slotKey)
      : this.renderSlotBody(slot, slotKey, inEnv);
  }

  private renderBracket(node: BracketObject): string {
    const idCls = objectMarker(node.id);

    if (node.subtype === "script") {
      const op = node.name ?? "_";
      const body = this.renderSlot(node.slots[0], `${node.id}:0`, false);
      return `${op}{${wrapClass(`mjx-sl-sc ${scriptMarker(node.id)}`, body)}}`;
    }

    if (node.subtype === "delim") {
      const slot = node.slots[0];
      const openRaw = this.source.slice(slot.openFrom, slot.openCoreTo);
      const closeRaw = this.source.slice(slot.bodyTo, slot.closeTo);
      const openTex = renderDelimText(openRaw);
      const closeTex = renderDelimText(closeRaw);
      const body = this.renderSlot(slot, `${node.id}:0`, false);

      if (!isPlainSplitDelim(node, this.source)) {
        return wrapClass(`mjx-sl-o ${idCls}`, `${openTex}${body}${closeTex}`);
      }
      return `${wrapClass(`mjx-sl-o ${delimOpenMarker(node.id)}`, openTex.trim())}${body}${wrapClass(`mjx-sl-o ${delimCloseMarker(node.id)}`, closeTex.trim())}`;
    }

    if (node.subtype === "group") {
      const body = this.renderSlot(node.slots[0], `${node.id}:0`, false);
      return wrapClass(`mjx-sl-o ${idCls}`, `{${body}}`);
    }

    if (node.subtype === "env") {
      const slot = node.slots[0];
      const openTex = this.source.slice(slot.openFrom, slot.openCoreTo);
      const closeTex = this.source.slice(slot.bodyTo, slot.closeTo);
      const body = this.renderSlot(slot, `${node.id}:0`, true);
      return wrapClass(`mjx-sl-o ${idCls}`, `${openTex}${body}${closeTex}`);
    }

    const cmdName = node.name ?? "";
    let renderedSlots = "";

    for (let s = 0; s < node.slots.length; s++) {
      const slot = node.slots[s];
      const isBracketSlot = this.source[slot.openFrom] === "[";
      const openCh = isBracketSlot ? "[" : "{";
      const closeCh = isBracketSlot ? "]" : "}";
      if (slot.mode === "raw") {
        renderedSlots += `${openCh}${this.source.slice(slot.bodyFrom, slot.bodyTo)}${closeCh}`;
        continue;
      }
      const slotKey = `${node.id}:${s}`;
      const body = this.renderSlot(slot, slotKey, false);
      renderedSlots += `${openCh}${body}${closeCh}`;
    }

    return wrapClass(`mjx-sl-o ${idCls}`, `${cmdName}${renderedSlots}`);
  }

  private isSuperscriptMergeMember(obj: LatexObject): boolean {
    if (isAttachedPrime(obj)) return true;
    if (!obj.host) return false;
    if (obj.kind === "bracket") return obj.subtype === "script" && obj.name === "^";
    return parseBracelessScript(obj)?.op === "^";
  }

  private renderSuperscriptMemberBody(obj: LatexObject): string {
    if (isAttachedPrime(obj)) {
      return wrapClass(`mjx-sl-o ${objectMarker(obj.id)}`, "\\prime");
    }
    if (obj.kind === "bracket") {
      const body = this.renderSlot(obj.slots[0], `${obj.id}:0`, false);
      return wrapClass(`mjx-sl-sc ${scriptMarker(obj.id)}`, body);
    }
    const vscript = parseBracelessScript(obj)!;
    const bodyText = this.source.slice(vscript.bodyFrom, vscript.bodyTo);
    const cls = `mjx-sl-sc mjx-sl-o ${scriptMarker(obj.id)} ${objectMarker(obj.id)}`;
    return renderSingleScriptBody(bodyText, cls);
  }

  private renderObject(obj: LatexObject, inEnv: boolean): string {
    if (isEnvSeparator(obj, inEnv)) {
      return isAlignBreakWord(obj) ? `${convertTokenForMathJaxRender(obj.text)} ` : " & ";
    }
    if (isInvisibleModifier(obj)) {
      const raw =
        obj.kind === "bracket"
          ? this.source.slice(obj.coreFrom, obj.coreTo)
          : obj.kind === "word"
            ? obj.text
            : "";
      return `${raw} `;
    }
    if (isMiddleDelimWord(obj)) {
      return `${obj.kind === "word" ? obj.text : ""} `;
    }
    if (obj.kind === "bracket") {
      return this.renderBracket(obj);
    }

    const idCls = objectMarker(obj.id);
    if (obj.kind === "word") {
      const vscript = parseBracelessScript(obj);
      if (vscript) {
        const bodyText = this.source.slice(vscript.bodyFrom, vscript.bodyTo);
        const cls = `mjx-sl-sc mjx-sl-o ${scriptMarker(obj.id)} ${idCls}`;
        return `${vscript.op}{${renderSingleScriptBody(bodyText, cls)}}`;
      }
      if (isIncompleteCommandWord(obj.text)) {
        return wrapRawLiteral(`mjx-sl-o ${idCls}`, obj.text);
      }
      return wrapClass(`mjx-sl-o ${idCls}`, convertTokenForMathJaxRender(obj.text));
    }

    if (DANGEROUS_BARE_ATOMS.has(obj.text) || (obj.text === "&" && !inEnv)) {
      return wrapRawLiteral(`mjx-sl-o ${idCls}`, obj.text);
    }
    return wrapClass(`mjx-sl-o ${idCls}`, convertTokenForMathJaxRender(obj.text));
  }

  private renderSequence(objects: readonly LatexObject[], inEnv: boolean): string {
    let out = "";
    for (let i = 0; i < objects.length; ) {
      const obj = objects[i];
      if (isAttachedPrime(obj)) {
        const host = obj.host;
        let inner = this.renderSuperscriptMemberBody(obj);
        let next = i + 1;
        while (
          next < objects.length &&
          objects[next].host === host &&
          this.isSuperscriptMergeMember(objects[next])
        ) {
          inner += this.renderSuperscriptMemberBody(objects[next]);
          next++;
        }
        out += `^{${inner}}`;
        i = next;
        continue;
      }
      out += this.renderObject(obj, inEnv);
      i++;
    }
    return out;
  }

  private renderObjectList(
    objects: readonly LatexObject[],
    slotKey: string,
    emptyOffset: number,
    inEnv: boolean
  ): string {
    if (objects.length === 0) return renderPlaceholder(slotKey);
    if (objects.some((o) => isEnvSeparator(o, inEnv))) {
      let out = "";
      for (const cell of splitSeparatedCells(objects, emptyOffset, inEnv)) {
        out += this.renderSequence(cell.objects, inEnv);
        if (cell.isVisuallyEmpty) out += renderPlaceholder(`${slotKey}-c${cell.index}`);
        if (cell.separatorAfter) out += this.renderObject(cell.separatorAfter, inEnv);
      }
      return out;
    }
    return this.renderSequence(objects, inEnv);
  }

  private renderSlotBody(slot: Slot, slotKey: string, inEnv: boolean): string {
    return this.renderObjectList(slot.children, slotKey, slot.bodyFrom, inEnv);
  }
}

export function buildAnnotatedRenderTex(tree: MathTree): AnnotatedRenderTexResult {
  return new AnnotatedTexRenderer(tree).render();
}
