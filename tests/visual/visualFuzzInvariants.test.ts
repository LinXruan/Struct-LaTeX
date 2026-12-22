import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMathTree } from "../../src/parser/builder";
import { collectJumpSegments } from "../../src/parser/jumpResolver";
import { StructuralJumpMode } from "../../src/parser/types";
import {
  normalizeBracelessScriptsInText,
  planBracelessScriptNormalization,
} from "../../src/visual/bracelessNormalizer";
import {
  collectCaretStops,
  findCaretStopIndex,
  resolveVisualJumpTarget,
} from "../../src/visual/caretModel";
import { buildAnnotatedRenderTex } from "../../src/visual/renderTexBuilder";
import { resolveStructuralSelection } from "../../src/visual/selectionModel";
import {
  extractSelectionLatex,
  resolveSelectionDeleteSpan,
  resolveSelectionReplaceSpan,
} from "../../src/visual/selectionOps";
import { createRng, generateFuzzFormulas } from "../helpers/fuzzGenerator";

const JUMP_MODES: readonly StructuralJumpMode[] = [
  "rightSingle",
  "leftSingle",
  "rightMulti",
  "leftMulti",
];

function applyRangeEdits(
  source: string,
  edits: ReadonlyArray<{ from: number; to: number; insert: string }>
): string {
  let out = "";
  let cursor = 0;
  for (const ed of edits) {
    out += source.slice(cursor, ed.from) + ed.insert;
    cursor = ed.to;
  }
  out += source.slice(cursor);
  return out;
}

describe("Visual Layer Fuzz Invariants (PLAN 72)", () => {
  const formulas = generateFuzzFormulas(20261223, 350);

  it("maintains CaretStop bounds, ordering, and visual jump termination across 350+ formulas", () => {
    for (let i = 0; i < formulas.length; i++) {
      const src = formulas[i];
      const tree = buildMathTree(src, { parseAmbiguousBars: i % 2 === 0 });
      const stops = collectCaretStops(tree);
      const label = `visual#${i}=${JSON.stringify(src)}`;

      assert.ok(stops.length >= 1, `${label}: must emit at least 1 caret stop`);
      const stopSet = new Set<number>();

      for (let s = 0; s < stops.length; s++) {
        const stop = stops[s];
        assert.ok(
          stop.offset >= 0 && stop.offset <= src.length,
          `${label}: stop#${s} offset ${stop.offset} out of [0, ${src.length}]`
        );
        if (s > 0) {
          assert.ok(
            stops[s - 1].offset <= stop.offset,
            `${label}: non-monotonic caret stops ${stops[s - 1].offset} > ${stop.offset}`
          );
        }
        stopSet.add(stop.offset);
      }

      // Snap lookup always returns valid index
      for (const probe of [0, Math.floor(src.length / 2), src.length]) {
        const idx = findCaretStopIndex(stops, probe);
        assert.ok(idx >= 0 && idx < stops.length, `${label}: invalid snapped stop index ${idx}`);
      }

      // Visual jump in all 4 modes must strictly progress, land on a stop, and terminate
      const segs = collectJumpSegments(tree);
      const maxSteps = stops.length + segs.length + 3;
      for (const mode of JUMP_MODES) {
        const isRight = mode === "rightSingle" || mode === "rightMulti";
        let pos = isRight ? 0 : src.length;
        let steps = 0;

        while (steps <= maxSteps) {
          const next = resolveVisualJumpTarget(tree, pos, stops, segs, mode);
          if (next === null) break;
          assert.ok(
            stopSet.has(next),
            `${label} ${mode}: visual jump landed on non-stop offset ${next}`
          );
          if (isRight) {
            assert.ok(next > pos, `${label} ${mode}: non-progressing right visual jump ${pos} -> ${next}`);
          } else {
            assert.ok(next < pos, `${label} ${mode}: non-progressing left visual jump ${pos} -> ${next}`);
          }
          pos = next;
          steps++;
        }
        assert.ok(steps <= maxSteps, `${label} ${mode}: visual jump exceeded step bound`);
      }
    }
  });

  it("keeps buildAnnotatedRenderTex exception-free and structurally sane on malformed formulas", () => {
    for (let i = 0; i < formulas.length; i++) {
      const src = formulas[i];
      const tree = buildMathTree(src, { parseAmbiguousBars: i % 2 === 0 });
      const res = buildAnnotatedRenderTex(tree);

      assert.equal(typeof res.ok, "boolean", `render#${i}: ok must be boolean`);
      assert.equal(typeof res.tex, "string", `render#${i}: tex must be string`);
      if (res.ok) {
        assert.ok(res.tex.length > 0, `render#${i}: ok render must produce non-empty TeX`);
        assert.ok(
          !res.tex.includes("undefined") || src.includes("undefined"),
          `render#${i}: leaked "undefined" into rendered TeX`
        );
      }
    }
  });

  it("keeps braceless script normalization non-overlapping, in-bounds, and idempotent", () => {
    const rng = createRng(72003);
    for (let i = 0; i < formulas.length; i++) {
      const src = formulas[i];
      const tree = buildMathTree(src);
      const pos = src.length > 0 ? rng.int(0, src.length) : 0;

      const plan = planBracelessScriptNormalization(tree, pos);
      if (plan) {
        for (let e = 0; e < plan.edits.length; e++) {
          const ed = plan.edits[e];
          assert.ok(
            ed.from >= 0 && ed.from <= ed.to && ed.to <= src.length,
            `norm#${i}: edit out of bounds [${ed.from}, ${ed.to}]`
          );
          if (e > 0) {
            assert.ok(
              plan.edits[e - 1].to <= ed.from,
              `norm#${i}: overlapping normalization edits`
            );
          }
        }
        const nextSrc = applyRangeEdits(src, plan.edits);
        assert.ok(
          plan.mappedRelPos >= 0 && plan.mappedRelPos <= nextSrc.length,
          `norm#${i}: mappedRelPos ${plan.mappedRelPos} out of [0, ${nextSrc.length}]`
        );

        // Idempotency: normalizing the already-normalized string produces no further edits
        const secondTree = buildMathTree(nextSrc);
        const secondPlan = planBracelessScriptNormalization(secondTree, plan.mappedRelPos);
        assert.equal(
          secondPlan,
          null,
          `norm#${i}: non-idempotent normalization on ${JSON.stringify(src)} -> ${JSON.stringify(nextSrc)}`
        );
      }

      // Paste helper must also be exception-free and idempotent
      const normalized = normalizeBracelessScriptsInText(src);
      assert.equal(
        normalizeBracelessScriptsInText(normalized),
        normalized,
        `pasteNorm#${i}: non-idempotent on ${JSON.stringify(src)}`
      );
    }
  });

  it("keeps visual selection resolution, delete/replace spans, and LaTeX extraction safe for arbitrary ranges", () => {
    const rng = createRng(72004);
    for (let i = 0; i < formulas.length; i++) {
      const src = formulas[i];
      if (src.length === 0) continue;
      const tree = buildMathTree(src, { parseAmbiguousBars: i % 2 === 0 });

      for (let pair = 0; pair < 6; pair++) {
        const a = rng.int(0, src.length);
        const b = rng.int(0, src.length);
        const label = `sel#${i}(${a},${b})=${JSON.stringify(src)}`;

        const sel = resolveStructuralSelection(tree, a, b);
        if (sel) {
          assert.ok(
            sel.from >= 0 && sel.from < sel.to && sel.to <= src.length,
            `${label}: invalid selection [${sel.from}, ${sel.to}]`
          );
          assert.equal(Math.min(sel.anchor, sel.head), sel.from, `${label}: anchor/head mismatch`);
          assert.equal(Math.max(sel.anchor, sel.head), sel.to, `${label}: anchor/head mismatch`);

          const delSpan = resolveSelectionDeleteSpan(tree, sel.from, sel.to);
          if (delSpan) {
            assert.ok(
              delSpan.from >= 0 && delSpan.from < delSpan.to && delSpan.to <= src.length,
              `${label}: invalid delete span [${delSpan.from}, ${delSpan.to}]`
            );
          }

          const repSpan = resolveSelectionReplaceSpan(tree, sel.from, sel.to);
          if (repSpan) {
            assert.ok(
              repSpan.from >= 0 && repSpan.from <= repSpan.to && repSpan.to <= src.length,
              `${label}: invalid replace span [${repSpan.from}, ${repSpan.to}]`
            );
          }

          const extracted = extractSelectionLatex(tree, sel.from, sel.to);
          assert.equal(typeof extracted, "string", `${label}: extractSelectionLatex must return string`);
        }
      }
    }
  });
});
