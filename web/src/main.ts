import "./style.css";

import { loadDays, loadProfile, loadRoute, loadStats } from "./data";
import { addRoute, createMap, highlightDay, routeBounds } from "./map";
import { ElevationProfile } from "./profile";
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
  const elevation = new ElevationProfile(document.getElementById("profile")!, profile, days, map);
  new Story(map, [...layers, elevation], days, stats, routeBounds(route), (day) => highlightDay(map, day), {
    keepCamera: devView,
    onSection: (el) => elevation.mountIn(el),
  });
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<p class="fatal">Couldn't load the map: ${err.message}</p>`);
});
