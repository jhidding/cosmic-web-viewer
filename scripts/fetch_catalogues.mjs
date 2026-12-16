// Download the 2MRS galaxy catalogue and the Abell cluster catalogue, and write
// compact JSON to public/catalogues/, which the viewer loads on demand.
//
//   node scripts/fetch_catalogues.mjs
//
// Sources:
//   2MRS v2.4 (Huchra et al. 2012, ApJS 199, 26), main catalogue
//     http://tdc-www.harvard.edu/2mrs/2mrs_v240.tgz, catalog/2mrs_1175_done.dat
//   Abell, Corwin & Olowin (1989, ApJS 70, 1), with the redshift compilation of
//     the HEASARC ABELL table, https://heasarc.gsfc.nasa.gov/W3Browse/all/abell.html

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const out = resolve("public/catalogues");
mkdirSync(out, { recursive: true });
const round = (x, d) => Number(x.toFixed(d));

async function download(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

// Messier, NGC, IC and UGC names only, without leading zeros or NED suffixes:
// "MESSIER_031" -> "M 31", "NGC_0253" -> "NGC 253"; other designations -> ""
function galaxyName(raw) {
  const m = /^(MESSIER|NGC|IC|UGC)_0*([0-9]+[A-Z]?)(?:_|$)/.exec(raw ?? "");
  return m ? `${m[1] === "MESSIER" ? "M" : m[1]} ${m[2]}` : "";
}

// ---------------------------------------------------------------- 2MRS
{
  const dir = mkdtempSync(join(tmpdir(), "2mrs-"));
  try {
    const tgz = join(dir, "2mrs_v240.tgz");
    writeFileSync(tgz, await download("http://tdc-www.harvard.edu/2mrs/2mrs_v240.tgz"));
    const text = execFileSync("tar", ["-xzOf", tgz, "catalog/2mrs_1175_done.dat"], { maxBuffer: 1 << 28 }).toString();
    const cols = { ra: [], dec: [], cz: [], k: [], names: {} };
    for (const line of text.split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const f = line.trim().split(/\s+/);
      // ID RAdeg DECdeg l b k_c ... v (25th field, heliocentric cz) e_v c vsrc [name]
      const i = cols.ra.length;
      cols.ra.push(round(+f[1], 5));
      cols.dec.push(round(+f[2], 5));
      cols.k.push(round(+f[5], 3));
      cols.cz.push(+f[24]);
      const name = galaxyName(f[28]);
      if (name) cols.names[i] = name;
    }
    writeFileSync(join(out, "2mrs.json"), JSON.stringify({
      source: "2MRS v2.4, Huchra et al. (2012), ApJS 199, 26; http://tdc-www.harvard.edu/2mrs/",
      columns: "ra, dec (J2000, deg), cz (heliocentric, km/s), k (K_s isophotal, extinction corrected, mag)",
      ...cols,
    }));
    console.log(`2MRS: ${cols.ra.length} galaxies, ${Object.keys(cols.names).length} named`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- Abell
{
  const url = "https://heasarc.gsfc.nasa.gov/db-perl/W3Browse/w3query.pl?tablehead=name%3Dheasarc_abell" +
    "&Action=Query&Fields=name,ra,dec,redshift,rich,bmtype&ResultMax=0&displaymode=BatchDisplay" +
    "&Coordinates=Equatorial&Equinox=2000";
  const text = (await download(url)).toString();
  const sexagesimal = (s, hours) => {
    const [a, b = "0", c = "0"] = s.trim().split(/\s+/);
    const sign = a.startsWith("-") ? -1 : 1;
    const v = Math.abs(+a) + +b / 60 + +c / 3600;
    return sign * v * (hours ? 15 : 1);
  };
  const rows = text.split("\n").filter(l => l.startsWith("|") && !l.startsWith("|name"));
  const cols = { name: [], ra: [], dec: [], cz: [], rich: [], bm: [] };
  for (const row of rows) {
    const [name, ra, dec, z, rich, bm] = row.split("|").slice(1, 7).map(s => s.trim());
    if (!(+z > 0)) continue;                      // only clusters with a measured redshift
    // "ABELL0426" -> "A426"; the southern supplementary clusters "ABELL0085S" -> "AS85"
    const [, number, supplementary] = /^ABELL\s*0*(\d+)(S?)$/.exec(name) ?? [, name, ""];
    cols.name.push(`A${supplementary}${number}`);
    cols.ra.push(round(sexagesimal(ra, true), 4));
    cols.dec.push(round(sexagesimal(dec, false), 4));
    cols.cz.push(Math.round(299792.458 * +z));
    cols.rich.push(+rich || 0);
    cols.bm.push(bm);
  }
  if (cols.name.length === 0) throw new Error("no Abell clusters with redshifts in the HEASARC response");
  writeFileSync(join(out, "abell.json"), JSON.stringify({
    source: "Abell, Corwin & Olowin (1989), ApJS 70, 1, with redshifts from the HEASARC ABELL table",
    columns: "name, ra, dec (J2000, deg), cz (c z, km/s), rich (richness class), bm (Bautz-Morgan type)",
    ...cols,
  }));
  console.log(`Abell: ${rows.length} clusters, ${cols.name.length} with a redshift`);
}
