import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyAutoDelimEditsToCursor,
  applyAutoDelimEditsToString,
  AutoDelimDirection,
  resolveAutoDelimSizing,
} from "../../src/parser/autoDelimResolver";
import { buildMathTree } from "../../src/parser/builder";
import {
  resolveForwardStructuralDelete,
  resolveStructuralDelete,
} from "../../src/parser/deleteResolver";
import { collectJumpSegments, resolveStructuralJump } from "../../src/parser/jumpResolver";
import { collectRainbowBracketSpans } from "../../src/parser/rainbowResolver";
import { LatexObject, MathTree, StructuralJumpMode } from "../../src/parser/types";
import { applyTextEdit, createRng, generateFuzzFormulas } from "../helpers/fuzzGenerator";

const JUMP_MODES: readonly StructuralJumpMode[] = [
  "rightSingle",
  "leftSingle",
  "rightMulti",
  "leftMulti",
];

const DELIM_DIRECTIONS: readonly AutoDelimDirection[] = ["expand", "shrink", "both"];

function assertTreeInvariants(tree: MathTree, label: string): void {
  const len = tree.source.length;
  const seenIds = new Set<number>();

  for (const obj of tree.allObjects) {
    assert.ok(!seenIds.has(obj.id), `${label}: duplicate object id ${obj.id}`);
    seenIds.add(obj.id);

    assert.ok(
      obj.coreFrom >= 0 &&
        obj.coreFrom <= obj.coreTo &&
        obj.coreTo <= obj.to &&
        obj.to <= len &&
        obj.from === obj.coreFrom,
      `${label}: invalid coords on obj#${obj.id} [${obj.from}, ${obj.coreFrom}, ${obj.coreTo}, ${obj.to}] len=${len}`
    );

    for (const tr of obj.triggers) {
      assert.ok(
        tr.from >= 0 && tr.from <= tr.to && tr.to <= len,
        `${label}: invalid trigger [${tr.from}, ${tr.to}] on obj#${obj.id}`
      );
    }

    // Check acyclic parent chain
    let cur: LatexObject | undefined = obj.parent;
    let hops = 0;
    while (cur) {
      hops++;
      assert.ok(hops <= tree.allObjects.length, `${label}: parent cycle at obj#${obj.id}`);
      cur = cur.parent;
    }

    // Check acyclic host chain
    let hostCur: LatexObject | undefined = obj.host;
    let hostHops = 0;
    while (hostCur) {
      hostHops++;
      assert.ok(hostHops <= tree.allObjects.length, `${label}: host cycle at obj#${obj.id}`);
      hostCur = hostCur.host;
    }

    if (obj.kind === "bracket") {
      for (const slot of obj.slots) {
        assert.ok(
          slot.openFrom >= obj.coreFrom &&
            slot.openFrom <= slot.openCoreTo &&
            slot.openCoreTo <= slot.bodyFrom &&
            slot.bodyFrom <= slot.bodyTo &&
            slot.bodyTo <= slot.closeTo &&
            slot.closeTo <= obj.coreTo,
          `${label}: invalid slot coords in obj#${obj.id}`
        );
      }
    }
  }

  for (const odd of tree.oddBarSpans) {
    assert.ok(
      odd.from >= 0 && odd.from < odd.to && odd.to <= len,
      `${label}: invalid oddBarSpan [${odd.from}, ${odd.to}]`
    );
  }
}

describe("Parser Fuzz Invariants (PLAN 72)", () => {
  const formulas = generateFuzzFormulas(20261222, 450);

  it("maintains AST, JumpSegment, and RainbowBracket invariants across 450+ extreme formulas", () => {
    for (let i = 0; i < formulas.length; i++) {
      const src = formulas[i];
      for (const parseAmbiguousBars of [true, false]) {
        const label = `case#${i}(bars=${parseAmbiguousBars})=${JSON.stringify(src)}`;
        const tree = buildMathTree(src, { parseAmbiguousBars });
        assertTreeInvariants(tree, label);

        const segs = collectJumpSegments(tree);
        for (let s = 0; s < segs.length; s++) {
          const seg = segs[s];
          assert.ok(
            seg.coreFrom >= 0 &&
              seg.coreFrom < seg.coreTo &&
              seg.coreTo <= seg.to &&
              seg.to <= src.length,
            `${label}: invalid jump segment #${s}`
          );
          assert.ok(
            seg.solidRunFrom <= seg.coreFrom && seg.solidRunTo >= seg.to,
            `${label}: invalid solidRun bounds on segment #${s}`
          );
          if (s > 0) {
            assert.ok(
              segs[s - 1].coreFrom < seg.coreFrom && segs[s - 1].coreTo <= seg.coreFrom,
              `${label}: non-monotonic jump segments at #${s}`
            );
          }
        }

        const rainbow = collectRainbowBracketSpans(tree);
        for (let r = 0; r < rainbow.length; r++) {
          const sp = rainbow[r];
          assert.ok(
            sp.from >= 0 && sp.from < sp.to && sp.to <= src.length && sp.depth >= 0,
            `${label}: invalid rainbow span #${r}`
          );
          if (r > 0) {
            assert.ok(
              rainbow[r - 1].to <= sp.from,
              `${label}: overlapping/unsorted rainbow spans at #${r}`
            );
          }
        }
      }
    }
  });

  it("guarantees strictly monotonic progress and termination for all 4 jump modes", () => {
    for (let i = 0; i < formulas.length; i++) {
      const src = formulas[i];
      const tree = buildMathTree(src, { parseAmbiguousBars: i % 2 === 0 });
      const segs = collectJumpSegments(tree);
      const maxSteps = segs.length + 2;

      for (const mode of JUMP_MODES) {
        const isRight = mode === "rightSingle" || mode === "rightMulti";
        let pos = isRight ? 0 : src.length;
        let steps = 0;

        while (steps <= maxSteps) {
          const next = resolveStructuralJump(tree, pos, segs, mode);
          if (next === null) break;
          assert.ok(
            next >= 0 && next <= src.length,
            `case#${i} ${mode}: out-of-bounds jump ${next} for len=${src.length}`
          );
          if (isRight) {
            assert.ok(next > pos, `case#${i} ${mode}: non-progressing right jump ${pos} -> ${next}`);
          } else {
            assert.ok(next < pos, `case#${i} ${mode}: non-progressing left jump ${pos} -> ${next}`);
          }
          pos = next;
          steps++;
        }
        assert.ok(steps <= maxSteps, `case#${i} ${mode}: jump loop exceeded bound`);
      }
    }
  });

  it("validates structural delete, forward delete, and auto-delim edits across sampled positions", () => {
    const rng = createRng(72001);
    for (let i = 0; i < formulas.length; i++) {
      const src = formulas[i];
      const tree = buildMathTree(src, { parseAmbiguousBars: i % 2 === 0 });
      const positions = new Set<number>([0, src.length]);
      for (let k = 0; k < 6 && src.length > 0; k++) {
        positions.add(rng.int(0, src.length));
      }

      for (const pos of positions) {
        for (const promotePostfixModifiers of [false, true]) {
          const del = resolveStructuralDelete(tree, pos, { promotePostfixModifiers });
          if (del !== null) {
            assert.ok(
              del.from >= 0 && del.from < del.to && del.to <= src.length,
              `case#${i} del@${pos}: invalid span [${del.from}, ${del.to}] len=${src.length}`
            );
          }
        }

        const fwd = resolveForwardStructuralDelete(tree, pos);
        if (fwd.kind === "delete") {
          assert.ok(
            fwd.span.from >= 0 && fwd.span.from < fwd.span.to && fwd.span.to <= src.length,
            `case#${i} fwdDel@${pos}: invalid span [${fwd.span.from}, ${fwd.span.to}]`
          );
        }

        for (const dir of DELIM_DIRECTIONS) {
          const edits = resolveAutoDelimSizing(tree, pos, dir);
          for (let e = 0; e < edits.length; e++) {
            const ed = edits[e];
            assert.ok(
              ed.from >= 0 && ed.from <= ed.to && ed.to <= src.length,
              `case#${i} autoDelim(${dir})@${pos}: out-of-bounds edit`
            );
            if (e > 0) {
              assert.ok(
                edits[e - 1].to <= ed.from,
                `case#${i} autoDelim(${dir})@${pos}: overlapping/unsorted edits`
              );
            }
          }
          if (edits.length > 0) {
            const nextSrc = applyAutoDelimEditsToString(src, edits);
            const nextPos = applyAutoDelimEditsToCursor(edits, pos);
            assert.ok(
              nextPos >= 0 && nextPos <= nextSrc.length,
              `case#${i} autoDelim(${dir})@${pos}: mapped cursor ${nextPos} out of [0, ${nextSrc.length}]`
            );
          }
        }
      }
    }
  });

  it("drains any formula to empty via repeated backspace from end and survives 30-step random edit walks", () => {
    const rng = createRng(72002);
    const insertPool = ["x", "(", ")", "{", "}", "\\frac{}{}", "\\sum", "|", "_", "^", " ", "\\left(", "\\right)"];

    // 1. Repeated structural/native backspace from end always drains to empty in finite steps
    for (let i = 0; i < Math.min(180, formulas.length); i++) {
      let cur = formulas[i];
      let steps = 0;
      const maxSteps = cur.length + 5;
      while (cur.length > 0 && steps <= maxSteps) {
        const tree = buildMathTree(cur);
        const span = resolveStructuralDelete(tree, cur.length);
        const next = span ? applyTextEdit(cur, span.from, span.to, "") : cur.slice(0, -1);
        assert.ok(
          next.length < cur.length,
          `drain#${i}: backspace did not shrink string (${JSON.stringify(cur)})`
        );
        cur = next;
        steps++;
      }
      assert.equal(cur, "", `drain#${i}: failed to empty within bound`);
    }

    // 2. Multi-step random edit walks (insert / backspace / forward-delete / jump / auto-delim)
    for (let run = 0; run < 80; run++) {
      let src = formulas[run % formulas.length];
      let pos = rng.int(0, src.length);

      for (let step = 0; step < 30; step++) {
        const tree = buildMathTree(src);
        const op = rng.int(0, 4);
        if (op === 0) {
          const ins = rng.pick(insertPool);
          src = applyTextEdit(src, pos, pos, ins);
          pos += ins.length;
        } else if (op === 1 && pos > 0) {
          const span = resolveStructuralDelete(tree, pos);
          if (span) {
            src = applyTextEdit(src, span.from, span.to, "");
            pos = span.from;
          } else {
            src = applyTextEdit(src, pos - 1, pos, "");
            pos -= 1;
          }
        } else if (op === 2 && pos < src.length) {
          const fwd = resolveForwardStructuralDelete(tree, pos);
          if (fwd.kind === "delete") {
            src = applyTextEdit(src, fwd.span.from, fwd.span.to, "");
            pos = fwd.span.from;
          }
        } else if (op === 3) {
          const mode = rng.pick(JUMP_MODES);
          const next = resolveStructuralJump(tree, pos, undefined, mode);
          if (next !== null) pos = next;
        } else {
          const edits = resolveAutoDelimSizing(tree, pos, "both");
          if (edits.length > 0) {
            src = applyAutoDelimEditsToString(src, edits);
            pos = applyAutoDelimEditsToCursor(edits, pos);
          }
        }
        assert.ok(
          pos >= 0 && pos <= src.length,
          `walk#${run}@step${step}: cursor ${pos} out of [0, ${src.length}]`
        );
      }
    }
  });

  it("[P-01/P-04] handles 4999-deep nesting without stack overflow and 5000 unmatched closers in linear time", () => {
    const deep = "(".repeat(4999) + ")".repeat(4999);
    const deepTree = buildMathTree(deep);
    assert.equal(deepTree.roots.length, 1);
    const segs = collectJumpSegments(deepTree);
    assert.equal(segs.length, 4999 * 2);
    const rainbow = collectRainbowBracketSpans(deepTree);
    assert.equal(rainbow.length, 4999 * 2);
    assert.equal(resolveStructuralDelete(deepTree, deep.length)?.from, 0);
    assert.equal(resolveForwardStructuralDelete(deepTree, 4999).kind, "block");
    assert.ok(Array.isArray(resolveAutoDelimSizing(deepTree, 4999, "both")));

    const mismatchWeak = "(".repeat(5000) + "⟩".repeat(5000);
    const t0 = performance.now();
    const mwTree = buildMathTree(mismatchWeak);
    const dtWeak = performance.now() - t0;
    assert.equal(mwTree.roots.length, 10000);
    assert.ok(dtWeak < 500, `Expected linear time for unmatched weak closers, got ${dtWeak.toFixed(1)}ms`);

    const mismatchStrong = "{".repeat(1200) + "\\right)".repeat(1200);
    const t1 = performance.now();
    buildMathTree(mismatchStrong);
    const dtStrong = performance.now() - t1;
    assert.ok(dtStrong < 500, `Expected linear time for unmatched strong closers, got ${dtStrong.toFixed(1)}ms`);
  });
});
