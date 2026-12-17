// Turn parsed PolyData into the texture-ready tables the renderer draws from.
//
// The renderer is attribute-less: every vertex shader finds its data through
// gl_VertexID in a few RGBA textures, laid out TEX_WIDTH texels wide.
//
//   points     RGBA32F  1 texel/point     x, y, z, 0
//   triangles  RGBA32UI 1 texel/triangle  point a, b, c, face
//   faces      RGBA32F  2 texels/face     (nx, ny, nz, measure), (cx, cy, cz, type)
//   filaments  RGBA32F  2 texels/segment  (ax, ay, az, measure), (bx, by, bz, type)
//   nodes      RGBA32F  2 texels/node     (x, y, z, measure), (vx, vy, vz, type)
//
// Walls are convex (faces of a power diagram), so a fan triangulates them.

import type { PolyData, NumericArray, VtpSource } from "./vtp";

export const TEX_WIDTH = 4096;

/** The structure types of StructureFormation.jl's `StructureType` enum. */
export const TYPES = ["void", "kurtoparabolic", "wall", "filament", "cluster", "galaxy", "abell"] as const;
const WALL = 2, FILAMENT = 3, CLUSTER = 4;

export interface Table<T extends Float32Array | Uint32Array> {
  data: T;              // padded to a whole number of TEX_WIDTH rows
  count: number;        // number of items
  texelsPerItem: number;
  height: number;       // rows of the texture
}

export interface Web {
  points: Table<Float32Array>;
  triangles: Table<Uint32Array>;
  faces: Table<Float32Array>;
  filaments: Table<Float32Array>;
  nodes: Table<Float32Array>;
  meta: {
    L: number | null;
    N: number | null;
    time: number | null;
    threshold: number | null;
    /** The DOI of the data set, from a `doi` string in the field data */
    doi: string | null;
    bounds: [number[], number[]];
    walls: number;
    hasVelocity: boolean;
    /** Only part of the file is loaded: all nodes, and the walls and filaments of a selection. */
    partial: boolean;
    /** Cells in the file: nodes, filament polylines, walls. */
    total: { nodes: number; filaments: number; walls: number };
    measureRanges: { node: [number, number]; filament: [number, number]; wall: [number, number] };
  };
}

function table<T extends Float32Array | Uint32Array>(
  make: (n: number) => T, count: number, texelsPerItem: number,
): Table<T> {
  const texels = Math.max(1, count * texelsPerItem);
  const height = Math.ceil(texels / TEX_WIDTH);
  return { data: make(height * TEX_WIDTH * 4), count, texelsPerItem, height };
}

/** Write a face record, (nx, ny, nz, measure), (cx, cy, cz, type), from its Newell normal and centroid. */
function writeFace(P: ArrayLike<number>, conn: ArrayLike<number>, start: number, end: number,
  measure: number, type: number, out: Float32Array, o: number) {
  const k = end - start;
  let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
  for (let j = 0; j < k; j++) {
    const a = 3 * conn[start + j], b = 3 * conn[start + ((j + 1) % k)];
    nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
    ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
    nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
    cx += P[a]; cy += P[a + 1]; cz += P[a + 2];
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  out[o] = nx / len; out[o + 1] = ny / len; out[o + 2] = nz / len; out[o + 3] = measure;
  out[o + 4] = cx / k; out[o + 5] = cy / k; out[o + 6] = cz / k; out[o + 7] = type;
}

function range(values: Iterable<number>): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  return lo <= hi ? [lo, hi] : [0, 0];
}

export function buildWeb(pd: PolyData, progress: (msg: string) => void = () => {}): Web {
  const P = pd.points;
  const npoints = P.length / 3;

  const nVerts = pd.verts.offsets.length;
  const nLines = pd.lines.offsets.length;
  const nPolys = pd.polys.offsets.length;
  const lineBase = nVerts, polyBase = nVerts + nLines + pd.strips;

  const measure: NumericArray | undefined = pd.cellData.measure?.data;
  const type: NumericArray | undefined = pd.cellData.type?.data;
  const velocity = pd.cellData.velocity;
  const m = (cell: number) => (measure ? measure[cell] : 1);
  const t = (cell: number, fallback: number) => (type ? type[cell] : fallback);

  progress("points");
  const points = table(n => new Float32Array(n), npoints, 1);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < npoints; i++) {
    for (let k = 0; k < 3; k++) {
      const v = P[3 * i + k];
      points.data[4 * i + k] = v;
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  }

  // walls: fan triangulation, with Newell normals and centroids per face
  progress("walls");
  const { connectivity: pc, offsets: po } = pd.polys;
  let ntri = 0;
  for (let f = 0, start = 0; f < nPolys; start = po[f], f++) ntri += Math.max(0, po[f] - start - 2);
  const triangles = table(n => new Uint32Array(n), ntri, 1);
  const faces = table(n => new Float32Array(n), nPolys, 2);
  for (let f = 0, start = 0, tri = 0; f < nPolys; start = po[f], f++) {
    const end = po[f], k = end - start;
    writeFace(P, pc, start, end, m(polyBase + f), t(polyBase + f, WALL), faces.data, 8 * f);
    for (let j = 1; j + 1 < k; j++, tri++) {
      triangles.data.set([pc[start], pc[start + j], pc[start + j + 1], f], 4 * tri);
    }
  }

  // filaments: polylines split into segments
  progress("filaments");
  const { connectivity: lc, offsets: lo_ } = pd.lines;
  let nseg = 0;
  for (let l = 0, start = 0; l < nLines; start = lo_[l], l++) nseg += Math.max(0, lo_[l] - start - 1);
  const filaments = table(n => new Float32Array(n), nseg, 2);
  for (let l = 0, start = 0, s = 0; l < nLines; start = lo_[l], l++) {
    for (let j = start; j + 1 < lo_[l]; j++, s++) {
      const a = 3 * lc[j], b = 3 * lc[j + 1];
      filaments.data.set([P[a], P[a + 1], P[a + 2], m(lineBase + l), P[b], P[b + 1], P[b + 2], t(lineBase + l, FILAMENT)], 8 * s);
    }
  }

  // nodes: every point of every vertex cell
  progress("nodes");
  const { connectivity: vc, offsets: vo } = pd.verts;
  const nnodes = vc.length;
  const nodes = table(n => new Float32Array(n), nnodes, 2);
  for (let c = 0, start = 0, i = 0; c < nVerts; start = vo[c], c++) {
    for (let j = start; j < vo[c]; j++, i++) {
      const a = 3 * vc[j];
      const v = velocity ? [0, 1, 2].map(k => velocity.data[3 * c + k]) : [NaN, NaN, NaN];
      nodes.data.set([P[a], P[a + 1], P[a + 2], m(c), v[0], v[1], v[2], t(c, CLUSTER)], 8 * i);
    }
  }

  const field = (name: string) => (pd.fieldData[name]?.length ? pd.fieldData[name][0] : null);
  const every = (tab: Table<Float32Array>, k: number) => {
    const out: number[] = [];
    for (let i = 0; i < tab.count; i++) out.push(tab.data[8 * i + k]);
    return out;
  };
  return {
    points, triangles, faces, filaments, nodes,
    meta: {
      L: field("L"), N: field("N"), time: field("time"), threshold: field("threshold"),
      doi: pd.fieldStrings.doi?.[0]?.trim() || null,
      bounds: [lo, hi],
      walls: nPolys,
      hasVelocity: !!velocity,
      partial: false,
      total: { nodes: nnodes, filaments: nLines, walls: nPolys },
      measureRanges: {
        node: range(every(nodes, 3)),
        filament: range(every(filaments, 3)),
        wall: range(every(faces, 3)),
      },
    },
  };
}

// ------------------------------------------------------------------ selections of a large file

/** A typed array that grows by doubling. */
class Grow<T extends Float32Array | Uint32Array> {
  data: T;
  length = 0;
  constructor(private make: (n: number) => T) { this.data = make(1 << 16); }
  reserve(n: number) {
    if (this.length + n <= this.data.length) return;
    let cap = this.data.length;
    while (cap < this.length + n) cap *= 2;
    const d = this.make(cap);
    d.set(this.data.subarray(0, this.length));
    this.data = d;
  }
  table(texelsPerItem: number): Table<T> {
    const t = table(this.make, this.length / (4 * texelsPerItem), texelsPerItem);
    t.data.set(this.data.subarray(0, this.length));
    return t;
  }
}

export interface Selection {
  points: Table<Float32Array>;
  triangles: Table<Uint32Array>;
  faces: Table<Float32Array>;
  filaments: Table<Float32Array>;
  walls: number;
  measureRanges: { filament: [number, number]; wall: [number, number] };
}

export interface Limits {
  maxRows: number;       // MAX_TEXTURE_SIZE of the GPU
  maxBytes: number;      // budget for all tables together
}

export class SelectionTooLarge extends Error {}

/** A cell predicate on a position, as compiled by compileQueryJs. */
type CellPredicate = (pos: ArrayLike<number>, measure: number, type: number, dim: number) => boolean;

const CHUNK = 1 << 20;   // cells read at a time

/**
 * Stream the walls and filaments of a file and keep those the predicate
 * selects: a wall when any of its vertices passes, a filament segment when
 * either end does. The shaders then cut them exactly; cells that cross the
 * boundary of the selection without a vertex inside it are missed, which only
 * matters for selections not much larger than a lattice cell.
 *
 * `P` holds all points of the file; `scratch` has one entry per point.
 */
export async function buildSelection(
  src: VtpSource, P: Float32Array, scratch: { map: Uint32Array; seen: Uint8Array },
  query: { keep: CellPredicate; positional: boolean }, limits: Limits,
  progress: (fraction: number) => void = () => {},
): Promise<Selection> {
  const n = src.sizes;
  const lineBase = n.verts, polyBase = n.verts + n.lines + n.strips;
  const measureTag = src.find("CellData", "measure"), typeTag = src.find("CellData", "type");
  const { map, seen } = scratch;
  const { keep, positional } = query;
  const pos = new Float64Array(3);
  // whether point g passes; a positional query is evaluated once per point (seen: 0 unknown, 1 out, 2 in)
  const test = (g: number, measure: number, type: number, dim: number): boolean => {
    if (positional && seen[g]) return seen[g] === 2;
    const a = 3 * g;
    pos[0] = P[a]; pos[1] = P[a + 1]; pos[2] = P[a + 2];
    const r = keep(pos, measure, type, dim);
    if (positional) seen[g] = r ? 2 : 1;
    return r;
  };

  const points = new Grow(k => new Float32Array(k));
  const triangles = new Grow(k => new Uint32Array(k));
  const faces = new Grow(k => new Float32Array(k));
  const filaments = new Grow(k => new Float32Array(k));
  map.fill(0);   // point index + 1 in the selection, 0 if not in it
  if (positional) seen.fill(0);
  let walls = 0;

  const maxTexels = limits.maxRows * TEX_WIDTH;
  const work = n.lines + n.polys;
  const check = (done: number) => {
    const texels = { points: points.length / 4, triangles: triangles.length / 4, faces: faces.length / 4, filaments: filaments.length / 4 };
    const bytes = 16 * (texels.points + texels.triangles + texels.faces + texels.filaments);
    const worst = Object.entries(texels).reduce((a, b) => (b[1] > a[1] ? b : a));
    if (worst[1] > maxTexels || bytes > limits.maxBytes) {
      const pct = Math.max(1, Math.round((100 * done) / work));
      throw new SelectionTooLarge(
        `the selection is too large to draw: after ${pct}% of the file it holds ${walls.toLocaleString("en")} walls and `
        + `${(filaments.length / 8).toLocaleString("en")} filament segments (${(bytes / 1e9).toFixed(2)} GB`
        + (worst[1] > maxTexels ? `, and the ${worst[0]} exceed the GPU's ${limits.maxRows}-row textures` : "")
        + `). Narrow the query, e.g. with a distance or a cone.`);
    }
  };

  async function chunks(section: "Lines" | "Polys", count: number, base: number, done0: number,
    each: (conn: Uint32Array, start: number, end: number, measure: number, type: number) => void) {
    const offTag = src.find(section, "offsets"), conTag = src.find(section, "connectivity");
    let prev = 0;
    for (let c0 = 0; c0 < count; c0 += CHUNK) {
      const c1 = Math.min(count, c0 + CHUNK);
      const off = await src.readUint32(offTag, c0, c1);
      const conn = await src.readUint32(conTag, prev, off[off.length - 1]);
      const meas = measureTag ? await src.read(measureTag, base + c0, base + c1) : null;
      const typ = typeTag ? await src.read(typeTag, base + c0, base + c1) : null;
      for (let i = 0, s = 0; i < c1 - c0; i++) {
        const e = off[i] - prev;
        each(conn, s, e, meas ? meas[i] : 1, typ ? typ[i] : NaN);
        s = e;
      }
      prev = off[off.length - 1];
      check(done0 + c1);
      progress((done0 + c1) / work);
    }
  }

  // filaments: every segment with an end in the selection
  await chunks("Lines", n.lines, lineBase, 0, (conn, s, e, measure, type) => {
    if (Number.isNaN(type)) type = FILAMENT;
    let a = 3 * conn[s], inA = test(conn[s], measure, type, 1);
    for (let j = s + 1; j < e; j++) {
      const b = 3 * conn[j], inB = test(conn[j], measure, type, 1);
      if (inA || inB) {
        filaments.reserve(8);
        filaments.data.set([P[a], P[a + 1], P[a + 2], measure, P[b], P[b + 1], P[b + 2], type], filaments.length);
        filaments.length += 8;
      }
      a = b; inA = inB;
    }
  });

  // walls: every wall with a vertex in the selection, its points renumbered
  await chunks("Polys", n.polys, polyBase, n.lines, (conn, s, e, measure, type) => {
    if (Number.isNaN(type)) type = WALL;
    if (e - s < 3) return;
    let inside = false;
    for (let j = s; j < e && !inside; j++) inside = test(conn[j], measure, type, 2);
    if (!inside) return;
    const face = faces.length / 8;
    faces.reserve(8);
    writeFace(P, conn, s, e, measure, type, faces.data, faces.length);
    faces.length += 8;
    walls++;
    const local = (j: number) => {
      const g = conn[j];
      if (map[g] === 0) {
        points.reserve(4);
        points.data.set([P[3 * g], P[3 * g + 1], P[3 * g + 2], 0], points.length);
        points.length += 4;
        map[g] = points.length / 4;
      }
      return map[g] - 1;
    };
    const first = local(s);
    let prev = local(s + 1);
    triangles.reserve(4 * (e - s - 2));
    for (let j = s + 2; j < e; j++) {
      const next = local(j);
      triangles.data.set([first, prev, next, face], triangles.length);
      triangles.length += 4;
      prev = next;
    }
  });

  const measures = (g: Grow<Float32Array>) => {
    let lo = Infinity, hi = -Infinity;
    for (let o = 3; o < g.length; o += 8) { const v = g.data[o]; if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
    return (lo <= hi ? [lo, hi] : [0, 0]) as [number, number];
  };
  return {
    points: points.table(1), triangles: triangles.table(1), faces: faces.table(2), filaments: filaments.table(2),
    walls,
    measureRanges: { filament: measures(filaments), wall: measures(faces) },
  };
}
