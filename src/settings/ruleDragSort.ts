import { Notice } from "obsidian";
import { formatErrorMessage } from "../input/validation";
import { bindSinglePointerDrag, SinglePointerDragHandle } from "./pointerDrag";

export type ReorderCallback = (
  draggedId: string,
  beforeId: string | null,
  afterId: string | null
) => Promise<void>;

/**
 * Pure helper returning a reordered copy of `items` with `draggedId` placed immediately
 * before `beforeId` or after `afterId`, or `null` when order is unchanged.
 */
export function reorderItemsById<T extends { id: string }>(
  items: readonly T[],
  draggedId: string,
  beforeId: string | null,
  afterId: string | null
): T[] | null {
  const next = [...items];
  const fromIdx = next.findIndex((r) => r.id === draggedId);
  if (fromIdx < 0) return null;
  const [moved] = next.splice(fromIdx, 1);
  const beforeIdx = beforeId ? next.findIndex((r) => r.id === beforeId) : -1;
  const afterIdx = !beforeId && afterId ? next.findIndex((r) => r.id === afterId) : -1;
  const targetIdx = beforeIdx >= 0 ? beforeIdx : afterIdx >= 0 ? afterIdx + 1 : fromIdx;
  if (targetIdx === fromIdx) return null;
  next.splice(targetIdx, 0, moved);
  return next;
}

let activeDragHandle: SinglePointerDragHandle | null = null;

/**
 * Cancels any in-flight rule/trigger drag sort, removing window listeners,
 * ghost element, drop placeholder, and `body.struct-latex-is-dragging`.
 */
export function cancelActiveDragSort(): void {
  activeDragHandle?.cancel();
}

function findScrollContainer(el: HTMLElement): HTMLElement | null {
  const win = el.ownerDocument.defaultView ?? window;
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const style = win.getComputedStyle(cur);
    if (style.overflowY === "auto" || style.overflowY === "scroll") {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function isCommittedRuleRow(el: Element, excludeRow: HTMLElement): el is HTMLElement {
  return (
    el.instanceOf(HTMLElement) &&
    el !== excludeRow &&
    el.classList.contains("struct-latex-rule-row") &&
    !el.classList.contains("struct-latex-rule-draft")
  );
}

function getOrderedRuleSiblings(listEl: HTMLElement, excludeRow: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = [];
  for (let i = 0; i < listEl.children.length; i++) {
    const child = listEl.children[i];
    if (isCommittedRuleRow(child, excludeRow)) {
      result.push(child);
    }
  }
  return result;
}

function movePlaceholderWithFlip(
  listEl: HTMLElement,
  placeholder: HTMLElement,
  nextSibling: HTMLElement | null,
  siblings: readonly HTMLElement[]
): void {
  if (placeholder.nextElementSibling === nextSibling) return;

  const oldTops = new Map<HTMLElement, number>();
  for (const sib of siblings) {
    oldTops.set(sib, sib.getBoundingClientRect().top);
  }

  if (nextSibling) {
    listEl.insertBefore(placeholder, nextSibling);
  } else {
    listEl.appendChild(placeholder);
  }

  const moved: Array<{ el: HTMLElement; delta: number }> = [];
  for (const sib of siblings) {
    const prevTop = oldTops.get(sib);
    if (prevTop === undefined) continue;
    const delta = prevTop - sib.getBoundingClientRect().top;
    if (Math.abs(delta) > 0.5) {
      sib.classList.remove("struct-latex-flip-animate");
      sib.classList.add("struct-latex-flip-none");
      sib.style.transform = `translateY(${delta}px)`;
      moved.push({ el: sib, delta });
    }
  }

  if (moved.length === 0) return;
  void listEl.offsetHeight;
  for (const item of moved) {
    item.el.classList.remove("struct-latex-flip-none");
    item.el.classList.add("struct-latex-flip-animate");
    item.el.style.removeProperty("transform");
  }
}

function findAdjacentIds(
  placeholder: HTMLElement,
  excludeRow: HTMLElement
): { beforeId: string | null; afterId: string | null } {
  let prevEl: Element | null = placeholder.previousElementSibling;
  while (prevEl && !(isCommittedRuleRow(prevEl, excludeRow) && prevEl.dataset.ruleId)) {
    prevEl = prevEl.previousElementSibling;
  }

  let nextEl: Element | null = placeholder.nextElementSibling;
  while (nextEl && !(isCommittedRuleRow(nextEl, excludeRow) && nextEl.dataset.ruleId)) {
    nextEl = nextEl.nextElementSibling;
  }

  return {
    afterId: prevEl?.instanceOf(HTMLElement) ? prevEl.dataset.ruleId ?? null : null,
    beforeId: nextEl?.instanceOf(HTMLElement) ? nextEl.dataset.ruleId ?? null : null,
  };
}

export function attachPointerDragSort(
  handle: HTMLElement,
  row: HTMLElement,
  ruleId: string,
  onReorder: ReorderCallback
): void {
  handle.addEventListener("pointerdown", (downEv) => {
    if (downEv.button !== 0 || activeDragHandle !== null) return;
    const listEl = row.parentElement;
    if (!listEl) return;

    downEv.preventDefault();
    const doc = row.ownerDocument;
    const win = doc.defaultView ?? window;
    const startX = downEv.clientX;
    const startY = downEv.clientY;
    let lastClientX = startX;
    let lastClientY = startY;
    let active = false;
    let ghost: HTMLElement | null = null;
    let placeholder: HTMLElement | null = null;
    let origNextSibling: Element | null = null;
    let scrollRaf: number | null = null;
    const scrollContainer = findScrollContainer(listEl);

    const updatePlacement = () => {
      if (!active || !placeholder) return;
      const siblings = getOrderedRuleSiblings(listEl, row);
      let nextSib: HTMLElement | null = null;
      for (const sib of siblings) {
        const rect = sib.getBoundingClientRect();
        if (lastClientY < rect.top + rect.height / 2) {
          nextSib = sib;
          break;
        }
      }
      movePlaceholderWithFlip(listEl, placeholder, nextSib, siblings);
    };

    const tickAutoScroll = () => {
      if (!active || !scrollContainer) {
        scrollRaf = null;
        return;
      }
      const rect = scrollContainer.getBoundingClientRect();
      const edge = 48;
      let delta = 0;
      if (lastClientY < rect.top + edge) {
        delta = -Math.ceil(((rect.top + edge - lastClientY) / edge) * 12);
      } else if (lastClientY > rect.bottom - edge) {
        delta = Math.ceil(((lastClientY - (rect.bottom - edge)) / edge) * 12);
      }
      if (delta !== 0) {
        scrollContainer.scrollTop += delta;
        updatePlacement();
      }
      scrollRaf = win.requestAnimationFrame(tickAutoScroll);
    };

    const activateDrag = () => {
      active = true;
      const rowRect = row.getBoundingClientRect();
      ghost = row.cloneNode(true) as HTMLElement;
      const srcInputs = row.querySelectorAll("input");
      const dstInputs = ghost.querySelectorAll("input");
      for (let i = 0; i < srcInputs.length && i < dstInputs.length; i++) {
        dstInputs[i].value = srcInputs[i].value;
      }
      ghost.addClass("struct-latex-drag-ghost");
      ghost.style.width = `${rowRect.width}px`;
      ghost.style.height = `${rowRect.height}px`;
      ghost.style.left = `${rowRect.left}px`;
      ghost.style.top = `${rowRect.top}px`;
      doc.body.appendChild(ghost);

      origNextSibling = row.nextElementSibling;
      placeholder = listEl.createDiv({ cls: "struct-latex-drop-placeholder" });
      placeholder.style.height = `${rowRect.height}px`;
      listEl.insertBefore(placeholder, row);
      row.addClass("struct-latex-hidden");
      doc.body.classList.add("struct-latex-is-dragging");

      if (scrollContainer) {
        scrollRaf = win.requestAnimationFrame(tickAutoScroll);
      }
    };

    const onMove = (moveEv: PointerEvent) => {
      lastClientX = moveEv.clientX;
      lastClientY = moveEv.clientY;
      const dx = lastClientX - startX;
      const dy = lastClientY - startY;
      if (!active) {
        if (Math.hypot(dx, dy) < 4) return;
        activateDrag();
      }
      if (ghost) {
        ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      }
      updatePlacement();
    };

    const finish = (commit: boolean) => {
      if (activeDragHandle === dragHandle) {
        activeDragHandle = null;
      }
      if (scrollRaf !== null) {
        win.cancelAnimationFrame(scrollRaf);
        scrollRaf = null;
      }
      if (!active) return;

      doc.body.classList.remove("struct-latex-is-dragging");
      ghost?.remove();
      ghost = null;

      const siblings = getOrderedRuleSiblings(listEl, row);
      for (const sib of siblings) {
        sib.classList.remove("struct-latex-flip-none", "struct-latex-flip-animate");
        sib.style.removeProperty("transform");
      }

      const adj = placeholder ? findAdjacentIds(placeholder, row) : { beforeId: null, afterId: null };
      const shouldCommit = commit && Boolean(adj.beforeId || adj.afterId);
      const rollbackNextSibling = origNextSibling;
      if (shouldCommit && placeholder) {
        listEl.insertBefore(row, placeholder);
      }
      placeholder?.remove();
      placeholder = null;
      origNextSibling = null;
      row.removeClass("struct-latex-hidden");

      if (shouldCommit) {
        void onReorder(ruleId, adj.beforeId, adj.afterId).catch((err) => {
          if (row.parentElement === listEl) {
            const ref =
              rollbackNextSibling && rollbackNextSibling.parentElement === listEl
                ? rollbackNextSibling
                : null;
            listEl.insertBefore(row, ref);
          }
          new Notice(formatErrorMessage(err));
        });
      }
    };

    const dragHandle = bindSinglePointerDrag(win, downEv, {
      onMove,
      onEnd: () => finish(true),
      onCancel: () => finish(false),
    });
    activeDragHandle = dragHandle;
  });
}
