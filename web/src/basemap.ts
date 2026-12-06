// A custom, muted basemap over OpenFreeMap's OpenMapTiles vector tiles.
// The aim: warm paper land, a calm sea shaded by real depth (added at runtime),
// quiet roads and few labels, so the route and the terrain do the talking.

import type { ExpressionSpecification, StyleSpecification } from "maplibre-gl";

export const PALETTE = {
  land: "#f1ece1",
  landShade: "#e9e2d3",
  sand: "#efe3c4",
  wood: "#dce1c9",
  scrub: "#e5e5d0",
  grass: "#ebe9d6",
  wetland: "#dfe4d6",
  residential: "#e8e1d3",
  building: "#ddd4c3",
  water: "#bcd5d5",
  river: "#a9c7ca",
  roadMajor: "#ffffff",
  roadMinor: "#fbf8f2",
  roadCasing: "#d9cfbd",
  path: "#a8987a",
  rail: "#c9bfad",
  labelCity: "#35322c",
  labelTown: "#555046",
  labelVillage: "#716b5e",
  labelWater: "#4c6f79",
  labelPeak: "#7d725d",
  halo: "#f6f2ea",
} as const;

const FONT = {
  regular: ["Noto Sans Regular"],
  bold: ["Noto Sans Bold"],
  italic: ["Noto Sans Italic"],
};

const zoomLerp = (...stops: number[]): ExpressionSpecification =>
  ["interpolate", ["exponential", 1.4], ["zoom"], ...stops] as ExpressionSpecification;

const cls = (...classes: string[]): ExpressionSpecification =>
  ["match", ["get", "class"], classes, true, false] as ExpressionSpecification;

const name: ExpressionSpecification = ["coalesce", ["get", "name:en"], ["get", "name"]];

export function basemapStyle(): StyleSpecification {
  return {
    version: 8,
    name: "SWCP Coastal",
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sprite: "https://tiles.openfreemap.org/sprites/ofm_f384/ofm",
    sources: {
      openmaptiles: {
        type: "vector",
        url: "https://tiles.openfreemap.org/planet",
        attribution:
          '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": PALETTE.land } },

      // --- Land cover: barely-there tints that hint at heath, wood and dune.
      {
        id: "landcover-wood",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        filter: cls("wood", "forest"),
        paint: { "fill-color": PALETTE.wood, "fill-opacity": zoomLerp(6, 0.5, 12, 0.9) },
      },
      {
        id: "landcover-scrub",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        filter: cls("scrub", "heath"),
        paint: { "fill-color": PALETTE.scrub, "fill-opacity": 0.7 },
      },
      {
        id: "landcover-grass",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        filter: cls("grass", "farmland"),
        paint: { "fill-color": PALETTE.grass, "fill-opacity": 0.5 },
      },
      {
        id: "landcover-wetland",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        filter: cls("wetland"),
        paint: { "fill-color": PALETTE.wetland, "fill-opacity": 0.8 },
      },
      {
        id: "landcover-sand",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        filter: cls("sand", "beach"),
        paint: { "fill-color": PALETTE.sand, "fill-opacity": 0.95 },
      },
      {
        id: "landuse-residential",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landuse",
        filter: cls("residential", "suburb", "neighbourhood", "commercial", "industrial", "retail"),
        maxzoom: 15,
        paint: { "fill-color": PALETTE.residential, "fill-opacity": zoomLerp(7, 0.4, 12, 0.85) },
      },

      // --- Sea: a pale shallow-water fill; real depth shading (bathymetry) is
      // layered on top at runtime as a color-relief layer.
      {
        id: "water",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "water",
        filter: ["!=", ["get", "brunnel"], "tunnel"],
        paint: { "fill-color": PALETTE.water, "fill-antialias": true },
      },
      {
        id: "waterway",
        type: "line",
        source: "openmaptiles",
        "source-layer": "waterway",
        filter: ["all", cls("river", "canal", "stream"), ["!=", ["get", "brunnel"], "tunnel"]],
        minzoom: 9,
        paint: {
          "line-color": PALETTE.river,
          "line-width": [
            "interpolate",
            ["exponential", 1.4],
            ["zoom"],
            9,
            ["match", ["get", "class"], "river", 0.8, 0.2],
            14,
            ["match", ["get", "class"], "river", 3, 1.2],
          ],
        },
      },

      {
        id: "buildings",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 13,
        paint: { "fill-color": PALETTE.building, "fill-opacity": zoomLerp(13, 0, 15, 0.8) },
      },

      // --- Transport: present but deferential.
      {
        id: "path",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: cls("path", "track"),
        minzoom: 12.5,
        layout: { "line-cap": "round" },
        paint: {
          "line-color": PALETTE.path,
          "line-width": zoomLerp(12.5, 0.6, 16, 1.4),
          "line-dasharray": [1, 2.5],
          "line-opacity": zoomLerp(12.5, 0, 13.5, 0.7),
        },
      },
      {
        id: "road-minor",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: cls("minor", "service", "tertiary"),
        minzoom: 11,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": PALETTE.roadMinor,
          "line-width": zoomLerp(11, 0.5, 14, 2.5, 16, 6),
          "line-opacity": zoomLerp(11, 0, 12, 0.9),
        },
      },
      {
        id: "road-major-casing",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: cls("motorway", "trunk", "primary", "secondary"),
        minzoom: 8,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": PALETTE.roadCasing,
          "line-width": zoomLerp(8, 0.8, 12, 3.2, 16, 12),
          "line-opacity": zoomLerp(8, 0, 9, 0.5, 12, 0.7),
        },
      },
      {
        id: "road-major",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: cls("motorway", "trunk", "primary", "secondary"),
        minzoom: 6,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": PALETTE.roadMajor,
          "line-width": zoomLerp(6, 0.4, 12, 2.2, 16, 10),
          "line-opacity": zoomLerp(6, 0.3, 10, 0.9),
        },
      },
      {
        id: "rail",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: ["all", cls("rail"), ["!=", ["get", "brunnel"], "tunnel"]],
        minzoom: 9,
        paint: {
          "line-color": PALETTE.rail,
          "line-width": zoomLerp(9, 0.5, 14, 1.5),
          "line-dasharray": [3, 2],
        },
      },

      // --- Labels: few, quiet, typographic.
      {
        id: "label-water",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "water_name",
        filter: ["match", ["geometry-type"], ["Point", "MultiPoint"], true, false],
        layout: {
          "text-field": name,
          "text-font": FONT.italic,
          "text-size": [
            "interpolate",
            ["linear"],
            ["zoom"],
            8,
            ["match", ["get", "class"], ["ocean", "sea"], 15, 10.5],
            13,
            ["match", ["get", "class"], ["ocean", "sea"], 17, 13],
          ],
          "text-letter-spacing": ["match", ["get", "class"], ["ocean", "sea"], 0.35, 0.12],
          "text-max-width": 8,
        },
        paint: { "text-color": PALETTE.labelWater, "text-halo-color": "rgba(220, 234, 234, 0.6)", "text-halo-width": 0.8 },
      },
      {
        id: "label-peak",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "mountain_peak",
        filter: ["all", cls("peak"), ["has", "name"]],
        minzoom: 11.5,
        layout: {
          "text-field": ["concat", "▲ ", name, ["case", ["has", "ele_ft"], ["concat", "\n", ["to-string", ["get", "ele_ft"]], " ft"], ""]],
          "text-font": FONT.regular,
          "text-size": 10,
          "text-anchor": "top",
          "text-max-width": 7,
        },
        paint: { "text-color": PALETTE.labelPeak, "text-halo-color": PALETTE.halo, "text-halo-width": 1.2 },
      },
      {
        id: "label-island",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "place",
        filter: cls("island"),
        minzoom: 8,
        layout: { "text-field": name, "text-font": FONT.italic, "text-size": 11, "text-letter-spacing": 0.05 },
        paint: { "text-color": PALETTE.labelVillage, "text-halo-color": PALETTE.halo, "text-halo-width": 1.2 },
      },
      {
        id: "label-village",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "place",
        filter: cls("village", "hamlet"),
        minzoom: 10.5,
        layout: {
          "text-field": name,
          "text-font": FONT.regular,
          "text-size": zoomLerp(10.5, 10, 14, 12.5),
          "text-max-width": 8,
        },
        paint: {
          "text-color": PALETTE.labelVillage,
          "text-halo-color": PALETTE.halo,
          "text-halo-width": 1.4,
          "text-opacity": ["step", ["zoom"], ["match", ["get", "class"], "hamlet", 0, 1], 12.5, 1],
        },
      },
      {
        id: "label-town",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "place",
        filter: cls("town"),
        minzoom: 8.5,
        layout: {
          "text-field": ["upcase", name],
          "text-font": FONT.regular,
          "text-size": zoomLerp(8.5, 9.5, 13, 12.5),
          "text-letter-spacing": 0.14,
          "text-max-width": 9,
        },
        paint: { "text-color": PALETTE.labelTown, "text-halo-color": PALETTE.halo, "text-halo-width": 1.5 },
      },
      {
        id: "label-city",
        type: "symbol",
        source: "openmaptiles",
        "source-layer": "place",
        filter: cls("city"),
        minzoom: 6,
        layout: {
          "text-field": ["upcase", name],
          "text-font": FONT.bold,
          "text-size": zoomLerp(6, 10.5, 12, 15),
          "text-letter-spacing": 0.16,
        },
        paint: { "text-color": PALETTE.labelCity, "text-halo-color": PALETTE.halo, "text-halo-width": 1.6 },
      },
    ],
  };
}
