// Progressive enhancement for the statically rendered development flow charts.
(function () {
  "use strict";

  function init() {
    const control = document.querySelector(".flow-range-control");
    if (!control) return;
    const locale = window.FlowLocale;
    if (locale) locale.init();
    function tr(value) { return locale ? locale.text(value) : value; }
    const charts = Array.from(document.querySelectorAll("[data-flow-chart]"));
    const points = new WeakMap();
    const live = document.querySelector(".flow-live");
    let selectedDate = null;

    charts.forEach(function (chart) {
      try {
        points.set(chart, JSON.parse(chart.dataset.flowPoints));
        chart.tabIndex = 0;
        chart.setAttribute("aria-label", tr(chart.dataset.flowChart + " · Use left and right arrow keys to compare dates."));
      } catch (_) {
        points.set(chart, []);
      }
    });

    function visibleCharts() {
      return charts.filter(function (chart) {
        return !chart.closest("details:not([open])") && chart.getClientRects().length > 0;
      });
    }

    function indexForDate(data, day) {
      return data.findIndex(function (point) { return point[0] <= day && day <= point[1]; });
    }

    function showDate(day, announce, source) {
      selectedDate = day;
      const reset = document.querySelector(".flow-clear");
      if (reset) reset.hidden = false;
      let message = "";
      visibleCharts().forEach(function (chart) {
        const data = points.get(chart) || [];
        const index = indexForDate(data, day);
        const line = chart.querySelector(".flow-crosshair");
        const output = chart.querySelector(".flow-inspect");
        if (index < 0 || !line || !output) {
          if (line) line.classList.remove("is-selected");
          chart.classList.remove("flow-has-selection");
          if (output) output.replaceChildren();
          return;
        }
        const svg = chart.querySelector(":scope > svg");
        const left = Number(svg.dataset.plotLeft);
        const width = Number(svg.dataset.plotWidth);
        const x = left + width * (data.length <= 1 ? 0.5 : index / (data.length - 1));
        line.setAttribute("x1", x);
        line.setAttribute("x2", x);
        line.classList.add("is-selected");
        const point = data[index];
        const period = point[0] === point[1] ? point[0] : point[0] + " – " + point[1];
        output.replaceChildren();
        const date = document.createElement("time");
        date.dateTime = point[0];
        date.textContent = period;
        output.append(date);
        const values = point[2].filter(function (entry) { return entry.value !== null; });
        const sharedN = values.length && values[0].n != null &&
          values.every(function (entry) { return entry.n === values[0].n; }) ? values[0].n : null;
        const sharedDays = values.length && values[0].days != null &&
          values.every(function (entry) { return entry.days === values[0].days; }) ? values[0].days : null;
        const announcements = [];
        point[2].forEach(function (entry, i) {
          const item = document.createElement("span");
          item.className = "flow-inspect-series";
          item.dataset.series = String(i % 3 + 1);
          const sample = sharedN === null && entry.n != null ? " (n=" + entry.n + ")" : "";
          const days = sharedDays === null && entry.days != null ? " (" + entry.days + "/7 d)" : "";
          item.textContent = tr(entry.name) + " " + (entry.value === null ? "—" : entry.value) + sample + days;
          output.append(item);
          announcements.push(item.textContent);
          if (entry.comparison) {
            const context = document.createElement("span");
            context.className = "flow-delta-context";
            const c = entry.comparison;
            context.textContent = c.before + " → " + c.after + " · n=" + c.beforeN + "→" + c.afterN;
            output.append(context);
            announcements.push(context.textContent);
          }
          if (entry.accelerationComparison) {
            const context = document.createElement("span");
            context.className = "flow-delta-context";
            const c = entry.accelerationComparison;
            context.textContent = "Δ " + c.previous + " → " + c.current + " · n=" + c.counts.join("→");
            output.append(context);
            announcements.push(context.textContent);
          }
        });
        if (sharedN !== null) {
          const sample = document.createElement("span");
          sample.className = "flow-inspect-n";
          sample.textContent = "n=" + sharedN;
          output.append(sample);
          announcements.push(sample.textContent);
        }
        if (sharedDays !== null && sharedDays < 7) {
          const days = document.createElement("span");
          days.className = "flow-inspect-n";
          days.textContent = sharedDays + "/7 d";
          output.append(days);
          announcements.push(days.textContent);
        }
        chart.classList.add("flow-has-selection");
        if (chart === source) message = tr(chart.dataset.flowChart) + ": " + period + ", " + announcements.join(", ");
      });
      if (announce && live) live.textContent = message || tr("Selected " + day);
    }

    function clear() {
      selectedDate = null;
      const reset = document.querySelector(".flow-clear");
      if (reset) reset.hidden = true;
      charts.forEach(function (chart) {
        const line = chart.querySelector(".flow-crosshair");
        const output = chart.querySelector(".flow-inspect");
        if (line) line.classList.remove("is-selected");
        chart.classList.remove("flow-has-selection");
        if (output) output.replaceChildren();
      });
      if (live) live.textContent = tr("Date selection cleared.");
    }

    charts.forEach(function (chart) {
      const svg = chart.querySelector(":scope > svg");
      function selectAt(event) {
        const matrix = svg.getScreenCTM();
        const data = points.get(chart) || [];
        if (!matrix || !data.length) return;
        const point = svg.createSVGPoint();
        point.x = event.clientX;
        point.y = event.clientY;
        const position = point.matrixTransform(matrix.inverse());
        const left = Number(svg.dataset.plotLeft);
        const width = Number(svg.dataset.plotWidth);
        if (position.x < left || position.x > left + width || position.y < 36 || position.y > 221) return;
        const index = Math.round((position.x - left) / width * (data.length - 1));
        showDate(data[index][0], false, chart);
      }
      if (svg) {
        svg.addEventListener("pointermove", function (event) {
          if (event.pointerType !== "touch") selectAt(event);
        });
        svg.addEventListener("click", function (event) {
          if (!event.target.closest("a")) selectAt(event);
        });
      }
      chart.addEventListener("keydown", function (event) {
        if (event.target !== chart || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const data = points.get(chart) || [];
        if (!data.length) return;
        event.preventDefault();
        let index = selectedDate ? indexForDate(data, selectedDate) : data.length - 1;
        if (index < 0) index = data.length - 1;
        if (event.key === "Home") index = 0;
        else if (event.key === "End") index = data.length - 1;
        else index = Math.max(0, Math.min(data.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1)));
        showDate(data[index][0], true, chart);
      });
    });

    control.addEventListener("change", function () {
      clear();
      if (live) live.textContent = tr("Chart period changed.");
    });
    document.addEventListener("flowlanguagechange", function () {
      charts.forEach(function (chart) {
        chart.setAttribute("aria-label", tr(chart.dataset.flowChart + " · Use left and right arrow keys to compare dates."));
      });
      if (selectedDate) showDate(selectedDate, false);
    });
    const reset = document.querySelector(".flow-clear");
    if (reset) reset.addEventListener("click", clear);

    function revealHistory(hash) {
      if (!hash || hash[0] !== "#") return;
      const target = document.getElementById(hash.slice(1));
      const history = target && target.closest("details.flow-history");
      if (history) history.open = true;
    }
    function openEventFromHash() {
      revealHistory(location.hash);
      if (!location.hash.startsWith("#flow-event-")) return;
      const target = document.getElementById(location.hash.slice(1));
      if (target && target.matches("details[data-flow-event-date]")) {
        target.open = true;
        selectEvent(target.dataset.flowEventDate);
      }
    }
    function selectEvent(day) {
      const chart = visibleCharts()[0];
      if (chart && indexForDate(points.get(chart) || [], day) < 0) {
        const history = document.getElementById("flow-range-history");
        if (history && !history.checked) {
          history.checked = true;
          history.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
      showDate(day, false);
    }
    document.addEventListener("click", function (event) {
      const anchor = event.target.closest('a[href^="#"]');
      if (anchor) revealHistory(anchor.getAttribute("href"));
      const link = event.target.closest('a[href^="#flow-event-"]');
      if (!link) return;
      const target = document.getElementById(link.getAttribute("href").slice(1));
      if (target && target.matches("details[data-flow-event-date]")) {
        target.open = true;
        selectEvent(target.dataset.flowEventDate);
      }
    });
    document.querySelectorAll("details[data-flow-event-date]").forEach(function (detail) {
      detail.addEventListener("toggle", function () {
        if (detail.open) selectEvent(detail.dataset.flowEventDate);
      });
    });
    window.addEventListener("hashchange", openEventFromHash);
    document.documentElement.classList.add("flow-js");
    openEventFromHash();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}());
