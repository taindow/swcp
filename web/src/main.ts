import "./style.css";

import { loadDays, loadPhotos, loadProfile, loadRoute, loadStats } from "./data";
import { addRoute, createMap, highlightDay, routeBounds } from "./map";
import { Photos } from "./photos";
import { addRouteHover } from "./routeHover";
import { Story } from "./story";

const loader = document.getElementById("loader")!;

/** Replace the loading message with a friendly explanation (keeps the title and line). */
function fail(message: string) {
  loader.classList.remove("is-done");
  loader.classList.add("is-error");
  loader.querySelector(".loader-msg")!.textContent = message;
}

function hasWebGL() {
  const c = document.createElement("canvas");
  return !!(c.getContext("webgl2") || c.getContext("webgl"));
}

async function main() {
  if (!hasWebGL()) {
    fail("This map needs WebGL, which this browser or device has turned off. Try another browser, or turn on hardware acceleration.");
    return;
  }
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
  if (import.meta.env.DEV) (window as unknown as { __map: unknown }).__map = map; // for local debugging only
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
  // Clicking the route selects the day in the story but leaves the camera where it is.
  addRouteHover(map, profile, days, (day) => story.selectDay(day, false));

  // Lift the curtain once the first view has drawn (or after a few seconds regardless).
  const reveal = () => loader.classList.add("is-done");
  map.once("idle", reveal);
  setTimeout(reveal, 5000);
  map.getCanvas().addEventListener("webglcontextlost", () =>
    fail("The map stopped drawing (the graphics context was lost). Reload the page to carry on."),
  );
}

main().catch((err) => {
  console.error(err);
  fail(`Sorry, the map couldn't load (${err.message}). Check your connection and reload.`);
});
