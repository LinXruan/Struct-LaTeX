import { Notice, setIcon, ToggleComponent } from "obsidian";
import { t } from "../i18n";
import { cloneTriggerRule, validateTriggerRule } from "../input/triggerEngine";
import { TriggerCategory, TriggerRule } from "../input/triggerTypes";
import { RuleType } from "../input/types";
import { formatErrorMessage } from "../input/validation";
import { attachPointerDragSort, ReorderCallback } from "./ruleDragSort";
import { FilterState } from "./ruleFilter";
import { createUniqueDraftId, InlineDraftRowGuard } from "./storeUtils";

export interface TriggerRowCallbacks {
  category: TriggerCategory;
  onCommitRule: (rule: TriggerRule, isNewDraft: boolean) => Promise<void>;
  onToggleEnabled: (rule: TriggerRule, enabled: boolean) => Promise<void>;
  onOpenEditor: (rule: TriggerRule) => void;
  onDeleteRule: (rule: TriggerRule) => Promise<void>;
  onReorderRule: ReorderCallback;
}

export function createDraftTriggerRule(type: RuleType, category: TriggerCategory): TriggerRule {
  const id = createUniqueDraftId(`trig-${category}-${type}`);
  if (type === "text") {
    return { id, name: t("draft.textName"), group: t("draft.group"), type: "text", enabled: true, trigger: "" };
  }
  if (type === "regex") {
    return {
      id,
      name: t("draft.regexName"),
      group: t("draft.group"),
      type: "regex",
      enabled: true,
      trigger: "",
      exampleInput: "",
    };
  }
  return {
    id,
    name: t("draft.jsName"),
    group: t("draft.group"),
    type: "js",
    enabled: true,
    exampleInput: "",
    code: t("trigger.draft.jsTemplate"),
  };
}

export function filterTriggerRules(rules: readonly TriggerRule[], filter: FilterState): TriggerRule[] {
  if (filter.enabledTypes.size === 0) return [];
  const query = filter.searchQuery.trim().toLowerCase();
  const matched: TriggerRule[] = [];

  for (const r of rules) {
    if (!filter.enabledTypes.has(r.type)) continue;
    if (filter.groupFilter !== "all" && r.group !== filter.groupFilter) continue;
    if (query) {
      const extra = r.type === "text" || r.type === "regex" ? r.trigger : r.exampleInput ?? "";
      const hay = `${r.name} ${r.group} ${r.id} ${extra}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }
    matched.push(r);
  }
  return matched;
}

export function renderTriggerRuleRow(
  container: HTMLElement,
  rule: TriggerRule,
  isNewDraft: boolean,
  callbacks: TriggerRowCallbacks
): HTMLElement {
  const row = container.createDiv({ cls: "struct-latex-rule-row" });
  row.dataset.ruleId = rule.id;
  if (isNewDraft) row.addClass("struct-latex-rule-draft");

  const handle = row.createSpan({ cls: "struct-latex-drag-handle", text: "⋮⋮" });
  handle.setAttr("title", t("row.dragTitle"));
  if (!isNewDraft) attachPointerDragSort(handle, row, rule.id, callbacks.onReorderRule);

  const left = row.createDiv({ cls: "struct-latex-rule-left" });
  const actions = row.createDiv({ cls: "struct-latex-rule-actions" });
  const localDraft = cloneTriggerRule(rule);
  const rowGuard = new InlineDraftRowGuard(isNewDraft);
  const actionBadgeText =
    callbacks.category === "delete" ? t("trigger.badge.delete") : t("trigger.badge.jump");

  const syncInlineValidity = () => {
    const check = validateTriggerRule(localDraft);
    if (check.valid) {
      row.removeClass("struct-latex-rule-invalid");
      row.removeAttribute("title");
      return true;
    }
    row.addClass("struct-latex-rule-invalid");
    row.setAttr("title", check.errors[0] ?? t("row.invalidDefault"));
    return false;
  };

  if (localDraft.type === "text") {
    const defaultDraftName = t("draft.textName");
    const trigInput = left.createEl("input", {
      type: "text",
      cls: "struct-latex-inline-input struct-latex-inline-trigger",
      placeholder: t("row.triggerPlaceholder"),
    });
    trigInput.value = localDraft.trigger;
    left.createSpan({ cls: "struct-latex-badge is-type-text", text: t("badge.type.match") });
    left.createSpan({ cls: "struct-latex-badge is-auto", text: actionBadgeText });

    const commitIfValid = () =>
      rowGuard.commitIfValid({
        isValid: syncInlineValidity,
        onCommit: (wasDraft) => callbacks.onCommitRule(localDraft, wasDraft),
        onCommitted: () => row.removeClass("struct-latex-rule-draft"),
      });

    trigInput.addEventListener("input", () => {
      localDraft.trigger = trigInput.value;
      if (localDraft.name === defaultDraftName && localDraft.trigger.trim()) {
        localDraft.name = localDraft.trigger.trim();
      }
      syncInlineValidity();
    });
    trigInput.addEventListener("blur", () => {
      void commitIfValid().catch((err) => {
        const msg = formatErrorMessage(err);
        row.addClass("struct-latex-rule-invalid");
        row.setAttr("title", msg);
        new Notice(msg);
      });
    });
    trigInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") trigInput.blur();
    });

    if (isNewDraft) {
      syncInlineValidity();
      queueMicrotask(() => trigInput.focus());
    }
  } else {
    const titleRow = left.createDiv({ cls: "struct-latex-rule-title-row" });
    titleRow.createSpan({ cls: "struct-latex-rule-name", text: localDraft.name });
    titleRow.createSpan({
      cls: `struct-latex-badge is-type-${localDraft.type}`,
      text: localDraft.type === "regex" ? t("badge.type.regex") : t("badge.type.js"),
    });
    titleRow.createSpan({ cls: "struct-latex-badge is-auto", text: actionBadgeText });

    const summary =
      localDraft.type === "regex"
        ? `${localDraft.trigger}${localDraft.flags ? ` (${localDraft.flags})` : ""}`
        : `${t("row.summaryGroup", { group: localDraft.group })}${
            localDraft.exampleInput ? t("row.summarySample", { sample: localDraft.exampleInput }) : ""
          }`;
    left.createDiv({ cls: "struct-latex-rule-summary", text: summary });
  }

  const toggle = new ToggleComponent(actions);
  toggle.setValue(localDraft.enabled);
  toggle.setTooltip(localDraft.enabled ? t("row.enabled") : t("row.disabled"));
  let revertingToggle = false;
  toggle.onChange(async (val) => {
    if (revertingToggle || rowGuard.isDiscarded) return;
    const prev = localDraft.enabled;
    localDraft.enabled = val;
    toggle.setTooltip(val ? t("row.enabled") : t("row.disabled"));
    if (rowGuard.canPersistToggle(() => validateTriggerRule(localDraft).valid)) {
      try {
        await callbacks.onToggleEnabled(localDraft, val);
      } catch (err) {
        localDraft.enabled = prev;
        revertingToggle = true;
        try {
          toggle.setValue(prev);
        } finally {
          revertingToggle = false;
        }
        toggle.setTooltip(prev ? t("row.enabled") : t("row.disabled"));
        new Notice(formatErrorMessage(err));
      }
    }
  });

  const editBtn = actions.createEl("button", { cls: "struct-latex-edit-btn", text: t("row.editBtn") });
  const editLabel = localDraft.type === "text" ? t("trigger.row.editGuardsTitle") : t("row.editRuleTitle");
  editBtn.setAttr("aria-label", editLabel);
  editBtn.setAttr("title", editLabel);
  editBtn.addEventListener("click", () => callbacks.onOpenEditor(localDraft));

  const delBtn = actions.createEl("button", { cls: "clickable-icon struct-latex-row-btn struct-latex-del-btn" });
  setIcon(delBtn, "trash-2");
  const delLabel = t("row.deleteRuleTitle");
  delBtn.setAttr("aria-label", delLabel);
  delBtn.setAttr("title", delLabel);
  delBtn.addEventListener("mousedown", (ev) => rowGuard.preventDeleteBlur(ev));
  delBtn.addEventListener("click", () => {
    void rowGuard.discardAndDelete(() => callbacks.onDeleteRule(localDraft)).catch((err) => {
      new Notice(formatErrorMessage(err));
    });
  });

  return row;
}
