import { BracketObject, LatexObject, MathTree, Slot } from "../parser/types";
import { getChildSlotContext } from "./visualProjection";
import {
  collectTextSlotSegments,
  isAlignBreakWord,
  isEnvSeparator,
  isInvisibleModifier,
  isTextModeCompatibleBracket,
} from "./visualTreeModel";

export interface VisualSelectionRange {
  /** Normalized selection anchor (relative to math block content start) */
  anchor: number;
  /** Normalized selection head (relative to math block content start) */
  head: number;
  /** Lower bound `Math.min(anchor, head)` */
  from: number;
  /** Upper bound `Math.max(anchor, head)` */
  to: number;
  /** Owning slot key of the normalized selection */
  slotKey: string;
}

export interface SelectableUnit {
  from: number;
  coreTo: number;
  to: number;
  objects: LatexObject[];
  bracket?: BracketObject;
  isSeparator?: boolean;
  isAlignBreak?: boolean;
  spaceOffset?: number;
}

export interface ContainerInfo {
  slotKey: string;
  bodyFrom: number;
  bodyTo: number;
  textMode: boolean;
  inEnv: boolean;
  inLeftRight: boolean;
  parentBracket?: BracketObject;
  units: SelectableUnit[];
}

export interface ResolvedContainerSpan {
  container: ContainerInfo;
  firstIdx: number;
  lastIdx: number;
  forward: boolean;
}

export interface ContainerPathFrame {
  container: ContainerInfo;
  viaUnitIdx?: number;
}

function buildTextUnits(slot: Slot, source: string): SelectableUnit[] {
  return collectTextSlotSegments(slot, source).map((seg) =>
    seg.kind === "space"
      ? { from: seg.offset, coreTo: seg.endOffset, to: seg.endOffset, objects: [], spaceOffset: seg.offset }
      : {
          from: seg.child.coreFrom,
          coreTo: seg.child.to,
          to: seg.child.to,
          objects: [seg.child],
          bracket:
            seg.child.kind === "bracket" &&
            !isInvisibleModifier(seg.child) &&
            isTextModeCompatibleBracket(seg.child, source)
              ? seg.child
              : undefined,
        }
  );
}

function buildMathUnits(objects: readonly LatexObject[], inEnv: boolean): SelectableUnit[] {
  const units: SelectableUnit[] = [];
  for (const obj of objects) {
    if (isInvisibleModifier(obj)) {
      const prev = units[units.length - 1];
      if (prev && !prev.isSeparator) {
        prev.objects.push(obj);
        prev.to = obj.to;
      } else {
        units.push({
          from: obj.coreFrom,
          coreTo: obj.coreTo,
          to: obj.to,
          objects: [obj],
        });
      }
      continue;
    }
    units.push({
      from: obj.coreFrom,
      coreTo: obj.coreTo,
      to: obj.to,
      objects: [obj],
      bracket: obj.kind === "bracket" ? obj : undefined,
      isSeparator: isEnvSeparator(obj, inEnv),
      isAlignBreak: isAlignBreakWord(obj),
    });
  }
  return units;
}

function findOverlappingUnitSpan(
  units: readonly SelectableUnit[],
  lo: number,
  hi: number
): { firstIdx: number; lastIdx: number } | null {
  if (units.length === 0 || hi <= lo) return null;
  let firstIdx = -1;
  let lastIdx = -1;

  for (let i = 0; i < units.length; i++) {
    if (units[i].to > lo && units[i].from < hi) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    }
  }
  return firstIdx === -1 ? null : { firstIdx, lastIdx };
}

/**
 * If a selection starts on a dependent postfix unit (e.g. `_{x}` or `^{2}`), expands the
 * start index left to include its host unit so the resulting LaTeX stays structurally valid.
 */
export function expandStartToHost(units: readonly SelectableUnit[], firstIdx: number): number {
  const host = units[firstIdx]?.objects[0]?.host;
  if (!host) return firstIdx;
  for (let i = firstIdx - 1; i >= 0; i--) {
    if (units[i].objects.includes(host)) return i;
  }
  return firstIdx;
}

/**
 * Container tree and LCA structural selection model over a parsed `MathTree`.
 */
export class VisualSelectionModel {
  constructor(private readonly tree: MathTree) {}

  makeRootContainer(): ContainerInfo {
    const units = buildMathUnits(this.tree.roots, false);
    return {
      slotKey: "root",
      bodyFrom: units.length > 0 ? units[0].from : 0,
      bodyTo: units.length > 0 ? units[units.length - 1].to : this.tree.source.length,
      textMode: false,
      inEnv: false,
      inLeftRight: false,
      units,
    };
  }

  private makeSlotContainer(bracket: BracketObject, slotIdx: number): ContainerInfo {
    const slot = bracket.slots[slotIdx];
    const childCtx = getChildSlotContext(bracket, this.tree.source);
    const textMode = slot.mode === "text";
    return {
      slotKey: `${bracket.id}:${slotIdx}`,
      bodyFrom: slot.bodyFrom,
      bodyTo: slot.bodyTo,
      textMode,
      inEnv: childCtx.inEnv,
      inLeftRight: childCtx.inLeftRight,
      parentBracket: bracket,
      units: textMode
        ? buildTextUnits(slot, this.tree.source)
        : buildMathUnits(slot.children, childCtx.inEnv),
    };
  }

  findContainerPath(relPos: number): ContainerPathFrame[] {
    const root = this.makeRootContainer();
    const path: ContainerPathFrame[] = [{ container: root }];

    let cur = root;
    while (true) {
      let descended = false;
      for (let i = 0; i < cur.units.length; i++) {
        const bracket = cur.units[i].bracket;
        if (!bracket || relPos < bracket.coreFrom || relPos > bracket.coreTo) continue;

        for (let s = 0; s < bracket.slots.length; s++) {
          const slot = bracket.slots[s];
          if (slot.mode === "raw") continue;
          const hasCloseDelim = slot.bodyTo < slot.closeTo;
          const slotStart = slot.mode === "math" ? slot.openCoreTo : slot.bodyFrom;
          const inside = hasCloseDelim
            ? relPos >= slotStart && relPos <= slot.bodyTo
            : relPos >= slotStart && relPos < slot.bodyTo;
          if (inside) {
            const next = this.makeSlotContainer(bracket, s);
            path.push({ container: next, viaUnitIdx: i });
            cur = next;
            descended = true;
            break;
          }
        }
        if (descended) break;
      }
      if (!descended) break;
    }

    return path;
  }

  resolveContainerSpan(rawAnchor: number, rawHead: number): ResolvedContainerSpan | null {
    if (rawAnchor === rawHead) return null;
    const pathA = this.findContainerPath(rawAnchor);
    const pathH = this.findContainerPath(rawHead);

    let lcaDepth = 0;
    const maxCommon = Math.min(pathA.length, pathH.length);
    while (
      lcaDepth + 1 < maxCommon &&
      pathA[lcaDepth + 1].container.slotKey === pathH[lcaDepth + 1].container.slotKey
    ) {
      lcaDepth++;
    }

    const lca = pathA[lcaDepth].container;
    if (lca.units.length === 0) return null;

    const aSubIdx = pathA.length > lcaDepth + 1 ? pathA[lcaDepth + 1].viaUnitIdx : undefined;
    const hSubIdx = pathH.length > lcaDepth + 1 ? pathH[lcaDepth + 1].viaUnitIdx : undefined;
    const aFrom = aSubIdx !== undefined ? lca.units[aSubIdx].from : rawAnchor;
    const aTo = aSubIdx !== undefined ? lca.units[aSubIdx].to : rawAnchor;
    const hFrom = hSubIdx !== undefined ? lca.units[hSubIdx].from : rawHead;
    const hTo = hSubIdx !== undefined ? lca.units[hSubIdx].to : rawHead;

    const span = findOverlappingUnitSpan(lca.units, Math.min(aFrom, hFrom), Math.max(aTo, hTo));
    if (!span) return null;

    const firstIdx = expandStartToHost(lca.units, span.firstIdx);
    return { container: lca, firstIdx, lastIdx: span.lastIdx, forward: rawAnchor <= rawHead };
  }

  resolveStructuralSelection(rawAnchor: number, rawHead: number): VisualSelectionRange | null {
    const resolved = this.resolveContainerSpan(rawAnchor, rawHead);
    if (!resolved) return null;
    const from = resolved.container.units[resolved.firstIdx].from;
    const to = resolved.container.units[resolved.lastIdx].to;
    return {
      anchor: resolved.forward ? from : to,
      head: resolved.forward ? to : from,
      from,
      to,
      slotKey: resolved.container.slotKey,
    };
  }

  getFormulaSelectableSpan(): { from: number; to: number } | null {
    const root = this.makeRootContainer();
    if (root.units.length === 0) return null;
    return { from: root.units[0].from, to: root.units[root.units.length - 1].to };
  }
}

export function resolveContainerSpan(
  tree: MathTree,
  rawAnchor: number,
  rawHead: number
): ResolvedContainerSpan | null {
  return new VisualSelectionModel(tree).resolveContainerSpan(rawAnchor, rawHead);
}

/**
 * Normalizes `(rawAnchor, rawHead)` into a structurally valid, balanced LaTeX selection
 * via LCA upward lifting across nested slots.
 */
export function resolveStructuralSelection(
  tree: MathTree,
  rawAnchor: number,
  rawHead: number
): VisualSelectionRange | null {
  return new VisualSelectionModel(tree).resolveStructuralSelection(rawAnchor, rawHead);
}

export function getFormulaSelectableSpan(tree: MathTree): { from: number; to: number } | null {
  return new VisualSelectionModel(tree).getFormulaSelectableSpan();
}

export function isFullFormulaSelection(tree: MathTree, selFrom: number, selTo: number): boolean {
  const rootSpan = getFormulaSelectableSpan(tree);
  return rootSpan !== null && selFrom <= rootSpan.from && selTo >= rootSpan.to;
}
