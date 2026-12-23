import { Extension, RangeSetBuilder, StateEffect } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import {
  collectRainbowBracketSpans,
  resolveEffectiveRainbowColors,
} from "../parser/rainbowResolver";
import { didSyntaxTreeChange } from "./editorRefresh";
import { analyzeMathRegion, collectVisibleMathRegions } from "./mathRegion";

export const refreshRainbowBracketsEffect = StateEffect.define<null>();

export interface RainbowBracketsOptions {
  isEnabled: () => boolean;
  getColors: () => string;
  getParseAmbiguousBars: () => boolean;
}

function buildPaletteMarks(colorsRaw: string): Decoration[] {
  const palette = resolveEffectiveRainbowColors(colorsRaw);
  return palette.map((hex) =>
    Decoration.mark({
      class: "struct-latex-rb",
      attributes: { style: `--struct-latex-rb-color: #${hex}` },
    })
  );
}

function buildRainbowDecorations(
  view: EditorView,
  enabled: boolean,
  marks: readonly Decoration[],
  parseAmbiguousBars: boolean
): DecorationSet {
  if (!enabled || marks.length === 0) return Decoration.none;

  const { state } = view;
  const regions = collectVisibleMathRegions(state, view.visibleRanges);
  if (regions.length === 0) return Decoration.none;

  const builder = new RangeSetBuilder<Decoration>();
  const docLen = state.doc.length;
  let lastTo = 0;

  for (const region of regions) {
    const analyzed = analyzeMathRegion(state, region, { parseAmbiguousBars });
    const spans = collectRainbowBracketSpans(analyzed.tree);
    for (const span of spans) {
      const from = region.contentFrom + span.from;
      const to = region.contentFrom + span.to;
      if (from >= lastTo && to <= docLen && from < to) {
        builder.add(from, to, marks[span.depth % marks.length]);
        lastTo = to;
      }
    }
  }

  return builder.finish();
}

/**
 * Colors nested paired LaTeX brackets in visible math source blocks by tree depth
 * using the user-configured Hex color cycle. Reuses the shared `MathTree` doc cache.
 */
export function createRainbowBracketsExtension(options: RainbowBracketsOptions): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private lastEnabled: boolean;
      private lastColorsRaw: string;
      private lastParseBars: boolean;
      private paletteMarks: Decoration[];

      constructor(view: EditorView) {
        this.lastEnabled = options.isEnabled();
        this.lastColorsRaw = options.getColors();
        this.lastParseBars = options.getParseAmbiguousBars();
        this.paletteMarks = buildPaletteMarks(this.lastColorsRaw);
        this.decorations = buildRainbowDecorations(
          view,
          this.lastEnabled,
          this.paletteMarks,
          this.lastParseBars
        );
      }

      update(update: ViewUpdate): void {
        const enabled = options.isEnabled();
        const colorsRaw = options.getColors();
        const parseBars = options.getParseAmbiguousBars();

        const colorsChanged = colorsRaw !== this.lastColorsRaw;
        const settingChanged =
          enabled !== this.lastEnabled || colorsChanged || parseBars !== this.lastParseBars;
        const treeChanged = didSyntaxTreeChange(update.startState, update.state);
        const forced = update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(refreshRainbowBracketsEffect))
        );

        if (update.docChanged || update.viewportChanged || treeChanged || settingChanged || forced) {
          if (colorsChanged) {
            this.paletteMarks = buildPaletteMarks(colorsRaw);
          }
          this.lastEnabled = enabled;
          this.lastColorsRaw = colorsRaw;
          this.lastParseBars = parseBars;
          this.decorations = buildRainbowDecorations(
            update.view,
            enabled,
            this.paletteMarks,
            parseBars
          );
        }
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
    }
  );
}
