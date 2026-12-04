// Zoom-aware titles. When the canvas is zoomed out, a note's title grows to stay readable,
// but only as far as it still fits inside the card (the card itself never changes size).
//
// For each card we measure once (whenever its content or size changes) how much larger its title
// could be. CSS then uses min(that limit, 1 / zoom) via the --zinv variable set on #world, so
// zooming costs no extra work per card.

export const BOOST_BELOW_ZOOM = 0.75; // zoomed out further than this: titles grow, details hide
const MAX_BOOST = 5;

let host = null;

function measure(el) {
  host ??= Object.assign(document.createElement("div"), { className: "title-fit-host" });
  if (!host.isConnected) el.parentNode.appendChild(host);
  const clone = el.cloneNode(true);
  clone.classList.remove("title-boost", "can-boost", "distant", "editing", "dragging", "resizing");
  clone.style.left = "0px";
  clone.style.top = "0px";
  host.appendChild(clone);
  try {
    // An open subtask list folds away when zoomed out, so the card shouldn't keep its height.
    const list = clone.querySelector(".card-subtask-list");
    if (list) list.style.display = "none";
    const naturalHeight = clone.offsetHeight;
    clone.style.height = `${naturalHeight}px`;
    clone.classList.add("title-boost", "title-measure");
    const box = clone.querySelector(".note-content");
    const title = clone.querySelector(".title");
    const fits = (f) => {
      title.style.fontSize = `${f}em`;
      return title.scrollHeight <= box.clientHeight + 1 && title.scrollWidth <= title.clientWidth + 1;
    };
    if (!box || !title || !fits(1)) return { naturalHeight, max: 1 };
    let lo = 1, hi = MAX_BOOST;
    if (fits(hi)) lo = hi;
    for (let i = 0; i < 8 && hi - lo > 0.04; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid; else hi = mid;
    }
    return { naturalHeight, max: lo };
  } finally {
    clone.remove();
  }
}

/** Measure a task card if its content changed since last time. */
export function fitTitle(el) {
  // An open subtask list stays readable when zoomed out, so that card keeps its normal layout.
  const eligible = el.dataset.kind === "task" && el.dataset.noteStyle !== "circle" &&
    !el.classList.contains("editing") && !el.classList.contains("subtasks-open");
  if (!eligible) {
    el.classList.remove("can-boost");
    delete el.dataset.fitSig;
    return;
  }
  const sig = `${el.style.getPropertyValue("--s")}|${el.style.getPropertyValue("--note-width")}|${el.style.getPropertyValue("--note-height")}|${el.style.getPropertyValue("--fs")}|${el.dataset.noteStyle}|${el.className.replace(/\b(selected|title-boost|can-boost|distant|search-\w+|drop-target|link-target)\b/g, "")}|${el.textContent}`;
  if (el.dataset.fitSig === sig) return;
  el.dataset.fitSig = sig;
  const { naturalHeight, max } = measure(el);
  el.style.setProperty("--natural-h", `${naturalHeight}px`);
  el.style.setProperty("--title-max", max.toFixed(2));
  el.classList.toggle("can-boost", max > 1.08);
}

/** Forget measurements, e.g. once web fonts have loaded. */
export function refitAll(els) {
  for (const el of els) {
    delete el.dataset.fitSig;
    fitTitle(el);
  }
}
