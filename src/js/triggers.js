// Triggers, automations and counters: the data shapes and the pure logic (no DOM).
//
// A trigger ("when") is { event, canvasId?, color?, text?, since }:
//   event     one of EVENTS
//   canvasId  only on this canvas or inside it (null/undefined = anywhere, "home" = the home canvas)
//   color     only cards with this colour key ("auto" = no colour chosen)
//   text      only when the title contains this (case-insensitive)
//   since     ISO time the trigger was set up: time-based events (overdue, due today, timer
//             finished) that happened before this don't fire, so a new rule doesn't go off for old tasks.
//
// An automation is { id, name, enabled, when, then: [action], createdAt, updatedAt }.
// A counter is a canvas element (kind "counter") with element.counter = normalizeCounter(...).
// Counts are stored as board.tally entries {c: counterId, at: isoTime, n}, merged as a union by sync.

export const EVENTS = {
  "task-completed": "A task is completed",
  "repeat-completed": "A repeating task is completed",
  "subtask-completed": "A subtask is ticked",
  "task-overdue": "A task becomes overdue",
  "due-today": "A task is due today",
  "task-created": "A task is added",
  "timer-finished": "A timer finishes",
  "counter-goal": "A counter reaches its goal",
};

/** Events whose subject isn't a task card (filters on colour don't apply). */
export const NON_TASK_EVENTS = new Set(["timer-finished", "counter-goal"]);

export const ACTIONS = {
  count: "Add to a counter",
  notify: "Show a notification",
  "create-task": "Create a task",
  "change-task": "Change the task",
  complete: "Mark the task complete",
  timer: "Start or reset a timer",
};

export const SHOW_OPTIONS = { today: "Today", week: "This week", total: "Running total", streak: "Streak (days in a row)" };
export const GOAL_PERIODS = { day: "a day", week: "a week", total: "in total" };

const str = (v, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const iso = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null);

export function normalizeWhen(value, fallbackSince = new Date().toISOString()) {
  if (!value || !Object.hasOwn(EVENTS, value.event)) return null;
  const out = { event: value.event, since: iso(value.since) || fallbackSince };
  if (typeof value.canvasId === "string" && value.canvasId) out.canvasId = value.canvasId;
  if (typeof value.color === "string" && value.color) out.color = value.color;
  const text = str(value.text).trim();
  if (text) out.text = text;
  return out;
}

export function normalizeAction(a) {
  if (!a || !Object.hasOwn(ACTIONS, a.type)) return null;
  const n = Math.round(Number(a.n));
  switch (a.type) {
    case "count": return { type: "count", counterId: str(a.counterId), n: Number.isFinite(n) && n !== 0 ? Math.max(-1000, Math.min(1000, n)) : 1 };
    case "notify": return { type: "notify", message: str(a.message, 300) };
    case "create-task": return { type: "create-task", title: str(a.title), canvasId: str(a.canvasId), due: str(a.due, 10), color: str(a.color, 20) };
    case "change-task": return { type: "change-task", color: str(a.color, 20), canvasId: str(a.canvasId), due: str(a.due, 10) };
    case "complete": return { type: "complete" };
    case "timer": return { type: "timer", timerId: str(a.timerId), op: a.op === "reset" ? "reset" : "start" };
  }
  return null;
}

export function normalizeAutomation(a, now = new Date().toISOString()) {
  if (!a || typeof a.id !== "string") return null;
  const createdAt = iso(a.createdAt) || now;
  return {
    ...a,
    name: str(a.name, 120),
    enabled: a.enabled !== false,
    when: normalizeWhen(a.when, createdAt) || { event: "task-completed", since: createdAt },
    then: (Array.isArray(a.then) ? a.then : []).map(normalizeAction).filter(Boolean).slice(0, 10),
    createdAt,
    updatedAt: iso(a.updatedAt) || createdAt,
  };
}

export function normalizeCounter(c, since = new Date().toISOString()) {
  const goal = Math.floor(Number(c?.goal));
  return {
    when: c?.when === null ? null : normalizeWhen(c?.when ?? { event: "task-completed" }, since),
    show: Object.hasOwn(SHOW_OPTIONS, c?.show) ? c.show : "today",
    goal: Number.isFinite(goal) && goal > 0 ? Math.min(1_000_000, goal) : null,
    goalPeriod: Object.hasOwn(GOAL_PERIODS, c?.goalPeriod) ? c.goalPeriod : "day",
    resetAt: iso(c?.resetAt),
  };
}

export function normalizeTally(tally, counterIds) {
  const out = {};
  if (!tally || typeof tally !== "object" || Array.isArray(tally)) return out;
  for (const [id, e] of Object.entries(tally)) {
    const n = Number(e?.n);
    if (!counterIds.has(e?.c) || !iso(e?.at) || !Number.isFinite(n)) continue;
    out[id] = { c: e.c, at: e.at, n };
  }
  return out;
}

const FIRED_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export function normalizeFired(fired, now = Date.now()) {
  const out = {};
  if (!fired || typeof fired !== "object" || Array.isArray(fired)) return out;
  for (const [key, e] of Object.entries(fired)) {
    const at = iso(e?.at);
    if (at && now - Date.parse(at) < FIRED_TTL_MS) out[key] = { at };
  }
  return out;
}

// ---------- Matching ----------

/** Is `canvasId` the canvas `target`, or inside it? `parentOf(id)` gives a canvas's parent id. */
export function onCanvas(canvasId, target, parentOf) {
  if (!target) return true;
  if (target === "home") return !canvasId;
  for (let id = canvasId ?? null, i = 0; id && i < 100; id = parentOf(id), i++) if (id === target) return true;
  return false;
}

/**
 * Does an event match a trigger?
 * @param {object} when       a normalized trigger
 * @param {object} ev         { event, subject, at?, repeating? } (subject = the card it's about)
 * @param {(id: string) => string|null} parentOf
 */
export function matches(when, ev, parentOf) {
  if (!when) return false;
  const event = ev.event === "task-completed" && ev.repeating && when.event === "repeat-completed" ? "repeat-completed" : ev.event;
  if (event !== when.event) return false;
  if (ev.at && when.since && Date.parse(ev.at) < Date.parse(when.since)) return false;
  const s = ev.subject;
  if (!s) return false;
  if (!onCanvas(s.canvasId ?? null, when.canvasId, parentOf)) return false;
  if (when.color && !NON_TASK_EVENTS.has(event) && (s.color || "auto") !== when.color) return false;
  if (when.text && !String(s.title || "").toLowerCase().includes(when.text.toLowerCase())) return false;
  return true;
}

/** Fill {title} and {canvas} in an action's text. */
export function fillTemplate(text, subject, canvasName = "") {
  return String(text || "")
    .replaceAll("{title}", subject?.title || "Untitled")
    .replaceAll("{canvas}", canvasName);
}

// ---------- Counter numbers ----------

function localDay(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
function addLocalDays(dayMs, n) {
  const d = new Date(dayMs);
  d.setDate(d.getDate() + n);
  return d.getTime();
}
/** Monday 00:00 of the week containing `ms`. */
function weekStart(ms) {
  const day = localDay(ms);
  return addLocalDays(day, -((new Date(day).getDay() + 6) % 7));
}

/**
 * The numbers a counter shows.
 * @param {object} counter   normalizeCounter(...)
 * @param {Array<{at: string, n: number}>} entries   this counter's tally entries
 */
export function counterStats(counter, entries, now = Date.now()) {
  const today = localDay(now), week = weekStart(now);
  const resetAt = counter.resetAt ? Date.parse(counter.resetAt) : -Infinity;
  const perDay = new Map();
  let total = 0, todayN = 0, weekN = 0;
  for (const e of entries) {
    const t = Date.parse(e.at);
    if (t >= resetAt) total += e.n;
    const day = localDay(t);
    if (day === today) todayN += e.n;
    if (day >= week && day <= today) weekN += e.n;
    perDay.set(day, (perDay.get(day) || 0) + e.n);
  }
  // Streak: days in a row with a count, ending today (or yesterday, if today hasn't had one yet).
  let streak = 0;
  let day = (perDay.get(today) || 0) > 0 ? today : addLocalDays(today, -1);
  while ((perDay.get(day) || 0) > 0 && streak < 10000) { streak++; day = addLocalDays(day, -1); }
  const goalValue = counter.goalPeriod === "week" ? weekN : counter.goalPeriod === "total" ? total : todayN;
  return {
    total, today: todayN, week: weekN, streak,
    goal: counter.goal, goalValue,
    progress: counter.goal ? Math.max(0, Math.min(1, goalValue / counter.goal)) : null,
  };
}

/** Key for "this counter met its goal in this period", so the goal event fires once per period. */
export function goalPeriodKey(counter, now = Date.now()) {
  if (counter.goalPeriod === "total") return `total:${counter.resetAt || ""}`;
  const start = counter.goalPeriod === "week" ? weekStart(now) : localDay(now);
  return `${counter.goalPeriod}:${new Date(start).toDateString()}`;
}
