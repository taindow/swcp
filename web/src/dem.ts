// Mapterhorn serves no tiles over open sea (HTTP 404). MapLibre then patches those holes
// with overzoomed parent tiles, which shows up as false slopes and seams in the sea in 3D,
// most obviously under satellite imagery. This protocol swaps any 404 for a flat
// sea-level tile so the sea surface stays flat.
//
// Use as:  tiles: ["dem://tiles.mapterhorn.com/{z}/{x}/{y}.webp"]

import { addProtocol } from "maplibre-gl";

const SEA_LEVEL_TERRARIUM = "rgb(128, 0, 0)"; // terrarium: (R*256 + G + B/256) - 32768 = 0 m

let flatTile: Promise<ArrayBuffer> | undefined;

function flatSeaTile(size = 512): Promise<ArrayBuffer> {
  flatTile ??= (async () => {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = SEA_LEVEL_TERRARIUM;
    ctx.fillRect(0, 0, size, size);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return blob.arrayBuffer();
  })();
  return flatTile;
}

let registered = false;

export function registerDemProtocol() {
  if (registered) return;
  registered = true;
  addProtocol("dem", async (params, abort) => {
    const url = params.url.replace(/^dem:\/\//, "https://");
    const res = await fetch(url, { signal: abort.signal });
    if (res.status === 404) return { data: await flatSeaTile() };
    if (!res.ok) throw new Error(`DEM tile ${res.status}: ${url}`);
    return { data: await res.arrayBuffer() };
  });
}
