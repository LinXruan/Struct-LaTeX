import { cursorLineDown, cursorLineUp } from "@codemirror/commands";
import { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { findCaretStopIndex } from "../../visual/caretModel";
import { resolveShiftHomeEnd, stepStructuralSelection } from "../../visual/selectionCommands";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import {
  resolveMathBlockExit,
  resolveMathBlockLeftExit,
} from "../mathBlockExit";
import { dispatchJumpAction } from "../smartJump";
import { findVerticalCaretStop } from "./caretGeometry";
import { MeasuredGeometry } from "./geometryMap";
import { VisualActiveContext } from "./visualEditSession";

const HORIZONTAL_WHITESPACE_ONLY_RE = /^[ \t]*$/;

/**
 * Returns true when a block math region occupies its line(s) exclusively aside from optional
 * leading/trailing horizontal whitespace, matching Obsidian Live Preview's block `.math-block`
 * widget layout (`Decoration.replace({ block: true })` on `[blockFrom, blockTo]`).
 */
export function isStandaloneBlockMath(doc: Text, region: MathRegion): boolean {
  if (!region.isBlock) return false;
  const startLine = doc.lineAt(region.blockFrom);
  const endLine = doc.lineAt(region.blockTo);
  return (
    HORIZONTAL_WHITESPACE_ONLY_RE.test(doc.sliceString(startLine.from, region.blockFrom)) &&
    HORIZONTAL_WHITESPACE_ONLY_RE.test(doc.sliceString(region.blockTo, endLine.to))
  );
}

/**
 * Resolves the outer cursor destination when skipping over a rendered math region
 * via `ArrowLeft` / `ArrowRight` while arrow-key entry is disabled.
 */
export function resolveArrowSkipTarget(doc: Text, region: MathRegion, dir: -1 | 1): number {
  if (isStandaloneBlockMath(doc, region)) {
    if (dir === 1) {
      const endLine = doc.lineAt(region.blockTo);
      return endLine.number < doc.lines ? doc.line(endLine.number + 1).from : region.blockTo;
    }
    const startLine = doc.lineAt(region.blockFrom);
    return startLine.number > 1 ? doc.line(startLine.number - 1).to : region.blockFrom;
  }
  return dir === 1 ? region.blockTo : region.blockFrom;
}

/**
 * Handles caret motion, vertical geometric navigation, Shift+navigation structural selection,
 * Home/End slot edges, and clean horizontal/vertical exits from an active visual math formula.
 */
export class VisualNavigator {
  constructor(
    private readonly view: EditorView,
    private readonly active: VisualActiveContext,
    private readonly geom: MeasuredGeometry | null,
    private readonly parseAmbiguousBars: boolean,
    private readonly returnFocus: () => void
  ) {}

  dispatchCursor(pos: number): void {
    this.view.dispatch({
      selection: { anchor: pos },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  dispatchSelection(anchor: number, head: number): void {
    this.view.dispatch({
      selection: { anchor, head },
      scrollIntoView: true,
      userEvent: "select.struct-latex",
    });
  }

  moveHorizontal(relPos: number, dir: -1 | 1): void {
    const { region, stops } = this.active;
    if (stops.length === 0) {
      this.exitHorizontally(dir);
      return;
    }

    const curIdx = findCaretStopIndex(stops, relPos);
    const curStop = stops[curIdx];
    const inCurStopRange =
      curStop !== undefined &&
      relPos >= (curStop.rangeFrom ?? curStop.offset) &&
      relPos <= (curStop.rangeTo ?? curStop.offset);

    let targetRelPos: number | null = null;
    if (inCurStopRange) {
      const targetIdx = curIdx + dir;
      if (targetIdx >= 0 && targetIdx < stops.length) {
        targetRelPos = stops[targetIdx].offset;
      }
    } else if (dir === 1) {
      for (let i = 0; i < stops.length; i++) {
        if (stops[i].offset > relPos) {
          targetRelPos = stops[i].offset;
          break;
        }
      }
    } else {
      for (let i = stops.length - 1; i >= 0; i--) {
        if (stops[i].offset < relPos) {
          targetRelPos = stops[i].offset;
          break;
        }
      }
    }

    if (targetRelPos !== null) {
      this.dispatchCursor(region.contentFrom + targetRelPos);
    } else {
      this.exitHorizontally(dir);
    }
  }

  moveVerticalFromIndex(stopIdx: number, dir: -1 | 1): void {
    const targetIdx = this.geom
      ? findVerticalCaretStop(this.active.stops, stopIdx, this.geom, dir)
      : null;
    if (targetIdx !== null) {
      this.dispatchCursor(this.active.region.contentFrom + this.active.stops[targetIdx].offset);
    } else {
      this.exitVertically(dir);
    }
  }

  moveHomeEnd(curIdx: number, isEnd: boolean): void {
    const { stops, region } = this.active;
    if (stops.length === 0 || curIdx < 0) return;

    const slotKey = stops[curIdx].slotKey;
    let slotEdge = curIdx;
    if (isEnd) {
      for (let i = curIdx; i < stops.length; i++) {
        if (stops[i].slotKey === slotKey) slotEdge = i;
      }
    } else {
      for (let i = curIdx; i >= 0; i--) {
        if (stops[i].slotKey === slotKey) slotEdge = i;
      }
    }

    const targetIdx = slotEdge !== curIdx ? slotEdge : isEnd ? stops.length - 1 : 0;
    this.dispatchCursor(region.contentFrom + stops[targetIdx].offset);
  }

  exitHorizontally(dir: -1 | 1): void {
    const { region } = this.active;
    const exitAction =
      dir === -1
        ? resolveMathBlockLeftExit(this.view.state, region)
        : resolveMathBlockExit(this.view.state, region);
    if (exitAction) {
      dispatchJumpAction(this.view, exitAction);
    } else {
      this.dispatchCursor(dir === -1 ? region.blockFrom : region.blockTo);
    }
    this.returnFocus();
  }

  exitVertically(dir: -1 | 1): void {
    const { doc } = this.view.state;
    const { region } = this.active;
    if (isStandaloneBlockMath(doc, region)) {
      const target =
        dir === -1
          ? doc.lineAt(region.blockFrom).number > 1
            ? doc.line(doc.lineAt(region.blockFrom).number - 1).to
            : 0
          : doc.lineAt(region.blockTo).number < doc.lines
            ? doc.line(doc.lineAt(region.blockTo).number + 1).from
            : doc.length;
      this.dispatchCursor(target);
      this.returnFocus();
      return;
    }

    this.dispatchCursor(dir === -1 ? region.blockFrom : region.blockTo);
    this.returnFocus();
    if (dir === -1) cursorLineUp(this.view);
    else cursorLineDown(this.view);
  }

  handleShiftNavigation(event: KeyboardEvent): boolean {
    if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = event.key;
    if (
      key !== "ArrowLeft" &&
      key !== "ArrowRight" &&
      key !== "ArrowUp" &&
      key !== "ArrowDown" &&
      key !== "Home" &&
      key !== "End"
    ) {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    const { region, stops } = this.active;
    if (region.contentFrom === region.contentTo) return true;

    const sel = this.view.state.selection.main;
    const contentFrom = region.contentFrom;
    const relAnchor = sel.anchor - contentFrom;
    const relHead = sel.head - contentFrom;
    const tree = analyzeMathRegion(this.view.state, region, {
      parseAmbiguousBars: this.parseAmbiguousBars,
    }).tree;

    if (key === "ArrowLeft" || key === "ArrowRight") {
      const next = stepStructuralSelection(tree, relAnchor, relHead, key === "ArrowLeft" ? -1 : 1);
      if (next) this.dispatchSelection(contentFrom + next.anchor, contentFrom + next.head);
      return true;
    }

    if (key === "Home" || key === "End") {
      const next = resolveShiftHomeEnd(tree, stops, relAnchor, relHead, key === "End");
      if (next) this.dispatchSelection(contentFrom + next.anchor, contentFrom + next.head);
      return true;
    }

    if (!this.geom) return true;
    const curIdx = findCaretStopIndex(stops, relHead);
    const targetIdx = findVerticalCaretStop(stops, curIdx, this.geom, key === "ArrowUp" ? -1 : 1);
    if (targetIdx === null) return true;

    const effectiveAnchor = sel.empty && stops[curIdx] ? stops[curIdx].offset : relAnchor;
    const targetOffset = stops[targetIdx].offset;
    if (targetOffset === effectiveAnchor) {
      this.dispatchCursor(contentFrom + effectiveAnchor);
    } else {
      const norm = resolveStructuralSelection(tree, effectiveAnchor, targetOffset);
      if (norm) this.dispatchSelection(contentFrom + norm.anchor, contentFrom + norm.head);
    }
    return true;
  }
}
