import { setIcon } from "obsidian";
import { t } from "../i18n";
import { RuleType } from "../input/types";
import { FilterState } from "./ruleFilter";
import { MenuChoiceItem, openActionMenu } from "./settingNavComponents";

export { createDefaultFilterState, createDraftRule, filterRules, type FilterState } from "./ruleFilter";

export interface ToolbarHandle {
  syncRulesMeta: (rules: readonly { group: string }[]) => void;
  destroy: () => void;
}

export interface RuleSectionToolbarOptions {
  title: string;
  subtitle?: string;
  rules: readonly { group: string }[];
  filter: FilterState;
  onFilterChanged: () => void;
  onAddText: () => void;
  onAddRegex: () => void;
  onAddJs: () => void;
  onExport: () => void;
  onImport: () => void;
  onReset: () => void;
  extraAddMenuItems?: readonly MenuChoiceItem[];
  labels?: {
    addTextLabel?: string;
    exportText?: string;
    importText?: string;
    resetText?: string;
    textToggleText?: string;
  };
}

type RulesetActionKind = "import" | "export" | "reset";

interface RulesetIconSpec {
  readonly paths: readonly string[];
  readonly dot?: { readonly cx: string; readonly cy: string; readonly r: string };
}

const RULESET_ACTION_ICONS: Record<RulesetActionKind, RulesetIconSpec> = {
  import: {
    paths: [
      "M12 4.5H6.5A2.5 2.5 0 0 0 4 7V17.5A2.5 2.5 0 0 0 6.5 20H17A2.5 2.5 0 0 0 19.5 17.5V12",
      "M20 4L11.5 12.5",
      "M11.5 7.5V12.5H16.5",
    ],
  },
  export: {
    paths: [
      "M12 4.5H6.5A2.5 2.5 0 0 0 4 7V17.5A2.5 2.5 0 0 0 6.5 20H17A2.5 2.5 0 0 0 19.5 17.5V12",
      "M11.5 12.5L20 4",
      "M15 4H20V9",
    ],
  },
  reset: {
    paths: ["M5.05 9.2A7.5 7.5 0 1 1 5.85 16.3", "M5 4.8V9.3H9.5"],
    dot: { cx: "12", cy: "12", r: "1.8" },
  },
};

function renderRulesetActionIcon(parentEl: HTMLElement, kind: RulesetActionKind): void {
  const spec = RULESET_ACTION_ICONS[kind];
  const svgEl = parentEl.createSvg("svg", {
    cls: "struct-latex-ruleset-btn-icon",
    attr: {
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    },
  });
  for (const d of spec.paths) {
    svgEl.createSvg("path", { attr: { d } });
  }
  if (spec.dot) {
    svgEl.createSvg("circle", {
      attr: {
        cx: spec.dot.cx,
        cy: spec.dot.cy,
        r: spec.dot.r,
        fill: "currentColor",
        stroke: "none",
      },
    });
  }
}

/**
 * Renders the unified rule section header (+ Add + square Import/Export/Reset buttons),
 * search & group bar, and soft-outlined type filter chips.
 */
export function renderRuleSectionToolbar(
  containerEl: HTMLElement,
  options: RuleSectionToolbarOptions
): ToolbarHandle {
  const { filter, onFilterChanged, labels } = options;

  const header = containerEl.createDiv({ cls: "struct-latex-rule-section-header" });
  const titleGroup = header.createDiv({ cls: "struct-latex-rule-section-title-group" });
  titleGroup.createSpan({ cls: "struct-latex-rule-section-title", text: options.title });
  const countBadge = titleGroup.createSpan({ cls: "struct-latex-count-badge" });

  const headerActions = header.createDiv({ cls: "struct-latex-rule-section-actions" });
  const addBtn = headerActions.createEl("button", {
    type: "button",
    cls: "struct-latex-add-menu-btn",
    text: t("settings.addRule.btn"),
  });
  addBtn.addEventListener("click", (ev) => {
    openActionMenu(ev, addBtn, [
      {
        title: labels?.addTextLabel ?? t("settings.addText.label"),
        icon: "replace",
        onSelect: options.onAddText,
      },
      {
        title: t("settings.addRegex.label"),
        icon: "regex",
        onSelect: options.onAddRegex,
      },
      {
        title: t("settings.addJs.label"),
        icon: "code-2",
        onSelect: options.onAddJs,
      },
      ...(options.extraAddMenuItems ?? []),
    ]);
  });

  headerActions.createSpan({
    cls: "struct-latex-rule-actions-sep",
    attr: { "aria-hidden": "true" },
  });

  const rulesetGroup = headerActions.createDiv({ cls: "struct-latex-ruleset-actions" });
  const rulesetSpecs: ReadonlyArray<{
    kind: RulesetActionKind;
    label: string;
    onClick: () => void;
  }> = [
    {
      kind: "import",
      label: labels?.importText ?? t("toolbar.import"),
      onClick: options.onImport,
    },
    {
      kind: "export",
      label: labels?.exportText ?? t("toolbar.export"),
      onClick: options.onExport,
    },
    {
      kind: "reset",
      label: labels?.resetText ?? t("toolbar.reset"),
      onClick: options.onReset,
    },
  ];

  for (const spec of rulesetSpecs) {
    const btn = rulesetGroup.createEl("button", {
      type: "button",
      cls: `struct-latex-ruleset-btn is-${spec.kind}`,
    });
    renderRulesetActionIcon(btn, spec.kind);
    btn.setAttr("aria-label", spec.label);
    btn.setAttr("title", spec.label);
    btn.addEventListener("click", spec.onClick);
  }

  if (options.subtitle) {
    containerEl.createDiv({ cls: "struct-latex-rule-section-subtitle", text: options.subtitle });
  }

  const toolbar = containerEl.createDiv({ cls: "struct-latex-toolbar" });
  const searchWrap = toolbar.createDiv({ cls: "struct-latex-search-wrap" });
  const searchIcon = searchWrap.createSpan({ cls: "struct-latex-search-icon" });
  setIcon(searchIcon, "search");

  const searchInput = searchWrap.createEl("input", {
    type: "search",
    cls: "struct-latex-search",
    placeholder: t("toolbar.searchPlaceholder"),
  });
  searchInput.value = filter.searchQuery;

  const clearBtn = searchWrap.createEl("button", {
    type: "button",
    cls: "clickable-icon struct-latex-search-clear",
  });
  setIcon(clearBtn, "x");
  clearBtn.setAttr("aria-label", t("toolbar.clearSearch"));
  const syncClearBtn = () => clearBtn.toggleClass("struct-latex-hidden", searchInput.value.length === 0);
  syncClearBtn();

  const win = containerEl.ownerDocument.defaultView ?? window;
  let searchTimer: number | null = null;
  searchInput.addEventListener("input", () => {
    filter.searchQuery = searchInput.value;
    syncClearBtn();
    if (searchTimer !== null) win.clearTimeout(searchTimer);
    searchTimer = win.setTimeout(() => {
      searchTimer = null;
      onFilterChanged();
    }, 120);
  });

  clearBtn.addEventListener("click", () => {
    if (searchTimer !== null) {
      win.clearTimeout(searchTimer);
      searchTimer = null;
    }
    searchInput.value = "";
    filter.searchQuery = "";
    syncClearBtn();
    onFilterChanged();
    searchInput.focus();
  });

  const groupSelect = toolbar.createEl("select", { cls: "dropdown struct-latex-group-select" });
  const syncRulesMeta = (nextRules: readonly { group: string }[]) => {
    countBadge.setText(String(nextRules.length));
    const groups = Array.from(new Set(nextRules.map((r) => r.group)));
    groupSelect.empty();
    groupSelect.createEl("option", { value: "all", text: t("toolbar.allGroups") });
    for (const g of groups) groupSelect.createEl("option", { value: g, text: g });
    filter.groupFilter = groups.includes(filter.groupFilter) ? filter.groupFilter : "all";
    groupSelect.value = filter.groupFilter;
  };
  syncRulesMeta(options.rules);
  groupSelect.addEventListener("change", () => {
    filter.groupFilter = groupSelect.value;
    onFilterChanged();
  });

  const chipRow = containerEl.createDiv({ cls: "struct-latex-filter-chips" });
  const typeButtons: Array<{ type: RuleType; label: string }> = [
    { type: "js", label: t("toolbar.toggleJs") },
    { type: "regex", label: t("toolbar.toggleRegex") },
    { type: "text", label: labels?.textToggleText ?? t("toolbar.toggleText") },
  ];

  for (const item of typeButtons) {
    const chip = chipRow.createEl("button", {
      type: "button",
      cls: `struct-latex-filter-chip is-type-${item.type}`,
      text: item.label,
    });
    const syncState = () => {
      const active = filter.enabledTypes.has(item.type);
      chip.toggleClass("is-active", active);
      chip.setAttr("aria-pressed", active ? "true" : "false");
    };
    syncState();
    chip.addEventListener("click", () => {
      if (filter.enabledTypes.has(item.type)) {
        filter.enabledTypes.delete(item.type);
      } else {
        filter.enabledTypes.add(item.type);
      }
      syncState();
      onFilterChanged();
    });
  }

  const destroy = () => {
    if (searchTimer !== null) {
      win.clearTimeout(searchTimer);
      searchTimer = null;
    }
  };

  return { syncRulesMeta, destroy };
}
