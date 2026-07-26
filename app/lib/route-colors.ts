import { RouteId } from "@/generated/route-ids";

// Per-route colour overrides sourced from PTV municipality bus network PDF maps
// in public/bus/. Each colour matches the line colour drawn for that route on
// the relevant PDF. Fall-through cases group routes sharing the same colour.
//
// Hex values are the PTV bus map palette (see PTV.bus* in app/constants.ts):
//   H = #e6007e  hot pink    C = #00aeef  cyan       O = #f7941d  orange
//   P = #7b2d8b  purple      G = #00a651  green      R = #e3000f  red
//   L = #c8d400  lime        T = #007a78  teal       D = #006b5c  dark teal
//   M = #0071bc  medium blue N = #003865  SmartBus navy
//
// ⚠ = conflict or uncertainty noted — check the referenced PDF before changing.
// Routes absent from route-ids.ts (school routes, night 9xxx variants, etc.)
// cannot be listed here; they render with the default GTFS/fallback colour.

const H = "#e6007e"; // hot pink
const C = "#00aeef"; // cyan
const O = "#f7941d"; // orange
const P = "#7b2d8b"; // purple
const G = "#00a651"; // green
const R = "#e3000f"; // red
const L = "#c8d400"; // lime
const T = "#007a78"; // teal (Eltham/Research corridor)
const D = "#006b5c"; // dark teal (Research branch)
const M = "#0071bc"; // medium blue
const N = "#003865"; // SmartBus navy

export function routeColorOverride(routeId: string): string | undefined {
  return undefined;
  switch (routeId as RouteId) {

    // ── SmartBus routes ───────────────────────────────────────────────────────
    // source: every PDF — SmartBus navy is universal across all municipality maps.
    case RouteId.ROUTE_14_901_AUS_1:
    case RouteId.ROUTE_33_901_AUS_1:
    case RouteId.ROUTE_06_901_VPT_2:
      return N; // 901 Frankston–Mordialloc orbital

    case RouteId.ROUTE_18_902_AUS_1:
    case RouteId.ROUTE_33_902_AUS_1:
    case RouteId.ROUTE_06_902_VPT_1:
      return N; // 902 Sydney Rd–Airport West orbital

    case RouteId.ROUTE_14_903_AUS_1:
    case RouteId.ROUTE_17_903_AUS_1:
    case RouteId.ROUTE_35_903_AUS_1:
    case RouteId.ROUTE_06_903_VPT_1:
      return N; // 903 Caulfield–Mordialloc orbital

    case RouteId.ROUTE_14_905_AUS_1:
    case RouteId.ROUTE_17_905_AUS_1:
    case RouteId.ROUTE_06_906_VPT_1:
      return N; // 905 Doncaster Rd

    case RouteId.ROUTE_14_906_AUS_1:
    case RouteId.ROUTE_17_906_AUS_1:
      return N; // 906 Blackburn Rd

    case RouteId.ROUTE_14_907_AUS_1:
    case RouteId.ROUTE_17_907_AUS_1:
      return N; // 907 Springvale Rd

    case RouteId.ROUTE_14_908_AUS_1:
    case RouteId.ROUTE_17_908_AUS_1:
    case RouteId.ROUTE_06_908_VPT_1:
      return N; // 908 Rowville–Nunawading orbital

    case RouteId.ROUTE_49_900_AUS_1:
    case RouteId.ROUTE_41_900_AUS_1:
      return N; // 900 Altona–Airport West orbital

    // ── Banyule · Nillumbik · Whittlesea · Darebin (north/northeast) ─────────
    // source: Banyule-bus-network-map.pdf, Nillumbik-bus-network-map.pdf,
    //         Whittlesea-bus-network-map.pdf, Darebin-bus-network-map.pdf

    case RouteId.ROUTE_14_293_AUS_1:
    case RouteId.ROUTE_17_293_AUS_1:
      return C; // 293 Greensborough–Heidelberg

    case RouteId.ROUTE_42_301_AUS_1:
      return O; // 301 Kingsbury–Heidelberg West

    case RouteId.ROUTE_42_343_AUS_1:
      return O; // 343 Eltham–Templestowe

    // 356–358: Epping/Lalor — purple on Nillumbik/Whittlesea maps
    case RouteId.ROUTE_42_356_AUS_1:
    case RouteId.ROUTE_42_357_AUS_1:
    case RouteId.ROUTE_42_358_AUS_1:
      return P;

    // 381–390: Mernda/Plenty Valley corridor — orange across all NE maps.
    // ⚠ 386/387 may read as red on older Banyule map; orange confirmed on
    //   Nillumbik-bus-network-map.pdf (Jan 2025) and Whittlesea (Sep 2025).
    case RouteId.ROUTE_42_381_AUS_1:
    case RouteId.ROUTE_42_382_AUS_1:
    case RouteId.ROUTE_42_383_AUS_1:
    case RouteId.ROUTE_42_384_AUS_1:
    case RouteId.ROUTE_42_385_AUS_1:
    case RouteId.ROUTE_42_386_AUS_1:
    case RouteId.ROUTE_42_387_AUS_1:
    case RouteId.ROUTE_42_388_AUS_1:
    case RouteId.ROUTE_42_389_AUS_1:
    case RouteId.ROUTE_42_390_AUS_1:
      return O;

    case RouteId.ROUTE_42_513_AUS_1:
    case RouteId.ROUTE_42_514_AUS_1:
      return T; // 513–514 Eltham–Greensborough: teal

    case RouteId.ROUTE_42_517_AUS_1:
      return M; // 517 Greensborough–Watsonia–Heidelberg: medium blue

    case RouteId.ROUTE_42_518_AUS_1:
      return C; // 518 St Helena–Diamond Creek–Greensborough

    case RouteId.ROUTE_42_566_AUS_1:
      return L; // 566 Watsonia–Bundoora Park: lime (distinct from orange on same maps)

    case RouteId.ROUTE_42_569_AUS_1:
      return H; // 569 Mill Park/Epping: hot pink

    case RouteId.ROUTE_42_570_AUS_1:
      return G; // 570 Thomastown–RMIT Bundoora

    case RouteId.ROUTE_42_577_AUS_1:
      return L; // 577 Plenty Valley: lime

    // 578–580: Research/Eltham branch — confirmed dark teal across Banyule,
    // Nillumbik, Manningham, Whittlesea maps.
    case RouteId.ROUTE_42_578_AUS_1:
    case RouteId.ROUTE_42_579_AUS_1:
    case RouteId.ROUTE_42_580_AUS_1:
      return D;

    case RouteId.ROUTE_42_561_AUS_1:
    case RouteId.ROUTE_42_564_AUS_1:
      return H; // 561/564 Watsonia–Macleod/RMIT: hot pink

    case RouteId.ROUTE_42_555_AUS_1:
    case RouteId.ROUTE_42_556_AUS_1:
      return H; // 555–556 Northland area: hot pink

    // ── Darebin · Merri-bek · Yarra City (inner north) ───────────────────────
    // source: Darebin-bus-network-map.pdf, Merri-bek-bus-network-map.pdf,
    //         Yarra-City-bus-network-map.pdf

    case RouteId.ROUTE_17_246_AUS_1:
    case RouteId.ROUTE_32_246_AUS_1:
      return H; // 246 Clifton Hill–Doncaster

    case RouteId.ROUTE_17_250_AUS_1:
    case RouteId.ROUTE_33_250_AUS_1:
    case RouteId.ROUTE_17_251_AUS_1:
    case RouteId.ROUTE_33_251_AUS_1:
      return M; // 250–251 Heidelberg–Northland corridor

    case RouteId.ROUTE_14_303_AUS_1:
      return C; // 303 Ivanhoe/Northcote area

    case RouteId.ROUTE_17_350_AUS_1:
    case RouteId.ROUTE_33_350_AUS_1:
      return P; // 350 Heidelberg–Doncaster

    case RouteId.ROUTE_37_503_AUS_1:
      return M; // 503 Footscray–Essendon–Northcote

    case RouteId.ROUTE_37_504_AUS_1:
    case RouteId.ROUTE_37_508_AUS_1:
    case RouteId.ROUTE_37_509_AUS_1:
      return H; // 504/508/509 Thornbury–Northcote/Fairfield

    case RouteId.ROUTE_37_505_AUS_1:
    case RouteId.ROUTE_37_506_AUS_1:
    case RouteId.ROUTE_37_546_AUS_1:
      return C; // 505/506 Essendon/Brunswick; 546 Kensington/Flemington

    case RouteId.ROUTE_37_510_AUS_1:
    case RouteId.ROUTE_17_510_AUS_1:
      return C; // 510 Ivanhoe–Bell–Brunswick

    case RouteId.ROUTE_37_512_AUS_1:
      return T; // 512 Heidelberg–Bell: teal

    case RouteId.ROUTE_37_552_AUS_1:
    case RouteId.ROUTE_37_553_AUS_1:
      return O; // 552–553 Bundoora–Reservoir

    case RouteId.ROUTE_37_558_AUS_1:
      return O; // 558 Fawkner–Reservoir

    case RouteId.ROUTE_37_567_AUS_1:
      return P; // 567 Preston–Northcote

    case RouteId.ROUTE_23_526_AUS_1:
    case RouteId.ROUTE_23_527_AUS_1:
      return P; // 526–527 Coburg area

    case RouteId.ROUTE_23_548_AUS_1:
    case RouteId.ROUTE_23_549_AUS_1:
    case RouteId.ROUTE_23_550_AUS_1:
    case RouteId.ROUTE_23_551_AUS_1:
      return H; // 548–551 Heidelberg–Macleod

    // ── Hume · Moonee Valley (northwest) ─────────────────────────────────────
    // source: Hume-bus-network-map.pdf, Moonee-Valley-bus-network-map.pdf,
    //         Merri-bek-bus-network-map.pdf

    case RouteId.ROUTE_43_477_AUS_1:
    case RouteId.ROUTE_43_482_AUS_1:
      return H; // 477/482 Broadmeadows/Airport area: hot pink

    case RouteId.ROUTE_43_478_AUS_1:
      return R; // 478 Airport West–Essendon North: red

    case RouteId.ROUTE_43_479_AUS_1:
      return P; // 479 Airport area: purple

    case RouteId.ROUTE_43_484_AUS_1:
      return G; // 484 Airport West area: green

    case RouteId.ROUTE_43_490_AUS_1:
      return P; // 490 Williams Landing–Laverton: purple

    case RouteId.ROUTE_43_534_AUS_1:
    case RouteId.ROUTE_43_536_AUS_1:
    case RouteId.ROUTE_43_538_AUS_1:
    case RouteId.ROUTE_43_540_AUS_1:
    case RouteId.ROUTE_43_541_AUS_1:
    case RouteId.ROUTE_43_542_AUS_1:
    case RouteId.ROUTE_43_543_AUS_1:
      return O; // 534–543 Broadmeadows local: orange

    case RouteId.ROUTE_43_525_AUS_1:
      return O; // 525 Fawkner/Glenroy: orange

    // ── Maribyrnong · Hobsons Bay (western) ──────────────────────────────────
    // source: Maribyrnong-bus-network-map.pdf, Hobsons-Bay-bus-network-map.pdf,
    //         Moonee-Valley-bus-network-map.pdf

    case RouteId.ROUTE_35_215_AUS_1:
    case RouteId.ROUTE_35_216_AUS_1:
      return G; // 215–216 Sunshine–Braybrook

    case RouteId.ROUTE_35_220_AUS_1:
      return O; // 220 Sunshine–South Kensington

    case RouteId.ROUTE_35_223_AUS_1:
      return P; // 223 Footscray/Yarraville

    case RouteId.ROUTE_35_237_AUS_1:
    case RouteId.ROUTE_17_237_AUS_1:
      return M; // 237 Newport–Williamstown–South Kensington

    case RouteId.ROUTE_53_400_AUS_1:
    case RouteId.ROUTE_60_400_AUS_1:
    case RouteId.ROUTE_53_402_AUS_1:
    case RouteId.ROUTE_53_404_AUS_1:
    case RouteId.ROUTE_53_405_AUS_1:
      return O; // 400–405 Sunshine/Footscray area

    case RouteId.ROUTE_60_407_AUS_1:
    case RouteId.ROUTE_60_408_AUS_1:
    case RouteId.ROUTE_60_409_AUS_1:
    case RouteId.ROUTE_60_410_AUS_1:
      return O; // 407–410 Maribyrnong/Avondale Heights: orange

    case RouteId.ROUTE_60_411_AUS_1:
    case RouteId.ROUTE_60_412_AUS_1:
      return H; // 411–412 Footscray–Altona: hot pink

    case RouteId.ROUTE_60_414_AUS_1:
      return O; // 414 Laverton–Altona

    case RouteId.ROUTE_60_415_AUS_1:
      return C; // 415 Airport West–Laverton: cyan

    case RouteId.ROUTE_60_417_AUS_1:
      return L; // 417 Laverton area: lime/yellow
      // ⚠ Hobsons-Bay-bus-network-map.pdf shows 417 as a distinctly lighter
      //   yellow-lime, not the same orange as 414. Verify if L (#c8d400) is right.

    case RouteId.ROUTE_53_431_AUS_1:
    case RouteId.ROUTE_53_432_AUS_1:
    case RouteId.ROUTE_53_472_AUS_1:
      return T; // 431/432/472 Newport–Williamstown area: teal

    case RouteId.ROUTE_38_465_AUS_1:
    case RouteId.ROUTE_38_468_AUS_1:
      return P; // 465/468 Essendon/Avondale Heights: purple

    case RouteId.ROUTE_38_467_AUS_1:
      return H; // 467 Maribyrnong–Moonee Ponds

    case RouteId.ROUTE_38_476_AUS_1:
      return C; // 476 Airport West–Keilor: cyan

    case RouteId.ROUTE_38_469_AUS_1:
      return P; // 469 Keilor East/Airport West: purple

    // ── Brimbank (St Albans / Sunshine corridor) ──────────────────────────────
    // source: Brimbank-bus-network-map.pdf

    case RouteId.ROUTE_38_419_AUS_1:
    case RouteId.ROUTE_38_421_AUS_1:
    case RouteId.ROUTE_38_423_AUS_1:
    case RouteId.ROUTE_38_424_AUS_1:
    case RouteId.ROUTE_38_425_AUS_1:
      return O; // 419–425 St Albans area

    case RouteId.ROUTE_38_460_AUS_1:
    case RouteId.ROUTE_38_461_AUS_1:
    case RouteId.ROUTE_38_462_AUS_1:
    case RouteId.ROUTE_38_463_AUS_1:
      return H; // 460–463 Watergardens/Keilor: hot pink

    // ── Melton / Sunbury corridor ─────────────────────────────────────────────
    // source: Melton-bus-network-map.pdf

    case RouteId.ROUTE_36_453_AUS_1:
    case RouteId.ROUTE_36_454_AUS_1:
    case RouteId.ROUTE_36_455_AUS_1:
    case RouteId.ROUTE_36_456_AUS_1:
    case RouteId.ROUTE_36_457_AUS_1:
    case RouteId.ROUTE_36_458_AUS_1:
    case RouteId.ROUTE_36_459_AUS_1:
      return P; // 453–459 Melton/Rockbank: purple

    case RouteId.ROUTE_24_475_AUS_1:
    case RouteId.ROUTE_24_481_AUS_1:
    case RouteId.ROUTE_24_485_AUS_1:
    case RouteId.ROUTE_24_486_AUS_1:
    case RouteId.ROUTE_24_487_AUS_1:
    case RouteId.ROUTE_24_488_AUS_1:
    case RouteId.ROUTE_24_489_AUS_1:
      return C; // 475–489 Sunbury area: cyan

    case RouteId.ROUTE_24_483_AUS_1:
      return G; // 483 Airport West–Glenroy: green

    // ── Wyndham (southwest) ───────────────────────────────────────────────────
    // source: Wyndham-bus-network-map.pdf, Hobsons-Bay-bus-network-map.pdf

    case RouteId.ROUTE_60_150_AUS_1:
    case RouteId.ROUTE_60_151_AUS_1:
    case RouteId.ROUTE_60_152_AUS_1:
    case RouteId.ROUTE_60_153_AUS_1:
      return H; // 150–153 Tarneit/Caroline Springs: hot pink

    case RouteId.ROUTE_60_154_AUS_1:
      return C; // 154 Tarneit–Laverton: cyan

    case RouteId.ROUTE_60_160_AUS_1:
      return G; // 160 Werribee area: green

    case RouteId.ROUTE_60_161_AUS_1:
      return M; // 161 Werribee: medium blue

    case RouteId.ROUTE_60_166_AUS_1:
      return G; // 166 Werribee area: green

    case RouteId.ROUTE_60_167_AUS_1:
      return P; // 167 Tarneit: purple

    case RouteId.ROUTE_60_170_AUS_1:
    case RouteId.ROUTE_60_18X_AUS_1: // route "18X" (not 182 — that route number doesn't exist)
    case RouteId.ROUTE_60_439_AUS_1:
    case RouteId.ROUTE_60_441_AUS_1:
    case RouteId.ROUTE_60_443_AUS_1:
      return O; // 170/18X/439/441/443 Werribee/Hoppers Crossing: orange

    case RouteId.ROUTE_60_180_AUS_1:
    case RouteId.ROUTE_60_181_AUS_1:
      return C; // 180–181 Tarneit/Point Cook: cyan

    case RouteId.ROUTE_60_190_AUS_1:
    case RouteId.ROUTE_60_191_AUS_1:
    case RouteId.ROUTE_60_192_AUS_1:
      return H; // 190–192 Wyndham Vale: hot pink

    case RouteId.ROUTE_35_232_AUS_1:
      return P; // 232 Williams Landing: purple

    case RouteId.ROUTE_60_494_AUS_1:
    case RouteId.ROUTE_60_495_AUS_1:
      return C; // 494–495 Point Cook: cyan

    case RouteId.ROUTE_60_496_AUS_1:
      return H; // 496 Point Cook South: hot pink

    case RouteId.ROUTE_60_497_AUS_1:
      return C; // 497 Sanctuary Lakes/Point Cook: cyan
      // ⚠ Wyndham-bus-network-map.pdf — colour uncertain at map scale, likely cyan

    case RouteId.ROUTE_60_498_AUS_1:
      return H; // 498 Hoppers Crossing: hot pink
      // ⚠ Wyndham-bus-network-map.pdf — uncertain, possibly purple

    // ── Boroondara · Whitehorse · Manningham (Box Hill/Doncaster) ─────────────
    // source: Boroondara-bus-network-map.pdf, Whitehorse-bus-network-map.pdf,
    //         Manningham-bus-network-map.pdf

    case RouteId.ROUTE_14_200_AUS_1:
    case RouteId.ROUTE_17_200_AUS_1:
    case RouteId.ROUTE_33_200_AUS_1:
    case RouteId.ROUTE_14_207_AUS_1:
    case RouteId.ROUTE_17_207_AUS_1:
    case RouteId.ROUTE_33_207_AUS_1:
      return M; // 200/207 Doncaster Rd–Ivanhoe

    case RouteId.ROUTE_14_270_AUS_1:
      return M; // 270 Ringwood–Box Hill–Ivanhoe

    case RouteId.ROUTE_14_271_AUS_1:
      return P; // 271 Box Hill–Ringwood: purple (very clear on Whitehorse map)

    case RouteId.ROUTE_14_284_AUS_1:
    case RouteId.ROUTE_14_285_AUS_1:
      return C; // 284–285 Doncaster/Templestowe area: cyan

    case RouteId.ROUTE_14_302_AUS_1:
    case RouteId.ROUTE_14_304_AUS_1:
    case RouteId.ROUTE_14_305_AUS_1:
      return O; // 302/304/305 Doncaster/Warrandyte: orange

    case RouteId.ROUTE_14_318_AUS_1:
      return M; // 318 North Melbourne–Heidelberg: medium blue

    case RouteId.ROUTE_37_609_AUS_1:
      return M; // 609 Kew–Box Hill: medium blue

    // Whitehorse-specific routes
    case RouteId.ROUTE_21_735_AUS_1:
      return G; // 735 Surrey Hills–Mitcham: green (clear on Whitehorse-bus-network-map.pdf)

    case RouteId.ROUTE_21_738_AUS_1:
      return O; // 738 Knox–Box Hill: orange

    case RouteId.ROUTE_21_740_AUS_1:
      return O; // 740 Box Hill–Nunawading–Heathmont: orange (Whitehorse map)

    case RouteId.ROUTE_20_733_AUS_1:
    case RouteId.ROUTE_41_733_AUS_1:
      return M; // 733 Box Hill–Glen Waverley: medium blue/dark navy

    // ── Knox · Maroondah (eastern) ────────────────────────────────────────────
    // source: Knox-bus-network-map.pdf, Maroondah-bus-network-map.pdf,
    //         Whitehorse-bus-network-map.pdf

    case RouteId.ROUTE_14_364_AUS_1:
    case RouteId.ROUTE_14_370_AUS_1:
      return M; // 364/370 Ringwood area: medium blue

    case RouteId.ROUTE_14_668_AUS_1:
    case RouteId.ROUTE_14_669_AUS_1:
      return H; // 668–669 Croydon/Bayswater: hot pink

    case RouteId.ROUTE_19_732_AUS_1:
    case RouteId.ROUTE_21_732_AUS_1:
    case RouteId.ROUTE_22_732_AUS_1:
      return P; // 732 Knox Transit Link: purple

    case RouteId.ROUTE_19_737_AUS_1:
    case RouteId.ROUTE_21_737_AUS_1:
    case RouteId.ROUTE_20_737_AUS_1:
      return O; // 737 Knox City–Bayswater: orange

    case RouteId.ROUTE_19_740_AUS_1:
      return H; // 740 Wantirna/Knox/Rowville: hot pink (Knox map, feed 19 only)
      // ⚠ ROUTE_21_740_AUS_1 maps to the Whitehorse route above (orange) — different route, same number

    case RouteId.ROUTE_19_742_AUS_1:
    case RouteId.ROUTE_21_742_AUS_1:
    case RouteId.ROUTE_22_742_AUS_1:
      return R; // 742 Bayswater/Knox–Mitcham: red

    case RouteId.ROUTE_19_753_AUS_1:
    case RouteId.ROUTE_21_753_AUS_1:
    case RouteId.ROUTE_22_753_AUS_1:
    case RouteId.ROUTE_19_754_AUS_1:
    case RouteId.ROUTE_21_754_AUS_1:
    case RouteId.ROUTE_19_755_AUS_1:
    case RouteId.ROUTE_21_755_AUS_1:
      return H; // 753–755 Boronia/Ferntree Gully: hot pink

    case RouteId.ROUTE_19_757_AUS_1:
    case RouteId.ROUTE_21_757_AUS_1:
    case RouteId.ROUTE_19_758_AUS_1:
    case RouteId.ROUTE_21_758_AUS_1:
      return P; // 757–758 Boronia/Upper Ferntree Gully: purple

    // ── Yarra Ranges (Croydon/Mooroolbark/Lilydale/Belgrave) ─────────────────
    // source: Yarra-Ranges-bus-network-map.pdf, Knox-bus-network-map.pdf,
    //         Maroondah-bus-network-map.pdf

    case RouteId.ROUTE_19_663_AUS_1:
    case RouteId.ROUTE_21_663_AUS_1:
    case RouteId.ROUTE_22_663_AUS_1:
    case RouteId.ROUTE_29_663_AUS_1:
    case RouteId.ROUTE_19_664_AUS_1:
    case RouteId.ROUTE_21_664_AUS_1:
    case RouteId.ROUTE_29_664_AUS_1:
      return O; // 663–664 Belgrave/Upwey area: orange

    case RouteId.ROUTE_19_670_AUS_1:
    case RouteId.ROUTE_21_670_AUS_1:
    case RouteId.ROUTE_29_670_AUS_1:
    case RouteId.ROUTE_19_671_AUS_1:
    case RouteId.ROUTE_21_671_AUS_1:
    case RouteId.ROUTE_29_671_AUS_1:
      return H; // 670–671 Croydon/Mooroolbark: hot pink

    case RouteId.ROUTE_19_672_AUS_1:
    case RouteId.ROUTE_21_672_AUS_1:
    case RouteId.ROUTE_29_672_AUS_1:
    case RouteId.ROUTE_19_675_AUS_1:
    case RouteId.ROUTE_21_675_AUS_1:
    case RouteId.ROUTE_29_675_AUS_1:
    case RouteId.ROUTE_19_677_AUS_1:
    case RouteId.ROUTE_21_677_AUS_1:
    case RouteId.ROUTE_29_677_AUS_1:
      return C; // 672/675/677 Croydon/Mooroolbark: cyan

    case RouteId.ROUTE_19_679_AUS_1:
    case RouteId.ROUTE_21_679_AUS_1:
    case RouteId.ROUTE_22_679_AUS_1:
    case RouteId.ROUTE_29_679_AUS_1:
      return C; // 679 Croydon area: cyan

    case RouteId.ROUTE_19_680_AUS_1:
    case RouteId.ROUTE_21_680_AUS_1:
    case RouteId.ROUTE_29_680_AUS_1:
      return G; // 680 Croydon/Chirnside Park: green

    case RouteId.ROUTE_19_681_AUS_1:
    case RouteId.ROUTE_21_681_AUS_1:
    case RouteId.ROUTE_19_682_AUS_1:
    case RouteId.ROUTE_21_682_AUS_1:
    case RouteId.ROUTE_29_682_AUS_1:
    case RouteId.ROUTE_19_691_AUS_1:
    case RouteId.ROUTE_21_691_AUS_1:
      return H; // 681/682/691 Ferntree Gully/Rowville: hot pink

    case RouteId.ROUTE_19_688_AUS_1:
    case RouteId.ROUTE_21_688_AUS_1:
    case RouteId.ROUTE_22_688_AUS_1:
    case RouteId.ROUTE_29_688_AUS_1:
    case RouteId.ROUTE_19_689_AUS_1:
    case RouteId.ROUTE_21_689_AUS_1:
    case RouteId.ROUTE_29_689_AUS_1:
      return P; // 688–689 Croydon/Lilydale area: purple

    case RouteId.ROUTE_44_684_AUS_1:
    case RouteId.ROUTE_44_685_AUS_1:
      return P; // 684–685 Healesville area: purple
      // ⚠ Yarra-Ranges-bus-network-map.pdf — uncertain; these rural routes may
      //   use different colours from the main Croydon/Lilydale cluster.

    case RouteId.ROUTE_19_690_AUS_1:
    case RouteId.ROUTE_21_690_AUS_1:
    case RouteId.ROUTE_29_690_AUS_1:
    case RouteId.ROUTE_19_693_AUS_1:
    case RouteId.ROUTE_21_693_AUS_1:
    case RouteId.ROUTE_22_693_AUS_1:
    case RouteId.ROUTE_19_694_AUS_1:
    case RouteId.ROUTE_21_694_AUS_1:
    case RouteId.ROUTE_22_694_AUS_1:
    case RouteId.ROUTE_19_695_AUS_1:
    case RouteId.ROUTE_21_695_AUS_1:
    case RouteId.ROUTE_22_695_AUS_1:
    case RouteId.ROUTE_21_695_F_AUS_1:
    case RouteId.ROUTE_22_695_F_AUS_1:
    case RouteId.ROUTE_29_695_AUS_1:
      return O; // 690/693–695 Noble Park/Springvale/Dandenong: orange

    case RouteId.ROUTE_19_697_AUS_1:
    case RouteId.ROUTE_21_697_AUS_1:
    case RouteId.ROUTE_22_697_AUS_1:
    case RouteId.ROUTE_29_697_AUS_1:
      return C; // 697 Noble Park/Dandenong: cyan (confirmed greater-dandenong map)

    case RouteId.ROUTE_19_699_AUS_1:
    case RouteId.ROUTE_21_699_AUS_1:
    case RouteId.ROUTE_22_699_AUS_1:
    case RouteId.ROUTE_29_699_AUS_1:
      return H; // 699 Belgrave/Upwey area: hot pink

    // ── Bayside · Glen Eira · Kingston · Stonnington · Port Phillip ───────────
    // source: Bayside-bus-network-map.pdf, Glen-Eira-bus-network-map.pdf,
    //         Kingston-bus-network-map.pdf, Stonnington-bus-network-map.pdf,
    //         Port-Phillip-bus-network-map.pdf

    case RouteId.ROUTE_32_600_AUS_1:
      return O; // 600 Windsor–St Kilda–CBD: orange (Port Phillip map)

    case RouteId.ROUTE_32_603_AUS_1:
    case RouteId.ROUTE_32_604_AUS_1:
      return H; // 603–604 Elwood/Brighton: hot pink

    case RouteId.ROUTE_49_605_AUS_1:
    case RouteId.ROUTE_49_606_AUS_1:
      return O; // 605–606 Malvern/Caulfield: orange

    case RouteId.ROUTE_49_612_AUS_1:
      return H; // 612 Moorabbin–Brighton: hot pink (consistent across all SE maps)

    case RouteId.ROUTE_49_623_AUS_1:
      return C; // 623 Elwood–St Kilda coastal: cyan

    case RouteId.ROUTE_49_624_AUS_1:
      return P; // 624 Carnegie/Oakleigh: purple

    case RouteId.ROUTE_49_625_AUS_1:
      return H; // 625 Elsternwick/Caulfield: hot pink

    case RouteId.ROUTE_49_626_AUS_1:
      return O; // 626 Caulfield–Moorabbin: orange
      // ⚠ Bayside-bus-network-map.pdf — colour uncertain at this scale

    case RouteId.ROUTE_49_630_AUS_1:
      return C; // 630 Hampton/Sandringham coastal: cyan

    case RouteId.ROUTE_26_627_AUS_1:
    case RouteId.ROUTE_41_627_AUS_1:
      return H; // 627 Gardenvale/Brighton: hot pink

    case RouteId.ROUTE_26_631_AUS_1:
    case RouteId.ROUTE_41_631_AUS_1:
      return H; // 631 Bayswater/Ringwood: hot pink
      // ⚠ Knox-bus-network-map.pdf — uncertain; may be orange or medium blue

    // ── Monash / Oakleigh / Springvale ────────────────────────────────────────
    // source: Monash-bus-network-map.pdf, Kingston-bus-network-map.pdf,
    //         Greater-Dandenong-bus-map-2026.pdf

    case RouteId.ROUTE_20_703_AUS_1:
      return C; // 703 Clayton–Moorabbin east-west: cyan

    case RouteId.ROUTE_20_704_AUS_1:
      return O; // 704 Springvale area: orange

    case RouteId.ROUTE_20_706_AUS_1:
      return O; // 706 Moorabbin/Caulfield: orange

    case RouteId.ROUTE_26_708_AUS_1:
    case RouteId.ROUTE_41_708_AUS_1:
    case RouteId.ROUTE_26_709_AUS_1:
    case RouteId.ROUTE_41_709_AUS_1:
      return O; // 708–709 Moorabbin/Cheltenham east-west: orange

    case RouteId.ROUTE_26_811_AUS_1:
    case RouteId.ROUTE_41_811_AUS_1:
    case RouteId.ROUTE_26_812_AUS_1:
    case RouteId.ROUTE_41_812_AUS_1:
    case RouteId.ROUTE_26_813_AUS_1:
    case RouteId.ROUTE_41_813_AUS_1:
    case RouteId.ROUTE_26_816_AUS_1:
    case RouteId.ROUTE_41_816_AUS_1:
      return H; // 811–816 Brighton/Moorabbin/Springvale: hot pink

    case RouteId.ROUTE_26_822_AUS_1:
    case RouteId.ROUTE_41_822_AUS_1:
    case RouteId.ROUTE_26_823_AUS_1:
    case RouteId.ROUTE_41_823_AUS_1:
      return C; // 822–823 Sandringham/Hampton East: cyan

    case RouteId.ROUTE_26_824_AUS_1:
    case RouteId.ROUTE_41_824_AUS_1:
    case RouteId.ROUTE_26_825_AUS_1:
    case RouteId.ROUTE_41_825_AUS_1:
    case RouteId.ROUTE_26_828_AUS_1:
    case RouteId.ROUTE_41_828_AUS_1:
      return O; // 824/825/828 Mentone/Cheltenham: orange

    case RouteId.ROUTE_26_800_AUS_1:
    case RouteId.ROUTE_41_800_AUS_1:
    case RouteId.ROUTE_26_802_AUS_1:
    case RouteId.ROUTE_41_802_AUS_1:
    case RouteId.ROUTE_26_804_AUS_1:
    case RouteId.ROUTE_41_804_AUS_1:
      return H; // 800–804 Dandenong–Narre Warren corridor: hot pink

    case RouteId.ROUTE_26_843_AUS_1:
    case RouteId.ROUTE_41_843_AUS_1:
    case RouteId.ROUTE_52_841_AUS_1:
    case RouteId.ROUTE_52_842_AUS_1:
      return H; // 841–843 Narre Warren/Berwick: hot pink

    case RouteId.ROUTE_26_844_AUS_1:
    case RouteId.ROUTE_41_844_AUS_1:
    case RouteId.ROUTE_26_845_AUS_1:
    case RouteId.ROUTE_41_845_AUS_1:
    case RouteId.ROUTE_52_846_AUS_1:
    case RouteId.ROUTE_52_847_AUS_1:
      return O; // 844–847 Narre Warren/Pakenham: orange

    case RouteId.ROUTE_26_848_AUS_1:
    case RouteId.ROUTE_41_848_AUS_1:
    case RouteId.ROUTE_52_836_AUS_1:
    case RouteId.ROUTE_52_837_AUS_1:
    case RouteId.ROUTE_52_838_AUS_1:
    case RouteId.ROUTE_52_839_AUS_1:
      return O; // 836–839/848 Berwick/Pakenham: orange

    case RouteId.ROUTE_52_840_AUS_1:
      return G; // 840 Gembrook–Pakenham: green (Cardinia map)

    case RouteId.ROUTE_26_850_AUS_1:
    case RouteId.ROUTE_41_850_AUS_1:
      return M; // 850 Noble Park/Springvale area: medium blue

    case RouteId.ROUTE_26_857_AUS_1:
    case RouteId.ROUTE_41_857_AUS_1:
    case RouteId.ROUTE_26_858_AUS_1:
    case RouteId.ROUTE_41_858_AUS_1:
      return O; // 857–858 Dandenong South/Keysborough: orange

    case RouteId.ROUTE_26_861_AUS_1:
    case RouteId.ROUTE_41_861_AUS_1:
    case RouteId.ROUTE_26_862_AUS_1:
    case RouteId.ROUTE_41_862_AUS_1:
    case RouteId.ROUTE_26_863_AUS_1:
    case RouteId.ROUTE_41_863_AUS_1:
      return H; // 861–863 Hampton Park/Hallam: hot pink

    case RouteId.ROUTE_26_885_AUS_1:
    case RouteId.ROUTE_41_885_AUS_1:
      return M; // 885 Dandenong/Springvale area: medium blue

    // ── Cranbourne / Cardinia ─────────────────────────────────────────────────
    // source: Cardinia-bus-network-map.pdf, Casey-bus-network-map.pdf

    case RouteId.ROUTE_28_760_AUS_1:
      return H; // 760 Cranbourne area: hot pink

    case RouteId.ROUTE_51_789_AUS_1:
    case RouteId.ROUTE_51_791_AUS_1:
      return C; // 789/791 Cranbourne–Frankston: cyan

    case RouteId.ROUTE_51_790_AUS_1:
      return M; // 790 Seaford–Frankston: medium blue

    case RouteId.ROUTE_51_792_AUS_1:
      return H; // 792 Langwarrin South/Cranbourne: hot pink

    case RouteId.ROUTE_51_795_AUS_1:
    case RouteId.ROUTE_51_796_AUS_1:
    case RouteId.ROUTE_51_798_AUS_1:
    case RouteId.ROUTE_51_799_AUS_1:
      return O; // 795–799 Pakenham/Cardinia Road: orange

    case RouteId.ROUTE_51_881_AUS_1:
      return C; // 881 Lynbrook/Lyndhurst: cyan

    case RouteId.ROUTE_51_890_AUS_1:
    case RouteId.ROUTE_51_891_AUS_1:
      return G; // 890–891 Cranbourne West/Lynbrook: green

    case RouteId.ROUTE_51_892_AUS_1:
    case RouteId.ROUTE_51_893_AUS_1:
      return H; // 892–893 Cranbourne North/Lynbrook: hot pink

    case RouteId.ROUTE_51_894_AUS_1:
    case RouteId.ROUTE_51_895_AUS_1:
      return O; // 894–895 Cranbourne: orange

    case RouteId.ROUTE_51_897_AUS_1:
    case RouteId.ROUTE_51_898_AUS_1:
      return P; // 897–898 Langwarrin/Cranbourne: purple

    case RouteId.ROUTE_52_831_AUS_1:
      return P; // 831 Cranbourne/Beaconsfield: purple

    case RouteId.ROUTE_52_834_AUS_1:
    case RouteId.ROUTE_52_835_AUS_1:
      return H; // 834–835 Berwick: hot pink

    case RouteId.ROUTE_52_888_AUS_1:
    case RouteId.ROUTE_52_889_AUS_1:
      return M; // 888–889 Cranbourne area: medium blue

    case RouteId.ROUTE_52_899_AUS_1:
      return H; // 899 Berwick/Pakenham: hot pink

    case RouteId.ROUTE_52_925_AUS_1:
      return C; // 925 Pakenham local: cyan

    case RouteId.ROUTE_52_926_AUS_1:
      return O; // 926 Pakenham: orange

    case RouteId.ROUTE_52_927_AUS_1:
      return G; // 927 Pakenham: green

    case RouteId.ROUTE_52_928_AUS_1:
    case RouteId.ROUTE_52_929_AUS_1:
      return H; // 928–929 Pakenham: hot pink

    // ── Frankston + Mornington Peninsula ──────────────────────────────────────
    // source: Frankston-bus-network-map.pdf, Mornington-Peninsula-bus-network-map.pdf
    //
    // The 77x/78x routes follow a consistent per-digit colour family — routes
    // paired across the two series share the same colour:
    //   770/780 = navy   771/781/785/887 = orange   772/778/784/832 = hot pink
    //   773/783/886 = green   774/779 = cyan   775/782 = purple   776/788 = red

    case RouteId.ROUTE_28_770_AUS_1:
    case RouteId.ROUTE_28_780_AUS_1:
    case RouteId.ROUTE_27_787_AUS_1:
      return N; // 770/780/787 main peninsula trunk routes: SmartBus navy

    case RouteId.ROUTE_28_771_AUS_1:
    case RouteId.ROUTE_28_781_AUS_1:
    case RouteId.ROUTE_28_785_AUS_1:
    case RouteId.ROUTE_27_887_AUS_1:
      return O; // 771/781/785/887: orange

    case RouteId.ROUTE_28_772_AUS_1:
    case RouteId.ROUTE_28_778_AUS_1:
    case RouteId.ROUTE_28_784_AUS_1:
    case RouteId.ROUTE_28_832_AUS_1:
      return H; // 772/778/784/832: hot pink

    case RouteId.ROUTE_28_773_AUS_1:
    case RouteId.ROUTE_28_783_AUS_1:
    case RouteId.ROUTE_28_886_AUS_1:
      return G; // 773/783/886 (Hastings): green

    case RouteId.ROUTE_28_774_AUS_1:
    case RouteId.ROUTE_28_779_AUS_1:
      return C; // 774/779: cyan

    case RouteId.ROUTE_28_775_AUS_1:
    case RouteId.ROUTE_28_782_AUS_1:
      return P; // 775/782: purple
      // ⚠ 782 confirmed purple on Mornington-Peninsula-bus-network-map.pdf
      //   (eastern coastal route Frankston→Flinders). Contrasts with the
      //   Frankston PDF legend which groups 772/782 as hot pink — the Mornington
      //   Peninsula July 2026 map is more recent.

    case RouteId.ROUTE_28_776_AUS_1:
    case RouteId.ROUTE_27_788_AUS_1:
      return R; // 776/788: red

    case RouteId.ROUTE_28_777_AUS_1:
      return H; // 777 Frankston local: hot pink

    case RouteId.ROUTE_28_833_AUS_1:
      return M; // 833 Carrum Downs/Bonbeach: medium blue

    case RouteId.ROUTE_27_786_AUS_1:
      return R; // 786 Frankston south: red

    default:
      return undefined;
  }
}
