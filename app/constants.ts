export type NetworkColor = LineColor | ModeColor;
export type LineColor = (typeof COLORS)["line"][keyof (typeof COLORS)["line"]];
export type ModeColor = (typeof COLORS)["mode"][keyof (typeof COLORS)["mode"]];

export const STROKE = {
  road: 1.5,
  route: 5,
  track: {
    tram: 5,
    rail: 5,
    service: 5,
  },
} as const;

export const MAP = {
  center: { lat: -37.8136, lng: 144.9631 },
  font: "NetworkSans",
  glyphsUrl: "/fonts/glyphs/{fontstack}/{range}.pbf",
  stroke: {
    selected: 2.5 * STROKE.route,
    stop: {
      fill: STROKE.route * 1.5,
      ring: (STROKE.route / 3) * 1.5,
    },
    routeIdentifier: 2 * STROKE.route,
    double: {
      colourLine: STROKE.route / 3,
      centreLine: STROKE.route / 3,
    },
    dashed: {
      colourLine: STROKE.route / 3,
      centreLine: STROKE.route / 3,
      dash: (2 / 3) * STROKE.route,
      gap: (2 / 3) * STROKE.route,
    },
    hatch: { mark: 1 / 3, gap: 1 / 3 },
    road: {
      local: STROKE.road,
      minor: 1.5 * STROKE.road,
      major: 2 * STROKE.road,
      freeway: 5 * STROKE.road,
    },
    train: {
      solid: STROKE.road / 2,
      dashed: {
        line: 2.5 * STROKE.road,
        dash: STROKE.road / 2,
        gap: 2.5 * STROKE.road,
      },
    },
    stream: 2 * STROKE.road,
    arrow: {
      height: STROKE.route,
      width: 1.5 * STROKE.route,
    },
    // Stop direction ticks (experimental): a short mark on each route polyline pointing toward its
    // stop. Drawn solid from the centreline, so the length includes `gap` (the selected line's
    // half-width = MAP.stroke.selected / 2 = 1.25 · STROKE.route) plus `reach` past the edge.
    tick: {
      width: 2 * STROKE.route,
      reach: (2 / 3) * 2 * STROKE.route,
      gap: 1.25 * STROKE.route,
    },
  },
  text: {
    state: 16 * STROKE.road,
    suburb: 12 * STROKE.road,
    poi: 8 * STROKE.road,
    street: 7.5 * STROKE.road,
  },
  zoom: {
    default: 14,
    focus: {
      stop: 16,
      vehicle: 16,
    },
    stop: 14,
    stopLabel: 18,
    arrow: 16,
    tick: 16,
    label: 11,
  },
  cluster: {
    bufferMeters: 40,
    fillOpacity: 0.15,
    lineWidth: 1.5,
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

// Blend a hex colour toward white by a print-style tint fraction (1 = full colour, 0 = white). PTV
// map typography (Master Style Guide p.174) sets State text at a 75% tint and street names at a 40%
// tint of Network Grey — the tinted greys computed below.
function tint(hex: string, fraction: number): string {
  const n = parseInt(hex.slice(1), 16);
  const channel = (shift: number) => Math.round(255 + (((n >> shift) & 0xff) - 255) * fraction);
  const to2 = (v: number) => v.toString(16).padStart(2, "0");
  return `#${to2(channel(16))}${to2(channel(8))}${to2(channel(0))}`;
}

export const COLORS = {
  mode: {
    tram: "#78be20", // --color-tram
    train: "#0072ce", // --color-metro-train
    regionalTrain: "#7f0d82", // --color-regional-train
    bus: "#ff8200", // --color-bus
    regionalBus: "#ff8200", // --color-bus
    coach: "#a57fb2", // --color-regional-coach
    skybus: "#ed1c24", // --color-skybus
    interstate: "#000000", // --color-interstate
    srl: "#008746", // --color-srl
    mar: "#f05123", // --color-mar
  },
  line: {
    regionalTrain: "#7f0d82", // --color-regional-train-line
    coach: "#a57fb2", // --color-regional-coach-line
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
    textState: tint("#333434", 0.75),
    textStreet: tint("#333434", 0.4),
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
  night: "#041c2c", // --color-night-network
  navRoute: "#22d3ee",
  pinStart: "#22c55e",
  pinEnd: "#ef4444",
  stale: "#d7d2cb", // --color-ptv-light-warm-grey
  staleText: "#000000", // --color-black
} as const;
