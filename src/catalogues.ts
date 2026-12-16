// The 2MRS galaxies and the Abell clusters, put in the box at their redshift
// distance d = cz / H0 (H0 = 100 h km/s/Mpc) from the observer.
//
// The redshifts are heliocentric; we move them to the Local Group frame by
// default, the frame that the KIGEN reconstruction uses (see "The frame of the
// reconstruction" in StructureFormation.jl's galaxies chapter), with
// cz' = cz + V · n for the velocity V of the Sun relative to the frame.
// The positions are in redshift space: groups and clusters show fingers of god.

import { TEX_WIDTH, TYPES, type Table } from "./build";
import { toSG, lonlatUnit, apply, SG_TO, type Vec3 } from "./coords";

export type CatalogueKind = "galaxy" | "abell";
export type RedshiftFrame = "local_group" | "heliocentric" | "cmb";

/** The velocity of the Sun relative to each frame, as a galactic vector (km/s). */
const FRAME_VELOCITY: Record<RedshiftFrame, Vec3> = {
  heliocentric: [0, 0, 0],
  local_group: lonlatUnit(99, -4).map(x => 306 * x) as Vec3,
  cmb: lonlatUnit(263.85, 48.25).map(x => 368 * x) as Vec3,
};

export interface Catalogue {
  kind: CatalogueKind;
  count: number;
  /** supergalactic unit vectors, 3 per object */
  direction: Float32Array;
  /** galactic unit vectors, for the frame correction */
  galactic: Float32Array;
  czHelio: Float32Array;
  /** marker size in [0, 1]: brightness of a galaxy, richness of a cluster */
  size: Float32Array;
  names: (string | undefined)[];
  /** label priority, higher first */
  priority: Float32Array;
  source: string;
}

interface Json { source: string; ra: number[]; dec: number[]; cz: number[]; k?: number[]; rich?: number[]; names?: Record<string, string>; name?: string[] }

const FILES: Record<CatalogueKind, string> = { galaxy: "catalogues/2mrs.json", abell: "catalogues/abell.json" };

export async function loadCatalogue(kind: CatalogueKind): Promise<Catalogue> {
  const url = new URL(FILES[kind], document.baseURI);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`could not load ${url}: HTTP ${r.status}`);
  const j = (await r.json()) as Json;
  const n = j.ra.length;
  const cat: Catalogue = {
    kind, count: n, source: j.source,
    direction: new Float32Array(3 * n), galactic: new Float32Array(3 * n),
    czHelio: Float32Array.from(j.cz), size: new Float32Array(n), priority: new Float32Array(n),
    names: new Array(n),
  };
  for (let i = 0; i < n; i++) {
    cat.direction.set(toSG("equatorial", j.ra[i], j.dec[i]), 3 * i);
    const sg = cat.direction.subarray(3 * i, 3 * i + 3);
    cat.galactic.set(apply(SG_TO.galactic, [sg[0], sg[1], sg[2]]), 3 * i);
    if (kind === "galaxy") {
      const k = j.k![i];
      cat.size[i] = Math.min(1, Math.max(0, (11.75 - k) / 6));
      cat.priority[i] = -k;                                  // brighter first
      cat.names[i] = j.names?.[i];
    } else {
      const rich = j.rich![i];
      cat.size[i] = Math.min(1, rich / 3);
      cat.priority[i] = rich - j.cz[i] / 1e5;               // richer, then nearer, first
      cat.names[i] = j.name![i];
    }
  }
  return cat;
}

/** cz of object i in `frame`. */
export function czIn(cat: Catalogue, i: number, frame: RedshiftFrame): number {
  const V = FRAME_VELOCITY[frame], g = cat.galactic;
  return cat.czHelio[i] + V[0] * g[3 * i] + V[1] * g[3 * i + 1] + V[2] * g[3 * i + 2];
}

/** The position of object i in the box. */
export function positionOf(cat: Catalogue, i: number, observer: Vec3, frame: RedshiftFrame): Vec3 {
  const d = czIn(cat, i, frame) / 100;
  const u = cat.direction;
  return [observer[0] + d * u[3 * i], observer[1] + d * u[3 * i + 1], observer[2] + d * u[3 * i + 2]];
}

/** The texture table: (x, y, z, cz), (size, type, 0, 0) per object; objects with cz ≤ 0 are left out. */
export function catalogueTable(cat: Catalogue, observer: Vec3, frame: RedshiftFrame): Table<Float32Array> {
  const type = TYPES.indexOf(cat.kind);
  const keep: number[] = [];
  for (let i = 0; i < cat.count; i++) if (czIn(cat, i, frame) > 0) keep.push(i);
  const height = Math.ceil(Math.max(1, 2 * keep.length) / TEX_WIDTH);
  const data = new Float32Array(height * TEX_WIDTH * 4);
  keep.forEach((i, j) => {
    data.set([...positionOf(cat, i, observer, frame), czIn(cat, i, frame), cat.size[i], type, 0, 0], 8 * j);
  });
  return { data, count: keep.length, texelsPerItem: 2, height };
}
