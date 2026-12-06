import "./style.css";

import { loadDays, loadProfile, loadRoute, loadStats } from "./data";
import { addRoute, createMap, highlightDay, routeBounds } from "./map";
import { addRouteHover } from "./routeHover";
import { Story } from "./story";

async function main() {
  const devView = location.hash.startsWith("#map=");
  const [map, route, days, stats, profile] = await Promise.all([
    createMap("map"),
    loadRoute(),
    loadDays(),
    loadStats(),
    loadProfile(),
  ]);
  const layers = addRoute(map, route, days);
  const story = new Story(map, layers, days, stats, routeBounds(route), (day) => highlightDay(map, day), {
    keepCamera: devView,
  });
  addRouteHover(map, profile, days, (day) => story.selectDay(day));
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<p class="fatal">Couldn't load the map: ${err.message}</p>`);
});
