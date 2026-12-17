// Reads a VTP file and builds the texture tables off the main thread.
//
// A file small enough to draw whole is read and built in one go. A larger one
// is kept open: the worker holds its points and sends the nodes at once, and
// builds the walls and filaments of each selection on request, streaming the
// cells from the file (see buildSelection).

import { VtpSource, type PolyData } from "./vtp";
import { buildWeb, buildSelection, SelectionTooLarge, TEX_WIDTH, type Web } from "./build";
import { compileQueryJs, isPositional } from "./query";
import type { Vec3 } from "./coords";

export type Request =
  | { kind: "open"; file: File; maxRows: number; maxBytes: number }
  | { kind: "select"; id: number; query: string; observer: Vec3; maxRows: number; maxBytes: number };

let src: VtpSource | null = null;
let P: Float32Array | null = null;          // all points of a partially loaded file
let scratch: { map: Uint32Array; seen: Uint8Array } | null = null;
let dq = 1;

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);
const buffers = (...tables: { data: Float32Array | Uint32Array }[]) => tables.map(t => t.data.buffer as ArrayBuffer);

/** Rough size of the tables for the whole file, from the header and the connectivity lengths. */
async function wholeSize(s: VtpSource) {
  const n = s.sizes;
  const conn = async (section: string) => { const a = s.find(section, "connectivity"); return a ? s.count(a) : 0; };
  const segments = (await conn("Lines")) - n.lines;
  const triangles = (await conn("Polys")) - 2 * n.polys;
  const texels = { points: n.points, triangles, faces: 2 * n.polys, filaments: 2 * segments, nodes: 2 * (await conn("Verts")) };
  return { texels, bytes: 16 * Object.values(texels).reduce((a, b) => a + b, 0) };
}

async function open(req: Extract<Request, { kind: "open" }>) {
  src = await VtpSource.open(req.file);
  P = null; scratch = null;
  const size = await wholeSize(src);
  const fits = Math.max(...Object.values(size.texels)) <= req.maxRows * TEX_WIDTH && size.bytes <= req.maxBytes;
  if (fits) {
    post({ kind: "progress", message: "reading the whole file" });
    const pd = await src.polyData();
    src = null;
    const web = buildWeb(pd, stage => post({ kind: "progress", message: `building ${stage}` }));
    post({ kind: "done", web }, buffers(web.points, web.triangles, web.faces, web.filaments, web.nodes));
    return;
  }

  // too large to draw whole: keep the points, send the nodes, wait for a selection
  post({ kind: "progress", message: `reading ${src.sizes.points.toLocaleString("en")} points` });
  P = await src.readFloat32(src.find("Points"));
  scratch = { map: new Uint32Array(P.length / 3), seen: new Uint8Array(P.length / 3) };
  const n = src.sizes;
  post({ kind: "progress", message: "reading nodes" });
  const vc = await src.readUint32(src.find("Verts", "connectivity"));
  const vo = await src.readUint32(src.find("Verts", "offsets"));
  // the nodes as a small PolyData of their own points; cell data of the verts only
  const points = new Float32Array(3 * vc.length);
  for (let i = 0; i < vc.length; i++) points.set(P.subarray(3 * vc[i], 3 * vc[i] + 3), 3 * i);
  const cellData: PolyData["cellData"] = {};
  for (const a of src.arrays)
    if (a.section === "CellData") cellData[a.name] = { data: await src.read(a, 0, n.verts * a.components), components: a.components };
  const empty = { connectivity: new Uint32Array(0), offsets: new Uint32Array(0) };
  const fieldData = await src.fieldData(), fieldStrings = await src.fieldStrings();
  const web: Web = buildWeb({
    points, verts: { connectivity: Uint32Array.from(vc.keys()), offsets: vo }, lines: empty, polys: empty,
    strips: 0, cellData, fieldData, fieldStrings,
  });
  // the extent of the whole web, not of the nodes
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3)
    for (let k = 0; k < 3; k++) { const v = P[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  web.meta.bounds = [lo, hi];
  web.meta.partial = true;
  web.meta.walls = 0;
  web.meta.total = { nodes: vc.length, filaments: n.lines, walls: n.polys };
  dq = web.meta.L && web.meta.N ? web.meta.L / web.meta.N : 1;
  post({ kind: "done", web }, buffers(web.points, web.triangles, web.faces, web.filaments, web.nodes));
}

async function select(req: Extract<Request, { kind: "select" }>) {
  if (!src || !P || !scratch) throw new Error("no partially loaded file to select from");
  const query = { keep: compileQueryJs(req.query, req.observer, dq), positional: isPositional(req.query) };
  let last = -1;
  const sel = await buildSelection(src, P, scratch, query, req, f => {
    const pct = Math.floor(100 * f);
    if (pct !== last) { last = pct; post({ kind: "select-progress", id: req.id, fraction: f }); }
  });
  post({ kind: "selected", id: req.id, selection: sel }, buffers(sel.points, sel.triangles, sel.faces, sel.filaments));
}

// one request at a time, in order: reads are asynchronous, so the handler would otherwise interleave
let queue = Promise.resolve();
self.onmessage = (e: MessageEvent<Request>) => {
  const req = e.data;
  queue = queue.then(async () => {
    try {
      if (req.kind === "open") await open(req);
      else await select(req);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      post(req.kind === "select" ? { kind: "select-error", id: req.id, message, tooLarge: err instanceof SelectionTooLarge } : { kind: "error", message });
    }
  });
};
