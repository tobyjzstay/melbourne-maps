import { haversine } from "./geo";

export type LL = [number, number];

// Bad shape segments to DELETE from every shape that contains them, matched as a
// contiguous sub-sequence (small tolerance for float rounding). PTV reuses broken
// runs across route variants, so the ingest applies this to every geometry; the
// points before and after a removed run are joined directly. Points are [lat, lon].
export const DELETE_SEGMENTS: LL[][] = [
  // Route 30 Nicholson St terminus spur (and any variant that reuses this geometry).
  [ [-37.807967, 144.973567], [-37.807968, 144.973483], [-37.807978, 144.973416], [-37.807998, 144.973352], [-37.808027, 144.973294], [-37.808055, 144.973256], [-37.808081, 144.973228], [-37.808109, 144.973209], [-37.80813, 144.973197], [-37.808153, 144.973186], [-37.808204, 144.973167], [-37.808714, 144.973081], [-37.809123, 144.972998], [-37.809373, 144.972952], [-37.809726, 144.9729], [-37.810159, 144.972832], [-37.810096, 144.972833], [-37.810024, 144.972826], [-37.809967, 144.972825], [-37.809452, 144.972901], [-37.809371, 144.972914], [-37.80912, 144.972961], [-37.808709, 144.973043], [-37.808203, 144.973129], [-37.808138, 144.973129], [-37.8081, 144.973124], [-37.808048, 144.973106], [-37.808006, 144.973077], [-37.807984, 144.973058], [-37.807965, 144.973035], [-37.807928, 144.972978], [-37.807912, 144.972935], [-37.807885, 144.972829],
],
];

const SEG_MATCH_M = 2; // metres tolerance when matching a flagged segment point

// Remove every DELETE_SEGMENTS run from a point list, joining the neighbours.
export function deleteFlaggedSegments(pts: LL[]): LL[] {
  let out = pts;
  for (const seg of DELETE_SEGMENTS) {
    if (seg.length < 2) continue;
    const same = (a: LL, b: LL) => haversine(a[0], a[1], b[0], b[1]) <= SEG_MATCH_M;
    const next: LL[] = [];
    let i = 0;
    while (i < out.length) {
      if (i + seg.length <= out.length && seg.every((sp, k) => same(out[i + k], sp))) i += seg.length;
      else next.push(out[i++]);
    }
    out = next;
  }
  return out;
}
