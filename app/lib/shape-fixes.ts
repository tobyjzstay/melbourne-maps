import { haversine, Point } from "./geo";

// A shape correction: find `match` as a contiguous sub-sequence of a geometry (small
// tolerance for float rounding) and swap it for `replacement`, joining the points
// before and after the match to the replacement's ends. An empty `replacement` is a
// pure deletion (neighbours joined directly). PTV reuses broken runs across route
// variants, so the ingest applies every entry to every geometry. Points are [lat, lon].
export type ReplaceSegment = { match: Point[]; replacement: Point[] };
export const REPLACE_SEGMENTS: ReplaceSegment[] = [
  // Broken shape fixes

  // Nicholson St & Victoria Pde (inbound)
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
    replacement: [
      { latitude: -37.807967, longitude: 144.973567 },
      { latitude: -37.807885, longitude: 144.972829 },
    ],
  },

  // Clarendon St Junction & Normanby Rd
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

  // Cotham Rd & Glenferrie Rd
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

  // Kew Shopping Centre & High St (outbound) - 109
  {
    match: [
      { latitude: -37.80687127, longitude: 145.03054394 },
      { latitude: -37.80693814, longitude: 145.03164882 },
    ],
    replacement: [
      { latitude: -37.80687127, longitude: 145.03054394 },
      { latitude: -37.8068618, longitude: 145.03058645 },
      { latitude: -37.80684838, longitude: 145.03066211 },
      { latitude: -37.80684218, longitude: 145.03075507 },
      { latitude: -37.80684397, longitude: 145.03081352 },
      { latitude: -37.80686113, longitude: 145.03098288 },
      { latitude: -37.80693814, longitude: 145.03164882 },
    ],
  },

  // Williamson Rd (outbound) - 82
  {
    match: [
      { latitude: -37.77491659, longitude: 144.88195965 },
      { latitude: -37.77493558, longitude: 144.88195355 },
      { latitude: -37.77498143, longitude: 144.88193215 },
      { latitude: -37.77502894, longitude: 144.88189832 },
      { latitude: -37.7750497, longitude: 144.88188002 },
      { latitude: -37.77507516, longitude: 144.88185261 },
      { latitude: -37.77509677, longitude: 144.88181634 },
      { latitude: -37.7755224, longitude: 144.88540276 },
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
      { latitude: -37.7755224, longitude: 144.88540276 },
    ],
  },

  // Melrose St & Flemington Rd (outbound) - 57
  {
    match: [
      { latitude: -37.78980997, longitude: 144.94266145 },
      { latitude: -37.78994636, longitude: 144.94288569 },
      { latitude: -37.79039372, longitude: 144.94345379 },
      { latitude: -37.79233231, longitude: 144.94588486 },
      { latitude: -37.79327389, longitude: 144.94708037 },
      { latitude: -37.7933831, longitude: 144.94720374 },
      { latitude: -37.79342964, longitude: 144.94725253 },
      { latitude: -37.79345692, longitude: 144.94727222 },
      { latitude: -37.79349489, longitude: 144.94728945 },
      { latitude: -37.79042794, longitude: 144.94344228 },
      { latitude: -37.78980997, longitude: 144.94266145 },
    ],
    replacement: [{ latitude: -37.78980997, longitude: 144.94266145 }],
  },

  // Melrose St & Flemington Rd (inbound) - 59
  {
    match: [
      { latitude: -37.7933831, longitude: 144.94720374 },
      { latitude: -37.79342964, longitude: 144.94725253 },
      { latitude: -37.79345692, longitude: 144.94727222 },
      { latitude: -37.79349489, longitude: 144.94728945 },
      { latitude: -37.79049206, longitude: 144.94352249 },
      { latitude: -37.78980997, longitude: 144.94266145 },
      { latitude: -37.78994636, longitude: 144.94288569 },
      { latitude: -37.79040671, longitude: 144.94347023 },
      { latitude: -37.79233231, longitude: 144.94588486 },
      { latitude: -37.79316342, longitude: 144.94694192 },
      { latitude: -37.79327389, longitude: 144.94708037 },
      { latitude: -37.79337664, longitude: 144.9471954 },
    ],
    replacement: [{ latitude: -37.79337664, longitude: 144.9471954 }],
  },

  // Melrose St & Flemington Rd (outbound) - 57a
  // The 57a short working terminates here, and the feed draws the DEAD RUN that follows: past the stop
  // to the crossover 95 m up Flemington Rd, over it, and back on the opposite track — so the line ended
  // at the inbound platform, across from the stop the trip's last stop_time names. Ends it at the
  // outbound stop instead. The same spur in the 59's shapes is cut by the two entries above.
  {
    match: [
      { latitude: -37.79340863, longitude: 144.94717941 },
      { latitude: -37.79042794, longitude: 144.94344228 },
      { latitude: -37.78980997, longitude: 144.94266145 },
      { latitude: -37.78994636, longitude: 144.94288569 },
      { latitude: -37.79039372, longitude: 144.94345379 },
    ],
    replacement: [
      { latitude: -37.79340863, longitude: 144.94717941 },
      { latitude: -37.79042794, longitude: 144.94344228 },
    ],
  },

  // Melrose St & Flemington Rd (inbound) - 57a
  // The same dead run, at the other end of the same manoeuvre: the return trip's shape starts on the
  // OUTBOUND track, runs up to the crossover and back before heading for the city, so the line began
  // across the road from the stop passengers board at. Starts it where the tram is once it is on the
  // inbound track — which is also the point the 59 carries, so the corridor still shares its edges.
  {
    match: [
      { latitude: -37.79049206, longitude: 144.94352249 },
      { latitude: -37.78980997, longitude: 144.94266145 },
      { latitude: -37.78994636, longitude: 144.94288569 },
      { latitude: -37.79040671, longitude: 144.94347023 },
      { latitude: -37.79233231, longitude: 144.94588486 },
    ],
    replacement: [
      { latitude: -37.79040671, longitude: 144.94347023 },
      { latitude: -37.79233231, longitude: 144.94588486 },
    ],
  },

  // Essendon Station (inbound) - 59
  {
    match: [
      { latitude: -37.75484791, longitude: 144.91739992 },
      { latitude: -37.75480326, longitude: 144.91736201 },
      { latitude: -37.75484403, longitude: 144.91740479 },
      { latitude: -37.75488914, longitude: 144.91746902 },
      { latitude: -37.75491972, longitude: 144.9175315 },
      { latitude: -37.75495838, longitude: 144.91763858 },
      { latitude: -37.75498214, longitude: 144.91772849 },
      { latitude: -37.75499179, longitude: 144.91779541 },
      { latitude: -37.75577509, longitude: 144.92485374 },
      { latitude: -37.75586273, longitude: 144.92565445 },
      { latitude: -37.75587511, longitude: 144.92584581 },
      { latitude: -37.75588211, longitude: 144.92591599 },
      { latitude: -37.75589823, longitude: 144.92598171 },
      { latitude: -37.75591841, longitude: 144.92602712 },
      { latitude: -37.75593104, longitude: 144.92604844 },
      { latitude: -37.75595887, longitude: 144.92608331 },
      { latitude: -37.75599538, longitude: 144.92611464 },
      { latitude: -37.75603442, longitude: 144.92613636 },
      { latitude: -37.75605203, longitude: 144.92614347 },
      { latitude: -37.75608051, longitude: 144.92614915 },
      { latitude: -37.75648829, longitude: 144.92620518 },
      { latitude: -37.75698668, longitude: 144.92628922 },
      { latitude: -37.75762101, longitude: 144.92639114 },
      { latitude: -37.75791569, longitude: 144.92644217 },
      { latitude: -37.75808026, longitude: 144.92646311 },
      { latitude: -37.758143, longitude: 144.92646442 },
      { latitude: -37.75822124, longitude: 144.92646019 },
      { latitude: -37.76170564, longitude: 144.92585593 },
      { latitude: -37.76247762, longitude: 144.9257196 },
      { latitude: -37.76353567, longitude: 144.92553918 },
      { latitude: -37.76431864, longitude: 144.92540242 },
      { latitude: -37.76505169, longitude: 144.92527126 },
      { latitude: -37.76540306, longitude: 144.92519435 },
      { latitude: -37.7658564, longitude: 144.92511572 },
      { latitude: -37.7657255, longitude: 144.92511246 },
      { latitude: -37.76566848, longitude: 144.92511394 },
      { latitude: -37.7650476, longitude: 144.92523357 },
      { latitude: -37.76402013, longitude: 144.92541565 },
      { latitude: -37.76377749, longitude: 144.9254541 },
      { latitude: -37.76280826, longitude: 144.92562705 },
      { latitude: -37.76148991, longitude: 144.92585674 },
      { latitude: -37.7588611, longitude: 144.92631281 },
      { latitude: -37.75822596, longitude: 144.92642124 },
      { latitude: -37.75819152, longitude: 144.92642527 },
      { latitude: -37.75814056, longitude: 144.92642805 },
      { latitude: -37.75810134, longitude: 144.92642699 },
      { latitude: -37.7579397, longitude: 144.92640858 },
      { latitude: -37.75699498, longitude: 144.92624892 },
      { latitude: -37.75649447, longitude: 144.92616687 },
      { latitude: -37.75621816, longitude: 144.92612578 },
      { latitude: -37.75612461, longitude: 144.92611511 },
      { latitude: -37.75606984, longitude: 144.92610075 },
      { latitude: -37.75603704, longitude: 144.92608555 },
      { latitude: -37.75602082, longitude: 144.92607522 },
      { latitude: -37.75599942, longitude: 144.92605755 },
      { latitude: -37.75598197, longitude: 144.92603885 },
      { latitude: -37.7559484, longitude: 144.92599019 },
      { latitude: -37.75593109, longitude: 144.92595412 },
      { latitude: -37.75592224, longitude: 144.92592735 },
      { latitude: -37.75590973, longitude: 144.92586164 },
      { latitude: -37.75590156, longitude: 144.92578162 },
      { latitude: -37.75589318, longitude: 144.92565383 },
      { latitude: -37.75587677, longitude: 144.92549492 },
      { latitude: -37.75544114, longitude: 144.92156295 },
      { latitude: -37.75537592, longitude: 144.9210027 },
      { latitude: -37.75535364, longitude: 144.92077688 },
      { latitude: -37.75527682, longitude: 144.92011595 },
      { latitude: -37.7550184, longitude: 144.91776118 },
      { latitude: -37.75500387, longitude: 144.91766318 },
      { latitude: -37.75498993, longitude: 144.91761375 },
      { latitude: -37.75497078, longitude: 144.91756502 },
      { latitude: -37.75494243, longitude: 144.91751111 },
      { latitude: -37.75491186, longitude: 144.91746963 },
      { latitude: -37.75487514, longitude: 144.91742639 },
      { latitude: -37.75484791, longitude: 144.91739992 },
      { latitude: -37.75458419, longitude: 144.91716828 },
    ],
    replacement: [
      { latitude: -37.75484791, longitude: 144.91739992 },
      { latitude: -37.75458419, longitude: 144.91716828 },
    ],
  },

  // Essendon Station (outbound) - 59
  {
    match: [
      { latitude: -37.7658564, longitude: 144.92511572 },
      { latitude: -37.7657255, longitude: 144.92511246 },
      { latitude: -37.76566848, longitude: 144.92511394 },
      { latitude: -37.7650476, longitude: 144.92523357 },
      { latitude: -37.76402013, longitude: 144.92541565 },
      { latitude: -37.76377749, longitude: 144.9254541 },
      { latitude: -37.76280826, longitude: 144.92562705 },
      { latitude: -37.76148991, longitude: 144.92585674 },
      { latitude: -37.7588611, longitude: 144.92631281 },
      { latitude: -37.75822596, longitude: 144.92642124 },
      { latitude: -37.75819152, longitude: 144.92642527 },
      { latitude: -37.75814056, longitude: 144.92642805 },
      { latitude: -37.75810134, longitude: 144.92642699 },
      { latitude: -37.7579397, longitude: 144.92640858 },
      { latitude: -37.75699498, longitude: 144.92624892 },
      { latitude: -37.75649447, longitude: 144.92616687 },
      { latitude: -37.75621816, longitude: 144.92612578 },
      { latitude: -37.75612461, longitude: 144.92611511 },
      { latitude: -37.75606984, longitude: 144.92610075 },
      { latitude: -37.75603704, longitude: 144.92608555 },
      { latitude: -37.75602082, longitude: 144.92607522 },
      { latitude: -37.75599942, longitude: 144.92605755 },
      { latitude: -37.75598197, longitude: 144.92603885 },
      { latitude: -37.7559484, longitude: 144.92599019 },
      { latitude: -37.75593109, longitude: 144.92595412 },
      { latitude: -37.75592224, longitude: 144.92592735 },
      { latitude: -37.75590973, longitude: 144.92586164 },
      { latitude: -37.75590156, longitude: 144.92578162 },
      { latitude: -37.75589318, longitude: 144.92565383 },
      { latitude: -37.75587677, longitude: 144.92549492 },
      { latitude: -37.75544114, longitude: 144.92156295 },
      { latitude: -37.75537592, longitude: 144.9210027 },
      { latitude: -37.75535364, longitude: 144.92077688 },
      { latitude: -37.75527682, longitude: 144.92011595 },
      { latitude: -37.75501374, longitude: 144.91772204 },
      { latitude: -37.75499745, longitude: 144.91763612 },
      { latitude: -37.75498149, longitude: 144.91759003 },
      { latitude: -37.75496048, longitude: 144.91754352 },
      { latitude: -37.7549279, longitude: 144.91748984 },
      { latitude: -37.75487514, longitude: 144.91742639 },
      { latitude: -37.75485112, longitude: 144.91740312 },
      { latitude: -37.75480326, longitude: 144.91736201 },
      { latitude: -37.75484403, longitude: 144.91740479 },
      { latitude: -37.75487387, longitude: 144.91744595 },
      { latitude: -37.75488914, longitude: 144.91746902 },
      { latitude: -37.75491108, longitude: 144.91751188 },
      { latitude: -37.75492886, longitude: 144.91755428 },
      { latitude: -37.75495904, longitude: 144.91764049 },
      { latitude: -37.75497569, longitude: 144.91770052 },
      { latitude: -37.75498616, longitude: 144.91775244 },
      { latitude: -37.75539767, longitude: 144.92144873 },
      { latitude: -37.75586273, longitude: 144.92565445 },
      { latitude: -37.75587312, longitude: 144.92581454 },
      { latitude: -37.75588017, longitude: 144.92589754 },
      { latitude: -37.75588621, longitude: 144.9259388 },
      { latitude: -37.75590429, longitude: 144.92599834 },
      { latitude: -37.75591841, longitude: 144.92602712 },
      { latitude: -37.75594626, longitude: 144.92606868 },
      { latitude: -37.75596978, longitude: 144.92609413 },
      { latitude: -37.75599538, longitude: 144.92611464 },
      { latitude: -37.7560156, longitude: 144.9261269 },
      { latitude: -37.75605203, longitude: 144.92614347 },
      { latitude: -37.75608051, longitude: 144.92614915 },
      { latitude: -37.75648829, longitude: 144.92620518 },
      { latitude: -37.75698668, longitude: 144.92628922 },
      { latitude: -37.75762101, longitude: 144.92639114 },
      { latitude: -37.75791569, longitude: 144.92644217 },
      { latitude: -37.75806257, longitude: 144.92646179 },
      { latitude: -37.758143, longitude: 144.92646442 },
      { latitude: -37.75822124, longitude: 144.92646019 },
      { latitude: -37.75864449, longitude: 144.92638674 },
      { latitude: -37.76161577, longitude: 144.92587025 },
      { latitude: -37.76431217, longitude: 144.92540351 },
      { latitude: -37.76505169, longitude: 144.92527126 },
      { latitude: -37.76540306, longitude: 144.92519435 },
      { latitude: -37.7658564, longitude: 144.92511572 },
    ],
    replacement: [
      { latitude: -37.7658564, longitude: 144.92511572 },
      { latitude: -37.7658564, longitude: 144.92511572 },
    ],
  },

  // Lygon St & Elgin St (inbound) - 1, 6
  {
    match: [
      { latitude: -37.79701333, longitude: 144.96600121 },
      { latitude: -37.79690558, longitude: 144.96523066 },
      { latitude: -37.79690932, longitude: 144.96530664 },
      { latitude: -37.79690538, longitude: 144.96542293 },
      { latitude: -37.79690759, longitude: 144.96549306 },
      { latitude: -37.79701069, longitude: 144.96642206 },
      { latitude: -37.79709723, longitude: 144.96722784 },
      { latitude: -37.79710119, longitude: 144.96728497 },
      { latitude: -37.79709954, longitude: 144.9673301 },
      { latitude: -37.79708993, longitude: 144.96737908 },
      { latitude: -37.79707618, longitude: 144.9674233 },
      { latitude: -37.79706681, longitude: 144.96744388 },
      { latitude: -37.79704306, longitude: 144.96748292 },
      { latitude: -37.79701331, longitude: 144.96751894 },
      { latitude: -37.79698069, longitude: 144.96754505 },
      { latitude: -37.79694183, longitude: 144.96756497 },
      { latitude: -37.79691924, longitude: 144.96757206 },
      { latitude: -37.79685594, longitude: 144.96758538 },
      { latitude: -37.79618026, longitude: 144.96770156 },
      { latitude: -37.79414828, longitude: 144.9680465 },
      { latitude: -37.79256801, longitude: 144.96831998 },
      { latitude: -37.79244566, longitude: 144.9683373 },
      { latitude: -37.79221219, longitude: 144.96838072 },
      { latitude: -37.78956126, longitude: 144.96883443 },
      { latitude: -37.78846528, longitude: 144.96902944 },
      { latitude: -37.7878323, longitude: 144.96913466 },
      { latitude: -37.78736809, longitude: 144.96921754 },
      { latitude: -37.78727478, longitude: 144.96923611 },
      { latitude: -37.78574609, longitude: 144.96949132 },
      { latitude: -37.78553376, longitude: 144.96952722 },
      { latitude: -37.78548177, longitude: 144.96953818 },
      { latitude: -37.78407656, longitude: 144.96975798 },
      { latitude: -37.78402242, longitude: 144.96976423 },
      { latitude: -37.78308603, longitude: 144.9699176 },
      { latitude: -37.78301094, longitude: 144.96992681 },
      { latitude: -37.78235063, longitude: 144.97003026 },
      { latitude: -37.78170387, longitude: 144.97013573 },
      { latitude: -37.78156588, longitude: 144.97016073 },
      { latitude: -37.78058817, longitude: 144.9703117 },
      { latitude: -37.77937748, longitude: 144.97050253 },
      { latitude: -37.77930301, longitude: 144.97051115 },
      { latitude: -37.77905686, longitude: 144.97055626 },
      { latitude: -37.77876026, longitude: 144.97060218 },
      { latitude: -37.7782285, longitude: 144.97069223 },
      { latitude: -37.77760774, longitude: 144.97078005 },
      { latitude: -37.77782481, longitude: 144.97078865 },
      { latitude: -37.77812359, longitude: 144.97074925 },
      { latitude: -37.77906098, longitude: 144.97059622 },
      { latitude: -37.77931006, longitude: 144.97056477 },
      { latitude: -37.77983749, longitude: 144.97047371 },
      { latitude: -37.78059259, longitude: 144.97034871 },
      { latitude: -37.78072746, longitude: 144.97033071 },
      { latitude: -37.78131399, longitude: 144.97023348 },
      { latitude: -37.78157111, longitude: 144.97019795 },
      { latitude: -37.78173419, longitude: 144.97016998 },
      { latitude: -37.78178909, longitude: 144.97016553 },
      { latitude: -37.78188001, longitude: 144.97014907 },
      { latitude: -37.78235439, longitude: 144.97007626 },
      { latitude: -37.78309008, longitude: 144.96995359 },
      { latitude: -37.78399467, longitude: 144.96980666 },
      { latitude: -37.78408092, longitude: 144.96979624 },
      { latitude: -37.78436018, longitude: 144.96975374 },
      { latitude: -37.78548602, longitude: 144.96957588 },
      { latitude: -37.78553711, longitude: 144.96956483 },
      { latitude: -37.78727912, longitude: 144.96927369 },
      { latitude: -37.78846964, longitude: 144.96906827 },
      { latitude: -37.78937909, longitude: 144.96890505 },
      { latitude: -37.79212997, longitude: 144.96843112 },
      { latitude: -37.79242784, longitude: 144.96838083 },
      { latitude: -37.79254678, longitude: 144.96836406 },
      { latitude: -37.79299127, longitude: 144.96828238 },
      { latitude: -37.7938053, longitude: 144.96814595 },
      { latitude: -37.79618559, longitude: 144.96773912 },
      { latitude: -37.79693729, longitude: 144.96760984 },
      { latitude: -37.7969827, longitude: 144.96759882 },
      { latitude: -37.79700142, longitude: 144.96759241 },
      { latitude: -37.7970343, longitude: 144.96757572 },
      { latitude: -37.79706323, longitude: 144.96755528 },
      { latitude: -37.79709241, longitude: 144.96752279 },
      { latitude: -37.79711875, longitude: 144.96748278 },
      { latitude: -37.7971382, longitude: 144.96743988 },
      { latitude: -37.79714942, longitude: 144.96740051 },
      { latitude: -37.79715632, longitude: 144.96735648 },
      { latitude: -37.79715772, longitude: 144.96730216 },
      { latitude: -37.79715517, longitude: 144.96726395 },
      { latitude: -37.79705799, longitude: 144.96636443 },
      { latitude: -37.7970285, longitude: 144.96611278 },
      { latitude: -37.79686296, longitude: 144.96491838 },
    ],
    replacement: [
      { latitude: -37.79701333, longitude: 144.96600121 },
      { latitude: -37.79686296, longitude: 144.96491838 },
    ],
  },

  // Prahran & Chapel St (inbound) - 78
  {
    match: [
      { latitude: -37.87043147, longitude: 144.98998647 },
      { latitude: -37.87136077, longitude: 144.98980785 },
      { latitude: -37.8713117, longitude: 144.98981032 },
      { latitude: -37.8712032, longitude: 144.98980497 },
      { latitude: -37.87115294, longitude: 144.98980634 },
    ],
    replacement: [
      { latitude: -37.87043147, longitude: 144.98998647 },
      { latitude: -37.87136077, longitude: 144.98980785 },
    ],
  },

  // High St & St Kilda Rd (outbound) - 6
  {
    match: [
      { latitude: -37.85014808, longitude: 144.98070557 },
      { latitude: -37.85015954, longitude: 144.98071185 },
      { latitude: -37.85016852, longitude: 144.98074172 },
    ],
    replacement: [
      { latitude: -37.85014808, longitude: 144.98070557 },
      { latitude: -37.85016852, longitude: 144.98074172 },
    ],
  },

  // Union St & St Kilda Rd (outbound) - 3, 5, 16, 64, 67
  {
    match: [
      { latitude: -37.85340106, longitude: 144.98178905 },
      { latitude: -37.85339788, longitude: 144.98178255 },
      { latitude: -37.8533093, longitude: 144.98175655 },
    ],
    replacement: [
      { latitude: -37.85340106, longitude: 144.98178905 },
      { latitude: -37.8533093, longitude: 144.98175655 },
    ],
  },

  // Bridport St & Montague St (outbound) - 1
  {
    match: [
      { latitude: -37.84071268, longitude: 144.95551804 },
      { latitude: -37.84069798, longitude: 144.9555381 },
      { latitude: -37.84068902, longitude: 144.95555687 },
    ],
    replacement: [
      { latitude: -37.84071268, longitude: 144.95551804 },
      { latitude: -37.84068902, longitude: 144.95555687 },
    ],
  },

  // Spring St & Flinders St (outbound) - 75
  {
    match: [
      { latitude: -37.81534702, longitude: 144.97453606 },
      { latitude: -37.81533794, longitude: 144.97457357 },
      { latitude: -37.81533808, longitude: 144.9745872 },
    ],
    replacement: [
      { latitude: -37.81534702, longitude: 144.97453606 },
      { latitude: -37.81533808, longitude: 144.9745872 },
    ],
  },

  // Highett Station (inbound) — 57 m out and back
  //
  // The line passes the platform (256), runs on 44 m (257), then jumps BACK behind where it started to
  // sit on the platform again (258) before carrying on. 258 is the intruder — 255-256-257 are evenly
  // spaced along the track and it duplicates a place the line has already been — so it goes and the run
  // is monotonic again. Keeping 257 rather than deleting both leaves the curve through the station
  // where it belongs; the platform is 14 m off the remaining line.
  {
    match: [
      { latitude: -37.94835326, longitude: 145.04181134 },
      { latitude: -37.94800131, longitude: 145.04156565 },
      { latitude: -37.94845171, longitude: 145.04187905 },
      { latitude: -37.94611613, longitude: 145.04024933 },
    ],
    replacement: [
      { latitude: -37.94835326, longitude: 145.04181134 },
      { latitude: -37.94800131, longitude: 145.04156565 },
      { latitude: -37.94611613, longitude: 145.04024933 },
    ],
  },

  // Highett Station (outbound) — the same spur, mirrored
  //
  // Same fault the other way round, and a different point to drop: here the line reaches the platform
  // (386) and then goes BACK 53 m (387) before continuing, so 387 is the one that has to go.
  {
    match: [
      { latitude: -37.9480446, longitude: 145.04164348 },
      { latitude: -37.94843909, longitude: 145.04191683 },
      { latitude: -37.94801971, longitude: 145.04162593 },
      { latitude: -37.94939078, longitude: 145.04257541 },
    ],
    replacement: [
      { latitude: -37.9480446, longitude: 145.04164348 },
      { latitude: -37.94843909, longitude: 145.04191683 },
      { latitude: -37.94939078, longitude: 145.04257541 },
    ],
  },

  // Frankston, Flinders Street via City Loop (inbound) — the whole CBD run
  //
  // The feed does not draw this trip as a path at all. It draws stubs: out to Flinders Street and back,
  // out to Parliament and back, out from Flagstaff to Melbourne Central and back, which is why the map
  // showed 180° hairpins at Parliament and Federation Square and no link at all between Melbourne
  // Central and Parliament — the one the train actually runs through.
  //
  // Replaced with the Caulfield Loop bore itself, from OSM (data/rail-track.json.gz, the only one of the
  // four bores whose surface end is on the Richmond viaduct). It runs the way the trip does: viaduct →
  // Parliament (22 m from the platform) → Melbourne Central (5 m) → Flagstaff (21 m) → Southern Cross,
  // where the shape's own run to Flinders Street picks up again. The ends were already in the shape —
  // the bore's first point is 6 m from vertex 606 and its last is the same coordinate as vertex 849 — so
  // the join needs no invention at either end.
  //
  // The matched run is byte-identical in all 22 Frankston loop geometries (67 shape_ids), so this entry
  // is the whole fix. Platforms confirm the path: 1,558 trips a day run Richmond platform 3 → Parliament
  // platform 2, which is the Caulfield loop and no other.
  {
    match: [
      { latitude: -37.82120797, longitude: 144.98201241 },
      { latitude: -37.82101681, longitude: 144.98175883 },
      { latitude: -37.82080622, longitude: 144.98150214 },
      { latitude: -37.820626, longitude: 144.981277 },
      { latitude: -37.8205788, longitude: 144.98121535 },
      { latitude: -37.82049183, longitude: 144.98108912 },
      { latitude: -37.82032352, longitude: 144.98082241 },
      { latitude: -37.81996458, longitude: 144.9802076 },
      { latitude: -37.81935221, longitude: 144.97916677 },
      { latitude: -37.81929117, longitude: 144.97907562 },
      { latitude: -37.81923199, longitude: 144.97899873 },
      { latitude: -37.81912928, longitude: 144.97885328 },
      { latitude: -37.81888252, longitude: 144.97843208 },
      { latitude: -37.81880269, longitude: 144.97830179 },
      { latitude: -37.81869619, longitude: 144.9781193 },
      { latitude: -37.81863691, longitude: 144.97803106 },
      { latitude: -37.81857599, longitude: 144.97794718 },
      { latitude: -37.8184744, longitude: 144.97781409 },
      { latitude: -37.81829244, longitude: 144.97756697 },
      { latitude: -37.81821896, longitude: 144.97745469 },
      { latitude: -37.81790748, longitude: 144.97693348 },
      { latitude: -37.8176607, longitude: 144.97652716 },
      { latitude: -37.81735554, longitude: 144.9760068 },
      { latitude: -37.81716911, longitude: 144.97566224 },
      { latitude: -37.81708121, longitude: 144.97547175 },
      { latitude: -37.8169392, longitude: 144.97511097 },
      { latitude: -37.81683558, longitude: 144.97478709 },
      { latitude: -37.81676151, longitude: 144.97451523 },
      { latitude: -37.81670101, longitude: 144.97420915 },
      { latitude: -37.81667334, longitude: 144.97404655 },
      { latitude: -37.8166557, longitude: 144.97391719 },
      { latitude: -37.81663711, longitude: 144.97374275 },
      { latitude: -37.81662586, longitude: 144.97360765 },
      { latitude: -37.81661841, longitude: 144.97348358 },
      { latitude: -37.81661146, longitude: 144.9732526 },
      { latitude: -37.81661147, longitude: 144.97313298 },
      { latitude: -37.81661884, longitude: 144.97286468 },
      { latitude: -37.81662962, longitude: 144.97270069 },
      { latitude: -37.81665266, longitude: 144.97248922 },
      { latitude: -37.8166738, longitude: 144.97233563 },
      { latitude: -37.81669676, longitude: 144.97218266 },
      { latitude: -37.81673657, longitude: 144.97197164 },
      { latitude: -37.81677499, longitude: 144.97180099 },
      { latitude: -37.8168252, longitude: 144.97160809 },
      { latitude: -37.81692524, longitude: 144.97127421 },
      { latitude: -37.81707601, longitude: 144.97075627 },
      { latitude: -37.81718332, longitude: 144.97032109 },
      { latitude: -37.81722466, longitude: 144.97013695 },
      { latitude: -37.81734534, longitude: 144.96969321 },
      { latitude: -37.81739786, longitude: 144.96952013 },
      { latitude: -37.81759951, longitude: 144.96870793 },
      { latitude: -37.81776573, longitude: 144.96814105 },
      { latitude: -37.81741624, longitude: 144.96903875 },
      { latitude: -37.81735874, longitude: 144.96922686 },
      { latitude: -37.81714316, longitude: 144.96996776 },
      { latitude: -37.81703812, longitude: 144.97025713 },
      { latitude: -37.81689342, longitude: 144.97061484 },
      { latitude: -37.81686737, longitude: 144.97069258 },
      { latitude: -37.81684297, longitude: 144.97077265 },
      { latitude: -37.81672893, longitude: 144.97118325 },
      { latitude: -37.81626914, longitude: 144.97287255 },
      { latitude: -37.81615851, longitude: 144.97324624 },
      { latitude: -37.81607911, longitude: 144.9734814 },
      { latitude: -37.81595292, longitude: 144.97374192 },
      { latitude: -37.81584609, longitude: 144.97390729 },
      { latitude: -37.81571888, longitude: 144.97407185 },
      { latitude: -37.81554969, longitude: 144.97424221 },
      { latitude: -37.815419, longitude: 144.97434564 },
      { latitude: -37.8152418, longitude: 144.97445419 },
      { latitude: -37.81503311, longitude: 144.97454475 },
      { latitude: -37.81487697, longitude: 144.97458821 },
      { latitude: -37.81474878, longitude: 144.97460694 },
      { latitude: -37.81456868, longitude: 144.97460959 },
      { latitude: -37.81441401, longitude: 144.97459746 },
      { latitude: -37.81424918, longitude: 144.97456073 },
      { latitude: -37.81416769, longitude: 144.97453319 },
      { latitude: -37.81410969, longitude: 144.97450899 },
      { latitude: -37.81395442, longitude: 144.97443065 },
      { latitude: -37.81374342, longitude: 144.97432885 },
      { latitude: -37.81347769, longitude: 144.97418389 },
      { latitude: -37.81240472, longitude: 144.97352202 },
      { latitude: -37.81208732, longitude: 144.97334372 },
      { latitude: -37.81106566, longitude: 144.972873 },
      { latitude: -37.81208732, longitude: 144.97334372 },
      { latitude: -37.81240472, longitude: 144.97352202 },
      { latitude: -37.81347769, longitude: 144.97418389 },
      { latitude: -37.81374342, longitude: 144.97432885 },
      { latitude: -37.81395442, longitude: 144.97443065 },
      { latitude: -37.81410969, longitude: 144.97450899 },
      { latitude: -37.81416769, longitude: 144.97453319 },
      { latitude: -37.81424918, longitude: 144.97456073 },
      { latitude: -37.81441401, longitude: 144.97459746 },
      { latitude: -37.81456868, longitude: 144.97460959 },
      { latitude: -37.81474878, longitude: 144.97460694 },
      { latitude: -37.81487697, longitude: 144.97458821 },
      { latitude: -37.81503311, longitude: 144.97454475 },
      { latitude: -37.8152418, longitude: 144.97445419 },
      { latitude: -37.815419, longitude: 144.97434564 },
      { latitude: -37.81554969, longitude: 144.97424221 },
      { latitude: -37.81571888, longitude: 144.97407185 },
      { latitude: -37.81584609, longitude: 144.97390729 },
      { latitude: -37.81595292, longitude: 144.97374192 },
      { latitude: -37.81607911, longitude: 144.9734814 },
      { latitude: -37.81615851, longitude: 144.97324624 },
      { latitude: -37.81626914, longitude: 144.97287255 },
      { latitude: -37.81672893, longitude: 144.97118325 },
      { latitude: -37.81684297, longitude: 144.97077265 },
      { latitude: -37.81686737, longitude: 144.97069258 },
      { latitude: -37.81689342, longitude: 144.97061484 },
      { latitude: -37.81703812, longitude: 144.97025713 },
      { latitude: -37.81714316, longitude: 144.96996776 },
      { latitude: -37.81735874, longitude: 144.96922686 },
      { latitude: -37.81741624, longitude: 144.96903875 },
      { latitude: -37.81776573, longitude: 144.96814105 },
      { latitude: -37.81795366, longitude: 144.96748553 },
      { latitude: -37.81811586, longitude: 144.96690013 },
      { latitude: -37.81871266, longitude: 144.96484744 },
      { latitude: -37.81878197, longitude: 144.964603 },
      { latitude: -37.81901284, longitude: 144.9638153 },
      { latitude: -37.81907091, longitude: 144.96360843 },
      { latitude: -37.81919961, longitude: 144.96317673 },
      { latitude: -37.81925417, longitude: 144.96297097 },
      { latitude: -37.81929249, longitude: 144.96281064 },
      { latitude: -37.81932183, longitude: 144.96267283 },
      { latitude: -37.8192935, longitude: 144.96283788 },
      { latitude: -37.81925984, longitude: 144.96308476 },
      { latitude: -37.8192344, longitude: 144.96330732 },
      { latitude: -37.81929527, longitude: 144.96304402 },
      { latitude: -37.81934284, longitude: 144.9628614 },
      { latitude: -37.819416, longitude: 144.96262571 },
      { latitude: -37.81946946, longitude: 144.96241885 },
      { latitude: -37.81949176, longitude: 144.96231167 },
      { latitude: -37.81952751, longitude: 144.96207065 },
      { latitude: -37.81954216, longitude: 144.96191745 },
      { latitude: -37.81955327, longitude: 144.96178355 },
      { latitude: -37.81956839, longitude: 144.96149617 },
      { latitude: -37.8195816, longitude: 144.96132733 },
      { latitude: -37.81959749, longitude: 144.96117285 },
      { latitude: -37.81962892, longitude: 144.96094274 },
      { latitude: -37.8196628, longitude: 144.96075515 },
      { latitude: -37.8197037, longitude: 144.96056715 },
      { latitude: -37.8197386, longitude: 144.96042305 },
      { latitude: -37.81980144, longitude: 144.96020059 },
      { latitude: -37.82006841, longitude: 144.95928805 },
      { latitude: -37.8201525, longitude: 144.95903887 },
      { latitude: -37.82023781, longitude: 144.95881908 },
      { latitude: -37.82031908, longitude: 144.9586361 },
      { latitude: -37.82039877, longitude: 144.95847099 },
      { latitude: -37.82047498, longitude: 144.95832905 },
      { latitude: -37.82055947, longitude: 144.95818119 },
      { latitude: -37.82083534, longitude: 144.95774587 },
      { latitude: -37.82094462, longitude: 144.95756734 },
      { latitude: -37.82102183, longitude: 144.95742604 },
      { latitude: -37.82108533, longitude: 144.95729944 },
      { latitude: -37.82115488, longitude: 144.95713711 },
      { latitude: -37.8212033, longitude: 144.95700911 },
      { latitude: -37.82125533, longitude: 144.95684465 },
      { latitude: -37.82130428, longitude: 144.95665346 },
      { latitude: -37.82133411, longitude: 144.95650813 },
      { latitude: -37.82134816, longitude: 144.95642447 },
      { latitude: -37.8213671, longitude: 144.95628547 },
      { latitude: -37.82137568, longitude: 144.95619275 },
      { latitude: -37.82138892, longitude: 144.95597995 },
      { latitude: -37.82138946, longitude: 144.95586553 },
      { latitude: -37.8213848, longitude: 144.95569559 },
      { latitude: -37.82137846, longitude: 144.95560568 },
      { latitude: -37.82136714, longitude: 144.95549329 },
      { latitude: -37.82135638, longitude: 144.95539771 },
      { latitude: -37.82134283, longitude: 144.95530788 },
      { latitude: -37.82131523, longitude: 144.95516107 },
      { latitude: -37.82129852, longitude: 144.95508621 },
      { latitude: -37.82127913, longitude: 144.95500779 },
      { latitude: -37.82123088, longitude: 144.95484496 },
      { latitude: -37.82118338, longitude: 144.95470404 },
      { latitude: -37.82116071, longitude: 144.95464445 },
      { latitude: -37.82109183, longitude: 144.95448185 },
      { latitude: -37.82103276, longitude: 144.95435965 },
      { latitude: -37.82099579, longitude: 144.95429126 },
      { latitude: -37.82091537, longitude: 144.95415443 },
      { latitude: -37.82077664, longitude: 144.95394468 },
      { latitude: -37.82043558, longitude: 144.95347458 },
      { latitude: -37.82015802, longitude: 144.95310179 },
      { latitude: -37.82001684, longitude: 144.95293744 },
      { latitude: -37.81992764, longitude: 144.9528505 },
      { latitude: -37.81977061, longitude: 144.95271852 },
      { latitude: -37.81963318, longitude: 144.95261984 },
      { latitude: -37.81945726, longitude: 144.95250497 },
      { latitude: -37.81925198, longitude: 144.95235024 },
      { latitude: -37.81842522, longitude: 144.95170125 },
      { latitude: -37.81753014, longitude: 144.95099475 },
      { latitude: -37.8170032, longitude: 144.95057412 },
      { latitude: -37.81667932, longitude: 144.95032033 },
      { latitude: -37.8165033, longitude: 144.95018434 },
      { latitude: -37.8163265, longitude: 144.95005598 },
      { latitude: -37.81610374, longitude: 144.94990617 },
      { latitude: -37.81591744, longitude: 144.94981659 },
      { latitude: -37.81570553, longitude: 144.94974691 },
      { latitude: -37.81549152, longitude: 144.94970126 },
      { latitude: -37.81523238, longitude: 144.94967264 },
      { latitude: -37.81507281, longitude: 144.94967899 },
      { latitude: -37.81490586, longitude: 144.94969667 },
      { latitude: -37.81473494, longitude: 144.9497298 },
      { latitude: -37.81454051, longitude: 144.94978902 },
      { latitude: -37.81441143, longitude: 144.94983917 },
      { latitude: -37.8142794, longitude: 144.94990109 },
      { latitude: -37.8141528, longitude: 144.94997389 },
      { latitude: -37.8139457, longitude: 144.95011843 },
      { latitude: -37.81377087, longitude: 144.95027389 },
      { latitude: -37.81359609, longitude: 144.9504523 },
      { latitude: -37.81344773, longitude: 144.95064269 },
      { latitude: -37.81334176, longitude: 144.95079829 },
      { latitude: -37.8132401, longitude: 144.95097399 },
      { latitude: -37.81309394, longitude: 144.95127985 },
      { latitude: -37.81297419, longitude: 144.95161769 },
      { latitude: -37.81284702, longitude: 144.95207773 },
      { latitude: -37.81214889, longitude: 144.95453072 },
      { latitude: -37.81055414, longitude: 144.96016035 },
      { latitude: -37.81015886, longitude: 144.9615327 },
      { latitude: -37.80988243, longitude: 144.96250921 },
      { latitude: -37.81015886, longitude: 144.9615327 },
      { latitude: -37.81055414, longitude: 144.96016035 },
      { latitude: -37.81186142, longitude: 144.95554802 },
      { latitude: -37.81284702, longitude: 144.95207773 },
      { latitude: -37.81297419, longitude: 144.95161769 },
      { latitude: -37.81309394, longitude: 144.95127985 },
      { latitude: -37.8132401, longitude: 144.95097399 },
      { latitude: -37.81334176, longitude: 144.95079829 },
      { latitude: -37.81344773, longitude: 144.95064269 },
      { latitude: -37.81359609, longitude: 144.9504523 },
      { latitude: -37.81377087, longitude: 144.95027389 },
      { latitude: -37.8139457, longitude: 144.95011843 },
      { latitude: -37.8141528, longitude: 144.94997389 },
      { latitude: -37.8142794, longitude: 144.94990109 },
      { latitude: -37.81441143, longitude: 144.94983917 },
      { latitude: -37.81454051, longitude: 144.94978902 },
      { latitude: -37.81473494, longitude: 144.9497298 },
      { latitude: -37.81490586, longitude: 144.94969667 },
      { latitude: -37.81507281, longitude: 144.94967899 },
      { latitude: -37.81523238, longitude: 144.94967264 },
      { latitude: -37.81549152, longitude: 144.94970126 },
      { latitude: -37.81570553, longitude: 144.94974691 },
      { latitude: -37.81591744, longitude: 144.94981659 },
      { latitude: -37.81610374, longitude: 144.94990617 },
      { latitude: -37.8163265, longitude: 144.95005598 },
    ],
    replacement: [
      { latitude: -37.82120797, longitude: 144.98201241 },
      { latitude: -37.8208352, longitude: 144.9812776 },
      { latitude: -37.8207229, longitude: 144.9811046 },
      { latitude: -37.8205502, longitude: 144.9808632 },
      { latitude: -37.8204316, longitude: 144.9807116 },
      { latitude: -37.820225, longitude: 144.9804756 },
      { latitude: -37.8201026, longitude: 144.9803448 },
      { latitude: -37.819798, longitude: 144.9800196 },
      { latitude: -37.8194733, longitude: 144.9796694 },
      { latitude: -37.8191031, longitude: 144.979215 },
      { latitude: -37.8189601, longitude: 144.9790306 },
      { latitude: -37.8188112, longitude: 144.978826 },
      { latitude: -37.8185591, longitude: 144.978453 },
      { latitude: -37.8184001, longitude: 144.9781955 },
      { latitude: -37.8181168, longitude: 144.977717 },
      { latitude: -37.8179547, longitude: 144.9774501 },
      { latitude: -37.817711, longitude: 144.9770786 },
      { latitude: -37.8174122, longitude: 144.9767031 },
      { latitude: -37.8171892, longitude: 144.9764682 },
      { latitude: -37.8169755, longitude: 144.9762627 },
      { latitude: -37.8167157, longitude: 144.9760495 },
      { latitude: -37.8165009, longitude: 144.9758964 },
      { latitude: -37.816254, longitude: 144.9757432 },
      { latitude: -37.8159915, longitude: 144.9756046 },
      { latitude: -37.8155725, longitude: 144.9754054 },
      { latitude: -37.8141364, longitude: 144.9747424 },
      { latitude: -37.813856, longitude: 144.9746133 },
      { latitude: -37.8132157, longitude: 144.9743186 },
      { latitude: -37.8129577, longitude: 144.9741811 },
      { latitude: -37.8127103, longitude: 144.9740356 },
      { latitude: -37.8123496, longitude: 144.9737956 },
      { latitude: -37.8121301, longitude: 144.9736701 },
      { latitude: -37.8119676, longitude: 144.9735854 },
      { latitude: -37.8115596, longitude: 144.9734075 },
      { latitude: -37.8109643, longitude: 144.9731295 },
      { latitude: -37.8102216, longitude: 144.9727828 },
      { latitude: -37.8097188, longitude: 144.972517 },
      { latitude: -37.8094216, longitude: 144.9723405 },
      { latitude: -37.8091927, longitude: 144.9721581 },
      { latitude: -37.8089819, longitude: 144.9719515 },
      { latitude: -37.8087848, longitude: 144.9717145 },
      { latitude: -37.8086471, longitude: 144.9715191 },
      { latitude: -37.8084776, longitude: 144.9712277 },
      { latitude: -37.8083501, longitude: 144.9709531 },
      { latitude: -37.8082521, longitude: 144.9706938 },
      { latitude: -37.80818, longitude: 144.9704469 },
      { latitude: -37.8081183, longitude: 144.9701721 },
      { latitude: -37.8080781, longitude: 144.9699181 },
      { latitude: -37.808055, longitude: 144.9696889 },
      { latitude: -37.8080506, longitude: 144.9696449 },
      { latitude: -37.8080436, longitude: 144.9693914 },
      { latitude: -37.8080505, longitude: 144.9691102 },
      { latitude: -37.8080751, longitude: 144.9688778 },
      { latitude: -37.808114, longitude: 144.9685998 },
      { latitude: -37.8082111, longitude: 144.9682084 },
      { latitude: -37.8094938, longitude: 144.9638331 },
      { latitude: -37.8096393, longitude: 144.963337 },
      { latitude: -37.809899, longitude: 144.9624528 },
      { latitude: -37.8101589, longitude: 144.9615327 },
      { latitude: -37.8105541, longitude: 144.9601604 },
      { latitude: -37.8117426, longitude: 144.9559651 },
      { latitude: -37.811801, longitude: 144.9557621 },
      { latitude: -37.8121489, longitude: 144.9545307 },
      { latitude: -37.812847, longitude: 144.9520777 },
      { latitude: -37.8129742, longitude: 144.9516177 },
      { latitude: -37.8130939, longitude: 144.9512798 },
      { latitude: -37.8132401, longitude: 144.950974 },
      { latitude: -37.8133418, longitude: 144.9507983 },
      { latitude: -37.8134477, longitude: 144.9506427 },
      { latitude: -37.8135961, longitude: 144.9504523 },
      { latitude: -37.8137709, longitude: 144.9502739 },
      { latitude: -37.8139457, longitude: 144.9501184 },
      { latitude: -37.8141528, longitude: 144.9499739 },
      { latitude: -37.8142794, longitude: 144.9499011 },
      { latitude: -37.8144114, longitude: 144.9498392 },
      { latitude: -37.8145405, longitude: 144.949789 },
      { latitude: -37.8147349, longitude: 144.9497298 },
      { latitude: -37.8149059, longitude: 144.9496967 },
      { latitude: -37.8150728, longitude: 144.949679 },
      { latitude: -37.8152324, longitude: 144.9496726 },
      { latitude: -37.8154915, longitude: 144.9497013 },
      { latitude: -37.8157055, longitude: 144.9497469 },
      { latitude: -37.8159174, longitude: 144.9498166 },
      { latitude: -37.8161037, longitude: 144.9499062 },
      { latitude: -37.8163265, longitude: 144.95005598 },
    ],
  },

  // Euroa (towards Melbourne) — 14 km out and back
  //
  // The line reaches Euroa, then runs 14 km back east towards Violet Town and returns to Euroa before
  // carrying on. Nothing is served out there that the line has not already drawn: the trip calls at
  // Violet Town BEFORE Euroa, and the shape passes it 60 vertices earlier. So the excursion is deleted
  // outright, and ONE vertex is kept: the two that bracketed it are 103 m apart and in the wrong order
  // for the direction of travel, so keeping both traded a 14 km hairpin for a 103 m one. The one kept is
  // the vertex at the platform.
  {
    match: [
      { latitude: -36.74906055, longitude: 145.56799035 },
      { latitude: -36.74874083, longitude: 145.5683722 },
      { latitude: -36.74837648, longitude: 145.56879924 },
      { latitude: -36.74791956, longitude: 145.569354 },
      { latitude: -36.74761188, longitude: 145.56974145 },
      { latitude: -36.74744034, longitude: 145.56995051 },
      { latitude: -36.74697781, longitude: 145.57054177 },
      { latitude: -36.74674304, longitude: 145.57081506 },
      { latitude: -36.74637479, longitude: 145.57121873 },
      { latitude: -36.74405297, longitude: 145.57396156 },
      { latitude: -36.73910699, longitude: 145.57981909 },
      { latitude: -36.73753412, longitude: 145.58169926 },
      { latitude: -36.72971989, longitude: 145.59094492 },
      { latitude: -36.72864804, longitude: 145.59222555 },
      { latitude: -36.72632351, longitude: 145.59495786 },
      { latitude: -36.72250124, longitude: 145.59952025 },
      { latitude: -36.71691976, longitude: 145.60614196 },
      { latitude: -36.71384687, longitude: 145.60979672 },
      { latitude: -36.71316553, longitude: 145.61061008 },
      { latitude: -36.71173358, longitude: 145.61229768 },
      { latitude: -36.7113061, longitude: 145.61280459 },
      { latitude: -36.7104109, longitude: 145.61387924 },
      { latitude: -36.70561886, longitude: 145.6195457 },
      { latitude: -36.7045904, longitude: 145.62077068 },
      { latitude: -36.702467, longitude: 145.6232908 },
      { latitude: -36.69959792, longitude: 145.62667996 },
      { latitude: -36.69932309, longitude: 145.62702515 },
      { latitude: -36.69867176, longitude: 145.62787181 },
      { latitude: -36.69790204, longitude: 145.62888925 },
      { latitude: -36.69753352, longitude: 145.62934859 },
      { latitude: -36.69714864, longitude: 145.62979691 },
      { latitude: -36.6963694, longitude: 145.63064646 },
      { latitude: -36.69590791, longitude: 145.63114325 },
      { latitude: -36.69489812, longitude: 145.63223853 },
      { latitude: -36.6945273, longitude: 145.63266396 },
      { latitude: -36.69385477, longitude: 145.63345067 },
      { latitude: -36.68887017, longitude: 145.63936521 },
      { latitude: -36.68699336, longitude: 145.64158582 },
      { latitude: -36.67873, longitude: 145.6513814 },
      { latitude: -36.66595486, longitude: 145.66649893 },
      { latitude: -36.66643847, longitude: 145.66585492 },
      { latitude: -36.67870045, longitude: 145.65134275 },
      { latitude: -36.68696646, longitude: 145.64154365 },
      { latitude: -36.6888407, longitude: 145.63932644 },
      { latitude: -36.69377478, longitude: 145.63347168 },
      { latitude: -36.69583546, longitude: 145.63105913 },
      { latitude: -36.69861246, longitude: 145.62777134 },
      { latitude: -36.70243789, longitude: 145.62325248 },
      { latitude: -36.7045612, longitude: 145.62073236 },
      { latitude: -36.70553907, longitude: 145.61956739 },
      { latitude: -36.7103816, longitude: 145.61384103 },
      { latitude: -36.7112769, longitude: 145.61276638 },
      { latitude: -36.71170447, longitude: 145.61225935 },
      { latitude: -36.71308894, longitude: 145.61062792 },
      { latitude: -36.71689064, longitude: 145.60610374 },
      { latitude: -36.72247186, longitude: 145.59948193 },
      { latitude: -36.72615661, longitude: 145.59508284 },
      { latitude: -36.72856923, longitude: 145.59224614 },
      { latitude: -36.72969077, longitude: 145.59090648 },
      { latitude: -36.73750499, longitude: 145.58166093 },
      { latitude: -36.7390936, longitude: 145.57976211 },
      { latitude: -36.7433403, longitude: 145.57470491 },
      { latitude: -36.7448746, longitude: 145.57290201 },
      { latitude: -36.7476479, longitude: 145.56965521 },
      { latitude: -36.74836691, longitude: 145.56874532 },
    ],
    replacement: [{ latitude: -36.74906055, longitude: 145.56799035 }],
  },

  // Euroa (towards Albury) — the same excursion, mirrored
  //
  // The same 14 km there-and-back on the other direction's shape, where it runs the other way round. A
  // separate entry because a match is a sequence: the reversed run is a different one.
  {
    match: [
      { latitude: -36.74836691, longitude: 145.56874532 },
      { latitude: -36.7476479, longitude: 145.56965521 },
      { latitude: -36.7448746, longitude: 145.57290201 },
      { latitude: -36.7433403, longitude: 145.57470491 },
      { latitude: -36.7390936, longitude: 145.57976211 },
      { latitude: -36.73750499, longitude: 145.58166093 },
      { latitude: -36.72969077, longitude: 145.59090648 },
      { latitude: -36.72856923, longitude: 145.59224614 },
      { latitude: -36.72615661, longitude: 145.59508284 },
      { latitude: -36.72247186, longitude: 145.59948193 },
      { latitude: -36.71689064, longitude: 145.60610374 },
      { latitude: -36.71308894, longitude: 145.61062792 },
      { latitude: -36.71170447, longitude: 145.61225935 },
      { latitude: -36.7112769, longitude: 145.61276638 },
      { latitude: -36.7103816, longitude: 145.61384103 },
      { latitude: -36.70553907, longitude: 145.61956739 },
      { latitude: -36.7045612, longitude: 145.62073236 },
      { latitude: -36.70243789, longitude: 145.62325248 },
      { latitude: -36.69861246, longitude: 145.62777134 },
      { latitude: -36.69583546, longitude: 145.63105913 },
      { latitude: -36.69377478, longitude: 145.63347168 },
      { latitude: -36.6888407, longitude: 145.63932644 },
      { latitude: -36.68696646, longitude: 145.64154365 },
      { latitude: -36.67870045, longitude: 145.65134275 },
      { latitude: -36.66643847, longitude: 145.66585492 },
      { latitude: -36.66595486, longitude: 145.66649893 },
      { latitude: -36.67873, longitude: 145.6513814 },
      { latitude: -36.68699336, longitude: 145.64158582 },
      { latitude: -36.68887017, longitude: 145.63936521 },
      { latitude: -36.69385477, longitude: 145.63345067 },
      { latitude: -36.6945273, longitude: 145.63266396 },
      { latitude: -36.69489812, longitude: 145.63223853 },
      { latitude: -36.69590791, longitude: 145.63114325 },
      { latitude: -36.6963694, longitude: 145.63064646 },
      { latitude: -36.69714864, longitude: 145.62979691 },
      { latitude: -36.69753352, longitude: 145.62934859 },
      { latitude: -36.69790204, longitude: 145.62888925 },
      { latitude: -36.69867176, longitude: 145.62787181 },
      { latitude: -36.69932309, longitude: 145.62702515 },
      { latitude: -36.69959792, longitude: 145.62667996 },
      { latitude: -36.702467, longitude: 145.6232908 },
      { latitude: -36.7045904, longitude: 145.62077068 },
      { latitude: -36.70561886, longitude: 145.6195457 },
      { latitude: -36.7104109, longitude: 145.61387924 },
      { latitude: -36.7113061, longitude: 145.61280459 },
      { latitude: -36.71173358, longitude: 145.61229768 },
      { latitude: -36.71316553, longitude: 145.61061008 },
      { latitude: -36.71384687, longitude: 145.60979672 },
      { latitude: -36.71691976, longitude: 145.60614196 },
      { latitude: -36.72250124, longitude: 145.59952025 },
      { latitude: -36.72632351, longitude: 145.59495786 },
      { latitude: -36.72864804, longitude: 145.59222555 },
      { latitude: -36.72971989, longitude: 145.59094492 },
      { latitude: -36.73753412, longitude: 145.58169926 },
      { latitude: -36.73910699, longitude: 145.57981909 },
      { latitude: -36.74405297, longitude: 145.57396156 },
      { latitude: -36.74637479, longitude: 145.57121873 },
      { latitude: -36.74674304, longitude: 145.57081506 },
      { latitude: -36.74697781, longitude: 145.57054177 },
      { latitude: -36.74744034, longitude: 145.56995051 },
      { latitude: -36.74761188, longitude: 145.56974145 },
      { latitude: -36.74791956, longitude: 145.569354 },
      { latitude: -36.74837648, longitude: 145.56879924 },
      { latitude: -36.74874083, longitude: 145.5683722 },
      { latitude: -36.74906055, longitude: 145.56799035 },
    ],
    replacement: [{ latitude: -36.74906055, longitude: 145.56799035 }],
  },

  // Wangaratta (towards Melbourne) — a 100 m stutter
  //
  // Forward, back past where it started, forward again. The middle two vertices are the ones that go
  // backwards; what is left runs south-west without interruption.
  {
    match: [
      { latitude: -36.34158488, longitude: 146.33057627 },
      { latitude: -36.34197468, longitude: 146.33013934 },
      { latitude: -36.34127836, longitude: 146.33099443 },
      { latitude: -36.34177314, longitude: 146.33048384 },
      { latitude: -36.34286122, longitude: 146.32934891 },
    ],
    replacement: [
      { latitude: -36.34158488, longitude: 146.33057627 },
      { latitude: -36.34197468, longitude: 146.33013934 },
      { latitude: -36.34286122, longitude: 146.32934891 },
    ],
  },

  // Wangaratta (towards Albury) — the same stutter, mirrored
  {
    match: [
      { latitude: -36.34286122, longitude: 146.32934891 },
      { latitude: -36.34177314, longitude: 146.33048384 },
      { latitude: -36.34127836, longitude: 146.33099443 },
      { latitude: -36.34197468, longitude: 146.33013934 },
      { latitude: -36.34158488, longitude: 146.33057627 },
    ],
    replacement: [
      { latitude: -36.34286122, longitude: 146.32934891 },
      { latitude: -36.34197468, longitude: 146.33013934 },
      { latitude: -36.34158488, longitude: 146.33057627 },
    ],
  },

  // West Footscray (towards Melbourne) — out, back, and out again
  //
  // A 25-vertex excursion that leaves the city-bound run, retraces itself west for 480 m and comes back
  // over the same points: the twelve on the way out are the twelve on the way back, to the metre. Only
  // this direction's shape has it.
  {
    match: [
      { latitude: -37.80152514, longitude: 144.88321485 },
      { latitude: -37.80149201, longitude: 144.88293595 },
      { latitude: -37.80148223, longitude: 144.88281845 },
      { latitude: -37.80147237, longitude: 144.8824955 },
      { latitude: -37.80146616, longitude: 144.88238574 },
      { latitude: -37.80145697, longitude: 144.88228026 },
      { latitude: -37.8013886, longitude: 144.88167573 },
      { latitude: -37.8013698, longitude: 144.8815326 },
      { latitude: -37.80134458, longitude: 144.88137807 },
      { latitude: -37.80131448, longitude: 144.88122265 },
      { latitude: -37.8011996, longitude: 144.8806876 },
      { latitude: -37.80114659, longitude: 144.88036634 },
      { latitude: -37.80054397, longitude: 144.87492063 },
      { latitude: -37.80114659, longitude: 144.88036634 },
      { latitude: -37.8011996, longitude: 144.8806876 },
      { latitude: -37.80131448, longitude: 144.88122265 },
      { latitude: -37.80134458, longitude: 144.88137807 },
      { latitude: -37.8013698, longitude: 144.8815326 },
      { latitude: -37.8013886, longitude: 144.88167573 },
      { latitude: -37.80145697, longitude: 144.88228026 },
      { latitude: -37.80146616, longitude: 144.88238574 },
      { latitude: -37.80147237, longitude: 144.8824955 },
      { latitude: -37.80148223, longitude: 144.88281845 },
      { latitude: -37.80149201, longitude: 144.88293595 },
      { latitude: -37.80156593, longitude: 144.88357927 },
    ],
    replacement: [
      { latitude: -37.80152514, longitude: 144.88321485 },
      { latitude: -37.80156593, longitude: 144.88357927 },
    ],
  },

  // Melton (towards Ballarat)
  //
  // The line runs west into Melton, stops dead at the platform, comes back east past where it turned in,
  // and only then carries on west. Nothing is beyond the dead end: the station vertex is the last real
  // one, so everything between it and the resumption is deleted. The kept vertex is the one AT the
  // platform (7 m), which is also the better aligned of the pair — 15 m off the OSM centreline against
  // the through-road vertex's 31 m.
  {
    match: [
      { latitude: -37.70342522, longitude: 144.57220647 },
      { latitude: -37.70344852, longitude: 144.57248449 },
      { latitude: -37.70346582, longitude: 144.57263783 },
      { latitude: -37.70353126, longitude: 144.57308506 },
      { latitude: -37.70364871, longitude: 144.5737471 },
      { latitude: -37.70373706, longitude: 144.57420005 },
      { latitude: -37.70360469, longitude: 144.57249391 },
      { latitude: -37.70337757, longitude: 144.56973768 },
    ],
    replacement: [
      { latitude: -37.70342522, longitude: 144.57220647 },
      { latitude: -37.70337757, longitude: 144.56973768 },
    ],
  },

  // Melton (towards Melbourne) — the same spur, mirrored
  {
    match: [
      { latitude: -37.70337757, longitude: 144.56973768 },
      { latitude: -37.70360469, longitude: 144.57249391 },
      { latitude: -37.70373706, longitude: 144.57420005 },
      { latitude: -37.70364871, longitude: 144.5737471 },
      { latitude: -37.70353126, longitude: 144.57308506 },
      { latitude: -37.70346582, longitude: 144.57263783 },
      { latitude: -37.70344852, longitude: 144.57248449 },
      { latitude: -37.70342522, longitude: 144.57220647 },
    ],
    replacement: [
      { latitude: -37.70337757, longitude: 144.56973768 },
      { latitude: -37.70342522, longitude: 144.57220647 },
    ],
  },

  // Little River (towards Geelong)
  //
  // Out 200 m, back 50 m, then on: the three vertices in the middle are the return leg.
  {
    match: [
      { latitude: -37.9610345, longitude: 144.50269125 },
      { latitude: -37.96095358, longitude: 144.50285241 },
      { latitude: -37.96077885, longitude: 144.50317405 },
      { latitude: -37.96069608, longitude: 144.50333755 },
      { latitude: -37.96293158, longitude: 144.49848319 },
    ],
    replacement: [
      { latitude: -37.9610345, longitude: 144.50269125 },
      { latitude: -37.96293158, longitude: 144.49848319 },
    ],
  },

  // Little River (towards Melbourne) — the same spur, mirrored
  {
    match: [
      { latitude: -37.96293158, longitude: 144.49848319 },
      { latitude: -37.96069608, longitude: 144.50333755 },
      { latitude: -37.96077885, longitude: 144.50317405 },
      { latitude: -37.96095358, longitude: 144.50285241 },
      { latitude: -37.9610345, longitude: 144.50269125 },
    ],
    replacement: [
      { latitude: -37.96293158, longitude: 144.49848319 },
      { latitude: -37.9610345, longitude: 144.50269125 },
    ],
  },

  // Lara (towards Geelong)
  //
  // A single vertex that sits behind the one before it.
  {
    match: [
      { latitude: -38.01276237, longitude: 144.42592115 },
      { latitude: -38.01245699, longitude: 144.42641849 },
      { latitude: -38.01345819, longitude: 144.42504193 },
    ],
    replacement: [
      { latitude: -38.01276237, longitude: 144.42592115 },
      { latitude: -38.01345819, longitude: 144.42504193 },
    ],
  },

  // Lara (towards Melbourne) — the same spur, mirrored
  {
    match: [
      { latitude: -38.01345819, longitude: 144.42504193 },
      { latitude: -38.01245699, longitude: 144.42641849 },
      { latitude: -38.01276237, longitude: 144.42592115 },
    ],
    replacement: [
      { latitude: -38.01345819, longitude: 144.42504193 },
      { latitude: -38.01276237, longitude: 144.42592115 },
    ],
  },

  // Officer (towards Traralgon)
  //
  // 60 m out and back, three vertices retracing the two before them.
  {
    match: [
      { latitude: -38.04312687, longitude: 145.34786228 },
      { latitude: -38.04301916, longitude: 145.34774619 },
      { latitude: -38.04280696, longitude: 145.34749798 },
      { latitude: -38.04270074, longitude: 145.34738482 },
      { latitude: -38.04347034, longitude: 145.34813979 },
    ],
    replacement: [
      { latitude: -38.04312687, longitude: 145.34786228 },
      { latitude: -38.04347034, longitude: 145.34813979 },
    ],
  },

  // Officer (towards Melbourne) — the same spur, mirrored
  {
    match: [
      { latitude: -38.04347034, longitude: 145.34813979 },
      { latitude: -38.04270074, longitude: 145.34738482 },
      { latitude: -38.04280696, longitude: 145.34749798 },
      { latitude: -38.04301916, longitude: 145.34774619 },
      { latitude: -38.04312687, longitude: 145.34786228 },
    ],
    replacement: [
      { latitude: -38.04347034, longitude: 145.34813979 },
      { latitude: -38.04312687, longitude: 145.34786228 },
    ],
  },

  // Bunyip (towards Traralgon)
  //
  // 470 m out and back, and the return leg repeats the outbound vertices exactly — the point it turns at
  // is the same coordinate it started from.
  {
    match: [
      { latitude: -38.09939029, longitude: 145.72547179 },
      { latitude: -38.09937217, longitude: 145.72514764 },
      { latitude: -38.0993408, longitude: 145.72442399 },
      { latitude: -38.09931324, longitude: 145.72386952 },
      { latitude: -38.09920934, longitude: 145.72254441 },
      { latitude: -38.09906534, longitude: 145.72076462 },
      { latitude: -38.09920934, longitude: 145.72254441 },
      { latitude: -38.09931324, longitude: 145.72386952 },
      { latitude: -38.0993408, longitude: 145.72442399 },
      { latitude: -38.09937217, longitude: 145.72514764 },
      { latitude: -38.09939029, longitude: 145.72547179 },
      { latitude: -38.09953319, longitude: 145.72723987 },
    ],
    replacement: [
      { latitude: -38.09939029, longitude: 145.72547179 },
      { latitude: -38.09953319, longitude: 145.72723987 },
    ],
  },

  // Bunyip (towards Melbourne) — the same spur, mirrored
  {
    match: [
      { latitude: -38.09953319, longitude: 145.72723987 },
      { latitude: -38.09939029, longitude: 145.72547179 },
      { latitude: -38.09937217, longitude: 145.72514764 },
      { latitude: -38.0993408, longitude: 145.72442399 },
      { latitude: -38.09931324, longitude: 145.72386952 },
      { latitude: -38.09920934, longitude: 145.72254441 },
      { latitude: -38.09906534, longitude: 145.72076462 },
      { latitude: -38.09920934, longitude: 145.72254441 },
      { latitude: -38.09931324, longitude: 145.72386952 },
      { latitude: -38.0993408, longitude: 145.72442399 },
      { latitude: -38.09937217, longitude: 145.72514764 },
      { latitude: -38.09939029, longitude: 145.72547179 },
    ],
    replacement: [
      { latitude: -38.09953319, longitude: 145.72723987 },
      { latitude: -38.09939029, longitude: 145.72547179 },
    ],
  },

  // Bordertown, SA (towards Adelaide) — two overlapping there-and-backs
  //
  // The messiest of the group: the line runs north-west to the station, retraces 1.2 km south-east,
  // turns again and comes back over the same vertices before resuming. Thirty-five vertices of it, and
  // every one is ground the line has already covered — the station vertex sits between the last approach
  // vertex and the point the run resumes at, 197 m apart, so the three of them are the whole path.
  {
    match: [
      { latitude: -36.31186427, longitude: 140.77860175 },
      { latitude: -36.31054474, longitude: 140.77764908 },
      { latitude: -36.31186427, longitude: 140.77860175 },
      { latitude: -36.31220478, longitude: 140.77886648 },
      { latitude: -36.3124803, longitude: 140.77910315 },
      { latitude: -36.31261586, longitude: 140.77922945 },
      { latitude: -36.31311451, longitude: 140.77970975 },
      { latitude: -36.31337874, longitude: 140.78000949 },
      { latitude: -36.31366691, longitude: 140.78041797 },
      { latitude: -36.31383922, longitude: 140.78068445 },
      { latitude: -36.3140003, longitude: 140.78097196 },
      { latitude: -36.31416838, longitude: 140.78133486 },
      { latitude: -36.31432522, longitude: 140.78171701 },
      { latitude: -36.31446777, longitude: 140.78211853 },
      { latitude: -36.31464303, longitude: 140.78267425 },
      { latitude: -36.31498493, longitude: 140.78380672 },
      { latitude: -36.31582393, longitude: 140.78669764 },
      { latitude: -36.31595489, longitude: 140.78711701 },
      { latitude: -36.31610079, longitude: 140.78759524 },
      { latitude: -36.31635419, longitude: 140.78843978 },
      { latitude: -36.31615734, longitude: 140.78760619 },
      { latitude: -36.31600381, longitude: 140.78711111 },
      { latitude: -36.31566241, longitude: 140.78595488 },
      { latitude: -36.31474452, longitude: 140.7828185 },
      { latitude: -36.31458129, longitude: 140.78232077 },
      { latitude: -36.3143498, longitude: 140.78165166 },
      { latitude: -36.31419529, longitude: 140.78128145 },
      { latitude: -36.314048, longitude: 140.78096337 },
      { latitude: -36.31383209, longitude: 140.78057037 },
      { latitude: -36.3136476, longitude: 140.78028607 },
      { latitude: -36.31339051, longitude: 140.77995229 },
      { latitude: -36.31306554, longitude: 140.77958545 },
      { latitude: -36.31277899, longitude: 140.77928215 },
      { latitude: -36.31239524, longitude: 140.77894792 },
      { latitude: -36.31211702, longitude: 140.77872325 },
      { latitude: -36.31170728, longitude: 140.77842701 },
      { latitude: -36.31130951, longitude: 140.77812927 },
      { latitude: -36.3090484, longitude: 140.77647838 },
    ],
    replacement: [
      { latitude: -36.31186427, longitude: 140.77860175 },
      { latitude: -36.31054474, longitude: 140.77764908 },
      { latitude: -36.3090484, longitude: 140.77647838 },
    ],
  },

  // Bordertown, SA (towards Melbourne) — the same tangle, mirrored
  {
    match: [
      { latitude: -36.3090484, longitude: 140.77647838 },
      { latitude: -36.31130951, longitude: 140.77812927 },
      { latitude: -36.31170728, longitude: 140.77842701 },
      { latitude: -36.31211702, longitude: 140.77872325 },
      { latitude: -36.31239524, longitude: 140.77894792 },
      { latitude: -36.31277899, longitude: 140.77928215 },
      { latitude: -36.31306554, longitude: 140.77958545 },
      { latitude: -36.31339051, longitude: 140.77995229 },
      { latitude: -36.3136476, longitude: 140.78028607 },
      { latitude: -36.31383209, longitude: 140.78057037 },
      { latitude: -36.314048, longitude: 140.78096337 },
      { latitude: -36.31419529, longitude: 140.78128145 },
      { latitude: -36.3143498, longitude: 140.78165166 },
      { latitude: -36.31458129, longitude: 140.78232077 },
      { latitude: -36.31474452, longitude: 140.7828185 },
      { latitude: -36.31566241, longitude: 140.78595488 },
      { latitude: -36.31600381, longitude: 140.78711111 },
      { latitude: -36.31615734, longitude: 140.78760619 },
      { latitude: -36.31635419, longitude: 140.78843978 },
      { latitude: -36.31610079, longitude: 140.78759524 },
      { latitude: -36.31595489, longitude: 140.78711701 },
      { latitude: -36.31582393, longitude: 140.78669764 },
      { latitude: -36.31498493, longitude: 140.78380672 },
      { latitude: -36.31464303, longitude: 140.78267425 },
      { latitude: -36.31446777, longitude: 140.78211853 },
      { latitude: -36.31432522, longitude: 140.78171701 },
      { latitude: -36.31416838, longitude: 140.78133486 },
      { latitude: -36.3140003, longitude: 140.78097196 },
      { latitude: -36.31383922, longitude: 140.78068445 },
      { latitude: -36.31366691, longitude: 140.78041797 },
      { latitude: -36.31337874, longitude: 140.78000949 },
      { latitude: -36.31311451, longitude: 140.77970975 },
      { latitude: -36.31261586, longitude: 140.77922945 },
      { latitude: -36.3124803, longitude: 140.77910315 },
      { latitude: -36.31220478, longitude: 140.77886648 },
      { latitude: -36.31186427, longitude: 140.77860175 },
      { latitude: -36.31054474, longitude: 140.77764908 },
      { latitude: -36.31186427, longitude: 140.77860175 },
    ],
    replacement: [
      { latitude: -36.3090484, longitude: 140.77647838 },
      { latitude: -36.31054474, longitude: 140.77764908 },
      { latitude: -36.31186427, longitude: 140.77860175 },
    ],
  },

  // Overlap fixes

  // Central Pier & Harbour Esp (inbound) - merge 35, 70, 75 to 30, 86
  {
    match: [
      { latitude: -37.8148636, longitude: 144.94488992 },
      { latitude: -37.81424711, longitude: 144.94462155 },
    ],
    replacement: [
      { latitude: -37.8148636, longitude: 144.94488992 },
      { latitude: -37.81480278, longitude: 144.94486445 },
      { latitude: -37.81424711, longitude: 144.94462155 },
    ],
  },

  // Central Pier & Harbour Esp (outbound) - merge 35, 70, 75 to 30, 86
  {
    match: [
      { latitude: -37.81459337, longitude: 144.94481426 },
      { latitude: -37.81485361, longitude: 144.94492677 },
    ],
    replacement: [
      { latitude: -37.81459337, longitude: 144.94481426 },
      { latitude: -37.81476061, longitude: 144.94488562 },
      { latitude: -37.81485361, longitude: 144.94492677 },
    ],
  },

  // St Vincent's Plaza (outbound) - merge 30 to 30, 12, 109
  {
    match: [
      { latitude: -37.80810289, longitude: 144.97512726 },
      { latitude: -37.80822941, longitude: 144.97632747 },
    ],
    replacement: [
      { latitude: -37.80810289, longitude: 144.97512726 },
      { latitude: -37.80821122, longitude: 144.9761552 },
      { latitude: -37.80822941, longitude: 144.97632747 },
    ],
  },

  // St Vincent's Plaza (inbound) - merge 30 to 30, 12, 109
  {
    match: [
      { latitude: -37.80826447, longitude: 144.97631731 },
      { latitude: -37.80810657, longitude: 144.97483297 },
    ],
    replacement: [
      { latitude: -37.80826447, longitude: 144.97631731 },
      { latitude: -37.80824982, longitude: 144.97617755 },
      { latitude: -37.80810657, longitude: 144.97483297 },
    ],
  },

  // St Vincent's Plaza (inbound) - merge 12, 109 to 11
  {
    match: [
      { latitude: -37.80853224, longitude: 144.97883196 },
      { latitude: -37.80826447, longitude: 144.97631731 },
    ],
    replacement: [
      { latitude: -37.80853224, longitude: 144.97883196 },
      { latitude: -37.80828808, longitude: 144.97653759 },
      { latitude: -37.80826447, longitude: 144.97631731 },
    ],
  },

  // St Vincent's Plaza (outbound) - merge 11 to 12, 109
  {
    match: [
      { latitude: -37.80855811, longitude: 144.97579475 },
      { latitude: -37.80830483, longitude: 144.97583904 },
    ],
    replacement: [
      { latitude: -37.80855811, longitude: 144.97579475 },
      { latitude: -37.80853969, longitude: 144.97579821 },
      { latitude: -37.80830483, longitude: 144.97583904 },
    ],
  },

  // Southern Cross Station, Spencer Street (outbound) - merge 11, 48 to 12, 109
  {
    match: [
      { latitude: -37.81899482, longitude: 144.95431198 },
      { latitude: -37.81883828, longitude: 144.95488715 },
    ],
    replacement: [
      { latitude: -37.81899482, longitude: 144.95431198 },
      { latitude: -37.81896956, longitude: 144.95440855 },
      { latitude: -37.81883828, longitude: 144.95488715 },
    ],
  },

  // Southern Cross Station, Spencer Street (inbound) - merge 11, 48 to 12, 109
  {
    match: [
      { latitude: -37.8188394, longitude: 144.95498777 },
      { latitude: -37.81902452, longitude: 144.95432513 },
    ],
    replacement: [
      { latitude: -37.8188394, longitude: 144.95498777 },
      { latitude: -37.81899686, longitude: 144.9544237 },
      { latitude: -37.81902452, longitude: 144.95432513 },
    ],
  },

  // Southern Cross Station, Spencer Street (outbound) - merge 96 to 12, 109
  {
    match: [
      { latitude: -37.81957357, longitude: 144.95437983 },
      { latitude: -37.81907234, longitude: 144.95415181 },
    ],
    replacement: [
      { latitude: -37.81957357, longitude: 144.95437983 },
      { latitude: -37.81926843, longitude: 144.95423989 },
      { latitude: -37.81924301, longitude: 144.95422901 },
      { latitude: -37.81907234, longitude: 144.95415181 },
    ],
  },

  // Casino/MCEC (outbound) - merge 12 to 96, 109
  // Both vertices at once: 12 crosses this stretch in a single edge where 96/109 have two points in it,
  // and giving it one of them would leave the other run unmatched. Absorbs the entry that used to sit at
  // "Clarendon St Junction & Normanby Rd (outbound)", which inserted the first of these two and named a
  // junction 300 m away.
  {
    match: [
      { latitude: -37.8251104, longitude: 144.95689295 },
      { latitude: -37.82460374, longitude: 144.95666334 },
    ],
    replacement: [
      { latitude: -37.8251104, longitude: 144.95689295 },
      { latitude: -37.82506574, longitude: 144.9568743 },
      { latitude: -37.82481208, longitude: 144.95675655 },
      { latitude: -37.82460374, longitude: 144.95666334 },
    ],
  },

  // Casino/MCEC (inbound) - merge 12 to 96, 109
  {
    match: [
      { latitude: -37.8245139, longitude: 144.956674 },
      { latitude: -37.82469743, longitude: 144.95674449 },
    ],
    replacement: [
      { latitude: -37.8245139, longitude: 144.956674 },
      { latitude: -37.82454177, longitude: 144.95668607 },
      { latitude: -37.82469743, longitude: 144.95674449 },
    ],
  },

  // Clarendon St bridge (inbound) - merge 12 to 96, 109
  // The 190 m the three share over the Yarra, where the feed digitised the 12 as its own line 3-5 m off
  // the other two. Ends at the last point they agree on: south of it the 96/109 are already curving into
  // Whiteman St and the 12 carries straight on, so there is nothing left to share.
  {
    match: [
      { latitude: -37.82430368, longitude: 144.95658721 },
      { latitude: -37.82454177, longitude: 144.95668607 },
      { latitude: -37.82471738, longitude: 144.95679359 },
      { latitude: -37.82515537, longitude: 144.95699691 },
    ],
    replacement: [
      { latitude: -37.82430368, longitude: 144.95658721 },
      { latitude: -37.8245139, longitude: 144.956674 },
      { latitude: -37.82454177, longitude: 144.95668607 },
      { latitude: -37.82469743, longitude: 144.95674449 },
      { latitude: -37.82516998, longitude: 144.95696129 },
    ],
  },

  // Canterbury Rd & Fitzroy St (inbound) - merge 96 to 16
  {
    match: [
      { latitude: -37.85965378, longitude: 144.97760056 },
      { latitude: -37.85992808, longitude: 144.97713317 },
    ],
    replacement: [
      { latitude: -37.85965378, longitude: 144.97760056 },
      { latitude: -37.8596783, longitude: 144.97755954 },
      { latitude: -37.85992808, longitude: 144.97713317 },
    ],
  },

  // Canterbury Rd & Fitzroy St (inbound) - merge 16 to 96
  {
    match: [
      { latitude: -37.85828752, longitude: 144.97990468 },
      { latitude: -37.8596783, longitude: 144.97755954 },
    ],
    replacement: [
      { latitude: -37.85828752, longitude: 144.97990468 },
      { latitude: -37.85965378, longitude: 144.97760056 },
      { latitude: -37.8596783, longitude: 144.97755954 },
    ],
  },

  // Haymarket & Elizabeth St (inbound) - merge 59 to 19
  {
    match: [
      { latitude: -37.80159478, longitude: 144.95737147 },
      { latitude: -37.80215376, longitude: 144.95762979 },
    ],
    replacement: [
      { latitude: -37.80159478, longitude: 144.95737147 },
      { latitude: -37.80165231, longitude: 144.9573993 },
      { latitude: -37.80215376, longitude: 144.95762979 },
    ],
  },

  // Royal Melbourne Hospital (inbound) - merge 59 to 58
  {
    match: [
      { latitude: -37.80083028, longitude: 144.95655878 },
      { latitude: -37.80096816, longitude: 144.95671989 },
    ],
    replacement: [
      { latitude: -37.80083028, longitude: 144.95655878 },
      { latitude: -37.80092207, longitude: 144.95666597 },
      { latitude: -37.80096816, longitude: 144.95671989 },
    ],
  },

  // Royal Melbourne Hospital (outbound)  - merge 59 to 58
  {
    match: [
      { latitude: -37.80120184, longitude: 144.95696434 },
      { latitude: -37.79985543, longitude: 144.95527377 },
    ],
    replacement: [
      { latitude: -37.80120184, longitude: 144.95696434 },
      { latitude: -37.80094378, longitude: 144.95663913 },
      { latitude: -37.79985543, longitude: 144.95527377 },
    ],
  },

  // Royal Children’s Hospital (inbound) - merge 59 to 58
  {
    match: [
      { latitude: -37.79337664, longitude: 144.9471954 },
      { latitude: -37.79423117, longitude: 144.94826786 },
    ],
    replacement: [
      { latitude: -37.79337664, longitude: 144.9471954 },
      { latitude: -37.79371071, longitude: 144.94761417 },
      { latitude: -37.79423117, longitude: 144.94826786 },
    ],
  },

  // Royal Children’s Hospital (outbound) - merge 59 to 58
  {
    match: [
      { latitude: -37.79402045, longitude: 144.94795049 },
      { latitude: -37.79042794, longitude: 144.94344228 },
    ],
    replacement: [
      { latitude: -37.79402045, longitude: 144.94795049 },
      { latitude: -37.79370716, longitude: 144.94755522 },
      { latitude: -37.79042794, longitude: 144.94344228 },
    ],
  },

  // Union Rd & Maribyrnong Rd (outbound) - merge 82 to 57
  {
    match: [
      { latitude: -37.77175648, longitude: 144.91617626 },
      { latitude: -37.77167378, longitude: 144.9154898 },
    ],
    replacement: [
      { latitude: -37.77175648, longitude: 144.91617626 },
      { latitude: -37.77173158, longitude: 144.91595036 },
      { latitude: -37.77167378, longitude: 144.9154898 },
    ],
  },

  // Moonee Ponds Junction & Pascoe Vale Rd (outbound) - merge 82 to 59
  {
    match: [
      { latitude: -37.76724108, longitude: 144.92482023 },
      { latitude: -37.76682692, longitude: 144.92483646 },
    ],
    replacement: [
      { latitude: -37.76724108, longitude: 144.92482023 },
      { latitude: -37.76702343, longitude: 144.92482949 },
      { latitude: -37.76682692, longitude: 144.92483646 },
    ],
  },

  // Moonee Ponds Junction & Pascoe Vale Rd (inbound) - merge 82 to 59
  {
    match: [
      { latitude: -37.76690257, longitude: 144.92487488 },
      { latitude: -37.76732333, longitude: 144.92485426 },
    ],
    replacement: [
      { latitude: -37.76690257, longitude: 144.92487488 },
      { latitude: -37.76702458, longitude: 144.92486885 },
      { latitude: -37.76732333, longitude: 144.92485426 },
    ],
  },

  // Abbotsford St Interchange (outbound) - merge 59 to 57
  {
    match: [
      { latitude: -37.79370716, longitude: 144.94755522 },
      { latitude: -37.79042794, longitude: 144.94344228 },
    ],
    replacement: [
      { latitude: -37.79370716, longitude: 144.94755522 },
      { latitude: -37.79340863, longitude: 144.94717941 },
      { latitude: -37.79042794, longitude: 144.94344228 },
    ],
  },

  // Raleigh Rd & Wests Rd (inbound) - merge 59 to 82
  {
    match: [
      { latitude: -37.76935266, longitude: 144.88320225 },
      { latitude: -37.76892423, longitude: 144.88640801 },
    ],
    replacement: [
      { latitude: -37.76935266, longitude: 144.88320225 },
      { latitude: -37.76934642, longitude: 144.88325079 },
      { latitude: -37.76892423, longitude: 144.88640801 },
    ],
  },

  // Spring St & Bourke St (inbound) - merge 86, 96 to 35
  {
    match: [
      { latitude: -37.81100833, longitude: 144.97293477 },
      { latitude: -37.81116214, longitude: 144.97299645 },
    ],
    replacement: [
      { latitude: -37.81100833, longitude: 144.97293477 },
      { latitude: -37.81114281, longitude: 144.97298902 },
      { latitude: -37.81116214, longitude: 144.97299645 },
    ],
  },

  // Russell St & Flinders St (outbound) - merge 75 to 70
  {
    match: [
      { latitude: -37.81621523, longitude: 144.97159968 },
      { latitude: -37.81603072, longitude: 144.97222565 },
    ],
    replacement: [
      { latitude: -37.81621523, longitude: 144.97159968 },
      { latitude: -37.81605046, longitude: 144.97215786 },
      { latitude: -37.81603072, longitude: 144.97222565 },
    ],
  },

  // Anzac Station (inbound) - merge 58 to 3, 5, 16, 64, 67, 72
  {
    match: [
      { latitude: -37.83323442, longitude: 144.97234996 },
      { latitude: -37.8331301, longitude: 144.97216408 },
    ],
    replacement: [
      { latitude: -37.83323442, longitude: 144.97234996 },
      { latitude: -37.83320118, longitude: 144.97228815 },
      { latitude: -37.8331301, longitude: 144.97216408 },
    ],
  },

  // Toorak Rd & St Kilda Rd (inbound) - merge 3, 5, 16, 64, 67, 72 to 58
  {
    match: [
      { latitude: -37.83624944, longitude: 144.97551604 },
      { latitude: -37.83546611, longitude: 144.97508999 },
    ],
    replacement: [
      { latitude: -37.83624944, longitude: 144.97551604 },
      { latitude: -37.83610691, longitude: 144.97543915 },
      { latitude: -37.83546611, longitude: 144.97508999 },
    ],
  },

  // Commercial Rd & St Kilda Rd (outbound) - merge 3, 5, 16, 64, 67 to 72
  {
    match: [
      { latitude: -37.84465686, longitude: 144.97864709 },
      { latitude: -37.84480052, longitude: 144.97868964 },
    ],
    replacement: [
      { latitude: -37.84465686, longitude: 144.97864709 },
      { latitude: -37.84467154, longitude: 144.97865169 },
      { latitude: -37.84480052, longitude: 144.97868964 },
    ],
  },

  // High St & St Kilda Rd (inbound) - merge 3, 5, 16, 64, 67 to 6
  {
    match: [
      { latitude: -37.85036877, longitude: 144.98067909 },
      { latitude: -37.84960354, longitude: 144.98039835 },
    ],
    replacement: [
      { latitude: -37.85036877, longitude: 144.98067909 },
      { latitude: -37.8500345, longitude: 144.98055683 },
      { latitude: -37.84960354, longitude: 144.98039835 },
    ],
  },

  // High St & St Kilda Rd (outbound) - merge 3, 5, 16, 64, 67 to 6
  {
    match: [
      { latitude: -37.84989751, longitude: 144.9805508 },
      { latitude: -37.85015687, longitude: 144.98064055 },
    ],
    replacement: [
      { latitude: -37.84989751, longitude: 144.9805508 },
      { latitude: -37.85002416, longitude: 144.98059485 },
      { latitude: -37.85015687, longitude: 144.98064055 },
    ],
  },

  // St Kilda Junction (outbound) - merge 3, 16, 67 to 5, 64
  {
    match: [
      { latitude: -37.85539, longitude: 144.98253337 },
      { latitude: -37.85552722, longitude: 144.98257895 },
    ],
    replacement: [
      { latitude: -37.85539, longitude: 144.98253337 },
      { latitude: -37.85540578, longitude: 144.98253885 },
      { latitude: -37.85552722, longitude: 144.98257895 },
    ],
  },

  // St Kilda Junction (outbound) - merge 5, 64 to 3, 16, 67
  {
    match: [
      { latitude: -37.85530373, longitude: 144.98249992 },
      { latitude: -37.85540578, longitude: 144.98253885 },
    ],
    replacement: [
      { latitude: -37.85530373, longitude: 144.98249992 },
      { latitude: -37.85539, longitude: 144.98253337 },
      { latitude: -37.85540578, longitude: 144.98253885 },
    ],
  },

  // Brighton Rd & Carlisle St (outbound) - merge 16 to 3
  {
    match: [
      { latitude: -37.86803548, longitude: 144.98767901 },
      { latitude: -37.86799483, longitude: 144.98741002 },
    ],
    replacement: [
      { latitude: -37.86803548, longitude: 144.98767901 },
      { latitude: -37.8679999, longitude: 144.98743785 },
      { latitude: -37.86799483, longitude: 144.98741002 },
    ],
  },

  // Brighton Rd & Carlisle St (inbound) - merge 16 to 3
  {
    match: [
      { latitude: -37.86785642, longitude: 144.986562 },
      { latitude: -37.86812835, longitude: 144.98867833 },
    ],
    replacement: [
      { latitude: -37.86785642, longitude: 144.986562 },
      { latitude: -37.86796898, longitude: 144.98743687 },
      { latitude: -37.86812835, longitude: 144.98867833 },
    ],
  },

  // Carlisle St & St Kilda Rd (inbound) - merge 67 to 3
  {
    match: [
      { latitude: -37.86805603, longitude: 144.98707846 },
      { latitude: -37.86757272, longitude: 144.98677753 },
    ],
    replacement: [
      { latitude: -37.86805603, longitude: 144.98707846 },
      { latitude: -37.8677505, longitude: 144.98688705 },
      { latitude: -37.86757272, longitude: 144.98677753 },
    ],
  },

  // Moreland Rd & Holmes St (outbound) - merge 1 to 6
  {
    match: [
      { latitude: -37.75687994, longitude: 144.97482024 },
      { latitude: -37.75666714, longitude: 144.97485521 },
    ],
    replacement: [
      { latitude: -37.75687994, longitude: 144.97482024 },
      { latitude: -37.75682567, longitude: 144.97482955 },
      { latitude: -37.75666714, longitude: 144.97485521 },
    ],
  },

  // Moreland Rd & Holmes St (inbound) - merge 1 to 6
  {
    match: [
      { latitude: -37.75667148, longitude: 144.97489267 },
      { latitude: -37.75925332, longitude: 144.97444903 },
    ],
    replacement: [
      { latitude: -37.75667148, longitude: 144.97489267 },
      { latitude: -37.75682964, longitude: 144.97486645 },
      { latitude: -37.75925332, longitude: 144.97444903 },
    ],
  },

  // Spring St & Collins St (outbound) - merge 48 to 11, 12, 109
  {
    match: [
      { latitude: -37.81342685, longitude: 144.97349191 },
      { latitude: -37.81336532, longitude: 144.97371294 },
    ],
    replacement: [
      { latitude: -37.81342685, longitude: 144.97349191 },
      { latitude: -37.81337547, longitude: 144.97366893 },
      { latitude: -37.81336532, longitude: 144.97371294 },
    ],
  },

  // Spring St & Collins St (inbound) - merge 11, 12, 109 to 48
  {
    match: [
      { latitude: -37.81340302, longitude: 144.97369919 },
      { latitude: -37.81353029, longitude: 144.97326598 },
    ],
    replacement: [
      { latitude: -37.81340302, longitude: 144.97369919 },
      { latitude: -37.8134195, longitude: 144.9736458 },
      { latitude: -37.81353029, longitude: 144.97326598 },
    ],
  },

  // Spring St & Flinders St (outbound) - merge 35 to 48
  {
    match: [
      { latitude: -37.81501794, longitude: 144.97477361 },
      { latitude: -37.81509399, longitude: 144.97480925 },
    ],
    replacement: [
      { latitude: -37.81501794, longitude: 144.97477361 },
      { latitude: -37.8150393, longitude: 144.97478393 },
      { latitude: -37.81509399, longitude: 144.97480925 },
    ],
  },

  // Spring St & Flinders St (outbound) - merge 48 to 75
  {
    match: [
      { latitude: -37.81524224, longitude: 144.97509782 },
      { latitude: -37.81546973, longitude: 144.97717065 },
    ],
    replacement: [
      { latitude: -37.81524224, longitude: 144.97509782 },
      { latitude: -37.81524866, longitude: 144.97515694 },
      { latitude: -37.81546973, longitude: 144.97717065 },
    ],
  },

  // Spring St & Flinders St (inbound) - merge 75 to 35
  {
    match: [
      { latitude: -37.81533414, longitude: 144.97470919 },
      { latitude: -37.81550129, longitude: 144.97414243 },
    ],
    replacement: [
      { latitude: -37.81533414, longitude: 144.97470919 },
      { latitude: -37.81535236, longitude: 144.97464747 },
      { latitude: -37.81550129, longitude: 144.97414243 },
    ],
  },

  // High St & Barkers Rd (outbound) - merge 48 to 109
  {
    match: [
      { latitude: -37.8130163, longitude: 145.02360125 },
      { latitude: -37.81098408, longitude: 145.02551606 },
    ],
    replacement: [
      { latitude: -37.8130163, longitude: 145.02360125 },
      { latitude: -37.8129487, longitude: 145.02366497 },
      { latitude: -37.81098408, longitude: 145.02551606 },
    ],
  },

  // Dandenong Rd & Hawthorn Rd (outbound) - merge 64 to 16
  {
    match: [
      { latitude: -37.8659011, longitude: 145.02596968 },
      { latitude: -37.86578837, longitude: 145.02598611 },
    ],
    replacement: [
      { latitude: -37.8659011, longitude: 145.02596968 },
      { latitude: -37.86588301, longitude: 145.02597108 },
      { latitude: -37.86578837, longitude: 145.02598611 },
    ],
  },

  // Dandenong Rd & Hawthorn Rd (inbound) - merge 64 to 16
  {
    match: [
      { latitude: -37.86582923, longitude: 145.02602025 },
      { latitude: -37.86768415, longitude: 145.02566723 },
    ],
    replacement: [
      { latitude: -37.86582923, longitude: 145.02602025 },
      { latitude: -37.86593458, longitude: 145.02599925 },
      { latitude: -37.86768415, longitude: 145.02566723 },
    ],
  },

  // Hawthorn Rd & Balaclava Rd (inbound) - merge 3 to 16
  {
    match: [
      { latitude: -37.87270265, longitude: 145.02496028 },
      { latitude: -37.87252932, longitude: 145.02354055 },
    ],
    replacement: [
      { latitude: -37.87270265, longitude: 145.02496028 },
      { latitude: -37.87264513, longitude: 145.02448081 },
      { latitude: -37.87252932, longitude: 145.02354055 },
    ],
  },

  // Balaclava Rd & Hawthorn Rd (outbound) - merge 64 to 16
  {
    match: [
      { latitude: -37.87289406, longitude: 145.02465413 },
      { latitude: -37.8724485, longitude: 145.02473902 },
      { latitude: -37.87107884, longitude: 145.02499353 },
    ],
    replacement: [
      { latitude: -37.87289406, longitude: 145.02465413 },
      { latitude: -37.87247824, longitude: 145.02473333 },
      { latitude: -37.87107884, longitude: 145.02499353 },
    ],
  },

  // Camberwell Junction & Riversdale Rd (outbound) - merge 70 to 75
  {
    match: [
      { latitude: -37.83132246, longitude: 145.05642064 },
      { latitude: -37.83136772, longitude: 145.05682077 },
    ],
    replacement: [
      { latitude: -37.83132246, longitude: 145.05642064 },
      { latitude: -37.83133253, longitude: 145.05652287 },
      { latitude: -37.83136772, longitude: 145.05682077 },
    ],
  },

  // Camberwell Junction & Riversdale Rd (inbound) - merge 70 to 75
  {
    match: [
      { latitude: -37.83139793, longitude: 145.05681611 },
      { latitude: -37.83116209, longitude: 145.05480255 },
    ],
    replacement: [
      { latitude: -37.83139793, longitude: 145.05681611 },
      { latitude: -37.83136429, longitude: 145.05653067 },
      { latitude: -37.83116209, longitude: 145.05480255 },
    ],
  },

  // Hawthorn Bridge & Bridge Rd (outbound) - merge 75 to 48
  {
    match: [
      { latitude: -37.81996139, longitude: 145.01632016 },
      { latitude: -37.81996334, longitude: 145.01648415 },
    ],
    replacement: [
      { latitude: -37.81996139, longitude: 145.01632016 },
      { latitude: -37.819962, longitude: 145.0164258 },
      { latitude: -37.81996334, longitude: 145.01648415 },
    ],
  },

  // Hawthorn Bridge & Bridge Rd (inbound) - merge 75 to 48
  {
    match: [
      { latitude: -37.81999439, longitude: 145.01648151 },
      { latitude: -37.81999349, longitude: 145.01622524 },
    ],
    replacement: [
      { latitude: -37.81999439, longitude: 145.01648151 },
      { latitude: -37.81999394, longitude: 145.01641211 },
      { latitude: -37.81999349, longitude: 145.01622524 },
    ],
  },

  // Riversdale Junction (inbound) merge 70 to 75
  {
    match: [
      { latitude: -37.82742857, longitude: 145.02545489 },
      { latitude: -37.82732902, longitude: 145.0253545 },
    ],
    replacement: [
      { latitude: -37.82742857, longitude: 145.02545489 },
      { latitude: -37.82737941, longitude: 145.02540349 },
      { latitude: -37.82732902, longitude: 145.0253545 },
    ],
  },

  // detour routes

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
export function removeRoguePoints(
  pts: Point[],
  maxJumpMeters: number = ROGUE_JUMP_METERS,
): Point[] {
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
      if (
        i + match.length <= out.length &&
        match.every((sp, k) => same(out[i + k], sp))
      ) {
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
