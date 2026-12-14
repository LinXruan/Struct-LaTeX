import { cursorLineDown, cursorLineUp } from "@codemirror/commands";
import { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { findCaretStopIndex, resolveVisualJumpTarget } from "../../visual/caretModel";
import { resolveShiftHomeEnd, stepStructuralSelection } from "../../visual/selectionCommands";
import { resolveStructuralSelection } from "../../visual/selectionModel";
import { analyzeMathRegion, MathRegion } from "../mathRegion";
import { findVerticalCaretStop, MeasuredGeometry } from "./geometryMap";
import { VisualActiveContext } from "./visualEditSession";

/**
 * Returns true when a block math region spans full line(s) and is replaced as a CM6 block widget.
 */
export function isStandaloneBlockMath(doc: Text, region: MathRegion): boolean {
  if (!region.isBlock) return false;
  const startLine = doc.lineAt(region.blockFrom);
  const endLine = doc.lineAt(region.blockTo);
  return region.blockFrom === startLine.from && region.blockTo === endLine.to;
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
    let targetRelPos: number | null = null;
    if (region.contentFrom !== region.contentTo) {
      const analyzed = analyzeMathRegion(this.view.state, region, {
        parseAmbiguousBars: this.parseAmbiguousBars,
      });
      targetRelPos = resolveVisualJumpTarget(
        analyzed.tree,
        relPos,
        stops,
        analyzed.jumpSegments,
        dir === -1 ? "leftSingle" : "rightSingle"
      );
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
    const { doc } = this.view.state;
    const { region } = this.active;
    if (isStandaloneBlockMath(doc, region)) {
      const startLine = doc.lineAt(region.blockFrom);
      const endLine = doc.lineAt(region.blockTo);
      const target =
        dir === -1
          ? startLine.number > 1
            ? doc.line(startLine.number - 1).to
            : 0
          : endLine.number < doc.lines
            ? doc.line(endLine.number + 1).from
            : doc.length;
      this.dispatchCursor(target);
      this.returnFocus();
      return;
    }
    this.dispatchCursor(dir === -1 ? region.blockFrom : region.blockTo);
    this.returnFocus();
  }

  exitVertically(dir: -1 | 1): void {
    const { doc } = this.view.state;
    const { region } = this.active;
    if (region.isBlock) {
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

    const targetOffset = stops[targetIdx].offset;
    if (targetOffset === relAnchor) {
      this.dispatchCursor(contentFrom + relAnchor);
    } else {
      const norm = resolveStructuralSelection(tree, relAnchor, targetOffset);
      if (norm) this.dispatchSelection(contentFrom + norm.anchor, contentFrom + norm.head);
    }
    return true;
  }
}
