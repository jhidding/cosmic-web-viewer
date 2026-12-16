// A small ADQL subset, compiled to a GLSL predicate.
//
// Each cell of the web (node, filament, wall) is a row; the WHERE clause is
// evaluated per fragment, so geometric conditions on the position cut the
// structures exactly, like `select_items(...; by = :cut)` in Julia.
//
// Accepted: an optional `SELECT ... FROM ... WHERE` prefix; AND, OR, NOT;
// = <> != < <= > >=; [NOT] BETWEEN; [NOT] IN (...); + - * /; parentheses;
// numeric functions; and the ADQL geometry POINT, CIRCLE, CONTAINS, DISTANCE
// with the frames 'ICRS' (also 'FK5', 'J2000'), 'GALACTIC' and 'SUPERGALACTIC'.
// Strings compared with `type` are structure types: 'void', 'kurtoparabolic',
// 'wall', 'filament', 'cluster'.

import { TYPES } from "./build";

/** The columns, with a description for the help panel. */
export const COLUMNS: Record<string, string> = {
  sgx: "supergalactic x relative to the observer (h⁻¹Mpc); also x",
  sgy: "supergalactic y relative to the observer; also y",
  sgz: "supergalactic z relative to the observer; also z",
  dist: "distance to the observer (h⁻¹Mpc); also r",
  ra: "right ascension (deg, J2000)", dec: "declination (deg)",
  glon: "galactic longitude (deg)", glat: "galactic latitude (deg)",
  sgl: "supergalactic longitude (deg)", sgb: "supergalactic latitude (deg)",
  measure: "mass of a node (h⁻³Mpc³), area of a filament (ρₗ/ρᵤ, h⁻²Mpc²) or length of a wall (ρ_A/ρᵤ, h⁻¹Mpc)",
  qmeasure: "measure in lattice units (Δq³, Δq², Δq)",
  type: "structure type: 'void', 'kurtoparabolic', 'wall', 'filament', 'cluster'",
  dim: "dimension: 0 node, 1 filament, 2 wall",
};

const ALIASES: Record<string, string> = { x: "sgx", y: "sgy", z: "sgz", r: "dist", distance_to_observer: "dist" };

// the GLSL that defines each column, inside qSelect(pos, measure, type, dim)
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

const FRAMES: Record<string, number> = { ICRS: 0, FK5: 0, J2000: 0, GALACTIC: 1, SUPERGALACTIC: 2 };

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
`;

type Kind = "num" | "bool" | "point" | "circle" | "string";
interface Expr { kind: Kind; glsl: string; text?: string }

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

const num = (x: string): string => (/[.eE]/.test(x) ? x : x + ".0");

export interface Compiled { glsl: string; columns: string[] }

/** Compile an ADQL WHERE clause (or a full SELECT) into `bool qSelect(...)`. */
export function compileQuery(source: string): Compiled {
  let src = source.replace(/--[^\n]*/g, m => " ".repeat(m.length));
  let offset = 0;
  const sel = /^\s*select\b[\s\S]*?(\bwhere\b|$)/i.exec(src);
  if (sel) { offset = sel[0].length; src = " ".repeat(offset) + src.slice(offset); }
  const tokens = tokenize(src);
  let i = 0;
  const used = new Set<string>();
  const peek = () => tokens[i];
  const isKw = (kw: string) => peek().kind === "id" && peek().text.toUpperCase() === kw;
  const isOp = (op: string) => peek().kind === "op" && peek().text === op;
  const fail = (msg: string, t = peek()): never => { throw new QueryError(msg, t.pos); };
  const expectOp = (op: string) => { if (!isOp(op)) fail(`expected "${op}"`); i++; };
  const expectKw = (kw: string) => { if (!isKw(kw)) fail(`expected ${kw}`); i++; };
  const want = (e: Expr, kind: Kind, t: Token): string => {
    if (e.kind !== kind) fail(`expected a ${kind}, found a ${e.kind}`, t);
    return e.glsl;
  };

  // `type = 'wall'` and friends: strings become structure type codes
  const asNumber = (e: Expr, t: Token): string => {
    if (e.kind === "string") {
      const code = TYPES.indexOf(e.text!.toLowerCase() as (typeof TYPES)[number]);
      if (code < 0) fail(`unknown structure type '${e.text}'`, t);
      return `${code}.0`;
    }
    return want(e, "num", t);
  };

  const or = (): Expr => {
    let a = and();
    while (isKw("OR")) { const t = tokens[++i]; const b = and(); a = { kind: "bool", glsl: `(${want(a, "bool", t)} || ${want(b, "bool", t)})` }; }
    return a;
  };
  const and = (): Expr => {
    let a = not();
    while (isKw("AND")) { const t = tokens[++i]; const b = not(); a = { kind: "bool", glsl: `(${want(a, "bool", t)} && ${want(b, "bool", t)})` }; }
    return a;
  };
  const not = (): Expr => {
    if (isKw("NOT")) { const t = tokens[++i]; return { kind: "bool", glsl: `(!${want(not(), "bool", t)})` }; }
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
      return { kind: "bool", glsl: negate ? `(!${g})` : g };
    }
    if (isKw("IN")) {
      i++; expectOp("(");
      const x = asNumber(a, t0); const parts: string[] = [];
      do { parts.push(`${x} == ${asNumber(additive(), peek())}`); } while (isOp(",") && ++i);
      expectOp(")");
      const g = `(${parts.join(" || ")})`;
      return { kind: "bool", glsl: negate ? `(!${g})` : g };
    }
    if (peek().kind === "op" && ["=", "<>", "!=", "<", "<=", ">", ">="].includes(peek().text)) {
      const op = tokens[i++].text;
      const b = additive();
      const glslOp = op === "=" ? "==" : op === "<>" ? "!=" : op;
      return { kind: "bool", glsl: `(${asNumber(a, t0)} ${glslOp} ${asNumber(b, t)})` };
    }
    return a;
  };
  const additive = (): Expr => {
    let a = multiplicative();
    while (isOp("+") || isOp("-")) {
      const t = tokens[i++]; const b = multiplicative();
      a = { kind: "num", glsl: `(${want(a, "num", t)} ${t.text} ${want(b, "num", t)})` };
    }
    return a;
  };
  const multiplicative = (): Expr => {
    let a = unary();
    while (isOp("*") || isOp("/")) {
      const t = tokens[i++]; const b = unary();
      a = { kind: "num", glsl: `(${want(a, "num", t)} ${t.text} ${want(b, "num", t)})` };
    }
    return a;
  };
  const unary = (): Expr => {
    if (isOp("-")) { const t = tokens[i++]; return { kind: "num", glsl: `(-${want(unary(), "num", t)})` }; }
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
  const MATH1: Record<string, string> = {
    ABS: "abs", SQRT: "sqrt", EXP: "exp", LOG: "log", SIN: "sin", COS: "cos", TAN: "tan",
    ASIN: "asin", ACOS: "acos", ATAN: "atan", FLOOR: "floor", CEILING: "ceil", ROUND: "round",
    SIGN: "sign", DEGREES: "degrees", RADIANS: "radians", CBRT: "cbrt",
  };
  const call = (name: string, t: Token): Expr => {
    const a = args();
    const n = (k: number) => want(a[k].e, "num", a[k].t);
    const arity = (...ks: number[]) => { if (!ks.includes(a.length)) fail(`${name} takes ${ks.join(" or ")} arguments`, t); };
    if (name in MATH1) {
      arity(1);
      if (name === "CBRT") return { kind: "num", glsl: `(sign(${n(0)}) * pow(abs(${n(0)}), 1.0 / 3.0))` };
      return { kind: "num", glsl: `${MATH1[name]}(${n(0)})` };
    }
    switch (name) {
      case "LOG10": arity(1); return { kind: "num", glsl: `(log(${n(0)}) / log(10.0))` };
      case "POWER": arity(2); return { kind: "num", glsl: `pow(${n(0)}, ${n(1)})` };
      case "MOD": arity(2); return { kind: "num", glsl: `mod(${n(0)}, ${n(1)})` };
      case "ATAN2": arity(2); return { kind: "num", glsl: `atan(${n(0)}, ${n(1)})` };
      case "PI": arity(0); return { kind: "num", glsl: "3.141592653589793" };
      case "POINT":
        arity(3);
        return { kind: "point", glsl: `qPoint(${frame(a[0])}, ${n(1)}, ${n(2)})` };
      case "CIRCLE":
        arity(2, 4);
        if (a.length === 2) return { kind: "circle", glsl: `vec4(${want(a[0].e, "point", a[0].t)}, ${n(1)})` };
        return { kind: "circle", glsl: `vec4(qPoint(${frame(a[0])}, ${n(1)}, ${n(2)}), ${n(3)})` };
      case "DISTANCE":
        arity(2);
        return { kind: "num", glsl: `qAngle(${want(a[0].e, "point", a[0].t)}, ${want(a[1].e, "point", a[1].t)})` };
      case "CONTAINS": {
        arity(2);
        const c = want(a[1].e, "circle", a[1].t);
        return { kind: "num", glsl: `(qAngle(${want(a[0].e, "point", a[0].t)}, (${c}).xyz) <= (${c}).w ? 1.0 : 0.0)` };
      }
    }
    return fail(`unknown function ${name}`, t);
  };
  const primary = (): Expr => {
    const t = peek();
    if (t.kind === "num") { i++; return { kind: "num", glsl: num(t.text) }; }
    if (t.kind === "str") { i++; return { kind: "string", glsl: "", text: t.text }; }
    if (isOp("(")) { i++; const e = or(); expectOp(")"); return e; }
    if (t.kind === "id") {
      i++;
      const upper = t.text.toUpperCase();
      if (isOp("(")) return call(upper, t);
      if (upper === "TRUE") return { kind: "bool", glsl: "true" };
      if (upper === "FALSE") return { kind: "bool", glsl: "false" };
      let col = t.text.toLowerCase();
      col = ALIASES[col] ?? col;
      if (!(col in COLUMN_GLSL)) fail(`unknown column "${t.text}"`, t);
      used.add(col);
      return { kind: "num", glsl: `c_${col}` };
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
  const columns = [...used];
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
