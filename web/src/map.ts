import {
  AttributionControl,
  LngLatBounds,
  Map,
  NavigationControl,
  ScaleControl,
  TerrainControl,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 loads its worker from a sibling file; let Vite emit it and tell MapLibre where.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { FeatureCollection, Point } from "geojson";

import { PALETTE, basemapStyle } from "./basemap";
import type { DayRecord, Route } from "./data";

setWorkerUrl(workerUrl);

// Free, keyless terrain. Fallback: AWS Terrain Tiles
//   tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"], tileSize: 256
const DEM = {
  tiles: ["https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"],
  tileSize: 512,
  encoding: "terrarium" as const,
  maxzoom: 14,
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

const TERRAIN_EXAGGERATION = 1.4;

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
    hash: "map",
    fadeDuration: 200,
  });

  map.addControl(new AttributionControl({ compact: true }), "bottom-right");
  map.addControl(new NavigationControl({ visualizePitch: true }), "top-right");
  map.addControl(new TerrainControl({ source: "terrain", exaggeration: TERRAIN_EXAGGERATION }), "top-right");
  map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");

  await map.once("load");
  addTerrain(map);
  // Start with the attribution collapsed to its ⓘ button (it opens expanded by default).
  map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
  return map;
}

function addTerrain(map: Map) {
  // Separate sources for hillshade and 3D terrain, as MapLibre recommends.
  map.addSource("hillshade", { type: "raster-dem", ...DEM });
  map.addSource("terrain", { type: "raster-dem", ...DEM });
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

  map.setTerrain({ source: "terrain", exaggeration: TERRAIN_EXAGGERATION });
  map.setSky({
    "sky-color": "#c3d6de",
    "horizon-color": "#efe9dd",
    "fog-color": PALETTE.land,
    "sky-horizon-blend": 0.7,
    "horizon-fog-blend": 0.6,
    "fog-ground-blend": 0.25,
    "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 10, 1, 12, 0],
  });
}

export function addRoute(map: Map, route: Route, days: DayRecord[]) {
  map.addSource("route", { type: "geojson", data: route, lineMetrics: true });

  const isWalk = ["==", ["get", "kind"], "walk"];
  const isTransfer = ["!=", ["get", "kind"], "walk"];
  const w = (...stops: number[]) => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];

  // Soft outer glow → light casing → crisp core.
  map.addLayer({
    id: "route-glow",
    type: "line",
    source: "route",
    filter: isWalk as never,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": COLORS.routeGlow,
      "line-width": w(5, 6, 10, 14, 15, 30) as never,
      "line-blur": w(5, 4, 10, 10, 15, 22) as never,
      "line-opacity": 0.28,
    },
  });
  map.addLayer({
    id: "route-casing",
    type: "line",
    source: "route",
    filter: isWalk as never,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": COLORS.routeCasing,
      "line-width": w(5, 2.6, 10, 5, 15, 10) as never,
      "line-opacity": 0.95,
    },
  });
  map.addLayer({
    id: "route-transfer",
    type: "line",
    source: "route",
    filter: isTransfer as never,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": COLORS.route,
      "line-width": w(6, 2, 12, 3.4, 15, 5) as never,
      "line-dasharray": [0.01, 2],
      "line-opacity": 0.9,
    },
  });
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
  map.addLayer({
    id: "route-line",
    type: "line",
    source: "route",
    filter: isWalk as never,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": COLORS.route,
      "line-width": w(5, 1.5, 10, 2.8, 15, 5.5) as never,
    },
  });

  addDayMarkers(map, days);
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
