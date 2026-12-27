export type ObjectKind = "bracket" | "word" | "atom";

export type BracketSubtype =
  | "delim"
  | "env"
  | "cmd"
  | "group"
  | "script";

export type SlotMode = "math" | "text" | "raw";

export interface Slot {
  openFrom: number;
  openCoreTo: number;
  bodyFrom: number;
  bodyTo: number;
  /**
   * Start of the closing delimiter's protected leading line break when a math-mode closing
   * delimiter sits on its own line; omitted when equal to `bodyTo`.
   */
  closeFrom?: number;
  closeTo: number;
  children: LatexObject[];
  mode: SlotMode;
}

export function isMathSlot(slot: Slot): boolean {
  return slot.mode === "math";
}

export function isTextSlot(slot: Slot): boolean {
  return slot.mode === "text";
}

export function isRawSlot(slot: Slot): boolean {
  return slot.mode === "raw";
}

export function resolveChildSlotMode(parentMode: SlotMode, declaredMode: SlotMode): SlotMode {
  if (declaredMode === "raw") return "raw";
  if (parentMode === "text" || declaredMode === "text") return "text";
  return "math";
}

export interface TextSpan {
  from: number;
  to: number;
}

export type TriggerRange = TextSpan;

export interface MathParseOptions {
  /**
   * Enables partial non-nested parsing for `|` and `∥`:
   * same-level even occurrences pair sequentially, while same-level odd
   * occurrences stay plain atoms and are exposed in `MathTree.oddBarSpans`.
   */
  parseAmbiguousBars?: boolean;
}

interface BaseLatexObject {
  id: number;
  kind: ObjectKind;
  from: number;
  coreFrom: number;
  coreTo: number;
  to: number;
  parent?: BracketObject;
  host?: LatexObject;
  dependents: LatexObject[];
  triggers: TriggerRange[];
}

export interface BracketObject extends BaseLatexObject {
  kind: "bracket";
  subtype: BracketSubtype;
  name?: string;
  headTo?: number;
  slots: Slot[];
}

export interface WordObject extends BaseLatexObject {
  kind: "word";
  text: string;
}

export interface AtomObject extends BaseLatexObject {
  kind: "atom";
  text: string;
}

export type LatexObject = BracketObject | WordObject | AtomObject;

export interface MathTree {
  source: string;
  roots: LatexObject[];
  allObjects: LatexObject[];
  oddBarSpans: TextSpan[];
}

export interface DeleteSpan {
  from: number;
  to: number;
}

export type StructuralJumpMode = "rightSingle" | "rightMulti" | "leftSingle" | "leftMulti";

export interface JumpSegment {
  coreFrom: number;
  coreTo: number;
  to: number;
  isSolid: boolean;
  solidRunFrom: number;
  solidRunTo: number;
}
