import {
  AttributionControl,
  LngLatBounds,
  Map,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type SkySpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 loads its worker from a sibling file; let Vite emit it and tell MapLibre where.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { FeatureCollection, Point } from "geojson";

import { PALETTE, basemapStyle } from "./basemap";
import { SatelliteControl, Terrain3DControl } from "./controls";
import { registerDemProtocol } from "./dem";
import { RouteLayer } from "./routeLayer";
import type { DayRecord, Route } from "./data";

setWorkerUrl(workerUrl);
registerDemProtocol();

// Free, keyless terrain. Fallback: AWS Terrain Tiles
//   tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"], tileSize: 256
const DEM = {
  // dem:// fills Mapterhorn's empty sea tiles with flat sea level (see dem.ts).
  tiles: ["dem://tiles.mapterhorn.com/{z}/{x}/{y}.webp"],
  tileSize: 512,
  encoding: "terrarium" as const,
  // ~1 m lidar-derived detail along the whole route (checked at every day's start).
  maxzoom: 16,
  attribution: '<a href="https://mapterhorn.com/attribution" target="_blank">© Mapterhorn</a>',
};

// Sea-floor depths for shading the sea (Mapterhorn has no bathymetry).
const BATHYMETRY = {
  tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
  tileSize: 256,
  encoding: "terrarium" as const,
  maxzoom: 10,
  attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank">Terrain Tiles</a>',
};

// Esri World Imagery: sharp aerial photography, keyless. (Free alternative: EOX Sentinel-2
// cloudless at 10 m/px, which is soft at coastal zooms.)
const SATELLITE = {
  tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
  tileSize: 256,
  maxzoom: 19,
  attribution:
    'Imagery © <a href="https://www.esri.com/" target="_blank">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
};

/**
 * Satellite mode: imagery sits *under* the sea fill, which becomes a translucent deep teal.
 * Inshore colour (turquoise coves) still shows through, while the seams between Esri's
 * offshore photos (sun glint, mismatched captures) are muted.
 */
function applySatelliteLook(map: Map, on: boolean) {
  map.setPaintProperty("water", "fill-color", on ? "#2c5462" : PALETTE.water);
  map.setPaintProperty("water", "fill-opacity", on ? 0.5 : 1);
  map.setLayoutProperty("bathymetry", "visibility", on ? "none" : "visible");
  // Imagery still loading in the distance (mid-flight) shows this instead of cream paper.
  map.setPaintProperty("background", "background-color", on ? "#3b4f45" : PALETTE.land);
  map.setSky(on ? SKY_SATELLITE : SKY);
}

// Drawn basemap layers hidden while the satellite imagery is showing.
const HIDDEN_ON_SATELLITE = [
  "landcover-wood",
  "landcover-scrub",
  "landcover-grass",
  "landcover-wetland",
  "landcover-sand",
  "landuse-residential",
  "waterway", "buildings", "path", "road-minor", "road-major-casing", "road-major", "rail",
  // Covered by the imagery anyway; hiding it also stops its DEM tiles loading.
  "hillshade"];

const TERRAIN_EXAGGERATION = 1.4;

const SKY: SkySpecification = {
  "sky-color": "#c3d6de",
  "horizon-color": "#efe9dd",
  "fog-color": PALETTE.land,
  "sky-horizon-blend": 0.7,
  "horizon-fog-blend": 0.35,
  "fog-ground-blend": 0.08,
  "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 10, 1, 12, 0],
};

// Aerial imagery is darker: a hazier, bluer horizon sits better with it.
const SKY_SATELLITE: SkySpecification = {
  ...SKY,
  "sky-color": "#a9c4d4",
  "horizon-color": "#dfe6ea",
  "fog-color": "#c9d5da",
  "fog-ground-blend": 0.12,
};

/** One colour for the whole walk. */
export const COLORS = {
  route: "#d24e2a",
  routeGlow: "#e8693f",
  routeCasing: "#fffaf3",
  ink: "#2f2b25",
} as const;

// The South West peninsula, framed with a little sea around it.
const SW_BOUNDS: [[number, number], [number, number]] = [
  [-5.85, 49.9],
  [-1.85, 51.3],
];

export async function createMap(container: string): Promise<Map> {
  const map = new Map({
    container,
    style: basemapStyle(),
    bounds: SW_BOUNDS,
    fitBoundsOptions: { padding: 40 },
    maxPitch: 78,
    attributionControl: false,
    // Story mode owns the URL (#day-12). A #map=zoom/lat/lng/bearing/pitch link still works
    // for sharing a precise view, and keeps updating while you pan.
    hash: location.hash.startsWith("#map=") ? "map" : false,
    fadeDuration: 200,
    // 3x phone screens draw 2.25x the pixels of 2x for little visible gain.
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
  });

  map.addControl(new AttributionControl({ compact: true }), "bottom-right");
  map.addControl(new NavigationControl({ visualizePitch: true }), "top-right");
  const terrain3d = new Terrain3DControl("terrain", TERRAIN_EXAGGERATION);
  map.addControl(terrain3d, "top-right");
  const satellite = new SatelliteControl("satellite", HIDDEN_ON_SATELLITE, (on) => applySatelliteLook(map, on));
  map.addControl(satellite, "top-right");
  map.addControl(new ScaleControl({ unit: "imperial" }), "bottom-right");

  await map.once("load");
  addTerrain(map);
  terrain3d.refresh();
  satellite.set(SatelliteControl.savedPreference() ?? true); // satellite by default
  // Start with the attribution collapsed to its ⓘ button (it opens expanded by default).
  map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
  return map;
}

function addTerrain(map: Map) {
  // Separate sources for hillshade and 3D terrain, as MapLibre recommends.
  map.addSource("hillshade", { type: "raster-dem", ...DEM });
  // 3D terrain needs less detail than the hillshade: z14 (≈3 m/px here) is plenty for the
  // mesh and loads far fewer tiles when zoomed in or looking towards the horizon.
  map.addSource("terrain", { type: "raster-dem", ...DEM, maxzoom: 14 });
  map.addSource("bathymetry", { type: "raster-dem", ...BATHYMETRY });

  // Depth tint: transparent at the shoreline (the pale water fill shows), deepening offshore.
  map.addLayer(
    {
      id: "bathymetry",
      type: "color-relief",
      source: "bathymetry",
      paint: {
        "color-relief-color": [
          "interpolate",
          ["linear"],
          ["elevation"],
          -120, "rgba(150, 182, 190, 1)",
          -60, "rgba(160, 189, 196, 1)",
          -30, "rgba(170, 198, 202, 0.9)",
          -12, "rgba(180, 206, 207, 0.6)",
          -4, "rgba(188, 213, 213, 0.2)",
          -1, "rgba(188, 213, 213, 0)",
        ],
        "color-relief-opacity": 1,
      },
    },
    "waterway",
  );

  map.addLayer(
    {
      id: "hillshade",
      type: "hillshade",
      source: "hillshade",
      paint: {
        "hillshade-method": "multidirectional",
        "hillshade-exaggeration": ["interpolate", ["linear"], ["zoom"], 6, 0.3, 9, 0.45, 12, 0.4, 15, 0.3],
        "hillshade-shadow-color": "#6d6352",
        "hillshade-highlight-color": "#fffbf2",
        "hillshade-accent-color": "#8a7d64",
      },
    },
    // Below the sea fill: land keeps its shading, and the DEM's empty sea tiles can't leave seams.
    "water",
  );

  map.addSource("satellite", { type: "raster", ...SATELLITE });
  map.addLayer(
    {
      id: "satellite",
      type: "raster",
      source: "satellite",
      layout: { visibility: "none" },
      paint: { "raster-saturation": -0.12, "raster-contrast": 0.04, "raster-fade-duration": 200 },
    },
    "water",
  );

  // 3D terrain itself is switched on/off by Terrain3DControl, following the camera pitch.
  map.setSky(SKY);
}

export function addRoute(map: Map, route: Route, days: DayRecord[]): RouteLayer[] {
  map.addSource("route", { type: "geojson", data: route, lineMetrics: true });

  const isTransfer = ["!=", ["get", "kind"], "walk"];
  map.addLayer({
    id: "route-transfer-label",
    type: "symbol",
    source: "route",
    filter: ["all", isTransfer, ["has", "label"]] as never,
    minzoom: 10,
    layout: {
      "symbol-placement": "line",
      "text-field": ["match", ["get", "kind"], "bus", "Bus", "ferry", "Ferry", ""],
      "text-font": ["Noto Sans Italic"],
      "text-size": 11,
      "text-letter-spacing": 0.08,
      "symbol-spacing": 400,
      "text-offset": [0, -0.9],
    },
    paint: { "text-color": COLORS.route, "text-halo-color": COLORS.routeCasing, "text-halo-width": 1.6 },
  });
  addDayMarkers(map, days);

  // The lines themselves are true 3D screen-space lines (routeLayer.ts): crisp at any tilt,
  // zoom or basemap. They sit under the day beads and labels.
  const style = { core: COLORS.route, casing: COLORS.routeCasing, glow: COLORS.routeGlow };
  const transfers = new RouteLayer(route, style, { id: "route-transfers", kinds: ["ferry", "bus", "gap"], dotted: true });
  const walk = new RouteLayer(route, style, { id: "route-walk", kinds: ["walk"] });
  map.addLayer(transfers, "route-transfer-label");
  map.addLayer(walk, "route-transfer-label");
  return [walk, transfers];
}

/** Story mode: emphasise the active day's start and end beads (0 = none). */
export function highlightDay(map: Map, day: number) {
  // Bead N marks the start of day N, so the active day runs from bead `day` to bead `day + 1`.
  const on = day ? ["match", ["get", "day"], [day, day + 1], 1, 0.35] : 1;
  const opacity = ["interpolate", ["linear"], ["zoom"], 7.5, 0, 8.5, on];
  map.setPaintProperty("day-beads", "circle-opacity", opacity as never);
  map.setPaintProperty("day-beads", "circle-stroke-opacity", opacity as never);
  map.setPaintProperty("day-labels", "text-opacity", on as never);
}

/** Small numbered beads where each day began, plus start and finish markers. */
function addDayMarkers(map: Map, days: DayRecord[]) {
  const first = days[0];
  const last = days[days.length - 1];
  const points: FeatureCollection<Point> = {
    type: "FeatureCollection",
    features: [
      ...days.slice(1).map((d) => ({
        type: "Feature" as const,
        properties: { kind: "day", day: d.day, label: String(d.day) },
        geometry: { type: "Point" as const, coordinates: d.start },
      })),
      {
        type: "Feature",
        properties: { kind: "start", day: first.day, label: "START\nSouth Haven Point" },
        geometry: { type: "Point", coordinates: first.start },
      },
      {
        type: "Feature",
        properties: { kind: "finish", day: last.day, label: "FINISH\nMinehead" },
        geometry: { type: "Point", coordinates: last.end },
      },
    ],
  };
  map.addSource("day-points", { type: "geojson", data: points });

  const isDay = ["==", ["get", "kind"], "day"];
  const isEnd = ["!=", ["get", "kind"], "day"];

  map.addLayer({
    id: "day-beads",
    type: "circle",
    source: "day-points",
    filter: isDay as never,
    minzoom: 7.5,
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 7.5, 2, 10, 4, 14, 6],
      "circle-color": COLORS.routeCasing,
      "circle-stroke-color": COLORS.route,
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 7.5, 1, 12, 2],
      "circle-pitch-alignment": "map",
      "circle-opacity": ["interpolate", ["linear"], ["zoom"], 7.5, 0, 8.5, 1],
      "circle-stroke-opacity": ["interpolate", ["linear"], ["zoom"], 7.5, 0, 8.5, 1],
    },
  });
  map.addLayer({
    id: "day-labels",
    type: "symbol",
    source: "day-points",
    filter: isDay as never,
    minzoom: 9.5,
    layout: {
      "text-field": ["get", "label"],
      "text-font": ["Noto Sans Bold"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 9.5, 9, 14, 12],
      "text-offset": [0, -1.15],
      "text-anchor": "bottom",
      "text-allow-overlap": false,
    },
    paint: {
      "text-color": COLORS.route,
      "text-halo-color": COLORS.routeCasing,
      "text-halo-width": 1.6,
    },
  });
  map.addLayer({
    id: "endpoints",
    type: "circle",
    source: "day-points",
    filter: isEnd as never,
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, 4, 10, 7, 14, 9],
      "circle-color": COLORS.ink,
      "circle-stroke-color": COLORS.routeCasing,
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 5, 1.5, 12, 3],
      "circle-pitch-alignment": "map",
    },
  });
  map.addLayer({
    id: "endpoint-labels",
    type: "symbol",
    source: "day-points",
    filter: isEnd as never,
    layout: {
      "text-field": ["get", "label"],
      "text-font": ["Noto Sans Bold"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 5, 10, 12, 13],
      "text-letter-spacing": 0.08,
      "text-line-height": 1.25,
      "text-anchor": ["match", ["get", "kind"], "start", "right", "left"],
      "text-offset": ["match", ["get", "kind"], "start", ["literal", [-1.1, 0]], ["literal", [1.1, 0]]],
      "text-justify": ["match", ["get", "kind"], "start", "right", "left"],
      "text-allow-overlap": true,
    },
    paint: {
      "text-color": COLORS.ink,
      "text-halo-color": COLORS.routeCasing,
      "text-halo-width": 1.8,
    },
  });
}

export function routeBounds(route: Route): LngLatBounds {
  const b = new LngLatBounds();
  for (const f of route.features) for (const c of f.geometry.coordinates) b.extend(c as [number, number]);
  return b;
}
