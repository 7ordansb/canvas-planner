// Run with: node tests/triggers.test.mjs
import assert from "node:assert/strict";
import { nextDue, repeatTransition, reopenRepeat, normalizeRepeat, addDays } from "../src/js/repeat.js";
import { matches, counterStats, normalizeCounter, normalizeAutomation, onCanvas, fillTemplate, goalPeriodKey } from "../src/js/triggers.js";
import { mergeBoards } from "../src/js/sync-merge.js";

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n${e.stack}`); }
}

// 2026-12-04 is a Friday.
test("daily repeat moves to tomorrow", () => {
  assert.equal(nextDue({ every: "day" }, "2026-12-04", "2026-12-04"), "2026-12-05");
});
test("overdue daily repeat skips to the first day after today", () => {
  assert.equal(nextDue({ every: "day" }, "2026-11-28", "2026-12-04"), "2026-12-05");
});
test("weekday repeat skips the weekend", () => {
  assert.equal(nextDue({ every: "weekday" }, "2026-12-04", "2026-12-04"), "2026-12-07");
});
test("weekly repeat keeps the weekday, even when done early", () => {
  assert.equal(nextDue({ every: "week" }, "2026-12-09", "2026-12-04"), "2026-12-16");
});
test("every N days", () => {
  assert.equal(nextDue({ every: "days", n: 3 }, null, "2026-12-04"), "2026-12-07");
});
test("normalizeRepeat rejects junk and clamps n", () => {
  assert.equal(normalizeRepeat(null), null);
  assert.equal(normalizeRepeat({ every: "" }), null);
  assert.equal(normalizeRepeat({ every: "hourly" }), null);
  assert.deepEqual(normalizeRepeat({ every: "days", n: 9999 }), { every: "days", n: 365 });
});
test("completing a repeating task counts it and advances the due date; unticking undoes", () => {
  const t = { repeat: { every: "day" }, due: "2026-12-04", completedAt: "2026-12-04T09:00:00Z", repeatCount: 2 };
  const patch = repeatTransition(t, false, "2026-12-04");
  assert.deepEqual(patch, { due: "2026-12-05", repeatUndo: { due: "2026-12-04" }, repeatCount: 3 });
  Object.assign(t, patch, { completedAt: null });
  assert.deepEqual(repeatTransition(t, true, "2026-12-04"), { due: "2026-12-04", repeatUndo: null, repeatCount: 2 });
});
test("a repeating task comes back unticked on its next due day", () => {
  const t = { repeat: { every: "day" }, due: "2026-12-05", completedAt: "2026-12-04T09:00:00Z" };
  assert.equal(reopenRepeat(t, "2026-12-04"), null);
  assert.deepEqual(reopenRepeat(t, "2026-12-05"), { completedAt: null, repeatUndo: null });
});
test("addDays crosses months", () => assert.equal(addDays("2026-12-31", 1), "2027-01-01"));

const parents = { sub: "proj", proj: null };
const parentOf = (id) => parents[id] ?? null;
test("trigger filters: event, canvas (incl. sub-canvases), colour, title", () => {
  const subject = { id: "t", title: "Write Report", canvasId: "sub", color: "blue" };
  const ev = { event: "task-completed", subject };
  assert.ok(matches({ event: "task-completed" }, ev, parentOf));
  assert.ok(matches({ event: "task-completed", canvasId: "proj" }, ev, parentOf));
  assert.ok(!matches({ event: "task-completed", canvasId: "other" }, ev, parentOf));
  assert.ok(matches({ event: "task-completed", color: "blue", text: "report" }, ev, parentOf));
  assert.ok(!matches({ event: "task-completed", color: "red" }, ev, parentOf));
  assert.ok(!matches({ event: "task-completed", color: "auto" }, ev, parentOf));
  assert.ok(!matches({ event: "task-overdue" }, ev, parentOf));
});
test("repeat-completed only matches repeating completions; task-completed matches both", () => {
  const subject = { id: "t", title: "x" };
  assert.ok(!matches({ event: "repeat-completed" }, { event: "task-completed", subject }, parentOf));
  assert.ok(matches({ event: "repeat-completed" }, { event: "task-completed", subject, repeating: true }, parentOf));
  assert.ok(matches({ event: "task-completed" }, { event: "task-completed", subject, repeating: true }, parentOf));
});
test("time-based events before the rule existed don't fire", () => {
  const when = { event: "task-overdue", since: "2026-12-04T10:00:00Z" };
  const subject = { id: "t" };
  assert.ok(!matches(when, { event: "task-overdue", subject, at: "2026-12-04T00:00:00Z" }, parentOf));
  assert.ok(matches(when, { event: "task-overdue", subject, at: "2026-12-05T00:00:00Z" }, parentOf));
});
test("onCanvas: home means top level", () => {
  assert.ok(onCanvas(null, "home", parentOf));
  assert.ok(!onCanvas("sub", "home", parentOf));
});
test("fillTemplate", () => assert.equal(fillTemplate("Done: {title} in {canvas}", { title: "A" }, "Work"), "Done: A in Work"));

test("counter stats: total since reset, today, week, streak, goal", () => {
  const now = new Date(2026, 11, 4, 15).getTime(); // Fri 4 Dec 2026, 15:00 local
  const day = (d, h = 10) => new Date(2026, 11, d, h).toISOString();
  const entries = [
    { at: day(30 - 30 + 1), n: 1 }, // Tue 1 Dec
    { at: day(2), n: 2 }, { at: day(3), n: 1 }, { at: day(4), n: 1 }, { at: day(4, 12), n: 1 },
    { at: new Date(2026, 10, 29, 10).toISOString(), n: 5 }, // Sun 29 Nov: previous week
  ];
  const counter = normalizeCounter({ goal: 3, goalPeriod: "day", resetAt: day(2, 0) });
  const s = counterStats(counter, entries, now);
  assert.equal(s.total, 5); // 2 + 1 + 1 + 1 since the reset on the 2nd
  assert.equal(s.today, 2);
  assert.equal(s.week, 6); // Mon 30 Nov to Fri 4 Dec
  assert.equal(s.streak, 4); // 1st to 4th
  assert.equal(s.goalValue, 2);
  assert.equal(s.progress, 2 / 3);
});
test("streak still counts yesterday's run when today has nothing yet", () => {
  const now = new Date(2026, 11, 4, 8).getTime();
  const s = counterStats(normalizeCounter({}), [{ at: new Date(2026, 11, 3, 10).toISOString(), n: 1 }], now);
  assert.equal(s.streak, 1);
});
test("goal period key changes per day / week", () => {
  const c = normalizeCounter({ goal: 1, goalPeriod: "week" });
  assert.equal(goalPeriodKey(c, new Date(2026, 11, 1).getTime()), goalPeriodKey(c, new Date(2026, 11, 6).getTime()));
  assert.notEqual(goalPeriodKey(c, new Date(2026, 11, 6).getTime()), goalPeriodKey(c, new Date(2026, 11, 7).getTime()));
});
test("normalizeCounter: manual-only counter keeps when = null; default counts completed tasks", () => {
  assert.equal(normalizeCounter({ when: null }).when, null);
  assert.equal(normalizeCounter({}).when.event, "task-completed");
});
test("normalizeAutomation drops unknown actions", () => {
  const a = normalizeAutomation({ id: "r", when: { event: "task-completed" }, then: [{ type: "explode" }, { type: "notify", message: "hi" }] });
  assert.deepEqual(a.then, [{ type: "notify", message: "hi" }]);
  assert.equal(a.enabled, true);
});

test("sync: counter entries from two devices add up; automations merge by updatedAt; deletes win", () => {
  const base = { version: 1, tasks: [], links: [], deleted: {} };
  const r1 = { id: "r1", updatedAt: "2026-12-04T10:00:00Z", name: "old" };
  const local = { ...base, automations: [{ ...r1, name: "new", updatedAt: "2026-12-04T11:00:00Z" }, { id: "r2", updatedAt: "2026-12-04T09:00:00Z" }],
    tally: { a: { c: "c1", at: "2026-12-04T10:00:00Z", n: 1 } }, fired: { k1: { at: "2026-12-04T10:00:00Z" } } };
  const remote = { ...base, automations: [r1], deleted: { r2: "2026-12-04T10:00:00Z" },
    tally: { b: { c: "c1", at: "2026-12-04T10:05:00Z", n: 1 } }, fired: { k2: { at: "2026-12-04T10:00:00Z" } } };
  const m = mergeBoards(local, remote, { now: Date.parse("2026-12-04T12:00:00Z") });
  assert.deepEqual(m.automations.map((a) => a.name ?? a.id), ["new"]);
  assert.deepEqual(Object.keys(m.tally).sort(), ["a", "b"]);
  assert.deepEqual(Object.keys(m.fired).sort(), ["k1", "k2"]);
  // Idempotent
  assert.deepEqual(mergeBoards(m, remote, { now: Date.parse("2026-12-04T12:00:00Z") }), m);
});
test("sync: boards from older versions without these fields still merge", () => {
  const m = mergeBoards({ version: 1, tasks: [], links: [], deleted: {} }, null);
  assert.equal(m.automations, undefined);
  assert.equal(m.tally, undefined);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
