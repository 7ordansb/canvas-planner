// Holds the board (all tasks) and saves it to disk.
// Inside the desktop app it saves via Rust to a file in the app's data folder.
// Opened in a plain browser (for development) it falls back to localStorage.

import { KINDS, COLOR_BY_KEY, LINK_TYPES, COVER_IMAGE_TYPES, normalizeChecklist, webLink, isTask } from "./model.js";
import { isSafeAttachmentId } from "./sync-merge.js";
import { normalizeTimer } from "./timer.js";
import { normalizeRepeat, repeatTransition, reopenRepeat, todayIso } from "./repeat.js";
import { normalizeCounter, normalizeAutomation, normalizeTally, normalizeFired } from "./triggers.js";

const invoke = window.__TAURI__?.core?.invoke;

// tasks: every element on every canvas (tasks, images, files, sub-canvases).
//        `canvasId` says which canvas it sits on (null = the home canvas).
// links: connections between two elements on the same canvas.
// deleted: tombstones {id: deletedAt} for tasks AND links, so sync can propagate deletes.
// automations: smart rules ("when this happens, do that"). tally: counter entries.
// fired: time-based triggers that already went off (so they fire once, on any device).
export let board = { version: 1, tasks: [], links: [], deleted: {}, automations: [], tally: {}, fired: {} };

/**
 * Fires "changed" after every local edit (not after setBoard with silent).
 * Fires "trigger" (detail {event, subject, repeating?, item?}) when the user completes a task,
 * ticks a subtask or adds a task. Changes that arrive by sync never fire triggers.
 */
export const events = new EventTarget();
const emit = (detail) => events.dispatchEvent(new CustomEvent("trigger", { detail }));

let onError = () => {};
export function setErrorHandler(fn) { onError = fn; }

function normalizeCover(cover) {
  if (!isSafeAttachmentId(cover?.attachmentId) || !COVER_IMAGE_TYPES.includes(cover.mime)) return null;
  return { attachmentId: cover.attachmentId, mime: cover.mime, size: Number(cover.size) || 0 };
}

// ---------- Subtasks ----------
// A subtask is an ordinary task with `parentId` (its parent task) and `subOrder` (its place in the
// parent's list). The parent's `subtaskView` says how they show: "list" (folded into the parent's
// card) or "nodes" (their own cards on the canvas, linked to the parent). A parent with subtasks is
// done exactly when all of them are done.

const bySubOrder = (a, b) => (a.subOrder ?? 0) - (b.subOrder ?? 0) || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || (a.id < b.id ? -1 : 1);

/**
 * Tidy subtasks after loading or syncing. Older boards are converted the same way on every device
 * (same ids, same timestamps), so two computers converting the same board agree:
 * - checklist items become subtask cards with id `${parentId}~${itemId}`
 * - "Parent → subtask" links become parentId (the link itself is dropped)
 */
function normalizeSubtasks(tasks, rawLinks, deleted) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const hadChecklist = new Set();
  for (const parent of [...tasks]) {
    if (parent.kind !== "task" || !Array.isArray(parent.checklist)) continue;
    if (parent.checklist.length) hadChecklist.add(parent.id);
    parent.checklist.forEach((item, i) => {
      const id = `${parent.id}~${item.id}`;
      if (byId.has(id) || id in deleted) return;
      const child = {
        id, kind: "task", title: item.title, notes: "", x: parent.x, y: parent.y, due: null, color: null,
        canvasId: parent.canvasId, parentId: parent.id, subOrder: i,
        createdAt: parent.createdAt, updatedAt: parent.updatedAt, completedAt: item.done ? parent.updatedAt : null,
      };
      child.noteStyle = parent.noteStyle === "sticky" ? "sticky" : "card";
      tasks.push(child);
      byId.set(id, child);
    });
    delete parent.checklist;
  }
  const parentLinks = (Array.isArray(rawLinks) ? rawLinks : [])
    .filter((l) => l?.type === "parent" && typeof l.id === "string")
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const l of parentLinks) {
    const parent = byId.get(l.from), child = byId.get(l.to);
    if (parent?.kind !== "task" || child?.kind !== "task" || child.parentId || parent.id === child.id) continue;
    child.parentId = parent.id;
    child.subOrder = child.subOrder ?? 0;
    // Linked cards were already separate notes; a former checklist stays folded in the card.
    parent.subtaskView = parent.subtaskView ?? (hadChecklist.has(parent.id) ? "list" : "nodes");
  }
  for (const t of tasks) {
    if (t.parentId === undefined) continue;
    const parent = byId.get(t.parentId);
    if (typeof t.parentId !== "string" || parent?.kind !== "task" || t.kind !== "task" || parent.id === t.id) {
      delete t.parentId;
      delete t.subOrder;
      continue;
    }
    t.canvasId = parent.canvasId; // a subtask lives on its parent's canvas
    t.subOrder = Number.isFinite(t.subOrder) ? t.subOrder : 0;
  }
  // Concurrent edits can form a cycle (A under B, B under A): detach the smallest id, the same on every device.
  for (const t of tasks) {
    const seen = [];
    for (let n = t; n?.parentId; n = byId.get(n.parentId)) {
      if (seen.includes(n.id)) {
        const loop = seen.slice(seen.indexOf(n.id)).map((id) => byId.get(id));
        const root = loop.reduce((a, b) => (a.id < b.id ? a : b));
        delete root.parentId;
        delete root.subOrder;
        break;
      }
      seen.push(n.id);
    }
  }
  for (const t of tasks) {
    if (t.kind === "task") {
      if (t.subtaskView !== undefined && !["list", "nodes"].includes(t.subtaskView)) t.subtaskView = "list";
      derive(t, tasks);
    }
  }
}

/** A parent with subtasks is done exactly when they all are. Returns true if that changed it. */
function derive(t, tasks = board.tasks, at = t.updatedAt) {
  const kids = tasks.filter((k) => k.parentId === t.id && k.kind === "task");
  if (!kids.length) return false;
  const done = kids.every((k) => k.completedAt);
  const next = done ? t.completedAt || at : null;
  if (next === t.completedAt) return false;
  t.completedAt = next;
  return true;
}

export const childrenOf = (id) => board.tasks.filter((t) => t.parentId === id && t.kind === "task").sort(bySubOrder);

/** Every subtask below a task, at any depth. */
export function subtreeOf(id) {
  const out = [];
  const walk = (pid) => { for (const k of childrenOf(pid)) { out.push(k); walk(k.id); } };
  walk(id);
  return out;
}

/** Is this task hidden inside a folded parent (a parent showing its subtasks as a list)? */
export function foldedInto(t) {
  let top = null;
  for (let n = t, i = 0; n?.parentId && i < 100; i++) {
    const p = get(n.parentId);
    if (!p) break;
    if (p.subtaskView !== "nodes") top = p;
    n = p;
  }
  return top; // the outermost folded ancestor, or null
}

/** Is `id` the task `ancestorId` or below it? */
export function isUnder(id, ancestorId) {
  for (let n = get(id), i = 0; n && i < 100; n = get(n.parentId), i++) if (n.id === ancestorId) return true;
  return false;
}

function normalize(data) {
  const now = new Date().toISOString();
  const rawTasks = Array.isArray(data?.tasks) ? data.tasks : [];
  const deleted = data?.deleted && typeof data.deleted === "object" ? { ...data.deleted } : {};
  const tasks = rawTasks
    .filter((t) => t && typeof t.id === "string")
    .map((t) => ({
      ...t, // keep extra fields added by features (e.g. source, externalId, attachmentId)
      id: t.id,
      kind: KINDS.includes(t.kind) ? t.kind : "task",
      title: String(t.title ?? ""),
      notes: String(t.notes ?? ""),
      x: Number(t.x) || 0,
      y: Number(t.y) || 0,
      due: typeof t.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.due) ? t.due : null,
      color: COLOR_BY_KEY[t.color] ? t.color : null,
      canvasId: typeof t.canvasId === "string" ? t.canvasId : null,
      createdAt: t.createdAt || now,
      updatedAt: t.updatedAt || t.createdAt || now,
      completedAt: t.completedAt || null,
      ...(t.checklist === undefined ? {} : { checklist: normalizeChecklist(t.checklist) }),
      ...(Array.isArray(t.webLinks) ? { webLinks: [...new Set(t.webLinks.map(webLink).filter(Boolean))] } : {}),
    }));
  const canvases = new Map(tasks.filter((t) => t.kind === "canvas").map((t) => [t.id, t]));
  for (const task of tasks) {
    if (task.kind === "canvas" && task.cover !== undefined) task.cover = normalizeCover(task.cover);
    if (task.kind === "timer") task.timer = normalizeTimer(task.timer);
    if (task.kind === "counter") task.counter = normalizeCounter(task.counter, task.createdAt);
    if (task.kind === "task") {
      if (task.repeat !== undefined) task.repeat = normalizeRepeat(task.repeat);
      if (!task.repeat) { delete task.repeatUndo; }
    }
    if (!canvases.has(task.canvasId)) task.canvasId = null;
  }
  normalizeSubtasks(tasks, data?.links, deleted);
  // Concurrent moves can form a cycle. Detach the same canvas on every device.
  const checked = new Set();
  for (const canvas of canvases.values()) {
    const path = new Map();
    let node = canvas;
    while (node && !checked.has(node.id)) {
      if (path.has(node.id)) {
        const cycle = [...path.keys()].slice(path.get(node.id));
        const root = cycle.map((id) => canvases.get(id)).reduce((a, b) => a.id < b.id ? a : b);
        root.canvasId = null;
        break;
      }
      path.set(node.id, path.size);
      node = canvases.get(node.canvasId);
    }
    for (const id of path.keys()) checked.add(id);
  }
  const ids = new Set(tasks.map((t) => t.id));
  const links = (Array.isArray(data?.links) ? data.links : [])
    .filter((l) => l && typeof l.id === "string" && ids.has(l.from) && ids.has(l.to) && l.from !== l.to && l.type !== "parent")
    .map((l) => ({
      ...l,
      type: LINK_TYPES[l.type] ? l.type : "related",
      createdAt: l.createdAt || now,
      updatedAt: l.updatedAt || l.createdAt || now,
    }));
  const automations = (Array.isArray(data?.automations) ? data.automations : [])
    .map((a) => normalizeAutomation(a, now)).filter(Boolean);
  const counterIds = new Set(tasks.filter((t) => t.kind === "counter").map((t) => t.id));
  const out = {
    version: 1, deleted, tasks, links, automations,
    tally: normalizeTally(data?.tally, counterIds),
    fired: normalizeFired(data?.fired),
  };
  if (typeof data?.rootCover?.updatedAt === "string") {
    out.rootCover = { ...(normalizeCover(data.rootCover) || { attachmentId: null }), updatedAt: data.rootCover.updatedAt };
  }
  return out;
}

async function readRaw(backup) {
  if (invoke) return invoke("load_board", { backup });
  return backup ? null : localStorage.getItem("board");
}

/** @returns {"new" | "ok" | "recovered" | "corrupt"} */
export async function load() {
  const raw = await readRaw(false);
  if (!raw) return "new";
  try {
    board = normalize(JSON.parse(raw));
    return "ok";
  } catch {
    try {
      const bak = await readRaw(true);
      if (bak) {
        board = normalize(JSON.parse(bak));
        return "recovered";
      }
    } catch {}
    return "corrupt";
  }
}

let timer = null;
let writing = Promise.resolve(true);
export function save({ silent = false } = {}) {
  clearTimeout(timer);
  timer = setTimeout(flush, 300);
  if (!silent) events.dispatchEvent(new Event("changed"));
}

/** Replace the whole board (used by sync after merging). */
export function setBoard(data, { silent = true } = {}) {
  board = normalize(data);
  save({ silent });
}

export { normalize };

export function flush() {
  if (timer === null) return writing;
  clearTimeout(timer);
  timer = null;
  const json = JSON.stringify(board, null, 1);
  writing = writing.then(async () => {
    try {
      if (invoke) await invoke("save_board", { json });
      else localStorage.setItem("board", json);
      return true;
    } catch (e) {
      onError(String(e));
      return false;
    }
  });
  return writing;
}

export async function flushForRestart() {
  for (;;) {
    const pending = flush();
    const saved = await pending;
    if (timer !== null || writing !== pending) continue;
    if (!saved) {
      save({ silent: true });
      throw new Error("The board couldn't be saved. Try again before restarting.");
    }
    return;
  }
}

export const get = (id) => board.tasks.find((t) => t.id === id);

export function setCanvasCover(id, cover) {
  cover = normalizeCover(cover);
  if (id === null) {
    board.rootCover = { ...(cover || { attachmentId: null }), updatedAt: new Date().toISOString() };
    save();
  } else if (get(id)?.kind === "canvas") {
    update(id, { cover });
  }
}

/**
 * Change an element. `quiet` = a change made by the app itself (automations, repeating tasks
 * coming back): it fires no triggers and doesn't count a repeating task.
 */
export function update(id, patch, { quiet = false } = {}) {
  const t = get(id);
  if (!t) return;
  const oldParent = t.parentId;
  const wasDone = !!t.completedAt;
  const updatedAt = new Date().toISOString();
  Object.assign(t, patch, { updatedAt });
  if (t.kind === "task") derive(t, board.tasks, updatedAt);
  const pending = [];
  settle(t, wasDone, quiet, pending);
  // Ticking (or unticking, moving) a subtask can finish or reopen its parents, all the way up.
  for (const pid of new Set([t.parentId, oldParent])) {
    for (let p = get(pid), i = 0; p && i < 100; p = get(p.parentId), i++) {
      const before = !!p.completedAt;
      if (!derive(p, board.tasks, updatedAt)) break;
      p.updatedAt = updatedAt;
      settle(p, before, quiet, pending);
    }
  }
  save();
  for (const detail of pending) emit(detail);
}

/** After a task's done state may have changed: count repeats and queue trigger events. */
function settle(t, wasDone, quiet, pending) {
  if (quiet || !isTask(t)) return;
  const repeatPatch = repeatTransition(t, wasDone, todayIso());
  if (repeatPatch) Object.assign(t, repeatPatch);
  if (wasDone || !t.completedAt) return;
  const parent = get(t.parentId);
  if (parent) pending.push({ event: "subtask-completed", subject: parent, item: t });
  pending.push({ event: "task-completed", subject: t, repeating: !!t.repeat });
}

/** Tick or untick a task. A task with subtasks is ticked by ticking all of them. */
export function setDone(id, done, { quiet = false } = {}) {
  const t = get(id);
  if (!t) return;
  const kids = childrenOf(id);
  if (!kids.length) {
    if (!!t.completedAt !== done) update(id, { completedAt: done ? new Date().toISOString() : null }, { quiet });
    return;
  }
  for (const k of kids) if (!!k.completedAt !== done) setDone(k.id, done, { quiet });
}

/** Add subtasks under a parent (after `afterId`, or at the end). Returns the new tasks. */
export function addSubtasks(parentId, titles, { afterId = null, makeId, fields = {} } = {}) {
  const parent = get(parentId);
  if (parent?.kind !== "task") return [];
  const kids = childrenOf(parentId);
  const at = afterId ? kids.findIndex((k) => k.id === afterId) + 1 : kids.length;
  const iso = new Date().toISOString();
  const created = titles.map((title) => ({
    id: makeId(), kind: "task", title, notes: "", x: parent.x, y: parent.y, due: null, color: null,
    canvasId: parent.canvasId, parentId, subOrder: 0, createdAt: iso, updatedAt: iso, completedAt: null,
    noteStyle: parent.noteStyle === "sticky" ? "sticky" : "card", ...fields,
  }));
  const order = [...kids.slice(0, at || 0), ...created, ...kids.slice(at || 0)];
  for (const c of created) board.tasks.push(c);
  renumber(order, iso);
  if (!parent.completedAt) save(); else update(parentId, {}); // a new open subtask reopens the parent
  for (const c of created) emit({ event: "task-created", subject: c });
  return created;
}

function renumber(order, iso = new Date().toISOString()) {
  order.forEach((k, i) => { if (k.subOrder !== i) { k.subOrder = i; k.updatedAt = iso; } });
}

/** Move a subtask up or down its parent's list. */
export function moveSubtask(id, offset) {
  const t = get(id);
  if (!t?.parentId) return;
  const kids = childrenOf(t.parentId);
  const from = kids.indexOf(t), to = from + offset;
  if (from < 0 || to < 0 || to >= kids.length) return;
  kids.splice(to, 0, ...kids.splice(from, 1));
  renumber(kids);
  save();
}

/**
 * Put a task under a new parent (or none), at the end of its list. Its own subtasks come along.
 * Returns false if that isn't allowed (onto itself or one of its own subtasks).
 */
export function setParent(id, parentId, extra = {}) {
  const t = get(id);
  if (!t || t.kind !== "task") return false;
  if (parentId) {
    const parent = get(parentId);
    if (parent?.kind !== "task" || isUnder(parentId, id)) return false;
    const order = childrenOf(parentId).filter((k) => k.id !== id).length;
    const canvasId = parent.canvasId;
    for (const k of subtreeOf(id)) if (k.canvasId !== canvasId) { k.canvasId = canvasId; k.updatedAt = new Date().toISOString(); }
    update(id, { parentId, subOrder: order, canvasId, subPlaced: false, ...extra });
  } else {
    const p = t.parentId;
    update(id, { parentId: undefined, subOrder: undefined, subPlaced: undefined, ...extra });
    delete t.parentId; delete t.subOrder; delete t.subPlaced;
    if (p) renumber(childrenOf(p));
  }
  return true;
}

export function add(task, { quiet = false } = {}) {
  board.tasks.push(task);
  save();
  if (!quiet && isTask(task)) emit({ event: "task-created", subject: task });
}

/** Untick repeating tasks whose next due day has come. Returns true if any changed. */
export function reopenRepeats(today = todayIso()) {
  let changed = false;
  for (const t of board.tasks) {
    const patch = t.kind === "task" ? reopenRepeat(t, today) : null;
    if (!patch) continue;
    for (const k of subtreeOf(t.id)) if (k.completedAt) update(k.id, { completedAt: null }, { quiet: true });
    update(t.id, patch, { quiet: true });
    changed = true;
  }
  return changed;
}

// ---------- Counters ----------

/** Add `n` to a counter (a new tally entry; entries from every device add up after sync). */
export function addTally(counterId, n = 1, id = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`) {
  if (get(counterId)?.kind !== "counter" || !Number.isFinite(n) || !n) return;
  board.tally[id] = { c: counterId, at: new Date().toISOString(), n };
  save();
  events.dispatchEvent(new CustomEvent("tally", { detail: { counterId, n } }));
}

export const tallyFor = (counterId) => Object.values(board.tally).filter((e) => e.c === counterId);

/** Record that a one-off trigger went off. Returns false if it already had. */
export function markFired(key) {
  if (board.fired[key]) return false;
  board.fired[key] = { at: new Date().toISOString() };
  save({ silent: true });
  return true;
}

// ---------- Automations ----------
export const getAutomation = (id) => board.automations.find((a) => a.id === id);

export function addAutomation(automation) {
  board.automations.push(automation);
  delete board.deleted[automation.id];
  save();
}

export function updateAutomation(id, patch) {
  const a = getAutomation(id);
  if (!a) return;
  Object.assign(a, patch, { updatedAt: new Date().toISOString() });
  save();
}

export function removeAutomation(id) {
  const i = board.automations.findIndex((a) => a.id === id);
  if (i < 0) return null;
  const [item] = board.automations.splice(i, 1);
  board.deleted[id] = new Date().toISOString();
  save();
  return { item, index: i };
}

export function restoreAutomation({ item, index }) {
  board.automations.splice(Math.min(index, board.automations.length), 0, { ...item, updatedAt: new Date().toISOString() });
  delete board.deleted[item.id];
  save();
}

// ---------- Links ----------
export const getLink = (id) => board.links.find((l) => l.id === id);

export function addLink(link) {
  board.links.push(link);
  delete board.deleted[link.id];
  save();
}

export function updateLink(id, patch) {
  const l = getLink(id);
  if (!l) return;
  Object.assign(l, patch, { updatedAt: new Date().toISOString() });
  save();
}

// ---------- Removing and restoring (with tombstones for sync) ----------

/** All elements inside a sub-canvas, at any depth. */
export function descendants(canvasId) {
  const children = new Map();
  for (const task of board.tasks) {
    if (!children.has(task.canvasId)) children.set(task.canvasId, []);
    children.get(task.canvasId).push(task);
  }
  const out = [];
  const seen = new Set([canvasId]);
  const pending = (children.get(canvasId) || []).slice().reverse();
  while (pending.length) {
    const task = pending.pop();
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    out.push(task);
    if (task.kind === "canvas") {
      const nested = children.get(task.id) || [];
      for (let i = nested.length - 1; i >= 0; i--) pending.push(nested[i]);
    }
  }
  return out;
}

/**
 * Remove tasks (plus everything inside sub-canvases, plus links touching them)
 * and/or specific links. Returns a snapshot that `restoreMany` can undo.
 */
export function removeMany({ taskIds = [], linkIds = [] } = {}) {
  const ts = new Date().toISOString();
  const taskSet = new Set(taskIds);
  for (const id of taskIds) {
    const t = get(id);
    if (t?.kind === "canvas") for (const d of descendants(id)) taskSet.add(d.id);
  }
  for (const id of [...taskSet]) for (const k of subtreeOf(id)) taskSet.add(k.id); // subtasks go with their parent
  const linkSet = new Set(linkIds);
  for (const l of board.links) if (taskSet.has(l.from) || taskSet.has(l.to)) linkSet.add(l.id);

  const snapshot = { tasks: [], links: [] };
  board.tasks = board.tasks.filter((t, index) => {
    if (!taskSet.has(t.id)) return true;
    snapshot.tasks.push({ item: t, index });
    board.deleted[t.id] = ts;
    return false;
  });
  board.links = board.links.filter((l, index) => {
    if (!linkSet.has(l.id)) return true;
    snapshot.links.push({ item: l, index });
    board.deleted[l.id] = ts;
    return false;
  });
  rederiveParents(snapshot.tasks.map(({ item }) => item.parentId));
  save();
  return snapshot;
}

export function restoreMany(snapshot) {
  const ts = new Date().toISOString();
  for (const { item, index } of snapshot.tasks) {
    board.tasks.splice(Math.min(index, board.tasks.length), 0, item);
    delete board.deleted[item.id];
    item.updatedAt = ts;
  }
  for (const { item, index } of snapshot.links) {
    board.links.splice(Math.min(index, board.links.length), 0, item);
    delete board.deleted[item.id];
    item.updatedAt = ts;
  }
  rederiveParents(snapshot.tasks.map(({ item }) => item.parentId));
  save();
}

/** Removing or restoring subtasks can finish or reopen their parents. */
function rederiveParents(ids) {
  const at = new Date().toISOString();
  for (const id of new Set(ids)) {
    for (let p = get(id), i = 0; p && i < 100; p = get(p.parentId), i++) {
      if (!derive(p, board.tasks, at)) break;
      p.updatedAt = at;
    }
  }
}

/** Remove one element (and its links / contents). Returns an undo snapshot. */
export function remove(id) {
  return removeMany({ taskIds: [id] });
}

export function removeLink(id) {
  return removeMany({ linkIds: [id] });
}

/** Later in the list = drawn on top. */
export function bringToFront(id) {
  const i = board.tasks.findIndex((t) => t.id === id);
  if (i < 0 || i === board.tasks.length - 1) return;
  board.tasks.push(board.tasks.splice(i, 1)[0]);
  save();
}

addEventListener("pagehide", flush);
document.addEventListener("visibilitychange", () => document.hidden && flush());
