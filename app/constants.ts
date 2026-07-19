// Central place for the values that were previously hardcoded across the map
// components. Tune look-and-feel here rather than hunting through files.

/** Map view + polling/animation timing. */
export const MAP = {
  center: { lat: -37.8136, lng: 144.9631 }, // Melbourne CBD
  zoom: 13,
  zoomDebounceMs: 350,
} as const;

export const VEHICLES = {
  pollIntervalMs: 5000,
  staleSeconds: 120, // tram feed refreshes ~every 60s
  animationMs: 1000,
} as const;

/** Colours. GTFS route colours come without a leading "#"; these include it. */
export const COLORS = {
  white: "#ffffff", // --color-white
  unknownRoute: "#9e9e9e", // unmatched live vehicle
  track: "#333434", // OSM tram track-network overlay
  railTrack: "#2c3550", // OSM rail network overlay
  navRoute: "#22d3ee", // A→B routing line
  pinStart: "#22c55e",
  pinEnd: "#ef4444",
  stale: "#d7d2cb", // --color-ptv-light-warm-grey
  staleText: "#000000", // --color-black
} as const;

/** Polyline stroke widths (px) + opacities. */
export const STROKE = {
  route: 5,
  selected: 7,
  track: 5,
  rail: 5,
  railService: 5,
} as const;
