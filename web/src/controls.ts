// Map controls: a satellite toggle, and a 3D toggle that ties terrain to camera tilt.

import type { IControl, Map } from "maplibre-gl";

const ICONS = {
  satellite: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 16 9 5 9-5"/></svg>`,
  terrain: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="m2 19 6.5-10 4 6 2.5-3.5L22 19Z"/><circle cx="17" cy="6" r="1.8"/></svg>`,
};

function button(title: string, icon: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.setAttribute("aria-pressed", "false");
  b.className = "swcp-ctrl";
  b.innerHTML = icon;
  b.addEventListener("click", onClick);
  return b;
}

function group(...buttons: HTMLButtonElement[]): HTMLDivElement {
  const div = document.createElement("div");
  div.className = "maplibregl-ctrl maplibregl-ctrl-group";
  div.append(...buttons);
  return div;
}

/** Toggles the satellite imagery layer (and quiets the drawn basemap underneath it). */
export class SatelliteControl implements IControl {
  private map?: Map;
  private btn = button("Satellite imagery", ICONS.satellite, () => this.set(!this.on, true));
  private on = false;

  constructor(
    private layerId: string,
    private dimWhenOn: string[] = [],
    private onChange?: (on: boolean) => void,
  ) {}

  onAdd(map: Map) {
    this.map = map;
    return group(this.btn);
  }

  onRemove() {
    this.btn.parentElement?.remove();
  }

  private static STORAGE_KEY = "swcp.satellite";

  /** The viewer's last choice, if they've toggled it before (per-browser). */
  static savedPreference(): boolean | null {
    try {
      const v = localStorage.getItem(SatelliteControl.STORAGE_KEY);
      return v === null ? null : v === "1";
    } catch {
      return null;
    }
  }

  set(on: boolean, remember = false) {
    const map = this.map;
    if (!map) return;
    this.on = on;
    if (remember) {
      try {
        localStorage.setItem(SatelliteControl.STORAGE_KEY, on ? "1" : "0");
      } catch {
        /* storage unavailable: fine */
      }
    }
    map.setLayoutProperty(this.layerId, "visibility", on ? "visible" : "none");
    for (const id of this.dimWhenOn) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "none" : "visible");
    }
    this.btn.setAttribute("aria-pressed", String(on));
    this.btn.classList.toggle("active", on);
    this.onChange?.(on);
  }
}

/**
 * 3D terrain follows the camera: flat views draw the route as a crisp line over hillshade,
 * and tilting past ~10° raises the terrain. Draping a line over steep, exaggerated terrain
 * stretches it when seen from above, hence no terrain at low pitch.
 * The button jumps between a flat view and a tilted 3D one.
 */
export class Terrain3DControl implements IControl {
  private map?: Map;
  private btn = button("Toggle 3D terrain", ICONS.terrain, () => this.toggle());
  private terrainOn = false;
  private static ON_ABOVE = 10;
  private static OFF_BELOW = 6;

  constructor(
    private source: string,
    private exaggeration: number,
  ) {}

  onAdd(map: Map) {
    this.map = map;
    map.on("pitch", this.sync);
    return group(this.btn);
  }

  onRemove() {
    this.map?.off("pitch", this.sync);
    this.btn.parentElement?.remove();
  }

  /** Call once the terrain source exists. */
  refresh() {
    this.sync();
  }

  private sync = () => {
    const map = this.map;
    if (!map || !map.getSource(this.source)) return;
    const pitch = map.getPitch();
    const want = this.terrainOn ? pitch > Terrain3DControl.OFF_BELOW : pitch >= Terrain3DControl.ON_ABOVE;
    if (want === this.terrainOn) return;
    this.terrainOn = want;
    map.setTerrain(want ? { source: this.source, exaggeration: this.exaggeration } : null);
    this.btn.setAttribute("aria-pressed", String(want));
    this.btn.classList.toggle("active", want);
  };

  private toggle() {
    const map = this.map;
    if (!map) return;
    map.easeTo({ pitch: this.terrainOn ? 0 : 60, duration: 1200 });
  }
}
