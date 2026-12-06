import "./style.css";

import { loadDays, loadPhotos, loadProfile, loadRoute, loadStats } from "./data";
import { addRoute, createMap, highlightDay, routeBounds } from "./map";
import { Photos } from "./photos";
import { addRouteHover } from "./routeHover";
import { Story } from "./story";

async function main() {
  const devView = location.hash.startsWith("#map=");
  const [map, route, days, stats, profile, photoList] = await Promise.all([
    createMap("map"),
    loadRoute(),
    loadDays(),
    loadStats(),
    loadProfile(),
    loadPhotos(),
  ]);
  const layers = addRoute(map, route, days);
  const photos = new Photos(map, photoList);
  const story = new Story(
    map,
    layers,
    days,
    stats,
    routeBounds(route),
    (day) => {
      highlightDay(map, day);
      photos.setActiveDay(day);
    },
    { keepCamera: devView, photos: photoList, openPhoto: (i) => photos.focus(i) },
  );
  addRouteHover(map, profile, days, (day) => story.selectDay(day));
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<p class="fatal">Couldn't load the map: ${err.message}</p>`);
});
