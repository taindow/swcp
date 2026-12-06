// Elevation profile: a small card at the bottom of the map. It shows the whole walk (walked
// part highlighted) or zooms to the active day, following the story through the same
// setStory(reveal, active) hook as the route layers. Hovering (or touch-dragging) the
// profile puts a marker on the map, and hovering the route on the map puts a cursor here.
//
// Heights are our barometric profile (shape only, see CLAUDE.md); the x axis is distance
// along our track, which runs within a couple of percent of Strava's figures.

import type { GeoJSONSource, Map } from "maplibre-gl";

import type { DayRecord, Profile } from "./data";
import { kmToMiles, mToFeet } from "./units";

const PAD = { left: 48, right: 12, top: 24, bottom: 18 };
const TWEEN_MS = 700;
const ACCENT = "#d24e2a";
const INK = "#2f2b25";
const MUTED = "#776f62";
const CURSOR_SOURCE = "profile-cursor";

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** A "nice" tick step (1, 2 or 5 × 10^n) giving about `count` ticks over `span`. */
function niceStep(span: number, count: number) {
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
}

interface View {
  x0: number; // km
  x1: number;
  y0: number; // m
  y1: number;
}

export class ElevationProfile {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private title: HTMLElement;
  private total: number;
  private view: View;
  private from?: View;
  private to?: View;
  private t0 = 0;
  private anim = 0;
  private revealKm = Infinity;
  private active = 0;
  private cursorKm: number | null = null;
  private dayIndex = new globalThis.Map<number, { km_start: number; km_end: number }>();
  private dayRec = new globalThis.Map<number, DayRecord>();
  private hoverFrame = 0;

  constructor(
    root: HTMLElement,
    private profile: Profile,
    days: DayRecord[],
    private map: Map,
  ) {
    this.canvas = root.querySelector("canvas")!;
    this.ctx = this.canvas.getContext("2d")!;
    this.title = root.querySelector(".profile-title")!;
    this.total = (profile.ele.length - 1) * (profile.step_m / 1000);
    for (const d of profile.days) this.dayIndex.set(d.day, d);
    for (const d of days) this.dayRec.set(d.day, d);
    this.view = this.targetView(0);

    map.addSource(CURSOR_SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "profile-cursor",
      type: "circle",
      source: CURSOR_SOURCE,
      paint: {
        "circle-radius": 6.5,
        "circle-color": "#fffaf3",
        "circle-stroke-color": ACCENT,
        "circle-stroke-width": 3,
        "circle-pitch-alignment": "viewport",
      },
    });

    new ResizeObserver(() => this.draw()).observe(this.canvas);
    this.canvas.addEventListener("pointermove", this.onPointer);
    this.canvas.addEventListener("pointerdown", this.onPointer);
    this.canvas.addEventListener("pointerleave", () => this.setCursor(null));
    map.on("mousemove", this.onMapMove);
    map.getCanvas().addEventListener("mouseleave", () => this.setCursor(null));
    root.hidden = false;
    this.draw();
  }

  // ---------------------------------------------------------------- story hook

  setStory(reveal: number, active: number) {
    this.revealKm = this.progressToKm(reveal);
    if (active !== this.active) {
      this.active = active;
      this.from = { ...this.view };
      this.to = this.targetView(active);
      this.t0 = performance.now();
      cancelAnimationFrame(this.anim);
      const tick = (now: number) => {
        const t = ease(Math.min(1, (now - this.t0) / TWEEN_MS));
        const f = this.from!;
        const g = this.to!;
        this.view = {
          x0: f.x0 + (g.x0 - f.x0) * t,
          x1: f.x1 + (g.x1 - f.x1) * t,
          y0: f.y0 + (g.y0 - f.y0) * t,
          y1: f.y1 + (g.y1 - f.y1) * t,
        };
        this.draw();
        if (t < 1) this.anim = requestAnimationFrame(tick);
      };
      this.anim = requestAnimationFrame(tick);
      this.setTitle();
    }
    this.draw();
  }

  /** Story progress (day + fraction of that day) → km along the profile. */
  private progressToKm(p: number) {
    if (!Number.isFinite(p)) return Infinity;
    const day = Math.floor(p);
    const d = this.dayIndex.get(day);
    if (!d) return day < 1 ? 0 : Infinity;
    return d.km_start + Math.min(1, (p - day) / 0.999) * (d.km_end - d.km_start);
  }

  private targetView(day: number): View {
    const d = day ? this.dayIndex.get(day) : undefined;
    const x0 = d ? d.km_start : 0;
    const x1 = d ? d.km_end : this.total;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = this.idx(x0); i <= this.idx(x1); i++) {
      lo = Math.min(lo, this.profile.ele[i]);
      hi = Math.max(hi, this.profile.ele[i]);
    }
    // At least ~100 m of range so flat days don't look mountainous; sea level always in view.
    lo = Math.min(0, lo);
    hi = Math.max(hi, lo + 100);
    return { x0, x1, y0: lo, y1: hi + (hi - lo) * 0.12 };
  }

  private setTitle() {
    const d = this.active ? this.dayRec.get(this.active) : undefined;
    this.title.textContent = d ? `Day ${d.day} elevation` : "Elevation, Poole to Minehead";
  }

  // ---------------------------------------------------------------- geometry

  private idx(km: number) {
    return Math.max(0, Math.min(this.profile.ele.length - 1, Math.round((km * 1000) / this.profile.step_m)));
  }

  private plot() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    return { x: PAD.left, y: PAD.top, w: Math.max(10, w - PAD.left - PAD.right), h: Math.max(10, h - PAD.top - PAD.bottom) };
  }

  // ---------------------------------------------------------------- drawing

  private draw() {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const cw = c.clientWidth;
    const ch = c.clientHeight;
    if (!cw || !ch) return;
    if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) {
      c.width = Math.round(cw * dpr);
      c.height = Math.round(ch * dpr);
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const p = this.plot();
    const { x0, x1, y0, y1 } = this.view;
    const X = (km: number) => p.x + ((km - x0) / (x1 - x0)) * p.w;
    const Y = (m: number) => p.y + p.h - ((m - y0) / (y1 - y0)) * p.h;
    const zoomed = x1 - x0 < this.total * 0.5;

    // Day bands: every other day faintly shaded.
    ctx.fillStyle = "rgb(47 43 37 / 0.035)";
    for (const d of this.profile.days) {
      if (d.day % 2 || d.km_end < x0 || d.km_start > x1) continue;
      const a = Math.max(p.x, X(d.km_start));
      const b = Math.min(p.x + p.w, X(d.km_end));
      if (b > a) ctx.fillRect(a, p.y, b - a, p.h);
    }

    // Y gridlines in feet.
    ctx.font = "500 10px Inter, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    const ft0 = mToFeet(y0);
    const ft1 = mToFeet(y1);
    const fStep = niceStep(ft1 - ft0, 3);
    const fTop = Math.floor(ft1 / fStep) * fStep;
    for (let f = Math.ceil(ft0 / fStep) * fStep; f <= ft1; f += fStep) {
      f = Math.round(f) + 0; // no "-0"
      const y = Y(f * 0.3048);
      ctx.strokeStyle = "rgb(47 43 37 / 0.08)";
      ctx.beginPath();
      ctx.moveTo(p.x, Math.round(y) + 0.5);
      ctx.lineTo(p.x + p.w, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillStyle = MUTED;
      ctx.fillText(`${f.toLocaleString("en-GB")}${Math.abs(f - fTop) < 1e-6 ? " ft" : ""}`, p.x - 6, y);
    }

    // X labels in miles: from the day's start when zoomed in, else along the whole walk.
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const base = zoomed ? x0 : 0;
    const mi0 = kmToMiles(x0 - base);
    const mi1 = kmToMiles(x1 - base);
    const mStep = niceStep(mi1 - mi0, Math.max(2, Math.floor(p.w / 70)));
    for (let m = Math.ceil(mi0 / mStep) * mStep; m <= mi1 + 1e-9; m += mStep) {
      const x = X(base + m * 1.609344);
      ctx.fillStyle = MUTED;
      ctx.fillText(m === 0 ? "0 mi" : `${+m.toFixed(1)}`, Math.min(p.x + p.w - 8, Math.max(p.x + 8, x)), p.y + p.h + 5);
    }

    // The profile, one sample per pixel column (mean of the points it covers).
    const cols = Math.ceil(p.w);
    const pts: [number, number, number][] = []; // x, y, km
    for (let i = 0; i <= cols; i++) {
      const kmA = x0 + ((i - 0.5) / cols) * (x1 - x0);
      const kmB = x0 + ((i + 0.5) / cols) * (x1 - x0);
      const km = x0 + (i / cols) * (x1 - x0);
      const a = this.idx(kmA);
      const b = this.idx(kmB);
      let ele: number;
      if (b - a < 2) {
        ele = this.eleAt(km); // zoomed in: more pixels than samples, so interpolate
      } else {
        let sum = 0;
        for (let k = a; k <= b; k++) sum += this.profile.ele[k];
        ele = sum / (b - a + 1);
      }
      pts.push([p.x + i, Y(ele), km]);
    }
    const split = this.revealKm;
    const fillRange = (sel: (km: number) => boolean, style: string | CanvasGradient) => {
      ctx.beginPath();
      let open = false;
      let lastX = 0;
      for (const [x, y, km] of pts) {
        if (sel(km)) {
          if (!open) {
            ctx.moveTo(x, p.y + p.h);
            open = true;
          }
          ctx.lineTo(x, y);
          lastX = x;
        } else if (open) {
          ctx.lineTo(lastX, p.y + p.h);
          ctx.closePath();
          open = false;
        }
      }
      if (open) {
        ctx.lineTo(lastX, p.y + p.h);
        ctx.closePath();
      }
      ctx.fillStyle = style;
      ctx.fill();
    };
    const strokeRange = (sel: (km: number) => boolean, style: string, width: number) => {
      ctx.beginPath();
      let open = false;
      for (const [x, y, km] of pts) {
        if (sel(km)) {
          if (open) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          open = true;
        } else open = false;
      }
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.lineJoin = "round";
      ctx.stroke();
    };
    const grad = ctx.createLinearGradient(0, p.y, 0, p.y + p.h);
    grad.addColorStop(0, "rgb(210 78 42 / 0.42)");
    grad.addColorStop(1, "rgb(210 78 42 / 0.06)");
    const walked = (km: number) => km <= split;
    const ahead = (km: number) => km >= split - (x1 - x0) / cols; // overlap one column: no gap
    fillRange(ahead, "rgb(47 43 37 / 0.07)");
    strokeRange(ahead, "rgb(119 111 98 / 0.55)", 1.2);
    fillRange(walked, grad);
    strokeRange(walked, ACCENT, 1.6);

    // Sea level, when it's in view.
    if (y0 < 0) {
      ctx.strokeStyle = "rgb(76 111 121 / 0.35)";
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(p.x, Y(0));
      ctx.lineTo(p.x + p.w, Y(0));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Day numbers along the top when showing the whole walk (every 5th, plus the ends).
    if (!zoomed) {
      ctx.fillStyle = MUTED;
      ctx.textBaseline = "bottom";
      ctx.font = "500 9px Inter, system-ui, sans-serif";
      for (const d of this.profile.days) {
        if (d.day % 5) continue;
        ctx.fillText(String(d.day), X((d.km_start + d.km_end) / 2), p.y - 2);
      }
    }

    // Cursor.
    if (this.cursorKm !== null && this.cursorKm >= x0 && this.cursorKm <= x1) {
      const m = this.eleAt(this.cursorKm);
      const x = X(this.cursorKm);
      const y = Y(m);
      ctx.strokeStyle = "rgb(47 43 37 / 0.45)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, p.y);
      ctx.lineTo(Math.round(x) + 0.5, p.y + p.h);
      ctx.stroke();
      ctx.fillStyle = "#fffaf3";
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const day = this.dayAt(this.cursorKm);
      const along = kmToMiles(this.cursorKm - (zoomed && day ? this.dayIndex.get(day)!.km_start : 0));
      const label = `${zoomed ? "" : `Day ${day} · `}${along.toFixed(1)} mi · ${Math.round(mToFeet(m)).toLocaleString("en-GB")} ft`;
      ctx.font = "600 10.5px Inter, system-ui, sans-serif";
      const tw = ctx.measureText(label).width;
      const lx = Math.min(p.x + p.w - tw - 6, Math.max(p.x + 2, x + 8));
      ctx.fillStyle = "rgb(248 244 236 / 0.92)";
      ctx.fillRect(lx - 4, p.y - 1, tw + 8, 15);
      ctx.fillStyle = INK;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(label, lx, p.y + 1);
    }
  }

  /** Elevation at `km`, linearly interpolated between the 100 m samples. */
  private eleAt(km: number) {
    const e = this.profile.ele;
    const f = Math.max(0, Math.min(e.length - 1, (km * 1000) / this.profile.step_m));
    const i = Math.floor(f);
    const j = Math.min(e.length - 1, i + 1);
    return e[i] + (e[j] - e[i]) * (f - i);
  }

  private dayAt(km: number) {
    for (const d of this.profile.days) if (km >= d.km_start && km <= d.km_end) return d.day;
    return 0;
  }

  // ---------------------------------------------------------------- hover sync

  private setCursor(km: number | null) {
    if (km === this.cursorKm) return;
    this.cursorKm = km;
    this.draw();
    const src = this.map.getSource(CURSOR_SOURCE) as GeoJSONSource | undefined;
    if (!src) return;
    if (km === null) {
      src.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    const i = this.idx(km);
    src.setData({ type: "Point", coordinates: [this.profile.lon[i], this.profile.lat[i]] });
  }

  private onPointer = (e: PointerEvent) => {
    const r = this.canvas.getBoundingClientRect();
    const p = this.plot();
    const fx = (e.clientX - r.left - p.x) / p.w;
    if (fx < 0 || fx > 1) return this.setCursor(null);
    this.setCursor(this.view.x0 + fx * (this.view.x1 - this.view.x0));
  };

  /** Hovering the route on the map: snap to the nearest profile point within a few pixels. */
  private onMapMove = (e: { point: { x: number; y: number } }) => {
    cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = requestAnimationFrame(() => {
      const { x0, x1 } = this.view;
      const a = this.idx(x0);
      const b = this.idx(x1);
      const stride = Math.max(1, Math.floor((b - a) / 4000)); // whole walk: every ~3rd point
      const [[w, s], [en, n]] = this.map.getBounds().toArray();
      let best = -1;
      let bestD = 14 * 14;
      for (let i = a; i <= b; i += stride) {
        const lon = this.profile.lon[i];
        const lat = this.profile.lat[i];
        if (lon < w || lon > en || lat < s || lat > n) continue;
        const pt = this.map.project([lon, lat]);
        const d = (pt.x - e.point.x) ** 2 + (pt.y - e.point.y) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      this.setCursor(best < 0 ? null : (best * this.profile.step_m) / 1000);
    });
  };
}
