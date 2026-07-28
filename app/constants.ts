// Central place for the values that were previously hardcoded across the map
// components. Tune look-and-feel here rather than hunting through files.

/** Map view + polling/animation timing. */
export const MAP = {
  center: { lat: -37.8136, lng: 144.9631 }, // Melbourne CBD
  zoom: {
    default: 14,
    stop: 15,
    vehicle: 15,
  },
} as const;

export const VEHICLES = {
  pollIntervalMs: 5000,
  staleSeconds: 120, // tram feed refreshes ~every 60s
  animationMs: 1000,
} as const;

/**
 * Padding (px) for map.fitBounds so the fitted content isn't hidden behind the
 * overlay panels. Left clears the filters panel (left-3 + w-72), right clears the
 * information panel (right-3 + w-80); each includes a small breathing gap.
 */
export const FIT_PADDING = {
  top: 80,
  bottom: 80,
  left: 12 + 288 + 16, // left-3 (12) + w-72 (288) + gap
  right: 12 + 320 + 16, // right-3 (12) + w-80 (320) + gap
} as const;

/** Colours. GTFS route colours come without a leading "#"; these include it. */
export const COLORS = {
  white: "#ffffff", // --color-white
  ptvMidGrey: "#707372", // --color-ptv-mid-grey
  unknownRoute: "#d92b26", // --color-ptv-red
  track: {
    tram: "#333434", // --color-ptv-network-grey
    rail: "#333434", // --color-ptv-network-grey
    srl: "#008746", // SRL brand green
    mar: "#f05123", // Melbourne Airport Rail — brand orange
  },
  railReplacement: "#fe5000", // PTV rail-replacement-bus colour (route_color of the -R routes)
  navRoute: "#22d3ee", // A→B routing line
  pinStart: "#22c55e",
  pinEnd: "#ef4444",
  stale: "#d7d2cb", // --color-ptv-light-warm-grey
  staleText: "#000000", // --color-black
} as const;

/**
 * Map label font. NetworkSans SDF glyphs are pre-generated into
 * public/fonts/glyphs/<fontstack>/<range>.pbf (see scripts/build-glyphs.mjs); the
 * font stack name must match that directory. MAP_GLYPHS_URL points MapLibre at them.
 */
export const MAP_FONT = ["NetworkSans"];
export const MAP_GLYPHS_URL = "/fonts/glyphs/{fontstack}/{range}.pbf";

/** PTV Mapping Base Palette 2.0.31 — CMYK → hex (no official hex published). */
export const MAP_BASE_COLORS = {
  pavement: "#d4d4cd",
  text: "#333434",
  building: "#b1bdbd",
  noAccess: "#ebebe6",
  road: "#ffffff",

  buildingHighlight1: "#ffe600",
  buildingHighlight2: "#ffbf00",
  openLand1: "#d7f7b0",
  openLand2: "#c3f788",
  openLand3: "#94eb7c",

  water1: "#b9e8ed",
  water2: "#a7e3e8",
} as const;

/** Polyline stroke widths (px) + opacities. */
export const STROKE = {
  route: 5,
  selected: 7,
  track: 5,
  rail: 5,
  railService: 5,
} as const;
