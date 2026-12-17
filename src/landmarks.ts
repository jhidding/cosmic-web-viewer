// Landmarks: the Local Group at the observer, and well-known clusters by name.
//
// The clusters that are Abell clusters take their position and redshift from
// the HEASARC ABELL table (public/catalogues/abell.json), so their markers sit
// on the Abell rings. Virgo is too near for an Abell redshift: it is put at
// M87 with the mean velocity of the cluster, 1050 km/s (Binggeli, Popescu &
// Tammann 1993, A&AS 98, 275). Like the catalogues, they are placed in
// redshift space, in the chosen frame.

import { toSG, apply, SG_TO } from "./coords";
import type { Catalogue } from "./catalogues";

/** name, RA, Dec (J2000, deg), heliocentric cz (km/s), source */
const CLUSTERS: [string, number, number, number, string][] = [
  ["Virgo", 187.7059, 12.3911, 1050, "M87; Binggeli et al. 1993"],
  ["Fornax", 54.625, -35.45, 1499, "AS373"],
  ["Centaurus", 192.2292, -41.3, 3298, "A3526"],
  ["Hydra", 159.225, -27.5169, 3298, "A1060"],
  ["Norma", 243.875, -60.8997, 4197, "A3627"],
  ["Pisces", 28.2, 36.1336, 4797, "A262"],
  ["Perseus", 49.65, 41.5, 5396, "A426"],
  ["Leo", 176.1292, 19.8336, 6296, "A1367"],
  ["Coma", 194.95, 27.9667, 6895, "A1656"],
  ["Hercules", 241.3, 17.7336, 11092, "A2151"],
  ["Shapley", 201.975, -31.4833, 14390, "A3558, the core of the Shapley supercluster"],
];

/** The named clusters as a catalogue, so they share the frame correction and placement of the others. */
export function namedClusters(): Catalogue {
  const n = CLUSTERS.length;
  const cat: Catalogue = {
    kind: "abell", count: n, source: "well-known clusters",
    direction: new Float32Array(3 * n), galactic: new Float32Array(3 * n),
    czHelio: Float32Array.from(CLUSTERS, c => c[3]), size: new Float32Array(n).fill(1),
    priority: Float32Array.from(CLUSTERS, (_, i) => n - i),
    names: CLUSTERS.map(c => c[0]),
  };
  CLUSTERS.forEach(([, ra, dec], i) => {
    const sg = toSG("equatorial", ra, dec);
    cat.direction.set(sg, 3 * i);
    cat.galactic.set(apply(SG_TO.galactic, sg), 3 * i);
  });
  return cat;
}
