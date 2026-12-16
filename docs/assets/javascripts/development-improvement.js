// Inspect a single improvement series with pointer, touch or keyboard.
(function () {
  "use strict";
  function init() {
    document.querySelectorAll(".flow-rate-plot").forEach(function (plot) {
      const rows = JSON.parse(plot.dataset.ratePoints);
      const output = plot.querySelector(".flow-rate-inspect");
      const points = Array.from(plot.querySelectorAll("[data-rate-index]"));
      const available = rows.map((r, i) => r.rate === null ? -1 : i).filter(i => i >= 0);
      if (!available.length) return;
      let selected = -1;
      function number(value, suffix, lang) {
        if (value === null) return "—";
        if (Math.abs(value) < .05) value = 0;
        return new Intl.NumberFormat(lang, {
          maximumFractionDigits: 1, signDisplay: "exceptZero"
        }).format(value) + suffix;
      }
      function show(i) {
        if (!available.includes(i)) return;
        selected = i;
        const row = rows[i], lang = document.documentElement.lang === "ja" ? "ja" : "en";
        points.forEach(p => p.classList.toggle("is-selected", Number(p.dataset.rateIndex) === i));
        output.textContent = [
          row.date, number(row.rate, "%", lang),
          "Δ " + number(row.delta, " pp/d", lang),
          "Δ² " + number(row.acceleration, " pp/d²", lang),
          "n=" + row.n
        ].join(" · ");
        output.hidden = false;
      }
      function hide() {
        selected = -1;
        points.forEach(p => p.classList.remove("is-selected"));
        output.hidden = true;
      }
      function at(event) {
        const svg = Array.from(plot.querySelectorAll("svg")).find(s => s.getBoundingClientRect().width > 0);
        if (!svg) return;
        const box = svg.getBoundingClientRect();
        const x = (event.clientX - box.left) / box.width * svg.viewBox.baseVal.width;
        const left = Number(svg.dataset.plotLeft), right = Number(svg.dataset.plotRight);
        const index = (x - left) / (right - left) * (rows.length - 1);
        return available.reduce((best, i) => Math.abs(i - index) < Math.abs(best - index) ? i : best);
      }
      plot.addEventListener("pointermove", e => { const i = at(e); if (i !== selected) show(i); });
      plot.addEventListener("pointerdown", e => { plot.focus({ preventScroll: true }); show(at(e)); });
      plot.addEventListener("pointerleave", () => { if (document.activeElement !== plot) hide(); });
      plot.addEventListener("focus", () => { if (selected < 0) show(available[available.length - 1]); });
      plot.addEventListener("blur", hide);
      plot.addEventListener("keydown", function (event) {
        if (!["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(event.key)) return;
        event.preventDefault();
        if (event.key === "Escape") { hide(); return; }
        const n = available.indexOf(selected);
        if (event.key === "Home") show(available[0]);
        else if (event.key === "End") show(available[available.length - 1]);
        else show(available[Math.max(0, Math.min(available.length - 1, n + (event.key === "ArrowLeft" ? -1 : 1)))]);
      });
      document.addEventListener("flowlanguagechange", () => { if (selected >= 0) show(selected); });
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}());
