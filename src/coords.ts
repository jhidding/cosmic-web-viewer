// Sky coordinate frames, following StructureFormation.jl's LocalGalaxies module.
// The simulation box is in supergalactic coordinates (SGX, SGY, SGZ).

export type Vec3 = [number, number, number];
/** A 3×3 matrix as rows. */
export type Mat3 = [Vec3, Vec3, Vec3];

const rad = Math.PI / 180;
const sind = (x: number) => Math.sin(x * rad), cosd = (x: number) => Math.cos(x * rad);

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => { const n = norm(a); return [a[0] / n, a[1] / n, a[2] / n]; };
export const apply = (M: Mat3, v: Vec3): Vec3 => [dot(M[0], v), dot(M[1], v), dot(M[2], v)];
export const transpose = (M: Mat3): Mat3 =>
  [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
const mul = (A: Mat3, B: Mat3): Mat3 => {
  const Bt = transpose(B);
  return A.map(row => Bt.map(col => dot(row, col))) as Mat3;
};

/** The unit vector towards longitude `lon` and latitude `lat` (degrees) in its own frame. */
export const lonlatUnit = (lon: number, lat: number): Vec3 => [cosd(lat) * cosd(lon), cosd(lat) * sind(lon), sind(lat)];

/** Longitude in [0, 360) and latitude, in degrees, of the vector `v`. */
export function lonlat(v: Vec3): [number, number] {
  const lon = Math.atan2(v[1], v[0]) / rad;
  return [(lon + 360) % 360, Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad];
}

function equatorialToGalactic(a: number, d: number): [number, number] {
  const ap = 192.85948, dp = 27.12825, lp = 122.93192;
  const sinb = sind(d) * sind(dp) + cosd(d) * cosd(dp) * cosd(a - ap);
  const y = cosd(d) * sind(a - ap);
  const x = sind(d) * cosd(dp) - cosd(d) * sind(dp) * cosd(a - ap);
  return [(((lp - Math.atan2(y, x) / rad) % 360) + 360) % 360, Math.asin(Math.max(-1, Math.min(1, sinb))) / rad];
}

const SGZ = lonlatUnit(47.37, 6.32);
const SGX = lonlatUnit(137.37, 0.0);
const SGY = cross(SGZ, SGX);

/** Galactic → supergalactic. */
const GAL_TO_SG: Mat3 = [SGX, SGY, SGZ];
/** Galactic → equatorial (J2000). */
const GAL_TO_EQ: Mat3 = [
  lonlatUnit(...equatorialToGalactic(0, 0)),
  lonlatUnit(...equatorialToGalactic(90, 0)),
  lonlatUnit(...equatorialToGalactic(0, 90)),
];

export type Frame = "equatorial" | "galactic" | "supergalactic";

/** Matrices from supergalactic components to each frame. */
export const SG_TO: Record<Frame, Mat3> = {
  supergalactic: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  galactic: transpose(GAL_TO_SG),
  equatorial: mul(GAL_TO_EQ, transpose(GAL_TO_SG)),
};

/** The supergalactic unit vector towards (lon, lat) in `frame`. */
export const toSG = (frame: Frame, lon: number, lat: number): Vec3 =>
  apply(transpose(SG_TO[frame]), lonlatUnit(lon, lat));

/** (lon, lat) in `frame` of the supergalactic vector `v`. */
export const fromSG = (frame: Frame, v: Vec3): [number, number] => lonlat(apply(SG_TO[frame], v));

/** A mat3 uniform (column-major) that maps supergalactic vectors into `frame`. */
export function mat3Uniform(M: Mat3): Float32Array {
  return new Float32Array([M[0][0], M[1][0], M[2][0], M[0][1], M[1][1], M[2][1], M[0][2], M[1][2], M[2][2]]);
}
