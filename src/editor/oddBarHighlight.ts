import { Extension, RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { didSyntaxTreeChange } from "./editorRefresh";
import { analyzeMathRegion, collectVisibleMathRegions } from "./mathRegion";

export const refreshOddBarsEffect = StateEffect.define<null>();

export interface OddBarHighlightOptions {
  isEnabled: () => boolean;
}

const oddBarMark = Decoration.mark({ class: "struct-latex-odd-bar" });

function buildOddBarDecorations(view: EditorView, enabled: boolean): DecorationSet {
  if (!enabled) return Decoration.none;

  const { state } = view;
  const regions = collectVisibleMathRegions(state, view.visibleRanges);
  if (regions.length === 0) return Decoration.none;

  const builder = new RangeSetBuilder<Decoration>();
  let lastTo = 0;

  for (const region of regions) {
    const analyzed = analyzeMathRegion(state, region, { parseAmbiguousBars: true });
    for (const span of analyzed.tree.oddBarSpans) {
      const from = region.contentFrom + span.from;
      const to = region.contentFrom + span.to;
      if (from >= lastTo && to <= state.doc.length && from < to) {
        builder.add(from, to, oddBarMark);
        lastTo = to;
      }
    }
  }

  return builder.finish();
}

/**
 * Highlights same-level odd-count `|` and `∥` characters in visible math source blocks
 * when partial ambiguous-bar parsing is enabled.
 */
export function createOddBarHighlightExtension(options: OddBarHighlightOptions): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private lastEnabled: boolean;

      constructor(view: EditorView) {
        this.lastEnabled = options.isEnabled();
        this.decorations = buildOddBarDecorations(view, this.lastEnabled);
      }

      update(update: ViewUpdate): void {
        const enabled = options.isEnabled();
        const settingChanged = enabled !== this.lastEnabled;
        const treeChanged = didSyntaxTreeChange(update.startState, update.state);
        const forced = update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(refreshOddBarsEffect))
        );

        if (update.docChanged || update.viewportChanged || treeChanged || settingChanged || forced) {
          this.lastEnabled = enabled;
          this.decorations = buildOddBarDecorations(update.view, enabled);
        }
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
    }
  );
}
