// Draws a Web: walls and filaments into the OIT targets, composited over the
// background, then overlays and node markers on top.

import { TEX_WIDTH, type Web } from "./build";
import { Program, OitTarget, dataTexture } from "./gl";
import { shaders } from "./shaders";
import { compileQuery, compileQueryJs, type Predicate } from "./query";
import { SG_TO, mat3Uniform, apply, cross, unit, dot, toSG, type Vec3 } from "./coords";
import { catalogueTable, positionOf, czIn, type Catalogue, type CatalogueKind, type RedshiftFrame } from "./catalogues";
import { drawLabels, drawScaleBar, drawFrame, legendLayout, type LabelCandidate } from "./labels";
import { namedClusters } from "./landmarks";
import { PALETTES, rampStops } from "./palettes";
import { Orbit, Sky, Flat } from "./camera";
import { skyGrid, mapOutline, boxLines, WHOLE_SKY, type GridSpec, type Lines } from "./overlay";
import { regionLines } from "./region";
import type { Builder } from "./builder";
import { voidLines, voidPosition, type VoidCatalogue, type MinimaCatalogue } from "./voids";

export interface Style {
  wallColourBy: 0 | 1 | 2;         // density, distance, flat
  wallPalette: number;             // index into PALETTES
  wallReverse: boolean;
  densityRange: [number, number];
  distanceRange: [number, number];
  wallOpacity: number;
  minWall: number;                 // lattice units (Δq)
  showWalls: boolean;
  filamentColour: Vec3;
  filamentRange: [number, number]; // physical line density
  filamentWidth: [number, number]; // px
  filamentAlpha: [number, number];
  minFilament: number;             // lattice units (Δq²)
  showFilaments: boolean;
  nodeSize: Vec3;                  // px: a + b cbrt(m / m0); in 3D with nodeWorld, a is the minimum
  nodeWorld: number;               // 3D: radius in Lagrangian radii, 0 for pixel sizes
  nodesOnTop: boolean;             // markers over everything, instead of hidden behind nearer walls
  nodeColour: [number, number, number, number];
  showNodes: boolean;
  showGrid: boolean;
  background: Vec3;
  light: boolean;                  // a light background: dark lines, labels and halos
  showGalaxies: boolean;
  showAbell: boolean;
  showLandmarks: boolean;          // the Local Group and well-known clusters, named
  labelAbell: boolean;
  labelGalaxies: boolean;
  galaxyLabelK: number;            // label named galaxies brighter than this K_s
  redshiftFrame: RedshiftFrame;
  markerScale: number;
  catalogueColour: Record<CatalogueKind, Vec3>;
  landmarkColour: Vec3;
  showVoids: boolean;              // the named voids of the thesis atlas
  voidColour: Vec3;
  voidOutlines: boolean;           // draw their principal ellipses, or only their names
  showMinima: boolean;             // the density minima of Tully et al. (2019)
  minimaColour: Vec3;
  regionColour: Vec3;              // the outline of the selection builder's region
  depthCue: number;                // 0 (off) to 1: desaturate and fade with depth
  wallShading: number;             // 0 (unlit) to 1
}

/** Marker opacity and size (px: a + b * size) of the catalogues; their colours are in the Style. */
export const CATALOGUE_STYLE: Record<CatalogueKind, { alpha: number; size: [number, number] }> = {
  galaxy: { alpha: 0.85, size: [1.5, 3] },
  abell: { alpha: 0.95, size: [8, 8] },
};

/** A CSS colour for labels: the marker colour, a little lighter (darker on a light background) so small text stays legible. */
const labelCss = (c: Vec3, light: boolean) => `rgb(${c.map(x => Math.round(255 * (light ? 0.8 * x : 0.8 * x + 0.2))).join(", ")})`;

/** Grid steps of the zoomed sky map: Dec in degrees, RA in degrees that are whole hours, minutes or seconds. */
const DEC_STEPS = [30, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02];
const RA_STEPS = [30, 15, 7.5, 5, 2.5, 1.25, 0.5, 0.25, 0.125, 0.0625, 0.025, 0.0125];

/** RA in hours, minutes and seconds, as fine as the step needs. */
function raText(ra: number, step: number): string {
  const s = Math.round((((ra % 360) + 360) % 360) * 240);   // seconds of time
  const h = Math.floor(s / 3600) % 24, m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (step >= 15) return `${h}h`;
  if (step >= 0.25) return `${h}h${String(m).padStart(2, "0")}m`;
  return `${h}h${String(m).padStart(2, "0")}m${String(sec).padStart(2, "0")}s`;
}

/** Dec in degrees, signed, with the decimals of the step. */
function decText(dec: number, step: number): string {
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const v = Math.abs(dec) < 1e-9 ? 0 : dec;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}°`;
}

/** Points of the selection the depth cue's range is measured from. */
const DEPTH_SAMPLE = 20_000;

const INTS = ["uMode", "uColourBy", "uWallStyle", "uSpace", "uPoints", "uTris", "uFaces", "uFilaments", "uNodes", "uAccum", "uReveal", "uOpaque", "uCatalogue", "uRing"];

interface LoadedCatalogue { cat: Catalogue; texture: WebGLTexture | null; count: number; key: string }
interface Overlay { lines: Lines; vao: WebGLVertexArrayObject; buffer: WebGLBuffer }

export class Renderer {
  gl: WebGL2RenderingContext;
  /** 0: 3D, 1: sky map, 2: slab map */
  mode: 0 | 1 | 2 = 0;
  orbit = new Orbit();
  flat = new Flat();
  sky = new Sky();
  observer: Vec3 = [0, 0, 0];
  web: Web | null = null;
  query = "";
  /** Fired after every frame with the time it took to submit (ms). */
  onFrame: (ms: number) => void = () => {};

  private wall!: Program;
  private filament!: Program;
  private node!: Program;
  private catalogueProgram!: Program;
  private predicate: Predicate = () => true;
  private catalogues = new Map<CatalogueKind, LoadedCatalogue>();
  private named = namedClusters();
  private lastViewProj: ArrayLike<number> = new Float32Array(16);
  /** A 2D canvas over the WebGL one, for labels. */
  labelCanvas: HTMLCanvasElement | null = null;
  private overlay: Program;
  private composite: Program;
  private oit: OitTarget;
  private textures: WebGLTexture[] = [];
  private overlays: Overlay[] = [];
  private voids: VoidCatalogue | null = null;
  private minima: MinimaCatalogue | null = null;
  private voidOverlays: { key: string; list: Overlay[] } = { key: "", list: [] };
  private region: Builder | null = null;
  private regionOverlays: { key: string; list: Overlay[] } = { key: "", list: [] };
  private predicateVersion = 0;
  private emptyVao: WebGLVertexArrayObject;
  private weightMax: number;
  private maxPointSize: number;
  private pending = false;

  constructor(public canvas: HTMLCanvasElement, public style: Style) {
    const gl = canvas.getContext("webgl2", { antialias: true, preserveDrawingBuffer: true, premultipliedAlpha: false });
    if (!gl) throw new Error("WebGL2 is not available in this browser");
    this.gl = gl;
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("this GPU cannot render to float textures (EXT_color_buffer_float)");
    // 32-bit float blending gives headroom for heavy overdraw; half floats otherwise
    const float32 = !!gl.getExtension("EXT_float_blend");
    this.oit = new OitTarget(gl, float32 ? gl.RGBA32F : gl.RGBA16F);
    this.weightMax = float32 ? 1e3 : 30;
    this.maxPointSize = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1];
    this.overlay = new Program(gl, shaders.overlay());
    this.composite = new Program(gl, shaders.composite());
    this.emptyVao = gl.createVertexArray()!;
    this.setQuery("");
    this.updateOverlays();
  }

  /** Compile a new selection; throws QueryError or ShaderError and keeps the old one. */
  setQuery(query: string) {
    const q = compileQuery(query).glsl;
    const progs = [shaders.wall(q), shaders.filament(q), shaders.node(q), shaders.catalogue(q)].map(src => new Program(this.gl, src));
    this.wall?.dispose(); this.filament?.dispose(); this.node?.dispose(); this.catalogueProgram?.dispose();
    [this.wall, this.filament, this.node, this.catalogueProgram] = progs;
    this.query = query;
    this.updatePredicate();
    this.requestRender();
  }

  private updatePredicate() {
    this.predicate = compileQueryJs(this.query, this.observer, this.dq);
    this.predicateVersion++;
    this.updateContent();
  }

  /** The extent of what the selection shows: a bounding sphere, and distances from the observer. */
  private content = { centre: [0, 0, 0] as Vec3, radius: 1, near: 0, far: 1 };
  /** Up to DEPTH_SAMPLE points of the selection, xyz, to measure the depth cue's range from. */
  private depthPoints = new Float32Array(0);
  private depthScratch = new Float32Array(0);
  private depthCache = { key: "", range: [0, 1] as [number, number] };

  /** Find the extent of the selection from a sample of its walls and filaments (or nodes, if there are none). */
  private updateContent() {
    const web = this.web;
    if (!web) return;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let near = Infinity, far = 0, n = 0;
    const pos = new Float64Array(3), o = this.observer;
    const kept: number[] = [];
    const visit = (x: number, y: number, z: number, measure: number, type: number, dim: number) => {
      pos[0] = x; pos[1] = y; pos[2] = z;
      if (!this.predicate(pos, measure, type, dim)) return;
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pos[k]); hi[k] = Math.max(hi[k], pos[k]); }
      const r = Math.hypot(x - o[0], y - o[1], z - o[2]);
      near = Math.min(near, r); far = Math.max(far, r);
      kept.push(x, y, z);
      n++;
    };
    const SAMPLE = 100_000;
    const f = web.faces.data, nf = web.faces.count;
    for (let i = 0, step = Math.max(1, Math.floor(nf / SAMPLE)); i < nf; i += step)
      visit(f[8 * i + 4], f[8 * i + 5], f[8 * i + 6], f[8 * i + 3], f[8 * i + 7], 2);
    const s = web.filaments.data, ns = web.filaments.count;
    for (let i = 0, step = Math.max(1, Math.floor(ns / SAMPLE)); i < ns; i += step)
      visit(0.5 * (s[8 * i] + s[8 * i + 4]), 0.5 * (s[8 * i + 1] + s[8 * i + 5]), 0.5 * (s[8 * i + 2] + s[8 * i + 6]), s[8 * i + 3], s[8 * i + 7], 1);
    if (n === 0) {
      const d = web.nodes.data, nn = web.nodes.count;
      for (let i = 0, step = Math.max(1, Math.floor(nn / SAMPLE)); i < nn; i += step)
        visit(d[8 * i], d[8 * i + 1], d[8 * i + 2], d[8 * i + 3], d[8 * i + 7], 0);
    }
    if (n === 0) { [lo[0], lo[1], lo[2]] = web.meta.bounds[0]; [hi[0], hi[1], hi[2]] = web.meta.bounds[1]; near = 0; far = this.skyFar(); }
    // an even subsample, for the depth cue
    const m = kept.length / 3, step = Math.max(1, m / DEPTH_SAMPLE), k = Math.min(m, DEPTH_SAMPLE);
    this.depthPoints = new Float32Array(3 * k);
    for (let i = 0; i < k; i++) this.depthPoints.set(kept.slice(3 * Math.floor(i * step), 3 * Math.floor(i * step) + 3), 3 * i);
    this.depthScratch = new Float32Array(k);
    this.depthCache.key = "";
    this.content = {
      centre: [0, 1, 2].map(k => 0.5 * (lo[k] + hi[k])) as Vec3,
      radius: Math.max(1e-3, 0.5 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])),
      near, far: Math.max(far, near + 1e-3),
    };
  }

  /** Towards the light in world space: up and to the left of the viewer, in front of the walls. */
  private lightDir(): Vec3 {
    let r: Vec3, u: Vec3, f: Vec3;
    if (this.mode === 1) {
      [r, u, f] = this.sky.basis() as unknown as [Vec3, Vec3, Vec3];
    } else if (this.mode === 2) {
      const [a, b, n] = this.flat.basis();
      [r, u, f] = [a, b, [-n[0], -n[1], -n[2]]];
    } else {
      const e = this.orbit.eye(), t = this.orbit.target;
      f = unit([t[0] - e[0], t[1] - e[1], t[2] - e[2]]);
      r = unit(cross(f, [0, 0, 1]));
      u = cross(r, f);
    }
    return unit([0, 1, 2].map(k => -0.6 * r[k] + 0.6 * u[k] - 0.5 * f[k]) as Vec3);
  }

  /** Distances over which the depth cue acts: the selection seen from the eye, or from the observer on the sky map. */
  private depthRange(): [number, number] {
    const from = this.mode === 1 ? this.observer : this.eye();
    const normal = this.mode === 2 ? this.flat.basis()[2] : null;   // on the slab map: the depth along the normal
    const key = `${this.mode}|${from.join(",")}|${normal?.join(",")}`;
    if (key === this.depthCache.key) return this.depthCache.range;
    const p = this.depthPoints, d = this.depthScratch, n = d.length, count = n;
    let range: [number, number];
    if (n === 0) {
      const c = this.content;
      const r = normal ? dot(normal, [from[0] - c.centre[0], from[1] - c.centre[1], from[2] - c.centre[2]]) : Math.hypot(...from.map((v, k) => v - c.centre[k]));
      range = this.mode === 1 ? [c.near, c.far] : [Math.max(0, r - c.radius), r + c.radius];
    } else {
      // the 1st to 99th percentile of the distances of the selection: from its front to its back,
      // without a few stray cells stretching the range
      for (let i = 0; i < count; i++)
        d[i] = normal
          ? normal[0] * (from[0] - p[3 * i]) + normal[1] * (from[1] - p[3 * i + 1]) + normal[2] * (from[2] - p[3 * i + 2])
          : Math.hypot(p[3 * i] - from[0], p[3 * i + 1] - from[1], p[3 * i + 2] - from[2]);
      d.sort();
      const at = (q: number) => d[Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))))];
      range = [at(0.01), Math.max(at(0.99), at(0.01) + 1e-3)];
    }
    this.depthCache = { key, range };
    return range;
  }

  /** Show a catalogue, or hide it with null. */
  setCatalogue(kind: CatalogueKind, cat: Catalogue | null) {
    const old = this.catalogues.get(kind);
    if (old?.texture) this.gl.deleteTexture(old.texture);
    this.catalogues.delete(kind);
    if (cat) this.catalogues.set(kind, { cat, texture: null, count: 0, key: "" });
    this.requestRender();
  }

  /** (Re)build the texture of a catalogue when the observer or redshift frame changed. */
  private catalogueTexture(c: LoadedCatalogue): WebGLTexture | null {
    const key = `${this.observer.join(",")}|${this.style.redshiftFrame}`;
    if (c.key !== key) {
      if (c.texture) this.gl.deleteTexture(c.texture);
      const t = catalogueTable(c.cat, this.observer, this.style.redshiftFrame);
      c.texture = dataTexture(this.gl, TEX_WIDTH, t.height, t.data);
      c.count = t.count;
      c.key = key;
    }
    return c.texture;
  }

  setWeb(web: Web) {
    const gl = this.gl;
    this.textures.forEach(t => gl.deleteTexture(t));
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const tables = [web.points, web.triangles, web.faces, web.filaments, web.nodes];
    for (const t of tables)
      if (t.height > max) throw new Error(`the data need a ${TEX_WIDTH}×${t.height} texture; this GPU allows ${max}`);
    this.textures = tables.map(t => dataTexture(gl, TEX_WIDTH, t.height, t.data));
    this.web = web;
    this.updatePredicate();
    this.updateOverlays();
    this.requestRender();
  }

  setObserver(o: Vec3) {
    this.observer = o;
    this.updatePredicate();
    this.updateOverlays();
    this.requestRender();
  }

  /** The grid, the map outline and the box, in the ink of the background. */
  private updateOverlays() {
    const light = this.style.light, b = this.web?.meta.bounds;
    this.overlaysLight = light;
    this.setOverlays([mapOutline(light), ...(b ? [boxLines(b[0] as Vec3, b[1] as Vec3, this.observer, light)] : [])]);
  }
  private overlaysLight = false;

  /**
   * The RA/Dec grid for the sky map as it is zoomed: every 30° on the whole
   * sky; zoomed in, steps that give some five lines across the canvas, over
   * the part of the sky in view (with a margin, so that panning a little does
   * not rebuild it).
   */
  gridSpec(): GridSpec {
    const cw = this.canvas.clientWidth || 1, ch = this.canvas.clientHeight || 1;
    const span = (2 / this.sky.scale(cw, ch)) * (180 / Math.PI);   // degrees from bottom to top, near the centre
    if (this.sky.zoom < 2) return WHOLE_SKY;
    const [raC, decC] = this.sky.centreIn("equatorial");
    const decStep = DEC_STEPS.find(x => x <= span / 5) ?? DEC_STEPS[DEC_STEPS.length - 1];
    const cosDec = Math.max(0.1, Math.cos((decC * Math.PI) / 180));
    const raStep = RA_STEPS.find(x => x * cosDec <= decStep * 1.5) ?? RA_STEPS[RA_STEPS.length - 1];
    const R = 0.75 * Math.hypot(span, (span * cw) / ch), q = R / 3;
    const snap = (x: number) => Math.round(x / q) * q;
    const dec: [number, number] = [Math.max(-90, snap(decC) - R - q), Math.min(90, snap(decC) + R + q)];
    const half = (R + q) / Math.max(1e-3, Math.cos((Math.max(Math.abs(dec[0]), Math.abs(dec[1])) * Math.PI) / 180));
    const whole = dec[0] <= -89.9 || dec[1] >= 89.9 || half >= 180;
    return { raStep, decStep, dec, ra: whole ? [0, 360] : [snap(raC) - half, snap(raC) + half] };
  }
  private gridOverlay: { key: string; list: Overlay[] } = { key: "", list: [] };
  private gridOverlayList(): Overlay[] {
    if (this.mode !== 1 || !this.style.showGrid) return [];
    const spec = this.gridSpec(), key = JSON.stringify([spec, this.style.light]);
    if (this.gridOverlay.key !== key) {
      this.gridOverlay.list.forEach(o => this.freeOverlay(o));
      this.gridOverlay = { key, list: [this.uploadOverlay(skyGrid(this.style.light, spec))] };
    }
    return this.gridOverlay.list;
  }

  private setOverlays(list: Lines[]) {
    this.overlays.forEach(o => this.freeOverlay(o));
    this.overlays = list.map(lines => this.uploadOverlay(lines));
  }

  private freeOverlay(o: Overlay) {
    this.gl.deleteVertexArray(o.vao);
    this.gl.deleteBuffer(o.buffer);
  }

  private uploadOverlay(lines: Lines): Overlay {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    const buffer = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, lines.data, gl.STATIC_DRAW);
    const p = this.overlay.program;
    const attrib = (name: string, size: number, offset: number) => {
      const l = gl.getAttribLocation(p, name);
      if (l < 0) return;
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, 40, offset);
    };
    attrib("aPos", 3, 0); attrib("aOther", 3, 12); attrib("aColour", 4, 24);
    gl.bindVertexArray(null);
    return { lines, vao, buffer };
  }

  /** Show the density minima of Tully et al. (2019), or hide them with null. */
  setMinima(cat: MinimaCatalogue | null) {
    this.minima = cat;
    this.requestRender();
  }

  /** Outline the region of the selection builder, or nothing with null. */
  setRegion(b: Builder | null) {
    this.region = b;
    this.requestRender();
  }

  /** The region's outline, rebuilt when it, the observer, the box or the colour changes. */
  private regionOverlayList(): Overlay[] {
    if (!this.region || !this.web) return [];
    const [lo, hi] = this.web.meta.bounds as [Vec3, Vec3], colour = this.style.regionColour;
    const key = JSON.stringify([this.region, this.observer, lo, hi, colour]);
    if (this.regionOverlays.key !== key) {
      this.regionOverlays.list.forEach(o => this.freeOverlay(o));
      const lines = regionLines(this.region, this.observer, lo, hi, colour);
      this.regionOverlays = { key, list: (lines ?? []).map(l => this.uploadOverlay(l)) };
    }
    return this.regionOverlays.list;
  }

  /**
   * The objects one can name in the selection form, with their positions in the
   * box: the observer, the Local Group, the well-known clusters, and the named
   * objects of whichever catalogues are loaded (Abell clusters, 2MRS galaxies,
   * the atlas voids, the minima of Tully et al.). Earlier entries win a name.
   */
  markers(): { name: string; position: Vec3 }[] {
    const out: { name: string; position: Vec3 }[] = [
      { name: "observer", position: [...this.observer] }, { name: "Local Group", position: this.localGroup },
    ];
    const frame = this.style.redshiftFrame;
    const named = (cat: Catalogue) => {
      for (let i = 0; i < cat.count; i++) {
        const name = cat.names[i];
        if (name && czIn(cat, i, frame) > 0) out.push({ name, position: positionOf(cat, i, this.observer, frame) });
      }
    };
    named(this.named);
    const lg = this.localGroup;
    for (const v of this.voids?.voids ?? []) out.push({ name: v.name, position: voidPosition(v, lg) });
    for (const m of this.minima?.minima ?? []) out.push({ name: m.name, position: voidPosition(m, lg) });
    for (const kind of ["abell", "galaxy"] as const) { const c = this.catalogues.get(kind); if (c) named(c.cat); }
    return out;
  }

  /** Show the named voids, or hide them with null. */
  setVoids(cat: VoidCatalogue | null) {
    this.voids = cat;
    this.voidOverlays.key = "";
    this.requestRender();
  }

  /**
   * Where the Local Group is in the box: as in StructureFormation.jl's KIGEN
   * chapters, at L/2 - Δq/2 on each axis; the centre of the data otherwise.
   */
  get localGroup(): Vec3 {
    const m = this.web?.meta;
    if (!m) return [0, 0, 0];
    if (m.L && m.N) { const c = m.L / 2 - m.L / m.N / 2; return [c, c, c]; }
    const [lo, hi] = m.bounds;
    return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  }

  /** The ellipses of the voids whose centre is in the selection, rebuilt when that or their colour changes. */
  private voidOverlayList(): Overlay[] {
    if (!this.voids || !this.style.showVoids || !this.style.voidOutlines) return [];
    const lg = this.localGroup, colour = this.style.voidColour;
    const key = `${this.predicateVersion}|${this.observer.join(",")}|${lg.join(",")}|${colour.join(",")}`;
    if (this.voidOverlays.key !== key) {
      this.voidOverlays.list.forEach(o => this.freeOverlay(o));
      const shown = this.voids.voids.filter(v => this.predicate(voidPosition(v, lg), 0, 0, 3));
      this.voidOverlays = { key, list: [voidLines(shown, lg, this.observer, colour, 0), voidLines(shown, lg, this.observer, colour, 1)].map(l => this.uploadOverlay(l)) };
    }
    return this.voidOverlays.list;
  }

  get dq(): number {
    const m = this.web?.meta;
    return m?.L && m?.N ? m.L / m.N : 1;
  }

  /** Distance from the eye beyond which OIT weights bottom out. */
  private depthScale(): number {
    if (!this.web) return 1;
    const [lo, hi] = this.web.meta.bounds;
    const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    if (this.mode === 1) return Math.max(this.style.distanceRange[1], 1e-3) * 1.5 || diag;
    if (this.mode === 2) return this.flat.depth + 0.5 * diag;
    return this.orbit.distance + 0.5 * diag;
  }

  /**
   * The part of the canvas an export keeps, in CSS pixels: on the sky map the
   * map's ellipse, on the slab map its frame (with the axes' labels if
   * `decorations`) or, without a frame, the data; in 3D all of it.
   */
  exportRect(decorations: boolean): { x0: number; y0: number; x1: number; y1: number } {
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    const clamp = (r: { x0: number; y0: number; x1: number; y1: number }) => {
      const out = { x0: Math.max(0, Math.floor(r.x0)), y0: Math.max(0, Math.floor(r.y0)), x1: Math.min(cw, Math.ceil(r.x1)), y1: Math.min(ch, Math.ceil(r.y1)) };
      return out.x1 > out.x0 && out.y1 > out.y0 ? out : { x0: 0, y0: 0, x1: cw, y1: ch };
    };
    if (this.mode === 1) {
      // the Hammer map spans 2√2 by √2 map units each side of its centre
      const k = Math.SQRT2 * this.sky.scale(cw, ch) * ch;
      return clamp({ x0: cw / 2 - k - 2, x1: cw / 2 + k + 2, y0: ch / 2 - k / 2 - 2, y1: ch / 2 + k / 2 + 2 });
    }
    if (this.mode === 2) {
      const r = this.flatRect;
      if (r) {
        // the frame's line, and with the decorations the ticks' values and the axes' names outside it
        const axes = decorations && this.flatAxes();
        return clamp(axes ? { x0: r.x0 - 64, y0: r.y0 - 8, x1: r.x1 + 16, y1: r.y1 + 40 } : { x0: r.x0, y0: r.y0, x1: r.x1 + 1, y1: r.y1 + 1 });
      }
      const b = this.web?.meta.bounds;
      if (b) {
        const xs: number[] = [], ys: number[] = [];
        for (let i = 0; i < 8; i++) {
          const p = this.project([i & 1 ? b[1][0] : b[0][0], i & 2 ? b[1][1] : b[0][1], i & 4 ? b[1][2] : b[0][2]]);
          if (p) { xs.push(p[0]); ys.push(p[1]); }
        }
        if (xs.length) return clamp({ x0: Math.min(...xs) - 4, y0: Math.min(...ys) - 4, x1: Math.max(...xs) + 4, y1: Math.max(...ys) + 4 });
      }
    }
    return { x0: 0, y0: 0, x1: cw, y1: ch };
  }

  /** A background to draw on instead of the style's, for an export with a transparent background. */
  backgroundOverride: Vec3 | null = null;

  /** The slab map's frame in CSS pixels, as laid out in the last frame drawn; null without one. */
  flatRect: { x0: number; y0: number; x1: number; y1: number } | null = null;

  /**
   * The SG axes along the slab map's right and up, with their signs, when the
   * map lies across an axis and is turned by a multiple of 90°; null otherwise.
   */
  flatAxes(): [{ axis: number; sign: number }, { axis: number; sign: number }] | null {
    const [r, u] = this.flat.basis();
    const along = (v: Vec3) => {
      const k = [0, 1, 2].find(k => Math.abs(v[k]) > 1 - 1e-6);
      return k === undefined ? null : { axis: k, sign: Math.sign(v[k]) };
    };
    const a = along(r), b = along(u);
    return a && b ? [a, b] : null;
  }

  /** The eye of the 3D view or of the slab map. */
  eye(): Vec3 { return this.mode === 2 ? this.flat.eye() : this.orbit.eye(); }

  /**
   * Fit the slab map to the plane n · X = offset (box coordinates): look along
   * the normal (towards the viewer), centred where the plane passes the middle
   * of the box, with all of the box in view.
   */
  fitFlat(normal: Vec3, offset: number) {
    const f = this.flat, n = unit(normal);
    f.normal = n;
    const b = this.web?.meta.bounds;
    const lo = (b?.[0] ?? [-50, -50, -50]) as Vec3, hi = (b?.[1] ?? [50, 50, 50]) as Vec3;
    const mid: Vec3 = [0, 1, 2].map(k => 0.5 * (lo[k] + hi[k])) as Vec3;
    // the point of the plane nearest to the middle of the box
    const t = offset - dot(n, mid);
    f.centre = [0, 1, 2].map(k => mid[k] + t * n[k]) as Vec3;
    const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    f.depth = diag;
    // the box's extent along the view's up and right, so that all of it is in view
    const [r, u] = f.basis();
    const span = (e: Vec3) => [0, 1, 2].reduce((s, k) => s + Math.abs(e[k]) * (hi[k] - lo[k]), 0);
    const aspect = this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    f.height = 1.05 * Math.max(span(u), span(r) / aspect);
  }

  /** The largest distance from the observer to a corner of the data. */
  private skyFar(): number {
    if (!this.web) return 1;
    const [lo, hi] = this.web.meta.bounds;
    let far = 1e-3;
    for (let i = 0; i < 8; i++)
      far = Math.max(far, Math.hypot(...[0, 1, 2].map(k => ((i >> k) & 1 ? hi[k] : lo[k]) - this.observer[k])));
    return far;
  }

  requestRender() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.render(); });
  }

  render() {
    const gl = this.gl, s = this.style;
    if (s.light !== this.overlaysLight) this.updateOverlays();
    const t0 = performance.now();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.oit.resize(w, h);
    // the background: the style's, or, when an export separates the background, black or white;
    // everything drawn is then linear in it (the depth cue takes its strength from the style's)
    const bg = this.backgroundOverride ?? s.background;
    // the slab map's frame sets its view, before the view is used
    this.flatRect = this.mode === 2 ? this.flat.layout(this.canvas.clientWidth, this.canvas.clientHeight, this.observer) : null;

    const extent = this.web ? Math.hypot(...this.web.meta.bounds[1].map((v, k) => v - this.web!.meta.bounds[0][k])) : 1;
    const dq = this.dq;
    const common = {
      uMode: this.mode === 1 ? 1 : 0,          // the slab map is the 3D pipeline with an orthographic camera
      uViewProj: this.mode === 2 ? this.flat.viewProj(w / h) : this.orbit.viewProj(w / h, extent),
      uFocal: this.mode === 2 ? 2 / this.flat.height : 1 / Math.tan(this.orbit.fov / 2),
      uCamPos: this.eye(),
      uOrthoDir: this.mode === 2 ? this.flat.basis()[2] : [0, 0, 0],
      uObserver: this.observer,
      uSkyRot: mat3Uniform(this.sky.basis()),
      uSkyView: [0, 0, this.sky.scale(w, h)],
      uViewport: [w, h],
      uSide: -1,
      uDepthScale: this.depthScale(),
      uSkyFar: this.skyFar(),
      uWeightMax: this.weightMax,
      uSgToEq: mat3Uniform(SG_TO.equatorial),
      uSgToGal: mat3Uniform(SG_TO.galactic),
      uDq: dq,
      uDepthCue: this.web ? s.depthCue : 0,
      uDepthRange: this.depthRange(),
      uBackground: bg,
      uBackgroundLight: s.background[0] * 0.2126 + s.background[1] * 0.7152 + s.background[2] * 0.0722,
    };
    const sides = this.mode === 1 ? [-1, 1] : [-1];

    gl.viewport(0, 0, w, h);
    gl.disable(gl.CULL_FACE);

    // ---- opaque pass: background and clusters, writing depth
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.oit.opaqueFbo);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    const drawNodes = () => {
      if (!this.web || !s.showNodes || this.web.nodes.count === 0) return;
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(this.emptyVao);
      this.bindTextures();
      this.node.use().set({
        ...common, uNodes: 4, uMinNode: 0,
        uNodeSize: [s.nodeSize[0] * dpr, s.nodeSize[1] * dpr, s.nodeSize[2]], uNodeColour: s.nodeColour,
        uNodeWorld: this.mode !== 1 ? s.nodeWorld : 0, uMaxPointSize: this.maxPointSize,
      }, INTS);
      gl.drawArrays(gl.POINTS, 0, this.web.nodes.count);
    };
    const drawCatalogues = () => {
      for (const [kind, c] of this.catalogues) {
        if (!(kind === "galaxy" ? s.showGalaxies : s.showAbell)) continue;
        const texture = this.catalogueTexture(c);
        if (!texture || c.count === 0) continue;
        const st = CATALOGUE_STYLE[kind];
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(this.emptyVao);
        gl.activeTexture(gl.TEXTURE8);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        this.catalogueProgram.use().set({
          ...common, uCatalogue: 8, uRing: kind === "abell" ? 1 : 0,
          uMarkerSize: [st.size[0] * s.markerScale * dpr, st.size[1] * s.markerScale * dpr], uMarkerColour: [...s.catalogueColour[kind], st.alpha],
        }, INTS);
        gl.drawArrays(gl.POINTS, 0, c.count);
      }
    };
    if (!s.nodesOnTop) { drawNodes(); drawCatalogues(); }

    // ---- transparent pass: walls and filaments into the OIT targets, depth-tested against the clusters
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.oit.fbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 1]);
    gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]);
    gl.depthMask(false);
    if (this.web) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindVertexArray(this.emptyVao);
      this.bindTextures();
      const web = this.web;
      if (s.showWalls && web.triangles.count > 0) {
        this.wall.use().set({
          ...common, uPoints: 0, uTris: 1, uFaces: 2,
          uMinWall: s.minWall * dq,
          uColourBy: s.wallColourBy, uWallStyle: ["generic", "classic", "thesis"].indexOf(PALETTES[s.wallPalette]?.style ?? "generic"),
          "uRamp[0]": rampStops(s.wallPalette, s.wallReverse), uDensityRange: s.densityRange, uDistanceRange: s.distanceRange,
          uWallOpacity: s.wallOpacity, uWallShading: s.wallShading, uLightDir: this.lightDir(),
        }, INTS);
        for (const side of sides) { this.wall.set({ uSide: side }); gl.drawArrays(gl.TRIANGLES, 0, 3 * web.triangles.count); }
      }
      if (s.showFilaments && web.filaments.count > 0) {
        this.filament.use().set({
          ...common, uFilaments: 3,
          uMinFilament: s.minFilament * dq * dq,
          uFilRange: s.filamentRange, uFilWidth: s.filamentWidth.map(x => x * dpr), uFilAlpha: s.filamentAlpha,
          uFilColour: s.filamentColour,
        }, INTS);
        for (const side of sides) { this.filament.set({ uSide: side }); gl.drawArrays(gl.TRIANGLES, 0, 6 * web.filaments.count); }
      }
    }

    // ---- composite the transparent layer over the opaque one, clipped to the slab map's frame
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const rect = this.flatRect;
    if (rect) {
      gl.clearColor(bg[0], bg[1], bg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(Math.round(rect.x0 * dpr), Math.round(h - rect.y1 * dpr), Math.round((rect.x1 - rect.x0) * dpr), Math.round((rect.y1 - rect.y0) * dpr));
    }
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, this.oit.accum);
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, this.oit.reveal);
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, this.oit.opaque);
    gl.bindVertexArray(this.emptyVao);
    this.composite.use().set({ uAccum: 5, uReveal: 6, uOpaque: 7 }, INTS);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ---- line overlays on top
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.overlay.use().set(common, INTS);
    const own = [...this.voidOverlayList(), ...this.regionOverlayList()];   // drawn with or without the grid
    // the slab map shows neither the box of the data nor the selection's outline, which there is only the box's section
    const lines = this.mode === 2 ? this.voidOverlayList() : [...this.overlays, ...this.gridOverlayList(), ...own];
    for (const o of lines) {
      const sky = o.lines.space !== 0;
      if (sky !== (this.mode === 1) || (o.lines.space === 1 && !s.showGrid && !own.includes(o))) continue;
      this.overlay.set({ uSpace: o.lines.space }, INTS);
      gl.bindVertexArray(o.vao);
      for (const side of o.lines.space === 1 ? sides : [-1]) {
        this.overlay.set({ uSide: side });
        gl.drawArrays(gl.LINES, 0, o.lines.count);
      }
    }
    if (s.nodesOnTop) { drawNodes(); drawCatalogues(); }
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
    this.lastViewProj = common.uViewProj;
    if (this.labelCanvas) {
      const labels = this.labelCandidates();
      if (this.mode !== 2) drawLabels(this.labelCanvas, labels, this.style.light);
      else {
        // the slab map: a scale bar and compass in the bottom left corner, inside the frame if there is one,
        // unless the frame's axes give the scale; the labels keep clear of them, and inside the frame
        const [r, u] = this.flat.basis(), axes = this.flatAxes();
        const ch = this.canvas.clientHeight;
        const legend = rect && axes ? null
          : legendLayout(this.flat.unitsPerPixel(ch), rect ? rect.x0 + 6 : 12, rect ? rect.y1 - 6 : ch - 26);
        drawLabels(this.labelCanvas, labels, this.style.light, 400, rect, legend ? [legend.box] : []);
        if (rect && this.flat.frame) drawFrame(this.labelCanvas, rect, this.flat.frame, axes, this.style.light);
        if (legend) drawScaleBar(this.labelCanvas, legend, r, u, this.style.light);
      }
    }
    this.onFrame(performance.now() - t0);
  }

  /**
   * Where `p` appears on the canvas, in CSS pixels, mirroring the shaders; null
   * if it is behind the camera or off the sky map.
   */
  project(p: ArrayLike<number>): [number, number] | null {
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (this.mode !== 1) {
      const M = this.lastViewProj;
      const x = M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12];
      const y = M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13];
      const w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15];
      if (w <= 1e-6) return null;
      return [((x / w + 1) / 2) * cw, ((1 - y / w) / 2) * ch];
    }
    const c = apply(this.sky.basis(), [p[0] - this.observer[0], p[1] - this.observer[1], p[2] - this.observer[2]]);
    const l = Math.atan2(c[0], c[2]), phi = Math.atan2(c[1], Math.hypot(c[0], c[2]));
    const sq = Math.sqrt(1 + Math.cos(phi) * Math.cos(l / 2));
    const mx = (2 * Math.SQRT2 * Math.cos(phi) * Math.sin(l / 2)) / sq, my = (Math.SQRT2 * Math.sin(phi)) / sq;
    const s = this.sky.scale(cw, ch);
    return [((mx * s * ch) / cw + 1) / 2 * cw, (1 - my * s) / 2 * ch];
  }

  /** Labels of the visible, selected catalogue objects, most important first. */
  private labelCandidates(): LabelCandidate[] {
    const s = this.style, out: (LabelCandidate & { priority: number })[] = [];
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    for (const [kind, c] of this.catalogues) {
      const shown = kind === "galaxy" ? s.showGalaxies && s.labelGalaxies : s.showAbell && s.labelAbell;
      if (!shown) continue;
      const st = CATALOGUE_STYLE[kind], cat = c.cat;
      for (let i = 0; i < cat.count; i++) {
        const name = cat.names[i];
        if (!name || (kind === "galaxy" && -cat.priority[i] > s.galaxyLabelK)) continue;
        const cz = czIn(cat, i, s.redshiftFrame);
        if (cz <= 0) continue;
        const pos = positionOf(cat, i, this.observer, s.redshiftFrame);
        if (!this.predicate(pos, cz, kind === "galaxy" ? 5 : 6, -1)) continue;
        const xy = this.project(pos);
        if (!xy || xy[0] < 0 || xy[0] > cw || xy[1] < 0 || xy[1] > ch) continue;
        const radius = 0.5 * (st.size[0] + st.size[1] * cat.size[i]) * s.markerScale;
        out.push({ x: xy[0], y: xy[1], text: name, colour: labelCss(s.catalogueColour[kind], s.light), offset: radius, italic: kind === "galaxy",
                   priority: (kind === "abell" ? 100 : 0) + cat.priority[i] });
      }
    }
    if (s.showLandmarks) out.push(...this.landmarkCandidates(cw, ch));
    if (this.mode === 1 && s.showGrid) out.push(...this.skyLabels(cw, ch));
    if (s.showVoids && this.voids) {
      const lg = this.localGroup, colour = labelCss(s.voidColour, s.light);
      for (const v of this.voids.voids) {
        const pos = voidPosition(v, lg);
        if (!this.predicate(pos, 0, 0, 3)) continue;
        const xy = this.project(pos);
        if (!xy || xy[0] < 0 || xy[0] > cw || xy[1] < 0 || xy[1] > ch) continue;
        // the larger voids first, after the clusters
        const size = Math.cbrt(v.axes.reduce((a, x) => a * Math.hypot(...x), 1));
        out.push({ x: xy[0], y: xy[1], text: v.name, colour, offset: 0, italic: true, centred: true, priority: 500 + size });
      }
    }
    if (s.showMinima && this.minima) {
      const lg = this.localGroup, colour = labelCss(s.minimaColour, s.light);
      const [lo, hi] = this.web?.meta.bounds ?? [[-Infinity, -Infinity, -Infinity], [Infinity, Infinity, Infinity]];
      for (const m of this.minima.minima) {
        const pos = voidPosition(m, lg);
        if (pos.some((v, k) => v < lo[k] || v > hi[k])) continue;          // beyond the box
        if (!this.predicate(pos, 0, 0, 3)) continue;
        const xy = this.project(pos);
        if (!xy || xy[0] < 0 || xy[0] > cw || xy[1] < 0 || xy[1] > ch) continue;
        // the deepest first, after the named voids
        out.push({ x: xy[0], y: xy[1], text: m.name, colour, offset: 4, glyph: "cross", priority: 300 - m.delta });
      }
    }
    return out.sort((a, b) => b.priority - a.priority);
  }

  /**
   * Orientation on the sky map: the celestial poles as a circled N and S, the
   * hours 0h, 6h, 12h and 18h on the equator, and, zoomed in, the RA of the
   * meridians where they leave the bottom of the canvas and the Dec of the
   * parallels where they leave its left side.
   */
  private skyLabels(cw: number, ch: number): (LabelCandidate & { priority: number })[] {
    const out: (LabelCandidate & { priority: number })[] = [];
    const colour = this.style.light ? "rgb(20, 20, 20)" : "rgb(235, 235, 235)";
    const o = this.observer;
    const at = (ra: number, dec: number) => {
      const d = toSG("equatorial", ra, dec);
      return this.project([o[0] + d[0], o[1] + d[1], o[2] + d[2]]);
    };
    const inside = (xy: [number, number] | null): xy is [number, number] => !!xy && xy[0] >= 0 && xy[0] <= cw && xy[1] >= 0 && xy[1] <= ch;
    for (const [dec, text] of [[90, "N"], [-90, "S"]] as const) {
      const xy = at(0, dec);
      if (inside(xy)) out.push({ x: xy[0], y: xy[1], text, colour, offset: 8, glyph: "circle", priority: 3000 });
    }
    const spec = this.gridSpec();
    if (spec === WHOLE_SKY) {
      for (const h of [0, 6, 12, 18]) {
        const xy = at(15 * h, 0);
        if (inside(xy)) out.push({ x: xy[0], y: xy[1] + 10, text: `${h}h`, colour, offset: 0, centred: true, priority: 2900 });
      }
      return out;
    }
    // where a line, sampled densely, crosses an edge of the canvas; jumps across the back of the map are not crossings
    const crossing = (points: ([number, number] | null)[], edge: (p: [number, number]) => number) => {
      for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i], b = points[i + 1];
        if (!a || !b || Math.abs(a[0] - b[0]) > cw / 2) continue;
        const fa = edge(a), fb = edge(b);
        if ((fa < 0) === (fb < 0)) continue;
        const t = fa / (fa - fb);
        return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] as [number, number];
      }
      return null;
    };
    const margin = 40;            // clear of the status line
    const [d0, d1] = spec.dec, [r0, r1] = spec.ra, n = 600;
    const whole = r1 - r0 >= 360;
    for (let k = Math.ceil(r0 / spec.raStep - 1e-9); k * spec.raStep <= (whole ? r0 + 359.999 : r1) + 1e-9; k++) {
      const ra = k * spec.raStep;
      const pts = Array.from({ length: n + 1 }, (_, i) => at(ra, Math.max(-89.9, Math.min(89.9, d0 + ((d1 - d0) * i) / n))));
      const xy = crossing(pts, p => p[1] - (ch - margin));
      if (xy && xy[0] > 20 && xy[0] < cw - 20) out.push({ x: xy[0], y: ch - margin + 8, text: raText(ra, spec.raStep), colour, offset: 0, centred: true, priority: 2800 });
    }
    for (let k = Math.ceil(Math.max(d0, -89.9) / spec.decStep - 1e-9); k * spec.decStep <= Math.min(d1, 89.9) + 1e-9; k++) {
      const dec = k * spec.decStep;
      const pts = Array.from({ length: n + 1 }, (_, i) => at(r0 + ((r1 - r0) * i) / n, dec));
      const xy = crossing(pts, p => p[0] - 4);
      if (xy && xy[1] > 14 && xy[1] < ch - margin - 10) out.push({ x: 4, y: xy[1], text: decText(dec, spec.decStep), colour, offset: 0, priority: 2800 });
    }
    return out;
  }

  /** The Local Group (3D only: on the sky map it is the centre of projection) and the named clusters in the selection. */
  private landmarkCandidates(cw: number, ch: number): (LabelCandidate & { priority: number })[] {
    const s = this.style, out: (LabelCandidate & { priority: number })[] = [];
    const colour = `rgb(${s.landmarkColour.map(x => Math.round(255 * x)).join(", ")})`;
    if (this.mode !== 1) {
      const xy = this.project(this.observer);
      if (xy) out.push({ x: xy[0], y: xy[1], text: "Local Group", colour, offset: 8, bold: true, glyph: "star", priority: 2000 });
    }
    const c = this.named;
    const [lo, hi] = this.web?.meta.bounds ?? [[-Infinity, -Infinity, -Infinity], [Infinity, Infinity, Infinity]];
    for (let i = 0; i < c.count; i++) {
      const cz = czIn(c, i, s.redshiftFrame);
      const pos = positionOf(c, i, this.observer, s.redshiftFrame);
      if (pos.some((v, k) => v < lo[k] || v > hi[k])) continue;          // outside the box
      if (!this.predicate(pos, cz, 6, -1)) continue;                       // selected as an 'abell' row
      const xy = this.project(pos);
      if (!xy || xy[0] < 0 || xy[0] > cw || xy[1] < 0 || xy[1] > ch) continue;
      out.push({ x: xy[0], y: xy[1], text: c.names[i]!, colour, offset: 6, bold: true, glyph: "diamond", priority: 1000 + c.priority[i] });
    }
    return out;
  }

  private bindTextures() {
    const gl = this.gl;
    this.textures.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
  }
}
