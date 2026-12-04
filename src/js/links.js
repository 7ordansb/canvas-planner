// Links between elements: drawing them, the live line while dragging from a "+"
// handle, the link-type picker, and what each link type means for the tasks.

import * as store from "./store.js";
import { LINK_TYPES, isTask } from "./model.js";
import { showMenu } from "./menus.js";

const SVG = "http://www.w3.org/2000/svg";
let core; // { els, isVisible, removeLink, render }
let svg, linesGroup, tempPath, chips;
const renderedLinks = new Map();

export function initLinks(world, c) {
  core = c;
  svg = document.createElementNS(SVG, "svg");
  svg.id = "link-layer";
  svg.innerHTML = `
    <defs>
      <marker id="link-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7"
              orient="auto-start-reverse" markerUnits="strokeWidth">
        <path d="M0,0 L10,5 L0,10 z" fill="currentColor"></path>
      </marker>
    </defs>
    <g class="links"></g>
    <path class="temp-link" d=""></path>`;
  linesGroup = svg.querySelector("g.links");
  tempPath = svg.querySelector(".temp-link");
  world.prepend(svg);
  chips = document.createElement("div");
  chips.id = "link-chips";
  world.appendChild(chips);
}

// ---------- Geometry ----------
function boxOf(task) {
  const el = core.els.get(task.id);
  return {
    x: el ? parseFloat(el.style.left) : task.x,
    y: el ? parseFloat(el.style.top) : task.y,
    hw: (el?.offsetWidth || 0) / 2,
    hh: (el?.offsetHeight || 0) / 2,
  };
}

/** Where the line from a box's centre towards (tx, ty) leaves the box (plus a gap). */
function edgePoint(b, tx, ty, gap = 6) {
  const dx = tx - b.x, dy = ty - b.y;
  if (!dx && !dy) return { x: b.x, y: b.y };
  const t = Math.min(
    dx ? (b.hw + gap) / Math.abs(dx) : Infinity,
    dy ? (b.hh + gap) / Math.abs(dy) : Infinity,
    1,
  );
  return { x: b.x + dx * t, y: b.y + dy * t };
}

/** A point on a card's side (`along` world px from the side's middle), pushed `out` px outward. */
export function sidePoint(task, side, out = 0, along = 0) {
  const b = boxOf(task);
  switch (side) {
    case "top": return { x: b.x + along, y: b.y - b.hh - out };
    case "bottom": return { x: b.x + along, y: b.y + b.hh + out };
    case "left": return { x: b.x - b.hw - out, y: b.y + along };
    default: return { x: b.x + b.hw + out, y: b.y + along };
  }
}

// ---------- Drawing ----------
// Links hang like a loose rope: they leave each card from the side facing the other card,
// sag a little under "gravity", and the middle of the rope lags behind when a card moves,
// so it swings and settles instead of snapping into place.

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const SLACK = 46;   // extra rope length (world px); more = droopier
const MAX_SAG = 90;
const ropes = new Map(); // link id -> { m: {x, y}, v: {x, y} } the simulated midpoint
let animating = 0;

const SIDES = ["left", "right", "top", "bottom"];
const NORMAL = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };

/** The point in the middle of a box's side, `gap` px outside it. */
function sideAnchor(b, side, gap) {
  const n = NORMAL[side];
  return { x: b.x + n.x * (b.hw + gap), y: b.y + n.y * (b.hh + gap) };
}

/** The sides of A and B that face each other. */
function facingSides(A, B) {
  const dx = B.x - A.x, dy = B.y - A.y;
  // Side by side (a clear gap between them across): connect left/right. Otherwise top/bottom.
  const gapX = Math.abs(dx) - (A.hw + B.hw), gapY = Math.abs(dy) - (A.hh + B.hh);
  if (gapX > 24 || (gapY <= 24 && Math.abs(dx) / Math.max(1, A.hw + B.hw) >= Math.abs(dy) / Math.max(1, A.hh + B.hh))) {
    return dx >= 0 ? ["right", "left"] : ["left", "right"];
  }
  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

/** The rope's shape at rest for a route: control points, plus where its middle hangs. */
function restShape(p1, n1, p2, n2, reachScale = 1) {
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const reach = Math.min(dist * 0.4, 140) * reachScale + (reachScale > 1 ? 30 : 0);
  const c1 = { x: p1.x + n1.x * reach, y: p1.y + n1.y * reach };
  const c2 = { x: p2.x + n2.x * reach, y: p2.y + n2.y * reach };
  // A rope running mostly up and down barely droops, so sag fades as the link turns vertical.
  const level = dist ? Math.abs(p2.x - p1.x) / dist : 1;
  const sag = Math.min(MAX_SAG, Math.sqrt(0.375 * dist * SLACK)) * (0.2 + 0.8 * level);
  const base = { x: (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8, y: (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8 };
  return { p1, p2, c1, c2, base, target: { x: base.x, y: base.y + sag } };
}

/** The four control points of the rope when its middle is at `m`. */
function curve(shape, m) {
  // Moving both control points by g moves the curve's midpoint by 3/4 g.
  const gx = (m.x - shape.base.x) * 4 / 3, gy = (m.y - shape.base.y) * 4 / 3;
  return [shape.p1, { x: shape.c1.x + gx, y: shape.c1.y + gy }, { x: shape.c2.x + gx, y: shape.c2.y + gy }, shape.p2];
}

function at([a, b, c, d], t) {
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
    y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
  };
}

const f1 = (n) => n.toFixed(1);
const pathOf = ([a, b, c, d]) => `M${f1(a.x)},${f1(a.y)} C${f1(b.x)},${f1(b.y)} ${f1(c.x)},${f1(c.y)} ${f1(d.x)},${f1(d.y)}`;

/** Sample a curve: points, the total length, and which samples fall inside an obstacle. */
function sample(pts, obstacles, n) {
  const points = [];
  let length = 0;
  for (let i = 0; i <= n; i++) {
    const p = at(pts, i / n);
    if (i) length += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
    points.push(p);
  }
  const inside = points.map((p) => obstacles.findIndex((o) => Math.abs(p.x - o.x) < o.hw + 4 && Math.abs(p.y - o.y) < o.hh + 4));
  return { points, length, inside };
}

/**
 * Choose how a link runs: which sides it leaves from and how far it reaches out. The direct route
 * wins unless it passes behind other cards and a route around them isn't much longer.
 */
function chooseRoute(A, B, gapB, obstacles, previous) {
  const [s1, s2] = facingSides(A, B);
  const candidates = [{ s1, s2, reach: 1 }];
  for (const a of SIDES) for (const b of SIDES) {
    if (a !== s1 || b !== s2) candidates.push({ s1: a, s2: b, reach: 1 });
    if (a === b) candidates.push({ s1: a, s2: b, reach: 2 });
  }
  const score = (c) => {
    const shape = restShape(sideAnchor(A, c.s1, 6), NORMAL[c.s1], sideAnchor(B, c.s2, gapB), NORMAL[c.s2], c.reach);
    const pts = curve(shape, shape.target);
    const rough = Math.hypot(shape.p2.x - shape.p1.x, shape.p2.y - shape.p1.y);
    const { length, inside } = sample(pts, obstacles, Math.max(16, Math.min(70, Math.round(rough / 14))));
    const crossed = new Set(inside.filter((i) => i >= 0)).size;
    const facing = c.s1 === s1 && c.s2 === s2 && c.reach === 1;
    return { c, length, crossed, cost: length + crossed * 600 + (facing ? 0 : 40) };
  };
  const direct = score(candidates[0]);
  if (!direct.crossed || !obstacles.length) return candidates[0];
  let best = direct;
  for (const c of candidates.slice(1)) {
    const r = score(c);
    if (r.cost < best.cost && r.length <= direct.length * 1.8 + 160) best = r;
  }
  // Stick with the previous route unless the new one is clearly better (no flicker while dragging).
  if (previous && previous !== best.c) {
    const prev = candidates.find((c) => c.s1 === previous.s1 && c.s2 === previous.s2 && c.reach === previous.reach);
    if (prev) {
      const r = score(prev);
      if (r.length <= direct.length * 1.8 + 160 && r.cost <= best.cost + 40) return prev;
    }
  }
  return best.c;
}

/** Short coloured pieces of line where it slips behind a card and where it comes out again. */
function hiddenEnds(pts, obstacles) {
  if (!obstacles.length) return "";
  const n = 90;
  const { points, length, inside } = sample(pts, obstacles, n);
  const stub = Math.max(2, Math.round((22 / Math.max(1, length)) * n)); // ~22 px of line
  let d = "";
  const piece = (from, to) => {
    const a = Math.max(0, Math.min(from, to)), b = Math.min(n, Math.max(from, to));
    if (b - a < 1) return;
    d += `M${f1(points[a].x)},${f1(points[a].y)}`;
    for (let i = a + 1; i <= b; i++) d += ` L${f1(points[i].x)},${f1(points[i].y)}`;
  };
  for (let i = 1; i <= n; i++) {
    if (inside[i] >= 0 && inside[i - 1] < 0) piece(i - stub, i);        // going behind
    if (inside[i] < 0 && inside[i - 1] >= 0) piece(i - 1, i - 1 + stub); // coming out
  }
  return d;
}

function step(rope, target) {
  if (reduceMotion.matches) { rope.m = { ...target }; rope.v = { x: 0, y: 0 }; return true; }
  // A soft, slightly bouncy spring towards where the rope would hang at rest.
  rope.v.x = rope.v.x * 0.84 + (target.x - rope.m.x) * 0.075;
  rope.v.y = rope.v.y * 0.84 + (target.y - rope.m.y) * 0.075;
  rope.m.x += rope.v.x;
  rope.m.y += rope.v.y;
  const settled = Math.abs(rope.v.x) + Math.abs(rope.v.y) < 0.03 && Math.abs(target.x - rope.m.x) + Math.abs(target.y - rope.m.y) < 0.2;
  if (settled) rope.m = { ...target };
  return settled;
}

/** Stored links plus the automatic ones from parents to subtasks shown as notes. */
function allLinks() {
  const out = [...store.board.links];
  for (const t of store.board.tasks) {
    if (!t.parentId) continue;
    const p = store.get(t.parentId);
    if (p?.subtaskView === "nodes") out.push({ id: `sub:${t.id}`, from: p.id, to: t.id, type: "parent", auto: true });
  }
  return out;
}

/** The colour of a card, for the ends of a line that leads to it. */
function cardColour(id) {
  const el = core.els.get(id);
  const hue = el?.style.getPropertyValue("--hue");
  return hue ? `hsl(${hue} ${el.style.getPropertyValue("--sat") || "80%"} 60%)` : "var(--accent)";
}

export function renderLinks({ physics = false } = {}) {
  if (!svg) return;
  // Read every card's box first, then write, so the browser lays out the page only once.
  const boxes = new Map();
  for (const [id, el] of core.els) {
    if (!el.isConnected || el.classList.contains("folding")) continue;
    boxes.set(id, { x: parseFloat(el.style.left), y: parseFloat(el.style.top), hw: el.offsetWidth / 2, hh: el.offsetHeight / 2 });
  }
  const jobs = [];
  for (const l of allLinks()) {
    const a = store.get(l.from), b = store.get(l.to);
    if (!a || !b || !core.isVisible(a) || !core.isVisible(b)) continue;
    jobs.push({ l, def: LINK_TYPES[l.type] || LINK_TYPES.related, A: boxes.get(a.id) || boxOf(a), B: boxes.get(b.id) || boxOf(b) });
  }
  const visible = new Set();
  let moving = false;
  for (const { l, def, A, B } of jobs) {
    let rope = ropes.get(l.id);
    const gapB = def.directed ? 9 : 6;
    // Cards near the link (not its own two) are what it should try to go around.
    const pad = 220;
    const minX = Math.min(A.x - A.hw, B.x - B.hw) - pad, maxX = Math.max(A.x + A.hw, B.x + B.hw) + pad;
    const minY = Math.min(A.y - A.hh, B.y - B.hh) - pad, maxY = Math.max(A.y + A.hh, B.y + B.hh) + pad;
    const obstacles = [];
    for (const [id, o] of boxes) {
      if (id === l.from || id === l.to || o.x + o.hw < minX || o.x - o.hw > maxX || o.y + o.hh < minY || o.y - o.hh > maxY) continue;
      obstacles.push(o);
    }
    // Physics frames reuse the route; everything else (moving a card, zooming…) may pick a better one.
    const route = physics && rope?.route ? rope.route : chooseRoute(A, B, gapB, obstacles, rope?.route);
    const shape = restShape(sideAnchor(A, route.s1, 6), NORMAL[route.s1], sideAnchor(B, route.s2, gapB), NORMAL[route.s2], route.reach);
    if (!rope) ropes.set(l.id, (rope = { m: { ...shape.target }, v: { x: 0, y: 0 } }));
    rope.route = route;
    if (physics) { if (!step(rope, shape.target)) moving = true; }
    else if (Math.abs(shape.target.x - rope.m.x) + Math.abs(shape.target.y - rope.m.y) > 0.2) moving = true;
    const pts = curve(shape, rope.m);
    const d = pathOf(pts);

    visible.add(l.id);
    let nodes = renderedLinks.get(l.id);
    if (!nodes) {
      const line = document.createElementNS(SVG, "path");
      const ends = document.createElementNS(SVG, "path");
      ends.setAttribute("class", "link-ends");
      const hit = document.createElementNS(SVG, "path");
      hit.setAttribute("class", "link-hit");
      hit.dataset.link = l.id;
      const chip = document.createElement("button");
      chip.dataset.link = l.id;
      chip.title = l.auto ? "Subtask link" : "Change link type";
      linesGroup.append(line, ends, hit);
      chips.appendChild(chip);
      nodes = { line, ends, hit, chip };
      renderedLinks.set(l.id, nodes);
    }
    const { line, ends, hit, chip } = nodes;
    const cls = `link link-${l.type}`;
    if (line.getAttribute("class") !== cls) line.setAttribute("class", cls);
    line.setAttribute("d", d);
    if (def.directed) line.setAttribute("marker-end", "url(#link-arrow)");
    else line.removeAttribute("marker-end");
    ends.setAttribute("d", hiddenEnds(pts, obstacles));
    ends.style.stroke = cardColour(l.to);
    hit.setAttribute("d", d);
    chip.hidden = !def.chip;
    chip.className = `link-chip chip-${l.type}`;
    if (chip.textContent !== def.chip) chip.textContent = def.chip;
    chip.style.left = `${rope.m.x.toFixed(1)}px`;
    chip.style.top = `${rope.m.y.toFixed(1)}px`;
  }
  for (const [id, { line, ends, hit, chip }] of renderedLinks) {
    if (visible.has(id)) continue;
    line.remove();
    ends.remove();
    hit.remove();
    chip.remove();
    renderedLinks.delete(id);
    ropes.delete(id);
  }
  // Keep swinging until every rope has settled.
  if (moving && !animating) {
    animating = requestAnimationFrame(() => { animating = 0; renderLinks({ physics: true }); });
  }
}

let pending = 0;
export function renderLinksSoon() {
  if (pending) return;
  pending = requestAnimationFrame(() => { pending = 0; renderLinks(); });
}

export function drawTemp(from, to) {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const sag = Math.min(MAX_SAG, Math.sqrt(0.375 * dist * SLACK));
  const cx = (from.x + to.x) / 2, cy = (from.y + to.y) / 2 + sag * 2;
  tempPath.setAttribute("d", `M${from.x},${from.y} Q${cx.toFixed(1)},${cy.toFixed(1)} ${to.x},${to.y}`);
}
export function clearTemp() {
  tempPath.setAttribute("d", "");
}

// ---------- Creating & editing links ----------
function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : `l-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Link two elements (or return the existing link between them). */
export function connect(fromId, toId, type = "related") {
  const existing = store.board.links.find(
    (l) => (l.from === fromId && l.to === toId) || (l.from === toId && l.to === fromId),
  );
  if (existing) return existing;
  const iso = new Date().toISOString();
  const link = { id: newId(), from: fromId, to: toId, type, createdAt: iso, updatedAt: iso };
  store.addLink(link);
  return link;
}

const short = (t) => {
  const s = (t?.title || "Untitled").replace(/\s+/g, " ").trim();
  return `“${s.length > 22 ? `${s.slice(0, 21)}…` : s}”`;
};

/** The dropdown for choosing what a link means. */
export function showLinkMenu(linkId, sx, sy, { onClose } = {}) {
  if (linkId.startsWith("sub:")) {
    // The automatic line from a parent to a subtask shown as a note.
    const child = store.get(linkId.slice(4));
    if (!child?.parentId) return;
    showMenu(sx, sy, [
      { header: `${short(child)} is a subtask of ${short(store.get(child.parentId))}` },
      { label: "Fold subtasks into the card", icon: "⤡", onClick: () => core.setSubtaskView(child.parentId, "list") },
      { label: "Detach this subtask", icon: "↸", danger: true, onClick: () => core.detachSubtask(child.id) },
    ], { onClose, className: "link-menu" });
    return;
  }
  const l = store.getLink(linkId);
  if (!l) return;
  const A = short(store.get(l.from)), B = short(store.get(l.to));
  const setType = (type) => () => { store.updateLink(linkId, { type }); core.render(); };
  showMenu(sx, sy, [
    { header: "What does this link mean?" },
    ...(l.type === "attachment" ? [{ label: "Attachment", checked: true }] : []),
    { label: "Related", hint: "Just connected", checked: l.type === "related", onClick: setType("related") },
    { label: "Parent → subtask", hint: `${B} becomes a subtask of ${A}`, checked: false, onClick: () => {
      // Subtasks aren't links any more: the card joins A's subtasks (shown as notes) instead.
      const parent = store.get(l.from);
      if (store.get(l.to)?.kind !== "task" || parent?.kind !== "task") return;
      core.removeLink(linkId, { silent: true });
      if (parent.subtaskView !== "nodes") store.update(parent.id, { subtaskView: "nodes" }, { quiet: true });
      core.makeSubtask(l.to, l.from);
    } },
    { label: "Dependency", hint: `${B} waits until ${A} is done`, checked: l.type === "blocks", onClick: setType("blocks") },
    { label: "Optional (OR)", hint: `Either ${A} or ${B} is enough`, checked: l.type === "or", onClick: setType("or") },
    { separator: true },
    {
      label: "Swap direction", icon: "⇄", disabled: !LINK_TYPES[l.type]?.directed,
      onClick: () => { store.updateLink(linkId, { from: l.to, to: l.from }); core.render(); },
    },
    { label: "Remove link", icon: "✕", danger: true, onClick: () => core.removeLink(linkId) },
  ], { onClose, className: "link-menu" });
}

// ---------- What links mean ----------
/**
 * For every element: its subtasks, parents, unfinished blockers and OR partners.
 * Also works out which tasks are "covered" (an OR partner is done).
 */
export function computeRelations() {
  const rel = new Map();
  const get = (id) => {
    let r = rel.get(id);
    if (!r) rel.set(id, (r = { children: [], parents: [], blockers: [], blocking: [], or: [] }));
    return r;
  };
  const byId = new Map(store.board.tasks.map((t) => [t.id, t]));
  for (const l of store.board.links) {
    if (!isTask(byId.get(l.from)) || !isTask(byId.get(l.to))) continue;
    if (l.type === "parent") { get(l.from).children.push(l.to); get(l.to).parents.push(l.from); }
    else if (l.type === "blocks") { get(l.to).blockers.push(l.from); get(l.from).blocking.push(l.to); }
    else if (l.type === "or") { get(l.from).or.push(l.to); get(l.to).or.push(l.from); }
  }
  const coveredBy = (t) => {
    if (t.completedAt) return null;
    const partner = (rel.get(t.id)?.or || []).map((id) => byId.get(id)).find((p) => isTask(p) && p.completedAt);
    return partner || null;
  };
  const isDone = (t) => !!t && (!!t.completedAt || !!coveredBy(t));
  return {
    of: (id) => rel.get(id) || { children: [], parents: [], blockers: [], blocking: [], or: [] },
    coveredBy,
    isDone,
    openBlockers: (id) => (rel.get(id)?.blockers || []).map((b) => byId.get(b)).filter((b) => b && !isDone(b)),
    progress: (id) => {
      const kids = (rel.get(id)?.children || []).map((c) => byId.get(c)).filter(Boolean);
      return kids.length ? { done: kids.filter(isDone).length, total: kids.length } : null;
    },
  };
}
