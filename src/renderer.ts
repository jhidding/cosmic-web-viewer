// Draws a Web: walls and filaments into the OIT targets, composited over the
// background, then overlays and node markers on top.

import { TEX_WIDTH, type Web } from "./build";
import { Program, OitTarget, dataTexture } from "./gl";
import { shaders } from "./shaders";
import { compileQuery } from "./query";
import { SG_TO, mat3Uniform, type Vec3 } from "./coords";
import { Orbit, Sky } from "./camera";
import { skyGrid, mapOutline, boxLines, type Lines } from "./overlay";

export interface Style {
  wallPalette: 0 | 1 | 2 | 3;      // red–yellow, distance, classic, thesis (print)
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
}

const INTS = ["uMode", "uWallPalette", "uSpace", "uPoints", "uTris", "uFaces", "uFilaments", "uNodes", "uAccum", "uReveal", "uOpaque"];

export class Renderer {
  gl: WebGL2RenderingContext;
  mode: 0 | 1 = 0;
  orbit = new Orbit();
  sky = new Sky();
  observer: Vec3 = [0, 0, 0];
  web: Web | null = null;
  query = "";
  /** Fired after every frame with the time it took to submit (ms). */
  onFrame: (ms: number) => void = () => {};

  private wall!: Program;
  private filament!: Program;
  private node!: Program;
  private overlay: Program;
  private composite: Program;
  private oit: OitTarget;
  private textures: WebGLTexture[] = [];
  private overlays: { lines: Lines; vao: WebGLVertexArrayObject; buffer: WebGLBuffer }[] = [];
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
    this.setOverlays([skyGrid(), mapOutline()]);
  }

  /** Compile a new selection; throws QueryError or ShaderError and keeps the old one. */
  setQuery(query: string) {
    const q = compileQuery(query).glsl;
    const progs = [new Program(this.gl, shaders.wall(q)), new Program(this.gl, shaders.filament(q)), new Program(this.gl, shaders.node(q))];
    this.wall?.dispose(); this.filament?.dispose(); this.node?.dispose();
    [this.wall, this.filament, this.node] = progs;
    this.query = query;
    this.requestRender();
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
    this.setOverlays([skyGrid(), mapOutline(), boxLines(web.meta.bounds[0] as Vec3, web.meta.bounds[1] as Vec3, this.observer)]);
    this.requestRender();
  }

  setObserver(o: Vec3) {
    this.observer = o;
    if (this.web) this.setOverlays([skyGrid(), mapOutline(), boxLines(this.web.meta.bounds[0] as Vec3, this.web.meta.bounds[1] as Vec3, o)]);
    this.requestRender();
  }

  private setOverlays(list: Lines[]) {
    const gl = this.gl;
    this.overlays.forEach(o => { gl.deleteVertexArray(o.vao); gl.deleteBuffer(o.buffer); });
    this.overlays = list.map(lines => {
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
    });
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
    return this.orbit.distance + 0.5 * diag;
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
    const t0 = performance.now();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.oit.resize(w, h);

    const extent = this.web ? Math.hypot(...this.web.meta.bounds[1].map((v, k) => v - this.web!.meta.bounds[0][k])) : 1;
    const dq = this.dq;
    const common = {
      uMode: this.mode,
      uViewProj: this.orbit.viewProj(w / h, extent),
      uFocal: 1 / Math.tan(this.orbit.fov / 2),
      uCamPos: this.orbit.eye(),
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
    };
    const sides = this.mode === 1 ? [-1, 1] : [-1];

    gl.viewport(0, 0, w, h);
    gl.disable(gl.CULL_FACE);

    // ---- opaque pass: background and clusters, writing depth
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.oit.opaqueFbo);
    gl.clearColor(s.background[0], s.background[1], s.background[2], 1);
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
        uNodeWorld: this.mode === 0 ? s.nodeWorld : 0, uMaxPointSize: this.maxPointSize,
      }, INTS);
      gl.drawArrays(gl.POINTS, 0, this.web.nodes.count);
    };
    if (!s.nodesOnTop) drawNodes();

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
          uWallPalette: s.wallPalette, uDensityRange: s.densityRange, uDistanceRange: s.distanceRange,
          uWallOpacity: s.wallOpacity,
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

    // ---- composite the transparent layer over the opaque one
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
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
    for (const o of this.overlays) {
      const sky = o.lines.space !== 0;
      if (sky !== (this.mode === 1) || (o.lines.space === 1 && !s.showGrid)) continue;
      this.overlay.set({ uSpace: o.lines.space }, INTS);
      gl.bindVertexArray(o.vao);
      for (const side of o.lines.space === 1 ? sides : [-1]) {
        this.overlay.set({ uSide: side });
        gl.drawArrays(gl.LINES, 0, o.lines.count);
      }
    }
    if (s.nodesOnTop) drawNodes();
    gl.bindVertexArray(null);
    this.onFrame(performance.now() - t0);
  }

  private bindTextures() {
    const gl = this.gl;
    this.textures.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
  }
}
