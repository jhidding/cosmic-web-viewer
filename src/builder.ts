// A form for the common selections: a sphere, a shell, a cone or a slab, and
// which kinds of objects to include. The form writes ADQL into the query box,
// which stays the one source of truth (it is what is compiled, saved and
// shared); a query in the canonical form the builder writes, as the examples
// are, is read back into the form, and any other query shows as "custom".

export type Shape = "all" | "sphere" | "shell" | "cone" | "slab";
export type Frame = "ICRS" | "GALACTIC" | "SUPERGALACTIC";
export type Axis = "sgx" | "sgy" | "sgz";

/** The kinds of rows the form can include, as `type` values of the selection. */
export const KINDS = ["wall", "filament", "cluster", "galaxy", "abell"] as const;
export type Kind = typeof KINDS[number];

export interface Builder {
  shape: Shape;
  sphere: { centre: [number, number, number]; radius: number };
  shell: { min: number; max: number };
  cone: { frame: Frame; lon: number; lat: number; radius: number; min: number | null; max: number | null };
  slab: { axis: Axis; centre: number; half: number };
  kinds: Kind[];
}

export const DEFAULT_BUILDER: Builder = {
  shape: "all",
  sphere: { centre: [-20, 0, 30], radius: 40 },
  shell: { min: 20, max: 60 },
  cone: { frame: "ICRS", lon: 54.62, lat: -35.45, radius: 20, min: null, max: 40 },
  slab: { axis: "sgz", centre: 0, half: 5 },
  kinds: [...KINDS],
};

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
      const [x, y, z] = b.sphere.centre;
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
    case "slab": return `ABS(${offset(b.slab.axis, b.slab.centre)}) < ${num(b.slab.half)}`;
  }
}

function kindsClause(kinds: Kind[]): string {
  if (kinds.length === KINDS.length || kinds.length === 0) return "";
  const list = KINDS.filter(k => kinds.includes(k)).map(k => `'${k}'`);
  return list.length === 1 ? `type = ${list[0]}` : `type IN (${list.join(", ")})`;
}

/** The ADQL of the form: the shape, and the kinds of objects if not all of them. */
export function builderQuery(b: Builder): string {
  const shape = shapeClause(b), kinds = kindsClause(b.kinds);
  if (shape && kinds) return `${shape}\n  AND ${kinds}`;
  return shape || kinds;
}

// ---- reading a query back, if it has the form builderQuery writes

const N = String.raw`(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)`;
const OFF = (col: string) => String.raw`${col}(?:\s*([-+])\s*${N})?`;
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const signed = (sign: string | undefined, v: string | undefined) => (v === undefined ? 0 : sign === "+" ? -Number(v) : Number(v));

const SHAPES: [RegExp, (m: RegExpMatchArray, b: Builder) => void][] = [
  [new RegExp(String.raw`^POWER\(${OFF("sgx")}, 2\) \+ POWER\(${OFF("sgy")}, 2\) \+ POWER\(${OFF("sgz")}, 2\) < POWER\(${N}, 2\)`, "i"),
   (m, b) => { b.shape = "sphere"; b.sphere = { centre: [signed(m[1], m[2]), signed(m[3], m[4]), signed(m[5], m[6])], radius: Number(m[7]) }; }],
  [new RegExp(String.raw`^dist BETWEEN ${N} AND ${N}`, "i"),
   (m, b) => { b.shape = "shell"; b.shell = { min: Number(m[1]), max: Number(m[2]) }; }],
  [new RegExp(String.raw`^CONTAINS\(POINT\('(ICRS|GALACTIC|SUPERGALACTIC)', (\w+), (\w+)\), CIRCLE\('\1', ${N}, ${N}, ${N}\)\) = 1` +
              String.raw`(?: AND dist (?:BETWEEN ${N} AND ${N}|< ${N}|> ${N}))?`, "i"),
   (m, b) => {
     const frame = m[1].toUpperCase() as Frame;
     if (m[2].toLowerCase() !== FRAME_COLUMNS[frame][0] || m[3].toLowerCase() !== FRAME_COLUMNS[frame][1]) throw new Error("not the builder's columns");
     const min = m[7] ?? m[10], max = m[8] ?? m[9];
     b.shape = "cone";
     b.cone = { frame, lon: Number(m[4]), lat: Number(m[5]), radius: Number(m[6]),
                min: min === undefined ? null : Number(min), max: max === undefined ? null : Number(max) };
   }],
  [new RegExp(String.raw`^ABS\((sgx|sgy|sgz)(?:\s*([-+])\s*${N})?\) < ${N}`, "i"),
   (m, b) => { b.shape = "slab"; b.slab = { axis: m[1].toLowerCase() as Axis, centre: signed(m[2], m[3]), half: Number(m[4]) }; }],
];

function parseKinds(text: string): Kind[] | null {
  if (text === "") return [...KINDS];
  const one = /^type = '(\w+)'$/i.exec(text);
  const many = /^type IN \(((?:'\w+'(?:, )?)+)\)$/i.exec(text);
  const names = one ? [one[1]] : many ? many[1].split(",").map(s => s.trim().slice(1, -1)) : null;
  if (!names || !names.every(n => (KINDS as readonly string[]).includes(n.toLowerCase()))) return null;
  return names.map(n => n.toLowerCase() as Kind);
}

/**
 * The form for `query`, starting from `base` for the parameters the query does
 * not set, or null if the query is not one the form writes.
 */
export function parseBuilderQuery(query: string, base: Builder): Builder | null {
  const text = flat(query);
  const b: Builder = structuredClone(base);
  b.shape = "all";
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
  // the canonical form must come out again, so that "dist BETWEEN 1 AND 2 AND x" is not taken apart wrongly
  const canonical = (s: string) => flat(s).toLowerCase().replace(/\d+(?:\.\d+)?(?:e[-+]?\d+)?/g, x => String(+x));
  return canonical(builderQuery(b)) === canonical(text) ? b : null;
}
