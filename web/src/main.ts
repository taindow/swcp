import "./style.css";

import { loadDays, loadRoute, loadStats } from "./data";
import { addRoute, createMap, highlightDay, routeBounds } from "./map";
import { Story } from "./story";

async function main() {
  const devView = location.hash.startsWith("#map=");
  const [map, route, days, stats] = await Promise.all([createMap("map"), loadRoute(), loadDays(), loadStats()]);
  const layers = addRoute(map, route, days);
  new Story(map, layers, days, stats, routeBounds(route), (day) => highlightDay(map, day), { keepCamera: devView });
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<p class="fatal">Couldn't load the map: ${err.message}</p>`);
});
