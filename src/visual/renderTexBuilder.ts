import { convertTokenForMathJaxRender } from "../input/dialectConverter";
import { BracketObject, LatexObject, MathTree, Slot } from "../parser/types";
import { DANGEROUS_BARE_ATOMS, inspectScriptOrToken } from "./bracelessNormalizer";
import {
  getChildSlotContext,
  planVisualMathList,
  planVisualTextSlot,
  ROOT_SLOT_CONTEXT,
  VisualMathItem,
  VisualSlotContext,
} from "./visualProjection";
import {
  delimCloseMarker,
  delimOpenMarker,
  isAlignBreakWord,
  isAttachedPrime,
  isPlainSplitDelim,
  objectMarker,
  scriptMarker,
} from "./visualTreeModel";

export interface AnnotatedRenderTexResult {
  ok: boolean;
  tex: string;
  fallbackReason?: string;
}

/** Escaped symbols and spacing commands valid verbatim in MathJax text mode. */
const SAFE_TEXT_ESCAPED_WORDS: ReadonlySet<string> = new Set([
  "\\%", "\\$", "\\&", "\\_", "\\#", "\\{", "\\}",
  "\\ ", "\\,", "\\;", "\\:", "\\!", "\\\\",
  "\\quad", "\\qquad", "\\enspace", "\\thinspace", "\\negthinspace",
  "\\textbackslash", "\\textasciicircum", "\\textasciitilde",
]);

const LITERAL_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", "$": "\\$", "%": "\\%",
  "#": "\\#", "&": "\\&", "_": "\\_", "^": "\\textasciicircum{}", "~": "\\textasciitilde{}",
  " ": "\\ ", "\t": "\\ ", "\r": "\\ ", "\n": "\\ ",
};

export function escapeLatexLiteralText(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) out += LITERAL_ESCAPE_MAP[raw[i]] ?? raw[i];
  return out;
}

const wrapClass = (classes: string, body: string): string => `\\class{${classes}}{${body}}`;

const wrapRawLiteral = (classes: string, raw: string): string =>
  wrapClass(`${classes} mjx-sl-raw`, `\\text{\\texttt{${escapeLatexLiteralText(raw)}}}`);

const renderPlaceholderMarker = (marker: string): string =>
  wrapClass(`mjx-sl-ph ${marker}`, "\\phantom{x}");

function renderDelimText(raw: string, inTextMode: boolean): string {
  if (inTextMode) return raw;
  if (raw.startsWith("\\left") || raw.startsWith("\\right")) return `${raw} `;
  const converted = convertTokenForMathJaxRender(raw);
  return /^\\[a-zA-Z]+$/.test(converted) ? `${converted} ` : converted;
}

function sanitizeUserClassAttr(raw: string): string {
  return raw.replace(/(^|\s)(mjx-sl-[^\s{}]*)/g, "$1mjx-user-$2");
}

function renderSingleScriptBody(bodyText: string, isSafe: boolean, classes: string): string {
  return isSafe
    ? wrapClass(classes, convertTokenForMathJaxRender(bodyText))
    : wrapRawLiteral(classes, bodyText);
}

function findUnsafeInList(objects: readonly LatexObject[], source: string): string | null {
  for (const obj of objects) {
    const info = inspectScriptOrToken(obj, source);
    if (info.isUnsafeBlock) return info.bodyText;
    if (obj.kind === "bracket") {
      for (const slot of obj.slots) {
        if (slot.mode !== "math") continue;
        const found = findUnsafeInList(slot.children, source);
        if (found !== null) return found;
      }
    }
  }
  return null;
}

export function findUnsafeVisualCommand(tree: MathTree): string | null {
  return findUnsafeInList(tree.roots, tree.source);
}

export function canRenderVisualTree(tree: MathTree): boolean {
  return findUnsafeVisualCommand(tree) === null;
}

/**
 * Transforms a parsed `MathTree` into MathJax 4 CHTML-annotated TeX by consuming
 * the single visual projection layer (`visualProjection.ts`).
 */
export class AnnotatedTexRenderer {
  private readonly source: string;

  constructor(private readonly tree: MathTree) {
    this.source = tree.source;
  }

  render(): AnnotatedRenderTexResult {
    const unsafe = findUnsafeVisualCommand(this.tree);
    if (unsafe !== null) return { ok: false, tex: "", fallbackReason: unsafe };
    return { ok: true, tex: this.renderMathList(this.tree.roots, "root", 0, ROOT_SLOT_CONTEXT) };
  }

  private renderInvisible(obj: LatexObject): string {
    const raw =
      obj.kind === "bracket"
        ? this.source.slice(obj.coreFrom, obj.coreTo)
        : obj.kind === "word"
          ? obj.text
          : "";
    return `${raw} `;
  }

  private renderTextSlotBody(slot: Slot, slotKey: string): string {
    const plan = planVisualTextSlot(slot, slotKey, this.source);
    let out = "";
    for (const item of plan.items) {
      if (item.kind === "space") {
        out += wrapClass(`mjx-sl-o ${item.marker}`, "\\ ");
      } else if (item.kind === "invisible") {
        out += this.renderInvisible(item.obj);
      } else if (item.kind === "bracket") {
        out += this.renderBracket(item.node, true);
      } else {
        const raw = this.source.slice(item.obj.coreFrom, item.obj.coreTo);
        const body =
          !item.isRawBracket && item.obj.kind === "word" && SAFE_TEXT_ESCAPED_WORDS.has(raw)
            ? raw
            : escapeLatexLiteralText(raw);
        out += wrapClass(`mjx-sl-o ${item.marker}`, body);
      }
    }
    if (plan.isVisuallyEmpty && plan.placeholderMarker) {
      out += renderPlaceholderMarker(plan.placeholderMarker);
    }
    return out;
  }

  private renderSlot(slot: Slot, slotKey: string, ctx: VisualSlotContext): string {
    return slot.mode === "text"
      ? this.renderTextSlotBody(slot, slotKey)
      : this.renderMathList(slot.children, slotKey, slot.bodyFrom, ctx);
  }

  private renderBracket(node: BracketObject, inTextMode: boolean): string {
    const idCls = objectMarker(node.id);
    const childCtx = getChildSlotContext(node, this.source);

    if (node.subtype === "script") {
      const body = this.renderSlot(node.slots[0], `${node.id}:0`, childCtx);
      return `${node.name ?? "_"}{${wrapClass(`mjx-sl-sc ${scriptMarker(node.id)}`, body)}}`;
    }
    if (node.subtype === "delim") {
      const slot = node.slots[0];
      const openTex = renderDelimText(this.source.slice(slot.openFrom, slot.openCoreTo), inTextMode);
      const closeTex = renderDelimText(this.source.slice(slot.bodyTo, slot.closeTo), inTextMode);
      const body = this.renderSlot(slot, `${node.id}:0`, childCtx);
      if (!isPlainSplitDelim(node, this.source)) {
        return wrapClass(`mjx-sl-o ${idCls}`, `${openTex}${body}${closeTex}`);
      }
      return `${wrapClass(`mjx-sl-o ${delimOpenMarker(node.id)}`, openTex.trim())}${body}${wrapClass(`mjx-sl-o ${delimCloseMarker(node.id)}`, closeTex.trim())}`;
    }
    if (node.subtype === "group") {
      return wrapClass(`mjx-sl-o ${idCls}`, `{${this.renderSlot(node.slots[0], `${node.id}:0`, childCtx)}}`);
    }
    if (node.subtype === "env") {
      const slot = node.slots[0];
      const openTex = this.source.slice(slot.openFrom, slot.openCoreTo);
      const closeTex = this.source.slice(slot.bodyTo, slot.closeTo);
      return wrapClass(`mjx-sl-o ${idCls}`, `${openTex}${this.renderSlot(slot, `${node.id}:0`, childCtx)}${closeTex}`);
    }

    const cmdName = node.name ?? "";
    let renderedSlots = "";
    for (let s = 0; s < node.slots.length; s++) {
      const slot = node.slots[s];
      const isOpt = this.source[slot.openFrom] === "[";
      const openCh = isOpt ? "[" : "{";
      const closeCh = isOpt ? "]" : "}";
      if (slot.mode === "raw") {
        let rawVal = this.source.slice(slot.bodyFrom, slot.bodyTo);
        if (cmdName === "\\class" && s === 0) rawVal = sanitizeUserClassAttr(rawVal);
        renderedSlots += `${openCh}${rawVal}${closeCh}`;
      } else {
        renderedSlots += `${openCh}${this.renderSlot(slot, `${node.id}:${s}`, childCtx)}${closeCh}`;
      }
    }
    return wrapClass(`mjx-sl-o ${idCls}`, `${cmdName}${renderedSlots}`);
  }

  private isSuperscriptMergeMember(item: VisualMathItem): boolean {
    if (item.kind !== "visible") return false;
    const obj = item.obj;
    if (isAttachedPrime(obj)) return true;
    if (!obj.host) return false;
    return obj.kind === "bracket"
      ? obj.subtype === "script" && obj.name === "^"
      : inspectScriptOrToken(obj, this.source).bracelessScript?.op === "^";
  }

  private renderSuperscriptMemberBody(obj: LatexObject): string {
    if (isAttachedPrime(obj)) return wrapClass(`mjx-sl-o ${objectMarker(obj.id)}`, "\\prime");
    if (obj.kind === "bracket") {
      return wrapClass(`mjx-sl-sc ${scriptMarker(obj.id)}`, this.renderSlot(obj.slots[0], `${obj.id}:0`, ROOT_SLOT_CONTEXT));
    }
    const info = inspectScriptOrToken(obj, this.source);
    return renderSingleScriptBody(info.bodyText, info.isSafeScriptBody, `mjx-sl-sc mjx-sl-o ${scriptMarker(obj.id)} ${objectMarker(obj.id)}`);
  }

  private renderVisibleMathItem(
    item: Extract<VisualMathItem, { kind: "visible" }>,
    inEnv: boolean
  ): string {
    const obj = item.obj;
    const idCls = objectMarker(obj.id);
    if (item.isRawLiteral) return wrapRawLiteral(`mjx-sl-o ${idCls}`, this.source.slice(obj.coreFrom, obj.coreTo));
    if (obj.kind === "bracket") return this.renderBracket(obj, false);

    const info = inspectScriptOrToken(obj, this.source);
    if (obj.kind === "word") {
      if (info.bracelessScript) {
        const cls = `mjx-sl-sc mjx-sl-o ${scriptMarker(obj.id)} ${idCls}`;
        return `${info.bracelessScript.op}{${renderSingleScriptBody(info.bodyText, info.isSafeScriptBody, cls)}}`;
      }
      return info.isIncomplete
        ? wrapRawLiteral(`mjx-sl-o ${idCls}`, obj.text)
        : wrapClass(`mjx-sl-o ${idCls}`, convertTokenForMathJaxRender(obj.text));
    }
    return DANGEROUS_BARE_ATOMS.has(obj.text) || (obj.text === "&" && !inEnv)
      ? wrapRawLiteral(`mjx-sl-o ${idCls}`, obj.text)
      : wrapClass(`mjx-sl-o ${idCls}`, convertTokenForMathJaxRender(obj.text));
  }

  private renderMathItems(items: readonly VisualMathItem[], inEnv: boolean): string {
    let out = "";
    for (let i = 0; i < items.length; ) {
      const item = items[i];
      if (item.kind === "invisible") { out += this.renderInvisible(item.obj); i++; continue; }
      if (item.kind === "middle") { out += `${item.obj.kind === "word" ? item.obj.text : ""} `; i++; continue; }
      if (isAttachedPrime(item.obj)) {
        const host = item.obj.host;
        let inner = this.renderSuperscriptMemberBody(item.obj);
        let next = i + 1;
        while (next < items.length && this.isSuperscriptMergeMember(items[next]) && items[next].obj.host === host) {
          inner += this.renderSuperscriptMemberBody(items[next].obj);
          next++;
        }
        out += `^{${inner}}`;
        i = next;
        continue;
      }
      out += this.renderVisibleMathItem(item, inEnv);
      i++;
    }
    return out;
  }

  private renderMathList(
    objects: readonly LatexObject[],
    slotKey: string,
    emptyOffset: number,
    ctx: VisualSlotContext
  ): string {
    const plan = planVisualMathList(objects, slotKey, emptyOffset, ctx, this.source);
    let out = "";
    for (const cell of plan.cells) {
      out += this.renderMathItems(cell.items, ctx.inEnv);
      if (cell.isVisuallyEmpty && cell.placeholderMarker) out += renderPlaceholderMarker(cell.placeholderMarker);
      if (cell.separatorAfter) {
        out += isAlignBreakWord(cell.separatorAfter)
          ? `${convertTokenForMathJaxRender(cell.separatorAfter.text)} `
          : " & ";
      }
    }
    return out;
  }
}

export function buildAnnotatedRenderTex(tree: MathTree): AnnotatedRenderTexResult {
  return new AnnotatedTexRenderer(tree).render();
}
