// A reader for VTK XML PolyData (.vtp) files with appended data, as written by
// WriteVTK.jl: raw or zlib-compressed, with UInt32 or UInt64 headers.
//
// The file is never read whole: `VtpSource` parses the XML header and then
// reads any range of elements of any array with `Blob.slice`, decompressing
// only the zlib blocks that range touches. A web of several GB can so be
// read a piece at a time.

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
  fieldStrings: Record<string, string[]>;   // String arrays of the field data, such as a `doi`
}

export interface ArrayTag {
  section: string;               // the parent element, e.g. "Points", "Polys", "CellData"
  name: string;
  type: string;
  components: number;
  offset: number;
}

const SIZE: Record<string, number> = {
  String: 1,   // null-terminated strings, as WriteVTK writes them in <Array type="String">
  Int8: 1, UInt8: 1, Int16: 2, UInt16: 2, Int32: 4, UInt32: 4, Float32: 4, Int64: 8, UInt64: 8, Float64: 8,
};

function attributes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/([A-Za-z_][\w:-]*)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

/** A typed array over `buf`; 64-bit integers become Float64. */
function typed(type: string, buf: ArrayBuffer): NumericArray {
  switch (type) {
    case "Float32": return new Float32Array(buf);
    case "Float64": return new Float64Array(buf);
    case "Int8": return new Int8Array(buf);
    case "String": return new Uint8Array(buf);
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

/** The block table of a compressed array. */
interface Blocks { count: number; size: number; last: number; starts: number[]; csizes: number[] }

export class VtpSource {
  private blocks = new Map<ArrayTag, Blocks>();
  private counts = new Map<ArrayTag, number>();

  private constructor(
    public file: Blob,
    public arrays: ArrayTag[],
    public piece: Record<string, string>,
    private base: number,          // file offset of the first byte after "_"
    private hsize: number,
    private compressed: boolean,
  ) {}

  static async open(file: Blob): Promise<VtpSource> {
    // read until the start of the appended data; the XML header is small
    let size = 1 << 16, text = "", appended = -1, underscore = -1;
    for (;;) {
      const bytes = new Uint8Array(await file.slice(0, Math.min(size, file.size)).arrayBuffer());
      text = new TextDecoder("latin1").decode(bytes);
      appended = text.indexOf("<AppendedData");
      if (appended >= 0) underscore = text.indexOf("_", text.indexOf(">", appended));
      if (underscore >= 0) break;
      if (size >= file.size) throw new Error("no <AppendedData> section: only VTP files with appended data are supported");
      size *= 4;
    }
    const header = text.slice(0, appended);
    const appendedAttrs = attributes(text.slice(appended, text.indexOf(">", appended)));
    if ((appendedAttrs.encoding ?? "raw") !== "raw")
      throw new Error(`appended encoding "${appendedAttrs.encoding}" is not supported, only "raw"`);

    // walk the tags to find each DataArray and the section it lives in
    let vtk: Record<string, string> = {};
    let piece: Record<string, string> = {};
    const stack: string[] = [];
    const arrays: ArrayTag[] = [];
    for (const m of header.matchAll(/<(\/?)([A-Za-z]+)([^>]*?)(\/?)>/g)) {
      const [, closing, name, attrText, selfClosing] = m;
      if (closing) { stack.pop(); continue; }
      const attrs = attributes(attrText);
      if (name === "VTKFile") vtk = attrs;
      if (name === "Piece") piece = attrs;
      // WriteVTK writes string field data as <Array type="String">
      if (name === "DataArray" || (name === "Array" && attrs.type === "String")) {
        if ((attrs.format ?? "") !== "appended")
          throw new Error(`DataArray "${attrs.Name}" has format "${attrs.format}"; only "appended" is supported`);
        if (!(attrs.type in SIZE)) throw new Error(`unsupported data type ${attrs.type}`);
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
    if (vtk.type !== "PolyData") throw new Error(`expected a PolyData file, found "${vtk.type}"`);
    if ((vtk.byte_order ?? "LittleEndian") !== "LittleEndian") throw new Error("big-endian files are not supported");
    const hsize = (vtk.header_type ?? "UInt32") === "UInt64" ? 8 : 4;
    const compressed = vtk.compressor === "vtkZLibDataCompressor";
    if (vtk.compressor && !compressed) throw new Error(`compressor ${vtk.compressor} is not supported`);
    return new VtpSource(file, arrays, piece, underscore + 1, hsize, compressed);
  }

  find(section: string, name?: string): ArrayTag | undefined {
    return this.arrays.find(a => a.section === section && (name === undefined || a.name === name));
  }

  /** Number of points and cells of each kind, from the Piece element. */
  get sizes() {
    const n = (k: string) => Number(this.piece[k] ?? 0);
    return { points: n("NumberOfPoints"), verts: n("NumberOfVerts"), lines: n("NumberOfLines"), polys: n("NumberOfPolys"), strips: n("NumberOfStrips") };
  }

  private async bytes(start: number, end: number): Promise<ArrayBuffer> {
    return this.file.slice(start, end).arrayBuffer();
  }

  private async headerWords(pos: number, n: number): Promise<number[]> {
    const view = new DataView(await this.bytes(pos, pos + n * this.hsize));
    return Array.from({ length: n }, (_, i) =>
      this.hsize === 8 ? Number(view.getBigUint64(8 * i, true)) : view.getUint32(4 * i, true));
  }

  private async blockTable(a: ArrayTag): Promise<Blocks> {
    let b = this.blocks.get(a);
    if (b) return b;
    const start = this.base + a.offset;
    const [count, size, last] = await this.headerWords(start, 3);
    const csizes = count ? await this.headerWords(start + 3 * this.hsize, count) : [];
    const starts: number[] = [];
    let pos = start + (3 + count) * this.hsize;
    for (const c of csizes) { starts.push(pos); pos += c; }
    b = { count, size, last: last || size, starts, csizes };
    this.blocks.set(a, b);
    return b;
  }

  /** Number of scalar elements (tuples × components) of an array. */
  async count(a: ArrayTag): Promise<number> {
    let n = this.counts.get(a);
    if (n !== undefined) return n;
    let bytes: number;
    if (this.compressed) {
      const b = await this.blockTable(a);
      bytes = b.count === 0 ? 0 : (b.count - 1) * b.size + b.last;
    } else {
      bytes = (await this.headerWords(this.base + a.offset, 1))[0];
    }
    n = bytes / SIZE[a.type];
    this.counts.set(a, n);
    return n;
  }

  /** Scalar elements [start, end) of an array (the whole array by default). */
  async read(a: ArrayTag, start = 0, end?: number): Promise<NumericArray> {
    const size = SIZE[a.type];
    end ??= await this.count(a);
    if (end <= start) return typed(a.type, new ArrayBuffer(0));
    const b0 = start * size, b1 = end * size;
    if (!this.compressed) {
      const pos = this.base + a.offset + this.hsize;
      return typed(a.type, await this.bytes(pos + b0, pos + b1));
    }
    const t = await this.blockTable(a);
    const first = Math.floor(b0 / t.size), last = Math.floor((b1 - 1) / t.size);
    const span = new Uint8Array(await this.bytes(t.starts[first], t.starts[last] + t.csizes[last]));
    const out = new Uint8Array(b1 - b0);
    for (let k = first; k <= last; k++) {
      const off = t.starts[k] - t.starts[first];
      const block = unzlibSync(span.subarray(off, off + t.csizes[k]));
      const lo = Math.max(b0, k * t.size), hi = Math.min(b1, k * t.size + block.length);
      out.set(block.subarray(lo - k * t.size, hi - k * t.size), lo - b0);
    }
    return typed(a.type, out.buffer);
  }

  /** Indices as Uint32 (Int32 is reinterpreted, not copied: indices are never negative). */
  async readUint32(a: ArrayTag | undefined, start = 0, end?: number): Promise<Uint32Array> {
    if (!a) return new Uint32Array(0);
    const x = await this.read(a, start, end);
    if (x instanceof Uint32Array) return x;
    if (x instanceof Int32Array) return new Uint32Array(x.buffer, x.byteOffset, x.length);
    return Uint32Array.from(x as ArrayLike<number>);
  }

  async readFloat32(a: ArrayTag | undefined, start = 0, end?: number): Promise<Float32Array> {
    if (!a) return new Float32Array(0);
    const x = await this.read(a, start, end);
    return x instanceof Float32Array ? x : Float32Array.from(x as ArrayLike<number>);
  }

  async fieldData(): Promise<Record<string, number[]>> {
    const out: Record<string, number[]> = {};
    for (const a of this.arrays)
      if (a.section === "FieldData" && a.type !== "String") out[a.name] = Array.from(await this.read(a) as ArrayLike<number>);
    return out;
  }

  async fieldStrings(): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const a of this.arrays)
      if (a.section === "FieldData" && a.type === "String") {
        const text = new TextDecoder("utf-8").decode(await this.read(a));
        out[a.name] = text.split("\0").slice(0, text.endsWith("\0") ? -1 : undefined);
      }
    return out;
  }

  /** Read the whole file into PolyData; for files small enough to draw whole. */
  async polyData(): Promise<PolyData> {
    const cells = async (section: string): Promise<Cells> => ({
      connectivity: await this.readUint32(this.find(section, "connectivity")),
      offsets: await this.readUint32(this.find(section, "offsets")),
    });
    const cellData: Record<string, Attribute> = {};
    for (const a of this.arrays)
      if (a.section === "CellData") cellData[a.name] = { data: await this.read(a), components: a.components };
    return {
      points: await this.readFloat32(this.find("Points")),
      verts: await cells("Verts"),
      lines: await cells("Lines"),
      polys: await cells("Polys"),
      strips: this.sizes.strips,
      cellData,
      fieldData: await this.fieldData(),
      fieldStrings: await this.fieldStrings(),
    };
  }
}
