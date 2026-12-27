import {
  COMMAND_SIGNATURES,
  POSTFIX_MODIFIER_COMMANDS,
} from "./commandTable";
import {
  buildBracketTriggers,
  BuildContext,
  createWord,
  hasLineBreakBefore,
  matchCommandSignatureSlots,
  MatchedCommandSlot,
  resolveEnvHeader,
  resolveTrailingSpaceEnd,
  skipWhitespaceTokens,
} from "./objectFactory";
import {
  BracketObject,
  BracketSubtype,
  LatexObject,
  resolveChildSlotMode,
  Slot,
  SlotMode,
  TriggerRange,
} from "./types";

export interface PendingSlotBuild {
  slot: Slot;
  bodyStartIdx: number;
  closeIdx: number;
  parent: BracketObject;
}

export interface BracketShellResult {
  node: BracketObject;
  pendingSlots: PendingSlotBuild[];
}

export interface CommandOrScriptShellResult {
  node: LatexObject;
  nextIdx: number;
  pendingSlots: PendingSlotBuild[];
}

interface SlotDraft {
  slot: Slot;
  bodyStartIdx: number;
  closeIdx: number;
}

function createSlotDraft(
  ctx: BuildContext,
  openFrom: number,
  openCoreTo: number,
  bodyCandidateIdx: number,
  closeIdx: number,
  mode: SlotMode
): SlotDraft {
  const closeTok = ctx.tokens[closeIdx];
  const bodyStartIdx =
    mode !== "math"
      ? bodyCandidateIdx
      : skipWhitespaceTokens(ctx.tokens, bodyCandidateIdx, closeIdx);
  let bodyFrom =
    bodyStartIdx > bodyCandidateIdx ? ctx.tokens[bodyStartIdx - 1].to : openCoreTo;
  let closeFrom = closeTok.from;

  if (mode === "math") {
    if (bodyStartIdx === closeIdx && bodyStartIdx > bodyCandidateIdx) {
      const wsTok = ctx.tokens[bodyStartIdx - 1];
      const protectedEnd = resolveTrailingSpaceEnd(wsTok, true);
      if (hasLineBreakBefore(wsTok, protectedEnd)) {
        bodyFrom = protectedEnd;
        closeFrom = protectedEnd;
      }
    } else if (bodyStartIdx < closeIdx) {
      const prevTok = ctx.tokens[closeIdx - 1];
      if (prevTok.kind === "whitespace") {
        closeFrom = resolveTrailingSpaceEnd(prevTok, true);
      }
    }
  }

  return {
    slot: {
      openFrom,
      openCoreTo,
      bodyFrom,
      bodyTo: closeTok.from,
      ...(closeFrom < closeTok.from ? { closeFrom } : {}),
      closeTo: closeTok.to,
      children: [],
      mode,
    },
    bodyStartIdx,
    closeIdx,
  };
}

function makeBracketNode(
  ctx: BuildContext,
  subtype: BracketSubtype,
  from: number,
  coreTo: number,
  slots: Slot[],
  parent: BracketObject | undefined,
  options?: { name?: string; headTo?: number; extraOpenTriggers?: readonly TriggerRange[] }
): BracketObject {
  const node: BracketObject = {
    id: ctx.nextId++,
    kind: "bracket",
    subtype,
    name: options?.name,
    headTo: options?.headTo,
    from,
    coreFrom: from,
    coreTo,
    to: coreTo,
    parent,
    dependents: [],
    slots,
    triggers: buildBracketTriggers(
      subtype,
      slots,
      coreTo,
      options?.headTo,
      options?.extraOpenTriggers
    ),
  };
  ctx.allObjects.push(node);
  return node;
}

function draftsToPending(node: BracketObject, drafts: readonly SlotDraft[]): PendingSlotBuild[] {
  const pending: PendingSlotBuild[] = [];
  for (const draft of drafts) {
    if (draft.slot.mode === "raw") continue;
    pending.push({
      slot: draft.slot,
      bodyStartIdx: draft.bodyStartIdx,
      closeIdx: draft.closeIdx,
      parent: node,
    });
  }
  return pending;
}

export function createEnvBracketShell(
  ctx: BuildContext,
  openIdx: number,
  closeIdx: number,
  parentMode: SlotMode,
  parent?: BracketObject
): BracketShellResult {
  const openTok = ctx.tokens[openIdx];
  const closeTok = ctx.tokens[closeIdx];
  const envName = openTok.envName ?? "";
  const { headerEndIdx, gapTriggers } = resolveEnvHeader(
    ctx.source,
    ctx.tokens,
    ctx.matches,
    openIdx,
    closeIdx
  );

  const openCoreTo = headerEndIdx > openIdx + 1 ? ctx.tokens[headerEndIdx - 1].to : openTok.to;
  const slotMode = resolveChildSlotMode(parentMode, "math");
  const draft = createSlotDraft(ctx, openTok.from, openCoreTo, headerEndIdx, closeIdx, slotMode);
  const node = makeBracketNode(ctx, "env", openTok.from, closeTok.to, [draft.slot], parent, {
    name: envName,
    extraOpenTriggers: gapTriggers.length > 0 ? gapTriggers : undefined,
  });

  return { node, pendingSlots: draftsToPending(node, [draft]) };
}

export function createPairedBracketShell(
  ctx: BuildContext,
  openIdx: number,
  closeIdx: number,
  subtype: BracketSubtype,
  parentMode: SlotMode,
  parent?: BracketObject
): BracketShellResult {
  const openTok = ctx.tokens[openIdx];
  const closeTok = ctx.tokens[closeIdx];
  const slotMode = resolveChildSlotMode(parentMode, "math");
  const draft = createSlotDraft(ctx, openTok.from, openTok.to, openIdx + 1, closeIdx, slotMode);
  const node = makeBracketNode(ctx, subtype, openTok.from, closeTok.to, [draft.slot], parent);

  return { node, pendingSlots: draftsToPending(node, [draft]) };
}

export function tryCreateCommandBracketShell(
  ctx: BuildContext,
  cmdIdx: number,
  endIdx: number,
  parentMode: SlotMode,
  parent?: BracketObject
): { node: BracketObject; nextIdx: number; pendingSlots: PendingSlotBuild[] } | null {
  const cmdTok = ctx.tokens[cmdIdx];
  const sig = COMMAND_SIGNATURES.get(cmdTok.text);
  let slotRanges: MatchedCommandSlot[];
  let cursor: number;
  let headTo = cmdTok.to;
  let name = cmdTok.text;

  if (sig) {
    const matched = matchCommandSignatureSlots(
      ctx.tokens,
      ctx.matches,
      cmdIdx,
      endIdx,
      sig,
      true
    );
    if (!matched || matched.slots.length === 0) return null;
    slotRanges = matched.slots;
    cursor = matched.nextIdx;
    headTo = matched.headTo;
    if (matched.starred) name = `${cmdTok.text}*`;
  } else {
    // Unknown command: only absorb an immediately adjacent `{...}` (never `[...]`)
    cursor = cmdIdx + 1;
    const closeIdx = ctx.matches.get(cursor);
    if (
      cursor < endIdx &&
      ctx.tokens[cursor].kind === "brace_open" &&
      closeIdx !== undefined &&
      closeIdx < endIdx
    ) {
      slotRanges = [{ openIdx: cursor, closeIdx, mode: "math" }];
      cursor = closeIdx + 1;
    } else {
      return null;
    }
  }

  const lastCloseTok = ctx.tokens[slotRanges[slotRanges.length - 1].closeIdx];
  const drafts = slotRanges.map((r) => {
    const openTok = ctx.tokens[r.openIdx];
    const resolvedMode = resolveChildSlotMode(parentMode, r.mode);
    return createSlotDraft(ctx, openTok.from, openTok.to, r.openIdx + 1, r.closeIdx, resolvedMode);
  });

  const node = makeBracketNode(
    ctx,
    "cmd",
    cmdTok.from,
    lastCloseTok.to,
    drafts.map((d) => d.slot),
    parent,
    { name, headTo }
  );

  return { node, nextIdx: cursor, pendingSlots: draftsToPending(node, drafts) };
}

export function tryCreateScriptShell(
  ctx: BuildContext,
  opIdx: number,
  endIdx: number,
  parentMode: SlotMode,
  parent?: BracketObject
): CommandOrScriptShellResult | null {
  const opTok = ctx.tokens[opIdx];
  const argIdx = skipWhitespaceTokens(ctx.tokens, opIdx + 1, endIdx);
  if (argIdx >= endIdx) return null;

  const argTok = ctx.tokens[argIdx];

  if (argTok.kind === "brace_open") {
    const closeIdx = ctx.matches.get(argIdx);
    if (closeIdx === undefined || closeIdx >= endIdx) return null;
    const closeTok = ctx.tokens[closeIdx];
    const slotMode = resolveChildSlotMode(parentMode, "math");
    const draft = createSlotDraft(ctx, argTok.from, argTok.to, argIdx + 1, closeIdx, slotMode);
    const node = makeBracketNode(ctx, "script", opTok.from, closeTok.to, [draft.slot], parent, {
      name: opTok.text,
      headTo: opTok.to,
    });
    return { node, nextIdx: closeIdx + 1, pendingSlots: draftsToPending(node, [draft]) };
  }

  // Brace-less command bracket script (`a_\mathbb{R}`, `e^\frac{1}{2}`, `a_\sqrt{2}`)
  if (argTok.kind === "command" && !POSTFIX_MODIFIER_COMMANDS.has(argTok.text)) {
    const sig = COMMAND_SIGNATURES.get(argTok.text);
    if (sig && sig.mandatory > 0) {
      const cmdBuilt = tryCreateCommandBracketShell(ctx, argIdx, endIdx, parentMode, undefined);
      if (cmdBuilt) {
        const slot: Slot = {
          openFrom: opTok.to,
          openCoreTo: opTok.to,
          bodyFrom: argTok.from,
          bodyTo: cmdBuilt.node.coreTo,
          closeTo: cmdBuilt.node.coreTo,
          children: [cmdBuilt.node],
          mode: resolveChildSlotMode(parentMode, "math"),
        };
        const node = makeBracketNode(ctx, "script", opTok.from, cmdBuilt.node.coreTo, [slot], parent, {
          name: opTok.text,
          headTo: opTok.to,
        });
        cmdBuilt.node.parent = node;
        return { node, nextIdx: cmdBuilt.nextIdx, pendingSlots: cmdBuilt.pendingSlots };
      }
    }
  }

  // Brace-less single-token script (`_2`, `^n`, `_\alpha`) is a solid WordObject
  if (
    argTok.kind === "atom" ||
    argTok.kind === "prime" ||
    (argTok.kind === "command" && !POSTFIX_MODIFIER_COMMANDS.has(argTok.text))
  ) {
    const word = createWord(
      ctx,
      opTok.from,
      argTok.to,
      ctx.source.slice(opTok.from, argTok.to),
      parent
    );
    return { node: word, nextIdx: argIdx + 1, pendingSlots: [] };
  }

  return null;
}
