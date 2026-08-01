import { haversine, Point } from "./geo";

// A shape correction: find `match` as a contiguous sub-sequence of a geometry (small
// tolerance for float rounding) and swap it for `replacement`, joining the points
// before and after the match to the replacement's ends. An empty `replacement` is a
// pure deletion (neighbours joined directly). PTV reuses broken runs across route
// variants, so the ingest applies every entry to every geometry. Points are [lat, lon].
export type ReplaceSegment = { match: Point[]; replacement: Point[] };

export const REPLACE_SEGMENTS: ReplaceSegment[] = [
  // Route 30 Nicholson St terminus spur (and any variant that reuses this geometry).
  // Pure deletion — no replacement.
  {
    match: [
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
    replacement: [],
  },

  // Route 96 (St Kilda line) — at the Whiteman St / St Kilda Light Rail junction the
  // GTFS shape detours out-and-back into the South Melbourne tram depot. Replace that
  // run with the correct OSM Whiteman St → reservation alignment.
  {
    match: [
      { latitude: -37.82673868, longitude: 144.95539548 },
      { latitude: -37.82692594, longitude: 144.95512537 },
      { latitude: -37.82698957, longitude: 144.95502693 },
      { latitude: -37.82704481, longitude: 144.95491769 },
      { latitude: -37.82715288, longitude: 144.95474258 },
      { latitude: -37.82730637, longitude: 144.95445363 },
      { latitude: -37.82746217, longitude: 144.95412041 },
      { latitude: -37.82774854, longitude: 144.95352306 },
      { latitude: -37.82777351, longitude: 144.95343535 },
      { latitude: -37.82780546, longitude: 144.95329278 },
      { latitude: -37.82765871, longitude: 144.95362246 },
      { latitude: -37.82748035, longitude: 144.95398425 },
      { latitude: -37.82727521, longitude: 144.95442858 },
      { latitude: -37.82712338, longitude: 144.954715 },
      { latitude: -37.8270278, longitude: 144.95487249 },
      { latitude: -37.82696067, longitude: 144.95499773 },
      { latitude: -37.82683029, longitude: 144.95520084 },
      { latitude: -37.82671072, longitude: 144.95536774 },
      { latitude: -37.82664033, longitude: 144.95545535 },
      { latitude: -37.82654728, longitude: 144.95555119 },
      { latitude: -37.82649938, longitude: 144.95559523 },
      { latitude: -37.82642231, longitude: 144.95567734 },
      { latitude: -37.82589727, longitude: 144.95630943 },
      { latitude: -37.82572323, longitude: 144.95652135 },
      { latitude: -37.82570044, longitude: 144.95655265 },
      { latitude: -37.82563569, longitude: 144.95665396 },
    ],
    replacement: [
      { latitude: -37.8265333, longitude: 144.9556212 },
      { latitude: -37.8264303, longitude: 144.9557234 },
      { latitude: -37.8264303, longitude: 144.9557234 },
      { latitude: -37.8263371, longitude: 144.9558333 },
      { latitude: -37.8261632, longitude: 144.9560383 },
      { latitude: -37.826089, longitude: 144.9561285 },
      { latitude: -37.8260405, longitude: 144.9561906 },
      { latitude: -37.8258997, longitude: 144.9563601 },
      { latitude: -37.8256913, longitude: 144.9566035 },
      { latitude: -37.8256555, longitude: 144.9566486 },
      { latitude: -37.8255825, longitude: 144.9567441 },
    ],
  },

  // Route 96 — a second out-and-back spike further along the reservation. Pure deletion.
  {
    match: [
      { latitude: -37.82221147, longitude: 144.95556213 },
      { latitude: -37.82225609, longitude: 144.95559396 },
      { latitude: -37.82237854, longitude: 144.95569157 },
      { latitude: -37.82240947, longitude: 144.9557131 },
      { latitude: -37.82244932, longitude: 144.95573529 },
      { latitude: -37.8230403, longitude: 144.95600437 },
      { latitude: -37.82352519, longitude: 144.95623116 },
      { latitude: -37.82430368, longitude: 144.95658721 },
      { latitude: -37.8245139, longitude: 144.956674 },
      { latitude: -37.82469743, longitude: 144.95674449 },
      { latitude: -37.82516998, longitude: 144.95696129 },
      { latitude: -37.82522511, longitude: 144.9569809 },
      { latitude: -37.82527183, longitude: 144.95698847 },
      { latitude: -37.82530013, longitude: 144.95698826 },
      { latitude: -37.8251104, longitude: 144.95689295 },
      { latitude: -37.82460374, longitude: 144.95666334 },
      { latitude: -37.82437372, longitude: 144.95657812 },
      { latitude: -37.82428961, longitude: 144.95653999 },
      { latitude: -37.82342908, longitude: 144.95614531 },
      { latitude: -37.82298499, longitude: 144.95593807 },
      { latitude: -37.82241244, longitude: 144.95567655 },
      { latitude: -37.82235804, longitude: 144.9556476 },
    ],
    replacement: [],
  },

  // Route 96 — out-and-back detour along the reservation (opposite direction). Pure deletion.
  {
    match: [
      { latitude: -37.82616318, longitude: 144.95603829 },
      { latitude: -37.82591204, longitude: 144.95634527 },
      { latitude: -37.82569132, longitude: 144.95660346 },
      { latitude: -37.82558246, longitude: 144.95674405 },
      { latitude: -37.8255009, longitude: 144.95683719 },
      { latitude: -37.82547706, longitude: 144.95686045 },
      { latitude: -37.82545394, longitude: 144.95687836 },
      { latitude: -37.82541712, longitude: 144.95690142 },
      { latitude: -37.82536442, longitude: 144.95692287 },
      { latitude: -37.82531257, longitude: 144.95693157 },
      { latitude: -37.82527479, longitude: 144.95693068 },
      { latitude: -37.82523478, longitude: 144.95692519 },
      { latitude: -37.82514449, longitude: 144.95690007 },
      { latitude: -37.82506574, longitude: 144.9568743 },
      { latitude: -37.82481208, longitude: 144.95675655 },
      { latitude: -37.82460374, longitude: 144.95666334 },
      { latitude: -37.82437372, longitude: 144.95657812 },
      { latitude: -37.82342908, longitude: 144.95614531 },
      { latitude: -37.82298499, longitude: 144.95593807 },
      { latitude: -37.82241244, longitude: 144.95567655 },
      { latitude: -37.82235804, longitude: 144.9556476 },
      { latitude: -37.82221147, longitude: 144.95556213 },
      { latitude: -37.82225609, longitude: 144.95559396 },
      { latitude: -37.82237854, longitude: 144.95569157 },
      { latitude: -37.82240947, longitude: 144.9557131 },
      { latitude: -37.82244932, longitude: 144.95573529 },
      { latitude: -37.8230403, longitude: 144.95600437 },
      { latitude: -37.82352519, longitude: 144.95623116 },
      { latitude: -37.82430368, longitude: 144.95658721 },
      { latitude: -37.8245139, longitude: 144.956674 },
      { latitude: -37.82469743, longitude: 144.95674449 },
      { latitude: -37.82516998, longitude: 144.95696129 },
      { latitude: -37.82520428, longitude: 144.95697477 },
      { latitude: -37.8252479, longitude: 144.95698561 },
      { latitude: -37.82527183, longitude: 144.95698847 },
      { latitude: -37.82531497, longitude: 144.95698694 },
      { latitude: -37.82536946, longitude: 144.95697487 },
      { latitude: -37.82540124, longitude: 144.95696218 },
      { latitude: -37.82544133, longitude: 144.95694108 },
      { latitude: -37.82547931, longitude: 144.95691754 },
      { latitude: -37.82555033, longitude: 144.95686559 },
      { latitude: -37.82565371, longitude: 144.95676833 },
      { latitude: -37.8259138, longitude: 144.95645735 },
      { latitude: -37.82617071, longitude: 144.95613965 },
      { latitude: -37.8262498, longitude: 144.95600261 },
      { latitude: -37.82628588, longitude: 144.95594765 },
    ],
    replacement: [],
  },

  // Route 109 — same depot/reservation out-and-back detour through the junction. Pure deletion.
  {
    match: [
      { latitude: -37.82616318, longitude: 144.95603829 },
      { latitude: -37.82591204, longitude: 144.95634527 },
      { latitude: -37.82569132, longitude: 144.95660346 },
      { latitude: -37.82558246, longitude: 144.95674405 },
      { latitude: -37.8255009, longitude: 144.95683719 },
      { latitude: -37.82547706, longitude: 144.95686045 },
      { latitude: -37.82545394, longitude: 144.95687836 },
      { latitude: -37.82541712, longitude: 144.95690142 },
      { latitude: -37.82536442, longitude: 144.95692287 },
      { latitude: -37.82531257, longitude: 144.95693157 },
      { latitude: -37.82527479, longitude: 144.95693068 },
      { latitude: -37.82523478, longitude: 144.95692519 },
      { latitude: -37.82514449, longitude: 144.95690007 },
      { latitude: -37.82506574, longitude: 144.9568743 },
      { latitude: -37.82481208, longitude: 144.95675655 },
      { latitude: -37.82460374, longitude: 144.95666334 },
      { latitude: -37.82437372, longitude: 144.95657812 },
      { latitude: -37.82342908, longitude: 144.95614531 },
      { latitude: -37.82298499, longitude: 144.95593807 },
      { latitude: -37.82241244, longitude: 144.95567655 },
      { latitude: -37.82235804, longitude: 144.9556476 },
      { latitude: -37.82221147, longitude: 144.95556213 },
      { latitude: -37.82225609, longitude: 144.95559396 },
      { latitude: -37.82237854, longitude: 144.95569157 },
      { latitude: -37.82240947, longitude: 144.9557131 },
      { latitude: -37.82244932, longitude: 144.95573529 },
      { latitude: -37.8230403, longitude: 144.95600437 },
      { latitude: -37.82352519, longitude: 144.95623116 },
      { latitude: -37.82430368, longitude: 144.95658721 },
      { latitude: -37.8245139, longitude: 144.956674 },
      { latitude: -37.82469743, longitude: 144.95674449 },
      { latitude: -37.82501612, longitude: 144.95689191 },
      { latitude: -37.82520428, longitude: 144.95697477 },
      { latitude: -37.8252479, longitude: 144.95698561 },
      { latitude: -37.82527183, longitude: 144.95698847 },
      { latitude: -37.82531497, longitude: 144.95698694 },
      { latitude: -37.82536946, longitude: 144.95697487 },
      { latitude: -37.82540124, longitude: 144.95696218 },
      { latitude: -37.82544133, longitude: 144.95694108 },
      { latitude: -37.82547931, longitude: 144.95691754 },
      { latitude: -37.82555033, longitude: 144.95686559 },
      { latitude: -37.82565371, longitude: 144.95676833 },
      { latitude: -37.8259138, longitude: 144.95645735 },
      { latitude: -37.82617071, longitude: 144.95613965 },
      { latitude: -37.8262498, longitude: 144.95600261 },
      { latitude: -37.82628588, longitude: 144.95594765 },
    ],
    replacement: [],
  },

  // Route 16 — Kew (Cotham Rd) terminus out-and-back loop. Pure deletion.
  {
    match: [
      { latitude: -37.80786988, longitude: 145.03812382 },
      { latitude: -37.80785102, longitude: 145.03812273 },
      { latitude: -37.80783131, longitude: 145.03811848 },
      { latitude: -37.80779654, longitude: 145.03810305 },
      { latitude: -37.80776704, longitude: 145.03807986 },
      { latitude: -37.80774453, longitude: 145.03805365 },
      { latitude: -37.80772713, longitude: 145.03802662 },
      { latitude: -37.8077203, longitude: 145.03801158 },
      { latitude: -37.80770753, longitude: 145.03797523 },
      { latitude: -37.80769266, longitude: 145.03790486 },
      { latitude: -37.80716573, longitude: 145.03332338 },
      { latitude: -37.80692918, longitude: 145.03128014 },
      { latitude: -37.80689216, longitude: 145.03097898 },
      { latitude: -37.80687527, longitude: 145.03080996 },
      { latitude: -37.80687536, longitude: 145.03074511 },
      { latitude: -37.80688213, longitude: 145.03065985 },
      { latitude: -37.80689344, longitude: 145.03059242 },
      { latitude: -37.80690379, longitude: 145.03055364 },
      { latitude: -37.80709782, longitude: 145.03002043 },
      { latitude: -37.80719954, longitude: 145.02973365 },
      { latitude: -37.80718008, longitude: 145.02977733 },
      { latitude: -37.80715147, longitude: 145.02982818 },
      { latitude: -37.80708837, longitude: 145.02995696 },
      { latitude: -37.80692666, longitude: 145.03040174 },
      { latitude: -37.80687958, longitude: 145.03052316 },
      { latitude: -37.8068618, longitude: 145.03058645 },
      { latitude: -37.80684838, longitude: 145.03066211 },
      { latitude: -37.80684218, longitude: 145.03075507 },
      { latitude: -37.80684397, longitude: 145.03081352 },
      { latitude: -37.80686113, longitude: 145.03098288 },
      { latitude: -37.80695194, longitude: 145.03176795 },
      { latitude: -37.80713652, longitude: 145.03332825 },
      { latitude: -37.80722741, longitude: 145.03415114 },
      { latitude: -37.80738906, longitude: 145.03552192 },
      { latitude: -37.80764477, longitude: 145.03776187 },
      { latitude: -37.80766284, longitude: 145.03791076 },
      { latitude: -37.8076721, longitude: 145.03796322 },
      { latitude: -37.80768304, longitude: 145.03800371 },
      { latitude: -37.80769199, longitude: 145.03802698 },
      { latitude: -37.80771148, longitude: 145.03806054 },
      { latitude: -37.80773922, longitude: 145.03809195 },
      { latitude: -37.80775748, longitude: 145.03810646 },
      { latitude: -37.80779917, longitude: 145.03812603 },
      { latitude: -37.80782792, longitude: 145.03813141 },
      { latitude: -37.80785809, longitude: 145.03813049 },
    ],
    replacement: [],
  },

  // Route 109 — Kew terminus: a single vertex cuts the corner. Swap it for the OSM
  // curve so the shape follows the track around the loop.
  {
    match: [{ latitude: -37.80687127, longitude: 145.03054394 }],
    replacement: [
      { latitude: -37.80687958, longitude: 145.03052316 },
      { latitude: -37.8068618, longitude: 145.03058645 },
      { latitude: -37.80684838, longitude: 145.03066211 },
      { latitude: -37.80684218, longitude: 145.03075507 },
      { latitude: -37.80684397, longitude: 145.03081352 },
      { latitude: -37.80686113, longitude: 145.03098288 },
    ],
  },

  // Route 82 — Wests Rd / Williamson Rd corner: the GTFS shape cuts the corner.
  // Replace that run with the OSM curve around the turn.
  {
    match: [
      { latitude: -37.77491659, longitude: 144.88195965 },
      { latitude: -37.77493558, longitude: 144.88195355 },
      { latitude: -37.77498143, longitude: 144.88193215 },
      { latitude: -37.77502894, longitude: 144.88189832 },
      { latitude: -37.7750497, longitude: 144.88188002 },
      { latitude: -37.77507516, longitude: 144.88185261 },
      { latitude: -37.77509677, longitude: 144.88181634 },
    ],
    replacement: [
      { latitude: -37.7748966, longitude: 144.8819638 },
      { latitude: -37.7749457, longitude: 144.88196 },
      { latitude: -37.7749644, longitude: 144.8819617 },
      { latitude: -37.7749832, longitude: 144.8819645 },
      { latitude: -37.7750034, longitude: 144.88197 },
      { latitude: -37.7750216, longitude: 144.8819766 },
      { latitude: -37.7750341, longitude: 144.8819819 },
      { latitude: -37.7750391, longitude: 144.8819851 },
      { latitude: -37.7750534, longitude: 144.881996 },
      { latitude: -37.7750534, longitude: 144.881996 },
      { latitude: -37.7750663, longitude: 144.8820086 },
      { latitude: -37.7750833, longitude: 144.8820301 },
      { latitude: -37.7750966, longitude: 144.8820493 },
      { latitude: -37.7751088, longitude: 144.882071 },
      { latitude: -37.7751205, longitude: 144.8820989 },
      { latitude: -37.7751268, longitude: 144.8821193 },
      { latitude: -37.7751324, longitude: 144.882144 },
      { latitude: -37.7751385, longitude: 144.8821778 },
    ],
  },
];

// A "rogue" point is a spike: it sits further than this from both its neighbours
// while the neighbours themselves are within this of each other (an out-and-back GPS
// glitch). Tunable — raise to only catch gross spikes, lower to catch tighter ones.
export const ROGUE_JUMP_METERS = 1000;

// Drop rogue spike points, joining the neighbours directly. A point is only removed
// when it's > `maxJumpMeters` from BOTH the previous (last-kept) and next point AND
// those two are within `maxJumpMeters` of each other — so a genuinely sparse straight
// run (where consecutive points are legitimately far apart) is never collapsed.
export function removeRoguePoints(pts: Point[], maxJumpMeters: number = ROGUE_JUMP_METERS): Point[] {
  if (pts.length < 3) return pts;
  const out: Point[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = out[out.length - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    const rogue =
      haversine(prev, cur) > maxJumpMeters &&
      haversine(cur, next) > maxJumpMeters &&
      haversine(prev, next) <= maxJumpMeters;
    if (!rogue) out.push(cur);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

const SEG_MATCH_M = 2; // metres tolerance when matching a flagged segment point

// Apply every REPLACE_SEGMENTS rule to a point list: each matched run is swapped for
// its replacement (an empty replacement deletes the run, joining the neighbours).
export function replaceFlaggedSegments(pts: Point[]): Point[] {
  let out = pts;
  for (const { match, replacement } of REPLACE_SEGMENTS) {
    // A single-point match is allowed (swap one vertex for a run); only an empty
    // match is meaningless. The coordinate + 2 m tolerance keeps it location-specific.
    if (match.length < 1) continue;
    const same = (a: Point, b: Point) => haversine(a, b) <= SEG_MATCH_M;
    const next: Point[] = [];
    let i = 0;
    while (i < out.length) {
      if (i + match.length <= out.length && match.every((sp, k) => same(out[i + k], sp))) {
        next.push(...replacement);
        i += match.length;
      } else {
        next.push(out[i++]);
      }
    }
    out = next;
  }
  return out;
}
