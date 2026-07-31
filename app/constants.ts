export const MAP = {
  center: { lat: -37.8136, lng: 144.9631 },
  zoom: {
    default: 14,
    stop: 15,
    vehicle: 15,
  },
} as const;

export const VEHICLES = {
  pollIntervalMs: 5000,
  staleSeconds: 120,
  animationMs: 1000,
} as const;

export const FIT_PADDING = {
  top: 80,
  bottom: 80,
  left: 12 + 320 + 16,
  right: 12 + 320 + 16,
} as const;

export const COLORS = {
  mode: {
    tram: "#78be20", // --color-tram
    train: "#0072ce", // --color-metro-train
    regionalTrain: "#8f1a95", // --color-regional-train
    bus: "#ff8200", // --color-bus
    regionalBus: "#ff8200", // --color-bus
    coach: "#a57fb2", // --color-regional-coach
    skybus: "#ed1c24", // --color-skybus
    interstate: "#000000", // --color-interstate
    srl: "#008746", // --color-srl
    mar: "#f05123", // --color-mar
  },
  // Single-colour "service network" overlay colours (whole mode drawn as one line
  // colour). Distinct from the per-mode `mode` colours above where PTV specifies one.
  line: {
    regionalTrain: "#7f0d82", // --color-regional-train-line
    regionalCoach: "#a57fb2", // --color-regional-coach-line
  },
  alert: {
    disruption: "#fe5000", // --color-alert-disruption
    specialEvent: "#ce0058", // --color-alert-special-event
  },
  track: {
    tram: "#333434", // --color-ptv-network-grey
    rail: "#333434", // --color-ptv-network-grey
    service: "#333434", // --color-ptv-network-grey
  },
  map: {
    pavement: "#d4d4cd", // --color-map-pavement
    text: "#333434", // --color-map-text
    building: "#b1bdbd", // --color-map-building
    noAccess: "#ebebe6", // --color-map-no-access
    road: "#ffffff", // --color-map-road
    buildingHighlight1: "#ffe600", // --color-map-building-highlight-1
    buildingHighlight2: "#ffbf00", // --color-map-building-highlight-2
    openLand1: "#d7f7b0", // --color-map-open-land-1
    openLand2: "#c3f788", // --color-map-open-land-2
    openLand3: "#94eb7c", // --color-map-open-land-3
    water1: "#b9e8ed", // --color-map-water-1
    water2: "#a7e3e8", // --color-map-water-2
  },
  white: "#ffffff", // --color-ptv-white
  ptvMidGrey: "#707372", // --color-ptv-mid-grey
  unknownRoute: "#d92b26", // --color-ptv-red
  night: "#041c2c", // --color-night-network (single colour for the Night Network view)
  navRoute: "#22d3ee",
  pinStart: "#22c55e",
  pinEnd: "#ef4444",
  stale: "#d7d2cb", // --color-ptv-light-warm-grey
  staleText: "#000000", // --color-black
} as const;

export type ModeColor = (typeof COLORS)["mode"][keyof (typeof COLORS)["mode"]];
export type LineColor = (typeof COLORS)["line"][keyof (typeof COLORS)["line"]];

export const STROKE = {
  route: 5,
  selected: 9,
  track: {
    tram: 5,
    rail: 5,
    service: 5,
  },
} as const;

/**
 * Map label font. NetworkSans SDF glyphs are pre-generated into
 * public/fonts/glyphs/<fontstack>/<range>.pbf (see scripts/build-glyphs.mjs); the
 * font stack name must match that directory. MAP_GLYPHS_URL points MapLibre at them.
 */
export const MAP_FONT = ["NetworkSans"];
export const MAP_GLYPHS_URL = "/fonts/glyphs/{fontstack}/{range}.pbf";

/** Polyline stroke widths (px) + opacities. */
