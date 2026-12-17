// Compact, keyboard- and touch-accessible notes for dashboard figures.
(function () {
  "use strict";
  const ns = "http://www.w3.org/2000/svg";
  let nextId = 0;
  function icon(kind) {
    const s = document.createElementNS(ns, "svg");
    s.setAttribute("viewBox", "0 0 20 20"); s.setAttribute("aria-hidden", "true");
    function shape(tag, attrs) {
      const n = document.createElementNS(ns, tag);
      Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); s.append(n);
    }
    if (kind === "filter") {
      shape("path", { d: "M2 4h16l-6 7v5l-4 2v-7z", fill: "none", stroke: "currentColor", "stroke-width": 1.5 });
    } else {
      shape("circle", { cx: 10, cy: 10, r: 8, fill: "none", stroke: "currentColor", "stroke-width": 1.5 });
      shape("path", { d: "M10 9v5M10 6v1", stroke: "currentColor", "stroke-width": 1.7 });
    }
    return s;
  }
  function add(anchor, text, label) {
    const wrap = document.createElement("span"), button = document.createElement("button"), tip = document.createElement("span");
    wrap.className = "flow-note"; button.type = "button"; button.className = "flow-note-button";
    button.setAttribute("aria-label", label); button.setAttribute("aria-expanded", "false"); button.append(icon("info"));
    tip.className = "flow-note-text"; tip.id = "flow-note-" + (++nextId); tip.setAttribute("role", "tooltip");
    tip.textContent = text; tip.hidden = true; button.setAttribute("aria-describedby", tip.id);
    let pinned = false;
    function place() {
      const r = button.getBoundingClientRect(), t = tip.getBoundingClientRect(), pad = 8;
      tip.style.left = Math.max(pad, Math.min(r.left, innerWidth - t.width - pad)) + "px";
      tip.style.top = (r.bottom + t.height + pad < innerHeight ? r.bottom + 5 : Math.max(pad, r.top - t.height - 5)) + "px";
    }
    function show() { tip.hidden = false; button.setAttribute("aria-expanded", "true"); wrap.dataset.open = ""; place(); }
    function hide() { pinned = false; tip.hidden = true; button.setAttribute("aria-expanded", "false"); delete wrap.dataset.open; }
    wrap._closeNote = hide;
    button.addEventListener("click", () => { if (pinned) hide(); else { pinned = true; show(); } });
    button.addEventListener("focus", show);
    wrap.addEventListener("focusout", e => { if (!wrap.contains(e.relatedTarget) && !pinned) hide(); });
    wrap.addEventListener("pointerenter", e => { if (e.pointerType === "mouse") show(); });
    wrap.addEventListener("pointerleave", e => { if (e.pointerType === "mouse" && !pinned && !wrap.contains(document.activeElement)) hide(); });
    wrap.addEventListener("keydown", e => { if (e.key === "Escape") { e.stopPropagation(); hide(); } });
    wrap.append(button, tip); anchor.append(" ", wrap); return wrap;
  }
  document.addEventListener("pointerdown", e => {
    document.querySelectorAll(".flow-note[data-open]").forEach(n => { if (!n.contains(e.target)) n._closeNote(); });
  });
  window.addEventListener("resize", () => document.querySelectorAll(".flow-note[data-open]").forEach(n => n._closeNote()));
  window.FlowNotes = { add, icon };
}());
