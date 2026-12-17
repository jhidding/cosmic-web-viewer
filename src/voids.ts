// The named voids of the atlas in Hidding (2018, appendix A), labelled after
// Fairall (1998): ellipsoids in supergalactic coordinates relative to the Local
// Group, read by eye from the labels of the atlas slices (see the description
// in public/catalogues/voids.json, a copy of StructureFormation.jl's
// data/void_atlas.json).
//
// Unlike the other catalogues they are in real space, fixed in the box: they
// stay put when the observer moves. Each is drawn as its three principal
// ellipses, in 3D and on the sky map.

import type { Vec3 } from "./coords";
import type { Lines } from "./overlay";

export interface Void { name: string; centre: Vec3; axes: [Vec3, Vec3, Vec3] }
export interface VoidCatalogue { description: string; voids: Void[] }

export async function loadVoids(): Promise<VoidCatalogue> {
  const url = new URL("catalogues/voids.json", document.baseURI);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`could not load ${url}: HTTP ${r.status}`);
  const j = await r.json() as VoidCatalogue;
  return { description: j.description, voids: j.voids.map(v => ({ name: v.name, centre: v.centre, axes: v.axes })) };
}

/**
 * The density minima of the Cosmicflows-3 reconstruction that Tully et al.
 * (2019) list in and around the Local Void, as points with names (a copy of
 * StructureFormation.jl's data/tully2019_void_minima.json). Their origin is the
 * Milky Way; we put it at the Local Group, which makes no difference here.
 */
export interface VoidMinimum { name: string; void: string; delta: number; centre: Vec3 }
export interface MinimaCatalogue { description: string; minima: VoidMinimum[] }

export async function loadMinima(): Promise<MinimaCatalogue> {
  const url = new URL("catalogues/tully2019_minima.json", document.baseURI);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`could not load ${url}: HTTP ${r.status}`);
  return await r.json() as MinimaCatalogue;
}

/** The position of a void's centre in the box, with the Local Group at `lg`. */
export const voidPosition = (v: { centre: Vec3 }, lg: Vec3): Vec3 => [lg[0] + v.centre[0], lg[1] + v.centre[1], lg[2] + v.centre[2]];

const SEGMENTS = 72;

/**
 * The principal ellipses of the voids: world points for 3D (space 0), or
 * directions from the observer for the sky map (space 1).
 */
export function voidLines(voids: Void[], lg: Vec3, observer: Vec3, colour: Vec3, space: 0 | 1): Lines {
  const values: number[] = [];
  const rgba = [...colour, 0.7];
  const point = (p: Vec3): Vec3 => {
    if (space === 0) return p;
    const d: Vec3 = [p[0] - observer[0], p[1] - observer[1], p[2] - observer[2]];
    const n = Math.hypot(...d) || 1;
    return [d[0] / n, d[1] / n, d[2] / n];
  };
  for (const v of voids) {
    const c = voidPosition(v, lg);
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
      const A = v.axes[a], B = v.axes[b];
      const at = (k: number) => {
        const t = (2 * Math.PI * k) / SEGMENTS, ca = Math.cos(t), sb = Math.sin(t);
        return point([c[0] + ca * A[0] + sb * B[0], c[1] + ca * A[1] + sb * B[1], c[2] + ca * A[2] + sb * B[2]]);
      };
      for (let k = 0; k < SEGMENTS; k++) {
        const p = at(k), q = at(k + 1);
        values.push(...p, ...q, ...rgba, ...q, ...p, ...rgba);
      }
    }
  }
  return { space, data: new Float32Array(values), count: values.length / 10 };
}
