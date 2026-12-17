import "./style.css";
import { Renderer, type Style } from "./renderer";
import type { Web, Selection } from "./build";
import type { Request } from "./worker";
import { COLUMNS, QueryError } from "./query";
import { ShaderError } from "./gl";
import { fromSG, type Frame, type Vec3 } from "./coords";
import { loadCatalogue, type CatalogueKind, type RedshiftFrame } from "./catalogues";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (id: string) => Number($<HTMLInputElement>(id).value);

const FILAMENT_STYLES = {
  red: { colour: [0.85, 0.25, 0.1] as Vec3, width: [0.4, 1.6] as [number, number], alpha: [0.5, 1] as [number, number] },
  white: { colour: [1, 1, 1] as Vec3, width: [0.3, 2.7] as [number, number], alpha: [0.75, 0.75] as [number, number] },
};

const QUERY_PRESETS: [string, string][] = [
  ["Everything", ""],
  ["Shell, 20–60 h⁻¹Mpc", "dist BETWEEN 20 AND 60"],
  ["Supergalactic slab, |SGZ| < 5", "ABS(sgz) < 5"],
  ["Perseus–Pisces shell, 40–70 h⁻¹Mpc", "dist BETWEEN 40 AND 70"],
  ["Catalogues only, within 80 h⁻¹Mpc", "type IN ('galaxy', 'abell') AND dist < 80"],
  ["Cone towards Fornax, 20°", "CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 54.62, -35.45, 20)) = 1\n  AND dist < 40"],
  ["Microscopium void, r = 35 h⁻¹Mpc", "POWER(sgx + 20, 2) + POWER(sgy, 2) + POWER(sgz - 30, 2) < POWER(35, 2)"],
  ["Thick walls and everything else", "type <> 'wall' OR qmeasure > 4"],
  ["Outside the zone of avoidance", "SELECT * FROM web\nWHERE dist BETWEEN 10 AND 50\n  AND glat NOT BETWEEN -10 AND 10"],
];

const SKY_PRESETS: [string, number, number][] = [
  ["Virgo", 187.70, 12.39], ["Fornax", 54.62, -35.45], ["Perseus", 49.95, 41.51],
  ["Coma", 194.95, 27.98], ["Centaurus", 192.20, -41.31],
];

const style: Style = {
  wallPalette: 0, densityRange: [5, 10], distanceRange: [10, 60], wallOpacity: 1, minWall: 0, showWalls: true,
  filamentColour: FILAMENT_STYLES.white.colour, filamentRange: [2, 150], filamentWidth: FILAMENT_STYLES.white.width,
  filamentAlpha: FILAMENT_STYLES.white.alpha, minFilament: 0, showFilaments: true,
  nodeSize: [2, 2.5, 10], nodeWorld: 0.2, nodesOnTop: false, nodeColour: [0.9, 0.1, 0.15, 0.9], showNodes: true, showGrid: true,
  background: [0.043, 0.051, 0.071],
  showGalaxies: false, showAbell: false, showLandmarks: true, labelAbell: true, labelGalaxies: true, galaxyLabelK: 8,
  redshiftFrame: "local_group", markerScale: 1, depthCue: 0.6, wallShading: 0.5,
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

function readStyle() {
  const dq = renderer.dq;
  style.showWalls = $<HTMLInputElement>("show-walls").checked;
  style.wallPalette = Number($<HTMLSelectElement>("wall-palette").value) as Style["wallPalette"];
  style.densityRange = [num("dens-lo"), num("dens-hi")];
  style.distanceRange = [num("dist-lo"), num("dist-hi")];
  style.wallOpacity = num("wall-opacity");
  style.minWall = num("min-wall");
  style.showFilaments = $<HTMLInputElement>("show-filaments").checked;
  const fs = FILAMENT_STYLES[$<HTMLSelectElement>("filament-style").value as keyof typeof FILAMENT_STYLES];
  const w = num("fil-width");
  style.filamentColour = fs.colour;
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
  // white stands out against the red–yellow walls; red goes with the classic blue look
  style.nodeColour = fs === FILAMENT_STYLES.red ? [0.9, 0.1, 0.15, 0.9] : [1, 1, 1, 0.9];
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
  $("dist-row").style.opacity = style.wallPalette === 1 ? "1" : "0.45";
  renderer.requestRender();
}
for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("#panel input, #panel select")) {
  if (el.id.startsWith("sky-") || el.id.startsWith("obs-") || el.id === "file" || el.id === "query-presets") continue;
  el.addEventListener("input", readStyle);
}

// ------------------------------------------------------------------ catalogues, loaded when first shown

const loading = new Map<CatalogueKind, Promise<void>>();
function ensureCatalogue(kind: CatalogueKind) {
  if (loading.has(kind)) return;
  const status = $(kind === "galaxy" ? "galaxy-status" : "abell-status");
  status.textContent = "loading…";
  loading.set(kind, loadCatalogue(kind).then(
    cat => { renderer.setCatalogue(kind, cat); status.textContent = `${cat.count.toLocaleString("en")}`; },
    err => { status.textContent = String(err.message ?? err); loading.delete(kind); },
  ));
}
$("show-galaxies").addEventListener("change", e => { if ((e.target as HTMLInputElement).checked) ensureCatalogue("galaxy"); });
$("show-abell").addEventListener("change", e => { if ((e.target as HTMLInputElement).checked) ensureCatalogue("abell"); });
renderer.labelCanvas = $<HTMLCanvasElement>("labels");

// ------------------------------------------------------------------ view mode, sky centre, observer

function setMode(mode: 0 | 1) {
  renderer.mode = mode;
  $("turntable-row").hidden = mode !== 0;
  $("mode-3d").classList.toggle("on", mode === 0);
  $("mode-sky").classList.toggle("on", mode === 1);
  $("sky-controls").hidden = mode !== 1;
  if (mode === 1) $<HTMLSelectElement>("wall-palette").value = "1";
  readStyle();
}
$("mode-3d").onclick = () => setMode(0);
$("mode-sky").onclick = () => setMode(1);

function showSkyCentre() {
  const frame = $<HTMLSelectElement>("sky-frame").value as Frame;
  const [lon, lat] = renderer.sky.centreIn(frame);
  $<HTMLInputElement>("sky-lon").value = lon.toFixed(2);
  $<HTMLInputElement>("sky-lat").value = lat.toFixed(2);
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
  Object.assign(renderer.sky, { frame, lon, lat });
  showSkyCentre();
});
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
  applyQuery();
});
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
  const t0 = performance.now();
  const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker = w;
  w.onmessage = (e: MessageEvent) => {
    const msg = e.data;
    switch (msg.kind) {
      case "progress": setProgress(`${file.name}: ${msg.message}…`); return;
      case "error": setProgress(`Could not read ${file.name}: ${msg.message}`, "error"); w.terminate(); return;
      case "done": {
        const web = msg.web as Web;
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
        if (msg.id === selecting) setProgress(`Selecting walls and filaments… ${Math.floor(100 * msg.fraction)}%`);
        return;
      case "selected": case "select-error": {
        if (msg.id !== selecting) return;
        selecting = 0;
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
  const dq = m.L && m.N ? m.L / m.N : 1;
  const observer: Vec3 = m.L && m.N
    ? [m.L / 2 - dq / 2, m.L / 2 - dq / 2, m.L / 2 - dq / 2]       // as in StructureFormation.jl's KIGEN chapters
    : [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  renderer.setObserver(observer);
  renderer.setWeb(web);
  renderer.orbit.target = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  renderer.orbit.distance = 1.1 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  // a large web drawn whole is a fog of thin walls: start with the thick ones, like web_scene
  $<HTMLInputElement>("min-wall").value = m.total.walls > 300_000 ? "4" : "0";
  showObserver();
  readStyle();
  loadMs = ms;
  showInfo(web, file);
}

function showInfo(web: Web, file: File) {
  const m = web.meta;
  const [lo, hi] = m.bounds;
  const dq = m.L && m.N ? m.L / m.N : 1;
  const of = (n: number, total: number) => (m.partial ? `${fmt(n)} of ${fmt(total)}` : fmt(n));
  const rows: [string, string][] = [
    ["file", `${file.name} (${(file.size / 1e6).toFixed(1)} MB)`],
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
    dt.textContent = k; dd.textContent = v;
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
  } else $("cursor").textContent = "drag: rotate · right/shift-drag: pan · wheel: zoom";
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (renderer.mode === 1) { renderer.sky.drag(dx, dy, r.width, r.height); showSkyCentre(); }
  else if (drag.button === 2 || drag.shift) renderer.orbit.pan(dx, dy, r.height);
  else renderer.orbit.rotate(dx, dy);
  renderer.requestRender();
});
canvas.addEventListener("wheel", e => {
  e.preventDefault();
  const f = Math.exp(e.deltaY * 0.0015);
  if (renderer.mode === 1) renderer.sky.zoom = Math.max(0.5, Math.min(200, renderer.sky.zoom / f));
  else renderer.orbit.zoom(f);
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

$("save-png").onclick = () => {
  renderer.render();
  canvas.toBlob(blob => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${fileName.replace(/\.vtp$/i, "") || "web"}${renderer.mode === 1 ? "_sky" : ""}.png`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
};
$("copy-view").onclick = async () => {
  const o = renderer.orbit, s = renderer.sky;
  const view = {
    file: fileName,
    mode: renderer.mode === 1 ? "sky" : "3d",
    observer: renderer.observer,
    orbit: { target: o.target, distance: o.distance, yaw_deg: (o.yaw * 180) / Math.PI, pitch_deg: (o.pitch * 180) / Math.PI, eye: o.eye() },
    sky: { frame: s.frame, lon: s.lon, lat: s.lat, zoom: s.zoom, centre_sg: s.basis()[2] },
    query: renderer.query,
    style,
  };
  await navigator.clipboard.writeText(JSON.stringify(view, null, 2));
  $("copy-view").textContent = "Copied";
  setTimeout(() => ($("copy-view").textContent = "Copy view JSON"), 1200);
};

// hooks for the smoke test
Object.assign(window, { cosmicWeb: { renderer, load, setMode, applyQuery, ensureCatalogue, readStyle, busy: () => selecting !== 0 } });
showSkyCentre();
readStyle();
