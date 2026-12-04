// Repeating tasks. Pure logic (no DOM), so it runs in node for tests.
//
// task.repeat = { every: "day" | "weekday" | "week" | "days", n }   (n only for "days")
// Completing a repeating task counts it (repeatCount), keeps it ticked for now and moves the
// due date to the next time it's needed. On that day it comes back unticked (reopenRepeat).
// Unticking it again before then undoes the completion (task.repeatUndo remembers the old due date).

export const REPEAT_OPTIONS = {
  "": "Doesn't repeat",
  day: "Every day",
  weekday: "Every weekday (Mon–Fri)",
  week: "Every week",
  days: "Every few days…",
};

export function normalizeRepeat(value) {
  if (!value || !Object.hasOwn(REPEAT_OPTIONS, value.every) || !value.every) return null;
  if (value.every !== "days") return { every: value.every };
  const n = Math.floor(Number(value.n));
  return { every: "days", n: Number.isFinite(n) ? Math.min(365, Math.max(1, n)) : 2 };
}

/** "YYYY-MM-DD" for a local Date. */
export function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Local Date at midnight for "YYYY-MM-DD". */
export function parseDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export const todayIso = (now = Date.now()) => isoDate(new Date(now));

export function addDays(iso, days) {
  const d = parseDate(iso);
  d.setDate(d.getDate() + days);
  return isoDate(d);
}

function step(rule, iso) {
  if (rule.every === "week") return addDays(iso, 7);
  if (rule.every === "days") return addDays(iso, rule.n || 2);
  let next = addDays(iso, 1);
  if (rule.every === "weekday") while ([0, 6].includes(parseDate(next).getDay())) next = addDays(next, 1);
  return next;
}

/** The next due date after `today`, counting on from the current due date (or today). */
export function nextDue(rule, due, today) {
  let next = step(rule, due || today);
  for (let i = 0; next <= today && i < 5000; i++) next = step(rule, next);
  return next;
}

/** Short text for the card, e.g. "Daily", "Weekdays", "Every 3 days". */
export function repeatLabel(rule) {
  if (!rule) return "";
  return { day: "Daily", weekday: "Weekdays", week: "Weekly", days: `Every ${rule.n} days` }[rule.every] || "";
}

/**
 * What to change after a repeating task was ticked or unticked by the user.
 * @returns {object|null} a patch for the task
 */
export function repeatTransition(task, wasDone, today) {
  if (!task.repeat) return null;
  if (!wasDone && task.completedAt) {
    return {
      due: nextDue(task.repeat, task.due, today),
      repeatUndo: { due: task.due ?? null },
      repeatCount: (task.repeatCount || 0) + 1,
    };
  }
  if (wasDone && !task.completedAt && task.repeatUndo) {
    return {
      due: task.repeatUndo.due ?? null,
      repeatUndo: null,
      repeatCount: Math.max(0, (task.repeatCount || 0) - 1),
    };
  }
  return null;
}

/** A finished repeating task whose next due day has come: untick it (the store unticks its subtasks). */
export function reopenRepeat(task, today) {
  if (!task.repeat || !task.completedAt || !task.due || task.due > today) return null;
  return { completedAt: null, repeatUndo: null };
}
