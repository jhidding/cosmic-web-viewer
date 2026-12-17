// The outline of the region the selection builder describes, so that one can
// see where a selection lies before applying it (on a large file, before
// streaming it): a wire sphere, the two spheres of a shell, a cone with its
// rings, or the slab as a box. In 3D the lines are world points (space 0); on
// the sky map (space 1) they are directions from the observer, which only the
// cone and a sphere around a point away from the observer have.

import { type Vec3, type Frame, toSG, cross, unit, norm, dot } from "./coords";
import { LineBuilder, type Lines, type RGBA } from "./overlay";
import type { Builder, Frame as ConeFrame } from "./builder";

export const CONE_FRAMES: Record<ConeFrame, Frame> = { ICRS: "equatorial", GALACTIC: "galactic", SUPERGALACTIC: "supergalactic" };

const SEGMENTS = 96;
const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];

/** Two unit vectors perpendicular to `u` and to each other. */
function basis(u: Vec3): [Vec3, Vec3] {
  const e1 = unit(cross(u, Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  return [e1, cross(u, e1)];
}

/** The circle around `c` with radius `r` in the plane spanned by `e1`, `e2`. */
function circle(g: LineBuilder, c: Vec3, e1: Vec3, e2: Vec3, r: number, colour: RGBA, map: (p: Vec3) => Vec3 = p => p) {
  const at = (k: number) => {
    const t = (2 * Math.PI * k) / SEGMENTS;
    return map(add(add(c, e1, r * Math.cos(t)), e2, r * Math.sin(t)));
  };
  for (let k = 0; k < SEGMENTS; k++) g.segment(at(k), at(k + 1), colour);
}

/** A globe: meridians every 45° and parallels at 0 and ±45° about the SGZ axis. */
function sphere(g: LineBuilder, c: Vec3, r: number, colour: RGBA) {
  for (const phi of [0, 45, 90, 135]) {
    const a = (phi * Math.PI) / 180;
    circle(g, c, [Math.cos(a), Math.sin(a), 0], [0, 0, 1], r, colour);
  }
  for (const lat of [-45, 0, 45]) {
    const a = (lat * Math.PI) / 180;
    circle(g, add(c, [0, 0, r * Math.sin(a)]), [1, 0, 0], [0, 1, 0], r * Math.cos(a), colour);
  }
}

/** The edges of the box [lo, hi]. */
function box(g: LineBuilder, lo: Vec3, hi: Vec3, colour: RGBA) {
  const corner = (i: number): Vec3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  for (let i = 0; i < 8; i++)
    for (const bit of [1, 2, 4]) if (!(i & bit)) g.segment(corner(i), corner(i | bit), colour);
}

/** The polygon where the plane n · (X - o) = d cuts the box [lo, hi], or nothing if it misses it. */
function section(g: LineBuilder, n: Vec3, d: number, o: Vec3, lo: Vec3, hi: Vec3, colour: RGBA) {
  const corner = (i: number): Vec3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  const f = (p: Vec3) => dot(n, [p[0] - o[0], p[1] - o[1], p[2] - o[2]]) - d;
  const ps: Vec3[] = [];
  for (let i = 0; i < 8; i++)
    for (const bit of [1, 2, 4]) {
      if (i & bit) continue;
      const a = corner(i), b = corner(i | bit), fa = f(a), fb = f(b);
      if ((fa > 0) === (fb > 0) || fa === fb) continue;
      const t = fa / (fa - fb);
      ps.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
    }
  if (ps.length < 3) return;
  const c = ps.reduce((s, p) => add(s, p, 1 / ps.length), [0, 0, 0] as Vec3);
  const [e1, e2] = basis(n);
  const angle = (p: Vec3) => { const r: Vec3 = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]; return Math.atan2(dot(r, e2), dot(r, e1)); };
  ps.sort((p, q) => angle(p) - angle(q));
  g.polyline([...ps, ps[0]], colour);
}

/** A small three-axis cross at p. */
function marker(g: LineBuilder, p: Vec3, r: number, colour: RGBA) {
  for (const k of [0, 1, 2]) {
    const d: Vec3 = [0, 0, 0];
    d[k] = r;
    g.segment(add(p, d, -1), add(p, d), colour);
  }
}

/**
 * The outline of the builder's region, with the observer at `observer` in a
 * box [lo, hi]: [3D lines, sky lines]. Null for "everything".
 */
export function regionLines(b: Builder, observer: Vec3, lo: Vec3, hi: Vec3, colour: Vec3): [Lines, Lines] | null {
  const world = new LineBuilder(), sky = new LineBuilder();
  const strong: RGBA = [...colour, 0.85], faint: RGBA = [...colour, 0.45];
  const direction = (p: Vec3): Vec3 => unit([p[0] - observer[0], p[1] - observer[1], p[2] - observer[2]]);
  /** The circle at angle `a` (radians) around the direction `u`, on the sky. */
  const skyCircle = (u: Vec3, a: number) => {
    const [e1, e2] = basis(u);
    circle(sky, [0, 0, 0], e1, e2, 1, strong, p => add(add([0, 0, 0], u, Math.cos(a)), p, Math.sin(a)));
  };
  // the farthest corner of the box: how far an open cone or a shell can reach
  let far = 0;
  for (let i = 0; i < 8; i++)
    far = Math.max(far, norm([(i & 1 ? hi[0] : lo[0]) - observer[0], (i & 2 ? hi[1] : lo[1]) - observer[1], (i & 4 ? hi[2] : lo[2]) - observer[2]]));

  switch (b.shape) {
    case "all": return null;
    case "sphere": {
      const c = add(observer, b.sphere.at), r = Math.abs(b.sphere.radius), d = norm(b.sphere.at);
      sphere(world, c, r, strong);
      if (d > r) skyCircle(direction(c), Math.asin(r / d));
      break;
    }
    case "shell": {
      const [r1, r2] = [b.shell.min, b.shell.max].map(Math.abs).sort((x, y) => x - y);
      if (r1 > 0) sphere(world, observer, r1, faint);
      sphere(world, observer, r2, strong);
      break;
    }
    case "cone": {
      const c = b.cone, u = toSG(CONE_FRAMES[c.frame], c.lon, c.lat);
      const a = (Math.min(180, Math.abs(c.radius)) * Math.PI) / 180;
      const d1 = c.min ?? 0, d2 = c.max ?? far;
      const [e1, e2] = basis(u);
      const ring = (d: number) => circle(world, add(observer, u, d * Math.cos(a)), e1, e2, d * Math.sin(a), strong);
      if (d1 > 0) ring(d1);
      ring(d2);
      for (let k = 0; k < 8; k++) {
        const t = (k * Math.PI) / 4;
        const v = add(add([0, 0, 0], u, Math.cos(a)), add(add([0, 0, 0], e1, Math.sin(a) * Math.cos(t)), e2, Math.sin(a) * Math.sin(t)));
        world.segment(add(observer, v, d1), add(observer, v, d2), c.max === null ? faint : strong);
      }
      skyCircle(u, a);
      break;
    }
    case "slab": {
      const k = ["sgx", "sgy", "sgz"].indexOf(b.slab.axis), h = Math.abs(b.slab.half);
      const blo: Vec3 = [...lo], bhi: Vec3 = [...hi];
      blo[k] = Math.max(lo[k], observer[k] + b.slab.centre - h);
      bhi[k] = Math.min(hi[k], observer[k] + b.slab.centre + h);
      if (b.slab.mode !== "axis") {
        // a slab in any direction: where its two faces, and fainter its middle, cut the box; and the points it was given
        const { normal: n, offset: d } = b.slab.plane;
        section(world, n, d - h, observer, lo, hi, strong);
        section(world, n, d + h, observer, lo, hi, strong);
        section(world, n, d, observer, lo, hi, faint);
        const size = 0.015 * norm([hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]);
        for (const a of b.slab.anchors) marker(world, add(observer, a), size, strong);
      } else if (blo[k] <= bhi[k]) box(world, blo, bhi, strong);
      break;
    }
  }
  return [world.lines(0), sky.lines(1)];
}
