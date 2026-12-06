import "./style.css";

import { loadDays, loadRoute, loadStats, type Stats } from "./data";
import { addRoute, createMap, routeBounds } from "./map";
import { feet, miles, UNIT } from "./units";

const fmtDate = (iso: string) =>
  new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long" });

function renderTitle(stats: Stats) {
  const el = document.getElementById("title")!;
  el.querySelector(".dates")!.textContent = `${fmtDate(stats.start_date)} – ${fmtDate(stats.end_date)} 2026 · ${stats.calendar_days} days`;
  const items: [string, string][] = [
    [miles(stats.strava_distance_km), UNIT.distanceLong],
    [feet(stats.strava_ascent_m), `${UNIT.elevation} climbed`],
    [String(stats.walking_days), "days walking"],
  ];
  el.querySelector(".stats")!.innerHTML = items
    .map(([v, k]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
    .join("");
  el.hidden = false;
}

async function main() {
  const [map, route, days, stats] = await Promise.all([createMap("map"), loadRoute(), loadDays(), loadStats()]);
  addRoute(map, route, days);
  renderTitle(stats);
  if (!location.hash) map.fitBounds(routeBounds(route), { padding: 60, duration: 0 });
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<p class="fatal">Couldn't load the map: ${err.message}</p>`);
});
