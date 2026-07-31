import { haversine, Point } from "./geo";

// Bad shape segments to DELETE from every shape that contains them, matched as a
// contiguous sub-sequence (small tolerance for float rounding). PTV reuses broken
// runs across route variants, so the ingest applies this to every geometry; the
// points before and after a removed run are joined directly. Points are [lat, lon].
export const DELETE_SEGMENTS: Point[][] = [
  // Route 30 Nicholson St terminus spur (and any variant that reuses this geometry).
  [
    { latitude: -37.807967, longitude: 144.973567 },
    { latitude: -37.807968, longitude: 144.973483 },
    { latitude: -37.807978, longitude: 144.973416 },
    { latitude: -37.807998, longitude: 144.973352 },
    { latitude: -37.808027, longitude: 144.973294 },
    { latitude: -37.808055, longitude: 144.973256 },
    { latitude: -37.808081, longitude: 144.973228 },
    { latitude: -37.808109, longitude: 144.973209 },
    { latitude: -37.80813, longitude: 144.973197 },
    { latitude: -37.808153, longitude: 144.973186 },
    { latitude: -37.808204, longitude: 144.973167 },
    { latitude: -37.808714, longitude: 144.973081 },
    { latitude: -37.809123, longitude: 144.972998 },
    { latitude: -37.809373, longitude: 144.972952 },
    { latitude: -37.809726, longitude: 144.9729 },
    { latitude: -37.810159, longitude: 144.972832 },
    { latitude: -37.810096, longitude: 144.972833 },
    { latitude: -37.810024, longitude: 144.972826 },
    { latitude: -37.809967, longitude: 144.972825 },
    { latitude: -37.809452, longitude: 144.972901 },
    { latitude: -37.809371, longitude: 144.972914 },
    { latitude: -37.80912, longitude: 144.972961 },
    { latitude: -37.808709, longitude: 144.973043 },
    { latitude: -37.808203, longitude: 144.973129 },
    { latitude: -37.808138, longitude: 144.973129 },
    { latitude: -37.8081, longitude: 144.973124 },
    { latitude: -37.808048, longitude: 144.973106 },
    { latitude: -37.808006, longitude: 144.973077 },
    { latitude: -37.807984, longitude: 144.973058 },
    { latitude: -37.807965, longitude: 144.973035 },
    { latitude: -37.807928, longitude: 144.972978 },
    { latitude: -37.807912, longitude: 144.972935 },
    { latitude: -37.807885, longitude: 144.972829 },
  ],
];

const SEG_MATCH_M = 2; // metres tolerance when matching a flagged segment point

// Remove every DELETE_SEGMENTS run from a point list, joining the neighbours.
export function deleteFlaggedSegments(pts: Point[]): Point[] {
  let out = pts;
  for (const seg of DELETE_SEGMENTS) {
    if (seg.length < 2) continue;
    const same = (a: Point, b: Point) => haversine(a, b) <= SEG_MATCH_M;
    const next: Point[] = [];
    let i = 0;
    while (i < out.length) {
      if (i + seg.length <= out.length && seg.every((sp, k) => same(out[i + k], sp))) i += seg.length;
      else next.push(out[i++]);
    }
    out = next;
  }
  return out;
}
