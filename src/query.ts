// A small ADQL subset, compiled to a GLSL predicate for the shaders and to the
// same predicate in JavaScript, for what is decided on the CPU (labels).
//
// Each cell of the web (node, filament, wall) and each catalogue object
// (galaxy, Abell cluster) is a row; the WHERE clause is evaluated per
// fragment, so geometric conditions on the position cut the structures
// exactly, like `select_items(...; by = :cut)` in Julia.
//
// Accepted: an optional `SELECT ... FROM ... WHERE` prefix; AND, OR, NOT;
// = <> != < <= > >=; [NOT] BETWEEN; [NOT] IN (...); + - * /; parentheses;
// numeric functions; and the ADQL geometry POINT, CIRCLE, CONTAINS, DISTANCE
// with the frames 'ICRS' (also 'FK5', 'J2000'), 'GALACTIC' and 'SUPERGALACTIC'.
// Strings compared with `type` are structure types: 'void', 'kurtoparabolic',
// 'wall', 'filament', 'cluster', and the catalogues 'galaxy' and 'abell'.

import { TYPES } from "./build";
import { SG_TO, type Vec3 } from "./coords";

/** The columns, with a description for the help panel. */
export const COLUMNS: Record<string, string> = {
  sgx: "supergalactic x relative to the observer (h⁻¹Mpc); also x",
  sgy: "supergalactic y relative to the observer; also y",
  sgz: "supergalactic z relative to the observer; also z",
  dist: "distance to the observer (h⁻¹Mpc); also r",
  ra: "right ascension (deg, J2000)", dec: "declination (deg)",
  glon: "galactic longitude (deg)", glat: "galactic latitude (deg)",
  sgl: "supergalactic longitude (deg)", sgb: "supergalactic latitude (deg)",
  measure: "mass of a node (h⁻³Mpc³), area of a filament (ρₗ/ρᵤ, h⁻²Mpc²), length of a wall (ρ_A/ρᵤ, h⁻¹Mpc), or cz of a catalogue object (km/s, in the chosen frame)",
  qmeasure: "measure in lattice units (Δq³, Δq², Δq)",
  type: "'void', 'kurtoparabolic', 'wall', 'filament', 'cluster', or for the catalogues 'galaxy' and 'abell'",
  dim: "dimension: 0 node, 1 filament, 2 wall, -1 catalogue object",
};

const ALIASES: Record<string, string> = { x: "sgx", y: "sgy", z: "sgz", r: "dist", distance_to_observer: "dist" };

// the code that defines each column, inside qSelect(pos, measure, type, dim)
const COLUMN_GLSL: Record<string, string> = {
  sgx: "float c_sgx = P.x;", sgy: "float c_sgy = P.y;", sgz: "float c_sgz = P.z;",
  dist: "float c_dist = length(P);",
  ra: "float c_ra = qLon(uSgToEq * P);", dec: "float c_dec = qLat(uSgToEq * P);",
  glon: "float c_glon = qLon(uSgToGal * P);", glat: "float c_glat = qLat(uSgToGal * P);",
  sgl: "float c_sgl = qLon(P);", sgb: "float c_sgb = qLat(P);",
  measure: "float c_measure = measure;",
  qmeasure: "float c_qmeasure = measure / pow(uDq, 3.0 - dim);",
  type: "float c_type = type;", dim: "float c_dim = dim;",
};
const COLUMN_JS: Record<string, string> = {
  sgx: "const c_sgx = P[0];", sgy: "const c_sgy = P[1];", sgz: "const c_sgz = P[2];",
  dist: "const c_dist = Math.sqrt(P[0] * P[0] + P[1] * P[1] + P[2] * P[2]);",
  ra: "const c_ra = qLon(qApply(SG_TO_EQ, P, Q));", dec: "const c_dec = qLat(qApply(SG_TO_EQ, P, Q));",
  glon: "const c_glon = qLon(qApply(SG_TO_GAL, P, Q));", glat: "const c_glat = qLat(qApply(SG_TO_GAL, P, Q));",
  sgl: "const c_sgl = qLon(P);", sgb: "const c_sgb = qLat(P);",
  measure: "const c_measure = measure;",
  qmeasure: "const c_qmeasure = measure / Math.pow(dq, 3 - dim);",
  type: "const c_type = type;", dim: "const c_dim = dim;",
};

const FRAMES: Record<string, number> = { ICRS: 0, FK5: 0, J2000: 0, GALACTIC: 1, SUPERGALACTIC: 2 };
/** The longitude and latitude columns of each frame: POINT(frame, lon, lat) of these is the direction of P. */
const FRAME_COLUMNS = [["ra", "dec"], ["glon", "glat"], ["sgl", "sgb"]];

/** GLSL helpers the compiled predicate relies on. */
export const QUERY_PRELUDE = /* glsl */ `
uniform mat3 uSgToEq;
uniform mat3 uSgToGal;
uniform float uDq;
const float Q_DEG = 57.29577951308232;
float qLon(vec3 v) { float l = atan(v.y, v.x) * Q_DEG; return l < 0.0 ? l + 360.0 : l; }
float qLat(vec3 v) { return atan(v.z, length(v.xy)) * Q_DEG; }
vec3 qUnit(float lon, float lat) {
  float a = lon / Q_DEG, b = lat / Q_DEG;
  return vec3(cos(b) * cos(a), cos(b) * sin(a), sin(b));
}
// a supergalactic unit vector from (lon, lat) in frame 0 equatorial, 1 galactic, 2 supergalactic
vec3 qPoint(int frame, float lon, float lat) {
  vec3 u = qUnit(lon, lat);
  if (frame == 0) return transpose(uSgToEq) * u;
  if (frame == 1) return transpose(uSgToGal) * u;
  return u;
}
float qAngle(vec3 a, vec3 b) { return atan(length(cross(a, b)), dot(a, b)) * Q_DEG; }
float qContains(vec3 p, vec4 c) { return qAngle(p, c.xyz) <= c.w ? 1.0 : 0.0; }
vec3 qDir(vec3 p) { return normalize(p); }
// pow() is undefined for a negative base in GLSL; ADQL's POWER is defined for integer exponents
float qPow(float a, float b) {
  if (a >= 0.0) return pow(a, b);
  float r = pow(-a, b);
  return mod(b, 2.0) == 1.0 ? -r : r;
}
`;

// the same helpers in JavaScript, with vectors as arrays and circles as [x, y, z, r]
const DEG = 180 / Math.PI;
const SG_TO_EQ = SG_TO.equatorial, SG_TO_GAL = SG_TO.galactic;
type V = ArrayLike<number> & { [i: number]: number };
const qApply = (M: number[][], v: V, out: V = [0, 0, 0]) => {
  const x = v[0], y = v[1], z = v[2];
  for (let i = 0; i < 3; i++) out[i] = M[i][0] * x + M[i][1] * y + M[i][2] * z;
  return out;
};
const qApplyT = (M: number[][], v: number[]) => [0, 1, 2].map(k => M[0][k] * v[0] + M[1][k] * v[1] + M[2][k] * v[2]);
const JS_ENV = {
  SG_TO_EQ, SG_TO_GAL, qApply,
  qLon: (v: V) => { const l = Math.atan2(v[1], v[0]) * DEG; return l < 0 ? l + 360 : l; },
  qLat: (v: V) => Math.atan2(v[2], Math.hypot(v[0], v[1])) * DEG,
  qPoint: (frame: number, lon: number, lat: number) => {
    const a = lon / DEG, b = lat / DEG;
    const u = [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)];
    return frame === 0 ? qApplyT(SG_TO_EQ, u) : frame === 1 ? qApplyT(SG_TO_GAL, u) : u;
  },
  qAngle: (a: V, b: V) => {
    const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
    return Math.atan2(Math.sqrt(cx * cx + cy * cy + cz * cz), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * DEG;
  },
  qContains: (p: V, c: V) => (JS_ENV.qAngle(p, c) <= c[3] ? 1 : 0),
  // the direction of P, in a scratch vector
  qDir: (p: V, out: V) => {
    const r = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
    out[0] = p[0] / r; out[1] = p[1] / r; out[2] = p[2] / r;
    return out;
  },
  qMod: (a: number, b: number) => a - b * Math.floor(a / b),
  qSign: Math.sign,
};

type Target = "glsl" | "js";

// target-specific spellings of the functions
const MATH1: Record<string, [string, string]> = {
  ABS: ["abs", "Math.abs"], SQRT: ["sqrt", "Math.sqrt"], EXP: ["exp", "Math.exp"], LOG: ["log", "Math.log"],
  SIN: ["sin", "Math.sin"], COS: ["cos", "Math.cos"], TAN: ["tan", "Math.tan"], ASIN: ["asin", "Math.asin"],
  ACOS: ["acos", "Math.acos"], ATAN: ["atan", "Math.atan"], FLOOR: ["floor", "Math.floor"],
  CEILING: ["ceil", "Math.ceil"], ROUND: ["round", "Math.round"], SIGN: ["sign", "qSign"],
  DEGREES: ["degrees", "57.29577951308232 *"], RADIANS: ["radians", "0.017453292519943295 *"],
};

type Kind = "num" | "bool" | "point" | "circle" | "string";
interface Expr {
  kind: Kind;
  code: string;
  text?: string;   // the value of a string
  col?: string;    // the name of a bare column
  pure?: boolean;  // constant: no columns
}

export class QueryError extends Error {
  constructor(message: string, public position: number) { super(message); }
}

interface Token { kind: "num" | "str" | "id" | "op" | "eof"; text: string; pos: number }

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  const re = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|('(?:[^']|'')*')|([A-Za-z_][A-Za-z0-9_]*)|(<>|!=|<=|>=|[=<>+\-*/(),]))/y;
  let pos = 0;
  while (pos < src.length) {
    if (/^\s*$/.test(src.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new QueryError(`unexpected character "${src.slice(pos).trim()[0]}"`, pos);
    const start = m.index + m[0].length - (m[1] ?? m[2] ?? m[3] ?? m[4]).length;
    if (m[1]) tokens.push({ kind: "num", text: m[1], pos: start });
    else if (m[2]) tokens.push({ kind: "str", text: m[2].slice(1, -1).replace(/''/g, "'"), pos: start });
    else if (m[3]) tokens.push({ kind: "id", text: m[3], pos: start });
    else tokens.push({ kind: "op", text: m[4], pos: start });
    pos = re.lastIndex;
  }
  tokens.push({ kind: "eof", text: "", pos: src.length });
  return tokens;
}

export interface Compiled { glsl: string; columns: string[] }

/** A selection evaluated on the CPU, for a row at `pos` (box coordinates). */
export type Predicate = (pos: ArrayLike<number>, measure: number, type: number, dim: number) => boolean;

/** Compile an ADQL WHERE clause (or a full SELECT) into `bool qSelect(...)`. */
export function compileQuery(source: string): Compiled {
  const { body, columns } = parse(source, "glsl");  // constants are left to the GLSL compiler
  const decls = columns.map(c => "  " + COLUMN_GLSL[c]).join("\n");
  return {
    columns,
    glsl: `bool qSelect(vec3 pos, float measure, float type, float dim) {
  vec3 P = pos - uObserver;
${decls}
  return ${body};
}`,
  };
}

/** Whether a selection depends on the position only, not on the measure, type or dimension of a cell. */
export function isPositional(source: string): boolean {
  return parse(source, "js").columns.every(c => !["measure", "qmeasure", "type", "dim"].includes(c));
}

/** The same selection as a JavaScript function, given the observer and lattice spacing. */
export function compileQueryJs(source: string, observer: Vec3, dq: number): Predicate {
  const { body, columns, hoisted } = parse(source, "js");
  const decls = columns.map(c => COLUMN_JS[c]).join("\n");
  const make = new Function("env", "observer", "dq", `
    const { ${Object.keys(JS_ENV).join(", ")} } = env;
    ${hoisted.join("\n")}
    // scratch: the predicate runs for every vertex of a large web, so it allocates nothing
    const P = new Float64Array(3), Q = new Float64Array(3), D = new Float64Array(3);
    return (pos, measure, type, dim) => {
      P[0] = pos[0] - observer[0]; P[1] = pos[1] - observer[1]; P[2] = pos[2] - observer[2];
      ${decls}
      return ${body};
    };`);
  return make(JS_ENV, observer, dq) as Predicate;
}

function parse(source: string, target: Target): { body: string; columns: string[]; hoisted: string[] } {
  const glsl = target === "glsl";
  const num = (x: string): string => (glsl && !/[.eE]/.test(x) ? x + ".0" : x);
  let src = source.replace(/--[^\n]*/g, m => " ".repeat(m.length));
  let offset = 0;
  const sel = /^\s*select\b[\s\S]*?(\bwhere\b|$)/i.exec(src);
  if (sel) { offset = sel[0].length; src = " ".repeat(offset) + src.slice(offset); }
  const tokens = tokenize(src);
  let i = 0;
  const used = new Map<string, number>();   // column → number of uses
  const hoisted: string[] = [];               // constant calls, computed once (JavaScript only)
  const peek = () => tokens[i];
  const isKw = (kw: string) => peek().kind === "id" && peek().text.toUpperCase() === kw;
  const isOp = (op: string) => peek().kind === "op" && peek().text === op;
  const fail = (msg: string, t = peek()): never => { throw new QueryError(msg, t.pos); };
  const expectOp = (op: string) => { if (!isOp(op)) fail(`expected "${op}"`); i++; };
  const expectKw = (kw: string) => { if (!isKw(kw)) fail(`expected ${kw}`); i++; };
  const want = (e: Expr, kind: Kind, t: Token): string => {
    if (e.kind !== kind) fail(`expected a ${kind}, found a ${e.kind}`, t);
    return e.code;
  };

  // `type = 'wall'` and friends: strings become structure type codes
  const asNumber = (e: Expr, t: Token): string => {
    if (e.kind === "string") {
      const code = TYPES.indexOf(e.text!.toLowerCase() as (typeof TYPES)[number]);
      if (code < 0) fail(`unknown structure type '${e.text}'`, t);
      return glsl ? `${code}.0` : `${code}`;
    }
    return want(e, "num", t);
  };

  const or = (): Expr => {
    let a = and();
    while (isKw("OR")) { const t = tokens[++i]; const b = and(); a = { kind: "bool", code: `(${want(a, "bool", t)} || ${want(b, "bool", t)})` }; }
    return a;
  };
  const and = (): Expr => {
    let a = not();
    while (isKw("AND")) { const t = tokens[++i]; const b = not(); a = { kind: "bool", code: `(${want(a, "bool", t)} && ${want(b, "bool", t)})` }; }
    return a;
  };
  const not = (): Expr => {
    if (isKw("NOT")) { const t = tokens[++i]; return { kind: "bool", code: `(!${want(not(), "bool", t)})` }; }
    return comparison();
  };
  const comparison = (): Expr => {
    const t0 = peek();
    const a = additive();
    const t = peek();
    const negate = isKw("NOT") && tokens[i + 1].kind === "id" && ["BETWEEN", "IN"].includes(tokens[i + 1].text.toUpperCase());
    if (negate) i++;
    if (isKw("BETWEEN")) {
      i++;
      const x = asNumber(a, t0), lo = asNumber(additive(), t); expectKw("AND"); const hi = asNumber(additive(), t);
      const g = `(${x} >= ${lo} && ${x} <= ${hi})`;
      return { kind: "bool", code: negate ? `(!${g})` : g };
    }
    if (isKw("IN")) {
      i++; expectOp("(");
      const x = asNumber(a, t0); const parts: string[] = [];
      do { parts.push(`${x} ${glsl ? "==" : "==="} ${asNumber(additive(), peek())}`); } while (isOp(",") && ++i);
      expectOp(")");
      const g = `(${parts.join(" || ")})`;
      return { kind: "bool", code: negate ? `(!${g})` : g };
    }
    if (peek().kind === "op" && ["=", "<>", "!=", "<", "<=", ">", ">="].includes(peek().text)) {
      const op = tokens[i++].text;
      const b = additive();
      const glslOp = op === "=" ? (glsl ? "==" : "===") : op === "<>" || op === "!=" ? (glsl ? "!=" : "!==") : op;
      return { kind: "bool", code: `(${asNumber(a, t0)} ${glslOp} ${asNumber(b, t)})` };
    }
    return a;
  };
  const additive = (): Expr => {
    let a = multiplicative();
    while (isOp("+") || isOp("-")) {
      const t = tokens[i++]; const b = multiplicative();
      a = { kind: "num", code: `(${want(a, "num", t)} ${t.text} ${want(b, "num", t)})`, pure: a.pure && b.pure };
    }
    return a;
  };
  const multiplicative = (): Expr => {
    let a = unary();
    while (isOp("*") || isOp("/")) {
      const t = tokens[i++]; const b = unary();
      a = { kind: "num", code: `(${want(a, "num", t)} ${t.text} ${want(b, "num", t)})`, pure: a.pure && b.pure };
    }
    return a;
  };
  const unary = (): Expr => {
    if (isOp("-")) { const t = tokens[i++]; const e = unary(); return { kind: "num", code: `(-${want(e, "num", t)})`, pure: e.pure }; }
    if (isOp("+")) { i++; return unary(); }
    return primary();
  };
  const args = (): { e: Expr; t: Token }[] => {
    expectOp("(");
    const out: { e: Expr; t: Token }[] = [];
    if (!isOp(")")) do { const t = peek(); out.push({ e: or(), t }); } while (isOp(",") && ++i);
    expectOp(")");
    return out;
  };
  const frame = (a: { e: Expr; t: Token }): number => {
    if (a.e.kind !== "string") fail("expected a coordinate frame such as 'ICRS'", a.t);
    const f = FRAMES[a.e.text!.toUpperCase()];
    if (f === undefined) fail(`unknown frame '${a.e.text}'; use 'ICRS', 'GALACTIC' or 'SUPERGALACTIC'`, a.t);
    return f;
  };
  const call = (name: string, t: Token): Expr => {
    const a = args();
    const e = callCode(name, t, a);
    if (glsl || !a.every(x => x.e.pure) || e.kind === "bool") return e;
    // a call on constants, such as the centre of a CIRCLE: compute it once, not for every vertex
    hoisted.push(`const k${hoisted.length} = ${e.code};`);
    return { ...e, code: `k${hoisted.length - 1}`, pure: true };
  };
  const callCode = (name: string, t: Token, a: { e: Expr; t: Token }[]): Expr => {
    const n = (k: number) => want(a[k].e, "num", a[k].t);
    const p = (k: number) => want(a[k].e, "point", a[k].t);
    const arity = (...ks: number[]) => { if (!ks.includes(a.length)) fail(`${name} takes ${ks.join(" or ")} arguments`, t); };
    const numeric = (code: string): Expr => ({ kind: "num", code });
    if (name in MATH1) { arity(1); return numeric(`${MATH1[name][glsl ? 0 : 1]}(${n(0)})`); }
    switch (name) {
      case "CBRT": arity(1); return numeric(glsl ? `(sign(${n(0)}) * pow(abs(${n(0)}), 1.0 / 3.0))` : `Math.cbrt(${n(0)})`);
      case "LOG10": arity(1); return numeric(glsl ? `(log(${n(0)}) / log(10.0))` : `Math.log10(${n(0)})`);
      case "POWER": arity(2); return numeric(`${glsl ? "qPow" : "Math.pow"}(${n(0)}, ${n(1)})`);
      case "MOD": arity(2); return numeric(`${glsl ? "mod" : "qMod"}(${n(0)}, ${n(1)})`);
      case "ATAN2": arity(2); return numeric(`${glsl ? "atan" : "Math.atan2"}(${n(0)}, ${n(1)})`);
      case "PI": arity(0); return numeric("3.141592653589793");
      case "POINT": {
        arity(3);
        const f = frame(a[0]);
        // the point of a row in its own coordinates is its direction from the observer
        if (a[1].e.col === FRAME_COLUMNS[f][0] && a[2].e.col === FRAME_COLUMNS[f][1]) {
          for (const c of FRAME_COLUMNS[f]) used.set(c, used.get(c)! - 1);
          return { kind: "point", code: glsl ? "qDir(P)" : "qDir(P, D)" };
        }
        return { kind: "point", code: `qPoint(${f}, ${n(1)}, ${n(2)})` };
      }
      case "CIRCLE": {
        arity(2, 4);
        const [centre, r] = a.length === 2 ? [p(0), n(1)] : [`qPoint(${frame(a[0])}, ${n(1)}, ${n(2)})`, n(3)];
        return { kind: "circle", code: glsl ? `vec4(${centre}, ${r})` : `[...${centre}, ${r}]` };
      }
      case "DISTANCE": arity(2); return numeric(`qAngle(${p(0)}, ${p(1)})`);
      case "CONTAINS": arity(2); return numeric(`qContains(${p(0)}, ${want(a[1].e, "circle", a[1].t)})`);
    }
    return fail(`unknown function ${name}`, t);
  };
  const primary = (): Expr => {
    const t = peek();
    if (t.kind === "num") { i++; return { kind: "num", code: num(t.text), pure: true }; }
    if (t.kind === "str") { i++; return { kind: "string", code: "", text: t.text, pure: true }; }
    if (isOp("(")) { i++; const e = or(); expectOp(")"); return e; }
    if (t.kind === "id") {
      i++;
      const upper = t.text.toUpperCase();
      if (isOp("(")) return call(upper, t);
      if (upper === "TRUE") return { kind: "bool", code: "true" };
      if (upper === "FALSE") return { kind: "bool", code: "false" };
      let col = t.text.toLowerCase();
      col = ALIASES[col] ?? col;
      if (!(col in COLUMN_GLSL)) fail(`unknown column "${t.text}"`, t);
      used.set(col, (used.get(col) ?? 0) + 1);
      return { kind: "num", code: `c_${col}`, col };
    }
    return fail(t.kind === "eof" ? "unexpected end of query" : `unexpected "${t.text}"`, t);
  };

  let body = "true";
  if (peek().kind !== "eof") {
    const t = peek();
    const e = or();
    if (peek().kind !== "eof") fail(`unexpected "${peek().text}"`);
    body = want(e, "bool", t);
  }
  return { body, columns: [...used].filter(([, k]) => k > 0).map(([c]) => c), hoisted };
}
