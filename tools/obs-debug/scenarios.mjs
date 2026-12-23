import { readFileSync } from "fs";
import { resolve } from "path";
import {
  captureScreenshot,
  dispatchClick,
  dispatchDrag,
  dispatchIme,
  dispatchKeys,
  dispatchType,
  runObsidianCommand,
  setMobileMode,
} from "./actions.mjs";
import { sleep } from "./cdp.mjs";
import { parseContentMarkers } from "./config.mjs";
import {
  probeCleanSandbox,
  probeEval,
  probeInspect,
  probeResolveRect,
  probeSetSandbox,
  probeSettings,
} from "./probes.mjs";

export function evaluateAssertion(expected, snapshot, errors) {
  const failures = [];
  const docText = snapshot?.doc?.text ?? "";
  const docMarked = snapshot?.doc?.marked ?? "";
  const visual = snapshot?.visual || {};
  const widgets = visual.activeWidgets || [];

  if (expected.docEquals !== undefined && docText !== expected.docEquals) {
    failures.push(`docEquals 失败: 期望 ${JSON.stringify(expected.docEquals)}, 实际 ${JSON.stringify(docText)}`);
  }
  if (expected.markedEquals !== undefined && docMarked !== expected.markedEquals) {
    failures.push(`markedEquals 失败: 期望 ${JSON.stringify(expected.markedEquals)}, 实际 ${JSON.stringify(docMarked)}`);
  }
  if (expected.docContains !== undefined && !docText.includes(expected.docContains)) {
    failures.push(`docContains 失败: 未包含 ${JSON.stringify(expected.docContains)}, 实际 ${JSON.stringify(docText)}`);
  }
  if (expected.docLineCount !== undefined) {
    const actualLines = docText.split("\n").length;
    if (actualLines !== expected.docLineCount) {
      failures.push(`docLineCount 失败: 期望 ${expected.docLineCount}, 实际 ${actualLines}`);
    }
  }
  if (expected.activeMode !== undefined && snapshot?.mode !== expected.activeMode) {
    failures.push(`activeMode 失败: 期望 ${expected.activeMode}, 实际 ${snapshot?.mode}`);
  }
  if (expected.visualActive !== undefined && visual.editorActive !== expected.visualActive) {
    failures.push(`visualActive 失败: 期望 ${expected.visualActive}, 实际 ${visual.editorActive}`);
  }
  if (expected.visualKind !== undefined) {
    const actualKind = widgets[0]?.kind || null;
    if (actualKind !== expected.visualKind) {
      failures.push(`visualKind 失败: 期望 ${expected.visualKind}, 实际 ${actualKind}`);
    }
  }
  if (expected.activeWidgetCount !== undefined && widgets.length !== expected.activeWidgetCount) {
    failures.push(`activeWidgetCount 失败: 期望 ${expected.activeWidgetCount}, 实际 ${widgets.length}`);
  }
  if (expected.hasSelection !== undefined) {
    const actualHasSel = Boolean(widgets[0]?.hasSelection);
    if (actualHasSel !== expected.hasSelection) {
      failures.push(`hasSelection 失败: 期望 ${expected.hasSelection}, 实际 ${actualHasSel}`);
    }
  }
  if (expected.selectionRectMin !== undefined) {
    const actualRects = visual.selectionRectCount ?? 0;
    if (actualRects < expected.selectionRectMin) {
      failures.push(`selectionRectMin 失败: 期望 >= ${expected.selectionRectMin}, 实际 ${actualRects}`);
    }
  }
  if (
    expected.doubleRenderDetected !== undefined &&
    visual.doubleRenderDetected !== expected.doubleRenderDetected
  ) {
    failures.push(
      `doubleRenderDetected 失败: 期望 ${expected.doubleRenderDetected}, 实际 ${visual.doubleRenderDetected}`
    );
  }
  if (expected.caretElongated !== undefined) {
    const elongated = Boolean(visual.caret?.isElongated);
    if (elongated !== expected.caretElongated) {
      failures.push(
        `caretElongated 失败: 期望 ${expected.caretElongated}, 实际 ${elongated} (ratio=${visual.caret?.heightRatio})`
      );
    }
  }
  if (expected.focusIsProxy !== undefined && snapshot?.focus?.isProxyInput !== expected.focusIsProxy) {
    failures.push(`focusIsProxy 失败: 期望 ${expected.focusIsProxy}, 实际 ${snapshot?.focus?.isProxyInput}`);
  }
  if (
    expected.focusIsCmContent !== undefined &&
    snapshot?.focus?.isCmContent !== expected.focusIsCmContent
  ) {
    failures.push(
      `focusIsCmContent 失败: 期望 ${expected.focusIsCmContent}, 实际 ${snapshot?.focus?.isCmContent}`
    );
  }
  if (expected.zeroErrors === true && errors.length > 0) {
    failures.push(`zeroErrors 失败: 捕获到 ${errors.length} 条报错 (${errors[0].text})`);
  }
  return failures;
}

async function executeStep(cdp, step, ctx) {
  const kind = step.action || step.type;
  switch (kind) {
    case "sandbox": {
      const parsed = parseContentMarkers(step.content ?? step.text ?? "", {
        markers: step.markers !== false,
      });
      await probeSetSandbox(cdp, {
        text: parsed.text,
        anchor: parsed.anchor,
        head: parsed.head,
        mode: step.mode || "live",
        settleMs: step.settleMs ?? 240,
      });
      return { ok: true };
    }
    case "keys":
      return dispatchKeys(cdp, step.keys || [], step.delayMs ?? 30);
    case "type":
      return dispatchType(cdp, step.text ?? "", {
        keyByKey: Boolean(step.keyByKey),
        delayMs: step.delayMs ?? 15,
      });
    case "ime":
      return dispatchIme(cdp, {
        composing: step.composing ?? "",
        key: step.key ?? null,
        commit: step.commit ?? null,
      });
    case "click": {
      if (step.selector) {
        const rect = await probeResolveRect(cdp, { selector: step.selector, index: step.index || 0 });
        if (!rect) throw new Error(`click 未找到元素: ${step.selector}`);
        return dispatchClick(cdp, { x: rect.cx, y: rect.cy, clickCount: step.double ? 2 : 1 });
      }
      return dispatchClick(cdp, { x: step.x, y: step.y, clickCount: step.double ? 2 : 1 });
    }
    case "drag":
      return dispatchDrag(cdp, step);
    case "command":
      return runObsidianCommand(cdp, step.commandId || step.command);
    case "wait":
      await sleep(Number(step.ms) || 100);
      return { waited: Number(step.ms) || 100 };
    case "settings": {
      const res = await probeSettings(cdp, { patch: step.patch || null });
      if (!ctx.originalSettings) ctx.originalSettings = res.previous;
      return { applied: res.applied };
    }
    case "mobile": {
      const enabled = Boolean(step.enabled);
      ctx.mobileTouched = true;
      return setMobileMode(cdp, enabled);
    }
    case "inspect":
      return probeInspect(cdp, { includeSyntax: step.includeSyntax !== false });
    case "shot":
      return captureScreenshot(cdp, {
        outPath: step.out || null,
        selector: step.selector || null,
        full: Boolean(step.full),
        freezeCaret: Boolean(step.freezeCaret),
      });
    case "eval": {
      const value = await probeEval(cdp, step.expr || step.code || "");
      if (step.expectEquals !== undefined && JSON.stringify(value) !== JSON.stringify(step.expectEquals)) {
        throw new Error(
          `eval 断言失败: 期望 ${JSON.stringify(step.expectEquals)}, 实际 ${JSON.stringify(value)}`
        );
      }
      return { value };
    }
    case "assert": {
      const snap = await probeInspect(cdp, { includeSyntax: false });
      const errs = cdp.getCapturedErrors();
      const failures = evaluateAssertion(step.expect || step, snap, errs);
      if (failures.length > 0) {
        const err = new Error(failures.join("; "));
        err.snapshot = snap;
        throw err;
      }
      return { asserted: true };
    }
    default:
      throw new Error(`未知剧本步骤类型: "${kind}"`);
  }
}

export async function runScenarioFile(cdp, filePath) {
  const fullPath = resolve(filePath);
  const scenario = JSON.parse(readFileSync(fullPath, "utf8"));
  return runScenarioObject(cdp, scenario);
}

export async function runScenarioObject(cdp, scenario) {
  const steps = Array.isArray(scenario?.steps) ? scenario.steps : [];
  const name = scenario?.name || "unnamed-scenario";
  const allowErrors = Boolean(scenario?.allowErrors);
  const startAt = Date.now();
  const ctx = { originalSettings: null, mobileTouched: false };
  const results = [];
  let failed = null;

  const shouldEmulateFocus = scenario?.emulateFocus !== false;
  let focusEmulated = false;

  cdp.clearCapturedErrors();
  try {
    if (shouldEmulateFocus && typeof cdp.setFocusEmulation === "function") {
      const emu = await cdp.setFocusEmulation(true);
      focusEmulated = Boolean(emu?.ok);
    }

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const label = step.label || `${step.action || step.type}#${i + 1}`;
      try {
        const detail = await executeStep(cdp, step, ctx);
        results.push({ index: i, label, ok: true, ...(step.action === "shot" ? { shot: detail } : {}) });
      } catch (err) {
        let failureShot = null;
        try {
          failureShot = await captureScreenshot(cdp, { freezeCaret: true });
        } catch {
          // ignore screenshot error on failure
        }
        failed = {
          index: i,
          label,
          error: err?.message || String(err),
          snapshot: err?.snapshot || null,
          failureShot,
        };
        results.push({ index: i, label, ok: false, error: failed.error });
        break;
      }
    }

    const errors = cdp.getCapturedErrors();
    if (!failed && !allowErrors && errors.length > 0) {
      failed = {
        index: steps.length,
        label: "zeroErrors",
        error: `剧本运行期间捕获到 ${errors.length} 条控制台/异常报错`,
        errors,
      };
    }

    return {
      name,
      ok: !failed,
      durationMs: Date.now() - startAt,
      focusEmulated,
      passedSteps: results.filter((r) => r.ok).length,
      totalSteps: steps.length,
      results,
      errors,
      ...(failed ? { failure: failed } : {}),
    };
  } finally {
    if (ctx.originalSettings) {
      try {
        await probeSettings(cdp, { restoreSnapshot: ctx.originalSettings });
      } catch {
        // ignore restore error
      }
    }
    if (ctx.mobileTouched) {
      try {
        await setMobileMode(cdp, false);
      } catch {
        // ignore mobile reset error
      }
    }
    if (scenario?.cleanup !== false) {
      try {
        await probeCleanSandbox(cdp);
      } catch {
        // ignore cleanup error
      }
    }
    if (focusEmulated && typeof cdp.setFocusEmulation === "function") {
      try {
        await cdp.setFocusEmulation(false);
      } catch {
        // ignore focus emulation cleanup error
      }
    }
  }
}
