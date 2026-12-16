// A reader for VTK XML PolyData (.vtp) files with appended data, as written by
// WriteVTK.jl: raw or zlib-compressed, with UInt32 or UInt64 headers.

import { unzlibSync } from "fflate";

export type NumericArray =
  | Float32Array | Float64Array
  | Int8Array | Int16Array | Int32Array
  | Uint8Array | Uint16Array | Uint32Array;

export interface Cells {
  connectivity: Uint32Array;
  offsets: Uint32Array;
}

export interface Attribute {
  data: NumericArray;
  components: number;
}

export interface PolyData {
  points: Float32Array;          // 3 per point
  verts: Cells;
  lines: Cells;
  polys: Cells;
  strips: number;                // number of strips (not supported, counted so cell data can be indexed)
  cellData: Record<string, Attribute>;
  fieldData: Record<string, number[]>;
}

interface ArrayTag {
  section: string;               // the parent element, e.g. "Points", "Polys", "CellData"
  name: string;
  type: string;
  components: number;
  offset: number;
}

const encoder = new TextEncoder();

function indexOfBytes(haystack: Uint8Array, needle: string, from = 0): number {
  const n = encoder.encode(needle);
  outer: for (let i = from; i <= haystack.length - n.length; i++) {
    for (let j = 0; j < n.length; j++) if (haystack[i + j] !== n[j]) continue outer;
    return i;
  }
  return -1;
}

function attributes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/([A-Za-z_][\w:-]*)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

/** A typed array over a copy of `bytes`; 64-bit integers become Float64. */
function typed(type: string, bytes: Uint8Array): NumericArray {
  const buf = bytes.slice().buffer;            // copy: aligned and detached from the file
  switch (type) {
    case "Float32": return new Float32Array(buf);
    case "Float64": return new Float64Array(buf);
    case "Int8": return new Int8Array(buf);
    case "UInt8": return new Uint8Array(buf);
    case "Int16": return new Int16Array(buf);
    case "UInt16": return new Uint16Array(buf);
    case "Int32": return new Int32Array(buf);
    case "UInt32": return new Uint32Array(buf);
    case "Int64": return Float64Array.from(new BigInt64Array(buf), Number);
    case "UInt64": return Float64Array.from(new BigUint64Array(buf), Number);
  }
  throw new Error(`unsupported data type ${type}`);
}

export function parseVtp(buffer: ArrayBuffer): PolyData {
  const bytes = new Uint8Array(buffer);
  const appended = indexOfBytes(bytes, "<AppendedData", 0);
  if (appended < 0) throw new Error("no <AppendedData> section: only VTP files with appended data are supported");
  const header = new TextDecoder("ascii").decode(bytes.subarray(0, appended));
  const close = bytes.indexOf(0x3e /* > */, appended);
  const appendedAttrs = attributes(new TextDecoder("ascii").decode(bytes.subarray(appended, close)));
  if ((appendedAttrs.encoding ?? "raw") !== "raw")
    throw new Error(`appended encoding "${appendedAttrs.encoding}" is not supported, only "raw"`);
  const base = bytes.indexOf(0x5f /* _ */, close) + 1;

  // walk the tags to find each DataArray and the section it lives in
  let file: Record<string, string> = {};
  let piece: Record<string, string> = {};
  const stack: string[] = [];
  const arrays: ArrayTag[] = [];
  for (const m of header.matchAll(/<(\/?)([A-Za-z]+)([^>]*?)(\/?)>/g)) {
    const [, closing, name, attrText, selfClosing] = m;
    if (closing) { stack.pop(); continue; }
    const attrs = attributes(attrText);
    if (name === "VTKFile") file = attrs;
    if (name === "Piece") piece = attrs;
    if (name === "DataArray") {
      if ((attrs.format ?? "") !== "appended")
        throw new Error(`DataArray "${attrs.Name}" has format "${attrs.format}"; only "appended" is supported`);
      arrays.push({
        section: stack[stack.length - 1] ?? "",
        name: attrs.Name ?? "",
        type: attrs.type,
        components: Number(attrs.NumberOfComponents ?? 1),
        offset: Number(attrs.offset),
      });
    }
    if (!selfClosing) stack.push(name);
  }
  if (file.type !== "PolyData") throw new Error(`expected a PolyData file, found "${file.type}"`);
  if ((file.byte_order ?? "LittleEndian") !== "LittleEndian") throw new Error("big-endian files are not supported");

  const headerType = file.header_type ?? "UInt32";
  const hsize = headerType === "UInt64" ? 8 : 4;
  const compressed = file.compressor === "vtkZLibDataCompressor";
  if (file.compressor && !compressed) throw new Error(`compressor ${file.compressor} is not supported`);
  const view = new DataView(buffer);
  const readHeader = (pos: number) =>
    hsize === 8 ? Number(view.getBigUint64(pos, true)) : view.getUint32(pos, true);

  const read = (a: ArrayTag): NumericArray => {
    const start = base + a.offset;
    if (!compressed) {
      const n = readHeader(start);
      return typed(a.type, bytes.subarray(start + hsize, start + hsize + n));
    }
    const nblocks = readHeader(start);
    const blockSize = readHeader(start + hsize);
    const lastSize = readHeader(start + 2 * hsize) || blockSize;
    const total = nblocks === 0 ? 0 : (nblocks - 1) * blockSize + lastSize;
    const out = new Uint8Array(total);
    let pos = start + (3 + nblocks) * hsize;
    for (let b = 0; b < nblocks; b++) {
      const csize = readHeader(start + (3 + b) * hsize);
      out.set(unzlibSync(bytes.subarray(pos, pos + csize)), b * blockSize);
      pos += csize;
    }
    return typed(a.type, out);
  };

  const find = (section: string, name: string) => arrays.find(a => a.section === section && a.name === name);
  const toUint32 = (x: NumericArray | undefined) =>
    x === undefined ? new Uint32Array(0) : x instanceof Uint32Array ? x : Uint32Array.from(x as ArrayLike<number>);
  const cells = (section: string): Cells => ({
    connectivity: toUint32(find(section, "connectivity") && read(find(section, "connectivity")!)),
    offsets: toUint32(find(section, "offsets") && read(find(section, "offsets")!)),
  });

  const pointsTag = arrays.find(a => a.section === "Points");
  const rawPoints = pointsTag ? read(pointsTag) : new Float32Array(0);
  const points = rawPoints instanceof Float32Array ? rawPoints : Float32Array.from(rawPoints as ArrayLike<number>);

  const cellData: Record<string, Attribute> = {};
  const fieldData: Record<string, number[]> = {};
  for (const a of arrays) {
    if (a.section === "CellData") cellData[a.name] = { data: read(a), components: a.components };
    if (a.section === "FieldData") fieldData[a.name] = Array.from(read(a) as ArrayLike<number>);
  }

  return {
    points,
    verts: cells("Verts"),
    lines: cells("Lines"),
    polys: cells("Polys"),
    strips: Number(piece.NumberOfStrips ?? 0),
    cellData,
    fieldData,
  };
}
