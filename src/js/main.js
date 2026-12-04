// Canvas Planner – core: camera, cards, inline editing, links, sub-canvases,
// side panel, and the `app` API that feature modules (sync, importer, extras) use.

// ---------- Error log (from startup; shown by Settings → Copy diagnostics) ----------
const errorLog = [];
function logErr(kind, args) {
  const text = args
    .map((x) => (x instanceof Error ? `${x.name}: ${x.message}` : typeof x === "string" ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })()))
    .join(" ");
  errorLog.push(`${new Date().toISOString()} [${kind}] ${text}`.slice(0, 800));
  if (errorLog.length > 20) errorLog.shift();
}
for (const level of ["error", "warn"]) {
  const orig = console[level].bind(console);
  console[level] = (...a) => { try { logErr(`console.${level}`, a); } catch {} orig(...a); };
}
addEventListener("error", (e) => logErr("error", [e.error || e.message]));
addEventListener("unhandledrejection", (e) => logErr("unhandledrejection", [e.reason]));

import { growthOf, daysUntilDue, DAY, GROWTH } from "./growth.js";
import * as store from "./store.js";
import { COLORS, COLOR_BY_KEY, AUTO, NOTE_STYLES, isTask, noteStyle, webLink } from "./model.js";
import { showMenu, closeMenu, isMenuOpen } from "./menus.js";
import * as links from "./links.js";
import { renderDashboard } from "./dashboard.js";
import { initChecklist, setSubtaskDone, subtaskItems } from "./checklist.js";
import { fitTitle, refitAll, BOOST_BELOW_ZOOM } from "./title-fit.js";
import { attachments, imageUrl, storeFile, pickFile, formatSize } from "./attachments.js";
import { TIMER_MODES, MAX_TIMER_LIMIT, normalizeTimer, timerReading, timerText, changeTimer } from "./timer.js";
import { REPEAT_OPTIONS, normalizeRepeat, repeatLabel, todayIso } from "./repeat.js";
import { normalizeCounter, counterStats } from "./triggers.js";

const $ = (s) => document.querySelector(s);
const canvas = $("#canvas");
const dashboard = $("#dashboard");
const world = $("#world");
const hint = $("#hint");
const panel = $("#panel");
const fTitle = $("#f-title");
const fDue = $("#f-due");
const fNotes = $("#f-notes");
const fInfo = $("#f-info");
const fColors = $("#f-colors");
const btnComplete = $("#btn-complete");
const btnOpen = $("#btn-open");
const zoomLabel = $("#zoom-label");
const chkHideDone = $("#chk-hide-done");
const taskMode = $("#f-task-mode");
const noteAttachments = $("#f-attachments");
const webLinkInput = $("#f-link-url");
const toolbar = $("#toolbar");
const crumbs = $("#crumbs");
const filterBar = $("#filter-bar");
const addMenuButton = $("#btn-add-menu");
const styleInput = $("#f-note-style");
const timerMode = $("#f-timer-mode");
const timerLimit = $("#f-timer-limit");
const timerLimitField = $("#f-timer-limit-field");
const timerLimitLabel = $("#f-timer-limit-label");
const checklistProgress = $("#f-checklist-progress");
const checklistMeter = $("#editor-checklist-meter");
const editorStatus = $("#editor-status");
const editorHeading = $("#editor-heading");
const editorScroll = panel.querySelector(".editor-scroll");
const panelScrim = $("#panel-scrim");
const clearDueButton = $("#btn-clear-due");
const repeatInput = $("#f-repeat");
const repeatN = $("#f-repeat-n");
const repeatNField = $("#f-repeat-n-field");
const repeatInfo = $("#f-repeat-info");
const parentLink = $("#f-parent");
const viewSwitch = $("#f-subtask-view");

for (const [select, options] of [[styleInput, NOTE_STYLES], [timerMode, TIMER_MODES], [repeatInput, REPEAT_OPTIONS]]) {
  for (const [value, label] of Object.entries(options)) select.add(new Option(label, value));
}
timerLimit.max = String(MAX_TIMER_LIMIT);

const tauri = window.__TAURI__;
const invoke = tauri?.core?.invoke;
const updateChecklist = initChecklist({ store, render, newId, getSelectedId: () => selectedId, openTask: (id) => openEditor(id) });

// ---------- State ----------
const cam = { x: innerWidth / 2, y: innerHeight / 2, z: 1 }; // screen = world * z + (x, y)
let dashboardOpen = true;
let currentCanvas = null; // id of the sub-canvas being viewed; null = home
let selectedId = null;
let editingId = null; // card being edited inline
let panelTaskId = null;
let editorOpen = false; // the centred focus editor for the selected element
let hideDone = false;
let hiddenColors = new Set();
const els = new Map(); // element id -> card element (only those visible on this canvas)
const liveTimers = new Map();
const decorators = []; // feature hooks: (task, el) => void, run on every render
const panelHooks = []; // feature hooks: (task, fresh) => void, run when the editor refreshes
let rel = links.computeRelations();

const now = Date.now;
const isTyping = (el) => el?.matches?.("input, textarea, select, [contenteditable]");
const colorKey = (t) => t.color || AUTO;
const colorable = (t) => t.kind === "task" || t.kind === "canvas";

/** Is this element shown right now (right canvas, not filtered out)? */
function isVisible(t) {
  if (t.kind === "canvas" && t.workspace && !t.canvasId) return false;
  if ((t.canvasId ?? null) !== currentCanvas) return false;
  if (t.parentId && store.foldedInto(t)) return false; // folded into its parent's card
  if (t.id === selectedId || t.id === editingId) return true;
  if (hideDone && isTask(t) && t.completedAt) return false;
  if (colorable(t) && hiddenColors.has(colorKey(t))) return false;
  return true;
}

// ---------- Camera ----------
const cameraKey = () => (currentCanvas ? `camera:${currentCanvas}` : "camera");
let camSaveTimer = null;
let previousZoom;
function setCardDetail(el) {
  el.classList.toggle("distant", ["task", "timer", "counter"].includes(el.dataset.kind) && el.offsetWidth * cam.z < 100);
}

function applyCamera() {
  if (previousZoom !== cam.z) {
    previousZoom = cam.z;
    canvas.classList.toggle("hide-link-labels", cam.z < .8);
    canvas.classList.toggle("zoomed-out", cam.z < BOOST_BELOW_ZOOM);
    for (const el of els.values()) setCardDetail(el);
  }
  world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`;
  world.style.setProperty("--zinv", String(1 / cam.z));
  const grid = 24 * cam.z;
  canvas.classList.toggle("no-grid", cam.z < 0.35);
  canvas.style.backgroundSize = `${grid}px ${grid}px`;
  canvas.style.backgroundPosition = `${cam.x % grid}px ${cam.y % grid}px`;
  zoomLabel.textContent = `${Math.round(cam.z * 100)}%`;
  clearTimeout(camSaveTimer);
  const key = cameraKey();
  camSaveTimer = setTimeout(() => localStorage.setItem(key, JSON.stringify(cam)), 400);
}

const toWorld = (sx, sy) => ({ x: (sx - cam.x) / cam.z, y: (sy - cam.y) / cam.z });
const toScreen = (wx, wy) => ({ x: wx * cam.z + cam.x, y: wy * cam.z + cam.y });

function zoomAt(sx, sy, z) {
  z = Math.min(3, Math.max(0.1, z));
  const w = toWorld(sx, sy);
  cam.z = z;
  cam.x = sx - w.x * z;
  cam.y = sy - w.y * z;
  hideHandle();
  applyCamera();
}

/** Visible area of the canvas (excluding the side panel), in screen px. */
function viewRect() {
  const right = innerWidth; // the editor is a centred window, so it never hides part of the canvas for good
  const top = Math.min(toolbar.getBoundingClientRect().bottom + 12, innerHeight / 2);
  return { left: 0, top, right, bottom: innerHeight };
}

function viewCenterWorld() {
  const r = viewRect();
  return toWorld((r.left + r.right) / 2, (r.top + r.bottom) / 2);
}

function fit() {
  const visible = store.board.tasks.filter((t) => els.has(t.id));
  const r = viewRect();
  if (!visible.length) {
    cam.z = 1;
    cam.x = (r.left + r.right) / 2;
    cam.y = (r.top + r.bottom) / 2;
    return applyCamera();
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const t of visible) {
    const el = els.get(t.id);
    const w = el.offsetWidth / 2, h = el.offsetHeight / 2;
    minX = Math.min(minX, t.x - w); maxX = Math.max(maxX, t.x + w);
    minY = Math.min(minY, t.y - h); maxY = Math.max(maxY, t.y + h);
  }
  const pad = 60;
  const z = Math.min(1.5, Math.max(0.1, Math.min(
    (r.right - r.left - pad * 2) / (maxX - minX || 1),
    (r.bottom - r.top - pad * 2) / (maxY - minY || 1),
  )));
  cam.z = z;
  cam.x = (r.left + r.right) / 2 - ((minX + maxX) / 2) * z;
  cam.y = (r.top + r.bottom) / 2 - ((minY + maxY) / 2) * z;
  applyCamera();
}

/** Pan so an element is centred in view. */
function focusTask(id) {
  const t = store.get(id);
  if (!t) return;
  const r = viewRect();
  cam.x = (r.left + r.right) / 2 - t.x * cam.z;
  cam.y = (r.top + r.bottom) / 2 - t.y * cam.z;
  applyCamera();
}

// ---------- Sub-canvases ----------
function canvasPath() {
  const path = [];
  let id = currentCanvas;
  while (id) {
    const c = store.get(id);
    if (!c) break;
    path.unshift(c);
    id = c.canvasId;
  }
  return path;
}

function getWorkspace(id = currentCanvas) {
  let card = store.get(id);
  while (card?.canvasId) card = store.get(card.canvasId);
  return card?.workspace ? card : null;
}

let canvasAnimation;
let miniatureAnimation;

function finishCanvasEditing() {
  closeMenu();
  stopEdit({ silent: true });
  hideHandle();
  if (selectedId) removeIfEmpty(selectedId);
  selectedId = null;
}

function openDashboard() {
  if (!dashboardOpen) localStorage.setItem(cameraKey(), JSON.stringify(cam));
  canvasAnimation?.cancel();
  miniatureAnimation?.cancel();
  finishCanvasEditing();
  dashboardOpen = true;
  currentCanvas = null;
  loadCanvasSettings();
  render();
  dashboard.focus({ preventScroll: true });
}

function newWorkspace() {
  const form = document.createElement("form");
  form.innerHTML = `<label for="workspace-name">Canvas name</label>
    <input id="workspace-name" type="text" maxlength="100" required>
    <div class="actions"><button class="primary">Create canvas</button></div>`;
  const modal = openModal("New canvas", form);
  const input = form.querySelector("input");
  input.focus();
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title) { input.focus(); return; }
    const card = createTask({ kind: "canvas", title, canvasId: null, workspace: true, x: 0, y: 0 });
    for (const [key, fallback] of [["growth", {}], ["defaultTaskMode", false], ["defaultNoteStyle", "card"], ["hideDone", false]]) {
      settings.set(`canvas:${card.id}:${key}`, settings.get(key, fallback));
    }
    modal.close();
    enterCanvas(card.id);
  });
}

function enterCanvas(id, preview) {
  if ((!dashboardOpen && id === currentCanvas) || (id && store.get(id)?.kind !== "canvas")) return;
  const animate = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const returning = animate && !dashboardOpen && currentCanvas && store.get(currentCanvas)?.canvasId === id ? currentCanvas : null;
  const origin = animate && preview?.getBoundingClientRect();
  const miniature = origin && preview.cloneNode(true);
  finishCanvasEditing();
  if (!dashboardOpen) localStorage.setItem(cameraKey(), JSON.stringify(cam));
  dashboardOpen = false;
  currentCanvas = id;
  loadCanvasSettings();
  const saved = JSON.parse(localStorage.getItem(cameraKey()) || "null");
  render();
  if (saved && Number.isFinite(saved.z)) { Object.assign(cam, saved); applyCamera(); }
  else fit();
  canvasAnimation?.cancel();
  miniatureAnimation?.cancel();
  if (returning) {
    const target = els.get(returning)?.querySelector(".canvas-miniature");
    if (target) {
      const frame = target.getBoundingClientRect();
      const overlay = target.cloneNode(true);
      overlay.classList.add("opening-miniature");
      Object.assign(overlay.style, {left:frame.left+"px", top:frame.top+"px", width:frame.width+"px", height:frame.height+"px", transformOrigin:"top left"});
      document.body.append(overlay);
      miniatureAnimation = overlay.animate([
        {transform:`translate(${-frame.left}px,${-frame.top}px) scale(${innerWidth/frame.width},${innerHeight/frame.height})`},
        {transform:"none"}
      ], {duration:280, easing:"cubic-bezier(.2,.7,.3,1)"});
      miniatureAnimation.onfinish = miniatureAnimation.oncancel = () => overlay.remove();
      return;
    }
  }
  if (animate) {
    const area = canvas.getBoundingClientRect();
    const inset = origin && [
      origin.top - area.top, area.right - origin.right,
      area.bottom - origin.bottom, origin.left - area.left,
    ].map((value) => `${Math.max(0, value)}px`).join(" ");
    canvasAnimation = canvas.animate(inset ? [
      { clipPath: `inset(${inset} round 12px)`, opacity: .7 },
      { clipPath: "inset(0px round 0px)", opacity: 1 },
    ] : [{ opacity: .55 }, { opacity: 1 }], {
      duration: inset ? 340 : 150, easing: "cubic-bezier(.22,.8,.25,1)",
    });
    if (miniature && origin.width && origin.height) {
      miniature.classList.add("opening-miniature");
      Object.assign(miniature.style, {
        left: `${origin.left}px`, top: `${origin.top}px`, width: `${origin.width}px`, height: `${origin.height}px`,
      });
      document.body.append(miniature);
      miniatureAnimation = miniature.animate([
        { opacity: 1, transform: "scale(1)" },
        { opacity: 0, transform: "scale(1.4)" },
      ], { duration: 220, easing: "ease-out" });
      miniatureAnimation.onfinish = miniatureAnimation.oncancel = () => miniature.remove();
    }
  }
}

let crumbsSignature;
function renderCrumbs() {
  const path = canvasPath();
  const signature = JSON.stringify(path.map(({ id, title }) => [id, title]));
  if (signature === crumbsSignature) return;
  crumbsSignature = signature;
  crumbs.textContent = "";
  const home = document.createElement("button");
  home.textContent = "← Dashboard";
  home.className = "back-dashboard";
  home.addEventListener("click", openDashboard);
  crumbs.appendChild(home);
  const trail = document.createElement("div");
  trail.className = "crumb-trail";
  crumbs.append(trail);
  if (!getWorkspace()) {
    const original = document.createElement(currentCanvas ? "button" : "span");
    original.textContent = "Original canvas";
    if (currentCanvas) original.addEventListener("click", () => enterCanvas(null));
    trail.append("›", original);
  }
  path.forEach((c, i) => {
    trail.appendChild(Object.assign(document.createElement("span"), { className: "crumb-sep", textContent: "›" }));
    if (i < path.length - 1) {
      const b = document.createElement("button");
      b.textContent = c.title || "Untitled canvas";
      b.addEventListener("click", () => enterCanvas(c.id));
      b.title = b.textContent;
      trail.appendChild(b);
    } else {
      const current = Object.assign(document.createElement("span"), { className: "crumb-current", textContent: c.title || "Untitled canvas" });
      current.title = current.textContent;
      current.setAttribute("aria-current", "page");
      trail.appendChild(current);
    }
  });
  trail.scrollLeft = trail.scrollWidth;
}

/** Move an element into a sub-canvas (links to things outside it are removed). */
function moveToCanvas(taskId, canvasId, { x, y } = {}) {
  const t = store.get(taskId);
  if (!t || taskId === canvasId) return;
  const before = { canvasId: t.canvasId, x: t.x, y: t.y };
  if (x === undefined) {
    const kids = store.board.tasks.filter((k) => (k.canvasId ?? null) === (canvasId ?? null) && k.id !== taskId);
    if (kids.length) {
      x = Math.max(...kids.map((k) => k.x)) + 260;
      y = kids.reduce((s, k) => s + k.y, 0) / kids.length;
    } else { x = 0; y = 0; }
  }
  const linkIds = store.board.links.filter((l) => l.type !== "attachment" && (l.from === taskId || l.to === taskId)).map((l) => l.id);
  const snap = linkIds.length ? store.removeMany({ linkIds }) : null;
  const formerParent = t.parentId;
  if (formerParent) store.setParent(taskId, null);
  const kids = store.subtreeOf(taskId).map((k) => ({ id: k.id, x: k.x, y: k.y, canvasId: k.canvasId }));
  store.update(taskId, { canvasId: canvasId ?? null, x, y });
  for (const k of kids) store.update(k.id, { canvasId: canvasId ?? null, x: k.x - before.x + x, y: k.y - before.y + y }, { quiet: true });
  if (selectedId === taskId) selectedId = null;
  render();
  const dest = canvasId ? `“${store.get(canvasId)?.title || "Untitled canvas"}”` : "the canvas above";
  setUndo(`Moved “${t.title || "Untitled"}” into ${dest}`, () => {
    store.update(taskId, before);
    for (const k of kids) store.update(k.id, { canvasId: k.canvasId, x: k.x, y: k.y }, { quiet: true });
    if (formerParent) store.setParent(taskId, formerParent);
    if (snap) store.restoreMany(snap);
  });
}

// ---------- Rendering ----------
function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

function formatDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

function dueText(task, t) {
  if (!task.due) return "";
  const days = daysUntilDue(task.due, t);
  if (days < 0) return `Overdue by ${-days} day${days === -1 ? "" : "s"}`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `Due ${formatDate(task.due)}`;
}

function fileIcon(name = "") {
  const ext = name.split(".").pop().toLowerCase();
  if (ext === "pdf") return "📕";
  if (["xls", "xlsx", "csv", "numbers"].includes(ext)) return "📊";
  if (["doc", "docx", "txt", "md", "rtf", "pages"].includes(ext)) return "📝";
  if (["ppt", "pptx", "key"].includes(ext)) return "📽";
  if (["zip", "7z", "rar", "gz"].includes(ext)) return "🗜";
  if (["mp4", "mov", "avi", "mkv"].includes(ext)) return "🎞";
  if (["mp3", "wav", "m4a"].includes(ext)) return "🎵";
  return "📎";
}

function createCardEl(task) {
  const el = document.createElement("div");
  el.className = `card kind-${task.kind}`;
  el.dataset.id = task.id;
  el.dataset.kind = task.kind;
  switch (task.kind) {
    case "image":
      el.innerHTML = `<div class="img-wrap"><img alt="" draggable="false"><div class="img-missing">Image not on this computer yet</div></div><div class="title caption"></div>`;
      break;
    case "file":
      el.innerHTML = `<div class="file-icon"></div><div class="file-info"><div class="title"></div><div class="meta"></div></div>`;
      break;
    case "canvas":
      el.innerHTML = `<div class="canvas-miniature"></div><div class="title"></div><div class="meta"></div>`;
      break;
    case "label":
      el.innerHTML = `<div class="title"></div><span class="resize-grip" title="Drag to resize"></span>`;
      break;
    case "timer":
      el.innerHTML = `<div class="title"></div>
        <div class="timer-value" role="timer" aria-live="off"></div>
        <div class="timer-controls">
          <button type="button" data-timer-action="toggle"></button>
          <button type="button" data-timer-action="reset">Reset</button>
        </div>`;
      break;
    case "counter":
      el.innerHTML = `<div class="title"></div>
        <div class="counter-body">
          <svg class="counter-ring" viewBox="0 0 64 64" aria-hidden="true">
            <circle class="ring-track" cx="32" cy="32" r="28"/>
            <circle class="ring-fill" cx="32" cy="32" r="28" pathLength="100"/>
          </svg>
          <div class="counter-center"><div class="counter-value"></div><div class="counter-unit"></div></div>
        </div>
        <div class="counter-stats"></div>
        <div class="counter-controls">
          <button type="button" data-counter-action="minus" title="Take one off" aria-label="Take one off">−</button>
          <button type="button" data-counter-action="plus" title="Add one">+1</button>
        </div>`;
      break;
    default:
      el.innerHTML = `<button class="check" title="Mark complete"></button>
        <div class="note-content"><div class="title"></div><div class="notes"></div></div>
        <div class="card-subtasks" hidden>
          <button type="button" class="subtask-toggle" aria-expanded="false">
            <span class="subtask-chevron" aria-hidden="true"></span>
            <span class="subtask-bar" aria-hidden="true"><span></span></span>
            <span class="checklist-count"></span>
          </button>
          <button type="button" class="subtask-view" aria-label="Show subtasks as notes on the canvas"></button>
          <ul class="card-subtask-list"></ul>
        </div>
        <div class="meta"></div><div class="badges"></div>
        <span class="resize-grip" title="Drag to resize"></span>`;
  }
  return el;
}

// Subtasks on the card: a progress bar that opens into the list. Open/closed is remembered per device.
const openSubtasks = new Set(JSON.parse(localStorage.getItem("openSubtasks") || "[]"));
function toggleCardSubtasks(id) {
  const el = els.get(id);
  const before = el?.offsetHeight || 0;
  if (openSubtasks.has(id)) openSubtasks.delete(id); else openSubtasks.add(id);
  localStorage.setItem("openSubtasks", JSON.stringify([...openSubtasks].filter((x) => store.get(x))));
  render();
  // Cards are centred on their position, so keep the top edge still: the list opens downwards.
  const task = store.get(id);
  const change = (el?.offsetHeight || 0) - before;
  if (task && change) {
    store.update(id, { y: task.y + change / 2 });
    render();
  }
}

// ---------- Subtasks as notes ----------
// The same subtasks show either folded into the parent's card (subtaskView "list") or as their own
// cards beside it (subtaskView "nodes"), linked to the parent. Switching glides the cards in and out.

const GLIDE_MS = 380;
function glide() {
  world.classList.add("gliding");
  clearTimeout(glide.timer);
  glide.timer = setTimeout(() => { world.classList.remove("gliding"); links.renderLinks(); }, GLIDE_MS + 40);
}

/** Line a parent's subtasks up in a column to its right. Ones the user moved stay put (unless `all`). */
function layoutSubtasks(parentId, { all = false } = {}) {
  const p = store.get(parentId);
  if (!p || p.subtaskView !== "nodes") return;
  render();
  const kids = store.childrenOf(parentId);
  const moving = kids.filter((k) => all || !k.subPlaced);
  if (!moving.length) return;
  const sizes = new Map(kids.map((k) => { const el = els.get(k.id); return [k.id, { w: el?.offsetWidth || 190, h: el?.offsetHeight || 72 }]; }));
  const gap = 18;
  const total = kids.reduce((sum, k) => sum + sizes.get(k.id).h, 0) + gap * (kids.length - 1);
  const left = p.x + (els.get(parentId)?.offsetWidth || 190) / 2 + 90;
  let y = p.y - total / 2;
  glide();
  for (const k of kids) {
    const { w, h } = sizes.get(k.id);
    if (all || !k.subPlaced) store.update(k.id, { x: Math.round(left + w / 2), y: Math.round(y + h / 2) }, { quiet: true });
    y += h + gap;
  }
  render();
}

function setSubtaskView(parentId, view) {
  const p = store.get(parentId);
  if (!p || (p.subtaskView || "list") === view) return;
  if (view === "nodes") {
    // New cards start on top of the parent, then glide out into place.
    for (const k of store.childrenOf(parentId)) if (!k.subPlaced) store.update(k.id, { x: p.x, y: p.y }, { quiet: true });
    store.update(parentId, { subtaskView: "nodes" }, { quiet: true });
    openSubtasks.delete(parentId);
    render();
    requestAnimationFrame(() => layoutSubtasks(parentId));
  } else {
    // Glide the subtask cards (and their own subtasks) into the parent, then fold them away.
    const cards = store.subtreeOf(parentId).map((k) => els.get(k.id)).filter(Boolean);
    glide();
    for (const el of cards) {
      el.style.left = `${p.x}px`;
      el.style.top = `${p.y}px`;
      el.classList.add("folding");
    }
    links.renderLinksSoon();
    setTimeout(() => {
      store.update(parentId, { subtaskView: "list" }, { quiet: true });
      for (const el of cards) el.classList.remove("folding");
      render();
    }, cards.length ? GLIDE_MS : 0);
  }
}

/** Make `id` a subtask of `parentId` (dragged onto it), with Undo. */
function makeSubtask(id, parentId) {
  const t = store.get(id), p = store.get(parentId);
  if (!t || !p || t.kind !== "task" || p.kind !== "task" || t.parentId === parentId) return false;
  const before = { parentId: t.parentId, subOrder: t.subOrder, x: t.x, y: t.y, canvasId: t.canvasId, subPlaced: t.subPlaced, taskMode: t.taskMode };
  if (!store.setParent(id, parentId, t.taskMode === false ? { taskMode: true } : {})) {
    toast("A task can't go inside one of its own subtasks.");
    return false;
  }
  if (p.subtaskView === "nodes") layoutSubtasks(parentId);
  else { openSubtasks.add(parentId); if (selectedId === id) selectedId = parentId; }
  render();
  setUndo(`“${t.title || "Untitled"}” is now a subtask of “${p.title || "Untitled"}”`, () => {
    store.setParent(id, before.parentId ?? null, { x: before.x, y: before.y, taskMode: before.taskMode });
    if (before.parentId) store.update(id, { subOrder: before.subOrder, subPlaced: before.subPlaced }, { quiet: true });
  });
  return true;
}

/** Take a subtask out of its parent: it becomes a free card (at `pos`, or where it is). */
function detachSubtask(id, pos) {
  const t = store.get(id);
  const p = store.get(t?.parentId);
  if (!t || !p) return;
  const before = { x: t.x, y: t.y, subOrder: t.subOrder, subPlaced: t.subPlaced };
  const folded = !!store.foldedInto(t);
  const at = pos || (folded ? spotBeside(store.foldedInto(t).id, "right") : { x: t.x, y: t.y });
  store.setParent(id, null, at);
  select(id);
  setUndo(`Took “${t.title || "Untitled"}” out of “${p.title || "Untitled"}”`, () => {
    store.setParent(id, p.id, { x: before.x, y: before.y });
    store.update(id, { subOrder: before.subOrder, subPlaced: before.subPlaced }, { quiet: true });
  });
}

function renderCardSubtasks(el, task, show) {
  const box = el.querySelector(".card-subtasks");
  box.hidden = !show;
  if (!show) { el.classList.remove("subtasks-open", "subtasks-as-nodes"); return; }
  const items = subtaskItems(store, task.id);
  const done = items.filter((item) => item.done).length;
  const asNodes = task.subtaskView === "nodes";
  const open = openSubtasks.has(task.id) && !asNodes;
  el.classList.toggle("subtasks-as-nodes", asNodes);
  const viewButton = box.querySelector(".subtask-view");
  viewButton.title = asNodes ? "Fold the subtasks back into this card" : "Show the subtasks as their own notes on the canvas";
  viewButton.setAttribute("aria-label", viewButton.title);
  viewButton.setAttribute("aria-pressed", String(asNodes));
  const toggle = box.querySelector(".subtask-toggle");
  el.classList.toggle("subtasks-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  toggle.title = asNodes ? "Subtasks are on the canvas" : open ? "Hide subtasks" : "Show subtasks";
  toggle.setAttribute("aria-label", `${done} of ${items.length} subtasks done. ${open ? "Hide" : "Show"} subtasks`);
  toggle.style.setProperty("--fraction", `${done * 100 / items.length}%`);
  toggle.classList.toggle("all-done", done === items.length);
  setText(box.querySelector(".checklist-count"), `${done}/${items.length}`);
  const list = box.querySelector(".card-subtask-list");
  const signature = open ? JSON.stringify(items) : "";
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.replaceChildren(...(open ? items : []).map((item) => {
    const li = document.createElement("li");
    li.classList.toggle("done", item.done);
    li.dataset.subtaskRow = item.id;
    li.title = "Drag out onto the canvas to make it a note of its own, or onto another task";
    const tick = document.createElement("button");
    tick.type = "button";
    tick.className = "card-subtask-check";
    tick.dataset.subtask = item.id;
    tick.setAttribute("role", "checkbox");
    tick.setAttribute("aria-checked", String(item.done));
    tick.title = item.done ? "Mark as not done" : "Mark as done";
    const label = document.createElement("span");
    label.textContent = item.title || "Untitled subtask";
    tick.setAttribute("aria-label", label.textContent);
    li.append(tick, label);
    if (item.count) li.append(Object.assign(document.createElement("small"), { className: "card-subtask-count", textContent: item.count }));
    return li;
  }));
}

function badge(container, text, cls = "") {
  const b = document.createElement("span");
  b.className = `badge ${cls}`;
  b.textContent = text;
  container.appendChild(b);
}

function paint(el, task, autoHue) {
  const c = COLOR_BY_KEY[task.color];
  el.style.setProperty("--hue", String(c ? c.hue : autoHue));
  el.style.setProperty("--sat", `${c ? c.sat : 92}%`);
}

const COUNTER_UNITS = { today: "today", week: "this week", total: "in total" };
function renderCounter(task, el, time) {
  const counter = task.counter;
  const stats = counterStats(counter, store.tallyFor(task.id), time);
  const shown = counter.show;
  setText(el.querySelector(".counter-value"), stats[shown].toLocaleString());
  setText(el.querySelector(".counter-unit"), shown === "streak" ? (stats.streak === 1 ? "day in a row" : "days in a row") : COUNTER_UNITS[shown]);
  const chips = [
    ["today", "Today", stats.today], ["week", "Week", stats.week],
    ["streak", "Streak", `${stats.streak}d`], ["total", "Total", stats.total],
  ].filter(([key]) => key !== shown);
  const goalText = stats.goal ? `${stats.goalValue.toLocaleString()} / ${stats.goal.toLocaleString()} ${({ day: "today", week: "this week", total: "total" })[counter.goalPeriod]}` : "";
  const sig = JSON.stringify([chips, goalText]);
  const box = el.querySelector(".counter-stats");
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    box.textContent = "";
    if (goalText) box.append(Object.assign(document.createElement("span"), { className: "counter-goal", textContent: goalText }));
    for (const [key, label, value] of chips) {
      const chip = document.createElement("span");
      chip.className = `counter-chip chip-${key}`;
      chip.append(`${label} `, Object.assign(document.createElement("b"), { textContent: typeof value === "number" ? value.toLocaleString() : value }));
      box.append(chip);
    }
  }
  el.classList.toggle("has-goal", !!stats.goal);
  el.classList.toggle("goal-met", stats.progress === 1);
  el.style.setProperty("--progress", String(Math.round((stats.progress ?? 0) * 100)));
  el.querySelector('[data-counter-action="minus"]').disabled = stats.total <= 0 && stats.today <= 0;
}

function renderTimer(task, el, time) {
  const timer = task.timer;
  const reading = timerReading(timer, time);
  const value = el.querySelector(".timer-value");
  setText(value, timerText(timer.mode, reading.value));
  const label = task.title || "Timer";
  if (value.getAttribute("aria-label") !== label) value.setAttribute("aria-label", label);
  const state = reading.finished ? "finished" : reading.running ? "running" : "paused";
  if (el.dataset.timerState !== state) el.dataset.timerState = state;
  setText(el.querySelector('[data-timer-action="toggle"]'),
    reading.finished ? "Restart" : reading.running ? "Pause" : timer.elapsedMs ? "Resume" : "Start");
  el.querySelector('[data-timer-action="reset"]').disabled = timer.startedAt === null && timer.elapsedMs === 0;
  if (reading.running) liveTimers.set(task.id, el);
  else liveTimers.delete(task.id);
}

/** Summary and growth include tasks on every level of the sub-canvas. */
function canvasStats(id, t) {
  let open = 0, done = 0, overdue = 0, maxScale = 1, maxUrgency = 0;
  for (const k of store.descendants(id)) {
    if (isTask(k)) {
      if (k.completedAt || rel.coveredBy(k)) { done++; continue; }
      open++;
      const g = growthOf(k, t, growthSettings);
      if (g.overdue) overdue++;
      maxScale = Math.max(maxScale, g.scale);
      maxUrgency = Math.max(maxUrgency, g.urgency);
    }
  }
  return { open, done, overdue, scale: Math.min(2.2, 1 + (maxScale - 1) * 0.6), hue: Math.round(50 - 50 * maxUrgency) };
}

function renderMiniature(el, id) {
  const cards = store.board.tasks.filter((card) =>
    (card.canvasId ?? null) === id && !(card.kind === "canvas" && card.workspace && !card.canvasId) && !(card.parentId && store.foldedInto(card)));
  const workspace = getWorkspace(id);
  const settingsForPreview = workspace && workspace.id !== getWorkspace()?.id
    ? { ...GROWTH, ...settings.get(`canvas:${workspace.id}:growth`, {}) } : growthSettings;
  const boxes = cards.map((card) => {
    const g = isTask(card) ? growthOf(card, now(), settingsForPreview) : { scale: 1, hue: 50 };
    const label = card.kind === "label";
    const style = card.kind === "task" ? noteStyle(card.noteStyle) : null;
    const w = label ? Math.min(600, (card.title?.length || 1) * 15)
      : (card.w || (style === "document" ? 370 : style === "circle" ? 200 : card.kind === "timer" || card.kind === "counter" ? 200 : 190)) * g.scale;
    const h = label ? (card.fontSize || 26) * 1.25 : style === "circle" ? w
      : (card.h || (style === "document" ? 280 : card.kind === "timer" ? 120 : card.kind === "counter" ? 190 : 72)) * g.scale;
    const colour = COLOR_BY_KEY[card.color];
    const hue = colour?.hue ?? g.hue, sat = Math.min(85, colour?.sat ?? 80);
    const base = { card: 190, sticky: 190, circle: 200 }[style];
    const fs = base && card.w ? Math.min(4, Math.max(.8, (card.w / base) ** .85)) : 1;
    return { card, style, left: card.x - w / 2, top: card.y - h / 2, w, h, scale: g.scale, fs,
      accent: ["canvas", "timer", "counter"].includes(card.kind) ? "var(--accent)" : `hsl(${hue} ${sat}% ${style === "sticky" ? 80 : 62}%)` };
  });
  const ids = new Set(cards.map((card) => card.id));
  const lines = store.board.links.filter((l) => l.type !== "attachment" && ids.has(l.from) && ids.has(l.to));
  const signature = JSON.stringify([boxes.map(({ card, ...box }) => [card.title, card.kind, card.completedAt, card.noteStyle, box]),
    lines.map((l) => [l.from, l.to])]);
  if (el.dataset.signature === signature) return;
  el.dataset.signature = signature;
  el.setAttribute("aria-hidden", "true");
  el.replaceChildren();
  if (!boxes.length) {
    const empty = document.createElement("span");
    empty.className = "mini-empty";
    empty.textContent = "Empty canvas";
    el.append(empty);
    return;
  }
  // A zoomed-out picture of the whole canvas, fitted to the preview whatever its size.
  const pad = 40;
  let left = Math.min(...boxes.map((b) => b.left)) - pad;
  let top = Math.min(...boxes.map((b) => b.top)) - pad;
  let width = Math.max(...boxes.map((b) => b.left + b.w)) + pad - left;
  let height = Math.max(...boxes.map((b) => b.top + b.h)) + pad - top;
  const minWidth = 900, minHeight = 450; // a lone card shouldn't fill the whole preview
  if (width < minWidth) { left -= (minWidth - width) / 2; width = minWidth; }
  if (height < minHeight) { top -= (minHeight - height) / 2; height = minHeight; }
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, attrs) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  };
  const svg = make("svg", { class: "mini-svg", viewBox: `${left} ${top} ${width} ${height}`, preserveAspectRatio: "xMidYMid meet" });
  const byId = new Map(boxes.map((b) => [b.card.id, b]));
  for (const link of lines) {
    const a = byId.get(link.from), b = byId.get(link.to);
    const x1 = a.left + a.w / 2, y1 = a.top + a.h / 2, x2 = b.left + b.w / 2, y2 = b.top + b.h / 2;
    svg.append(make("path", { class: "mini-link", d: `M${x1} ${y1} C${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}` }));
  }
  for (const box of boxes) {
    const { card } = box;
    const g = make("g", { class: `mini-item mini-${card.kind}${card.completedAt ? " mini-done" : ""}` });
    if (box.style) g.dataset.noteStyle = box.style;
    g.style.setProperty("--mini-color", box.accent);
    const r = box.style === "circle" ? box.w / 2 : Math.min(16 * box.scale, box.h / 2);
    if (card.kind !== "label") {
      if (card.kind === "canvas") {
        g.append(make("rect", { class: "mini-stack", x: box.left + 12, y: box.top + 12, width: box.w, height: box.h, rx: r }));
      }
      g.append(make("rect", { class: "mini-body", x: box.left, y: box.top, width: box.w, height: box.h, rx: r }));
      if (box.style !== "sticky" && box.style !== "circle" && card.kind !== "image") {
        g.append(make("rect", { class: "mini-edge", x: box.left - 1, y: box.top + 14 * box.scale, width: 5 * box.scale, height: Math.max(4, box.h - 28 * box.scale), rx: 2 * box.scale }));
      }
    }
    const fontSize = card.kind === "label" ? (card.fontSize || 26) : 15 * box.scale * (box.fs || 1);
    const title = (card.title || "").trim();
    if (title && card.kind !== "image") {
      const inner = card.kind === "label" ? 1e9 : box.w - (box.style === "circle" ? box.w * .3 : 30 * box.scale);
      const perLine = Math.max(4, Math.floor(inner / (fontSize * .56)));
      const maxLines = card.kind === "label" ? 1 : Math.max(1, Math.min(3, Math.floor((box.h - 20 * box.scale) / (fontSize * 1.3))));
      const words = title.split(/\s+/);
      const rows = [""];
      for (const word of words) {
        const next = rows.at(-1) ? `${rows.at(-1)} ${word}` : word;
        if (next.length <= perLine || !rows.at(-1)) rows[rows.length - 1] = next.slice(0, perLine);
        else rows.push(word.slice(0, perLine));
      }
      if (rows.length > maxLines) { rows.length = maxLines; rows[maxLines - 1] = `${rows[maxLines - 1].slice(0, perLine - 1)}…`; }
      const centred = box.style === "circle";
      const x = centred ? box.left + box.w / 2 : card.kind === "label" ? box.left : box.left + (box.style === "sticky" ? 14 : 16) * box.scale;
      const y0 = centred ? box.top + box.h / 2 - (rows.length - 1) * fontSize * .65 : card.kind === "label" ? box.top + fontSize : box.top + 14 * box.scale + fontSize;
      const text = make("text", { class: "mini-title", x, y: y0, "font-size": fontSize, "text-anchor": centred ? "middle" : "start" });
      rows.forEach((row, i) => {
        const span = make("tspan", { x, dy: i ? fontSize * 1.3 : 0 });
        span.textContent = row;
        text.append(span);
      });
      g.append(text);
    }
    svg.append(g);
  }
  el.append(svg);
}

function renderCard(task, el, i, t) {
  const editing = task.id === editingId;
  if (drag?.el !== el || !drag.moved) {
    el.style.left = `${task.x}px`;
    el.style.top = `${task.y}px`;
  }
  el.style.zIndex = String(i + 1);
  el.classList.toggle("selected", task.id === selectedId);
  const title = el.querySelector(".title");

  if (task.kind === "task") {
    el.dataset.noteStyle = noteStyle(task.noteStyle);
    if (drag?.kind !== "resize" || drag.id !== task.id) {
      setNoteSize(el, task.w, task.h);
      el.classList.toggle("sized", Number.isFinite(task.w) || Number.isFinite(task.h));
    }
  }
  if (task.kind === "label") {
    if (drag?.kind !== "resize" || drag.id !== task.id) {
      el.style.setProperty("--label-size", `${task.fontSize || Math.round((task.h || 72) / 2.8)}px`);
    }
    if (!editing) {
      setText(title, task.title || "Label");
      title.classList.toggle("placeholder", !task.title);
    }
  } else if (task.kind === "timer") {
    if (!editing) {
      setText(title, task.title || "Timer");
      title.classList.toggle("placeholder", !task.title);
    }
    renderTimer(task, el, t);
  } else if (task.kind === "counter") {
    if (!editing) {
      setText(title, task.title || "Counter");
      title.classList.toggle("placeholder", !task.title);
    }
    renderCounter(task, el, t);
  } else if (task.kind === "task") {
    const active = isTask(task);
    el.classList.toggle("plain-note", !active);
    const covered = active && rel.coveredBy(task);
    let g = active ? growthOf(task, t, growthSettings) : { scale: 1, hue: 50, overdue: false };
    if (covered) g = { ...g, scale: 1, overdue: false };
    el.style.setProperty("--s", g.scale.toFixed(3));
    paint(el, task, g.hue);
    el.classList.toggle("done", active && !!task.completedAt);
    el.classList.toggle("covered", !!covered);
    el.classList.toggle("overdue", g.overdue);
    if (!editing) {
      setText(title, task.title || "Untitled");
      title.classList.toggle("placeholder", !task.title);
      setText(el.querySelector(".notes"), task.notes);
    }
    const repeat = active && task.repeat ? `↻ ${repeatLabel(task.repeat)}` : "";
    const meta = !active ? "" : task.completedAt
      ? (repeat && task.due ? `${repeat} · done, back ${formatDate(task.due)}` : "Done")
      : covered ? `Covered by “${covered.title || "Untitled"}”` : [repeat, dueText(task, t)].filter(Boolean).join(" · ");
    setText(el.querySelector(".meta"), meta);
    const check = el.querySelector(".check");
    const hasChecklist = active && store.childrenOf(task.id).length > 0;
    el.classList.toggle("has-checklist", hasChecklist);
    check.hidden = !active || hasChecklist;
    setText(check, task.completedAt ? "✓" : "");
    check.title = task.completedAt ? "Mark not done" : "Mark complete";
    renderCardSubtasks(el, task, hasChecklist);
    const body = el.querySelector(".notes");
    if (el.dataset.noteStyle === "document" && task.notes) {
      body.tabIndex = 0;
      body.setAttribute("role", "region");
      body.setAttribute("aria-label", "Document text");
    } else {
      body.removeAttribute("tabindex");
      body.removeAttribute("role");
      body.removeAttribute("aria-label");
    }

    const badges = el.querySelector(".badges");
    badges.textContent = "";
    const blockers = rel.openBlockers(task.id);
    el.classList.toggle("blocked", !task.completedAt && blockers.length > 0);
    if (!task.completedAt && blockers.length) {
      badge(badges, `🔒 Waiting on ${blockers.length === 1 ? `“${blockers[0].title || "Untitled"}”` : `${blockers.length} tasks`}`, "badge-blocked");
    }
    const p = rel.progress(task.id);
    if (p) badge(badges, `✓ ${p.done}/${p.total} subtasks`, p.done === p.total ? "badge-complete" : "");
    if (task.source) badge(badges, task.source);
  } else if (task.kind === "canvas") {
    renderMiniature(el.querySelector(".canvas-miniature"), task.id);
    const s = canvasStats(task.id, t);
    el.style.setProperty("--s", s.scale.toFixed(3));
    paint(el, task, s.hue);
    if (!editing) {
      setText(title, task.title || "Untitled canvas");
      title.classList.toggle("placeholder", !task.title);
    }
    const parts = [];
    if (s.open) parts.push(`${s.open} open`);
    if (s.done) parts.push(`${s.done} done`);
    if (s.overdue) parts.push(`${s.overdue} overdue`);
    setText(el.querySelector(".meta"), parts.join(" · ") || "Empty");
  } else if (task.kind === "image") {
    el.style.setProperty("--w", String(task.w || 260));
    if (!editing) setText(title, task.title || "");
    if (el.dataset.loaded !== task.attachmentId) {
      el.dataset.loaded = task.attachmentId || "";
      imageUrl(task.attachmentId, task.mime).then((url) => {
        el.classList.toggle("missing", !url);
        if (url) el.querySelector("img").src = url;
        links.renderLinksSoon();
      }).catch((error) => {
        delete el.dataset.loaded;
        el.classList.add("missing");
        console.warn("Could not load canvas image", error);
      });
    }
  } else if (task.kind === "file") {
    setText(el.querySelector(".file-icon"), fileIcon(task.title));
    if (!editing) setText(title, task.title || "File");
    setText(el.querySelector(".meta"), `${formatSize(task.size)} · double-click to open`);
  }

  for (const fn of decorators) {
    try { fn(task, el); } catch (e) { console.error(e); }
  }
}

function render() {
  document.body.classList.toggle("dashboard-active", dashboardOpen);
  dashboard.hidden = !dashboardOpen;
  canvas.hidden = dashboardOpen;
  if (dashboardOpen) {
    liveTimers.clear();
    hint.hidden = true;
    panel.hidden = true;
    panelScrim.hidden = true;
    editorOpen = false;
    document.body.classList.remove("editor-open");
    renderDashboard(app, dashboard);
    return;
  }
  if (currentCanvas && store.get(currentCanvas)?.kind !== "canvas") {
    openDashboard();
    return;
  }
  if (selectedId && (!store.get(selectedId) || !isVisible(store.get(selectedId)))) selectedId = null;
  if (editingId && (!store.get(editingId) || !isVisible(store.get(editingId)))) stopEdit({ silent: true });
  rel = links.computeRelations();
  const t = now();
  const seen = new Set();
  store.board.tasks.forEach((task, i) => {
    if (!isVisible(task)) return;
    seen.add(task.id);
    let el = els.get(task.id);
    if (el && el.dataset.kind !== task.kind) {
      cardResize.unobserve(el);
      el.remove();
      el = null;
    }
    if (!el) {
      el = createCardEl(task);
      els.set(task.id, el);
      world.appendChild(el);
      cardResize.observe(el);
    }
    renderCard(task, el, i, t);
    if (task.kind === "task") fitTitle(el);
    setCardDetail(el);
  });
  for (const [id, el] of els) {
    if (!seen.has(id)) {
      cardResize.unobserve(el);
      el.remove();
      els.delete(id);
      liveTimers.delete(id);
    }
  }
  hint.hidden = store.board.tasks.some((x) => (x.canvasId ?? null) === currentCanvas && !x.workspace);
  hint.textContent = currentCanvas
    ? "This canvas is empty. Double-click to add a note, or drag cards onto its card from the canvas above."
    : "Double-click anywhere to add a note";
  links.renderLinks();
  // Subtask notes that arrived stacked on their parent (new, converted or synced) get laid out.
  for (const p of store.board.tasks) {
    if (p.subtaskView !== "nodes" || !els.has(p.id) || drag) continue;
    if (store.childrenOf(p.id).some((k) => !k.subPlaced && k.x === p.x && k.y === p.y && els.has(k.id))) {
      requestAnimationFrame(() => layoutSubtasks(p.id));
    }
  }
  renderCrumbs();
  renderFilters();
  updatePanel();
}

// ---------- Colour filters ----------
function swatchCss(key) {
  const c = COLOR_BY_KEY[key];
  return c ? `hsl(${c.hue} ${c.sat}% 72%)` : "linear-gradient(135deg, hsl(50 92% 72%), hsl(0 85% 68%))";
}

function renderFilters() {
  const counts = new Map();
  for (const t of store.board.tasks) {
    if ((t.canvasId ?? null) !== currentCanvas || !colorable(t)) continue;
    counts.set(colorKey(t), (counts.get(colorKey(t)) || 0) + 1);
  }
  const anyHidden = [...counts.keys()].some((k) => hiddenColors.has(k));
  const show = counts.size >= 2 || anyHidden;
  filterBar.hidden = !show;
  if (!show) return;
  const keys = [AUTO, ...COLORS.map((c) => c.key)].filter((k) => counts.has(k));
  const sig = keys.map((k) => `${k}:${counts.get(k)}:${hiddenColors.has(k)}`).join("|");
  if (filterBar.dataset.sig === sig) return;
  filterBar.dataset.sig = sig;
  filterBar.textContent = "";
  filterBar.appendChild(Object.assign(document.createElement("span"), { className: "filter-label", textContent: "Colours" }));
  for (const k of keys) {
    const b = document.createElement("button");
    const off = hiddenColors.has(k);
    b.className = `color-chip${off ? " off" : ""}`;
    const label = k === AUTO ? "Auto (by urgency)" : COLOR_BY_KEY[k].label;
    b.title = `${off ? "Show" : "Hide"} ${label.toLowerCase()} cards`;
    b.innerHTML = `<span class="dot"></span><span class="count"></span>`;
    b.querySelector(".dot").style.background = swatchCss(k);
    b.querySelector(".count").textContent = String(counts.get(k));
    b.addEventListener("click", () => {
      if (hiddenColors.has(k)) hiddenColors.delete(k); else hiddenColors.add(k);
      canvasSettings.set("hiddenColors", [...hiddenColors]);
      if (selectedId && hiddenColors.has(colorKey(store.get(selectedId) || {}))) selectedId = null;
      render();
    });
    filterBar.appendChild(b);
  }
  if (anyHidden) {
    const all = document.createElement("button");
    all.className = "ghost small";
    all.textContent = "Show all";
    all.addEventListener("click", () => {
      hiddenColors.clear();
      canvasSettings.set("hiddenColors", []);
      render();
    });
    filterBar.appendChild(all);
  }
}

function setColor(id, key) {
  store.update(id, { color: key === AUTO ? null : key });
  render();
}

function colorSwatches(task) {
  return [AUTO, ...COLORS.map((c) => c.key)].map((k) => ({
    key: k,
    label: k === AUTO ? "Auto (changes with urgency)" : COLOR_BY_KEY[k].label,
    css: swatchCss(k),
    checked: colorKey(task) === k,
  }));
}

// ---------- Selection & side panel ----------
function select(id) {
  if (selectedId && selectedId !== id) removeIfEmpty(selectedId);
  if (editingId && editingId !== id) stopEdit({ silent: true });
  if (id !== selectedId) editorOpen = false;
  selectedId = id;
  if (id) store.bringToFront(id);
  render();
}

/** Open the focus editor for an element. `focus` is an element in the editor to focus, if any. */
function openEditor(id, focus = null) {
  if (!store.get(id)) return;
  if (editingId) stopEdit({ silent: true });
  select(id);
  editorOpen = true;
  render();
  requestAnimationFrame(() => (focus || panel.querySelector("#btn-close-editor"))?.focus({ preventScroll: true }));
}

function closeEditor() {
  if (!editorOpen) return;
  editorOpen = false;
  render();
  if (selectedId && els.get(selectedId)) els.get(selectedId).focus?.({ preventScroll: true });
}

function removeIfEmpty(id) {
  const t = store.get(id);
  if (t && (t.kind === "task" || t.kind === "label") && id !== editingId && !t.title.trim() && !t.notes.trim() && !t.due && !store.childrenOf(id).length && !t.parentId && !t.webLinks?.length) {
    if (store.board.links.some((l) => l.type === "attachment" && (l.from === id || l.to === id))) return;
    const linked = store.board.links.filter((l) => l.from === id || l.to === id).map((l) => l.id);
    store.removeMany({ taskIds: [id] });
    // Never synced, so no need for tombstones.
    delete store.board.deleted[id];
    for (const l of linked) delete store.board.deleted[l];
  }
}

function relativeAge(iso) {
  const days = Math.floor((Date.now() - Date.parse(iso)) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

function updatePanel() {
  const task = selectedId && store.get(selectedId);
  const show = !!task && editorOpen;
  if (panel.hidden === show) {
    panel.hidden = !show;
    panelScrim.hidden = !show;
    document.body.classList.toggle("editor-open", show);
  }
  if (!show) { panelTaskId = null; return; }
  const active = isTask(task);
  panel.dataset.kind = task.kind;
  panel.dataset.taskMode = String(active);
  const subtasks = task.kind === "task" ? store.childrenOf(task.id) : [];
  panel.dataset.hasChecklist = String(active && subtasks.length > 0);
  const parentTask = store.get(task.parentId);
  parentLink.hidden = !parentTask;
  if (parentTask) setText(parentLink, `↑ Subtask of “${parentTask.title || "Untitled"}”`);
  for (const b of viewSwitch.querySelectorAll("button")) {
    b.setAttribute("aria-pressed", String((task.subtaskView === "nodes" ? "nodes" : "list") === b.dataset.view));
  }
  viewSwitch.hidden = !subtasks.length;
  taskMode.checked = active;
  setText(editorHeading, task.kind === "task" ? (active ? "Task" : "Note") :
    ({ canvas: "Sub-canvas", label: "Label", timer: "Timer", counter: "Counter", image: "Image", file: "File" })[task.kind]);
  // Refresh fields on a new selection, or when something else changed them (never while typing in them).
  const fresh = panelTaskId !== task.id;
  if (fresh) {
    webLinkInput.value = "";
    editorScroll.scrollTop = 0;
  }
  updateChecklist(task, fresh);
  if (task.kind === "task") {
    styleInput.value = noteStyle(task.noteStyle);
    const total = subtasks.length;
    const done = subtasks.filter((k) => k.completedAt).length;
    setText(checklistProgress, total ? `${done} of ${total} done` : "");
    checklistMeter.hidden = !total;
    checklistMeter.style.setProperty("--fraction", `${total ? done * 100 / total : 0}%`);
  }
  if (task.kind === "timer") {
    const { mode, limit } = task.timer;
    timerMode.value = mode;
    timerLimitField.hidden = mode === "elapsed";
    setText(timerLimitLabel, mode === "count-up" ? "Target number" : mode === "count-down" ? "Starting number" : "Duration in seconds");
    if (fresh || document.activeElement !== timerLimit) timerLimit.value = String(limit);
  }
  if (task.kind === "task") {
    renderNoteAttachments(task);
    const rule = task.repeat;
    repeatInput.value = rule?.every || "";
    repeatNField.hidden = rule?.every !== "days";
    if (rule?.every === "days" && document.activeElement !== repeatN) repeatN.value = String(rule.n);
    setText(repeatInfo, !rule ? "" : `${task.repeatCount ? `Done ${task.repeatCount} time${task.repeatCount === 1 ? "" : "s"} so far. ` : ""}When you complete it, it comes back unticked on the next due day.`);
  }
  for (const hook of panelHooks) {
    try { hook(task, fresh); } catch (e) { console.warn(e); }
  }
  if (fresh || (document.activeElement !== fTitle && fTitle.value !== task.title)) fTitle.value = task.title;
  if (fresh || (document.activeElement !== fNotes && fNotes.value !== task.notes)) fNotes.value = task.notes;
  panelTaskId = task.id;
  if (document.activeElement !== fDue) fDue.value = task.due || "";
  clearDueButton.disabled = !task.due;
  fTitle.placeholder = task.kind === "canvas" ? "Canvas name" : task.kind === "label" ? "Label text" : task.kind === "timer" ? "Timer label" : isTask(task) ? "What needs doing?" : task.kind === "task" ? "Note title" : "Name";

  // Colour swatches
  const sig = `${task.id}:${colorKey(task)}`;
  if (fColors.dataset.sig !== sig) {
    fColors.dataset.sig = sig;
    fColors.textContent = "";
    for (const s of colorSwatches(task)) {
      const b = document.createElement("button");
      b.className = `swatch${s.checked ? " checked" : ""}`;
      b.title = s.label;
      b.setAttribute("aria-pressed", String(s.checked));
      b.style.background = s.css;
      b.addEventListener("click", () => setColor(task.id, s.key));
      fColors.appendChild(b);
    }
  }

  const time = now();
  const g = active && growthOf(task, time, growthSettings);
  const blockers = active ? rel.openBlockers(task.id).length : 0;
  setText(editorStatus, task.completedAt ? "Completed" : blockers ? "Waiting on a dependency" : dueText(task, time) || "Open");
  editorStatus.dataset.state = task.completedAt ? "completed" : blockers || g?.overdue ? "attention" : "open";
  const bits = [`Created ${relativeAge(task.createdAt)}`];
  if (active) bits.push(task.completedAt ? `completed ${relativeAge(task.completedAt)}` : `size ${g.scale.toFixed(1)}×`);
  if (task.kind === "image" || task.kind === "file") bits.push(formatSize(task.size));
  if (task.source) bits.push(`imported from ${task.source}`);
  const linkCount = store.board.links.filter((l) => l.from === task.id || l.to === task.id).length;
  if (linkCount) bits.push(`${linkCount} link${linkCount === 1 ? "" : "s"}`);
  if (blockers) bits.push(`waits on ${blockers}`);
  fInfo.textContent = bits.join(" · ");
  setText(btnComplete, task.completedAt ? "Mark not done" : "Mark complete");
  setText(btnOpen, task.kind === "canvas" ? "Open canvas" : "Open file");
}

function renderNoteAttachments(note) {
  const files = store.board.links.flatMap((link) => {
    const otherId = link.from === note.id ? link.to : link.to === note.id ? link.from : null;
    const other = otherId && store.get(otherId);
    return other?.attachmentId ? [[link, other]] : [];
  });
  const urls = note.webLinks || [];
  const signature = JSON.stringify([note.id, urls, files.map(([link, file]) => [link.id, file.title])]);
  if (signature === noteAttachments.dataset.signature) return;
  noteAttachments.dataset.signature = signature;
  noteAttachments.replaceChildren();

  function addRow(title, open, remove) {
    const item = document.createElement("li");
    const name = document.createElement("button");
    name.className = "ghost attachment-name";
    name.textContent = title;
    name.title = title;
    name.addEventListener("click", open);
    const detach = document.createElement("button");
    detach.className = "ghost small";
    detach.textContent = "Remove";
    detach.setAttribute("aria-label", `Remove ${title}`);
    detach.addEventListener("click", remove);
    item.append(name, detach);
    noteAttachments.appendChild(item);
  }

  for (const url of urls) {
    addRow(url, () => Promise.resolve(openUrl(url)).catch((error) => toast(String(error))), () => {
      const current = store.get(note.id);
      if (current) store.update(note.id, { webLinks: (current.webLinks || []).filter((link) => link !== url) });
      render();
    });
  }
  for (const [link, file] of files) {
    addRow(file.title || "File", () => openElement(file.id), () => removeLink(link.id));
  }
}

taskMode.addEventListener("change", () => {
  if (store.get(selectedId)?.kind !== "task") return;
  store.update(selectedId, { taskMode: taskMode.checked });
  render();
});
styleInput.addEventListener("change", () => {
  if (store.get(selectedId)?.kind !== "task") return;
  store.update(selectedId, { noteStyle: noteStyle(styleInput.value) });
  render();
});
function configureTimer(patch) {
  const task = store.get(selectedId);
  if (task?.kind !== "timer") return;
  store.update(task.id, { timer: normalizeTimer({ ...task.timer, ...patch, elapsedMs: 0, startedAt: null }) });
  render();
}
timerMode.addEventListener("change", () => configureTimer({ mode: timerMode.value }));
timerLimit.addEventListener("change", () => {
  if (timerLimit.value && timerLimit.validity.valid) configureTimer({ limit: timerLimit.valueAsNumber });
  else timerLimit.value = store.get(selectedId)?.timer?.limit ?? "";
});
$("#f-link-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const note = store.get(selectedId);
  const url = webLink(webLinkInput.value);
  if (note?.kind !== "task") return;
  if (!url) return toast("Enter a valid HTTP or HTTPS link.");
  store.update(note.id, { webLinks: [...new Set([...(note.webLinks || []), url])] });
  webLinkInput.value = "";
  render();
});
$("#btn-attach-file").addEventListener("click", async () => {
  const note = store.get(selectedId);
  if (note?.kind !== "task") return;
  const position = spotBeside(note.id, "right");
  const file = await pickFile();
  if (file && store.get(note.id)) {
    await addFilesAt([file], position, note.id, note.canvasId, { attachment: true });
  }
});

fTitle.addEventListener("input", () => { store.update(selectedId, { title: fTitle.value }); render(); });
fNotes.addEventListener("input", () => { store.update(selectedId, { notes: fNotes.value }); render(); });
function setRepeat() {
  const task = store.get(selectedId);
  if (!isTask(task)) return;
  const repeat = normalizeRepeat({ every: repeatInput.value, n: repeatN.valueAsNumber || task.repeat?.n || 2 });
  store.update(task.id, { repeat, ...(repeat && !task.due ? { due: todayIso() } : {}), ...(repeat ? {} : { repeatUndo: null }) });
  render();
}
repeatInput.addEventListener("change", setRepeat);
parentLink.addEventListener("click", () => { const id = store.get(selectedId)?.parentId; if (id) openEditor(id); });
viewSwitch.addEventListener("click", (e) => {
  const view = e.target.closest("button[data-view]")?.dataset.view;
  if (view && selectedId) { setSubtaskView(selectedId, view); render(); }
});
repeatN.addEventListener("change", () => { if (repeatN.validity.valid && repeatN.value) setRepeat(); });

fDue.addEventListener("change", () => { store.update(selectedId, { due: fDue.value || null }); render(); });
clearDueButton.addEventListener("click", () => { store.update(selectedId, { due: null }); render(); });
for (const button of panel.querySelectorAll("[data-due-offset]")) {
  button.addEventListener("click", () => {
    if (!isTask(store.get(selectedId))) return;
    const date = new Date();
    date.setDate(date.getDate() + Number(button.dataset.dueOffset));
    const due = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((value) => String(value).padStart(2, "0")).join("-");
    store.update(selectedId, { due });
    render();
  });
}
$("#btn-close-editor").addEventListener("click", closeEditor);
panelScrim.addEventListener("pointerdown", (e) => { e.preventDefault(); closeEditor(); });
$("#btn-expand-notes").addEventListener("click", () => {
  const note = store.get(selectedId);
  if (note?.kind !== "task") return;
  stopEdit();
  const textarea = document.createElement("textarea");
  textarea.value = note.notes;
  textarea.placeholder = "Write your notes…";
  textarea.setAttribute("aria-label", "Notes");
  const modal = openModal("Edit notes", textarea, { onClose: () => {
    if (selectedId === note.id) $("#btn-expand-notes").focus();
  } });
  modal.el.classList.add("note-writing-modal");
  textarea.addEventListener("input", () => {
    store.update(note.id, { notes: textarea.value });
    render();
  });
  textarea.focus();
});
btnComplete.addEventListener("click", () => toggleComplete(selectedId));
btnOpen.addEventListener("click", () => openElement(selectedId));
$("#btn-delete").addEventListener("click", () => deleteTask(selectedId));

// ---------- Inline editing on the card ----------
const EDIT_MODE = (() => {
  const d = document.createElement("div");
  d.contentEditable = "plaintext-only";
  return d.contentEditable === "plaintext-only" ? "plaintext-only" : "true";
})();

function placeCaretAtEnd(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function readText(node) {
  return node.innerText.replace(/\r/g, "").replace(/\n$/, "");
}

function startEdit(id, field = "title") {
  const task = store.get(id);
  if (!task) return;
  if (selectedId !== id) select(id);
  if (editingId && editingId !== id) stopEdit({ silent: true });
  const el = els.get(id);
  if (!el) return;
  const bounds = el.getBoundingClientRect();
  const view = viewRect();
  if (bounds.right > view.right - 10 || bounds.left < view.left || bounds.top < view.top || bounds.bottom > view.bottom) focusTask(id);
  editingId = id;
  el.classList.add("editing");
  const titleEl = el.querySelector(".title");
  const notesEl = el.querySelector(".notes");
  titleEl.classList.remove("placeholder");
  titleEl.textContent = task.title;
  titleEl.contentEditable = EDIT_MODE;
  titleEl.dataset.placeholder = fTitle.placeholder;
  if (notesEl) {
    notesEl.textContent = task.notes;
    notesEl.contentEditable = EDIT_MODE;
    notesEl.dataset.placeholder = "Notes… (Tab)";
  }
  const target = field === "notes" && notesEl ? notesEl : titleEl;
  target.focus();
  placeCaretAtEnd(target);
  links.renderLinksSoon();
}

function stopEdit({ silent = false } = {}) {
  if (!editingId) return;
  const el = els.get(editingId);
  editingId = null;
  if (el) {
    el.classList.remove("editing");
    for (const f of el.querySelectorAll("[contenteditable]")) f.removeAttribute("contenteditable");
    if (el.contains(document.activeElement)) document.activeElement.blur();
  }
  if (!silent) render();
}

world.addEventListener("input", (e) => {
  const card = e.target.closest?.(".card");
  if (!card || card.dataset.id !== editingId) return;
  const field = e.target.classList.contains("notes") ? "notes" : "title";
  store.update(editingId, { [field]: readText(e.target) });
  updatePanel();
  links.renderLinksSoon();
});

world.addEventListener("keydown", (e) => {
  const card = e.target.closest?.(".card");
  if (!card || card.dataset.id !== editingId) return;
  const inTitle = e.target.classList.contains("title");
  const notesEl = card.querySelector(".notes");
  if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
    e.preventDefault(); e.stopPropagation(); stopEdit();
  } else if (inTitle && e.key === "Enter" && !e.shiftKey) {
    e.preventDefault(); e.stopPropagation(); stopEdit();
  } else if (e.key === "Tab" && notesEl) {
    e.preventDefault(); e.stopPropagation();
    const target = inTitle ? notesEl : card.querySelector(".title");
    target.focus();
    placeCaretAtEnd(target);
  }
});

world.addEventListener("focusout", (e) => {
  const card = e.target.closest?.(".card");
  if (!card || card.dataset.id !== editingId) return;
  if (e.relatedTarget && card.contains(e.relatedTarget)) return;
  setTimeout(() => {
    if (editingId === card.dataset.id && !card.contains(document.activeElement)) stopEdit();
  }, 0);
});

// ---------- Element actions ----------
function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : `t-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function createTask({ title = "", notes = "", due = null, x, y, completedAt = null, kind = "task", color = null, canvasId = currentCanvas, ...extra } = {}) {
  if (x === undefined || y === undefined) ({ x, y } = viewCenterWorld());
  // Nudge so new cards don't land exactly on top of each other.
  while (store.board.tasks.some((t) => (t.canvasId ?? null) === canvasId && Math.abs(t.x - x) < 20 && Math.abs(t.y - y) < 20)) { x += 30; y += 30; }
  const iso = new Date().toISOString();
  const task = {
    ...extra, id: newId(), kind, title, notes, due, color, canvasId,
    x, y, createdAt: iso, updatedAt: iso, completedAt,
  };
  if (kind === "task") task.noteStyle = noteStyle(extra.noteStyle ?? canvasSettings.get("defaultNoteStyle", "card"));
  if (kind === "timer") task.timer = normalizeTimer(extra.timer);
  if (kind === "counter") task.counter = normalizeCounter(extra.counter, iso);
  if (kind === "task" && extra.repeat) task.repeat = normalizeRepeat(extra.repeat);
  store.add(task, { quiet: !!extra.quiet });
  delete task.quiet;
  return task;
}

/** Lay out many new tasks in a tidy grid in empty space. Returns created tasks. */
function addTasks(list) {
  const cols = Math.max(1, Math.min(6, Math.ceil(Math.sqrt(list.length * 1.5))));
  const rows = Math.ceil(list.length / cols);
  const gapX = 230, gapY = 140;
  let cx, top;
  const existing = store.board.tasks.filter((t) => els.has(t.id));
  if (!existing.length) {
    const c = viewCenterWorld();
    cx = c.x;
    top = c.y - ((rows - 1) * gapY) / 2;
  } else {
    let minX = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const t of existing) {
      const el = els.get(t.id);
      minX = Math.min(minX, t.x - el.offsetWidth / 2);
      maxX = Math.max(maxX, t.x + el.offsetWidth / 2);
      maxY = Math.max(maxY, t.y + el.offsetHeight / 2);
    }
    cx = (minX + maxX) / 2;
    top = maxY + 120;
  }
  const created = list.map((item, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    return createTask({ ...item, x: cx + (col - (cols - 1) / 2) * gapX, y: top + row * gapY });
  });
  render();
  return created;
}

/** Create a task and start typing into it straight away. */
function newTaskAt(x, y) {
  const t = createTask({ x, y, taskMode: canvasSettings.get("defaultTaskMode", false) });
  select(t.id);
  startEdit(t.id);
  return t;
}

function toggleComplete(id) {
  const t = store.get(id);
  if (!isTask(t)) return;
  const kids = store.subtreeOf(id);
  if (kids.length) {
    // Ticking a task with subtasks ticks them all (unticking unticks them all), with Undo.
    const before = kids.map((k) => [k.id, k.completedAt]);
    const done = !t.completedAt;
    store.setDone(id, done);
    render();
    setUndo(done ? `Completed “${t.title || "Untitled"}” and its subtasks` : `Reopened the subtasks of “${t.title || "Untitled"}”`, () => {
      for (const [kid, at] of before) if (store.get(kid)) store.update(kid, { completedAt: at }, { quiet: true });
    });
    return;
  }
  store.update(id, { completedAt: t.completedAt ? null : new Date().toISOString() });
  render();
}

async function openElement(id) {
  const t = store.get(id);
  if (!t) return;
  if (t.kind === "canvas") return enterCanvas(t.id);
  if (t.kind === "image" || t.kind === "file") {
    try { await attachments.open(t.attachmentId, t.mime); }
    catch (e) { toast(String(e?.message || e)); }
  }
}

// One level of undo, shared by delete / move / unlink.
let undoFn = null;
function setUndo(message, fn) {
  undoFn = fn;
  toast(message, { action: "Undo", onAction: runUndo });
}
function runUndo() {
  const fn = undoFn;
  undoFn = null;
  if (!fn) return;
  fn();
  hideToast();
  render();
}

function deleteTask(id) {
  const t = store.get(id);
  if (!t) return;
  if (editingId === id) stopEdit({ silent: true });
  if (selectedId === id) selectedId = null;
  const snap = store.remove(id);
  render();
  const inside = snap.tasks.length - 1;
  setUndo(`Deleted “${t.title || "Untitled"}”${inside > 0 ? ` and ${inside} item${inside === 1 ? "" : "s"} inside it` : ""}`, () => {
    store.restoreMany(snap);
    selectedId = id;
  });
}

function removeLink(linkId) {
  const snap = store.removeLink(linkId);
  render();
  setUndo("Link removed", () => store.restoreMany(snap));
}

async function addFilesAt(files, pos, linkFrom = null, destination = currentCanvas, { attachment = false } = {}) {
  let { x, y } = pos;
  let last = null;
  for (const f of files) {
    try {
      const fields = await storeFile(f);
      const source = linkFrom && store.get(linkFrom);
      if (attachment && !source) return;
      if (attachment) destination = source.canvasId;
      const canvasId = store.get(destination)?.kind === "canvas" ? destination : null;
      const t = createTask({ ...fields, x, y, canvasId, w: fields.kind === "image" ? 260 : undefined });
      if (source && (source.canvasId ?? null) === canvasId) links.connect(source.id, t.id, attachment ? "attachment" : "related");
      last = t;
      x += 40; y += 40;
    } catch (e) {
      toast(String(e?.message || e), { ms: 9000 });
    }
  }
  if (!attachment && last && last.canvasId === currentCanvas) select(last.id); else render();
}

// ---------- Toast & modal helpers (shared with feature modules) ----------
let toastTimer = null;
function toast(message, { action, onAction, ms = 6000 } = {}) {
  const el = $("#toast");
  $("#toast-msg").textContent = message;
  const btn = $("#toast-action");
  btn.textContent = action || "";
  btn.onclick = onAction ? () => { onAction(); hideToast(); } : null;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast() { $("#toast").hidden = true; }

/**
 * Open a modal dialog. `content` is an HTMLElement or an HTML string.
 * Returns { el, body, close }. Escape / backdrop click closes it.
 */
function openModal(title, content, { onClose, fullPage = false } = {}) {
  const backdrop = document.createElement("div");
  backdrop.className = fullPage ? "modal-backdrop settings-screen" : "modal-backdrop";
  backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><button class="ghost small modal-close">Close</button><h2></h2><div class="modal-body"></div></div>`;
  const heading = backdrop.querySelector("h2");
  const closeButton = backdrop.querySelector(".modal-close");
  const dialog = backdrop.querySelector(".modal");
  heading.textContent = title;
  heading.id = newId();
  dialog.setAttribute("aria-labelledby", heading.id);
  if (fullPage) {
    const header = document.createElement("header");
    header.className = "settings-header";
    header.append(heading, closeButton);
    dialog.prepend(header);
  }
  const body = backdrop.querySelector(".modal-body");
  if (typeof content === "string") body.innerHTML = content;
  else if (content) body.appendChild(content);
  const background = fullPage ? [dashboard, canvas, hint, toolbar, panel, $("#zoom-controls")] : [];
  const close = () => {
    if (!backdrop.isConnected) return;
    backdrop.remove();
    for (const element of background) element.inert = false;
    removeEventListener("keydown", onKey, true);
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
      e.stopPropagation();
      close();
    }
  };
  addEventListener("keydown", onKey, true);
  backdrop.addEventListener("pointerdown", (e) => { if (e.target === backdrop) close(); });
  closeButton.addEventListener("click", close);
  $("#modal-root").appendChild(backdrop);
  for (const element of background) element.inert = true;
  if (fullPage) closeButton.focus();
  return { el: dialog, body, close };
}

// ---------- The "+" handle on card edges ----------
const handle = document.createElement("button");
handle.id = "link-handle";
handle.textContent = "+";
handle.title = "Click for options · drag to link to another card";
handle.hidden = true;
canvas.appendChild(handle);
let handleFor = null; // { id, side }

function hideHandle() {
  if (!handleFor) return;
  handle.hidden = true;
  handleFor = null;
}

const NEAR = 26; // screen px from a card edge where the "+" appears

function updateHandle(sx, sy) {
  const hit = document.elementFromPoint(sx, sy);
  if (handle.contains(hit)) return;
  if (hit?.closest(".resize-grip")) return hideHandle();
  let best = null;
  for (const [id, el] of els) {
    const t = store.get(id);
    if (!t) continue;
    if (el.classList.contains("distant")) continue;
    const c = toScreen(t.x, t.y);
    const hw = (el.offsetWidth / 2) * cam.z, hh = (el.offsetHeight / 2) * cam.z;
    const ax = Math.abs(sx - c.x), ay = Math.abs(sy - c.y);
    if (ax > hw + NEAR || ay > hh + NEAR) continue;
    const dists = { left: Math.abs(sx - (c.x - hw)), right: Math.abs(sx - (c.x + hw)), top: Math.abs(sy - (c.y - hh)), bottom: Math.abs(sy - (c.y + hh)) };
    // Only count an edge if we're alongside it (not past a corner).
    if (ay > hh) { dists.left = dists.right = Infinity; }
    if (ax > hw) { dists.top = dists.bottom = Infinity; }
    const side = Object.keys(dists).reduce((a, b) => (dists[a] <= dists[b] ? a : b));
    if (dists[side] > NEAR) continue;
    const z = Number(el.style.zIndex) || 0;
    if (!best || z > best.z) best = { id, side, z };
  }
  if (!best) return hideHandle();
  // The + rides along the nearest edge, following the pointer (kept clear of the rounded corners).
  const t = store.get(best.id);
  const el = els.get(best.id);
  const w = toWorld(sx, sy);
  const hw = el.offsetWidth / 2, hh = el.offsetHeight / 2;
  const inset = Math.min(18, hw, hh);
  const horizontal = best.side === "top" || best.side === "bottom";
  const along = horizontal
    ? Math.max(-hw + inset, Math.min(hw - inset, w.x - t.x))
    : Math.max(-hh + inset, Math.min(hh - inset, w.y - t.y));
  const p = links.sidePoint(t, best.side, 16 / cam.z, along);
  const screen = toScreen(p.x, p.y);
  positionHandle(screen.x, screen.y);
  handle.hidden = false;
  handleFor = { id: best.id, side: best.side, along };
}

function positionHandle(x, y) {
  const transform = `translate3d(${Math.round(x) - 13}px, ${Math.round(y) - 13}px, 0)`;
  if (handle.style.transform !== transform) handle.style.transform = transform;
}

/** Where to put something new next to a card, on the given side. */
function spotBeside(id, side, along = 0) {
  const t = store.get(id);
  const p = links.sidePoint(t, side || "right", 0, along);
  const off = 150;
  const d = { top: [0, -off - 40], bottom: [0, off + 40], left: [-off - 100, 0], right: [off + 100, 0] }[side || "right"];
  return { x: p.x + d[0], y: p.y + d[1] };
}

/** The menu behind the "+": new linked task, image, file, sub-canvas. */
function showPlusMenu(fromId, sx, sy, pos, anchor) {
  const destination = currentCanvas;
  const linkTo = (t) => (fromId ? links.connect(fromId, t.id) : null);
  const addText = (fields) => {
    const t = createTask({ ...fields, x: pos.x, y: pos.y });
    linkTo(t);
    select(t.id);
    startEdit(t.id);
  };
  const menu = showMenu(sx, sy, [
    { header: fromId ? "Add and link" : "Add here" },
    { label: "Note", icon: "✎", onClick: () => addText({ taskMode: false }) },
    { label: "Label", icon: "T", hint: "Text directly on the canvas", onClick: () => addText({ kind: "label" }) },
    { label: "Timer", icon: "◷", hint: "Stopwatch, countdown or number counter", onClick: () => addText({ kind: "timer" }) },
    { label: "Counter", icon: "◔", hint: "Counts each time something happens, e.g. a task is done",
      onClick: () => { const t = createTask({ kind: "counter", title: "Tasks done", x: pos.x, y: pos.y }); linkTo(t); select(t.id); openEditor(t.id); } },
    {
      label: "Task", icon: "✎", hint: fromId ? "A new card, linked to this one" : "A new card",
      onClick: () => {
        const t = createTask({ x: pos.x, y: pos.y });
        const link = linkTo(t);
        select(t.id);
        if (link) {
          const s = toScreen(t.x, t.y);
          links.showLinkMenu(link.id, s.x + 20, s.y + 40, { onClose: () => startEdit(t.id) });
        } else startEdit(t.id);
      },
    },
    { label: "Document", icon: "▤", hint: "Write and read long text on the canvas",
      onClick: () => addText({ noteStyle: "document", taskMode: false }) },
    {
      label: "Import document…", icon: "↥", hint: "Read a text or Markdown file on the canvas",
      onClick: async () => {
        const file = await pickFile(".txt,.md,.markdown");
        if (!file) return;
        if (!/\.(txt|md|markdown)$/i.test(file.name)) return toast("Choose a text or Markdown document.");
        if (file.size > 512 * 1024) return toast("Document text must be 512 KB or smaller.");
        try {
          const notes = await file.text();
        if (dashboardOpen || destination !== currentCanvas) return toast("Return to the canvas where you started the import.");
          const t = createTask({ ...pos, title: file.name, notes, noteStyle: "document", taskMode: false });
          linkTo(t);
          select(t.id);
        } catch {
          toast("Couldn't read the document.");
        }
      },
    },
    {
      label: "Image…", icon: "🖼", hint: "Pick a picture",
      onClick: async () => { const f = await pickFile("image/*"); if (f) addFilesAt([f], pos, fromId, destination); },
    },
    {
      label: "File…", icon: "📎", hint: "Attach any file",
      onClick: async () => { const f = await pickFile(""); if (f) addFilesAt([f], pos, fromId, destination); },
    },
    {
      label: "Sub-canvas", icon: "▦", hint: "A canvas inside this one",
      onClick: () => {
        const t = createTask({ kind: "canvas", x: pos.x, y: pos.y });
        linkTo(t);
        select(t.id);
        startEdit(t.id);
      },
    },
  ], {
    className: "plus-menu",
    anchor,
    onClose: anchor && (() => {
      anchor.setAttribute("aria-expanded", "false");
      anchor.focus();
    }),
  });
  if (anchor) {
    anchor.setAttribute("aria-expanded", "true");
    menu.querySelector("button")?.focus();
  }
}

// ---------- Right-click menu ----------
canvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (editingId) stopEdit();
  const cardEl = e.target.closest(".card");
  if (!cardEl) {
    showPlusMenu(null, e.clientX, e.clientY, toWorld(e.clientX, e.clientY));
    return;
  }
  const t = store.get(cardEl.dataset.id);
  if (!t) return;
  select(t.id);
  const items = [];
  if (t.kind === "task" || t.kind === "label" || t.kind === "timer" || t.kind === "counter") {
    items.push({ label: t.kind === "label" ? "Edit text" : "Open", icon: "✎", hint: t.kind === "label" ? "" : "Double-click",
      onClick: () => t.kind === "label" ? startEdit(t.id) : openEditor(t.id) });
    if (t.kind === "label") items.push({ label: "Details…", icon: "⋯", onClick: () => openEditor(t.id) });
    if (t.kind === "task") items.push({ label: "Attach file…", icon: "+", onClick: () => { openEditor(t.id); $("#btn-attach-file").click(); } });
    const hasKids = t.kind === "task" && store.childrenOf(t.id).length > 0;
    if (isTask(t)) items.push({ label: t.completedAt ? (hasKids ? "Reopen with subtasks" : "Mark not done") : hasKids ? "Complete with all subtasks" : "Mark complete",
      icon: "✓", onClick: () => toggleComplete(t.id) });
    if (hasKids) items.push(t.subtaskView === "nodes"
      ? { label: "Fold subtasks into the card", icon: "⤡", onClick: () => setSubtaskView(t.id, "list") }
      : { label: "Show subtasks as notes", icon: "⤢", onClick: () => setSubtaskView(t.id, "nodes") });
    if (t.parentId) items.push({ label: "Detach from parent", icon: "↸", hint: `Subtask of “${store.get(t.parentId)?.title || "Untitled"}”`, onClick: () => detachSubtask(t.id) });
    if (t.kind === "timer") items.push({ label: "Timer settings", icon: "◷", onClick: () => openEditor(t.id, timerMode) });
    if (t.kind === "counter") items.push({ label: "Add one", icon: "+", onClick: () => { store.addTally(t.id, 1); render(); } });
  } else {
    items.push({ label: t.kind === "canvas" ? "Open" : "Open file", icon: "↗", onClick: () => openElement(t.id) });
    items.push({ label: "Details…", icon: "✎", onClick: () => openEditor(t.id, fTitle) });
  }
  items.push({ label: "Add…", icon: "+", hint: "A linked note, task, image, file…",
    onClick: () => requestAnimationFrame(() => showPlusMenu(t.id, e.clientX, e.clientY, spotBeside(t.id, "right"))) });
  if (colorable(t)) {
    items.push({ separator: true }, { header: "Colour" }, { swatches: colorSwatches(t), onPick: (k) => setColor(t.id, k) });
  }
  items.push({ separator: true });
  if (currentCanvas) {
    const parent = store.get(currentCanvas);
    items.push({
      label: "Move out of this canvas", icon: "↖",
      onClick: () => moveToCanvas(t.id, parent?.canvasId ?? null, { x: (parent?.x ?? 0) + 280, y: parent?.y ?? 0 }),
    });
  }
  items.push({ label: "Delete", icon: "🗑", danger: true, onClick: () => deleteTask(t.id) });
  showMenu(e.clientX, e.clientY, items);
});

// ---------- Pointer input: pan, drag cards, draw links ----------
// A note made bigger by hand gets bigger text (documents keep reading size).
const NOTE_BASE_WIDTH = { card: 190, sticky: 190, circle: 200 };
function setNoteSize(el, width, height) {
  el.style.setProperty("--note-width", Number.isFinite(width) ? `${width}px` : "");
  el.style.setProperty("--note-height", Number.isFinite(height) ? `${height}px` : "");
  const base = NOTE_BASE_WIDTH[el.dataset.noteStyle];
  const fs = base && Number.isFinite(width) ? Math.min(4, Math.max(.8, (width / base) ** .85)) : 1;
  el.style.setProperty("--fs", fs.toFixed(3));
}

let drag = null;
let suppressCanvasClick = false;

/** The topmost card under a screen point, ignoring `excludeId`. */
function cardAt(sx, sy, excludeId) {
  for (const node of document.elementsFromPoint(sx, sy)) {
    const card = node.closest?.(".card");
    if (card && card.dataset.id !== excludeId && els.get(card.dataset.id) === card) return card;
  }
  return null;
}

function setHighlight(cls, card) {
  for (const n of world.querySelectorAll(`.${cls}`)) if (n !== card) n.classList.remove(cls);
  card?.classList.add(cls);
}

canvas.addEventListener("pointerdown", (e) => {
  suppressCanvasClick = false;
  if (e.button === 0 && e.target.closest(".card.distant")) {
    drag = { kind: "inspect", sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y, moved: false };
    canvas.setPointerCapture(e.pointerId);
    return;
  }
  if (e.target.closest(".check, .timer-controls, .counter-controls, .link-chip, .link-hit, .subtask-toggle, .subtask-view, .card-subtask-check")) return; // handled on click
  const row = e.button === 0 && e.target.closest(".card-subtask-list li[data-subtask-row]");
  if (row) {
    // A subtask row on a card can be dragged out (a note of its own) or onto another task.
    drag = { kind: "row", id: row.dataset.subtaskRow, row, sx: e.clientX, sy: e.clientY, moved: false };
    canvas.setPointerCapture(e.pointerId);
    return;
  }
  if (e.target.closest("[contenteditable]")) return; // placing the caret while editing
  if (e.button === 0 && e.target.closest('[data-note-style="document"] .notes')) return; // reading and text selection
  if (e.target === handle && handleFor && e.button === 0) {
    const t = store.get(handleFor.id);
    drag = { kind: "link", from: handleFor.id, side: handleFor.side, along: handleFor.along, start: links.sidePoint(t, handleFor.side, 0, handleFor.along), sx: e.clientX, sy: e.clientY, moved: false };
    canvas.setPointerCapture(e.pointerId);
    return;
  }
  if (editingId) stopEdit();
  const cardEl = e.target.closest(".card");
  if (cardEl && e.button === 0) {
    const t = store.get(cardEl.dataset.id);
    if (!t) return;
    select(t.id);
    const el = els.get(t.id);
    const resizing = e.target.closest(".resize-grip");
    drag = { kind: resizing ? "resize" : "card", id: t.id, el,
      sx: e.clientX, sy: e.clientY, ox: t.x, oy: t.y, moved: false };
    if (!resizing && t.kind === "task") {
      // Subtask notes travel with their parent.
      drag.followers = store.subtreeOf(t.id).filter((k) => els.has(k.id)).map((k) => ({ id: k.id, el: els.get(k.id), ox: k.x, oy: k.y }));
    }
    if (resizing) {
      const scale = Number(el.style.getPropertyValue("--s")) || 1;
      Object.assign(drag, { scale, width: el.offsetWidth, height: el.offsetHeight,
        fontSize: t.kind === "label" ? parseFloat(getComputedStyle(el).fontSize) : null });
    }
  } else if (e.button === 0 || e.button === 1) {
    drag = { kind: "pan", sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y, moved: false };
  } else return;
  canvas.setPointerCapture(e.pointerId);
});

canvas.addEventListener("pointermove", (e) => {
  if (!drag) {
    if (e.target.closest('[data-note-style="document"] .notes')) hideHandle();
    else updateHandle(e.clientX, e.clientY);
    return;
  }
  const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  if (!drag.moved) {
    drag.moved = true;
    if (drag.kind === "card") { drag.el.classList.add("dragging"); hideHandle(); }
    else if (drag.kind === "row") {
      hideHandle();
      drag.ghost = document.createElement("div");
      drag.ghost.className = "subtask-ghost";
      drag.ghost.textContent = store.get(drag.id)?.title || "Untitled subtask";
      world.appendChild(drag.ghost);
      drag.row.classList.add("dragging-out");
    }
    else if (drag.kind === "resize") { drag.el.classList.add("resizing", "sized"); hideHandle(); }
    else if (drag.kind === "pan") { canvas.classList.add("panning"); hideHandle(); }
    else if (drag.kind === "link") { handle.classList.add("active"); }
  }
  if (drag.kind === "card") {
    const t = store.get(drag.id);
    if (!t) return;
    drag.x = drag.ox + dx / cam.z;
    drag.y = drag.oy + dy / cam.z;
    drag.el.style.left = `${drag.x}px`;
    drag.el.style.top = `${drag.y}px`;
    for (const f of drag.followers || []) {
      f.el.style.left = `${f.ox + dx / cam.z}px`;
      f.el.style.top = `${f.oy + dy / cam.z}px`;
    }
    links.renderLinks();
    const over = cardAt(e.clientX, e.clientY, drag.id);
    setHighlight("drop-target", over?.dataset.kind === "canvas" ? over : null);
    hoverToChild(over, t);
  } else if (drag.kind === "row") {
    const w = toWorld(e.clientX, e.clientY);
    drag.ghost.style.left = `${w.x}px`;
    drag.ghost.style.top = `${w.y}px`;
    const over = cardAt(e.clientX, e.clientY, drag.id);
    const t = store.get(drag.id);
    const ok = over && canAdopt(over, t) && over.dataset.id !== t?.parentId;
    setHighlight("child-target", ok ? over : null);
    drag.target = ok ? over.dataset.id : null;
  } else if (drag.kind === "resize") {
    const { el, scale, width, height, ox, oy } = drag;
    if (drag.fontSize !== null) {
      drag.newFontSize = Math.round(Math.max(12, Math.min(140, drag.fontSize + (dx + dy) / (3 * cam.z))));
      el.style.setProperty("--label-size", `${drag.newFontSize}px`);
    } else {
      const circle = el.dataset.noteStyle === "circle";
      const delta = circle ? (dx + dy) / 2 : dx;
      drag.w = Math.round(Math.max(140, Math.min(1000, (width + delta / cam.z) / scale)));
      drag.h = circle ? undefined : Math.round(Math.max(72, Math.min(1000, (height + dy / cam.z) / scale)));
      setNoteSize(el, drag.w, drag.h);
    }
    drag.x = ox + (el.offsetWidth - width) / 2;
    drag.y = oy + (el.offsetHeight - height) / 2;
    el.style.left = `${drag.x}px`;
    el.style.top = `${drag.y}px`;
    links.renderLinksSoon();
  } else if (drag.kind === "link") {
    const w = toWorld(e.clientX, e.clientY);
    links.drawTemp(drag.start, w);
    setHighlight("link-target", cardAt(e.clientX, e.clientY, drag.from));
    positionHandle(e.clientX, e.clientY);
  } else {
    cam.x = drag.cx + dx;
    cam.y = drag.cy + dy;
    applyCamera();
  }
});

/** Can the card element `over` take task `t` as a subtask? */
function canAdopt(over, t) {
  if (!over || !t || t.kind !== "task" || over.dataset.kind !== "task") return false;
  return !store.isUnder(over.dataset.id, t.id);
}

/** Holding a dragged task over another task for a moment offers to make it a subtask. */
const ADOPT_DELAY_MS = 450;
function hoverToChild(over, t) {
  const id = canAdopt(over, t) && over.dataset.id !== t.parentId ? over.dataset.id : null;
  if (id === drag.hoverId) return;
  clearTimeout(drag.hoverTimer);
  drag.hoverId = id;
  drag.target = null;
  setHighlight("child-target", null);
  setHighlight("child-pending", id ? over : null);
  if (!id) return;
  const d = drag;
  d.hoverTimer = setTimeout(() => {
    if (drag !== d || d.hoverId !== id) return;
    d.target = id;
    setHighlight("child-pending", null);
    setHighlight("child-target", els.get(id));
  }, ADOPT_DELAY_MS);
}

function endDrag(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  clearTimeout(d.hoverTimer);
  setHighlight("child-target", null);
  setHighlight("child-pending", null);
  if (d.kind === "row") {
    d.ghost?.remove();
    d.row.classList.remove("dragging-out");
    suppressCanvasClick = d.moved;
    if (!d.moved || e.type !== "pointerup") return;
    if (d.target) makeSubtask(d.id, d.target);
    else if (!cardAt(e.clientX, e.clientY, d.id)) detachSubtask(d.id, toWorld(e.clientX, e.clientY));
    render();
    return;
  }
  suppressCanvasClick = d.moved || d.kind === "link";
  if (d.kind === "inspect" && !d.moved) {
    suppressCanvasClick = true;
    if (e.type === "pointerup") zoomAt(d.sx, d.sy, cam.z * 1.45);
    return;
  }
  if (d.kind === "resize") {
    d.el.classList.remove("resizing");
    if (d.moved && e.type === "pointerup") {
      const size = d.fontSize === null ? { w: d.w, h: d.h } : { fontSize: d.newFontSize };
      store.update(d.id, { ...size, x: d.x, y: d.y });
    }
    render();
  } else if (d.kind === "card") {
    d.el.classList.remove("dragging");
    setHighlight("drop-target", null);
    const t = store.get(d.id);
    if (!t) return;
    if (e.type === "pointercancel") {
      render();
    } else if (d.moved) {
      const over = cardAt(e.clientX, e.clientY, d.id);
      const ddx = d.x - d.ox, ddy = d.y - d.oy;
      if (d.target) {
        makeSubtask(d.id, d.target);
      } else if (over?.dataset.kind === "canvas" && over.dataset.id !== d.id) {
        moveToCanvas(d.id, over.dataset.id);
      } else {
        // A subtask note moved by hand keeps its spot when the column is tidied.
        store.update(d.id, { x: d.x, y: d.y, ...(t.parentId ? { subPlaced: true } : {}) });
        for (const f of d.followers || []) if (store.get(f.id)) store.update(f.id, { x: f.ox + ddx, y: f.oy + ddy }, { quiet: true });
        render();
      }
    } else if (t?.kind === "canvas" && e?.type === "pointerup") {
      suppressCanvasClick = true;
      enterCanvas(t.id, d.el.querySelector(".canvas-miniature")); // a click on a sub-canvas opens it
    }
  } else if (d.kind === "link") {
    links.clearTemp();
    handle.classList.remove("active");
    setHighlight("link-target", null);
    hideHandle();
    if (e?.type !== "pointerup") return;
    if (!d.moved) {
      showPlusMenu(d.from, e.clientX + 12, e.clientY, spotBeside(d.from, d.side, d.along));
      return;
    }
    const target = cardAt(e.clientX, e.clientY, d.from);
    if (target) {
      const link = links.connect(d.from, target.dataset.id);
      render();
      links.showLinkMenu(link.id, e.clientX + 12, e.clientY);
    } else {
      showPlusMenu(d.from, e.clientX + 12, e.clientY, toWorld(e.clientX, e.clientY));
    }
  } else {
    canvas.classList.remove("panning");
    if (e.type === "pointercancel") {
      cam.x = d.cx;
      cam.y = d.cy;
      applyCamera();
    } else if (!d.moved) select(null);
  }
}
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);
canvas.addEventListener("pointerleave", () => { if (!drag) hideHandle(); });

canvas.addEventListener("click", (e) => {
  if (e.detail && suppressCanvasClick) return;
  const hit = e.detail ? document.elementFromPoint(e.clientX, e.clientY) : e.target;
  const timerButton = hit?.closest("[data-timer-action]");
  if (timerButton && e.target.closest("[data-timer-action]") === timerButton) {
    const task = store.get(timerButton.closest(".card").dataset.id);
    if (task?.kind === "timer") {
      store.update(task.id, { timer: changeTimer(task.timer, timerButton.dataset.timerAction) });
      render();
    }
    return;
  }
  const counterButton = hit?.closest("[data-counter-action]");
  if (counterButton && e.target.closest("[data-counter-action]") === counterButton) {
    const id = counterButton.closest(".card").dataset.id;
    store.addTally(id, counterButton.dataset.counterAction === "minus" ? -1 : 1);
    render();
    return;
  }
  const check = hit?.closest(".check");
  if (check && e.target.closest(".check") === check) return toggleComplete(check.closest(".card").dataset.id);
  const viewButton = hit?.closest(".subtask-view");
  if (viewButton && e.target.closest(".subtask-view") === viewButton) {
    const id = viewButton.closest(".card").dataset.id;
    return setSubtaskView(id, store.get(id)?.subtaskView === "nodes" ? "list" : "nodes");
  }
  const subtaskToggle = hit?.closest(".subtask-toggle");
  if (subtaskToggle && e.target.closest(".subtask-toggle") === subtaskToggle) {
    const id = subtaskToggle.closest(".card").dataset.id;
    if (store.get(id)?.subtaskView === "nodes") return setSubtaskView(id, "list");
    return toggleCardSubtasks(id);
  }
  const subtaskTick = hit?.closest(".card-subtask-check");
  if (subtaskTick && e.target.closest(".card-subtask-check") === subtaskTick) {
    const id = subtaskTick.closest(".card").dataset.id;
    if (setSubtaskDone(store, id, subtaskTick.dataset.subtask, subtaskTick.getAttribute("aria-checked") !== "true")) render();
    return;
  }
  const linkEl = hit?.closest(".link-chip, .link-hit");
  if (linkEl) links.showLinkMenu(linkEl.dataset.link, e.clientX + 8, e.clientY + 8);
});

canvas.addEventListener("dblclick", (e) => {
  if (suppressCanvasClick) return;
  const hit = document.elementFromPoint(e.clientX, e.clientY);
  if (hit?.closest('.check, .subtask-toggle, .card-subtasks, .timer-controls, .counter-controls, #link-handle, .link-chip, .link-hit, .resize-grip, [contenteditable], [data-note-style="document"] .notes')) return;
  const cardEl = hit?.closest(".card");
  if (cardEl) {
    const t = store.get(cardEl.dataset.id);
    if (!t) return;
    if (t.kind === "label") startEdit(t.id);
    else if (t.kind === "task" || t.kind === "timer" || t.kind === "counter") openEditor(t.id);
    else if (t.kind === "image" || t.kind === "file") openElement(t.id);
    return;
  }
  const w = toWorld(e.clientX, e.clientY);
  newTaskAt(w.x, w.y);
});

// Keep link endpoints attached throughout a card resize, including image loads.
const cardResize = new ResizeObserver(links.renderLinksSoon);

// ---------- Files: drop onto the canvas, or paste ----------
document.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }
});
document.addEventListener("drop", (e) => {
  if (dashboardOpen || !e.dataTransfer?.files?.length) return;
  e.preventDefault();
  addFilesAt([...e.dataTransfer.files], toWorld(e.clientX, e.clientY));
});
document.addEventListener("paste", (e) => {
  if (dashboardOpen || isTyping(e.target)) return;
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  addFilesAt(files, viewCenterWorld());
});
attachments.onChanged(() => {
  for (const el of els.values()) if (el.dataset.kind === "image") delete el.dataset.loaded;
  render();
});

// ---------- Wheel / trackpad: zoom only ----------
// Scrolling always zooms around the pointer; moving around is done by dragging empty space.
// The idea: zoom out, find the spot, zoom back in where the mouse is.
let gestureActive = false;
let gestureStartZ = 1;

canvas.addEventListener("wheel", (e) => {
  if (!e.ctrlKey && !e.metaKey && e.target.closest('[data-note-style="document"]:not(.distant) .notes')) return;
  e.preventDefault();
  closeMenu();
  if (gestureActive) return;
  // Lines/pages → pixels, then use whichever axis moved most (Shift+wheel arrives as deltaX).
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1;
  const delta = (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX) * unit;
  // Pinch (ctrl+wheel) sends small deltas, so it gets a higher rate.
  const rate = e.ctrlKey || e.metaKey ? 0.01 : 0.0035;
  const d = Math.max(-60, Math.min(60, delta));
  zoomAt(e.clientX, e.clientY, cam.z * Math.exp(-d * rate));
}, { passive: false });

// Safari/WebKit (macOS) may send pinch as gesture events instead.
canvas.addEventListener("gesturestart", (e) => { e.preventDefault(); gestureActive = true; gestureStartZ = cam.z; });
canvas.addEventListener("gesturechange", (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, gestureStartZ * e.scale); });
canvas.addEventListener("gestureend", (e) => { e.preventDefault(); gestureActive = false; });
// Stop pinch-zooming the whole page anywhere else.
document.addEventListener("gesturestart", (e) => e.preventDefault());
document.addEventListener("wheel", (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

// ---------- Keyboard ----------
const keyHandlers = []; // feature hooks: (event) => true if handled

addEventListener("keydown", (e) => {
  if (document.querySelector(".modal-backdrop, dialog[open]") || isMenuOpen()) return;
  if (editorOpen) {
    // The focus editor is in front: only its own shortcuts apply.
    if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closeEditor(); }
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && isTask(store.get(selectedId)) && !store.childrenOf(selectedId).length) {
      e.preventDefault(); toggleComplete(selectedId);
    }
    return;
  }
  if (e.target.closest?.("button") && (e.key === " " || e.key === "Enter")) return;
  for (const fn of keyHandlers) if (fn(e)) { e.preventDefault(); return; }
  if (dashboardOpen) return;
  const mod = e.metaKey || e.ctrlKey;
  if (isTyping(e.target) || e.target.matches?.('[data-note-style="document"] .notes')) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); runUndo(); return; }
  if (mod) return;
  switch (e.key) {
    case "n": case "N": {
      e.preventDefault();
      const c = viewCenterWorld();
      newTaskAt(c.x, c.y);
      break;
    }
    case "Delete": case "Backspace":
      if (selectedId) { e.preventDefault(); deleteTask(selectedId); }
      break;
    case "Enter":
      if (selectedId) {
        e.preventDefault();
        const t = store.get(selectedId);
        if (t?.kind === "canvas") enterCanvas(t.id);
        else if (t?.kind === "label") startEdit(selectedId);
        else openEditor(selectedId);
      }
      break;
    case " ":
      if (selectedId) { e.preventDefault(); toggleComplete(selectedId); }
      break;
    case "Escape":
      if (selectedId) select(null);
      else if (!currentCanvas || currentCanvas === getWorkspace()?.id) openDashboard();
      else enterCanvas(store.get(currentCanvas)?.canvasId ?? null);
      break;
    case "f": case "F": fit(); break;
    case "0": zoomAt(innerWidth / 2, innerHeight / 2, 1); break;
    case "=": case "+": zoomAt(innerWidth / 2, innerHeight / 2, cam.z * 1.2); break;
    case "-": case "_": zoomAt(innerWidth / 2, innerHeight / 2, cam.z / 1.2); break;
  }
});

// ---------- Toolbar ----------
$("#btn-new").addEventListener("click", () => {
  const c = viewCenterWorld();
  newTaskAt(c.x, c.y);
});
addMenuButton.addEventListener("click", () => {
  if (addMenuButton.getAttribute("aria-expanded") === "true") return closeMenu();
  const bounds = addMenuButton.closest(".add-split").getBoundingClientRect();
  showPlusMenu(null, bounds.left, bounds.bottom + 6, viewCenterWorld(), addMenuButton);
});
new ResizeObserver(() => {
  document.body.style.setProperty("--toolbar-bottom", `${toolbar.getBoundingClientRect().bottom}px`);
}).observe(toolbar);
for (const [id, factor] of [["zoom-in", 1.2], ["zoom-out", 1 / 1.2]]) {
  document.getElementById(id).addEventListener("click", () => {
    const r = viewRect();
    zoomAt((r.left + r.right) / 2, (r.top + r.bottom) / 2, cam.z * factor);
  });
}
$("#btn-fit").addEventListener("click", fit);
function setHideDone(hidden) {
  hideDone = hidden;
  chkHideDone.checked = hidden;
  canvasSettings.set("hideDone", hidden);
  render();
}
chkHideDone.checked = hideDone;
chkHideDone.addEventListener("change", () => setHideDone(chkHideDone.checked));

// ---------- Feature module API ----------
const settings = {
  get(key, fallback = null) {
    const v = localStorage.getItem(`setting:${key}`);
    return v === null ? fallback : JSON.parse(v);
  },
  set(key, value) { localStorage.setItem(`setting:${key}`, JSON.stringify(value)); },
};

const canvasSettings = {
  get(key, fallback) {
    const workspace = getWorkspace();
    return workspace ? settings.get(`canvas:${workspace.id}:${key}`, fallback) : settings.get(key, fallback);
  },
  set(key, value) {
    const workspace = getWorkspace();
    settings.set(workspace ? `canvas:${workspace.id}:${key}` : key, value);
  },
};

let growthSettings = { ...GROWTH };
function loadCanvasSettings() {
  const legacy = !getWorkspace();
  growthSettings = { ...GROWTH, ...canvasSettings.get("growth", {}) };
  hideDone = canvasSettings.get("hideDone", legacy && localStorage.getItem("hideDone") === "1");
  hiddenColors = new Set(canvasSettings.get("hiddenColors", legacy ? JSON.parse(localStorage.getItem("hiddenColors") || "[]") : []));
  chkHideDone.checked = hideDone;
  updateNewButton();
}

function setGrowth(options) {
  growthSettings = { ...GROWTH, ...options };
  canvasSettings.set("growth", options);
  render();
}

function updateNewButton() {
  const button = $("#btn-new");
  const name = canvasSettings.get("defaultTaskMode", false) ? "task" : "note";
  button.textContent = `+ New ${name}`;
  button.title = `New ${name} (N)`;
}

function openUrl(url) {
  if (invoke) return invoke("plugin:opener|open_url", { url });
  return window.open(url, "_blank", "noopener");
}

// Secrets go to the OS keychain in the desktop app; localStorage in a plain browser (dev only).
const secrets = {
  async get(key) {
    if (invoke) return invoke("secret_get", { key });
    return localStorage.getItem(`secret:${key}`);
  },
  async set(key, value) {
    if (invoke) return invoke("secret_set", { key, value });
    localStorage.setItem(`secret:${key}`, value);
  },
  async delete(key) {
    if (invoke) return invoke("secret_delete", { key });
    localStorage.removeItem(`secret:${key}`);
  },
};

/** Show an element wherever it lives: open its canvas, select it and centre it. */
function revealTask(id) {
  const t = store.get(id);
  if (!t) return;
  if (t.kind === "canvas" && t.workspace) return enterCanvas(t.id);
  if (dashboardOpen || (t.canvasId ?? null) !== currentCanvas) enterCanvas(t.canvasId ?? null);
  const folded = t.parentId && store.foldedInto(t);
  if (folded) {
    // Hidden in a parent's card: show that card with its list open, then open the subtask.
    openSubtasks.add(folded.id);
    select(folded.id);
    focusTask(folded.id);
    openEditor(id);
    return;
  }
  select(id);
  focusTask(id);
}

export const app = {
  store,                     // board, get, add, update, remove, removeMany, restoreMany, links…, setBoard, normalize, events, flush
  render,
  select,
  getSelectedId: () => selectedId,
  getCurrentCanvas: () => currentCanvas,
  enterCanvas,
  getWorkspace,
  isDashboard: () => dashboardOpen,
  newWorkspace,
  renderMiniature,
  canvasSettings,
  revealTask,                // (id) open the right canvas, select and centre
  isVisible,
  focusTask,
  fit,
  createTask,                // ({title, notes, due, kind?, x?, y?, ...extraFields}) -> task (on the current canvas)
  addTasks,                  // ([{title, notes, due, ...}]) -> tasks, laid out in empty space
  toggleComplete,
  deleteTask,
  connect: links.connect,    // (fromId, toId, type?) -> link
  toast,                     // (message, {action, onAction, ms})
  openModal,                 // (title, htmlOrElement, {onClose}) -> {el, body, close}
  toolbarSlot: $("#toolbar-slot"),
  canvasActions: $("#canvas-actions"),
  addDecorator: (fn) => decorators.push(fn),       // (task, cardEl) on every render
  addKeyHandler: (fn) => keyHandlers.push(fn),     // (keydownEvent) -> true if handled
  addPanelHook: (fn) => panelHooks.push(fn),       // (element, fresh) whenever the editor refreshes
  openEditor,                // (id, focusElement?)
  moveToCanvas,              // (id, canvasId, {x, y}?) with an Undo toast
  setSubtaskView,            // (parentId, "list" | "nodes")
  makeSubtask,               // (id, parentId) with an Undo toast
  detachSubtask,             // (id, {x, y}?)
  settings,                  // per-device preferences (not synced)
  secrets,                   // OS keychain
  attachments,               // save/read/list/open attachment files; changed(id) after downloading one
  invoke,                    // Tauri invoke (undefined in a plain browser)
  isDesktop: !!invoke,
  // fetch that bypasses browser CORS (Tauri http plugin), restricted to GitHub + Microsoft hosts.
  nativeFetch: tauri?.http?.fetch ?? window.fetch.bind(window),
  openUrl,
  getGrowth: () => growthSettings,
  setGrowth,
  getHideDone: () => hideDone,
  setHideDone,
  updateNewButton,
  now,
  errorLog,                  // recent errors/warnings since startup
  loadedFeatures: [],        // names of feature modules that initialised
};
window.canvasPlanner = app; // handy for debugging in devtools

// ---------- Start ----------
store.setErrorHandler((msg) => toast(`Couldn't save: ${msg}`));
links.initLinks(world, { els, isVisible, removeLink, render, setSubtaskView, detachSubtask, makeSubtask });

async function start() {
  const status = await store.load();
  if (status === "recovered") toast("Your board file was damaged, so the last backup was loaded.");
  if (status === "corrupt") toast("Your board file couldn't be read. Starting empty; the old file is kept in the data folder.", { ms: 15000 });

  store.reopenRepeats(); // repeating tasks due again today come back unticked
  openDashboard();

  setInterval(() => { store.reopenRepeats(); render(); }, 60 * 1000); // let cards keep growing while the app is open
  document.fonts?.ready.then(() => refitAll(els.values())); // titles were measured before the fonts arrived
  setInterval(() => {
    const time = now();
    for (const [id, el] of liveTimers) {
      const task = store.get(id);
      if (task) renderTimer(task, el, time);
      else liveTimers.delete(id);
    }
  }, 200);

  for (const name of ["sync", "importer", "extras", "automations"]) {
    try {
      const mod = await import(`./${name}.js`);
      await mod.init?.(app);
      app.loadedFeatures.push(name);
    } catch (e) {
      console.warn(`Feature "${name}" not loaded:`, e);
    }
  }
}

start();
