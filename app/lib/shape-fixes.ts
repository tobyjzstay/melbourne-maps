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

  // Route 86 — replaces a run through the CBD with the OSM alignment.
  // {
  //   match: [
  //     { latitude: -37.81318719, longitude: 144.95129976 },
  //     { latitude: -37.81318289, longitude: 144.95134271 },
  //     { latitude: -37.81318402, longitude: 144.95136596 },
  //     { latitude: -37.81318731, longitude: 144.95139461 },
  //     { latitude: -37.81319636, longitude: 144.95142276 },
  //     { latitude: -37.8132056, longitude: 144.95144579 },
  //     { latitude: -37.8132256, longitude: 144.95148193 },
  //     { latitude: -37.81325203, longitude: 144.95150959 },
  //     { latitude: -37.81331718, longitude: 144.95155039 },
  //     { latitude: -37.81364527, longitude: 144.95170933 },
  //     { latitude: -37.81378978, longitude: 144.95177485 },
  //     { latitude: -37.81391299, longitude: 144.95182245 },
  //     { latitude: -37.81406893, longitude: 144.95188675 },
  //     { latitude: -37.81434487, longitude: 144.95201635 },
  //     { latitude: -37.81471684, longitude: 144.95218498 },
  //     { latitude: -37.81496148, longitude: 144.95230272 },
  //     { latitude: -37.81605606, longitude: 144.95280081 },
  //     { latitude: -37.81694242, longitude: 144.95320845 },
  //     { latitude: -37.81696498, longitude: 144.95322601 },
  //     { latitude: -37.817, longitude: 144.95327025 },
  //     { latitude: -37.81701982, longitude: 144.95330674 },
  //     { latitude: -37.8170241, longitude: 144.95334513 },
  //     { latitude: -37.81701852, longitude: 144.95342355 },
  //     { latitude: -37.81700918, longitude: 144.95347732 },
  //     { latitude: -37.81683498, longitude: 144.95407841 },
  //     { latitude: -37.81654566, longitude: 144.95508254 },
  //     { latitude: -37.8157312, longitude: 144.95788757 },
  //     { latitude: -37.8156778, longitude: 144.95807159 },
  //     { latitude: -37.81566263, longitude: 144.95811711 },
  //     { latitude: -37.8156076, longitude: 144.95833196 },
  //     { latitude: -37.81524279, longitude: 144.95963076 },
  //     { latitude: -37.81511276, longitude: 144.96007838 },
  //     { latitude: -37.81498512, longitude: 144.96053458 },
  //     { latitude: -37.81464818, longitude: 144.96171104 },
  //     { latitude: -37.81457882, longitude: 144.96196786 },
  //     { latitude: -37.8142721, longitude: 144.96302239 },
  //     { latitude: -37.81418654, longitude: 144.96332735 },
  //     { latitude: -37.81408619, longitude: 144.96365806 },
  //     { latitude: -37.81347616, longitude: 144.96574211 },
  //     { latitude: -37.81326677, longitude: 144.96644907 },
  //     { latitude: -37.81290648, longitude: 144.96763407 },
  //     { latitude: -37.81246301, longitude: 144.96915871 },
  //     { latitude: -37.81209667, longitude: 144.97042825 },
  //     { latitude: -37.81208157, longitude: 144.97048819 },
  //     { latitude: -37.8120156, longitude: 144.9707073 },
  //     { latitude: -37.81154096, longitude: 144.97233532 },
  //     { latitude: -37.81149541, longitude: 144.97248435 },
  //     { latitude: -37.81140784, longitude: 144.97278924 },
  //     { latitude: -37.81138759, longitude: 144.97283818 },
  //     { latitude: -37.81137002, longitude: 144.9728699 },
  //     { latitude: -37.81135779, longitude: 144.97288671 },
  //     { latitude: -37.81132297, longitude: 144.97292162 },
  //     { latitude: -37.81128363, longitude: 144.97294473 },
  //     { latitude: -37.81125731, longitude: 144.97295488 },
  //     { latitude: -37.81121254, longitude: 144.97296122 },
  //     { latitude: -37.81117804, longitude: 144.97295705 },
  //     { latitude: -37.81115568, longitude: 144.97295096 },
  //     { latitude: -37.81101712, longitude: 144.97290091 },
  //     { latitude: -37.81091894, longitude: 144.9728518 },
  //     { latitude: -37.81085691, longitude: 144.97282884 },
  //     { latitude: -37.81080581, longitude: 144.97281286 },
  //     { latitude: -37.81074872, longitude: 144.97279977 },
  //     { latitude: -37.81067071, longitude: 144.97278612 },
  //     { latitude: -37.81055128, longitude: 144.97276916 },
  //     { latitude: -37.81048166, longitude: 144.9727663 },
  //     { latitude: -37.81040768, longitude: 144.97276684 },
  //     { latitude: -37.81025641, longitude: 144.97277927 },
  //     { latitude: -37.81013664, longitude: 144.97279504 },
  //     { latitude: -37.80994813, longitude: 144.97282712 },
  //     { latitude: -37.80947082, longitude: 144.97289788 },
  //     { latitude: -37.80937097, longitude: 144.97291367 },
  //     { latitude: -37.80911964, longitude: 144.97296087 },
  //     { latitude: -37.80870921, longitude: 144.97304274 },
  //     { latitude: -37.80816199, longitude: 144.97313574 },
  //     { latitude: -37.80788716, longitude: 144.97317949 },
  //     { latitude: -37.8076336, longitude: 144.97322834 },
  //   ],
  //   replacement: [
  //     { latitude: -37.81314626, longitude: 144.95142301 },
  //     { latitude: -37.81308861, longitude: 144.95162645 },
  //     { latitude: -37.81273136, longitude: 144.95289436 },
  //     { latitude: -37.81245768, longitude: 144.95383826 },
  //     { latitude: -37.8124195, longitude: 144.95398005 },
  //     { latitude: -37.81162945, longitude: 144.95669487 },
  //     { latitude: -37.81095499, longitude: 144.95902183 },
  //     { latitude: -37.81053263, longitude: 144.96053159 },
  //     { latitude: -37.81038319, longitude: 144.96104003 },
  //     { latitude: -37.80963793, longitude: 144.96360263 },
  //     { latitude: -37.809533, longitude: 144.96397069 },
  //     { latitude: -37.80928917, longitude: 144.96480158 },
  //     { latitude: -37.80888957, longitude: 144.96614594 },
  //     { latitude: -37.80846258, longitude: 144.96762224 },
  //     { latitude: -37.8081508, longitude: 144.96869451 },
  //     { latitude: -37.80811669, longitude: 144.96882255 },
  //     { latitude: -37.80808632, longitude: 144.96891686 },
  //     { latitude: -37.80768654, longitude: 144.97029004 },
  //     { latitude: -37.80764444, longitude: 144.97044101 },
  //     { latitude: -37.80758887, longitude: 144.97062563 },
  //     { latitude: -37.80756608, longitude: 144.97072076 },
  //     { latitude: -37.80755386, longitude: 144.97080094 },
  //     { latitude: -37.80755338, longitude: 144.97088296 },
  //     { latitude: -37.80755872, longitude: 144.97094199 },
  //     { latitude: -37.8075747, longitude: 144.97103254 },
  //     { latitude: -37.80766539, longitude: 144.97144782 },
  //     { latitude: -37.8077029, longitude: 144.97165295 },
  //     { latitude: -37.80774263, longitude: 144.97185075 },
  //     { latitude: -37.80775133, longitude: 144.97191684 },
  //     { latitude: -37.80777893, longitude: 144.97220073 },
  //     { latitude: -37.80784903, longitude: 144.97283319 },
  //     { latitude: -37.8078539, longitude: 144.9728775 },
  //     { latitude: -37.8078513, longitude: 144.9729096 },
  //     { latitude: -37.8078479, longitude: 144.9729373 },
  //     { latitude: -37.8078435, longitude: 144.9729683 },
  //     { latitude: -37.8078371, longitude: 144.9729999 },
  //     { latitude: -37.8078347, longitude: 144.9730079 },
  //     { latitude: -37.807831, longitude: 144.9730167 },
  //     { latitude: -37.8078193, longitude: 144.9730447 },
  //     { latitude: -37.8077989, longitude: 144.9730906 },
  //     { latitude: -37.8077881, longitude: 144.9731061 },
  //     { latitude: -37.8077776, longitude: 144.9731231 },
  //     { latitude: -37.807757, longitude: 144.9731485 },
  //     { latitude: -37.8077425, longitude: 144.973167 },
  //     { latitude: -37.8077321, longitude: 144.9731744 },
  //     { latitude: -37.8077289, longitude: 144.9731796 },
  //     { latitude: -37.8077049, longitude: 144.9731969 },
  //     { latitude: -37.8076784, longitude: 144.9732117 },
  //     { latitude: -37.8076332, longitude: 144.9732255 },
  //     { latitude: -37.807609, longitude: 144.9732315 },
  //   ],
  // },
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
