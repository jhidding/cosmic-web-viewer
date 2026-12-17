// A form for the common selections: a sphere, a shell, a cone or a slab, and
// which kinds of objects to include. The form writes ADQL into the query box,
// which stays the one source of truth (it is what is compiled, saved and
// shared); a query in the canonical form the builder writes, as the examples
// are, is read back into the form, and any other query shows as "custom".
//
// A point is typed as "x, y, z" (supergalactic, h⁻¹Mpc from the observer) or
// as the name of a landmark or catalogue object. The query holds numbers only,
// so that it means the same thing everywhere; the names go into a comment
// line above it ("-- slab through: Virgo; Perseus; Centaurus"), from which the
// form takes them back, as long as they still give the same numbers.

import { type Vec3, type Frame as SkyFrame, cross, dot, norm, fromSG } from "./coords";

export type Shape = "all" | "sphere" | "shell" | "cone" | "slab";
export type Frame = "ICRS" | "GALACTIC" | "SUPERGALACTIC";
export type Axis = "sgx" | "sgy" | "sgz";
/** A slab along an axis, through three points, or at a point with a normal. */
export type SlabMode = "axis" | "points" | "normal";
/** The plane n · P = offset, with P relative to the observer and |n| = 1. */
export interface Plane { normal: Vec3; offset: number }
/** The position of a named object relative to the observer, or null if the name is not known. */
export type Resolve = (name: string) => Vec3 | null;

/** The kinds of rows the form can include, as `type` values of the selection. */
export const KINDS = ["wall", "filament", "cluster", "galaxy", "abell"] as const;
export type Kind = typeof KINDS[number];

export interface Builder {
  shape: Shape;
  /** The centre as typed, and where it is. */
  sphere: { centre: string; at: Vec3; radius: number };
  shell: { min: number; max: number };
  /** The direction as typed ("lon, lat" in the frame, or a name), and as numbers. */
  cone: { frame: Frame; towards: string; lon: number; lat: number; radius: number; min: number | null; max: number | null };
  slab: {
    mode: SlabMode; axis: Axis; centre: number; half: number;
    points: [string, string, string]; point: string; normal: string;
    /** The plane of the points or the point and normal, and where those points are (for the outline). */
    plane: Plane; anchors: Vec3[];
  };
  kinds: Kind[];
}

export const DEFAULT_BUILDER: Builder = {
  shape: "all",
  sphere: { centre: "-20, 0, 30", at: [-20, 0, 30], radius: 40 },
  shell: { min: 20, max: 60 },
  cone: { frame: "ICRS", towards: "54.62, -35.45", lon: 54.62, lat: -35.45, radius: 20, min: null, max: 40 },
  slab: {
    mode: "axis", axis: "sgz", centre: 0, half: 5,
    points: ["Virgo", "Perseus", "Centaurus"], point: "Local Group", normal: "Virgo",
    plane: { normal: [0, 0, 1], offset: 0 }, anchors: [],
  },
  kinds: [...KINDS],
};

/** The sky frame of each ADQL coordinate system. */
export const CONE_FRAMES: Record<Frame, SkyFrame> = { ICRS: "equatorial", GALACTIC: "galactic", SUPERGALACTIC: "supergalactic" };

/** The columns of a POINT in each frame. */
export const FRAME_COLUMNS: Record<Frame, [string, string]> = {
  ICRS: ["ra", "dec"], GALACTIC: ["glon", "glat"], SUPERGALACTIC: ["sgl", "sgb"],
};

const num = (x: number) => String(+x.toFixed(4));
/** `col - c`, `col + c` or `col`. */
const offset = (col: string, c: number) => (c === 0 ? col : c > 0 ? `${col} - ${num(c)}` : `${col} + ${num(-c)}`);

function shapeClause(b: Builder): string {
  switch (b.shape) {
    case "all": return "";
    case "sphere": {
      const [x, y, z] = b.sphere.at;
      return `POWER(${offset("sgx", x)}, 2) + POWER(${offset("sgy", y)}, 2) + POWER(${offset("sgz", z)}, 2) < POWER(${num(b.sphere.radius)}, 2)`;
    }
    case "shell": return `dist BETWEEN ${num(b.shell.min)} AND ${num(b.shell.max)}`;
    case "cone": {
      const c = b.cone, [lon, lat] = FRAME_COLUMNS[c.frame];
      let q = `CONTAINS(POINT('${c.frame}', ${lon}, ${lat}), CIRCLE('${c.frame}', ${num(c.lon)}, ${num(c.lat)}, ${num(c.radius)})) = 1`;
      if (c.min !== null && c.max !== null) q += `\n  AND dist BETWEEN ${num(c.min)} AND ${num(c.max)}`;
      else if (c.max !== null) q += `\n  AND dist < ${num(c.max)}`;
      else if (c.min !== null) q += `\n  AND dist > ${num(c.min)}`;
      return q;
    }
    case "slab": {
      if (b.slab.mode === "axis") return `ABS(${offset(b.slab.axis, b.slab.centre)}) < ${num(b.slab.half)}`;
      const { normal: [a, c, e], offset: d } = b.slab.plane;
      const term = (x: number, col: string) => `${x < 0 ? "-" : "+"} ${num(Math.abs(x))} * ${col}`;
      return `ABS(${num(a)} * sgx ${term(c, "sgy")} ${term(e, "sgz")}${d === 0 ? "" : ` ${d > 0 ? "-" : "+"} ${num(Math.abs(d))}`}) < ${num(b.slab.half)}`;
    }
  }
}

/** The comment line that keeps the points as typed, if they are not plain numbers. */
function comment(b: Builder): string {
  if (b.shape === "cone" && !LONLAT.test(b.cone.towards)) return `-- cone towards: ${b.cone.towards.trim()}`;
  if (b.shape === "sphere" && !numeric(b.sphere.centre)) return `-- sphere around: ${pointText(b.sphere.centre)}`;
  if (b.shape === "slab" && b.slab.mode === "points") return `-- slab through: ${b.slab.points.map(pointText).join("; ")}`;
  if (b.shape === "slab" && b.slab.mode === "normal") return `-- slab at: ${pointText(b.slab.point)}; normal: ${pointText(b.slab.normal)}`;
  return "";
}

function kindsClause(kinds: Kind[]): string {
  if (kinds.length === KINDS.length || kinds.length === 0) return "";
  const list = KINDS.filter(k => kinds.includes(k)).map(k => `'${k}'`);
  return list.length === 1 ? `type = ${list[0]}` : `type IN (${list.join(", ")})`;
}

/** The condition of the form: the shape, and the kinds of objects if not all of them. */
function builderBody(b: Builder): string {
  const shape = shapeClause(b), kinds = kindsClause(b.kinds);
  if (shape && kinds) return `${shape}\n  AND ${kinds}`;
  return shape || kinds;
}

/** The ADQL of the form, with the comment line that names its points. */
export function builderQuery(b: Builder): string {
  const c = comment(b), body = builderBody(b);
  return c ? `${c}\n${body}` : body;
}

// ---- points: numbers or names

const NUMBERS = /^\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*[,;\s]\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*[,;\s]\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*$/i;
const numeric = (text: string) => NUMBERS.test(text);
const LONLAT = /^\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*[,;\s]\s*(-?[\d.]+(?:e[-+]?\d+)?)\s*$/i;

/** The direction "lon, lat" in `frame`, or that of a named object from the observer; an error message otherwise. */
export function parseDirection(text: string, frame: Frame, resolve: Resolve): [number, number] | string {
  if (text.trim() === "") return "a direction is missing";
  const m = LONLAT.exec(text);
  if (m) {
    const lon = +m[1], lat = +m[2];
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90) return `not a direction: "${text.trim()}"`;
    return [lon, lat];
  }
  const p = resolve(text.trim());
  if (!p) return `no object is called "${text.trim()}"`;
  if (norm(p) === 0) return `"${text.trim()}" is at the observer`;
  const [lon, lat] = fromSG(CONE_FRAMES[frame], p);
  return [round(lon), round(lat)];
}
const round = (x: number, d = 4) => +x.toFixed(d) || 0;   // no -0
/** A vector as "x, y, z". */
export const vecText = (v: Vec3, d = 2) => v.map(x => String(round(x, d))).join(", ");
/** A point as it goes into the comment: numbers as "x, y, z", a name as typed. */
const pointText = (text: string) => { const m = NUMBERS.exec(text); return m ? vecText([+m[1], +m[2], +m[3]], 4) : text.trim(); };

/** The vector of "x, y, z", or the position of a name; an error message if it is neither. */
export function parsePoint(text: string, resolve: Resolve): Vec3 | string {
  if (text.trim() === "") return "a point is missing";
  const m = NUMBERS.exec(text);
  if (m) {
    const v: Vec3 = [+m[1], +m[2], +m[3]];
    return v.every(Number.isFinite) ? v : `not a point: "${text.trim()}"`;
  }
  return resolve(text.trim()) ?? `no object is called "${text.trim()}"`;
}

/** The plane through three points, the normal made unique by its largest component being positive. */
function planeThrough(p: Vec3[]): Plane | string {
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const u = sub(p[1], p[0]), v = sub(p[2], p[0]);
  const n = cross(u, v);
  if (norm(n) < 1e-6 * Math.max(1, norm(u) * norm(v))) return "the three points are on one line";
  return planeAt(p[0], n);
}

function planeAt(p: Vec3, n: Vec3): Plane | string {
  const l = norm(n);
  if (!(l > 0)) return "the normal is zero";
  const big = n.reduce((k, x, i) => (Math.abs(x) > Math.abs(n[k]) ? i : k), 0);
  const s = n[big] < 0 ? -1 : 1;
  const normal = n.map(x => round((s * x) / l)) as Vec3;
  return { normal, offset: round(dot(normal, p)) };
}

/**
 * Work out where the points of the current shape are: the sphere's centre, or
 * the slab's plane. Returns an error message, or null when all is well.
 */
export function resolveBuilder(b: Builder, resolve: Resolve): string | null {
  if (b.shape === "cone") {
    const d = parseDirection(b.cone.towards, b.cone.frame, resolve);
    if (typeof d === "string") return d;
    [b.cone.lon, b.cone.lat] = d;
  } else if (b.shape === "sphere") {
    const p = parsePoint(b.sphere.centre, resolve);
    if (typeof p === "string") return p;
    b.sphere.at = p.map(x => round(x)) as Vec3;
  } else if (b.shape === "slab" && b.slab.mode !== "axis") {
    const s = b.slab;
    if (s.mode === "points") {
      const ps = s.points.map(t => parsePoint(t, resolve));
      const bad = ps.find(p => typeof p === "string");
      if (bad) return bad as string;
      const plane = planeThrough(ps as Vec3[]);
      if (typeof plane === "string") return plane;
      s.plane = plane; s.anchors = ps as Vec3[];
    } else {
      const p = parsePoint(s.point, resolve);
      if (typeof p === "string") return p;
      // the normal is a vector, or the direction from the point to a named object
      let n: Vec3 | string;
      if (numeric(s.normal)) n = parsePoint(s.normal, resolve);
      else {
        const q = parsePoint(s.normal, resolve);
        n = typeof q === "string" ? q : [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        if (typeof n !== "string" && norm(n) === 0) return "the normal points at the point itself";
      }
      if (typeof n === "string") return n;
      const plane = planeAt(p, n);
      if (typeof plane === "string") return plane;
      s.plane = plane; s.anchors = [p];
    }
  }
  return null;
}

// ---- reading a query back, if it has the form builderQuery writes

const N = String.raw`(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)`;
const OFF = (col: string) => String.raw`${col}(?:\s*([-+])\s*${N})?`;
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const signed = (sign: string | undefined, v: string | undefined) => (v === undefined ? 0 : sign === "+" ? -Number(v) : Number(v));

const SHAPES: [RegExp, (m: RegExpMatchArray, b: Builder) => void][] = [
  [new RegExp(String.raw`^POWER\(${OFF("sgx")}, 2\) \+ POWER\(${OFF("sgy")}, 2\) \+ POWER\(${OFF("sgz")}, 2\) < POWER\(${N}, 2\)`, "i"),
   (m, b) => { b.shape = "sphere"; const at: Vec3 = [signed(m[1], m[2]), signed(m[3], m[4]), signed(m[5], m[6])];
     b.sphere = { centre: vecText(at, 4), at, radius: Number(m[7]) }; }],
  [new RegExp(String.raw`^dist BETWEEN ${N} AND ${N}`, "i"),
   (m, b) => { b.shape = "shell"; b.shell = { min: Number(m[1]), max: Number(m[2]) }; }],
  [new RegExp(String.raw`^CONTAINS\(POINT\('(ICRS|GALACTIC|SUPERGALACTIC)', (\w+), (\w+)\), CIRCLE\('\1', ${N}, ${N}, ${N}\)\) = 1` +
              String.raw`(?: AND dist (?:BETWEEN ${N} AND ${N}|< ${N}|> ${N}))?`, "i"),
   (m, b) => {
     const frame = m[1].toUpperCase() as Frame;
     if (m[2].toLowerCase() !== FRAME_COLUMNS[frame][0] || m[3].toLowerCase() !== FRAME_COLUMNS[frame][1]) throw new Error("not the builder's columns");
     const min = m[7] ?? m[10], max = m[8] ?? m[9];
     b.shape = "cone";
     b.cone = { frame, towards: `${Number(m[4])}, ${Number(m[5])}`, lon: Number(m[4]), lat: Number(m[5]), radius: Number(m[6]),
                min: min === undefined ? null : Number(min), max: max === undefined ? null : Number(max) };
   }],
  [new RegExp(String.raw`^ABS\((sgx|sgy|sgz)(?:\s*([-+])\s*${N})?\) < ${N}`, "i"),
   (m, b) => { b.shape = "slab"; Object.assign(b.slab, { mode: "axis", axis: m[1].toLowerCase() as Axis, centre: signed(m[2], m[3]), half: Number(m[4]) }); }],
  [new RegExp(String.raw`^ABS\(${N} \* sgx ([-+]) ${N} \* sgy ([-+]) ${N} \* sgz(?: ([-+]) ${N})?\) < ${N}`, "i"),
   (m, b) => {
     const normal: Vec3 = [Number(m[1]), signed(m[2] === "-" ? "+" : "-", m[3]), signed(m[4] === "-" ? "+" : "-", m[5])];
     const offset = m[7] === undefined ? 0 : signed(m[6], m[7]);
     if (Math.abs(norm(normal) - 1) > 1e-3) throw new Error("not a unit normal");
     const foot = normal.map(x => x * offset) as Vec3;
     b.shape = "slab";
     Object.assign(b.slab, { mode: "normal", half: Number(m[8]), plane: { normal, offset }, point: vecText(foot), normal: vecText(normal, 4), anchors: [foot] });
   }],
];

function parseKinds(text: string): Kind[] | null {
  if (text === "") return [...KINDS];
  const one = /^type = '(\w+)'$/i.exec(text);
  const many = /^type IN \(((?:'\w+'(?:, )?)+)\)$/i.exec(text);
  const names = one ? [one[1]] : many ? many[1].split(",").map(s => s.trim().slice(1, -1)) : null;
  if (!names || !names.every(n => (KINDS as readonly string[]).includes(n.toLowerCase()))) return null;
  return names.map(n => n.toLowerCase() as Kind);
}

const same = (a: Plane, b: Plane) => a.normal.every((x, k) => Math.abs(x - b.normal[k]) < 2e-4) && Math.abs(a.offset - b.offset) < 2e-3;

/** Take the points of the comment into the form if they still give the numbers of the query. */
function applyComment(note: string, b: Builder, resolve: Resolve): boolean {
  let m: RegExpExecArray | null;
  if ((m = /^cone towards: (.+)$/i.exec(note))) {
    if (b.shape !== "cone") return false;
    const d = parseDirection(m[1], b.cone.frame, resolve);
    if (typeof d === "string" || (Math.abs(d[0] - b.cone.lon) < 2e-3 && Math.abs(d[1] - b.cone.lat) < 2e-3)) b.cone.towards = m[1].trim();
    return true;
  }
  if ((m = /^sphere around: (.+)$/i.exec(note))) {
    if (b.shape !== "sphere") return false;
    const p = parsePoint(m[1], resolve);
    // a name that is not known (yet: its catalogue may not be loaded) is kept; a different position is not
    if (typeof p === "string" || p.every((x, k) => Math.abs(x - b.sphere.at[k]) < 2e-3)) b.sphere.centre = m[1].trim();
    return true;
  }
  const slab = /^slab through: ([^;]+); ([^;]+); ([^;]+)$/i.exec(note), at = /^slab at: ([^;]+); normal: ([^;]+)$/i.exec(note);
  if (!slab && !at) return false;
  if (b.shape !== "slab" || b.slab.mode === "axis") return false;
  const trial: Builder = structuredClone(b);
  if (slab) Object.assign(trial.slab, { mode: "points", points: [slab[1].trim(), slab[2].trim(), slab[3].trim()] });
  else Object.assign(trial.slab, { mode: "normal", point: at![1].trim(), normal: at![2].trim() });
  const error = resolveBuilder(trial, resolve);
  if (error === null && !same(trial.slab.plane, b.slab.plane)) return true;   // stale: keep the numbers
  if (error !== null) { trial.slab.plane = b.slab.plane; trial.slab.anchors = b.slab.anchors; }
  b.slab = trial.slab;
  return true;
}

/**
 * The form for `query`, starting from `base` for the parameters the query does
 * not set, or null if the query is not one the form writes. Names in its
 * comment line are looked up with `resolve`.
 */
export function parseBuilderQuery(query: string, base: Builder, resolve: Resolve = () => null): Builder | null {
  const lines = query.trim().split("\n");
  const notes: string[] = [];
  while (lines.length && /^\s*--/.test(lines[0])) notes.push(lines.shift()!.replace(/^\s*--\s*/, "").trim());
  if (notes.length > 1) return null;
  const body = lines.join("\n");
  const text = flat(body);
  const b: Builder = structuredClone(base);
  b.shape = "all" as Shape;
  let rest = text;
  for (const [re, apply] of SHAPES) {
    const m = re.exec(text);
    if (!m) continue;
    try { apply(m, b); } catch { return null; }
    rest = text.slice(m[0].length).trim();
    if (rest !== "" && !/^AND /i.test(rest)) return null;
    rest = rest.replace(/^AND /i, "");
    break;
  }
  const kinds = parseKinds(rest);
  if (!kinds) return null;
  b.kinds = kinds;
  if (notes.length && !applyComment(notes[0], b, resolve)) return null;
  // the canonical form must come out again, so that "dist BETWEEN 1 AND 2 AND x" is not taken apart wrongly
  const canonical = (s: string) => flat(s).toLowerCase().replace(/\d+(?:\.\d+)?(?:e[-+]?\d+)?/g, x => String(+x));
  return canonical(builderBody(b)) === canonical(text) ? b : null;
}
