import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { language } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { createBlockMathPreviewExtension } from "../../src/editor/blockMathPreview";
import {
  isTopLevelBlockEligibleLine,
  resolveBlockMathNormalizationIndent,
} from "../../src/editor/blockMathContainer";
import { resolveBlockMathPreviewTarget } from "../../src/editor/blockMathPreviewState";
import { isPosInMarkdownTable } from "../../src/editor/blockquoteContext";
import {
  createEditorHostContextExtension,
  findOwnedElementBySelector,
  isNestedEditorDom,
  isNodeOwnedByEditorDom,
  isTableCellEditorDom,
  isTableCellEditorState,
  isTargetInChildTableWidget,
  resolveActiveEditorView,
  resolveNextTableCellFlag,
  setTableCellEditorEffect,
  tableCellEditorField,
} from "../../src/editor/editorHostContext";
import {
  createTableHostScrollObserver,
  resolveHostScrollContainer,
  resolveTableTooltipPortalParent,
} from "../../src/editor/editorHostScroll";
import { createInlineMathPreviewExtension } from "../../src/editor/inlineMathPreview";
import {
  resolveInlineMathPreviewTarget,
  resolveInlinePreviewStrutRange,
} from "../../src/editor/inlineMathPreviewState";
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
    body?: FakeEl;
  };
  isConnected: boolean;
  classList: {
    contains: (cls: string) => boolean;
  };
  contains: (node: unknown) => boolean;
  closest: (selector: string) => FakeEl | null;
  querySelector: (selector: string) => FakeEl | null;
  querySelectorAll: (selector: string) => FakeEl[];
  addEventListener: (
    type: string,
    fn: (ev: Event) => void,
    opts?: AddEventListenerOptions | boolean
  ) => void;
  removeEventListener: (
    type: string,
    fn: (ev: Event) => void,
    opts?: EventListenerOptions | boolean
  ) => void;
  dispatchScroll: (target?: unknown) => void;
  appendChild: (child: FakeEl) => FakeEl;
}

function matchesSimpleSelector(el: FakeEl, selector: string): boolean {
  const parts = selector.trim().split(/\s+/);
  const last = parts[parts.length - 1];
  const reqClasses = last
    .split(".")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!reqClasses.every((c) => el.classes.has(c))) return false;
  if (parts.length === 1) return true;
  const ancestorSel = parts.slice(0, -1).join(" ");
  let cur = el.parentElement;
  while (cur) {
    if (matchesSimpleSelector(cur, ancestorSel)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function makeFakeEl(
  doc: { hasFocus: () => boolean; activeElement: unknown; defaultView: null; body?: FakeEl },
  classes: string[]
): FakeEl {
  const classSet = new Set(classes);
  const listeners: Array<{ type: string; fn: (ev: Event) => void; capture: boolean }> = [];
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
    querySelectorAll(selector: string): FakeEl[] {
      const results: FakeEl[] = [];
      const walk = (node: FakeEl): void => {
        for (const child of node.children) {
          if (matchesSimpleSelector(child, selector)) results.push(child);
          walk(child);
        }
      };
      walk(el);
      return results;
    },
    querySelector(selector: string): FakeEl | null {
      return el.querySelectorAll(selector)[0] ?? null;
    },
    addEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      listeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const idx = listeners.findIndex(
        (l) => l.type === type && l.fn === fn && l.capture === capture
      );
      if (idx >= 0) listeners.splice(idx, 1);
    },
    dispatchScroll(target?: unknown) {
      const ev = { target: target ?? el } as unknown as Event;
      for (const l of [...listeners]) {
        if (l.type === "scroll") l.fn(ev);
      }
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
  const doc: { hasFocus: () => boolean; activeElement: unknown; defaultView: null; body?: FakeEl } = {
    hasFocus: () => true,
    activeElement: null,
    defaultView: null,
  };
  doc.body = makeFakeEl(doc, ["body"]);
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

  it("promotes nested table-cell handle scroller to nearest outer .cm-scroller and resolves active view safely (BUG-62, BUG-63)", () => {
    const dom = makeNestedTableDom();
    const outerView = {
      dom: dom.outerEditor,
      scrollDOM: dom.outerScroller,
    } as unknown as EditorView;
    const cellView = {
      dom: dom.cellEditor,
      scrollDOM: dom.cellScroller,
    } as unknown as EditorView;

    assert.equal(resolveHostScrollContainer(outerView), dom.outerScroller);
    assert.equal(resolveHostScrollContainer(cellView), dom.outerScroller);

    // Non-table nested .cm-editor (e.g. .markdown-embed) retains its own scrollDOM
    const embed = dom.outerContent.appendChild(makeFakeEl(dom.doc, ["markdown-embed"]));
    const embedEditor = embed.appendChild(makeFakeEl(dom.doc, ["cm-editor"]));
    const embedScroller = embedEditor.appendChild(makeFakeEl(dom.doc, ["cm-scroller"]));
    const embedView = { dom: embedEditor, scrollDOM: embedScroller } as unknown as EditorView;
    assert.equal(resolveHostScrollContainer(embedView), embedScroller);

    // Table cell inside an embedded note resolves to NEAREST ancestor .cm-scroller (embedScroller, not outerScroller)
    const embedContent = embedScroller.appendChild(makeFakeEl(dom.doc, ["cm-content"]));
    const innerTable = embedContent.appendChild(makeFakeEl(dom.doc, ["cm-table-widget"]));
    const innerWrapper = innerTable.appendChild(makeFakeEl(dom.doc, ["table-cell-wrapper"]));
    const innerCellEditor = innerWrapper.appendChild(makeFakeEl(dom.doc, ["cm-editor"]));
    const innerCellScroller = innerCellEditor.appendChild(makeFakeEl(dom.doc, ["cm-scroller"]));
    const innerCellView = { dom: innerCellEditor, scrollDOM: innerCellScroller } as unknown as EditorView;
    assert.equal(resolveHostScrollContainer(innerCellView), embedScroller);

    // Detached table cell falls back to own scrollDOM until attached
    const detachedWrapper = makeFakeEl(dom.doc, ["table-cell-wrapper"]);
    const detachedCellEditor = detachedWrapper.appendChild(makeFakeEl(dom.doc, ["cm-editor"]));
    const detachedCellScroller = detachedCellEditor.appendChild(makeFakeEl(dom.doc, ["cm-scroller"]));
    assert.equal(
      resolveHostScrollContainer({
        dom: detachedCellEditor,
        scrollDOM: detachedCellScroller,
      } as unknown as EditorView),
      detachedCellScroller
    );

    // BUG-63: activeElement ownership beats stale activeCM; disconnected activeCM falls back to cm
    dom.doc.activeElement = dom.outerMath;
    assert.equal(resolveActiveEditorView({ cm: outerView, activeCM: cellView }), outerView);

    dom.doc.activeElement = null;
    assert.equal(resolveActiveEditorView({ cm: outerView, activeCM: cellView }), cellView);

    dom.cellEditor.isConnected = false;
    assert.equal(resolveActiveEditorView({ cm: outerView, activeCM: cellView }), outerView);
    dom.outerEditor.isConnected = false;
    assert.equal(resolveActiveEditorView({ cm: outerView, activeCM: cellView }), null);
    assert.equal(resolveActiveEditorView(null), null);

    // Public DOM/viewByDom resolution works with activeCM === undefined (both focused cell & command palette)
    dom.outerEditor.isConnected = true;
    dom.cellEditor.isConnected = true;
    const hostExt = createEditorHostContextExtension() as unknown as [
      unknown,
      unknown,
      { create: (view: EditorView) => { destroy: () => void } }
    ];
    const cellState = makeMathState("$y$", 1);
    const liveCellView = {
      dom: dom.cellEditor,
      scrollDOM: dom.cellScroller,
      state: cellState,
      dispatch: () => undefined,
    } as unknown as EditorView;
    const cellPlugin = hostExt[2].create(liveCellView);
    try {
      dom.doc.activeElement = dom.cellMath;
      assert.equal(resolveActiveEditorView({ cm: outerView }), liveCellView);
      // Focus moved outside editor (e.g. Command Palette) still finds mounted cell editor
      dom.doc.activeElement = null;
      assert.equal(resolveActiveEditorView({ cm: outerView }), liveCellView);
    } finally {
      cellPlugin.destroy();
    }
  });

  it("BUG-61: preserves detached initial true promotion while blocking detached true->false downgrade", () => {
    const dom = makeNestedTableDom();
    const detachedWrapper = makeFakeEl(dom.doc, ["table-cell-wrapper"]);
    const detachedCellEditor = detachedWrapper.appendChild(makeFakeEl(dom.doc, ["cm-editor"]));
    detachedCellEditor.isConnected = false;
    assert.equal(resolveNextTableCellFlag(detachedCellEditor, false), true);

    // Detaching cellEditor from table wrapper during teardown does NOT downgrade true -> false
    detachedCellEditor.parentElement = null;
    assert.equal(resolveNextTableCellFlag(detachedCellEditor, true), true);

    // Connected editor outside table still resolves false
    detachedCellEditor.isConnected = true;
    assert.equal(resolveNextTableCellFlag(detachedCellEditor, true), false);
  });

  it("BUG-35: createTableHostScrollObserver self-heals from detached construction and listens to cell/table/host scrollers", async () => {
    const dom = makeNestedTableDom();
    const wrapper = makeFakeEl(dom.doc, ["table-cell-wrapper"]);
    const cellEditor = wrapper.appendChild(makeFakeEl(dom.doc, ["cm-editor"]));
    const cellScroller = cellEditor.appendChild(makeFakeEl(dom.doc, ["cm-scroller"]));
    const cellContent = cellScroller.appendChild(makeFakeEl(dom.doc, ["cm-content"]));
    const siblingCell = dom.tableWidget.appendChild(makeFakeEl(dom.doc, ["table-cell-wrapper"]));

    let scrollCount = 0;
    const obs = createTableHostScrollObserver(
      { dom: cellEditor, scrollDOM: cellScroller } as unknown as EditorView,
      () => {
        scrollCount++;
      },
      { includeOwnScroller: true, includeHostScroller: true }
    );

    // Own scroller fires immediately even before attachment
    cellScroller.dispatchScroll();
    assert.equal(scrollCount, 1);

    // Attach wrapper into table widget -> microtask self-heals bindings
    dom.tableWidget.appendChild(wrapper);
    await Promise.resolve();

    // Table widget & ancestor wrapper scroll fire; sibling cell & inner content are ignored
    dom.tableWidget.dispatchScroll(dom.tableWidget);
    assert.equal(scrollCount, 2);
    dom.tableWidget.dispatchScroll(wrapper);
    assert.equal(scrollCount, 3);
    dom.tableWidget.dispatchScroll(siblingCell);
    assert.equal(scrollCount, 3);
    dom.tableWidget.dispatchScroll(cellContent);
    assert.equal(scrollCount, 3);

    // Host outer .cm-scroller scroll fires
    dom.outerScroller.dispatchScroll();
    assert.equal(scrollCount, 4);

    // Destroy unbinds all listeners
    obs.destroy();
    cellScroller.dispatchScroll();
    dom.tableWidget.dispatchScroll(dom.tableWidget);
    dom.outerScroller.dispatchScroll();
    assert.equal(scrollCount, 4);
  });

  it("BUG-11 & BUG-12: downgrades inline preview in table cells, clears block preview on setTableCellEditorEffect, and scopes DOM queries", () => {
    const dom = makeNestedTableDom();
    const cellPreview = dom.cellContent.appendChild(makeFakeEl(dom.doc, ["sl-block-preview"]));
    const outerPreview = dom.outerContent.appendChild(makeFakeEl(dom.doc, ["sl-block-preview"]));
    assert.equal(
      findOwnedElementBySelector(dom.outerContent, dom.outerEditor, ".sl-block-preview"),
      outerPreview
    );
    assert.equal(
      findOwnedElementBySelector(dom.cellContent, dom.cellEditor, ".sl-block-preview"),
      cellPreview
    );

    // BUG-12: blockPreviewField clears decorations immediately on setTableCellEditorEffect(true)
    const blockExt = createBlockMathPreviewExtension({
      getConfig: () => ({
        blockPreviewCursorEnabled: true,
        sourcePreviewTokenCaretMode: "dim-boundary",
      }),
    });
    let blockState = EditorState.create({
      doc: "$$x^2$$",
      selection: EditorSelection.cursor(3),
      extensions: [
        language.of(createFullHyperMdLanguage(false)),
        editorLivePreviewField.init(() => true),
        createEditorHostContextExtension(),
        blockExt,
      ],
    });
    assert.equal(resolveBlockMathPreviewTarget(blockState, {
      blockPreviewCursorEnabled: true,
      sourcePreviewTokenCaretMode: "dim-boundary",
    }) !== null, true);
    blockState = blockState.update({ effects: setTableCellEditorEffect.of(true) }).state;
    assert.equal(
      resolveBlockMathPreviewTarget(blockState, {
        blockPreviewCursorEnabled: true,
        sourcePreviewTokenCaretMode: "dim-boundary",
      }),
      null
    );

    // BUG-11: inline preview downgrades occupyLine to false in table cells and uses body portal
    const cellInlineState = makeMathState("$x^2$", 2, true);
    const inlineTarget = resolveInlineMathPreviewTarget(cellInlineState, {
      inlineMathPreview: "below",
      inlineMathPreviewOccupyLine: true,
      inlineMathPreviewAlign: "center",
    });
    assert.ok(inlineTarget);
    assert.equal(inlineTarget.occupyLine, false);
    assert.equal(resolveInlinePreviewStrutRange(cellInlineState.doc, inlineTarget), null);
    assert.equal(
      resolveTableTooltipPortalParent(dom.cellEditor as unknown as HTMLElement),
      dom.doc.body as unknown as HTMLElement
    );
    assert.equal(
      resolveTableTooltipPortalParent(dom.outerEditor as unknown as HTMLElement),
      null
    );

    // Inline extension recomputes cleanly on setTableCellEditorEffect without doc/selection change
    const inlineExt = createInlineMathPreviewExtension({
      getConfig: () => ({
        inlineMathPreview: "below",
        inlineMathPreviewOccupyLine: true,
        inlineMathPreviewAlign: "center",
      }),
    });
    let inlineState = EditorState.create({
      doc: "$x^2$",
      selection: EditorSelection.cursor(2),
      extensions: [
        language.of(createFullHyperMdLanguage(false)),
        editorLivePreviewField.init(() => true),
        createEditorHostContextExtension(),
        inlineExt,
      ],
    });
    inlineState = inlineState.update({ effects: setTableCellEditorEffect.of(true) }).state;
    assert.equal(isTableCellEditorState(inlineState), true);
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
