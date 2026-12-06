// Hover the route to see which day it was ("Day 12 · Brixham to Strete"); click or tap it
// to fly to that day's story. The route is a custom WebGL layer, so there's nothing for
// MapLibre to hit-test: instead we snap to the nearest of the profile's 100 m points on screen.

import { Popup, type Map, type MapMouseEvent } from "maplibre-gl";

import type { DayRecord, Profile } from "./data";

const HIT_PX = 12;

export function addRouteHover(map: Map, profile: Profile, days: DayRecord[], onSelect: (day: number) => void) {
  // Day for each profile point.
  const dayOf = new Int16Array(profile.lon.length);
  for (const d of profile.days) {
    const a = Math.round((d.km_start * 1000) / profile.step_m);
    const b = Math.round((d.km_end * 1000) / profile.step_m);
    for (let i = a; i <= b && i < dayOf.length; i++) dayOf[i] = d.day;
  }
  const byDay = new globalThis.Map(days.map((d) => [d.day, d]));
  const label = (day: number) => {
    const d = byDay.get(day)!;
    const name = d.headline ?? (d.start_name && d.end_name ? `${d.start_name} to ${d.end_name}` : "");
    return `<b>Day ${day}</b>${name ? ` · ${name}` : ""}`;
  };

  const popup = new Popup({ closeButton: false, closeOnClick: false, className: "route-tip", offset: 14, maxWidth: "none" });
  let shown = 0;
  let frame = 0;

  const nearestDay = (x: number, y: number, radius: number) => {
    const [[w, s], [e, n]] = map.getBounds().toArray();
    const inView: number[] = [];
    for (let i = 0; i < profile.lon.length; i++) {
      const lon = profile.lon[i];
      const lat = profile.lat[i];
      if (lon >= w && lon <= e && lat >= s && lat <= n) inView.push(i);
    }
    const stride = Math.max(1, Math.floor(inView.length / 3000));
    let best = -1;
    let bestD = radius * radius;
    for (let k = 0; k < inView.length; k += stride) {
      const i = inView[k];
      const p = map.project([profile.lon[i], profile.lat[i]]);
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best < 0 ? null : { day: dayOf[best], lngLat: [profile.lon[best], profile.lat[best]] as [number, number] };
  };

  const hide = () => {
    if (!shown) return;
    shown = 0;
    popup.remove();
    map.getCanvas().style.cursor = "";
  };

  map.on("mousemove", (e: MapMouseEvent) => {
    if (e.originalEvent.buttons) return hide(); // dragging the map
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const hit = nearestDay(e.point.x, e.point.y, HIT_PX);
      if (!hit || !hit.day) return hide();
      popup.setLngLat(hit.lngLat);
      if (hit.day !== shown) popup.setHTML(label(hit.day));
      if (!shown) popup.addTo(map);
      shown = hit.day;
      map.getCanvas().style.cursor = "pointer";
    });
  });
  map.getCanvas().addEventListener("mouseleave", hide);
  map.on("movestart", hide);

  map.on("click", (e: MapMouseEvent) => {
    // A slightly bigger target for fingers.
    const touch = (e.originalEvent as PointerEvent).pointerType === "touch";
    const hit = nearestDay(e.point.x, e.point.y, touch ? HIT_PX * 2 : HIT_PX);
    if (hit?.day) {
      hide();
      onSelect(hit.day);
    }
  });
}
