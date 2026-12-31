import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { language } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  isTopLevelBlockEligibleLine,
  resolveBlockMathNormalizationIndent,
} from "../../src/editor/blockMathContainer";
import { resolveBlockMathPreviewTarget } from "../../src/editor/blockMathPreviewState";
import { isPosInMarkdownTable } from "../../src/editor/blockquoteContext";
import {
  isNestedEditorDom,
  isNodeOwnedByEditorDom,
  isTableCellEditorDom,
  isTableCellEditorState,
  isTargetInChildTableWidget,
  resolveActiveEditorView,
  resolveVisualHandleScrollContainer,
  setTableCellEditorEffect,
  tableCellEditorField,
} from "../../src/editor/editorHostContext";
import {
  canPromoteBlockMathToVisual,
  planEditorMathNormalization,
} from "../../src/editor/mathNormalization";
import { analyzeMathRegion, findMathRegion } from "../../src/editor/mathRegion";
import { mustStaySingleLine } from "../../src/editor/smartInput";
import {
  attachVisualViewFocusBridge,
  isVisualProxyFocusedInEditor,
  VISUAL_PROXY_CLASS,
} from "../../src/editor/visual/visualEditorFocusBridge";
import { VisualEditSession } from "../../src/editor/visual/visualEditSession";
import { VisualMathRuntime } from "../../src/editor/visual/visualMathRuntime";
import { resolveRegionFromClickedMathEl } from "../../src/editor/visual/visualRegionLocator";
import { createDefaultRules } from "../../src/input/defaultRules";
import { compileRules } from "../../src/input/ruleCompiler";
import { DEFAULT_PLUGIN_SETTINGS } from "../../src/input/types";
import { collectCaretStops } from "../../src/visual/caretModel";
import { createFullHyperMdLanguage } from "../helpers/mockHyperMdLang";

interface FakeEl {
  readonly classes: Set<string>;
  parentElement: FakeEl | null;
  children: FakeEl[];
  ownerDocument: {
    hasFocus: () => boolean;
    activeElement: unknown;
    defaultView: null;
  };
  readonly isConnected: boolean;
  classList: {
    contains: (cls: string) => boolean;
  };
  contains: (node: unknown) => boolean;
  closest: (selector: string) => FakeEl | null;
  appendChild: (child: FakeEl) => FakeEl;
}

function makeFakeEl(
  doc: { hasFocus: () => boolean; activeElement: unknown; defaultView: null },
  classes: string[]
): FakeEl {
  const classSet = new Set(classes);
  const el: FakeEl = {
    classes: classSet,
    parentElement: null,
    children: [],
    ownerDocument: doc,
    isConnected: true,
    classList: {
      contains: (cls: string) => classSet.has(cls),
    },
    contains(node: unknown): boolean {
      if (node === el) return true;
      return el.children.some((child) => child.contains(node));
    },
    closest(selector: string): FakeEl | null {
      const selectors = selector
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      let cur: FakeEl | null = el;
      while (cur) {
        for (const s of selectors) {
          if (s.startsWith(".") && cur.classes.has(s.slice(1))) {
            return cur;
          }
        }
        cur = cur.parentElement;
      }
      return null;
    },
    appendChild(child: FakeEl): FakeEl {
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
  };
  return el;
}

function makeNestedTableDom() {
  const doc = {
    hasFocus: () => true,
    activeElement: null as unknown,
    defaultView: null,
  };
  const outerEditor = makeFakeEl(doc, ["cm-editor"]);
  const outerScroller = outerEditor.appendChild(makeFakeEl(doc, ["cm-scroller"]));
  const outerContent = outerScroller.appendChild(makeFakeEl(doc, ["cm-content"]));
  const outerMath = outerContent.appendChild(makeFakeEl(doc, ["math"]));

  const tableWidget = outerContent.appendChild(makeFakeEl(doc, ["cm-embed-block", "cm-table-widget"]));
  const inactiveCellMath = tableWidget.appendChild(makeFakeEl(doc, ["math", "math-inline"]));

  const cellWrapper = tableWidget.appendChild(makeFakeEl(doc, ["table-cell-wrapper"]));
  const cellEditor = cellWrapper.appendChild(makeFakeEl(doc, ["cm-editor"]));
  const cellScroller = cellEditor.appendChild(makeFakeEl(doc, ["cm-scroller"]));
  const cellContent = cellScroller.appendChild(makeFakeEl(doc, ["cm-content"]));
  const cellMath = cellContent.appendChild(makeFakeEl(doc, ["math"]));
  const cellProxy = cellContent.appendChild(makeFakeEl(doc, [VISUAL_PROXY_CLASS]));
  const outerProxy = outerContent.appendChild(makeFakeEl(doc, [VISUAL_PROXY_CLASS]));

  return {
    doc,
    outerEditor,
    outerScroller,
    outerContent,
    outerMath,
    outerProxy,
    tableWidget,
    inactiveCellMath,
    cellWrapper,
    cellEditor,
    cellScroller,
    cellContent,
    cellMath,
    cellProxy,
  };
}

function makeMathState(docText: string, cursor: number, inTableCell = false): EditorState {
  let state = EditorState.create({
    doc: docText,
    selection: EditorSelection.cursor(cursor),
    extensions: [language.of(createFullHyperMdLanguage(false)), tableCellEditorField],
  });
  if (inTableCell) {
    state = state.update({ effects: setTableCellEditorEffect.of(true) }).state;
  }
  return state;
}

describe("PLAN 112 — nested editor host context & Live Preview Markdown tables (Issue #7)", () => {
  it("isolates direct .cm-editor ownership so a table cell visual proxy never pollutes outerView.hasFocus", () => {
    const dom = makeNestedTableDom();
    dom.doc.activeElement = dom.cellProxy;

    assert.equal(isNodeOwnedByEditorDom(dom.cellProxy, dom.cellEditor), true);
    assert.equal(isNodeOwnedByEditorDom(dom.cellProxy, dom.outerEditor), false);
    assert.equal(isNestedEditorDom(dom.cellEditor), true);
    assert.equal(isNestedEditorDom(dom.outerEditor), false);
    assert.equal(isTableCellEditorDom(dom.cellEditor), true);
    assert.equal(isTableCellEditorDom(dom.outerEditor), false);

    // Detached `.table-cell-wrapper` before appendChild into `.cm-table-widget`
    const detachedWrapper = makeFakeEl(dom.doc, ["table-cell-wrapper"]);
    const detachedCellEditor = detachedWrapper.appendChild(makeFakeEl(dom.doc, ["cm-editor"]));
    assert.equal(isTableCellEditorDom(detachedCellEditor), true);

    assert.equal(isVisualProxyFocusedInEditor(dom.cellEditor), true);
    assert.equal(isVisualProxyFocusedInEditor(dom.outerEditor), false);

    const outerView = {
      dom: dom.outerEditor,
      hasFocus: false,
      state: makeMathState("| A | $x$ |\n| --- | --- |\n| 1 | $y$ |", 0),
      update: () => undefined,
    };
    const cellView = {
      dom: dom.cellEditor,
      hasFocus: false,
      state: makeMathState("$y$", 1, true),
      update: () => undefined,
    };

    const outerBridge = attachVisualViewFocusBridge(outerView);
    const cellBridge = attachVisualViewFocusBridge(cellView);
    try {
      assert.equal(cellView.hasFocus, true);
      assert.equal(outerView.hasFocus, false);

      const runtime = new VisualMathRuntime({
        isEnabled: () => true,
        bridgeConfig: {
          getParseAmbiguousBars: () => true,
          smartInput: {
            isEnabled: () => false,
            getCompiledRules: () => compileRules([]),
            getDialect: () => "latex",
          },
          smartJumps: [],
          smartBackspace: { isEnabled: () => false },
        },
      });
      runtime.attachView(outerView as unknown as EditorView, {
        scheduleFocusSync: () => undefined,
        focusContentDom: () => undefined,
      });
      runtime.attachView(cellView as unknown as EditorView, {
        scheduleFocusSync: () => undefined,
        focusContentDom: () => undefined,
      });

      assert.equal(runtime.isProxyFocusedForState(cellView.state), true);
      assert.equal(runtime.isProxyFocusedForState(outerView.state), false);

      // Focusing outer proxy flips outerView.hasFocus true and cellView.hasFocus false
      dom.doc.activeElement = dom.outerProxy;
      assert.equal(outerView.hasFocus, true);
      assert.equal(cellView.hasFocus, false);
    } finally {
      outerBridge.detach();
      cellBridge.detach();
    }
  });

  it("blocks outer editor from hijacking clicks in child table widgets while allowing cell clicks", () => {
    const dom = makeNestedTableDom();

    assert.equal(isTargetInChildTableWidget(dom.inactiveCellMath, dom.outerEditor), true);
    assert.equal(isTargetInChildTableWidget(dom.cellMath, dom.outerEditor), true);
    assert.equal(isTargetInChildTableWidget(dom.outerMath, dom.outerEditor), false);
    assert.equal(isTargetInChildTableWidget(dom.cellMath, dom.cellEditor), false);

    const outerView = {
      dom: dom.outerEditor,
      state: makeMathState("$x$", 1),
      posAtDOM: () => 1,
      posAtCoords: () => 1,
    } as unknown as EditorView;
    const cellView = {
      dom: dom.cellEditor,
      state: makeMathState("$a+x$", 1, true),
      posAtDOM: () => 1,
      posAtCoords: () => 1,
    } as unknown as EditorView;

    assert.equal(
      resolveRegionFromClickedMathEl(outerView, dom.inactiveCellMath as unknown as Element, 10, 10),
      null
    );
    assert.equal(
      resolveRegionFromClickedMathEl(outerView, dom.cellMath as unknown as Element, 10, 10),
      null
    );
    assert.ok(
      resolveRegionFromClickedMathEl(outerView, dom.outerMath as unknown as Element, 10, 10)
    );
    assert.ok(
      resolveRegionFromClickedMathEl(cellView, dom.cellMath as unknown as Element, 10, 10)
    );
  });

  it("promotes nested table-cell handle scroller to outer .cm-scroller and resolves activeCM for commands", () => {
    const dom = makeNestedTableDom();
    const outerView = {
      dom: dom.outerEditor,
      scrollDOM: dom.outerScroller,
    } as unknown as EditorView;
    const cellView = {
      dom: dom.cellEditor,
      scrollDOM: dom.cellScroller,
    } as unknown as EditorView;

    assert.equal(resolveVisualHandleScrollContainer(outerView), dom.outerScroller);
    assert.equal(resolveVisualHandleScrollContainer(cellView), dom.outerScroller);

    assert.equal(resolveActiveEditorView({ cm: outerView, activeCM: cellView }), cellView);
    assert.equal(resolveActiveEditorView({ cm: outerView }), outerView);
    assert.equal(resolveActiveEditorView(null), null);
  });

  it("recognizes Live Preview table cell states without pipe syntax across single-line guards and normalization", () => {
    const cellBlockState = makeMathState("$$y^2$$", 3, true);
    assert.equal(isTableCellEditorState(cellBlockState), true);
    assert.equal(isPosInMarkdownTable(cellBlockState, 0), true);
    assert.equal(isPosInMarkdownTable(cellBlockState, 3), true);

    assert.equal(isTopLevelBlockEligibleLine(cellBlockState, 0), false);
    assert.equal(resolveBlockMathNormalizationIndent(cellBlockState, 0, 7), null);
    assert.equal(mustStaySingleLine(cellBlockState, 0, 7, null), true);

    const region = findMathRegion(cellBlockState, 3);
    assert.ok(region);
    assert.equal(
      canPromoteBlockMathToVisual(cellBlockState, region, DEFAULT_PLUGIN_SETTINGS, true),
      false
    );

    // Block math normalization must NEVER inject newlines (`$$<br>y^{2}<br>$$`), only brace scripts on 1 line
    const normPlan = planEditorMathNormalization(
      cellBlockState,
      region,
      3,
      3,
      { blockMathNewlines: true, inlineMathOuterSpaces: true, bracelessScripts: true },
      true
    );
    assert.ok(normPlan);
    const updated = cellBlockState.update({
      changes: normPlan.edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })),
    }).state;
    assert.equal(updated.doc.toString(), "$$y^{2}$$");
    assert.equal(updated.doc.toString().includes("\n"), false);

    // Duplicate block preview widget stays suppressed inside Live Preview table cells
    assert.equal(
      resolveBlockMathPreviewTarget(cellBlockState, {
        blockPreviewCursorEnabled: true,
        sourcePreviewTokenCaretMode: "dim-boundary",
      }),
      null
    );
  });

  it("keeps VisualEditSession Enter and multiline paste single-line inside table-cell $$...$$", () => {
    let state = makeMathState("$$a+b$$", 3, true);
    const view = {
      get state() {
        return state;
      },
      dispatch(spec: Parameters<EditorState["update"]>[0]) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;

    const region = findMathRegion(state, 3);
    assert.ok(region);
    const tree = analyzeMathRegion(state, region, { parseAmbiguousBars: true }).tree;
    const session = new VisualEditSession(
      view,
      { region, source: "a+b", stops: collectCaretStops(tree) },
      {
        getParseAmbiguousBars: () => true,
        smartInput: {
          isEnabled: () => true,
          getCompiledRules: () => compileRules(createDefaultRules("zh")),
          getDialect: () => "latex",
        },
        smartJumps: [],
        smartBackspace: { isEnabled: () => false },
      }
    );

    session.insertEnter();
    assert.equal(state.doc.toString(), "$$a\\\\+b$$");
    assert.equal(state.doc.toString().includes("\n"), false);

    // Paste multiline text into table-cell block math flattens newlines without introducing `<br>`
    const regionAfterEnter = findMathRegion(state, state.selection.main.head);
    assert.ok(regionAfterEnter);
    const treeAfterEnter = analyzeMathRegion(state, regionAfterEnter, {
      parseAmbiguousBars: true,
    }).tree;
    const pasteSession = new VisualEditSession(
      view,
      {
        region: regionAfterEnter,
        source: state.doc.sliceString(regionAfterEnter.contentFrom, regionAfterEnter.contentTo),
        stops: collectCaretStops(treeAfterEnter),
      },
      {
        getParseAmbiguousBars: () => true,
        smartInput: {
          isEnabled: () => false,
          getCompiledRules: () => compileRules([]),
          getDialect: () => "latex",
        },
        smartJumps: [],
        smartBackspace: { isEnabled: () => false },
      }
    );
    pasteSession.commitTextInput("c\nd", true);
    assert.equal(state.doc.toString().includes("\n"), false);
    assert.equal(state.doc.toString(), "$$a\\\\c d+b$$");
  });
});
