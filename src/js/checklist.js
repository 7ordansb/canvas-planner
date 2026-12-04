// Subtasks in the editor. Each subtask is a real task (task.parentId = this task), so the same
// subtasks can also be shown as their own linked cards on the canvas.
//
// Each row: a drag grip, a round tick, the text (wraps onto as many lines as it needs) and a delete
// button that appears on hover. Rows are reordered by dragging the grip, or with Alt+↑/↓.
// Enter in a row adds a new subtask below it; Backspace in an empty row removes it.
import { isTask } from "./model.js";

/** Tick or untick one subtask. Shared with the canvas, where subtasks can be ticked off too. */
export function setSubtaskDone(store, taskId, itemId, done) {
  if (store.get(itemId)?.parentId !== taskId) return false;
  store.setDone(itemId, done);
  return true;
}

/** A task's subtasks as simple rows: {id, title, done, count} (count = its own subtasks). */
export function subtaskItems(store, taskId) {
  return store.childrenOf(taskId).map((k) => {
    const kids = store.childrenOf(k.id);
    return { id: k.id, title: k.title, done: !!k.completedAt, count: kids.length ? `${kids.filter((c) => c.completedAt).length}/${kids.length}` : "" };
  });
}

export function initChecklist({ store, render, newId, getSelectedId, openTask }) {
  const form = document.querySelector("#f-checklist-form");
  const input = document.querySelector("#f-checklist-item");
  const list = document.querySelector("#f-checklist");
  let sorting = null;

  const current = () => {
    const task = store.get(getSelectedId());
    return isTask(task) ? task : null;
  };
  const rowFor = (id) => [...list.children].find((row) => row.dataset.item === id);
  const focusText = (id, atStart = false) => {
    const text = rowFor(id)?.querySelector(".subtask-text");
    if (!text) return;
    text.focus();
    const at = atStart ? 0 : text.value.length;
    text.setSelectionRange(at, at);
  };
  const fit = (text) => {
    text.style.height = "auto";
    text.style.height = `${text.scrollHeight + 2}px`;
  };
  new ResizeObserver(() => { for (const text of list.querySelectorAll(".subtask-text")) fit(text); }).observe(list);

  const itemsOf = (task) => (task ? subtaskItems(store, task.id) : []);

  function addItems(titles, afterId = null) {
    const task = current();
    if (!task) return [];
    const created = store.addSubtasks(task.id, titles, { afterId, makeId: newId });
    render();
    return created;
  }

  function move(id, offset) {
    store.moveSubtask(id, offset);
    render();
  }

  function remove(id, focusAfter) {
    const items = itemsOf(current());
    const index = items.findIndex((item) => item.id === id);
    if (index < 0) return;
    store.removeMany({ taskIds: [id] });
    render();
    if (focusAfter) {
      const neighbour = items[index - 1] || items[index + 1];
      if (neighbour) focusText(neighbour.id); else input.focus();
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title) return;
    addItems([title]);
    input.value = "";
    input.focus();
  });
  // Pasting several lines adds one subtask per line.
  input.addEventListener("paste", (event) => {
    const lines = (event.clipboardData?.getData("text") || "").split(/\r?\n/)
      .map((line) => line.replace(/^\s*(?:[-*•]|\[[ xX]?\]|\d+[.)])\s*/, "").trim()).filter(Boolean);
    if (lines.length < 2) return;
    event.preventDefault();
    addItems(lines);
    input.value = "";
  });
  input.addEventListener("keydown", (event) => {
    const items = itemsOf(current());
    if (event.key === "ArrowUp" && items.length && !input.value) {
      event.preventDefault();
      focusText(items.at(-1).id);
    }
  });

  // ---------- Drag to reorder ----------
  function startSort(event, row) {
    if (event.button !== 0) return;
    event.preventDefault();
    const rows = [...list.children];
    const listTop = list.getBoundingClientRect().top;
    const slots = rows.map((r) => {
      const rect = r.getBoundingClientRect();
      return { row: r, top: rect.top - listTop, height: rect.height };
    });
    const gap = slots.length > 1 ? slots[1].top - (slots[0].top + slots[0].height) : 0;
    sorting = { row, rows, slots, gap, from: rows.indexOf(row), to: rows.indexOf(row),
      startY: event.clientY, startScroll: scroller().scrollTop, pointerId: event.pointerId };
    row.setPointerCapture(event.pointerId);
    row.classList.add("dragging");
    list.classList.add("sorting");
    document.body.classList.add("sorting-subtasks");
  }
  const scroller = () => list.closest(".editor-scroll") || document.scrollingElement;

  function moveSort(event) {
    if (!sorting) return;
    const { row, slots, from, gap } = sorting;
    // Keep scrolling when dragging near the top or bottom of the editor.
    const box = scroller().getBoundingClientRect();
    if (event.clientY < box.top + 30) scroller().scrollTop -= 8;
    else if (event.clientY > box.bottom - 30) scroller().scrollTop += 8;
    const dy = event.clientY - sorting.startY + (scroller().scrollTop - sorting.startScroll);
    row.style.transform = `translateY(${dy}px)`;
    const centre = slots[from].top + slots[from].height / 2 + dy;
    let to = 0;
    for (let i = 0; i < slots.length; i++) {
      if (i !== from && centre > slots[i].top + slots[i].height / 2) to = i < from ? i + 1 : i;
    }
    if (centre <= slots[0].top + slots[0].height / 2) to = 0;
    sorting.to = Math.max(0, Math.min(slots.length - 1, to));
    const shift = slots[from].height + gap;
    slots.forEach(({ row: other }, i) => {
      if (other === row) return;
      const offset = from < sorting.to && i > from && i <= sorting.to ? -shift
        : from > sorting.to && i >= sorting.to && i < from ? shift : 0;
      other.style.transform = offset ? `translateY(${offset}px)` : "";
    });
  }

  function endSort(cancel = false) {
    if (!sorting) return;
    const { row, rows, from, to } = sorting;
    sorting = null;
    for (const r of rows) r.style.transform = "";
    row.classList.remove("dragging");
    list.classList.remove("sorting");
    document.body.classList.remove("sorting-subtasks");
    if (!cancel && to !== from) {
      move(row.dataset.item, to - from);
      rowFor(row.dataset.item)?.querySelector(".subtask-grip")?.focus({ preventScroll: true });
    }
  }
  addEventListener("keydown", (event) => {
    if (sorting && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); endSort(true); }
  }, true);

  // ---------- Rows ----------
  function buildRow(task, item, index, total) {
    const row = document.createElement("li");
    row.className = "subtask";
    row.dataset.item = item.id;
    row.classList.toggle("checked", item.done);

    const grip = document.createElement("button");
    grip.type = "button";
    grip.className = "subtask-grip";
    grip.textContent = "⠿";
    grip.title = "Drag to reorder (or Alt + ↑/↓)";
    grip.setAttribute("aria-label", `Reorder subtask ${index + 1} of ${total}. Use the up and down arrow keys.`);

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "subtask-check";
    check.checked = item.done;
    check.setAttribute("aria-label", `Done: ${item.title || `subtask ${index + 1}`}`);

    const text = document.createElement("textarea");
    text.className = "subtask-text";
    text.rows = 1;
    text.value = item.title;
    text.placeholder = "Subtask";
    text.spellcheck = true;
    text.setAttribute("aria-label", `Subtask ${index + 1}`);

    const open = document.createElement("button");
    open.type = "button";
    open.className = "subtask-open";
    open.textContent = item.count ? `${item.count} ›` : "›";
    open.title = item.count ? `Open this subtask (it has ${item.count} subtasks of its own)` : "Open this subtask (add notes, a due date or its own subtasks)";
    open.setAttribute("aria-label", `Open subtask ${index + 1}`);
    open.addEventListener("click", () => openTask?.(item.id));

    const del = document.createElement("button");
    del.type = "button";
    del.className = "subtask-delete";
    del.textContent = "×";
    del.title = "Delete subtask";
    del.setAttribute("aria-label", `Delete subtask ${index + 1}`);

    function updateItem(patch) {
      const now = current();
      if (store.get(item.id)?.parentId !== now?.id) return;
      if ("done" in patch) store.setDone(item.id, patch.done);
      if ("title" in patch) store.update(item.id, { title: patch.title });
      list.dataset.signature = JSON.stringify([now.id, itemsOf(now)]); // keep the row (and the caret) while typing
      render();
    }
    check.addEventListener("change", () => {
      row.classList.toggle("checked", check.checked);
      updateItem({ done: check.checked });
    });
    text.addEventListener("input", () => {
      // Line breaks would only be pasted in; keep each subtask on one logical line.
      if (text.value.includes("\n")) text.value = text.value.replace(/\s*\n\s*/g, " ");
      fit(text);
      updateItem({ title: text.value });
    });
    text.addEventListener("keydown", (event) => {
      const items = itemsOf(current());
      const i = items.findIndex(({ id }) => id === item.id);
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        if (event.metaKey || event.ctrlKey) return text.blur();
        // Split at the caret, like a list in a document.
        const before = text.value.slice(0, text.selectionStart).trimEnd();
        const after = text.value.slice(text.selectionEnd).trim();
        if (after) updateItem({ title: before });
        const [added] = addItems([after], item.id);
        if (added) focusText(added.id, true);
      } else if (event.key === "Backspace" && !text.value) {
        event.preventDefault();
        remove(item.id, true);
      } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        event.preventDefault();
        move(item.id, event.key === "ArrowUp" ? -1 : 1);
        focusText(item.id);
      } else if (event.key === "ArrowUp" && text.selectionStart === 0 && i > 0) {
        event.preventDefault();
        focusText(items[i - 1].id);
      } else if (event.key === "ArrowDown" && text.selectionEnd === text.value.length) {
        event.preventDefault();
        if (items[i + 1]) focusText(items[i + 1].id); else input.focus();
      } else if (event.key === "Escape") {
        text.blur();
      }
    });
    grip.addEventListener("pointerdown", (event) => startSort(event, row));
    row.addEventListener("pointermove", moveSort);
    row.addEventListener("pointerup", () => endSort());
    row.addEventListener("pointercancel", () => endSort(true));
    row.addEventListener("lostpointercapture", () => endSort());
    grip.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      move(item.id, event.key === "ArrowUp" ? -1 : 1);
      rowFor(item.id)?.querySelector(".subtask-grip")?.focus();
    });
    del.addEventListener("click", () => remove(item.id, true));

    row.append(grip, check, text, open, del);
    return row;
  }

  return function updateChecklist(task, fresh) {
    if (fresh) input.value = "";
    if (sorting) return;
    const items = isTask(task) ? itemsOf(task) : [];
    const signature = JSON.stringify([task.id, items]);
    if (signature === list.dataset.signature) return;
    list.dataset.signature = signature;
    const focused = list.contains(document.activeElement) ? document.activeElement.closest(".subtask") : null;
    const focusId = focused?.dataset.item;
    const focusClass = document.activeElement?.className;
    list.replaceChildren(...items.map((item, index) => buildRow(task, item, index, items.length)));
    for (const text of list.querySelectorAll(".subtask-text")) fit(text);
    if (focusId) rowFor(focusId)?.querySelector(`.${focusClass?.split(" ")[0]}`)?.focus({ preventScroll: true });
  };
}
