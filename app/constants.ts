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

/** PTV Master Style Guide 2018 palette — mirrors the CSS custom properties in globals.css.
 *  Use these wherever a literal hex is required (MapLibre paint, SVG fill, readableTextColor). */
export const PTV = {
  // Network mode colours
  tram: "#78be20",
  metroTrain: "#0072ce",
  bus: "#ff8200",
  regionalTrain: "#8f1a95",
  regionalCoach: "#a57fb2",
  ferry: "#00a499",
  // Tram route colours
  tram1: "#b5bd00",
  tram3: "#8dc8e8",
  tram5: "#d50032",
  tram6: "#01426a",
  tram11: "#6eceb2",
  tram12: "#007e92",
  tram16: "#fbd872",
  tram19: "#8a1b61",
  tram30: "#534f96",
  tram35: "#6b3529",
  tram48: "#333434",
  tram57: "#00c1d5",
  tram58: "#969696",
  tram59: "#00653a",
  tram64: "#00ab8e",
  tram67: "#956c58",
  tram70: "#f59bbb",
  tram72: "#9abeaa",
  tram75: "#00a9e0",
  tram78: "#a0a0d6",
  tram82: "#d2d755",
  tram86: "#ffb500",
  tram96: "#c6007e",
  tram109: "#e87722",
  // Bus network map palette — used in PTV municipality bus maps (distinct from
  // generic bus orange). These are the colours route lines are drawn in on the
  // PDF maps; add per-route overrides in app/lib/route-colors.ts.
  busHotPink:  "#e6007e", // vibrant magenta — most common colour across all maps
  busCyan:     "#00aeef", // bright aqua / sky blue
  busOrange:   "#f7941d", // warm amber orange
  busPurple:   "#7b2d8b", // medium violet
  busGreen:    "#00a651", // medium green
  busRed:      "#e3000f", // bright red
  busLime:     "#c8d400", // yellow-green (lime)
  busTeal:     "#007a78", // Eltham/Research corridor teal
  busDarkTeal: "#006b5c", // Research branch dark teal
  busBlue:     "#0071bc", // medium blue (Doncaster Rd, orbital routes)
  smartBusNavy:"#003865", // SmartBus 900–908 dark navy (PMS 2955)

  // Metro train line colours
  trainSandringham: "#f178af",
  trainCrossCity: "#028430",
  trainDandenong: "#279fd5",
  trainBurnley: "#152c6b",
  trainNorthern: "#ffbe00",
  trainCliftonHill: "#be1014",
  trainFlemington: "#95979a",
} as const;

/** Polyline stroke widths (px) + opacities. */
export const STROKE = {
  route: 5,
  selected: 7,
  track: 5,
} as const;
