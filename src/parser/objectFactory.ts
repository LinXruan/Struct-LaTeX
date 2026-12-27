import {
  CommandSignature,
  ENV_MANDATORY_HEADER_ARGS,
  ENV_OPTIONAL_HEADER_ARGS,
} from "./commandTable";
import { codePointStep, Token } from "./tokenizer";
import {
  AtomObject,
  BracketObject,
  BracketSubtype,
  LatexObject,
  Slot,
  SlotMode,
  TriggerRange,
  WordObject,
} from "./types";

export interface BuildContext {
  source: string;
  tokens: Token[];
  matches: Map<number, number>;
  allObjects: LatexObject[];
  nextId: number;
}

export function skipWhitespaceTokens(tokens: readonly Token[], start: number, end: number): number {
  let i = start;
  while (i < end && tokens[i].kind === "whitespace") i++;
  return i;
}

/**
 * Truncates `tok` before its final line break (`\r\n` / `\n` / `\r`) and closing-line
 * indentation when `protectFinalNewline` is true, while preserving earlier same-line spaces
 * and interior newlines for predecessor absorption.
 */
export function resolveTrailingSpaceEnd(tok: Token, protectFinalNewline: boolean): number {
  if (!protectFinalNewline) return tok.to;
  for (let idx = tok.text.length - 1; idx >= 0; idx--) {
    const ch = tok.text[idx];
    if (ch === "\n") {
      return idx > 0 && tok.text[idx - 1] === "\r" ? tok.from + idx - 1 : tok.from + idx;
    }
    if (ch === "\r") return tok.from + idx;
  }
  return tok.to;
}

export function hasLineBreakBefore(tok: Token, offset: number): boolean {
  const end = Math.min(tok.text.length, offset - tok.from);
  for (let i = 0; i < end; i++) {
    if (tok.text[i] === "\n" || tok.text[i] === "\r") return true;
  }
  return false;
}

export interface MatchedCommandSlot {
  openIdx: number;
  closeIdx: number;
  mode: SlotMode;
}

export interface CommandSlotMatch {
  slots: MatchedCommandSlot[];
  nextIdx: number;
  headTo: number;
  starred: boolean;
}

/**
 * Matches ordered parameter slots declared by `sig` starting immediately after `cmdIdx`.
 * - Absorbs an optional `*` variant immediately after `cmdIdx` when `sig.allowStar` is true.
 * - When `strictMandatory` is true, returns `null` if any mandatory parameter is missing.
 * - When `strictMandatory` is false, stops at the first missing mandatory parameter and
 *   returns all matched slots so far.
 */
export function matchCommandSignatureSlots(
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  cmdIdx: number,
  endIdx: number,
  sig: CommandSignature,
  strictMandatory: boolean
): CommandSlotMatch | null {
  const slots: MatchedCommandSlot[] = [];
  let cursor = cmdIdx + 1;
  let headTo = tokens[cmdIdx].to;
  let starred = false;

  if (sig.allowStar) {
    const starPeek = skipWhitespaceTokens(tokens, cursor, endIdx);
    if (starPeek < endIdx && tokens[starPeek].kind === "atom" && tokens[starPeek].text === "*") {
      starred = true;
      headTo = tokens[starPeek].to;
      cursor = starPeek + 1;
    }
  }

  for (let p = 0; p < sig.params.length; p++) {
    const param = sig.params[p];
    const peek = skipWhitespaceTokens(tokens, cursor, endIdx);
    const closeIdx = matches.get(peek);
    const expectedOpen = param.kind === "brace" ? "brace_open" : "bracket_open";
    const expectedClose = param.kind === "brace" ? "brace_close" : "bracket_close";

    if (
      peek < endIdx &&
      tokens[peek].kind === expectedOpen &&
      closeIdx !== undefined &&
      closeIdx < endIdx &&
      tokens[closeIdx].kind === expectedClose
    ) {
      slots.push({ openIdx: peek, closeIdx, mode: param.mode });
      cursor = closeIdx + 1;
      continue;
    }

    if (param.optional) continue;
    if (strictMandatory) return null;
    break;
  }

  return { slots, nextIdx: cursor, headTo, starred };
}

export interface EnvHeaderInfo {
  headerEndIdx: number;
  gapTriggers: TriggerRange[];
}

/**
 * Resolves optional (`[t]`/`[b]`/`[c]`) and mandatory (`{...}`) header arguments
 * immediately following `\begin{env}`, returning the first body token index and
 * trigger ranges covering whitespace between `\begin{env}` and its header arguments.
 */
export function resolveEnvHeader(
  source: string,
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  openIdx: number,
  endIdx: number
): EnvHeaderInfo {
  const envName = tokens[openIdx].envName ?? "";
  let headerEndIdx = openIdx + 1;
  let prevEndPos = tokens[openIdx].to;
  const gapTriggers: TriggerRange[] = [];

  if (ENV_OPTIONAL_HEADER_ARGS.has(envName)) {
    const peek = skipWhitespaceTokens(tokens, headerEndIdx, endIdx);
    const optClose = matches.get(peek);
    if (
      peek < endIdx &&
      tokens[peek].kind === "bracket_open" &&
      optClose !== undefined &&
      optClose < endIdx &&
      tokens[optClose].kind === "bracket_close"
    ) {
      const argText = source.slice(tokens[peek].to, tokens[optClose].from).trim();
      if (argText === "t" || argText === "b" || argText === "c") {
        gapTriggers.push({ from: prevEndPos, to: tokens[peek].from });
        prevEndPos = tokens[optClose].to;
        headerEndIdx = optClose + 1;
      }
    }
  }

  if (ENV_MANDATORY_HEADER_ARGS.has(envName)) {
    const peek = skipWhitespaceTokens(tokens, headerEndIdx, endIdx);
    const argClose = matches.get(peek);
    if (
      peek < endIdx &&
      tokens[peek].kind === "brace_open" &&
      argClose !== undefined &&
      argClose < endIdx
    ) {
      gapTriggers.push({ from: prevEndPos, to: tokens[peek].from });
      headerEndIdx = argClose + 1;
    }
  }

  return { headerEndIdx, gapTriggers };
}

/**
 * Advances past optional (`[t]`/`[b]`/`[c]`) and mandatory (`{...}`) header arguments
 * immediately following `\begin{env}`. Shared by Pass-2 bar matching and env bracket building.
 */
export function resolveEnvHeaderEndIdx(
  source: string,
  tokens: readonly Token[],
  matches: ReadonlyMap<number, number>,
  openIdx: number,
  endIdx: number
): number {
  return resolveEnvHeader(source, tokens, matches, openIdx, endIdx).headerEndIdx;
}

export function createAtom(
  ctx: BuildContext,
  from: number,
  to: number,
  text: string,
  parent?: BracketObject
): AtomObject {
  const obj: AtomObject = {
    id: ctx.nextId++,
    kind: "atom",
    from,
    coreFrom: from,
    coreTo: to,
    to,
    text,
    parent,
    dependents: [],
    triggers: [{ from: to, to }],
  };
  ctx.allObjects.push(obj);
  return obj;
}

export function emitDegradedAtoms(
  ctx: BuildContext,
  from: number,
  to: number,
  out: LatexObject[],
  parent?: BracketObject
): LatexObject | undefined {
  let last: LatexObject | undefined;
  let i = from;
  while (i < to) {
    const step = codePointStep(ctx.source, i);
    const atom = createAtom(ctx, i, i + step, ctx.source.slice(i, i + step), parent);
    out.push(atom);
    last = atom;
    i += step;
  }
  return last;
}

export function createWord(
  ctx: BuildContext,
  from: number,
  to: number,
  text: string,
  parent?: BracketObject
): WordObject {
  const obj: WordObject = {
    id: ctx.nextId++,
    kind: "word",
    from,
    coreFrom: from,
    coreTo: to,
    to,
    text,
    parent,
    dependents: [],
    triggers: [{ from: to, to }],
  };
  ctx.allObjects.push(obj);
  return obj;
}

export function attachDependent(host: LatexObject | undefined, dep: LatexObject): void {
  if (!host) return;
  const rootHost = host.host ?? host;
  dep.host = rootHost;
  rootHost.dependents.push(dep);
}

export function absorbTrailingSpace(obj: LatexObject, spaceEnd: number): void {
  obj.to = spaceEnd;
  const lastTrigger = obj.triggers[obj.triggers.length - 1];
  if (lastTrigger) {
    lastTrigger.to = spaceEnd;
  }
}

export function buildBracketTriggers(
  _subtype: BracketSubtype,
  slots: readonly Slot[],
  coreTo: number,
  headTo?: number,
  extraOpenTriggers?: readonly TriggerRange[]
): TriggerRange[] {
  const triggers: TriggerRange[] = [];

  if (headTo !== undefined) {
    const firstOpen = slots[0]?.openFrom ?? headTo;
    triggers.push({ from: headTo, to: firstOpen });
  }
  if (extraOpenTriggers) {
    for (const tr of extraOpenTriggers) {
      triggers.push(tr);
    }
  }

  for (let s = 0; s < slots.length; s++) {
    const slot = slots[s];
    triggers.push({ from: slot.openCoreTo, to: slot.bodyFrom });
    if (s < slots.length - 1) {
      const nextSlot = slots[s + 1];
      triggers.push({ from: slot.closeTo, to: nextSlot.openFrom });
    }
  }

  triggers.push({ from: coreTo, to: coreTo });
  return triggers;
}
