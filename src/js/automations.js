// Triggers and smart automations: "when this happens, do that".
//
// - Listens to the store's "trigger" events (task completed, subtask ticked, task added) and
//   checks time-based events every few seconds (task overdue, due today, timer finished).
// - Counters (kind "counter") count their own trigger; automations run a list of actions.
// - The Automations window (lightning button in the toolbar) lists, adds and edits the rules.
// - The counter's settings are drawn into the editor (section #f-counter).
//
// Rules only run on the computer where the thing happened. Changes that arrive by sync don't
// fire them, and time-based ones are marked in board.fired so they go off once on any device.

import { COLORS, isTask } from "./model.js";
import {
  EVENTS, ACTIONS, SHOW_OPTIONS, GOAL_PERIODS, NON_TASK_EVENTS,
  matches, normalizeAutomation, normalizeAction, normalizeCounter, counterStats, goalPeriodKey, fillTemplate,
} from "./triggers.js";
import { todayIso, addDays, parseDate } from "./repeat.js";
import { timerReading, changeTimer } from "./timer.js";

let app, store;
let depth = 0; // how deep we are in actions that set off more triggers
const MAX_DEPTH = 4;

const newId = () => crypto.randomUUID?.() ?? `a-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const nowIso = () => new Date().toISOString();
const parentOf = (id) => store.get(id)?.canvasId ?? null;
const titleOf = (t, fallback = "Untitled") => t?.title || fallback;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

function select(options, value, onChange, label) {
  const el = h("select", { "aria-label": label, onchange: () => onChange(el.value) });
  for (const [v, text] of options) el.add(new Option(text, v));
  el.value = value ?? "";
  if (el.value !== (value ?? "") && options.length) el.value = options[0][0];
  return el;
}

// ---------- Lists for the pickers ----------

function canvasOptions(anyLabel = "Anywhere") {
  const canvases = store.board.tasks.filter((t) => t.kind === "canvas");
  const path = (c) => {
    const names = [];
    for (let x = c, i = 0; x && i < 20; x = store.get(x.canvasId), i++) names.unshift(titleOf(x, "Untitled canvas"));
    return names.join(" › ");
  };
  return [["", anyLabel], ...canvases.map((c) => [c.id, path(c)]).sort((a, b) => a[1].localeCompare(b[1]))];
}
const colorOptions = (anyLabel) => [["", anyLabel], ["auto", "Automatic (urgency)"], ...COLORS.map((c) => [c.key, c.label])];
const counters = () => store.board.tasks.filter((t) => t.kind === "counter");
const timers = () => store.board.tasks.filter((t) => t.kind === "timer");
const DUE_OPTIONS = [["", "No due date"], ["0", "Today"], ["1", "Tomorrow"], ["2", "In 2 days"], ["7", "In a week"], ["14", "In 2 weeks"]];

// ---------- Running actions ----------

function dueFromOffset(offset) {
  return /^\d+$/.test(offset) ? addDays(todayIso(), Number(offset)) : null;
}

function notify(message) {
  app.toast(message, { ms: 7000 });
  try {
    if (window.Notification?.permission === "granted" && document.hidden) new Notification("Canvas Planner", { body: message });
  } catch {}
}

function runAction(action, ev) {
  const subject = ev.subject && store.get(ev.subject.id) || ev.subject;
  const canvasName = titleOf(store.get(subject?.canvasId), "");
  switch (action.type) {
    case "count":
      if (store.get(action.counterId)?.kind === "counter") store.addTally(action.counterId, action.n || 1);
      break;
    case "notify":
      notify(fillTemplate(action.message || defaultMessage(ev.event), subject, canvasName));
      break;
    case "create-task": {
      const canvasId = action.canvasId && store.get(action.canvasId)?.kind === "canvas" ? action.canvasId : subject?.canvasId ?? null;
      const near = subject && (subject.canvasId ?? null) === canvasId ? { x: subject.x + 260, y: subject.y + 40 } : { x: 0, y: 0 };
      app.createTask({
        title: fillTemplate(action.title || "Follow up: {title}", subject, canvasName),
        due: dueFromOffset(action.due), color: action.color && action.color !== "auto" ? action.color : null,
        canvasId, ...near,
      });
      break;
    }
    case "change-task": {
      if (subject?.kind !== "task" || !store.get(subject.id)) break;
      const patch = {};
      if (action.color) patch.color = action.color === "auto" ? null : action.color;
      if (action.due === "clear") patch.due = null;
      else if (action.due) patch.due = dueFromOffset(action.due);
      if (Object.keys(patch).length) store.update(subject.id, patch, { quiet: true });
      if (action.canvasId && action.canvasId !== subject.canvasId && store.get(action.canvasId)?.kind === "canvas") {
        app.moveToCanvas(subject.id, action.canvasId);
      }
      break;
    }
    case "complete": {
      const t = store.get(subject?.id);
      if (!isTask(t) || t.completedAt) break;
      store.setDone(t.id, true);
      break;
    }
    case "timer": {
      const t = store.get(action.timerId);
      if (t?.kind !== "timer") break;
      const running = timerReading(t.timer).running;
      if (action.op === "reset") store.update(t.id, { timer: changeTimer(t.timer, "reset") }, { quiet: true });
      else if (!running) store.update(t.id, { timer: changeTimer(t.timer, "toggle") }, { quiet: true });
      break;
    }
  }
}

function defaultMessage(event) {
  return {
    "task-completed": "Done: {title}",
    "repeat-completed": "Done again: {title}",
    "subtask-completed": "Subtask ticked in {title}",
    "task-overdue": "Overdue: {title}",
    "due-today": "Due today: {title}",
    "task-created": "Added: {title}",
    "timer-finished": "Timer finished: {title}",
    "counter-goal": "Goal reached: {title}",
  }[event] || "{title}";
}

/** Something happened: count it on matching counters and run matching automations. */
function dispatch(ev) {
  if (depth >= MAX_DEPTH) return;
  depth++;
  try {
    for (const rule of [...store.board.automations]) {
      if (!rule.enabled || !matches(rule.when, ev, parentOf)) continue;
      for (const action of rule.then) {
        try { runAction(action, ev); } catch (e) { console.warn("Automation action failed:", e); }
      }
    }
    // Counters last, so a "goal reached" message isn't covered by a rule's notification.
    for (const c of counters()) {
      if (c.counter.when && matches(c.counter.when, ev, parentOf)) store.addTally(c.id, 1);
    }
  } finally {
    depth--;
    if (depth === 0) app.render();
  }
}

/** Does any counter or rule listen for this event? (Avoids writing fired keys nobody needs.) */
function listened(event) {
  const wants = (w) => w && (w.event === event || (event === "task-completed" && w.event === "repeat-completed"));
  return counters().some((c) => wants(c.counter.when)) || store.board.automations.some((a) => a.enabled && wants(a.when));
}

function checkGoal(counterId) {
  const c = store.get(counterId);
  if (c?.kind !== "counter" || !c.counter.goal) return;
  const stats = counterStats(c.counter, store.tallyFor(c.id));
  if (stats.goalValue < c.counter.goal) return;
  if (!store.markFired(`goal:${c.id}:${goalPeriodKey(c.counter)}`)) return;
  app.toast(`🎉 Goal reached: ${titleOf(c, "Counter")} (${stats.goalValue.toLocaleString()} ${({ day: "today", week: "this week", total: "in total" })[c.counter.goalPeriod]})`, { ms: 6000 });
  dispatch({ event: "counter-goal", subject: c });
}

/** Time-based events: overdue, due today, timer finished. */
function scan() {
  const now = Date.now(), today = todayIso(now);
  const want = { overdue: listened("task-overdue"), dueToday: listened("due-today"), timer: listened("timer-finished") };
  if (!want.overdue && !want.dueToday && !want.timer) return;
  for (const t of [...store.board.tasks]) {
    if (isTask(t) && !t.completedAt && t.due) {
      if (want.overdue && t.due < today && store.markFired(`overdue:${t.id}:${t.due}`)) {
        dispatch({ event: "task-overdue", subject: t, at: parseDate(addDays(t.due, 1)).toISOString() });
      }
      if (want.dueToday && t.due === today && store.markFired(`due-today:${t.id}:${t.due}`)) {
        dispatch({ event: "due-today", subject: t, at: parseDate(today).toISOString() });
      }
    }
    if (want.timer && t.kind === "timer" && t.timer.startedAt && t.timer.mode !== "elapsed") {
      const reading = timerReading(t.timer, now);
      if (reading.finished && store.markFired(`timer:${t.id}:${t.timer.startedAt}`)) {
        const at = new Date(t.timer.startedAt + t.timer.limit * 1000 - t.timer.elapsedMs).toISOString();
        dispatch({ event: "timer-finished", subject: t, at });
      }
    }
  }
}

// ---------- Trigger fields (shared by counters and automations) ----------

function whenFields(when, onChange, { manualOption = false } = {}) {
  const box = h("div", { class: "trigger-fields" });
  let current = when; // successive edits build on each other
  const change = (patch) => { current = { ...current, ...patch }; onChange(current, false); };
  const events = [...(manualOption ? [["", "Only when I press +1"]] : []), ...Object.entries(EVENTS)];
  box.append(h("label", { class: "field" }, h("span", { text: "Event" }),
    select(events, when?.event ?? "", (event) => { current = event ? { ...current, event, since: nowIso() } : null; onChange(current, true); }, "Event")));
  if (!when) return box;
  const filters = h("div", { class: "trigger-filters" });
  filters.append(
    h("label", { class: "field" }, h("span", { text: "On canvas" }),
      select(canvasOptions(), when.canvasId, (canvasId) => change({ canvasId: canvasId || undefined }), "On canvas")),
  );
  if (!NON_TASK_EVENTS.has(when.event)) {
    filters.append(h("label", { class: "field" }, h("span", { text: "Colour" }),
      select(colorOptions("Any colour"), when.color, (color) => change({ color: color || undefined }), "Colour")));
  }
  const text = h("input", { type: "text", value: when.text || "", placeholder: "Any title", "aria-label": "Title contains",
    onchange: () => change({ text: text.value.trim() || undefined }) });
  filters.append(h("label", { class: "field" }, h("span", { text: "Title contains" }), text));
  box.append(filters);
  return box;
}

// ---------- Actions editor ----------

function actionFields(action, onChange) {
  let current = action;
  const set = (patch, rebuild = false) => { current = { ...current, ...patch }; onChange(current, rebuild); };
  const row = h("div", { class: "action-fields" });
  const field = (label, control) => h("label", { class: "field" }, h("span", { text: label }), control);
  const input = (value, placeholder, key, label) => {
    const el = h("input", { type: "text", value: value || "", placeholder, "aria-label": label, onchange: () => set({ [key]: el.value }) });
    return el;
  };
  switch (action.type) {
    case "count": {
      const list = counters();
      if (!list.length) row.append(h("p", { class: "field-tip", text: "Add a Counter to a canvas first (right-click the canvas → Counter)." }));
      else row.append(field("Counter", select(list.map((c) => [c.id, titleOf(c, "Counter")]), action.counterId, (counterId) => set({ counterId }), "Counter")));
      const n = h("input", { type: "number", step: "1", value: String(action.n || 1), "aria-label": "Amount",
        onchange: () => set({ n: Math.round(n.valueAsNumber) || 1 }) });
      row.append(field("Add", n));
      if (list.length && !list.some((c) => c.id === action.counterId)) queueMicrotask(() => set({ counterId: list[0].id }));
      break;
    }
    case "notify":
      row.append(field("Message", input(action.message, defaultMessage(""), "message", "Message")));
      break;
    case "create-task":
      row.append(
        field("Title", input(action.title, "Follow up: {title}", "title", "New task title")),
        field("On canvas", select(canvasOptions("Same canvas as the task"), action.canvasId, (canvasId) => set({ canvasId }), "On canvas")),
        field("Due", select(DUE_OPTIONS, action.due, (due) => set({ due }), "Due")),
        field("Colour", select(colorOptions("Automatic"), action.color, (color) => set({ color }), "Colour")),
      );
      break;
    case "change-task":
      row.append(
        field("Colour", select(colorOptions("Keep colour"), action.color, (color) => set({ color }), "Colour")),
        field("Move to", select(canvasOptions("Keep where it is"), action.canvasId, (canvasId) => set({ canvasId }), "Move to")),
        field("Due date", select([["", "Keep due date"], ["clear", "Clear it"], ...DUE_OPTIONS.slice(1)], action.due, (due) => set({ due }), "Due date")),
      );
      break;
    case "timer": {
      const list = timers();
      if (!list.length) row.append(h("p", { class: "field-tip", text: "Add a Timer to a canvas first." }));
      else row.append(field("Timer", select(list.map((t) => [t.id, titleOf(t, "Timer")]), action.timerId, (timerId) => set({ timerId }), "Timer")));
      row.append(field("Do", select([["start", "Start it"], ["reset", "Reset it"]], action.op, (op) => set({ op }), "Timer action")));
      if (list.length && !list.some((t) => t.id === action.timerId)) queueMicrotask(() => set({ timerId: list[0].id }));
      break;
    }
  }
  return row;
}

// ---------- Automations window ----------

const TEMPLATES = [
  {
    label: "Count finished tasks",
    make: () => {
      const counter = counters()[0];
      return { name: "Count finished tasks", when: { event: "task-completed" }, then: [counter ? { type: "count", counterId: counter.id, n: 1 } : { type: "notify", message: "Done: {title}" }] };
    },
  },
  { label: "Cheer repeating tasks", make: () => ({ name: "Cheer repeating tasks", when: { event: "repeat-completed" }, then: [{ type: "notify", message: "Nice, “{title}” is done again 🎉" }] }) },
  { label: "Overdue turns red", make: () => ({ name: "Overdue turns red", when: { event: "task-overdue" }, then: [{ type: "change-task", color: "red" }, { type: "notify", message: "Overdue: {title}" }] }) },
  { label: "Follow-up task", make: () => ({ name: "Follow-up task", when: { event: "task-completed", text: "follow up" }, then: [{ type: "create-task", title: "Check on: {title}", due: "7" }] }) },
];

function describe(rule) {
  const action = rule.then[0] ? ACTIONS[rule.then[0].type].toLowerCase() : "do nothing yet";
  return `${EVENTS[rule.when.event]} → ${action}${rule.then.length > 1 ? ` and ${rule.then.length - 1} more` : ""}`;
}

function openAutomations(focusId) {
  const root = h("div", { class: "automations" });
  app.openModal("Automations", root);
  root.closest(".modal")?.classList.add("automations-window");

  const save = (id, patch) => store.updateAutomation(id, patch);

  function ruleCard(rule) {
    const card = h("article", { class: `rule${rule.enabled ? "" : " off"}`, "data-rule": rule.id });
    const name = h("input", { type: "text", class: "rule-name", value: rule.name, placeholder: describe(rule), "aria-label": "Rule name",
      onchange: () => save(rule.id, { name: name.value.trim() }) });
    const enabled = h("input", { type: "checkbox", checked: rule.enabled, "aria-label": "Rule on", title: "On / off",
      onchange: () => { save(rule.id, { enabled: enabled.checked }); card.classList.toggle("off", !enabled.checked); } });
    const remove = h("button", { class: "ghost small rule-delete", type: "button", text: "Delete", onclick: () => {
      const snap = store.removeAutomation(rule.id);
      draw();
      if (snap) app.toast(`Deleted “${rule.name || describe(rule)}”`, { action: "Undo", onAction: () => { store.restoreAutomation(snap); draw(); } });
    } });
    card.append(h("header", { class: "rule-head" }, enabled, name, remove));

    card.append(h("div", { class: "rule-when" }, h("h4", { text: "When this happens" }),
      whenFields(rule.when, (when, rebuild) => { save(rule.id, { when }); if (rebuild) draw(rule.id); })));

    const then = h("div", { class: "rule-then" }, h("h4", { text: "Do this" }));
    rule.then.forEach((action, i) => {
      const replace = (next, rebuild) => {
        const list = [...rule.then];
        list[i] = normalizeAction(next);
        save(rule.id, { then: list });
        if (rebuild) draw();
      };
      const type = select(Object.entries(ACTIONS), action.type, (t) => replace({ type: t }, true), "Action");
      const del = h("button", { class: "ghost small action-delete", type: "button", title: "Remove this action", "aria-label": "Remove this action", text: "×",
        onclick: () => { save(rule.id, { then: rule.then.filter((_, j) => j !== i) }); draw(); } });
      then.append(h("div", { class: "rule-action" }, h("div", { class: "action-type" }, type, del), actionFields(action, replace)));
    });
    then.append(h("button", { class: "ghost small", type: "button", text: "+ Add another action",
      onclick: () => { save(rule.id, { then: [...rule.then, normalizeAction({ type: "notify" })] }); draw(); } }));
    card.append(then);
    return card;
  }

  function addRule(partial) {
    const at = nowIso();
    const rule = normalizeAutomation({ id: newId(), enabled: true, createdAt: at, updatedAt: at, ...partial, when: { ...partial.when, since: at } }, at);
    store.addAutomation(rule);
    draw(rule.id);
  }

  function draw(scrollTo) {
    root.textContent = "";
    root.append(h("p", { class: "automations-intro", text: "Rules run when something happens on this computer: a task is completed, becomes overdue, and so on. Use {title} in text to insert the task's title. Rules sync to your other computers." }));
    const quick = h("div", { class: "automation-templates" }, h("span", { text: "Quick start:" }));
    for (const tpl of TEMPLATES) quick.append(h("button", { class: "ghost small", type: "button", text: tpl.label, onclick: () => addRule(tpl.make()) }));
    root.append(quick);
    const list = h("div", { class: "rule-list" });
    for (const rule of store.board.automations) list.append(ruleCard(rule));
    if (!store.board.automations.length) list.append(h("p", { class: "rule-empty", text: "No rules yet. Start with a quick-start rule above, or make your own." }));
    root.append(list);
    root.append(h("button", { class: "primary", type: "button", text: "+ New rule", onclick: () => addRule({ when: { event: "task-completed" }, then: [{ type: "notify" }] }) }));
    if (scrollTo) root.querySelector(`[data-rule="${scrollTo}"]`)?.scrollIntoView({ block: "nearest" });
  }
  draw(focusId);
}

// ---------- Counter settings in the editor ----------

function counterPanel(task, fresh) {
  const section = document.getElementById("f-counter");
  if (!section) return;
  if (task.kind !== "counter") { section.textContent = ""; delete section.dataset.sig; return; }
  const sig = `${task.id}|${JSON.stringify(task.counter)}|${counters().length}|${store.board.tasks.filter((t) => t.kind === "canvas").length}`;
  if (!fresh && (section.dataset.sig === sig || section.contains(document.activeElement))) return;
  section.dataset.sig = sig;
  const c = task.counter;
  const set = (patch, rebuild) => {
    const latest = store.get(task.id);
    if (!latest) return;
    store.update(task.id, { counter: normalizeCounter({ ...latest.counter, ...patch }, task.createdAt) }, { quiet: true });
    app.render();
    if (rebuild) counterPanel(store.get(task.id), true);
  };
  section.textContent = "";
  section.append(h("h3", { text: "Counts when" }));
  section.append(whenFields(c.when, (when, rebuild) => set({ when }, rebuild), { manualOption: true }));
  section.append(h("h3", { text: "Display" }));
  section.append(h("label", { class: "field" }, h("span", { text: "Big number shows" }),
    select(Object.entries(SHOW_OPTIONS), c.show, (show) => set({ show }), "Big number shows")));
  const goal = h("input", { type: "number", min: "0", step: "1", value: c.goal ? String(c.goal) : "", placeholder: "No goal", "aria-label": "Goal",
    onchange: () => set({ goal: goal.valueAsNumber || null }, true) });
  section.append(h("div", { class: "row counter-goal-fields" },
    h("label", { class: "field" }, h("span", { text: "Goal" }), goal),
    h("label", { class: "field" }, h("span", { text: "Per" }), select(Object.entries(GOAL_PERIODS), c.goalPeriod, (goalPeriod) => set({ goalPeriod }), "Goal period"))));
  const stats = counterStats(c, store.tallyFor(task.id));
  section.append(h("div", { class: "row counter-actions" },
    h("button", { class: "ghost small", type: "button", text: "+1", onclick: () => { store.addTally(task.id, 1); app.render(); } }),
    h("button", { class: "ghost small", type: "button", text: "Reset total", disabled: !stats.total, onclick: () => {
      const before = c.resetAt;
      set({ resetAt: nowIso() });
      app.toast("Running total reset. Today, this week and the streak are kept.", { action: "Undo", onAction: () => {
        const now = store.get(task.id);
        if (now) { store.update(task.id, { counter: { ...now.counter, resetAt: before } }, { quiet: true }); app.render(); }
      } });
    } }),
    h("button", { class: "ghost small", type: "button", text: "Automations…", onclick: () => openAutomations() }),
  ));
  section.append(h("p", { class: "field-tip", text: "Counting starts now. Automations can add to this counter too." }));
}

// ---------- Setup ----------

export function init(a) {
  app = a;
  store = app.store;
  store.events.addEventListener("trigger", (e) => dispatch(e.detail));
  store.events.addEventListener("tally", (e) => { if (depth < MAX_DEPTH) checkGoal(e.detail.counterId); });
  app.addPanelHook(counterPanel);

  const button = h("button", { id: "btn-automations", class: "extras-tool icon-tool", type: "button", title: "Automations", "aria-label": "Automations", onclick: () => openAutomations() });
  button.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M9.2 1.5 3.5 9h4l-.8 5.5L12.5 7h-4z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
  const search = document.getElementById("btn-extras-search");
  if (search?.parentNode === app.toolbarSlot) search.after(button);
  else app.toolbarSlot.append(button);

  app.openAutomations = openAutomations;
  scan();
  setInterval(scan, 5000);
}
