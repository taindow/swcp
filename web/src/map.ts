import {
  AttributionControl,
  LngLatBounds,
  Map,
  NavigationControl,
  ScaleControl,
  TerrainControl,
  setWorkerUrl,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 loads its worker from a sibling file; let Vite emit it and tell MapLibre where.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

setWorkerUrl(workerUrl);

import type { Route } from "./data";

// Free, keyless tiles. Swap here if quality or limits ever disappoint.
const BASE_STYLE = "https://tiles.openfreemap.org/styles/positron";
const DEM = {
  tiles: ["https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"],
  tileSize: 512,
  encoding: "terrarium" as const,
  maxzoom: 14,
  attribution: '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>',
};
// Fallback DEM: AWS Terrain Tiles (256 px PNG, terrarium, maxzoom 15)
// tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"], tileSize: 256

const TERRAIN_EXAGGERATION = 1.4;

export const COLORS = {
  route: "#d9480f",
  routeCasing: "#fff8f0",
  transfer: "#5c677d",
};

// The South West peninsula, framed with a little sea around it.
const SW_BOUNDS: [[number, number], [number, number]] = [
  [-5.85, 49.9],
  [-1.85, 51.3],
];

export async function createMap(container: string): Promise<Map> {
  const map = new Map({
    container,
    style: BASE_STYLE,
    bounds: SW_BOUNDS,
    fitBoundsOptions: { padding: 40 },
    maxPitch: 75,
    attributionControl: false,
    hash: "map",
  });

  map.addControl(new AttributionControl({ compact: true }), "bottom-right");
  map.addControl(new NavigationControl({ visualizePitch: true }), "top-right");
  map.addControl(new TerrainControl({ source: "terrain", exaggeration: TERRAIN_EXAGGERATION }), "top-right");
  map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");

  await map.once("load");
  addTerrain(map);
  return map;
}

function firstLayerId(map: Map, predicate: (id: string, type: string) => boolean): string | undefined {
  const style = map.getStyle() as StyleSpecification;
  return style.layers.find((l) => predicate(l.id, l.type))?.id;
}

function addTerrain(map: Map) {
  // Separate sources for hillshade and 3D terrain, as MapLibre recommends.
  map.addSource("hillshade", { type: "raster-dem", ...DEM });
  map.addSource("terrain", { type: "raster-dem", ...DEM });

  // Hillshade sits just above water/landcover, under roads and labels.
  const beforeId = firstLayerId(map, (id, type) => type === "symbol" || /road|highway|tunnel|bridge/.test(id));
  map.addLayer(
    {
      id: "hillshade",
      type: "hillshade",
      source: "hillshade",
      paint: {
        "hillshade-method": "multidirectional",
        "hillshade-exaggeration": 0.45,
        "hillshade-shadow-color": "#5b5446",
        "hillshade-highlight-color": "#fffdf7",
        "hillshade-accent-color": "#7a705c",
      },
    },
    beforeId,
  );

  map.setTerrain({ source: "terrain", exaggeration: TERRAIN_EXAGGERATION });
  map.setSky({
    "sky-color": "#bcd4e6",
    "horizon-color": "#f3efe6",
    "fog-color": "#f3efe6",
    "sky-horizon-blend": 0.6,
    "horizon-fog-blend": 0.7,
    "fog-ground-blend": 0.3,
  });
}

export function addRoute(map: Map, route: Route) {
  map.addSource("route", { type: "geojson", data: route, lineMetrics: true });

  const isWalk = ["==", ["get", "kind"], "walk"] as const;
  const isTransfer = ["!=", ["get", "kind"], "walk"] as const;

  map.addLayer({
    id: "route-casing",
    type: "line",
    source: "route",
    filter: isWalk as never,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": COLORS.routeCasing,
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 3.5, 10, 6, 14, 10],
      "line-opacity": 0.9,
    },
  });
  map.addLayer({
    id: "route-transfer",
    type: "line",
    source: "route",
    filter: isTransfer as never,
    layout: { "line-join": "round", "line-cap": "butt" },
    paint: {
      "line-color": COLORS.transfer,
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.2, 12, 2.5],
      "line-dasharray": [2, 2],
      "line-opacity": 0.85,
    },
  });
  map.addLayer({
    id: "route-line",
    type: "line",
    source: "route",
    filter: isWalk as never,
    layout: { "line-join": "round", "line-cap": "round" },
    paint: {
      "line-color": COLORS.route,
      "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.8, 10, 3, 14, 5],
    },
  });
}

export function routeBounds(route: Route): LngLatBounds {
  const b = new LngLatBounds();
  for (const f of route.features) for (const c of f.geometry.coordinates) b.extend(c as [number, number]);
  return b;
}
