// Photos: round thumbnails on the map (grouped into numbered bubbles when zoomed out), a
// strip per day in the story, and a viewer (PhotoSwipe) in trip order. The viewer is a framed
// box over the map, beside the story panel (above the sheet on phones), not full screen.

import PhotoSwipe from "photoswipe";
import "photoswipe/style.css";
import { Marker, Popup, type GeoJSONSource, type Map } from "maplibre-gl";

import type { PhotoRecord } from "./data";

const BASE = import.meta.env.BASE_URL;
export const thumbUrl = (p: PhotoRecord) => `${BASE}photos/thumb/${p.id}.webp`;
const largeUrl = (p: PhotoRecord) => `${BASE}photos/large/${p.id}.webp`;
const LARGE_PX = 1920;
/** Photo pins only appear from about a day's scale; the whole-coast view stays clean. */
const MIN_PIN_ZOOM = 9;
const CAMERA = `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M9.2 4.5a1.5 1.5 0 0 0-1.3.8L7.2 6.6H5A2.5 2.5 0 0 0 2.5 9.1v8.4A2.5 2.5 0 0 0 5 20h14a2.5 2.5 0 0 0 2.5-2.5V9.1A2.5 2.5 0 0 0 19 6.6h-2.2l-.7-1.3a1.5 1.5 0 0 0-1.3-.8Zm2.8 4.4a4.3 4.3 0 1 1 0 8.6 4.3 4.3 0 0 1 0-8.6Zm0 2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6Z"/></svg>`;

const when = (p: PhotoRecord) => {
  const d = new Date(p.time);
  const date = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
  return `${date} · ${time}`;
};

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export class Photos {
  private markers = new globalThis.Map<string, { marker: Marker; day: number }>();
  private frame = 0;
  private activeDay = 0;
  private popup?: Popup;

  constructor(
    private map: Map,
    readonly photos: PhotoRecord[],
  ) {
    const features = photos.flatMap((p, i) =>
      p.lon === undefined || p.lat === undefined
        ? []
        : [{ type: "Feature" as const, properties: { i }, geometry: { type: "Point" as const, coordinates: [p.lon, p.lat] } }],
    );
    map.addSource("photos", {
      type: "geojson",
      data: { type: "FeatureCollection", features },
      cluster: true,
      clusterRadius: 46,
      clusterMaxZoom: 15,
      clusterProperties: { first: ["min", ["get", "i"]] },
    });
    // Invisible layer so MapLibre loads the source; the visible markers are HTML.
    map.addLayer({ id: "photos-anchor", type: "circle", source: "photos", paint: { "circle-opacity": 0, "circle-radius": 1 } });
    const schedule = () => {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => this.update());
    };
    map.on("moveend", schedule);
    const toggle = () => map.getContainer().classList.toggle("hide-photo-pins", map.getZoom() < MIN_PIN_ZOOM);
    map.on("zoom", toggle);
    toggle();
    map.on("sourcedata", (e) => e.sourceId === "photos" && e.isSourceLoaded && schedule());
    schedule();
  }

  /** Story: photos from other days fade back while a day is selected (0 = none). */
  setActiveDay(day: number) {
    this.activeDay = day;
    for (const { marker, day: d } of this.markers.values()) {
      marker.getElement().classList.toggle("is-dim", !!day && d !== day);
    }
  }

  private update() {
    if (!this.map.getSource("photos")) return;
    const seen = new Set<string>();
    for (const f of this.map.querySourceFeatures("photos")) {
      const props = f.properties as { cluster?: boolean; cluster_id?: number; point_count?: number; first?: number; i?: number };
      const key = props.cluster ? `c${props.cluster_id}` : `p${props.i}`;
      if (seen.has(key)) continue; // features repeat across tiles
      seen.add(key);
      if (this.markers.has(key)) continue;
      const idx = (props.cluster ? props.first : props.i)!;
      const photo = this.photos[idx];
      const el = document.createElement("button");
      el.type = "button";
      el.className = props.cluster ? "photo-pin is-group" : "photo-pin";
      el.innerHTML = props.cluster ? `${CAMERA}<span>${props.point_count}</span>` : `<i>${CAMERA}</i>`;
      el.setAttribute("aria-label", props.cluster ? `${props.point_count} photos` : `Photo, ${when(photo)}`);
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        if (props.cluster) this.expand(props.cluster_id!, (f.geometry as GeoJSON.Point).coordinates as [number, number], idx);
        else this.showPopup(idx);
      });
      // Single pins point at the spot (teardrop tip at the bottom); groups sit centred.
      const marker = new Marker({ element: el, anchor: props.cluster ? "center" : "bottom" })
        .setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number])
        .addTo(this.map);
      const day = photo.day;
      el.classList.toggle("is-dim", !!this.activeDay && day !== this.activeDay);
      this.markers.set(key, { marker, day });
    }
    for (const [key, { marker }] of this.markers) {
      if (!seen.has(key)) {
        marker.remove();
        this.markers.delete(key);
      }
    }
  }

  /** Fly to where a photo was taken and open its popup (unplaced photos open the viewer). */
  focus(index: number) {
    const p = this.photos[index];
    if (p.lon === undefined || p.lat === undefined) return this.open(index);
    this.popup?.remove();
    this.map.flyTo({
      center: [p.lon, p.lat],
      zoom: Math.max(this.map.getZoom(), 15.5),
      pitch: Math.max(this.map.getPitch(), 50),
      duration: 1800,
      essential: true,
    });
    this.map.once("moveend", () => this.showPopup(index));
  }

  /** Placed photos from the same day, in time order (for stepping in the popup). */
  private dayPlaced(day: number) {
    return this.photos.map((p, i) => [p, i] as const).filter(([p]) => p.day === day && p.lon !== undefined).map(([, i]) => i);
  }

  /** A speech-bubble popup on the map with the photo a little larger; click it to enlarge. */
  showPopup(index: number) {
    const p = this.photos[index];
    if (p.lon === undefined || p.lat === undefined) return this.open(index);
    const siblings = this.dayPlaced(p.day);
    const k = siblings.indexOf(index);
    const portrait = p.h > p.w;
    const el = document.createElement("div");
    el.className = "photo-pop";
    el.innerHTML = `
      <button type="button" class="pop-img" title="Enlarge" style="aspect-ratio:${p.w}/${p.h}">
        <img src="${thumbUrl(p)}" alt="">
      </button>
      <div class="pop-bar">
        <button type="button" class="pop-step" data-step="-1" title="Previous photo this day" ${k <= 0 ? "disabled" : ""}>‹</button>
        <p><b>Day ${p.day}</b> · ${when(p)}${p.caption ? `<br><span>${esc(p.caption)}</span>` : ""}</p>
        <button type="button" class="pop-step" data-step="1" title="Next photo this day" ${k >= siblings.length - 1 ? "disabled" : ""}>›</button>
        <button type="button" class="pop-enlarge" title="Enlarge">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>
        </button>
      </div>`;
    // Sharper image once the large version has loaded.
    const big = new Image();
    big.onload = () => (el.querySelector("img")!.src = big.src);
    big.src = largeUrl(p);
    el.querySelector(".pop-img")!.addEventListener("click", () => this.open(index));
    el.querySelector(".pop-enlarge")!.addEventListener("click", () => this.open(index));
    for (const b of el.querySelectorAll<HTMLButtonElement>(".pop-step")) {
      b.addEventListener("click", () => {
        const next = siblings[k + Number(b.dataset.step)];
        if (next === undefined) return;
        this.showPopup(next);
        const q = this.photos[next];
        // Keep it on screen.
        const pt = this.map.project([q.lon!, q.lat!]);
        const c = this.map.getContainer();
        if (pt.x < 80 || pt.y < 200 || pt.x > c.clientWidth - 80 || pt.y > c.clientHeight - 40) {
          this.map.easeTo({ center: [q.lon!, q.lat!], duration: 600 });
        }
      });
    }
    this.popup?.remove();
    this.popup = new Popup({ className: "photo-popup", offset: 26, maxWidth: "none", closeButton: true, focusAfterOpen: false })
      .setLngLat([p.lon, p.lat])
      .setDOMContent(el)
      .addTo(this.map);
    el.style.setProperty("--pop-w", portrait ? "240px" : "300px");
  }

  private async expand(clusterId: number, at: [number, number], first: number) {
    const src = this.map.getSource("photos") as GeoJSONSource;
    const zoom = await src.getClusterExpansionZoom(clusterId);
    // Photos taken at the same spot never split apart: show the first in the popup instead
    // (‹ › steps through the rest).
    if (zoom > 15 || zoom <= this.map.getZoom()) return this.showPopup(first);
    this.map.easeTo({ center: at, zoom: Math.max(zoom, this.map.getZoom() + 1), duration: 800 });
  }

  /** Where the viewer box goes: the map area beside the story panel, capped to a sensible size. */
  private boxRect() {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const story = document.getElementById("story");
    const r = story && !story.hidden ? story.getBoundingClientRect() : null;
    let area: { l: number; t: number; r: number; b: number };
    const phone = window.matchMedia("(max-width: 720px)").matches;
    if (phone) {
      area = { l: 8, t: 8, r: W - 8, b: (r ? r.top : H) - 8 };
    } else {
      area = { l: (r ? r.right : 0) + 24, t: 24, r: W - 64, b: H - 24 }; // clear of the map controls
    }
    // On desktop leave a frame of map showing around the box.
    const fill = phone ? 1 : 0.88;
    const w = Math.min((area.r - area.l) * fill, 1200);
    const h = Math.min((area.b - area.t) * fill, 860);
    const box = { l: area.l + (area.r - area.l - w) / 2, t: area.t + (area.b - area.t - h) / 2, w, h };
    const root = document.documentElement.style;
    root.setProperty("--box-l", `${box.l}px`);
    root.setProperty("--box-t", `${box.t}px`);
    root.setProperty("--box-w", `${box.w}px`);
    root.setProperty("--box-h", `${box.h}px`);
    return box;
  }

  /** Viewer at photo `index`, swiping through every photo in trip order. */
  open(index: number) {
    this.popup?.remove();
    this.boxRect();
    const backdrop = document.createElement("div");
    backdrop.className = "photo-backdrop";
    document.body.append(backdrop);
    const pswp = new PhotoSwipe({
      mainClass: "swcp-box",
      // PhotoSwipe sizes photos to the viewport; give it the box instead (recomputed on resize).
      getViewportSizeFn: () => {
        const b = this.boxRect();
        return { x: b.w, y: b.h };
      },
      bgClickAction: "close",
      dataSource: this.photos.map((p) => {
        const s = Math.min(1, LARGE_PX / Math.max(p.w, p.h));
        return { src: largeUrl(p), msrc: thumbUrl(p), width: Math.round(p.w * s), height: Math.round(p.h * s), alt: "" };
      }),
      index,
      bgOpacity: 0.94,
      showHideAnimationType: "fade",
      wheelToZoom: true,
      padding: { top: 52, bottom: 64, left: 12, right: 12 },
    });
    backdrop.addEventListener("click", () => pswp.close());
    pswp.on("close", () => backdrop.classList.add("is-closing"));
    pswp.on("destroy", () => backdrop.remove());
    pswp.on("uiRegister", () => {
      pswp.ui!.registerElement({
        name: "swcp-caption",
        order: 9,
        isButton: false,
        appendTo: "root",
        onInit: (el) => {
          const set = () => {
            const p = this.photos[pswp.currIndex];
            el.innerHTML = `<p class="when"><b>Day ${p.day}</b> · ${when(p)}</p>${p.caption ? `<p>${esc(p.caption)}</p>` : ""}`;
          };
          pswp.on("change", set);
          set();
        },
      });
      pswp.ui!.registerElement({
        name: "swcp-map",
        order: 8,
        isButton: true,
        title: "Show on map",
        html: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/></svg>`,
        onInit: (el) => {
          const set = () => {
            const p = this.photos[pswp.currIndex];
            (el as HTMLElement).style.visibility = p.lon === undefined ? "hidden" : "visible";
          };
          pswp.on("change", set);
          set();
        },
        onClick: () => {
          const p = this.photos[pswp.currIndex];
          if (p.lon === undefined || p.lat === undefined) return;
          pswp.close();
          this.map.flyTo({ center: [p.lon, p.lat], zoom: 16, pitch: Math.max(this.map.getPitch(), 55), duration: 2200 });
        },
      });
    });
    pswp.init();
  }
}
