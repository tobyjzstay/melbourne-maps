export type ModeColor = (typeof COLORS)["mode"][keyof (typeof COLORS)["mode"]];

// A stop circle derived from its total diameter, which is both the tap target and (PTV MSG p.167) the
// stop label's font height. The spec's ring is 1/3 of the white fill's diameter, so D = fill·5/3:
//
//     fill = 3D/5      ring = D/5      MapLibre's circle-radius = fill/2 = 3D/10
export function stopCircle(diameter: number) {
  return {
    diameter,
    fill: (3 * diameter) / 5,
    ring: diameter / 5,
    radius: (3 * diameter) / 10,
    // PTV MSG: the stop's font height is the circle diameter. Here so other stop-like labels (a rail
    // station's name, see rail-stations.tsx) can share it.
    label: diameter,
  };
}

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
    // Keyed on the density switch (isCompact): the circle is the hit area (no wider invisible one), so a
    // finger gets 16px while a mouse keeps 12.5px. The label follows the diameter.
    stop: {
      compact: stopCircle(STROKE.route * 2.5), // 12.5px — what the map has always used
      roomy: stopCircle(16),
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
  // The "you are here" dot: a filled circle with a white ring and a translucent accuracy halo. Radii in
  // px (the halo is measured on the ground, see accuracyRing in app/map/user-location.tsx). 6 + 2 is a
  // 16px dot, the size of a touch stop circle, so a finger can find it among them.
  location: {
    dot: 6,
    ring: 2,
    // Faint enough to read the map through; same weight as a station hull (MAP.station.fillOpacity).
    haloOpacity: 0.15,
  },
  text: {
    state: 16 * STROKE.road,
    suburb: 12 * STROKE.road,
    poi: 8 * STROKE.road,
    street: 7.5 * STROKE.road,
  },
  zoom: {
    default: 14,
    // How close a focus gets (stop, vehicle, user dot, station, search result): the target of a point
    // focus (`max(current, this)`, never pulling back) and the cap on a bounds fit.
    //
    // Split by pointer like MAP.stroke.stop: on a phone 16 shows a street name and not much else, so a
    // finger gets two levels of context back. Read through focusZoom() in useLayoutMode, which follows a
    // resize. One pair for every kind of focus: four separate entries let the bounds cap drift to 17.
    focus: {
      compact: 16,
      roomy: 15,
    },
    stop: 14,
    stopLabel: 18,
    arrow: 16,
    tick: 16,
    label: 11,
  },
} as const;

export const VEHICLES = {
  // In step with the server's GTFS-R cache (CACHE_MS in vehiclepositions/feed.ts); faster just
  // re-downloads the same snapshot.
  pollIntervalMs: 15_000,
  staleSeconds: 180,
  hideSeconds: 300,
  animationMs: 1000,
  /** Degrees of tilt for a 3D view, from straight down (Google's `tilt` convention). 47.5 is where
   *  Google's vector-map examples sit (their 3D samples cap at 55); 60 crowded the horizon and bunched
   *  the nearest stops. Shared by the locate button's heading-up and the Focus button's
   *  along-the-vehicle view, so they land identically. */
  threeDPitch: 47.5,
  // How far a reported heading may differ from the tram's matched stop pattern before the feed entry is
  // taken to describe the opposite leg (see the distrust rules in maps.tsx). Of 227 live trams reporting
  // both, the median disagreement was 3° and 28 exceeded 120°, with only two in 90–120°; well clear of
  // the ~90° a tram can show mid-corner.
  reversedBearingDegrees: 120,
  // A floor on how far a TramTracker estimate may sit from a reported position before distance alone
  // condemns the feed entry, on top of how far the tram could have moved since the fix (see the
  // divergence test in maps.tsx).
  //
  // The estimate has its own error (interpolated between two stops), so an allowance proportional to fix
  // age alone condemned every fresh fix: healthy trams sit a median 286m and p75 524m from their
  // estimate, while the allowance reached 455m only at ~102s. 800m is above that p75 and well under the
  // 1441m median of the wrong-leg/wrong-trip entries, which those tests catch on direction and identity
  // anyway.
  estimateSlackMetres: 800,
} as const;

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
    // The alert orange, not a bus orange: a replacement bus means something is disrupted, and its stops
    // already use it (see isRailReplacementStop).
    replacementBus: "#fe5000", // --color-alert-disruption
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
  // Deliberately not the metro-train blue (#0072ce): the dot has to read as "me", not as a train line.
  location: "#2c5097", // --color-safety-blue
  white: "#ffffff", // --color-ptv-white
  black: "#000000", // --color-ptv-black
  night: "#041c2c", // --color-night-network
  stale: "#d7d2cb", // --color-ptv-light-warm-grey
  // The standard muted grey (--color-scheduled and --color-subheading alias it), as a literal for map
  // paint, which can't read CSS variables.
  muted: "#707372", // --color-ptv-mid-grey
} as const;

/**
 * How often /api/sync rebuilds its batch. Every section reads a server-side poller with its own cadence,
 * so the batch is held for `batchMs` and the same one answers every request inside it. The minimum, not
 * the average, so the quickest source (`routes`) isn't held back. The client schedules its next request
 * against the batch's build time (see useSync).
 */
const SYNC_SOURCE_MS = {
  /** Both alert sources cache for a minute (CACHE_MS in servicealerts/feed.ts and ptv.ts). */
  disruptions: 60_000,
  /** The vehicle snapshot (TTL_MS in api/vehicles/snapshot.ts) turns over every 2s, but a route doesn't
   *  start or stop being run inside a few seconds; the client's own vehicle poll is what moves faster. */
  routes: 15_000,
} as const;

export const SYNC = {
  batchMs: Math.min(...Object.values(SYNC_SOURCE_MS)),
  sourceMs: SYNC_SOURCE_MS,
};

/**
 * Kill switch for every TramTracker call (ws3 and the ashx twin).
 *
 * TramTracker is an identity source, not a position one: its positions are predictions (a board sighting
 * advanced along a plan), and when the plan is wrong nothing corrects them (9% of trams in one snapshot
 * were interpolated along a leg their matched trip doesn't contain). So the merge takes the fleet number
 * and matched trip and drops the coordinates (see app/api/vehicles/snapshot.ts). That turns a ghost
 * (SCHEDULED) into a tram we can name but not place (RUNNING). The cost is a standing poll of the boards
 * (SWEEP_TTL_MS); everything degrades rather than breaks when it is down.
 *
 * Upstream filters by source address: hosting and datacentre IPs are blackholed or refused on 443 while
 * consumer carrier ranges are served, so a deployment on a hosting IP will hit the same wall. History in
 * git log.
 */
export const TRAMTRACKER_ENABLED = true;

/**
 * How long any single TramTracker fetch may take before it is abandoned. Without it an unreachable host
 * cost the OS connect timeout (~20s) per attempt, and orAshx tries ws3 then ashx: one stop board took
 * 22.6s and 25.9s, and the departures board spun forever. Now a blocked board costs ~10s. A healthy board
 * answers in well under a second, so 5s only separates "unreachable" from "slow".
 */
export const TRAMTRACKER_TIMEOUT_MS = 5_000;
