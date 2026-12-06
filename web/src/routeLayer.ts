// PROTOTYPE: the walked route as a true 3D line drawn by a MapLibre custom WebGL layer.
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
// Segments are quads; round joins/caps are discs drawn at each vertex (casing + core only,
// where overdraw is invisible because they're opaque).

import { MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map } from "maplibre-gl";

import type { Route } from "./data";
import { haversineM } from "./geo";

const DENSIFY_M = 20; // max vertex spacing, so the line can follow the ground between GPS points
const LIFT_M = 2.5; // metres above the (exaggerated) surface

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
uniform float u_disc;       // 0 = segment quads, 1 = vertex discs
uniform vec2 u_fade;        // eye-distance range over which the line fades out (like the terrain fog)
uniform float u_depthBias;  // NDC nudge toward the camera so the line wins near-ties with the terrain
in vec3 a_a;                // segment start (or disc centre), relative to origin
in vec3 a_b;                // segment end (unused for discs)
in vec2 a_ext;              // segments: (t ∈ {0,1}, side ∈ {-1,1}); discs: corner ∈ [-1,1]²
out vec2 v_px;              // offset from the centreline, device px
out float v_fade;

void main() {
  vec4 ca = u_matrix * vec4(a_a, 1.0);
  vec4 cb = u_matrix * vec4(a_b, 1.0);
  if (ca.w <= 0.0 || (u_disc < 0.5 && cb.w <= 0.0)) {  // behind the camera: drop it
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_px = vec2(0.0);
    v_fade = 0.0;
    return;
  }
  vec4 p;
  vec2 off;
  if (u_disc > 0.5) {
    p = ca;
    off = a_ext * (u_halfWidth + 1.0);
    v_px = off;
  } else {
    vec2 sa = ca.xy / ca.w * u_viewport;
    vec2 sb = cb.xy / cb.w * u_viewport;
    vec2 dir = sb - sa;
    float len = length(dir);
    dir = len > 1e-6 ? dir / len : vec2(1.0, 0.0);
    vec2 normal = vec2(-dir.y, dir.x);
    p = mix(ca, cb, a_ext.x);
    off = normal * a_ext.y * (u_halfWidth + 1.0);
    v_px = vec2(a_ext.y * (u_halfWidth + 1.0), 0.0);
  }
  // Extrude in clip space: device px → NDC (×2/viewport), scaled by w to undo the divide.
  p.xy += off * 2.0 / u_viewport * p.w;
  v_fade = 1.0 - smoothstep(u_fade.x, u_fade.y, p.w);
  p.z -= u_depthBias * p.w;
  gl_Position = p;
}`;

const FS = `#version 300 es
precision highp float;
uniform vec4 u_color;       // straight (non-premultiplied) RGBA
uniform float u_halfWidth;
uniform float u_soft;       // 1 = glow falloff, 0 = solid with antialiased edge
in vec2 v_px;
in float v_fade;
out vec4 fragColor;

void main() {
  float d = length(v_px);
  float a = u_soft > 0.5
    ? pow(1.0 - smoothstep(0.0, u_halfWidth, d), 1.6)
    : 1.0 - smoothstep(u_halfWidth - 1.0, u_halfWidth + 0.5, d);
  a *= u_color.a * v_fade;
  if (a <= 0.0) discard;
  fragColor = vec4(u_color.rgb * a, a);   // MapLibre blends premultiplied
}`;

interface Path {
  lonlat: [number, number][];
  z: Float64Array; // metres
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
  readonly id = "route-3d";
  readonly type = "custom" as const;
  readonly renderingMode = "3d" as const;

  private map?: Map;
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

  constructor(route: Route, style: RouteLayerStyle) {
    this.paths = route.features
      .filter((f) => f.properties.kind === "walk")
      .map((f) => {
        const lonlat = densify(f.geometry.coordinates as [number, number][], DENSIFY_M);
        return { lonlat, z: new Float64Array(lonlat.length) };
      });
    // Positions are uploaded relative to this origin to keep float32 precision at high zoom.
    const all = this.paths.flatMap((p) => p.lonlat);
    const mid = all[Math.floor(all.length / 2)];
    this.origin = MercatorCoordinate.fromLngLat(mid, 0);
    this.colors = { core: hex(style.core), casing: hex(style.casing, 0.96), glow: hex(style.glow, 0.28) };
  }

  onAdd(map: Map, gl: WebGL2RenderingContext) {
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

  onRemove(map: Map) {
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
    const stride = 8 * 4; // a_a(3) a_b(3) a_ext(2)
    const attr = (name: string, size: number, offset: number) => {
      const loc = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset * 4);
    };
    attr("a_a", 3, 0);
    attr("a_b", 3, 3);
    attr("a_ext", 2, 6);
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
    const o = this.origin;
    let segs = 0;
    let verts = 0;
    for (const p of this.paths) {
      segs += p.lonlat.length - 1;
      verts += p.lonlat.length;
    }
    const seg = new Float32Array(segs * 4 * 8);
    const disc = new Float32Array(verts * 4 * 8);
    let si = 0;
    let di = 0;
    const SEG_EXT = [[0, -1], [0, 1], [1, -1], [1, 1]];
    const DISC_EXT = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
    for (const p of this.paths) {
      const m = p.lonlat.map((ll, i) => {
        const c = MercatorCoordinate.fromLngLat(ll, p.z[i]);
        return [c.x - o.x, c.y - o.y, c.z - o.z];
      });
      for (let i = 0; i < m.length; i++) {
        for (const [ex, ey] of DISC_EXT) {
          disc.set([...m[i], ...m[i], ex, ey], di);
          di += 8;
        }
        if (i === 0) continue;
        for (const [t, side] of SEG_EXT) {
          seg.set([...m[i - 1], ...m[i], t, side], si);
          si += 8;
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

  /** Re-sample heights from the rendered terrain for vertices in (or near) the view. */
  private updateElevations() {
    const map = this.map!;
    const hasTerrain = !!map.getTerrain();
    const [[w, s], [e, n]] = map.getBounds().toArray();
    const pad = Math.max(e - w, n - s) * 0.25;
    let changed = false;
    for (const p of this.paths) {
      for (let i = 0; i < p.lonlat.length; i++) {
        const [x, y] = p.lonlat[i];
        let z = 0;
        if (hasTerrain) {
          // Terrain tiles are only loaded around the view; keep older samples elsewhere.
          if (x < w - pad || x > e + pad || y < s - pad || y > n + pad) continue;
          z = (map.queryTerrainElevation([x, y]) ?? 0) + LIFT_M;
        }
        if (p.z[i] !== z) {
          p.z[i] = z;
          changed = true;
        }
      }
    }
    if (changed) {
      this.dirty = true;
      map.triggerRepaint();
    }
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
    // Fade with distance like the terrain does, so far-off route never floats past the
    // horizon where MapLibre stops drawing terrain. Flat views have no fog: never fade.
    const tilted = !!this.map.getTerrain();
    gl.uniform2f(
      gl.getUniformLocation(prog, "u_fade"),
      tilted ? options.farZ * 0.35 : 1e30,
      tilted ? options.farZ * 0.6 : 2e30,
    );
    gl.uniform1f(gl.getUniformLocation(prog, "u_depthBias"), tilted ? 0.0015 : 0);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    const uHalf = gl.getUniformLocation(prog, "u_halfWidth");
    const uColor = gl.getUniformLocation(prog, "u_color");
    const uSoft = gl.getUniformLocation(prog, "u_soft");
    const uDisc = gl.getUniformLocation(prog, "u_disc");

    const pass = (half: number, color: RGBA, soft: boolean, discs: boolean) => {
      gl.uniform1f(uHalf, half * dpr);
      gl.uniform4fv(uColor, color);
      gl.uniform1f(uSoft, soft ? 1 : 0);
      gl.uniform1f(uDisc, 0);
      gl.bindVertexArray(this.segVao!);
      gl.drawElements(gl.TRIANGLES, this.segCount, gl.UNSIGNED_INT, 0);
      if (discs) {
        gl.uniform1f(uDisc, 1);
        gl.bindVertexArray(this.discVao!);
        gl.drawElements(gl.TRIANGLES, this.discCount, gl.UNSIGNED_INT, 0);
      }
    };
    pass(w.glow / 2, this.colors.glow, true, false);
    pass(w.casing / 2, this.colors.casing, false, true);
    pass(w.core / 2, this.colors.core, false, true);
    gl.bindVertexArray(null);
  }
}
