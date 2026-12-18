import "./style.css";
import { Renderer, type Style } from "./renderer";
import { Flat } from "./camera";
import type { Web, Selection } from "./build";
import type { Request } from "./worker";
import { COLUMNS, QueryError } from "./query";
import { ShaderError } from "./gl";
import { fromSG, toSG, type Frame, type Vec3 } from "./coords";
import { loadCatalogue, type CatalogueKind, type RedshiftFrame } from "./catalogues";
import { loadVoids, loadMinima } from "./voids";
import { CONE_FRAMES, builderQuery, parseBuilderQuery, resolveBuilder, DEFAULT_BUILDER, KINDS, type Builder, type Shape, type SlabMode, type Frame as ConeFrame, type Axis } from "./builder";
import { PALETTES, rampCss } from "./palettes";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (id: string) => Number($<HTMLInputElement>(id).value);

/** a colour input as RGB in [0, 1] */
const colour = (id: string): Vec3 => {
  const v = $<HTMLInputElement>(id).value;
  return [1, 3, 5].map(i => parseInt(v.slice(i, i + 2), 16) / 255) as Vec3;
};

/** The background of the view, dark or light (see themeChanged). */
const DARK_BACKGROUND: Vec3 = [0.043, 0.051, 0.071];
const LIGHT_BACKGROUND: Vec3 = [1, 1, 1];

// how width (px) and opacity of a filament grow with its cross-section: bold,
// or fine with opacity growing, as the red filaments of the thesis maps
const FILAMENT_STYLES = {
  bold: { width: [0.3, 2.7] as [number, number], alpha: [0.75, 0.75] as [number, number] },
  fine: { width: [0.4, 1.6] as [number, number], alpha: [0.5, 1] as [number, number] },
};

const QUERY_PRESETS: [string, string][] = [
  ["Everything", ""],
  ["Shell, 20–60 h⁻¹Mpc", "dist BETWEEN 20 AND 60"],
  ["Supergalactic slab, |SGZ| < 5", "ABS(sgz) < 5"],
  ["Perseus–Pisces shell, 40–70 h⁻¹Mpc", "dist BETWEEN 40 AND 70"],
  ["Catalogues only, within 80 h⁻¹Mpc", "dist BETWEEN 0 AND 80\n  AND type IN ('galaxy', 'abell')"],
  ["Cone towards Fornax, 20°", "CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 54.62, -35.45, 20)) = 1\n  AND dist < 40"],
  ["Microscopium void, r = 40 h⁻¹Mpc", "POWER(sgx + 20, 2) + POWER(sgy, 2) + POWER(sgz - 30, 2) < POWER(40, 2)"],
  ["Thick walls and everything else", "type <> 'wall' OR qmeasure > 4"],
  ["Outside the zone of avoidance", "SELECT * FROM web\nWHERE dist BETWEEN 10 AND 50\n  AND glat NOT BETWEEN -10 AND 10"],
];

const SKY_PRESETS: [string, number, number][] = [
  ["Virgo", 187.70, 12.39], ["Fornax", 54.62, -35.45], ["Perseus", 49.95, 41.51],
  ["Coma", 194.95, 27.98], ["Centaurus", 192.20, -41.31],
];

const style: Style = {
  wallColourBy: 0, wallPalette: 0, wallReverse: false, densityRange: [3, 7], distanceRange: [10, 60], wallOpacity: 1, minWall: 3, showWalls: true,
  filamentColour: [1, 1, 1], filamentRange: [2, 150], filamentWidth: FILAMENT_STYLES.bold.width,
  filamentAlpha: FILAMENT_STYLES.bold.alpha, minFilament: 5, showFilaments: true,
  nodeSize: [2, 2.5, 10], nodeWorld: 0.2, nodesOnTop: false, nodeColour: [1, 1, 1, 0.9], showNodes: true, showGrid: true,
  background: DARK_BACKGROUND, light: false,
  showGalaxies: false, showAbell: false, showLandmarks: true, labelAbell: true, labelGalaxies: true, galaxyLabelK: 8,
  redshiftFrame: "local_group", markerScale: 1,
  catalogueColour: { galaxy: [0.45, 0.8, 1], abell: [0.55, 1, 0.45] }, landmarkColour: [1, 1, 1], showVoids: false, voidColour: [0.8, 0.66, 1], voidOutlines: true, showMinima: false, minimaColour: [0.5, 0.85, 0.95], regionColour: [1, 0.85, 0.35], depthCue: 0.6, wallShading: 0.5,
};

const canvas = $<HTMLCanvasElement>("canvas");
let renderer: Renderer;
try {
  renderer = new Renderer(canvas, style);
} catch (e) {
  $("empty").innerHTML = `<p class="error">${(e as Error).message}</p>`;
  throw e;
}
let fileName = "";

// ------------------------------------------------------------------ style controls

// the palettes, by name (a saved view stores the name)
$<HTMLSelectElement>("wall-palette").append(...PALETTES.map(p => {
  const o = document.createElement("option");
  o.value = o.textContent = p.name;
  return o;
}));

// ---- light or dark background
//
// The background colour comes with the colours drawn on it: the grid, box and
// labels follow by themselves, and a colour picker still at the default of one
// background moves to the default of the other, so that white filaments
// become dark ones, while a colour of one's own choosing stays.

/** The default of each colour picker on a dark and on a light background. */
const THEME_COLOURS: Record<string, [string, string]> = {
  "filament-colour": ["#ffffff", "#262626"],
  "node-colour": ["#ffffff", "#1a1a1a"],
  "landmark-colour": ["#ffffff", "#000000"],
  "galaxy-colour": ["#73ccff", "#1f78b4"],
  "abell-colour": ["#8cff73", "#2a8a1e"],
  "void-colour": ["#cca8ff", "#7340c4"],
  "minima-colour": ["#80d9f2", "#13809c"],
  "region-colour": ["#ffd95a", "#c27c00"],
};
let theme = "dark";
function themeChanged() {
  const next = $<HTMLSelectElement>("theme").value;
  if (next === theme) return;
  const [from, to] = next === "light" ? [0, 1] : [1, 0];
  for (const [id, pair] of Object.entries(THEME_COLOURS)) {
    const el = $<HTMLInputElement>(id);
    if (el.value.toLowerCase() === pair[from]) el.value = pair[to];
  }
  theme = next;
}

function readStyle() {
  const dq = renderer.dq;
  themeChanged();
  style.light = $<HTMLSelectElement>("theme").value === "light";
  style.background = style.light ? LIGHT_BACKGROUND : DARK_BACKGROUND;
  document.querySelector("main")!.classList.toggle("light", style.light);
  style.showWalls = $<HTMLInputElement>("show-walls").checked;
  style.wallColourBy = Number($<HTMLSelectElement>("wall-colour-by").value) as Style["wallColourBy"];
  style.wallPalette = Math.max(0, $<HTMLSelectElement>("wall-palette").selectedIndex);
  style.wallReverse = $<HTMLInputElement>("wall-reverse").checked;
  $("wall-swatch").style.background = rampCss(style.wallPalette, style.wallReverse);
  style.densityRange = [num("dens-lo"), num("dens-hi")];
  style.distanceRange = [num("dist-lo"), num("dist-hi")];
  style.wallOpacity = num("wall-opacity");
  style.minWall = num("min-wall");
  style.showFilaments = $<HTMLInputElement>("show-filaments").checked;
  const fs = FILAMENT_STYLES[$<HTMLSelectElement>("filament-style").value as keyof typeof FILAMENT_STYLES];
  const w = num("fil-width");
  style.filamentColour = colour("filament-colour");
  style.filamentWidth = [fs.width[0] * w, fs.width[1] * w];
  style.filamentAlpha = fs.alpha;
  style.filamentRange = [num("fil-lo") * dq * dq, num("fil-hi") * dq * dq];
  style.minFilament = num("min-filament");
  style.showNodes = $<HTMLInputElement>("show-nodes").checked;
  const s = num("node-size");
  // marker sizes and colours of sky_scene and web_scene in StructureFormation.jl
  // in 3D, a sphere of a fifth of the Lagrangian radius (about the virial radius), at least 3 px across
  style.nodeSize = renderer.mode === 1 ? [2 * s, 2.5 * s, 10] : [3, 0, 1];
  style.nodeWorld = 0.2 * s;
  style.nodesOnTop = $<HTMLInputElement>("nodes-on-top").checked;
  style.nodeColour = [...colour("node-colour"), 0.9];
  style.catalogueColour = { galaxy: colour("galaxy-colour"), abell: colour("abell-colour") };
  style.landmarkColour = colour("landmark-colour");
  style.showVoids = $<HTMLInputElement>("show-voids").checked;
  style.voidColour = colour("void-colour");
  style.voidOutlines = $<HTMLInputElement>("void-outlines").checked;
  style.showMinima = $<HTMLInputElement>("show-minima").checked;
  style.minimaColour = colour("minima-colour");
  style.regionColour = colour("region-colour");
  style.showGrid = $<HTMLInputElement>("show-grid").checked;
  style.showGalaxies = $<HTMLInputElement>("show-galaxies").checked;
  style.showAbell = $<HTMLInputElement>("show-abell").checked;
  style.showLandmarks = $<HTMLInputElement>("show-landmarks").checked;
  style.labelAbell = $<HTMLInputElement>("label-abell").checked;
  style.labelGalaxies = $<HTMLInputElement>("label-galaxies").checked;
  style.galaxyLabelK = num("galaxy-label-k");
  style.redshiftFrame = $<HTMLSelectElement>("redshift-frame").value as RedshiftFrame;
  style.markerScale = num("marker-scale");
  style.depthCue = num("depth-cue");
  style.wallShading = num("wall-shading");
  $("dist-row").style.opacity = style.wallColourBy === 1 ? "1" : "0.45";
  renderer.requestRender();
}
for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#panel input, #panel select")) {
  if (el.id.startsWith("sky-") || el.id.startsWith("obs-") || el.id.startsWith("qb-") || el.id.startsWith("slab-") || el.id === "file" || el.id === "query-presets" || el.id.includes("view")) continue;
  el.addEventListener("input", readStyle);
}

// ------------------------------------------------------------------ catalogues, loaded when first shown

const loading = new Map<CatalogueKind, Promise<void>>();
function ensureCatalogue(kind: CatalogueKind) {
  if (loading.has(kind)) return;
  const status = $(kind === "galaxy" ? "galaxy-status" : "abell-status");
  status.textContent = "loading…";
  loading.set(kind, loadCatalogue(kind).then(
    cat => { renderer.setCatalogue(kind, cat); status.textContent = `${cat.count.toLocaleString("en")}`; namesLoaded(); },
    err => { status.textContent = String(err.message ?? err); loading.delete(kind); },
  ));
}
$("show-galaxies").addEventListener("change", e => { if ((e.target as HTMLInputElement).checked) ensureCatalogue("galaxy"); });
$("show-abell").addEventListener("change", e => { if ((e.target as HTMLInputElement).checked) ensureCatalogue("abell"); });

let voidsLoading: Promise<void> | null = null;
function ensureVoids() {
  if (voidsLoading) return;
  const status = $("void-status");
  status.textContent = "loading…";
  voidsLoading = loadVoids().then(
    cat => { renderer.setVoids(cat); status.textContent = `${cat.voids.length}`; namesLoaded(); },
    err => { status.textContent = String(err.message ?? err); voidsLoading = null; },
  );
}
$("show-voids").addEventListener("change", e => { if ((e.target as HTMLInputElement).checked) ensureVoids(); });

let minimaLoading: Promise<void> | null = null;
function ensureMinima() {
  if (minimaLoading) return;
  const status = $("minima-status");
  status.textContent = "loading…";
  minimaLoading = loadMinima().then(
    cat => { renderer.setMinima(cat); status.textContent = `${cat.minima.length}`; namesLoaded(); },
    err => { status.textContent = String(err.message ?? err); minimaLoading = null; },
  );
}
$("show-minima").addEventListener("change", e => { if ((e.target as HTMLInputElement).checked) ensureMinima(); });
renderer.labelCanvas = $<HTMLCanvasElement>("labels");

// ------------------------------------------------------------------ view mode, sky centre, observer

function setMode(mode: 0 | 1 | 2) {
  if (mode === 2 && !slab) mode = 0;
  renderer.mode = mode;
  $("turntable-row").hidden = mode !== 0;
  $("mode-3d").classList.toggle("on", mode === 0);
  $("mode-sky").classList.toggle("on", mode === 1);
  $("mode-slab").classList.toggle("on", mode === 2);
  $("sky-controls").hidden = mode !== 1;
  $("slab-controls").hidden = mode !== 2;
  if (mode === 2) { syncFlat(); showFlatControls(); }
  readStyle();
}
$("mode-3d").onclick = () => setMode(0);
$("mode-sky").onclick = () => setMode(1);
$("mode-slab").onclick = () => setMode(2);

// ---- the slab map follows the slab of the selection builder
//
// Its plane is the builder's slab, the last one if the selection is no longer
// a slab. When the plane moves along its normal (a new centre, or a new
// observer) the map keeps its pan and zoom; a new direction fits it afresh.

/** The slab's plane, n · P = offset with P relative to the observer. Slabs across SGY are seen from -SGY, as in the atlas. */
let slab: { normal: Vec3; offset: number } | null = null;
/** The plane in box coordinates the map was last put on, and whether it is seen from the back. */
let flatOn: { normal: Vec3; offset: number } | null = null;
let flatFlipped = false;

function builderSlab(b: Builder): { normal: Vec3; offset: number } | null {
  if (b.shape !== "slab") return null;
  if (b.slab.mode !== "axis") return { normal: [...b.slab.plane.normal] as Vec3, offset: b.slab.plane.offset };
  const k = ["sgx", "sgy", "sgz"].indexOf(b.slab.axis), s = k === 1 ? -1 : 1;
  const normal: Vec3 = [0, 0, 0];
  normal[k] = s;
  return { normal, offset: s * b.slab.centre };
}

/** Put the slab map on the current plane, keeping pan and zoom if only its offset changed. */
function syncFlat() {
  $<HTMLButtonElement>("mode-slab").disabled = !slab;
  if (!slab) return;
  const n = slab.normal, o = renderer.observer;
  const offset = slab.offset + n[0] * o[0] + n[1] * o[1] + n[2] * o[2];
  const f = renderer.flat;
  if (flatOn && flatOn.normal.every((x, k) => Math.abs(x - n[k]) < 1e-9)) {
    const shift = offset - flatOn.offset;
    if (shift !== 0) f.centre = [0, 1, 2].map(k => f.centre[k] + shift * n[k]) as Vec3;
  } else {
    if (renderer.mode !== 2) return;     // fitted when the map is shown, to the canvas it is shown on
    renderer.fitFlat(n, offset);
    if (flatFlipped) f.normal = [-n[0], -n[1], -n[2]];
    if (f.frame) f.frame = boxFrame();
    showFlatControls();
  }
  flatOn = { normal: [...n] as Vec3, offset };
  renderer.requestRender();
}
$("slab-flip").onclick = () => {
  const f = renderer.flat;
  flatFlipped = !flatFlipped;
  f.normal = [-f.normal[0], -f.normal[1], -f.normal[2]];
  renderer.requestRender();
};
$("slab-fit").onclick = () => {
  flatOn = null;
  syncFlat();
  if (renderer.flat.frame) renderer.flat.frame = boxFrame();
  showFlatControls();
};

// ---- the slab map's rotation and frame
//
// The frame's limits are kept along the map's right and up (u, v), relative
// to the observer; when those are SG axes they are shown, and typed, as SG
// coordinates.

/** Round a range outward to a step that suits its length. */
function roundRange(a: number, b: number): [number, number] {
  const step = b - a > 40 ? 5 : b - a > 8 ? 1 : 0.1;
  return [Math.floor(a / step) * step, Math.ceil(b / step) * step];
}

/** The frame around the box's section: the box's corners in map coordinates. */
function boxFrame(): { u: [number, number]; v: [number, number] } {
  const b = renderer.web?.meta.bounds, f = renderer.flat, o = renderer.observer;
  if (!b) return { u: [-50, 50], v: [-50, 50] };
  const us: number[] = [], vs: number[] = [];
  for (let i = 0; i < 8; i++) {
    const [u, v] = f.uv([i & 1 ? b[1][0] : b[0][0], i & 2 ? b[1][1] : b[0][1], i & 4 ? b[1][2] : b[0][2]], o);
    us.push(u); vs.push(v);
  }
  return { u: roundRange(Math.min(...us), Math.max(...us)), v: roundRange(Math.min(...vs), Math.max(...vs)) };
}

/** The frame around what the map shows now, inside the margins the frame will take. */
function viewFrame(): { u: [number, number]; v: [number, number] } {
  const f = renderer.flat, cw = canvas.clientWidth, ch = canvas.clientHeight, s = f.height / ch, M = Flat.MARGIN;
  const [uc, vc] = f.uv(f.centre, renderer.observer);
  return { u: roundRange(uc + (M.left - cw / 2) * s, uc + (cw / 2 - M.right) * s), v: roundRange(vc + (M.bottom - ch / 2) * s, vc + (ch / 2 - M.top) * s) };
}

const AXIS = ["SGX", "SGY", "SGZ"];
function showFlatControls() {
  const f = renderer.flat, axes = renderer.flatAxes();
  $<HTMLInputElement>("slab-roll").value = String(+f.roll.toFixed(1));
  $<HTMLInputElement>("slab-frame").checked = !!f.frame;
  $("slab-limits").hidden = !f.frame;
  if (!f.frame) return;
  (["u", "v"] as const).forEach((key, i) => {
    const lim = f.frame![key], ax = axes?.[i];
    const shown = ax && ax.sign < 0 ? [-lim[1], -lim[0]] : lim;
    $(`slab-${key}-name`).textContent = ax ? AXIS[ax.axis] : i ? "up" : "across";
    setNum(`slab-${key}0`, +shown[0].toFixed(2)); setNum(`slab-${key}1`, +shown[1].toFixed(2));
  });
}
function readFlatLimits() {
  const f = renderer.flat, axes = renderer.flatAxes();
  if (!f.frame) return;
  const frame = { ...f.frame };
  for (const [i, key] of [[0, "u"], [1, "v"]] as const) {
    const a = num(`slab-${key}0`), b = num(`slab-${key}1`), ax = axes?.[i];
    if (!(Number.isFinite(a) && Number.isFinite(b) && b > a)) return;
    frame[key] = ax && ax.sign < 0 ? [-b, -a] : [a, b];
  }
  f.frame = frame;
  renderer.requestRender();
}
for (const id of ["slab-u0", "slab-u1", "slab-v0", "slab-v1"]) $(id).addEventListener("change", readFlatLimits);
$("slab-frame").addEventListener("change", () => {
  // what is in view, but no more than the box's section
  const v = viewFrame(), b = boxFrame();
  const cut = (p: [number, number], q: [number, number]): [number, number] => (Math.max(p[0], q[0]) < Math.min(p[1], q[1]) ? [Math.max(p[0], q[0]), Math.min(p[1], q[1])] : p);
  renderer.flat.frame = $<HTMLInputElement>("slab-frame").checked ? { u: cut(v.u, b.u), v: cut(v.v, b.v) } : null;
  showFlatControls();
  renderer.requestRender();
});

/** Turn the slab map, about the middle of its frame, or of the view without one. */
function setFlatRoll(roll: number) {
  const f = renderer.flat, o = renderer.observer;
  const fr = f.frame;
  // without a frame the view turns about its centre; with one, the point in the frame's middle stays there
  const keep = fr ? (() => {
    const [r, u] = f.basis(), uc = (fr.u[0] + fr.u[1]) / 2, vc = (fr.v[0] + fr.v[1]) / 2;
    return [0, 1, 2].map(k => o[k] + uc * r[k] + vc * u[k]) as Vec3;
  })() : null;
  f.roll = wrapRoll(roll);
  if (fr && keep) {
    const [uc, vc] = f.uv(keep, o), hu = (fr.u[1] - fr.u[0]) / 2, hv = (fr.v[1] - fr.v[0]) / 2;
    f.frame = { u: [uc - hu, uc + hu], v: [vc - hv, vc + hv] };
  }
  showFlatControls();
  renderer.requestRender();
}
$("slab-roll").addEventListener("change", () => setFlatRoll(num("slab-roll") || 0));

function showSkyCentre() {
  const frame = $<HTMLSelectElement>("sky-frame").value as Frame;
  const [lon, lat] = renderer.sky.centreIn(frame);
  $<HTMLInputElement>("sky-lon").value = lon.toFixed(2);
  $<HTMLInputElement>("sky-lat").value = lat.toFixed(2);
  $<HTMLInputElement>("sky-roll").value = String(+renderer.sky.roll.toFixed(1));
}
function readSkyCentre() {
  renderer.sky.frame = $<HTMLSelectElement>("sky-frame").value as Frame;
  renderer.sky.lon = num("sky-lon");
  renderer.sky.lat = Math.max(-89.9, Math.min(89.9, num("sky-lat")));
  renderer.requestRender();
}
$("sky-frame").addEventListener("change", () => {
  const frame = $<HTMLSelectElement>("sky-frame").value as Frame;
  const [lon, lat] = renderer.sky.centreIn(frame);
  const up = renderer.sky.basis()[1];
  Object.assign(renderer.sky, { frame, lon, lat });
  renderer.sky.keepUp(up);                   // the map keeps its orientation; only the numbers change
  showSkyCentre();
  renderer.requestRender();
});
/** A roll in (-180, 180]. */
const wrapRoll = (a: number) => { const r = ((a % 360) + 360) % 360; return r > 180 ? r - 360 : r; };
$("sky-roll").addEventListener("change", () => {
  renderer.sky.roll = wrapRoll(num("sky-roll") || 0);
  showSkyCentre();
  renderer.requestRender();
});
$("sky-north-up").onclick = () => { renderer.sky.roll = 0; showSkyCentre(); renderer.requestRender(); };
$("sky-lon").addEventListener("change", readSkyCentre);
$("sky-lat").addEventListener("change", readSkyCentre);
for (const [name, ra, dec] of [["Whole sky", NaN, NaN] as [string, number, number], ...SKY_PRESETS]) {
  const b = document.createElement("button");
  b.textContent = name;
  b.onclick = () => {
    if (Number.isNaN(ra)) renderer.sky.zoom = 1;
    else Object.assign(renderer.sky, { frame: "equatorial", lon: ra, lat: dec, zoom: Math.max(renderer.sky.zoom, 3) });
    $<HTMLSelectElement>("sky-frame").value = renderer.sky.frame;
    showSkyCentre();
    renderer.requestRender();
  };
  $("sky-presets").append(b);
}

const showObserver = () => ["x", "y", "z"].forEach((c, k) => ($<HTMLInputElement>(`obs-${c}`).value = String(+renderer.observer[k].toFixed(3))));
for (const c of ["x", "y", "z"])
  $(`obs-${c}`).addEventListener("change", () => {
    renderer.setObserver([num("obs-x"), num("obs-y"), num("obs-z")]);
    syncFlat();
    if (overview) requestSelection();   // the selection is relative to the observer
  });

// ------------------------------------------------------------------ query

function applyQuery() {
  const q = $<HTMLTextAreaElement>("query").value;
  const err = $("query-error");
  try {
    renderer.setQuery(q);
    err.hidden = true;
    if (overview) requestSelection();
  } catch (e) {
    err.hidden = false;
    if (e instanceof QueryError) {
      const before = q.slice(0, e.position);
      const line = before.split("\n").length, col = e.position - before.lastIndexOf("\n");
      err.textContent = `line ${line}, column ${col}: ${e.message}`;
    } else if (e instanceof ShaderError) err.textContent = `shader: ${e.message}`;
    else err.textContent = String(e);
  }
}
$("apply").onclick = applyQuery;
$("query").addEventListener("keydown", e => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); applyQuery(); }
});
for (const [name, q] of QUERY_PRESETS) {
  const o = document.createElement("option");
  o.textContent = name;
  o.value = q;
  $("query-presets").append(o);
}
$("query-presets").addEventListener("change", e => {
  const sel = e.target as HTMLSelectElement;
  if (sel.selectedIndex === 0) return;
  $<HTMLTextAreaElement>("query").value = sel.value;
  sel.selectedIndex = 0;
  syncBuilder();
  applyQuery();
});

// ------------------------------------------------------------------ query builder
//
// The form writes the query; a query typed by hand is read back into the form
// when it has the form's shape, and marks the form "custom" otherwise. On a web
// that is loaded whole, a change applies at once; on a large file, where a
// selection streams the file for several seconds, it waits for Apply.

let builder: Builder = structuredClone(DEFAULT_BUILDER);
const numOrNull = (id: string) => { const v = $<HTMLInputElement>(id).value.trim(); return v === "" ? null : Number(v); };
const setNum = (id: string, v: number | null) => ($<HTMLInputElement>(id).value = v === null ? "" : String(v));

/** The names one can give for a point, without case or spaces, and "Abell 1656" for "A1656". */
const nameKey = (name: string) => name.toLowerCase().replace(/\s+/g, "").replace(/^abell(?=s?\d)/, "a");

/** Where a named object is, relative to the observer. */
function resolveName(name: string): Vec3 | null {
  const key = nameKey(name), o = renderer.observer;
  const m = renderer.markers().find(m => nameKey(m.name) === key);
  return m ? [m.position[0] - o[0], m.position[1] - o[1], m.position[2] - o[2]] : null;
}

/** Offer the names of the loaded catalogues in the point fields. */
function refreshMarkers() {
  const list = $("qb-markers"), seen = new Set<string>();
  list.replaceChildren(...renderer.markers().filter(m => !seen.has(m.name) && seen.add(m.name)).map(m => {
    const o = document.createElement("option");
    o.value = m.name;
    return o;
  }));
}

/** New names: offer them, and try again a point that was not known. */
function namesLoaded() {
  refreshMarkers();
  if ($("qb-status").classList.contains("error")) builderChanged();
  else syncBuilder();                            // a comment may name what is only now known
}

function showBuilder(b: Builder, custom: boolean, error: string | null = null) {
  $<HTMLSelectElement>("qb-shape").value = b.shape;
  const setText = (id: string, v: string) => { const el = $<HTMLInputElement>(id); if (el.value !== v) el.value = v; };
  setText("qb-sc", b.sphere.centre);
  setNum("qb-sr", b.sphere.radius);
  setNum("qb-dmin", b.shell.min); setNum("qb-dmax", b.shell.max);
  $<HTMLSelectElement>("qb-cframe").value = b.cone.frame;
  setText("qb-cdir", b.cone.towards); setNum("qb-crad", b.cone.radius);
  setNum("qb-cmin", b.cone.min); setNum("qb-cmax", b.cone.max);
  $<HTMLSelectElement>("qb-smode").value = b.slab.mode;
  b.slab.points.forEach((t, k) => setText(`qb-p${k + 1}`, t));
  setText("qb-p0", b.slab.point); setText("qb-normal", b.slab.normal);
  $<HTMLSelectElement>("qb-axis").value = b.slab.axis;
  setNum("qb-scentre", b.slab.centre); setNum("qb-shalf", b.slab.half);
  for (const k of KINDS) $<HTMLInputElement>(`qb-k-${k}`).checked = b.kinds.includes(k);
  for (const row of document.querySelectorAll<HTMLElement>("#builder .qb"))
    row.hidden = !row.dataset.shape!.split(" ").includes(b.shape) || (row.dataset.slab !== undefined && row.dataset.slab !== b.slab.mode);
  $("builder").classList.toggle("custom", custom);
  $("qb-status").textContent = error ?? (custom ? "custom query, see below" : "");
  $("qb-status").classList.toggle("error", error !== null);
  renderer.setRegion($<HTMLInputElement>("qb-outline").checked && !custom && error === null ? b : null);
  const plane = !custom && error === null ? builderSlab(b) : null;
  if (plane) { slab = plane; syncFlat(); }
}

function readBuilder(): Builder {
  return {
    shape: $<HTMLSelectElement>("qb-shape").value as Shape,
    sphere: { ...builder.sphere, centre: $<HTMLInputElement>("qb-sc").value, radius: num("qb-sr") },
    shell: { min: num("qb-dmin"), max: num("qb-dmax") },
    cone: { ...builder.cone, frame: $<HTMLSelectElement>("qb-cframe").value as ConeFrame, towards: $<HTMLInputElement>("qb-cdir").value,
            radius: num("qb-crad"), min: numOrNull("qb-cmin"), max: numOrNull("qb-cmax") },
    slab: {
      ...builder.slab, mode: $<HTMLSelectElement>("qb-smode").value as SlabMode,
      axis: $<HTMLSelectElement>("qb-axis").value as Axis, centre: num("qb-scentre"), half: num("qb-shalf"),
      points: [1, 2, 3].map(k => $<HTMLInputElement>(`qb-p${k}`).value) as [string, string, string],
      point: $<HTMLInputElement>("qb-p0").value, normal: $<HTMLInputElement>("qb-normal").value,
    },
    kinds: KINDS.filter(k => $<HTMLInputElement>(`qb-k-${k}`).checked),
  };
}

/** Read the query box into the form, or mark the form custom. */
function syncBuilder() {
  const parsed = parseBuilderQuery($<HTMLTextAreaElement>("query").value, builder, resolveName);
  if (parsed) builder = parsed;
  showBuilder(builder, !parsed);
}

let builderTimer = 0;
function builderChanged() {
  builder = readBuilder();
  if ([builder.sphere.radius, builder.shell.min, builder.shell.max, builder.cone.radius,
       builder.slab.centre, builder.slab.half].some(v => !Number.isFinite(v))) return;
  const error = resolveBuilder(builder, resolveName);
  showBuilder(builder, false, error);
  if (error !== null) return;                  // the query keeps its last good form
  $<HTMLTextAreaElement>("query").value = builderQuery(builder);
  clearTimeout(builderTimer);
  if (!overview) builderTimer = window.setTimeout(applyQuery, 250);   // a large file waits for Apply
}
// a new frame for the cone keeps its direction: convert the numbers (a name is looked up again)
$("qb-cframe").addEventListener("change", () => {
  const to = $<HTMLSelectElement>("qb-cframe").value as ConeFrame, el = $<HTMLInputElement>("qb-cdir");
  if (!/^\s*-?[\d.]+(?:e[-+]?\d+)?\s*[,;\s]\s*-?[\d.]+(?:e[-+]?\d+)?\s*$/i.test(el.value)) return;
  const v = toSG(CONE_FRAMES[builder.cone.frame], builder.cone.lon, builder.cone.lat);
  const [lon, lat] = fromSG(CONE_FRAMES[to], v);
  el.value = `${+(((lon % 360) + 360) % 360).toFixed(2)}, ${+lat.toFixed(2)}`;
});
for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#builder input, #builder select"))
  if (el.id !== "qb-outline" && el.id !== "region-colour") el.addEventListener(el instanceof HTMLSelectElement || el.type === "checkbox" ? "change" : "input", builderChanged);
$("query").addEventListener("input", syncBuilder);
refreshMarkers();
$("qb-outline").addEventListener("change", syncBuilder);   // only shows or hides the outline
// names come from the catalogues: load the small ones when a point is first typed
for (const el of document.querySelectorAll<HTMLInputElement>("#builder input.point"))
  el.addEventListener("focus", () => { ensureCatalogue("abell"); ensureVoids(); ensureMinima(); ensureCatalogue("galaxy"); }, { once: true });
syncBuilder();
for (const [name, text] of Object.entries(COLUMNS)) {
  const dt = document.createElement("dt"), dd = document.createElement("dd");
  dt.textContent = name;
  dd.textContent = text;
  $("columns").append(dt, dd);
}

// ------------------------------------------------------------------ loading

const fmt = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)} M` : n >= 1e4 ? `${(n / 1e3).toFixed(0)} k` : String(n));

/** Budget for the tables of a web; larger files are loaded a selection at a time. */
const MAX_BYTES = 1.5e9;
const limits = () => ({ maxRows: renderer.gl.getParameter(renderer.gl.MAX_TEXTURE_SIZE) as number, maxBytes: MAX_BYTES });

let worker: Worker | null = null;
let loadMs = 0;
/** The nodes of a file too large to draw whole; walls and filaments come with each selection. */
let overview: Web | null = null;
let selecting = 0;          // id of the selection being built, 0 if none
let selectAgain = false;    // the query or observer changed while building
let selectionId = 0;

/**
 * The loading cue over the view: a badge with a spinner and a progress bar
 * (indeterminate when `fraction` is null). With `stale`, the view behind it,
 * which still shows the previous selection, is dimmed.
 */
function showBusy(text: string, fraction: number | null, stale = false) {
  $("busy").hidden = false;
  $("busy-text").textContent = text;
  const bar = $("busy-bar");
  bar.parentElement!.classList.toggle("indeterminate", fraction === null);
  bar.style.width = fraction === null ? "" : `${(100 * fraction).toFixed(1)}%`;
  $("busy-pct").textContent = fraction === null ? "" : `${Math.floor(100 * fraction)}%`;
  document.querySelector("main")!.classList.toggle("stale", stale);
  $("apply").classList.toggle("working", stale);
}
function hideBusy() {
  $("busy").hidden = true;
  document.querySelector("main")!.classList.remove("stale");
  $("apply").classList.remove("working");
}

function setProgress(text: string, cls = "muted") {
  const progress = $("progress");
  progress.hidden = !text;
  progress.textContent = text;
  progress.className = cls;
}

function load(file: File) {
  worker?.terminate();
  overview = null; selecting = 0; selectAgain = false;
  setProgress(`Loading ${file.name}…`);
  showBusy(`Opening ${file.name}…`, null);
  const t0 = performance.now();
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker = w;
  w.onmessage = (e: MessageEvent) => {
    const msg = e.data;
    switch (msg.kind) {
      case "progress":
        setProgress(`${file.name}: ${msg.message}…`);
        showBusy(`${msg.message[0].toUpperCase()}${msg.message.slice(1)}…`, null);
        return;
      case "error": setProgress(`Could not read ${file.name}: ${msg.message}`, "error"); hideBusy(); w.terminate(); return;
      case "done": {
        const web = msg.web as Web;
        hideBusy();
        if (!web.meta.partial) w.terminate();
        try {
          show(web, file, performance.now() - t0);
          setProgress("");
        } catch (err) {
          setProgress((err as Error).message, "error");
          return;
        }
        if (web.meta.partial) {
          overview = web;
          if ($<HTMLTextAreaElement>("query").value.trim()) requestSelection();
          else setProgress(`This web is too large to draw whole (${fmt(web.meta.total.walls)} walls): `
            + `only the clusters are shown. Write a selection, e.g. dist < 40, and apply it to load the walls and filaments in it.`);
        }
        return;
      }
      case "select-progress":
        if (msg.id === selecting) {
          setProgress(`Selecting walls and filaments… ${Math.floor(100 * msg.fraction)}%`);
          showBusy("Loading walls and filaments…", msg.fraction, true);
        }
        return;
      case "selected": case "select-error": {
        if (msg.id !== selecting) return;
        selecting = 0;
        hideBusy();
        if (selectAgain) { selectAgain = false; requestSelection(); return; }
        if (msg.kind === "select-error") { setProgress(msg.message, "error"); return; }
        showSelection(msg.selection as Selection, file);
        setProgress("");
        return;
      }
    }
  };
  w.postMessage({ kind: "open", file, ...limits() } satisfies Request);
}

/** Ask the worker for the walls and filaments of the current query; the latest request wins. */
function requestSelection() {
  if (!worker || !overview) return;
  if (selecting) { selectAgain = true; return; }
  selecting = ++selectionId;
  setProgress("Selecting walls and filaments…");
  showBusy("Loading walls and filaments…", 0, true);
  worker.postMessage({
    kind: "select", id: selecting, query: renderer.query, observer: renderer.observer, ...limits(),
  } satisfies Request);
}

function showSelection(sel: Selection, file: File) {
  if (!overview) return;
  const web: Web = {
    ...overview,
    points: sel.points, triangles: sel.triangles, faces: sel.faces, filaments: sel.filaments,
    meta: { ...overview.meta, walls: sel.walls, measureRanges: { ...overview.meta.measureRanges, ...sel.measureRanges } },
  };
  renderer.setWeb(web);
  showInfo(web, file);
}

function show(web: Web, file: File, ms: number) {
  fileName = file.name;
  const m = web.meta;
  const [lo, hi] = m.bounds;
  renderer.setWeb(web);
  renderer.setObserver(renderer.localGroup);   // at L/2 - Δq/2, as in StructureFormation.jl's KIGEN chapters
  flatOn = null;                                // a new box: fit the slab map afresh
  syncFlat();
  renderer.orbit.target = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  renderer.orbit.distance = 1.1 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  showObserver();
  readStyle();
  loadMs = ms;
  showInfo(web, file);
}

/** A link to the landing page of a DOI. */
function doiLink(doi: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.href = `https://doi.org/${encodeURI(doi.replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:)/i, ""))}`;
  a.textContent = doi;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

function showInfo(web: Web, file: File) {
  const m = web.meta;
  const [lo, hi] = m.bounds;
  const dq = m.L && m.N ? m.L / m.N : 1;
  const of = (n: number, total: number) => (m.partial ? `${fmt(n)} of ${fmt(total)}` : fmt(n));
  const rows: [string, string][] = [
    ["file", `${file.name} (${(file.size / 1e6).toFixed(1)} MB)`],
    ...(m.doi ? [["DOI", m.doi] as [string, string]] : []),
    ["walls", `${of(m.walls, m.total.walls)} (${fmt(web.triangles.count)} triangles)`],
    [m.partial ? "segments" : "filaments", fmt(web.filaments.count)],
    ["nodes", fmt(web.nodes.count)],
    ["box", m.L ? `L = ${m.L} h⁻¹Mpc, N = ${m.N}, Δq = ${dq.toFixed(3)}` : "no L, N in the file"],
    ["time", m.time !== null ? String(+m.time.toFixed(4)) : "–"],
    ["extent", lo.map((v, k) => `${v.toFixed(1)}…${hi[k].toFixed(1)}`).join(", ")],
  ];
  if (m.partial) rows.push(["loaded", "all clusters; walls and filaments of the selection only"]);
  rows.push(["loaded in", `${(loadMs / 1000).toFixed(1)} s`]);
  const info = $("info");
  info.replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = k;
    if (k === "DOI") dd.append(doiLink(v)); else dd.textContent = v;
    return [dt, dd];
  }));
  info.hidden = false;
  $("empty").hidden = true;
  $("timing").textContent = `${fmt(web.triangles.count)} triangles · ${fmt(web.filaments.count)} filament segments`;
}

$<HTMLInputElement>("file").addEventListener("change", e => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) load(f);
});
let dragDepth = 0;
window.addEventListener("dragenter", e => { e.preventDefault(); dragDepth++; document.body.classList.add("dragging"); });
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
window.addEventListener("dragover", e => e.preventDefault());
window.addEventListener("drop", e => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dragging");
  const f = e.dataTransfer?.files[0];
  if (f) load(f);
});

// ------------------------------------------------------------------ pointer

let drag: { x: number; y: number; button: number; shift: boolean } | null = null;
canvas.addEventListener("contextmenu", e => e.preventDefault());
canvas.addEventListener("pointerdown", e => {
  canvas.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey };
});
canvas.addEventListener("pointerup", () => (drag = null));
canvas.addEventListener("pointermove", e => {
  const r = canvas.getBoundingClientRect();
  if (renderer.mode === 1) {
    const d = renderer.sky.direction(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
    if (d) {
      const [ra, dec] = fromSG("equatorial", d), [l, b] = fromSG("galactic", d), [sgl, sgb] = fromSG("supergalactic", d);
      $("cursor").textContent = `RA ${ra.toFixed(2)}°  Dec ${dec.toFixed(2)}°   l ${l.toFixed(2)}°  b ${b.toFixed(2)}°   SGL ${sgl.toFixed(2)}°  SGB ${sgb.toFixed(2)}°`;
    } else $("cursor").textContent = "";
  } else if (renderer.mode === 2) {
    const p = renderer.flat.point(e.clientX - r.left, e.clientY - r.top, r.width, r.height), o = renderer.observer;
    $("cursor").textContent = `SGX ${(p[0] - o[0]).toFixed(1)}  SGY ${(p[1] - o[1]).toFixed(1)}  SGZ ${(p[2] - o[2]).toFixed(1)} h⁻¹Mpc from the observer, in the middle of the slab · drag: pan · wheel: zoom`;
  } else $("cursor").textContent = "drag: rotate · right/shift-drag: pan · wheel: zoom";
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (renderer.mode === 1 && (drag.button === 2 || drag.shift)) {
    // turn the map about its centre with the pointer: the angle swept around the middle of the canvas
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const swept = Math.atan2(e.clientY - cy, e.clientX - cx) - Math.atan2(e.clientY - dy - cy, e.clientX - dx - cx);
    renderer.sky.roll = wrapRoll(renderer.sky.roll - (swept * 180) / Math.PI);
    showSkyCentre();
  } else if (renderer.mode === 1) { renderer.sky.drag(dx, dy, r.width, r.height); showSkyCentre(); }
  else if (renderer.mode === 2 && (drag.button === 2 || drag.shift)) {
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const swept = Math.atan2(e.clientY - cy, e.clientX - cx) - Math.atan2(e.clientY - dy - cy, e.clientX - dx - cx);
    setFlatRoll(renderer.flat.roll - (swept * 180) / Math.PI);
  } else if (renderer.mode === 2) {
    const fl = renderer.flat;
    if (fl.frame) {
      // with a frame, a drag moves its limits
      const s = fl.height / r.height;
      fl.frame = { u: [fl.frame.u[0] - dx * s, fl.frame.u[1] - dx * s], v: [fl.frame.v[0] + dy * s, fl.frame.v[1] + dy * s] };
      showFlatControls();
    } else fl.pan(dx, dy, r.height);
  }
  else if (drag.button === 2 || drag.shift) renderer.orbit.pan(dx, dy, r.height);
  else renderer.orbit.rotate(dx, dy);
  renderer.requestRender();
});
canvas.addEventListener("wheel", e => {
  e.preventDefault();
  const f = Math.exp(e.deltaY * 0.0015);
  if (renderer.mode === 1) renderer.sky.zoom = Math.max(0.5, Math.min(200, renderer.sky.zoom / f));
  else if (renderer.mode === 2) {
    // zoom about the pointer: the point under it stays put
    const r = canvas.getBoundingClientRect(), fl = renderer.flat;
    const before = fl.point(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
    if (fl.frame) {
      // with a frame, its limits close in on the point under the pointer
      const [pu, pv] = fl.uv(before, renderer.observer), fr = fl.frame;
      fl.frame = { u: [pu + (fr.u[0] - pu) * f, pu + (fr.u[1] - pu) * f], v: [pv + (fr.v[0] - pv) * f, pv + (fr.v[1] - pv) * f] };
      showFlatControls();
    } else {
      fl.zoom(f);
      const after = fl.point(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
      fl.centre = [0, 1, 2].map(k => fl.centre[k] + before[k] - after[k]) as Vec3;
    }
  } else renderer.orbit.zoom(f);
  renderer.requestRender();
}, { passive: false });
canvas.addEventListener("dblclick", e => {
  if (renderer.mode !== 1) return;
  const r = canvas.getBoundingClientRect();
  const d = renderer.sky.direction(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
  if (!d) return;
  [renderer.sky.lon, renderer.sky.lat] = fromSG(renderer.sky.frame, d);
  showSkyCentre();
  renderer.requestRender();
});
new ResizeObserver(() => renderer.requestRender()).observe(canvas);

// ------------------------------------------------------------------ turntable

// Motion parallax, the strongest depth cue for dense 3D data: turn the camera
// about SGZ, one turn a minute, pausing while the view is dragged.
const TURN_RATE = (2 * Math.PI) / 60;   // rad/s
let turnLast = 0;
function turn(now: number) {
  const on = $<HTMLInputElement>("turntable").checked && renderer.mode === 0;
  if (!on) { turnLast = 0; return; }
  if (turnLast && !drag) {
    renderer.orbit.yaw += TURN_RATE * Math.min(0.25, (now - turnLast) / 1000);
    renderer.requestRender();
  }
  turnLast = now;
  requestAnimationFrame(turn);
}
$("turntable").addEventListener("change", () => requestAnimationFrame(turn));
$("mode-3d").addEventListener("click", () => requestAnimationFrame(turn));

// ------------------------------------------------------------------ export

/**
 * The view as an image, cut to what the view shows (the sky map's ellipse, the
 * slab map's frame or data). With the decorations: the web and the labels'
 * layer, on the background. Without: the web alone, with the background made
 * transparent. It is drawn on black and on white; as all that is drawn is
 * blended linearly over the background, a pixel that comes out b on black and
 * w on white has opacity 1 - (w - b) and colour b / opacity.
 */
function exportImage(decorations: boolean): HTMLCanvasElement {
  const r = renderer.exportRect(decorations);
  const k = canvas.width / Math.max(1, canvas.clientWidth);           // device pixels per CSS pixel
  const x = Math.round(r.x0 * k), y = Math.round(r.y0 * k);
  const w = Math.max(1, Math.round((r.x1 - r.x0) * k)), h = Math.max(1, Math.round((r.y1 - r.y0) * k));
  const out = document.createElement("canvas");
  out.width = w; out.height = h;
  const ctx = out.getContext("2d", { willReadFrequently: !decorations })!;
  if (decorations) {
    renderer.render();
    ctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
    ctx.drawImage($<HTMLCanvasElement>("labels"), x, y, w, h, 0, 0, w, h);
    return out;
  }
  const shot = (bg: Vec3) => {
    renderer.backgroundOverride = bg;
    renderer.render();
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  };
  try {
    const black = shot([0, 0, 0]), white = shot([1, 1, 1]);
    const b = black.data, wh = white.data;
    for (let i = 0; i < b.length; i += 4) {
      const a = 1 - (wh[i] - b[i] + wh[i + 1] - b[i + 1] + wh[i + 2] - b[i + 2]) / (3 * 255);
      if (a <= 1 / 255) { b[i] = b[i + 1] = b[i + 2] = b[i + 3] = 0; continue; }
      for (let c = 0; c < 3; c++) b[i + c] = Math.min(255, Math.round(b[i + c] / a));
      b[i + 3] = Math.round(255 * Math.min(1, a));
    }
    ctx.putImageData(black, 0, 0);
  } finally {
    renderer.backgroundOverride = null;
    renderer.render();
  }
  return out;
}

$("save-png").onclick = () => {
  exportImage($<HTMLInputElement>("export-decorations").checked).toBlob(blob => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${fileName.replace(/\.vtp$/i, "") || "web"}${["", "_sky", "_slab"][renderer.mode]}.png`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
};
$("copy-view").onclick = async () => {
  const o = renderer.orbit, s = renderer.sky;
  const view = {
    file: fileName,
    doi: renderer.web?.meta.doi ?? null,
    mode: ["3d", "sky", "slab"][renderer.mode],
    observer: renderer.observer,
    orbit: { target: o.target, distance: o.distance, yaw_deg: (o.yaw * 180) / Math.PI, pitch_deg: (o.pitch * 180) / Math.PI, eye: o.eye() },
    sky: { frame: s.frame, lon: s.lon, lat: s.lat, zoom: s.zoom, roll_deg: s.roll, centre_sg: s.basis()[2], up_sg: s.basis()[1] },
    slab_map: { normal: renderer.flat.normal, centre: renderer.flat.centre, height: renderer.flat.height, roll_deg: renderer.flat.roll,
                right_up: renderer.flat.basis().slice(0, 2), frame_uv: renderer.flat.frame },
    query: renderer.query,
    style,
  };
  await navigator.clipboard.writeText(JSON.stringify(view, null, 2));
  $("copy-view").textContent = "Copied";
  setTimeout(() => ($("copy-view").textContent = "Copy view JSON"), 1200);
};

// ------------------------------------------------------------------ saved views

// A view is every control of the panel, the observer and both cameras. Views
// are kept in localStorage by name, and can be downloaded and opened as files.
const VIEWS_KEY = "cosmic-web-viewer.views";

interface SavedView {
  app: "cosmic-web-viewer";
  version: 1;
  name: string;
  /**
   * A style holds only the controls of the look (`data-style` in the panel),
   * and the camera if `camera`; loading it leaves the data, the selection and
   * the observer as they are. A view, the default, holds everything.
   */
  kind?: "view" | "style";
  camera?: boolean;
  saved: string;
  mode: 0 | 1 | 2;
  observer: Vec3;
  orbit: { target: Vec3; distance: number; yaw: number; pitch: number };
  sky: { frame: Frame; lon: number; lat: number; zoom: number; roll?: number };
  /** the slab map: its plane comes with the selection; this is where it looks and from which side */
  flat?: { centre: Vec3; height: number; flipped: boolean; roll?: number; frame?: { u: [number, number]; v: [number, number] } | null };
  controls: Record<string, string | boolean>;
  /** The data set the view was made of: with a DOI, the view can be reproduced from the published file */
  data?: { file: string; doi: string | null };
}

/** Controls that are not settings: the file, the menus of examples and views, and those kept outside `controls`. */
const notSetting = (id: string) =>
  !id || ["file", "query-presets", "view-name", "saved-views", "view-file", "view-style-only", "view-camera"].includes(id) || id.startsWith("obs-") || id.startsWith("sky-") ||
  id.startsWith("slab-") ||   // the slab map's settings are kept with its camera
  id.startsWith("qb-");   // the builder is redone from the query

function panelControls() {
  return [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("#panel input, #panel select, #panel textarea")]
    .filter(el => !notSetting(el.id));
}

/** A control of the look: in a section marked `data-style`, or marked itself. */
const isStyle = (el: Element) => el.hasAttribute("data-style") || el.closest("section[data-style]") !== null;

function captureView(name: string, kind: "view" | "style" = "view", camera = true): SavedView {
  const o = renderer.orbit, s = renderer.sky;
  const controls: SavedView["controls"] = {};
  for (const el of panelControls())
    if (kind === "view" || isStyle(el)) controls[el.id] = el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked : el.value;
  const style = kind === "style" ? { kind, camera } : {};
  return {
    app: "cosmic-web-viewer", version: 1, name, saved: new Date().toISOString(), ...style,
    mode: renderer.mode, observer: [...renderer.observer] as Vec3,
    orbit: { target: [...o.target] as Vec3, distance: o.distance, yaw: o.yaw, pitch: o.pitch },
    sky: { frame: s.frame, lon: s.lon, lat: s.lat, zoom: s.zoom, roll: s.roll },
    flat: { centre: [...renderer.flat.centre] as Vec3, height: renderer.flat.height, flipped: flatFlipped, roll: renderer.flat.roll, frame: renderer.flat.frame },
    controls,
    data: renderer.web && kind === "view" ? { file: fileName, doi: renderer.web.meta.doi } : undefined,
  };
}

/** A note when a view was saved for another data set than the one open now; null if it matches. */
function dataNote(v: SavedView): HTMLElement | null {
  if (!v.data) return null;
  const open = renderer.web ? { file: fileName, doi: renderer.web.meta.doi } : null;
  const same = open && (v.data.doi && open.doi ? v.data.doi === open.doi : v.data.file === open.file);
  if (same) return null;
  const p = document.createElement("span");
  p.append(`This view was made of ${v.data.file}`);
  if (v.data.doi) p.append(" (", doiLink(v.data.doi), ")");
  p.append(open ? `, not of the open ${open.file}.` : "; open that file to see it.");
  return p;
}

function checkView(v: unknown): SavedView {
  const x = v as SavedView;
  if (!x || x.app !== "cosmic-web-viewer" || x.version !== 1 || typeof x.controls !== "object")
    throw new Error("not a view saved by this viewer");
  return x;
}

/** Views saved before colour and palette were split had one menu: 0 red–yellow, 1 distance, 2 classic blue, 3 thesis. */
function migrateControls(c: SavedView["controls"]): SavedView["controls"] {
  if (!("theme" in c)) c = { ...c, theme: "dark" };   // views from before the light background
  const old = c["wall-palette"];
  if (typeof old !== "string" || !/^[0-3]$/.test(old) || "wall-colour-by" in c) return c;
  const [by, palette] = ([["0", "red–yellow"], ["1", "rainbow"], ["0", "classic blue"], ["0", "thesis (for print)"]] as const)[Number(old)];
  return { ...c, "wall-colour-by": by, "wall-palette": palette, "wall-reverse": false };
}

/** Apply a style: its controls, and its camera if it has one; the data, selection and observer stay. */
function applyStyle(v: SavedView) {
  const controls = migrateControls(v.controls);
  for (const [id, value] of Object.entries(controls)) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (!el || notSetting(id) || !isStyle(el)) continue;
    if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = !!value;
    else el.value = String(value);
  }
  theme = $<HTMLSelectElement>("theme").value;
  if (v.camera) {
    Object.assign(renderer.orbit, { target: [...v.orbit.target], distance: v.orbit.distance, yaw: v.orbit.yaw, pitch: v.orbit.pitch });
    Object.assign(renderer.sky, { roll: 0 }, v.sky);   // views from before the roll have north up
    $<HTMLSelectElement>("sky-frame").value = v.sky.frame;
    showSkyCentre();
    if (v.flat && slab) {
      // the extent and side of the slab map, on the plane of this selection
      flatFlipped = v.flat.flipped;
      const f = renderer.flat, n = slab.normal, o = renderer.observer, offset = slab.offset + n[0] * o[0] + n[1] * o[1] + n[2] * o[2];
      if (!flatOn) renderer.fitFlat(n, offset);
      const off = n[0] * v.flat.centre[0] + n[1] * v.flat.centre[1] + n[2] * v.flat.centre[2] - offset;
      Object.assign(f, { centre: v.flat.centre.map((x, k) => x - off * n[k]), height: v.flat.height, normal: flatFlipped ? [-n[0], -n[1], -n[2]] : n,
                         roll: v.flat.roll ?? 0, frame: v.flat.frame ?? null });
      showFlatControls();
      flatOn = { normal: [...n] as Vec3, offset };
    }
    setMode(v.mode);
  }
  readStyle();
  if ($<HTMLInputElement>("show-galaxies").checked) ensureCatalogue("galaxy");
  if ($<HTMLInputElement>("show-abell").checked) ensureCatalogue("abell");
  if ($<HTMLInputElement>("show-voids").checked) ensureVoids();
  if ($<HTMLInputElement>("show-minima").checked) ensureMinima();
}

function applyView(v: SavedView) {
  if (v.kind === "style") { applyStyle(v); return; }
  v = { ...v, controls: migrateControls(v.controls) };
  setMode(v.mode);
  for (const [id, value] of Object.entries(v.controls)) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
    if (!el || notSetting(id)) continue;
    if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = !!value;
    else el.value = String(value);
  }
  theme = $<HTMLSelectElement>("theme").value;   // the view's colours are its own: do not move them to the theme's defaults
  Object.assign(renderer.orbit, { target: [...v.orbit.target], distance: v.orbit.distance, yaw: v.orbit.yaw, pitch: v.orbit.pitch });
  Object.assign(renderer.sky, { roll: 0 }, v.sky);   // views from before the roll have north up
  $<HTMLSelectElement>("sky-frame").value = v.sky.frame;
  showSkyCentre();
  const moved = v.observer.some((x, k) => x !== renderer.observer[k]);
  if (moved) renderer.setObserver([...v.observer] as Vec3);
  showObserver();
  readStyle();
  if ($<HTMLInputElement>("show-galaxies").checked) ensureCatalogue("galaxy");
  if ($<HTMLInputElement>("show-abell").checked) ensureCatalogue("abell");
  if ($<HTMLInputElement>("show-voids").checked) ensureVoids();
  if ($<HTMLInputElement>("show-minima").checked) ensureMinima();
  if ($<HTMLInputElement>("turntable").checked) requestAnimationFrame(turn);
  // the selection: recompiled if it changed, and reloaded from a large file if it or the observer changed
  syncBuilder();
  // the slab map, on the plane of the view's selection
  if (v.flat && slab) {
    const n = slab.normal, o = renderer.observer, offset = slab.offset + n[0] * o[0] + n[1] * o[1] + n[2] * o[2];
    renderer.fitFlat(n, offset);
    flatFlipped = v.flat.flipped;
    Object.assign(renderer.flat, { centre: [...v.flat.centre], height: v.flat.height, normal: flatFlipped ? [-n[0], -n[1], -n[2]] : n,
                                   roll: v.flat.roll ?? 0, frame: v.flat.frame ?? null });
    showFlatControls();
    flatOn = { normal: [...n] as Vec3, offset };
  }
  if (v.mode === 2) setMode(2);
  if ($<HTMLTextAreaElement>("query").value !== renderer.query) applyQuery();
  else if (moved && overview) requestSelection();
}

function storedViews(): SavedView[] {
  try {
    const list = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(v => { try { checkView(v); return true; } catch { return false; } }) : [];
  } catch { return []; }
}

function storeViews(list: SavedView[]) {
  localStorage.setItem(VIEWS_KEY, JSON.stringify(list));
  listViews();
}

function listViews(select?: string) {
  const sel = $<HTMLSelectElement>("saved-views");
  const views = storedViews();
  sel.replaceChildren(...(views.length ? views : [null]).map(v => {
    const o = document.createElement("option");
    o.value = v?.name ?? "";
    o.textContent = v ? (v.kind === "style" ? `${v.name} (style${v.camera ? " and camera" : ""})` : v.name) : "no saved views";
    return o;
  }));
  if (select !== undefined) sel.value = select;
  for (const id of ["load-view", "delete-view"]) $<HTMLButtonElement>(id).disabled = views.length === 0;
}

function viewStatus(text: string, error = false, note: HTMLElement | null = null) {
  const el = $("view-status");
  el.textContent = text;
  if (note) el.append(" ", note);
  el.className = error ? "error" : "muted";
  el.hidden = !text;
}

/** What Save and Download keep: a view, or a style with or without the camera. */
const saveKind = (): ["view" | "style", boolean] =>
  $<HTMLInputElement>("view-style-only").checked ? ["style", $<HTMLInputElement>("view-camera").checked] : ["view", true];
$("view-style-only").addEventListener("change", () => {
  $<HTMLInputElement>("view-camera").disabled = !$<HTMLInputElement>("view-style-only").checked;
});

$("save-view").onclick = () => {
  const name = $<HTMLInputElement>("view-name").value.trim() || `view ${new Date().toLocaleString()}`;
  const list = storedViews();
  const i = list.findIndex(v => v.name === name);
  const view = captureView(name, ...saveKind());
  if (i >= 0) list[i] = view; else list.push(view);
  try {
    storeViews(list);
    listViews(name);
    viewStatus(i >= 0 ? `Replaced “${name}”.` : `Saved “${name}” in this browser.`);
  } catch (e) {
    viewStatus(`Could not save: ${(e as Error).message}. Use Download instead.`, true);
  }
};
$("load-view").onclick = () => {
  const name = $<HTMLSelectElement>("saved-views").value;
  const view = storedViews().find(v => v.name === name);
  if (!view) return;
  applyView(view);
  $<HTMLInputElement>("view-name").value = name;
  viewStatus(`Loaded “${name}”.`, false, dataNote(view));
};
$("delete-view").onclick = () => {
  const name = $<HTMLSelectElement>("saved-views").value;
  if (!name || !confirm(`Delete the saved view “${name}”?`)) return;
  storeViews(storedViews().filter(v => v.name !== name));
  viewStatus(`Deleted “${name}”.`);
};
$("download-view").onclick = () => {
  const name = $<HTMLInputElement>("view-name").value.trim() || "view";
  const blob = new Blob([JSON.stringify(captureView(name, ...saveKind()), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name.replace(/[^\w.-]+/g, "_")}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};
$("open-view").onclick = () => $<HTMLInputElement>("view-file").click();
$<HTMLInputElement>("view-file").addEventListener("change", async e => {
  const input = e.target as HTMLInputElement, f = input.files?.[0];
  input.value = "";
  if (!f) return;
  try {
    const view = checkView(JSON.parse(await f.text()));
    applyView(view);
    $<HTMLInputElement>("view-name").value = view.name;
    viewStatus(`Loaded “${view.name}” from ${f.name}. Save it to keep it in this browser.`, false, dataNote(view));
  } catch (err) {
    viewStatus(`Could not open ${f.name}: ${(err as Error).message}`, true);
  }
});
listViews();

// hooks for the smoke test
Object.assign(window, { cosmicWeb: { renderer, load, setMode, exportImage, applyQuery, ensureCatalogue, readStyle, busy: () => selecting !== 0, captureView, applyView } });
showSkyCentre();
readStyle();
