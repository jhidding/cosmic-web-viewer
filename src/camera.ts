// The views: an orbiting perspective camera; a Hammer sky map seen from the
// observer, centred on a direction with the frame's north up (like `sky_view`
// in StructureFormation.jl); and an orthographic map of a slab, face-on.

import { type Vec3, type Frame, type Mat3, cross, unit, dot, toSG, fromSG, transpose, apply } from "./coords";

export type Mat4 = Float32Array;

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      out[4 * c + r] = a[r] * b[4 * c] + a[4 + r] * b[4 * c + 1] + a[8 + r] * b[4 * c + 2] + a[12 + r] * b[4 * c + 3];
  return out;
}

function perspective(fovy: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

function lookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
  const z = unit([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = unit(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

export class Orbit {
  target: Vec3 = [0, 0, 0];
  distance = 100;
  yaw = -Math.PI / 4;       // around SGZ
  pitch = Math.PI / 6;
  fov = (45 * Math.PI) / 180;

  eye(): Vec3 {
    const c = Math.cos(this.pitch);
    return [
      this.target[0] + this.distance * c * Math.cos(this.yaw),
      this.target[1] + this.distance * c * Math.sin(this.yaw),
      this.target[2] + this.distance * Math.sin(this.pitch),
    ];
  }

  viewProj(aspect: number, extent: number): Mat4 {
    const near = Math.max(1e-3, this.distance * 1e-3);
    const far = this.distance + 2 * extent;
    return multiply(perspective(this.fov, aspect, near, far), lookAt(this.eye(), this.target, [0, 0, 1]));
  }

  rotate(dx: number, dy: number) {
    this.yaw -= dx * 0.005;
    this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch + dy * 0.005));
  }

  /** Move the target in the view plane by a drag of (dx, dy) pixels on a canvas `h` pixels high. */
  pan(dx: number, dy: number, h: number) {
    const s = (2 * this.distance * Math.tan(this.fov / 2)) / h;
    const e = this.eye();
    const f = unit([this.target[0] - e[0], this.target[1] - e[1], this.target[2] - e[2]]);
    const r = unit(cross(f, [0, 0, 1]));
    const u = cross(r, f);
    for (let k = 0; k < 3; k++) this.target[k] += s * (-dx * r[k] + dy * u[k]);
  }

  zoom(factor: number) { this.distance *= factor; }
}

export class Sky {
  frame: Frame = "equatorial";
  lon = 0;
  lat = 0;
  zoom = 1;                  // relative to the whole map fitting the canvas
  roll = 0;                  // degrees the map is turned anticlockwise about its centre; 0 has the frame's north up

  /** Rows right, up, forward, as in Scam's Camera(observer, observer + centre, north), turned by `roll`. */
  basis(): Mat3 {
    const forward = toSG(this.frame, this.lon, this.lat);
    const north = toSG(this.frame, 0, 90);
    const r = unit(cross(forward, north)), u = cross(r, forward);
    const a = (this.roll * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    return [[0, 1, 2].map(k => c * r[k] - s * u[k]) as Vec3, [0, 1, 2].map(k => s * r[k] + c * u[k]) as Vec3, forward];
  }

  /** Set the roll so that the map's up is `up` again (after a change of frame or centre), as near as it can be. */
  keepUp(up: Vec3) {
    this.roll = 0;
    const [r, u] = this.basis();
    this.roll = (Math.atan2(dot(up, r), dot(up, u)) * 180) / Math.PI;
  }

  /** The zoom factor for the uniform: map units to clip space. */
  scale(width: number, height: number): number {
    const aspect = width / height;
    return this.zoom * Math.min(aspect / (2 * Math.SQRT2 * 1.03), 1 / (Math.SQRT2 * 1.03));
  }

  /** Drag the map by (dx, dy) pixels: the content follows the pointer. */
  drag(dx: number, dy: number, width: number, height: number) {
    // the drag in the unturned map, where the frame's north is up
    const a = (this.roll * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    [dx, dy] = [c * dx - s * dy, c * dy + s * dx];
    const degPerPx = (2 / (height * this.scale(width, height))) * (180 / Math.PI);
    this.lon = (((this.lon + (dx * degPerPx) / Math.max(0.05, Math.cos((this.lat * Math.PI) / 180))) % 360) + 360) % 360;
    this.lat = Math.max(-89.9, Math.min(89.9, this.lat + dy * degPerPx));
  }

  /** The supergalactic direction at canvas pixel (px, py), or null outside the map. */
  direction(px: number, py: number, width: number, height: number): Vec3 | null {
    const s = this.scale(width, height);
    const x = ((2 * px) / width - 1) * (width / height) / s;
    const y = (1 - (2 * py) / height) / s;
    const q = 1 - (x / 4) ** 2 - (y / 2) ** 2;
    if ((x / (2 * Math.SQRT2)) ** 2 + (y / Math.SQRT2) ** 2 > 1) return null;
    const z = Math.sqrt(q);
    const lambda = 2 * Math.atan2(z * x, 2 * (2 * z * z - 1));
    const phi = Math.asin(Math.max(-1, Math.min(1, z * y)));
    const local: Vec3 = [Math.cos(phi) * Math.sin(lambda), Math.sin(phi), Math.cos(phi) * Math.cos(lambda)];
    return apply(transpose(this.basis()), local);
  }

  centreIn(frame: Frame): [number, number] { return fromSG(frame, toSG(this.frame, this.lon, this.lat)); }
}

function orthographic(width: number, height: number, near: number, far: number): Mat4 {
  const nf = 1 / (near - far);
  return new Float32Array([2 / width, 0, 0, 0, 0, 2 / height, 0, 0, 0, 0, 2 * nf, 0, 0, 0, (far + near) * nf, 1]);
}

/**
 * The slab map: an orthographic view along the normal of a slab, as a map of
 * the plane, without perspective, so that lengths can be read off a scale
 * bar. `normal` points towards the viewer; the plane's SGZ (or, for a plane
 * across SGZ, its SGY) is up, as in the atlas slices.
 */
export class Flat {
  normal: Vec3 = [0, 0, 1];
  centre: Vec3 = [0, 0, 0];   // the world point in the middle of the view
  height = 100;               // world units from the bottom to the top of the view
  depth = 200;                // the eye is this far in front of the centre, and sees twice as deep
  roll = 0;                   // degrees the map is turned anticlockwise about the view's centre
  /**
   * A frame around the view, which clips it, as the axes of a plot: its limits
   * along the map's right (u) and up (v), relative to the observer. With a
   * frame the limits set the view, filling the canvas inside the margins.
   */
  frame: { u: [number, number]; v: [number, number] } | null = null;
  static readonly MARGIN = { left: 68, right: 24, top: 20, bottom: 56 };

  /** Rows right, up and towards the viewer. */
  basis(): Mat3 {
    const n = unit(this.normal);
    const ref: Vec3 = Math.abs(n[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
    const u0 = unit([0, 1, 2].map(k => ref[k] - dot(ref, n) * n[k]) as Vec3), r0 = cross(u0, n);
    const a = (this.roll * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    return [[0, 1, 2].map(k => c * r0[k] - s * u0[k]) as Vec3, [0, 1, 2].map(k => s * r0[k] + c * u0[k]) as Vec3, n];
  }

  /** Map coordinates (u, v) of a world point: along right and up, relative to `observer`. */
  uv(p: Vec3, observer: Vec3): [number, number] {
    const [r, u] = this.basis(), d: Vec3 = [p[0] - observer[0], p[1] - observer[1], p[2] - observer[2]];
    return [dot(r, d), dot(u, d)];
  }

  /**
   * With a frame, set the centre and height so that its limits fill the canvas
   * (w × h CSS pixels) inside the margins, at one scale for both axes; returns
   * the frame's rectangle in CSS pixels, or null without a frame.
   */
  layout(w: number, h: number, observer: Vec3): { x0: number; y0: number; x1: number; y1: number } | null {
    if (!this.frame) return null;
    const M = Flat.MARGIN, [u0, u1] = this.frame.u, [v0, v1] = this.frame.v;
    const aw = Math.max(10, w - M.left - M.right), ah = Math.max(10, h - M.top - M.bottom);
    const s = Math.max((u1 - u0) / aw, (v1 - v0) / ah, 1e-6);        // world units per pixel
    const fw = (u1 - u0) / s, fh = (v1 - v0) / s;
    const x0 = M.left + (aw - fw) / 2, y0 = M.top + (ah - fh) / 2;
    const [r, u, n] = this.basis();
    // the frame's middle, on the plane of the current centre
    const along = dot(n, [this.centre[0] - observer[0], this.centre[1] - observer[1], this.centre[2] - observer[2]]);
    const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2, fx = x0 + fw / 2, fy = y0 + fh / 2;
    const du = uc - (fx - w / 2) * s, dv = vc + (fy - h / 2) * s;   // the map coordinates of the canvas's middle
    this.centre = [0, 1, 2].map(k => observer[k] + du * r[k] + dv * u[k] + along * n[k]) as Vec3;
    this.height = s * h;
    return { x0, y0, x1: x0 + fw, y1: y0 + fh };
  }

  eye(): Vec3 {
    const n = unit(this.normal);
    return [0, 1, 2].map(k => this.centre[k] + this.depth * n[k]) as Vec3;
  }

  viewProj(aspect: number): Mat4 {
    const [, up] = this.basis();
    return multiply(orthographic(this.height * aspect, this.height, 0, 2 * this.depth), lookAt(this.eye(), this.centre, up));
  }

  /** World units per CSS pixel on a canvas `h` pixels high. */
  unitsPerPixel(h: number) { return this.height / h; }

  /** Move the view by a drag of (dx, dy) pixels: the map follows the pointer. */
  pan(dx: number, dy: number, h: number) {
    const s = this.unitsPerPixel(h), [r, u] = this.basis();
    for (let k = 0; k < 3; k++) this.centre[k] += s * (-dx * r[k] + dy * u[k]);
  }

  zoom(factor: number) { this.height *= factor; }

  /** The world point on the plane through the centre at canvas pixel (px, py). */
  point(px: number, py: number, width: number, height: number): Vec3 {
    const s = this.unitsPerPixel(height), [r, u] = this.basis();
    const x = (px - width / 2) * s, y = (height / 2 - py) * s;
    return [0, 1, 2].map(k => this.centre[k] + x * r[k] + y * u[k]) as Vec3;
  }
}
