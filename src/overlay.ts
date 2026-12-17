// Line overlays: the sky grid, zone of avoidance and map outline; the box in 3D.
// Each vertex carries its segment's other end, so the shader can tell when a
// segment crosses the back seam of the map.

import { type Vec3, toSG } from "./coords";

export interface Lines { space: 0 | 1 | 2; data: Float32Array; count: number }

export type RGBA = [number, number, number, number];

/** Collects line segments, each vertex with its segment's other end and a colour. */
export class LineBuilder {
  values: number[] = [];
  segment(a: Vec3, b: Vec3, c: RGBA) {
    this.values.push(...a, ...b, ...c, ...b, ...a, ...c);
  }
  polyline(ps: Vec3[], c: RGBA) {
    for (let i = 0; i + 1 < ps.length; i++) this.segment(ps[i], ps[i + 1], c);
  }
  lines(space: 0 | 1 | 2): Lines {
    return { space, data: new Float32Array(this.values), count: this.values.length / 10 };
  }
}

const steps = (a: number, b: number, d: number) => {
  const out: number[] = [];
  for (let x = a; x <= b + 1e-9; x += d) out.push(x);
  return out;
};

/** Black lines on a light background, white ones on a dark one. */
const ink = (light: boolean, alpha: number): RGBA => (light ? [0, 0, 0, alpha] : [1, 1, 1, alpha]);

/** The RA/Dec grid every 30°/30°, the galactic plane and the zone of avoidance. */
export function skyGrid(light = false): Lines {
  const g = new LineBuilder();
  const grid = ink(light, 0.3);
  const zoa: [number, number, number] = light ? [0.85, 0.4, 0] : [1, 0.6, 0.2];
  for (const ra of steps(0, 330, 30)) g.polyline(steps(-89, 89, 0.5).map(d => toSG("equatorial", ra, d)), grid);
  for (const dec of [-60, -30, 0, 30, 60])
    g.polyline(steps(0, 360, 0.5).map(a => toSG("equatorial", a, dec)), dec === 0 ? ink(light, 0.5) : grid);
  // the zone of avoidance, |b| < 5° (8° near the galactic centre), as in the thesis maps
  const zoaWidth = (l: number) => (l >= 30 && l <= 330 ? 5 : 8);
  for (const s of [-1, 1]) {
    const edge: Vec3[] = [];
    for (const l of steps(0, 360, 0.5)) {
      if (l === 330) edge.push(toSG("galactic", l, 5 * s));
      edge.push(toSG("galactic", l, s * zoaWidth(l)));
      if (l === 30) edge.push(toSG("galactic", l, 5 * s));
    }
    g.polyline(edge, [...zoa, 0.8]);
  }
  g.polyline(steps(0, 360, 1).map(l => toSG("galactic", l, 0)), [...zoa, 0.4]);
  return g.lines(1);
}

/** The outline of the Hammer map. */
export function mapOutline(light = false): Lines {
  const g = new LineBuilder();
  const ps = steps(0, 360, 1).map(t => {
    const a = (t * Math.PI) / 180;
    return [2 * Math.SQRT2 * Math.cos(a), Math.SQRT2 * Math.sin(a), 0] as Vec3;
  });
  g.polyline(ps, ink(light, 0.6));
  return g.lines(2);
}

/** The edges of the box [lo, hi], and axes at the observer. */
export function boxLines(lo: Vec3, hi: Vec3, observer: Vec3, light = false): Lines {
  const g = new LineBuilder();
  const c = ink(light, light ? 0.35 : 0.25);
  const corner = (i: number): Vec3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  for (let i = 0; i < 8; i++)
    for (const bit of [1, 2, 4]) if (!(i & bit)) g.segment(corner(i), corner(i | bit), c);
  const r = 0.04 * Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const axes: [Vec3, RGBA][] = light
    ? [[[1, 0, 0], [0.8, 0.1, 0.1, 0.9]], [[0, 1, 0], [0.1, 0.55, 0.1, 0.9]], [[0, 0, 1], [0.1, 0.3, 0.9, 0.9]]]
    : [[[1, 0, 0], [1, 0.3, 0.3, 0.9]], [[0, 1, 0], [0.3, 1, 0.3, 0.9]], [[0, 0, 1], [0.4, 0.6, 1, 0.9]]];
  for (const [d, col] of axes)
    g.segment(observer, [observer[0] + r * d[0], observer[1] + r * d[1], observer[2] + r * d[2]], col);
  return g.lines(0);
}
