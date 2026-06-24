// Central place for the values that were previously hardcoded across the map
// components. Tune look-and-feel here rather than hunting through files.

/** Map view + polling/animation timing. */
export const MAP = {
  center: { lat: -37.8136, lng: 144.9631 }, // Melbourne CBD
  zoom: 13,
  zoomDebounceMs: 350,
  simplifyTolerance: 0.0001, // base simplify tolerance at MAP.zoom
} as const;

export const VEHICLES = {
  pollIntervalMs: 5000,
  staleSeconds: 120, // tram feed refreshes ~every 60s
  animationMs: 1000,
} as const;

/** Colours. GTFS route colours come without a leading "#"; these include it. */
export const COLORS = {
  white: "#ffffff",
  defaultTram: "#78BE20", // Yarra Trams brand green (fallback route colour)
  unknownRoute: "#9e9e9e", // unmatched live vehicle
  track: "#221f21", // OSM track-network overlay
  trackSwitch: "#ffffff",
  trackSwitchBorder: "#0f172a",
  navRoute: "#22d3ee", // A→B routing line
  pinStart: "#22c55e",
  pinEnd: "#ef4444",
} as const;

/** Polyline stroke widths (px) + opacities. */
export const STROKE = {
  routeCore: 3,
  routeCasing: 5,
  selected: 6,
  track: 5,
  trackOpacity: 0.9,
  navCore: 5,
  navCasing: 9,
  navCasingOpacity: 0.9,
} as const;
