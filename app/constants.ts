export type ModeColor = (typeof COLORS)["mode"][keyof (typeof COLORS)["mode"]];

export const STROKE = {
  road: 1.5,
  route: 5,
  track: {
    tram: 5,
    rail: 5,
  },
} as const;

export const MAP = {
  center: { lat: -37.8136, lng: 144.9631 },
  font: "NetworkSans",
  glyphsUrl: "/fonts/glyphs/{fontstack}/{range}.pbf",
  station: {
    bufferMeters: 40,
    fillOpacity: 0.15,
    lineWidth: 1.5,
  },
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
} as const;

export const VEHICLES = {
  pollIntervalMs: 5000,
  // How old a reported position may be before it's treated as stale — the marker's age badge greys, and
  // the tram merge stops believing the fix and draws the TramTracker estimate instead.
  //
  // 3 minutes, not 2, because of how far behind the tram feed runs: measured live, its fixes are a median
  // 98s and a p75 104s old, against 25s for every other mode. At 120s that put 93% of trams within ±30s
  // of the line, so a perfectly healthy tram crossed it every time a fix aged — the marker flicking
  // between its reported and its estimated position while nothing was actually wrong. At 180s the
  // ordinary fleet sits comfortably inside (7% stale against 15%) and an entry that has genuinely stopped
  // updating still falls out.
  staleSeconds: 180,
  hideSeconds: 300,
  animationMs: 1000,
  // How far a reported heading may differ from the direction a tram's matched stop pattern has it going
  // before the feed entry is taken to describe the OPPOSITE leg (see the distrust rules in maps.tsx).
  // Live, 227 trams reported both headings: the median disagreement is 3° and 28 exceed 120°, with only
  // two anywhere in the 90–120° band — the two populations barely touch, so the threshold sits in the
  // gap. Well clear of the ~90° a tram can legitimately show mid-corner, or on a leg whose bearing is
  // taken across a curve.
  reversedBearingDegrees: 120,
  // How far a TramTracker estimate may sit from a reported position before distance alone condemns the
  // feed entry — on top of however far the tram could have moved since the fix (see the divergence test
  // in maps.tsx).
  //
  // This floor exists because the estimate has its OWN error: it interpolates along the leg between two
  // stops, so even a perfect fix lands a few hundred metres from it. Without a floor the allowance is
  // proportional to the age of the fix, which makes the test BACKWARDS — a fresh fix gets almost no
  // allowance and is condemned, and the feed is only believed once it is nearly stale. Measured live:
  // otherwise-healthy trams sit a median 286m and a p75 524m from their estimate, while the allowance
  // reaches 455m only at a fix age of ~102s. So every fresh update flipped the marker onto the estimate
  // and it flipped back as the fix aged.
  //
  // 800m sits above that p75 and well under the p50 gap of trams the wrong-leg and wrong-trip tests
  // catch (1441m), which are the entries this is really meant to reject — and those two tests judge them
  // on direction and identity rather than distance, so they don't need this one to be tight.
  estimateSlackMetres: 800,
} as const;

// Blend a hex colour toward white by a print-style tint fraction (1 = full colour, 0 = white). PTV
// map typography (Master Style Guide p.174) sets State text at a 75% tint and street names at a 40%
// tint of Network Grey — the tinted greys computed below.
function tint(hex: string, fraction: number): string {
  const n = parseInt(hex.slice(1), 16);
  const channel = (shift: number) =>
    Math.round(255 + (((n >> shift) & 0xff) - 255) * fraction);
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
  alert: {
    disruption: "#fe5000", // --color-alert-disruption
    specialEvent: "#ce0058", // --color-alert-special-event
  },
  track: {
    tram: "#6d6e71", // --color-ptv-black-70
    rail: "#6d6e71", // --color-ptv-black-70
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
  unknown: {
    color: "#d92b26", // --color-ptv-red
    text: "#ffffff", // --color-ptv-white
  },
  white: "#ffffff", // --color-ptv-white
  black: "#000000", // --color-ptv-black
  night: "#041c2c", // --color-night-network
  stale: "#d7d2cb", // --color-ptv-light-warm-grey (passed stops; see PASSED_STOP_COLOR)
} as const;
