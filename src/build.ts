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

import type { PolyData, NumericArray } from "./vtp";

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
    bounds: [number[], number[]];
    walls: number;
    hasVelocity: boolean;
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
    let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
    for (let j = 0; j < k; j++) {
      const a = 3 * pc[start + j], b = 3 * pc[start + ((j + 1) % k)];
      nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
      ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
      nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
      cx += P[a]; cy += P[a + 1]; cz += P[a + 2];
    }
    const len = Math.hypot(nx, ny, nz) || 1;
    const o = 8 * f;
    faces.data.set([nx / len, ny / len, nz / len, m(polyBase + f), cx / k, cy / k, cz / k, t(polyBase + f, WALL)], o);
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
      bounds: [lo, hi],
      walls: nPolys,
      hasVelocity: !!velocity,
      measureRanges: {
        node: range(every(nodes, 3)),
        filament: range(every(filaments, 3)),
        wall: range(every(faces, 3)),
      },
    },
  };
}
