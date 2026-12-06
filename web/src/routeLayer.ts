// The route as a true 3D line drawn by a MapLibre custom WebGL layer.
//
// MapLibre drapes ordinary line layers over terrain as a texture, which stretches on
// steep slopes and at oblique angles. Instead, each vertex here gets a height sampled
// from the same terrain MapLibre renders (queryTerrainElevation, already exaggerated)
// plus a small lift, and the line is extruded in *screen space* in the vertex shader:
// a constant pixel width, crisp at any tilt, zoom or basemap. It uses MapLibre's own
// projection matrix and depth buffer ("3d" rendering mode), so it lines up exactly with
// the terrain and is hidden behind hills.
//
// Three passes give the look of the draped style: soft glow, cream casing, crisp core.
// Story mode: each vertex carries its progress (day + fraction of that day), so the line
// can be revealed up to a point, with the active day in full and the rest quieter.
// Segments are quads; round joins/caps are discs drawn at each vertex (casing + core only,
// where overdraw is invisible because they're opaque).

import { MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map as MapLibreMap } from "maplibre-gl";

import type { Route } from "./data";
import { haversineM } from "./geo";

const DENSIFY_M = 20; // max vertex spacing, so the line can follow the ground between GPS points
const MIN_LIFT_M = 2; // metres above the (exaggerated) surface, close in…
const LIFT_PX = 1.5; // …growing to this many screen pixels' worth of height when zoomed out,
// so the line clears the coarser terrain mesh MapLibre draws at low zoom.

type RGBA = [number, number, number, number];
const hex = (h: string, a = 1): RGBA => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
  a,
];

export interface RouteLayerStyle {
  core: string;
  casing: string;
  glow: string;
}

export interface RouteLayerOptions {
  id: string;
  /** Which route segment kinds to draw (walk, ferry, bus, gap). */
  kinds: string[];
  /** Dotted line (transfers) instead of a solid glowing one. */
  dotted?: boolean;
}

/** CSS-pixel widths by zoom, matching the draped style. */
function widths(zoom: number) {
  const lerp = (z0: number, w0: number, z1: number, w1: number) =>
    zoom <= z0 ? w0 : zoom >= z1 ? w1 : w0 + ((w1 - w0) * (zoom - z0)) / (z1 - z0);
  const core = zoom < 10 ? lerp(5, 1.5, 10, 2.8) : lerp(10, 2.8, 15, 5.5);
  const casing = zoom < 10 ? lerp(5, 2.6, 10, 5) : lerp(10, 5, 15, 10);
  const glow = zoom < 10 ? lerp(5, 6, 10, 14) : lerp(10, 14, 15, 30);
  return { core, casing, glow };
}

const VS = `#version 300 es
precision highp float;
uniform mat4 u_matrix;      // MapLibre mercator→clip matrix, pre-translated to the origin (see render)
uniform vec2 u_viewport;    // drawing buffer size, device px
uniform float u_halfWidth;  // device px
uniform float u_mode;       // 0 = segment quads, 1 = vertex discs, 2 = full-screen mask quad
uniform float u_lift;       // height above the sampled ground, mercator z units (zoom-dependent)
uniform float u_depthBias;  // NDC nudge toward the camera so the line wins near-ties with the terrain
uniform float u_refW;       // clip-space w at the screen centre; farther vertices taper the width
uniform float u_reveal;     // drawn up to this progress (day + fraction); beyond it a faint ghost
uniform float u_active;     // highlighted day, 0 = none
uniform float u_glowPass;   // 1 while drawing the glow (only the focused part glows)
in vec3 a_a;                // segment start (or disc centre), relative to origin
in vec3 a_b;                // segment end (unused for discs)
in vec2 a_ext;              // segments: (t ∈ {0,1}, side ∈ {-1,1}); discs: corner ∈ [-1,1]²
in float a_dist;            // distance along the path at this vertex, metres (for dots)
in float a_prog;            // progress: day + fraction through that day
out vec2 v_px;              // offset from the centreline, device px
out float v_mix;            // fade toward the casing colour (quieter parts)
out float v_alpha;
out float v_dist;
out float v_hw;             // tapered half width, device px

void main() {
  if (u_mode > 1.5) {  // full-screen quad exactly on the far plane (terrain mask)
    gl_Position = vec4(a_ext, 1.0, 1.0);
    v_px = vec2(0.0);
    v_hw = 1e6;
    v_dist = 0.0;
    v_mix = 0.0;
    v_alpha = 1.0;
    return;
  }
  vec3 lift = vec3(0.0, 0.0, u_lift);
  vec4 ca = u_matrix * vec4(a_a + lift, 1.0);
  vec4 cb = u_matrix * vec4(a_b + lift, 1.0);
  if (ca.w <= 0.0 || (u_mode < 0.5 && cb.w <= 0.0)) {  // behind the camera: drop it
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_px = vec2(0.0);
    v_hw = 0.0;
    v_dist = 0.0;
    v_mix = 0.0;
    v_alpha = 0.0;
    return;
  }
  // Story state. All opaque (colour mix + width), so overlapping quads/discs never bead.
  float scale = 1.0;
  v_mix = 0.0;
  v_alpha = 1.0;
  if (a_prog > u_reveal) {                 // not walked yet: thin ghost
    scale = 0.45; v_mix = 0.55; v_alpha = 1.0 - u_glowPass;
  } else if (u_active > 0.5 && floor(a_prog) != u_active) {   // another day
    scale = 0.7; v_mix = 0.3; v_alpha = 1.0 - u_glowPass;
  }
  // Gentle perspective taper: full width at (or nearer than) the screen centre, thinning to
  // 40% far away, so the distant coast reads as a line, not a stripe along the horizon.
  float hw = scale * u_halfWidth * clamp(u_refW / max(mix(ca.w, cb.w, a_ext.x * (1.0 - u_mode)), 1e-6), 0.4, 1.0);
  vec4 p;
  vec2 off;
  if (u_mode > 0.5) {
    p = ca;
    off = a_ext * (hw + 1.0);
    v_px = off;
  } else {
    vec2 sa = ca.xy / ca.w * u_viewport;
    vec2 sb = cb.xy / cb.w * u_viewport;
    vec2 dir = sb - sa;
    float len = length(dir);
    dir = len > 1e-6 ? dir / len : vec2(1.0, 0.0);
    vec2 normal = vec2(-dir.y, dir.x);
    p = mix(ca, cb, a_ext.x);
    off = normal * a_ext.y * (hw + 1.0);
    v_px = vec2(a_ext.y * (hw + 1.0), 0.0);
  }
  // Extrude in clip space: device px → NDC (×2/viewport), scaled by w to undo the divide.
  v_hw = hw;
  v_dist = a_dist;
  p.xy += off * 2.0 / u_viewport * p.w;
  p.z -= u_depthBias * p.w;
  gl_Position = p;
}`;

const FS = `#version 300 es
precision highp float;
uniform vec4 u_color;       // straight (non-premultiplied) RGBA
uniform float u_soft;       // 1 = glow falloff, 0 = solid with antialiased edge
uniform float u_dotPeriod;  // > 0: draw round dots every this many device px along the line
uniform float u_mPerPx;     // metres per device px at the screen centre
uniform vec3 u_quiet;       // colour that quieter parts fade toward
in vec2 v_px;
in float v_mix;
in float v_alpha;
in float v_hw;
in float v_dist;
out vec4 fragColor;

void main() {
  float d = length(v_px);
  if (u_dotPeriod > 0.0) {
    float along = mod(v_dist / u_mPerPx, u_dotPeriod) - 0.5 * u_dotPeriod;
    d = length(vec2(along, v_px.x));
  }
  float a = u_soft > 0.5
    ? pow(1.0 - smoothstep(0.0, v_hw, d), 1.6)
    : 1.0 - smoothstep(v_hw - 1.0, v_hw + 0.5, d);
  a *= u_color.a * v_alpha;
  if (a <= 0.0) discard;
  fragColor = vec4(mix(u_color.rgb, u_quiet, v_mix) * a, a);   // MapLibre blends premultiplied
}`;

interface Path {
  lonlat: [number, number][];
  z: Float64Array; // metres
  // Mercator x/y relative to the layer origin, and mercator units per metre of height:
  // fixed, so rebuilding after a height change is just arithmetic.
  mx: Float64Array;
  my: Float64Array;
  mz: Float64Array;
  dist: Float64Array; // cumulative metres along the path
  prog: Float32Array; // day + fraction through the day
}

const lineLength = (c: number[][]) => {
  let m = 0;
  for (let i = 1; i < c.length; i++) m += haversineM(c[i - 1][1], c[i - 1][0], c[i][1], c[i][0]);
  return m;
};

/** For each feature: its start offset within its day, and that day's total length (all kinds). */
function dayOffsets(route: Route) {
  const byDay = new Map<number, Route["features"]>();
  for (const f of route.features) {
    const d = f.properties.day;
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(f);
  }
  const out = new Map<Route["features"][number], { offset: number; total: number }>();
  for (const feats of byDay.values()) {
    feats.sort((a, b) => a.properties.seq - b.properties.seq);
    const lens = feats.map((f) => lineLength(f.geometry.coordinates));
    const total = lens.reduce((a, b) => a + b, 0) || 1;
    let offset = 0;
    feats.forEach((f, i) => {
      out.set(f, { offset, total });
      offset += lens[i];
    });
  }
  return out;
}

function densify(coords: [number, number][], maxM: number): [number, number][] {
  const out: [number, number][] = [coords[0]];
  for (let i = 1; i < coords.length; i++) {
    const [ax, ay] = coords[i - 1];
    const [bx, by] = coords[i];
    const n = Math.max(1, Math.ceil(haversineM(ay, ax, by, bx) / maxM));
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return out;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
  return s;
}

export class RouteLayer implements CustomLayerInterface {
  readonly id: string;
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;

  private map?: MapLibreMap;
  private gl?: WebGL2RenderingContext;
  private program?: WebGLProgram;
  private segVao?: WebGLVertexArrayObject;
  private discVao?: WebGLVertexArrayObject;
  private segBuf?: WebGLBuffer;
  private discBuf?: WebGLBuffer;
  private segIdx?: WebGLBuffer;
  private discIdx?: WebGLBuffer;
  private segCount = 0;
  private discCount = 0;
  private dirty = true;
  private paths: Path[];
  private origin: MercatorCoordinate;
  private colors: { core: RGBA; casing: RGBA; glow: RGBA };
  private pending = 0;
  private elevJob = 0;
  private flat = true; // every height is 0 (terrain off)
  private segData?: Float32Array;
  private discData?: Float32Array;

  private dotted: boolean;
  private reveal = Infinity;
  private active = 0;

  constructor(route: Route, style: RouteLayerStyle, opts: RouteLayerOptions) {
    this.id = opts.id;
    this.dotted = !!opts.dotted;
    const offsets = dayOffsets(route);
    this.paths = route.features
      .filter((f) => opts.kinds.includes(f.properties.kind))
      .map((f) => {
        const lonlat = densify(f.geometry.coordinates as [number, number][], DENSIFY_M);
        const dist = new Float64Array(lonlat.length);
        for (let i = 1; i < lonlat.length; i++) {
          dist[i] = dist[i - 1] + haversineM(lonlat[i - 1][1], lonlat[i - 1][0], lonlat[i][1], lonlat[i][0]);
        }
        const { offset, total } = offsets.get(f)!;
        const prog = new Float32Array(lonlat.length);
        // ×0.999 keeps the whole day (even its last vertex) below the next whole number.
        for (let i = 0; i < prog.length; i++) prog[i] = f.properties.day + (0.999 * (offset + dist[i])) / total;
        const n = lonlat.length;
        return { lonlat, z: new Float64Array(n), dist, prog, mx: new Float64Array(n), my: new Float64Array(n), mz: new Float64Array(n) };
      });
    // Positions are uploaded relative to this origin to keep float32 precision at high zoom.
    const all = this.paths.flatMap((p) => p.lonlat);
    const mid = all[Math.floor(all.length / 2)];
    this.origin = MercatorCoordinate.fromLngLat(mid, 0);
    for (const p of this.paths) {
      for (let i = 0; i < p.lonlat.length; i++) {
        const c = MercatorCoordinate.fromLngLat(p.lonlat[i], 1);
        p.mx[i] = c.x - this.origin.x;
        p.my[i] = c.y - this.origin.y;
        p.mz[i] = c.z; // per metre
      }
    }
    this.colors = { core: hex(style.core), casing: hex(style.casing, 0.96), glow: hex(style.glow, 0.28) };
  }

  /**
   * Story state: draw the route up to `reveal` (day + fraction, Infinity = all) and
   * highlight `active` (0 = no day highlighted).
   */
  setStory(reveal: number, active: number) {
    if (reveal === this.reveal && active === this.active) return;
    this.reveal = reveal;
    this.active = active;
    this.map?.triggerRepaint();
  }

  onAdd(map: MapLibreMap, gl: WebGL2RenderingContext) {
    this.map = map;
    this.gl = gl;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? "link");
    this.program = prog;
    this.segBuf = gl.createBuffer()!;
    this.discBuf = gl.createBuffer()!;
    this.segIdx = gl.createBuffer()!;
    this.discIdx = gl.createBuffer()!;
    this.segVao = this.makeVao(this.segBuf, this.segIdx);
    this.discVao = this.makeVao(this.discBuf, this.discIdx);
    this.buildIndices();

    map.on("idle", this.scheduleElevationUpdate);
    map.on("moveend", this.scheduleElevationUpdate);
    map.on("terrain", this.scheduleElevationUpdate);
  }

  onRemove(map: MapLibreMap) {
    map.off("idle", this.scheduleElevationUpdate);
    map.off("moveend", this.scheduleElevationUpdate);
    map.off("terrain", this.scheduleElevationUpdate);
  }

  private makeVao(buf: WebGLBuffer, idx: WebGLBuffer) {
    const gl = this.gl!;
    const prog = this.program!;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const stride = 10 * 4; // a_a(3) a_b(3) a_ext(2) a_dist(1) a_prog(1)
    const attr = (name: string, size: number, offset: number) => {
      const loc = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset * 4);
    };
    attr("a_a", 3, 0);
    attr("a_b", 3, 3);
    attr("a_ext", 2, 6);
    attr("a_dist", 1, 8);
    attr("a_prog", 1, 9);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx);
    gl.bindVertexArray(null);
    return vao;
  }

  private buildIndices() {
    const gl = this.gl!;
    let segs = 0;
    let verts = 0;
    for (const p of this.paths) {
      segs += p.lonlat.length - 1;
      verts += p.lonlat.length;
    }
    const quad = (n: number) => {
      const idx = new Uint32Array(n * 6);
      for (let i = 0; i < n; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2], i * 6);
      return idx;
    };
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.segIdx!);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, quad(segs), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.discIdx!);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, quad(verts), gl.STATIC_DRAW);
    this.segCount = segs * 6;
    this.discCount = verts * 6;
  }

  private buildVertices() {
    const gl = this.gl!;
    let segs = 0;
    let verts = 0;
    for (const p of this.paths) {
      segs += p.lonlat.length - 1;
      verts += p.lonlat.length;
    }
    // Written in place with plain arithmetic: this runs after every height update, so no
    // per-vertex allocations (the old version took ~45 ms; this one a few).
    const seg = (this.segData ??= new Float32Array(segs * 4 * 10));
    const disc = (this.discData ??= new Float32Array(verts * 4 * 10));
    const oz = this.origin.z;
    const SEG_EXT = [0, -1, 0, 1, 1, -1, 1, 1];
    const DISC_EXT = [-1, -1, 1, -1, -1, 1, 1, 1];
    let si = 0;
    let di = 0;
    for (const p of this.paths) {
      const { mx, my, mz, z, dist, prog } = p;
      for (let i = 0; i < mx.length; i++) {
        const x = mx[i];
        const y = my[i];
        const h = z[i] * mz[i] - oz;
        for (let k = 0; k < 8; k += 2) {
          disc[di] = x; disc[di + 1] = y; disc[di + 2] = h;
          disc[di + 3] = x; disc[di + 4] = y; disc[di + 5] = h;
          disc[di + 6] = DISC_EXT[k]; disc[di + 7] = DISC_EXT[k + 1];
          disc[di + 8] = 0; disc[di + 9] = prog[i];
          di += 10;
        }
        if (i === 0) continue;
        const px = mx[i - 1];
        const py = my[i - 1];
        const ph = z[i - 1] * mz[i - 1] - oz;
        for (let k = 0; k < 8; k += 2) {
          const t = SEG_EXT[k];
          // The whole segment takes its start's progress, so it is styled uniformly.
          seg[si] = px; seg[si + 1] = py; seg[si + 2] = ph;
          seg[si + 3] = x; seg[si + 4] = y; seg[si + 5] = h;
          seg[si + 6] = t; seg[si + 7] = SEG_EXT[k + 1];
          seg[si + 8] = t ? dist[i] : dist[i - 1]; seg[si + 9] = prog[i - 1];
          si += 10;
        }
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segBuf!);
    gl.bufferData(gl.ARRAY_BUFFER, seg, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.discBuf!);
    gl.bufferData(gl.ARRAY_BUFFER, disc, gl.DYNAMIC_DRAW);
    this.dirty = false;
  }


  private scheduleElevationUpdate = () => {
    cancelAnimationFrame(this.pending);
    this.pending = requestAnimationFrame(() => this.updateElevations());
  };

  /**
   * Re-sample heights from the rendered terrain for vertices in (or near) the view.
   * Done in ~4 ms slices across frames, so it never stalls panning or rotating; a newer
   * request (the view moved again) abandons an unfinished one.
   */
  private updateElevations() {
    const map = this.map!;
    const job = ++this.elevJob;
    const hasTerrain = !!map.getTerrain();
    if (!hasTerrain && this.flat) return; // already all at sea level
    const [[w, s], [e, n]] = map.getBounds().toArray();
    const pad = Math.max(e - w, n - s) * 0.25;
    let pi = 0;
    let i = 0;
    let changed = false;
    const slice = () => {
      if (job !== this.elevJob) return;
      const t0 = performance.now();
      for (; pi < this.paths.length; pi++, i = 0) {
        const p = this.paths[pi];
        for (; i < p.lonlat.length; i++) {
          if ((i & 127) === 0 && performance.now() - t0 > 4) {
            this.pending = requestAnimationFrame(slice);
            return;
          }
          const [x, y] = p.lonlat[i];
          let z = 0;
          if (hasTerrain) {
            // Terrain tiles are only loaded around the view; keep older samples elsewhere.
            if (x < w - pad || x > e + pad || y < s - pad || y > n + pad) continue;
            z = map.queryTerrainElevation([x, y]) ?? 0;
          }
          if (p.z[i] !== z) {
            p.z[i] = z;
            changed = true;
          }
        }
      }
      this.flat = !hasTerrain;
      if (changed) {
        this.dirty = true;
        map.triggerRepaint();
      }
    };
    slice();
  }


  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput) {
    if (!this.program || !this.map) return;
    if (this.dirty) this.buildVertices();

    // mainMatrix maps web-mercator 0..1 coordinates (MercatorCoordinate) to clip space.
    // Fold in translate(origin) in float64, then upload as float32.
    const m = options.defaultProjectionData.mainMatrix as unknown as ArrayLike<number>;
    const o = this.origin;
    const mvp = new Float32Array(16);
    for (let i = 0; i < 16; i++) mvp[i] = m[i];
    for (let r = 0; r < 4; r++) mvp[12 + r] = m[r] * o.x + m[4 + r] * o.y + m[8 + r] * o.z + m[12 + r];

    const dpr = window.devicePixelRatio || 1;
    const w = widths(this.map.getZoom());
    const prog = this.program;
    gl.useProgram(prog);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, "u_matrix"), false, mvp);
    gl.uniform2f(gl.getUniformLocation(prog, "u_viewport"), gl.drawingBufferWidth, gl.drawingBufferHeight);
    const tilted = !!this.map.getTerrain();
    // Lift ≈ LIFT_PX screen pixels of ground distance at the current zoom (never below MIN_LIFT_M).
    const lat = this.map.getCenter().lat;
    const metresPerPx = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** this.map.getZoom());
    const liftM = tilted ? Math.max(MIN_LIFT_M, metresPerPx * LIFT_PX) : 0;
    gl.uniform1f(gl.getUniformLocation(prog, "u_lift"), liftM * this.origin.meterInMercatorCoordinateUnits());
    gl.uniform1f(gl.getUniformLocation(prog, "u_depthBias"), tilted ? 0.0008 : 0);
    const c = this.map.getCenter();
    const cm = MercatorCoordinate.fromLngLat(c, tilted ? (this.map.queryTerrainElevation(c) ?? 0) : 0);
    const refW = mvp[3] * (cm.x - o.x) + mvp[7] * (cm.y - o.y) + mvp[11] * (cm.z - o.z) + mvp[15];
    gl.uniform1f(gl.getUniformLocation(prog, "u_refW"), refW);
    const uMode = gl.getUniformLocation(prog, "u_mode");
    const uHalf = gl.getUniformLocation(prog, "u_halfWidth");
    const uColor = gl.getUniformLocation(prog, "u_color");
    const uSoft = gl.getUniformLocation(prog, "u_soft");
    const uDot = gl.getUniformLocation(prog, "u_dotPeriod");
    gl.uniform1f(gl.getUniformLocation(prog, "u_mPerPx"), metresPerPx / dpr);
    gl.uniform1f(uDot, 0);
    gl.uniform1f(gl.getUniformLocation(prog, "u_reveal"), Number.isFinite(this.reveal) ? this.reveal : 1e9);
    gl.uniform1f(gl.getUniformLocation(prog, "u_active"), this.active);
    gl.uniform3fv(gl.getUniformLocation(prog, "u_quiet"), this.colors.casing.slice(0, 3));
    const uGlow = gl.getUniformLocation(prog, "u_glowPass");

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    // Note: don't touch gl.depthRange: MapLibre assigns this layer its own depth slice.

    if (tilted) {
      // Terrain mask: mark (stencil = 1) every pixel where something nearer than the far
      // plane was drawn, i.e. terrain, not sky. The line is then drawn only there, so far-off
      // route beyond where MapLibre stops drawing terrain never floats against the sky.
      // (MapLibre marks GL state dirty after custom layers, so changing it here is safe.)
      gl.enable(gl.STENCIL_TEST);
      gl.stencilMask(0xff);
      gl.clearStencil(0);
      gl.clear(gl.STENCIL_BUFFER_BIT);
      gl.stencilFunc(gl.ALWAYS, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      gl.colorMask(false, false, false, false);
      gl.depthFunc(gl.GREATER);
      gl.uniform1f(uMode, 2);
      gl.bindVertexArray(this.discVao!);
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_INT, 0); // first disc quad = corners ±1
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.LEQUAL);
      gl.stencilFunc(gl.EQUAL, 1, 0xff);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    } else {
      gl.disable(gl.STENCIL_TEST);
    }


    const pass = (half: number, color: RGBA, soft: boolean, discs: boolean) => {
      gl.uniform1f(uHalf, half * dpr);
      gl.uniform4fv(uColor, color);
      gl.uniform1f(uSoft, soft ? 1 : 0);
      gl.uniform1f(uGlow, soft ? 1 : 0);
      gl.uniform1f(uMode, 0);
      gl.bindVertexArray(this.segVao!);
      gl.drawElements(gl.TRIANGLES, this.segCount, gl.UNSIGNED_INT, 0);
      if (discs) {
        gl.uniform1f(uMode, 1);
        gl.bindVertexArray(this.discVao!);
        gl.drawElements(gl.TRIANGLES, this.discCount, gl.UNSIGNED_INT, 0);
      }
    };
    if (this.dotted) {
      // Round dots: a cream halo dot, then the coloured dot on top.
      const r = Math.max(1.6, w.core * 0.62);
      gl.uniform1f(uDot, r * 4.2 * dpr);
      pass(r + 1.2, this.colors.casing, false, false);
      pass(r, this.colors.core, false, false);
    } else {
      pass(w.glow / 2, this.colors.glow, true, false);
      pass(w.casing / 2, this.colors.casing, false, true);
      pass(w.core / 2, this.colors.core, false, true);
    }
    gl.bindVertexArray(null);
    if (tilted) gl.disable(gl.STENCIL_TEST);
  }
}
