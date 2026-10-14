export type ModeColor = (typeof COLORS)["mode"][keyof (typeof COLORS)["mode"]];

// A stop on the map, worked back from its TOTAL diameter — the number that actually matters, since it is
// both the tap target and (PTV MSG p.167) the stop label's font height.
//
// The spec fixes the shape: a hollow circle whose ring is 1/3 of the white fill's diameter. So
// D = fill + 2·(fill/3) = fill·5/3, and inverting that:
//
//     fill = 3D/5      ring = D/5      MapLibre's circle-radius = fill/2 = 3D/10
//
// Every value below is therefore a consequence of one number, instead of two hand-tuned multiples of
// STROKE.route that happened to be in the right ratio.
export function stopCircle(diameter: number) {
  return {
    diameter,
    fill: (3 * diameter) / 5,
    ring: diameter / 5,
    radius: (3 * diameter) / 10,
    // PTV MSG again: the stop's font height IS the circle diameter. Part of the derived set so that
    // anything labelling a stop-like thing can share it — a rail station is a CLUSTER of stops, and its
    // name label used to be a hardcoded 12 sitting beside these 12.5s (see rail-stations.tsx).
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
    // Two sizes, keyed on the same density switch as everything else (isCompact). A finger needs a bigger
    // target than 12.5px — the circle IS the hit area, there is no wider invisible one — while a mouse
    // keeps the size the map was drawn around, so a desktop map is unchanged. The label follows the
    // diameter, per the spec above, so text scales with it.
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
  // The "you are here" dot: a filled circle with a white ring, plus a translucent halo the size of the
  // fix's own accuracy. Radii in px, which is what MapLibre's circle-radius wants (the halo is the one
  // part measured on the GROUND instead — see accuracyRing in app/map/user-location.tsx).
  //
  // 6 + 2 is a 16px dot overall, the same diameter as a roomy (touch) stop circle: this is a marker a
  // finger has to find on a map full of 16px circles, so it is sized like one rather than guessed at.
  location: {
    dot: 6,
    ring: 2,
    // Faint enough to read the map through — the halo says "somewhere in here", so it covers ground the
    // user still has to see. Same weight as a station hull's shading (MAP.station.fillOpacity).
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
    // How close a FOCUS gets — a stop, a vehicle, the user's own dot, a station, a search result. Used
    // two ways, and the same number for both: as the target of a point focus (`max(current, this)`, so
    // it zooms in but never pulls back) and as the cap on a bounds fit (which zooms out as far as the
    // box needs, and is only stopped from going closer than this).
    //
    // Split by POINTER, like MAP.stroke.stop and --panel-width, and for the same reason: a phone is
    // showing the same scene through a fifth of the glass. 16 puts you a couple of streets from the
    // thing you focused, which is right when the map is a window and wrong when it is a porthole — on a
    // phone that is a street name and not much else, so a finger gets two levels of context back. Read
    // through focusZoom() in useLayoutMode, which picks at call time so it follows a resize.
    //
    // One pair rather than one per kind: these were four separate entries (stop / vehicle / location /
    // bounds) that never once disagreed, and having four of them is how the bounds cap quietly drifted
    // to 17. Split it again when something actually needs to differ.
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
  // In step with the server's GTFS-R cache (CACHE_MS in vehiclepositions/feed.ts): asking faster than the
  // snapshot is refreshed just re-downloads the same feed.
  pollIntervalMs: 15_000,
  staleSeconds: 180,
  hideSeconds: 300,
  animationMs: 1000,
  /** Degrees of tilt for a 3D view, measured from straight down — the same convention Google's `tilt`
   *  uses, so the numbers are comparable.
   *
   *  47.5 because that is where Google's own vector-map examples sit, and their 3D Maps samples cap a
   *  restricted camera at 55. 60 (the previous value, and MapLibre's classic ceiling) is steeper than
   *  either: enough that the horizon starts to crowd the frame and the stops nearest the camera bunch
   *  together. Google's real limit is zoom-dependent and clamped rather than a fixed number, so this is
   *  a house choice anchored to their published values, not a constraint.
   *
   *  Shared by the two ways in — the locate button's heading-up and the Focus button's
   *  along-the-vehicle view — so they land identically. */
  threeDPitch: 47.5,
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
    // The alert orange, not a bus orange: a replacement bus exists because something is disrupted, and
    // the map already paints its stops with this (see isRailReplacementStop).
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
  // The user's own position. Deliberately NOT the metro-train blue (#0072ce) every other blue thing on
  // this map is: the dot has to read as "me", not as a train line running through wherever I stand.
  location: "#2c5097", // --color-safety-blue
  white: "#ffffff", // --color-ptv-white
  black: "#000000", // --color-ptv-black
  night: "#041c2c", // --color-night-network
  stale: "#d7d2cb", // --color-ptv-light-warm-grey
  // The standard muted grey — what --color-scheduled and --color-subheading alias. For map paint, which
  // cannot read a CSS variable, so the literal lives here beside the other canvas colours.
  muted: "#707372", // --color-ptv-mid-grey
} as const;

/**
 * How often /api/sync rebuilds the batch behind it.
 *
 * Every section is read from a SERVER-SIDE POLLER with a cadence of its own, so rebuilding faster
 * than the quickest of those can only re-hash an answer none of them can have changed yet. The batch
 * is therefore held for `batchMs` and the same one answers every request inside that window — the
 * arrangement /api/gtfs/vehiclepositions and the TramTracker sweep already use.
 *
 * The MINIMUM, not the average: a longer window would hold back whichever source is quickest, and
 * `routes` is much quicker than `disruptions`.
 *
 * Shared with the client, which schedules its next request against the batch's own build time rather
 * than a fixed interval of its own — see useSync.
 */
const SYNC_SOURCE_MS = {
  /** Both alert sources cache for a minute (CACHE_MS in servicealerts/feed.ts and ptv.ts). */
  disruptions: 60_000,
  /** The merged vehicle snapshot it reads (TTL_MS in api/vehicles/snapshot.ts) turns over every 2s,
   *  but the dots are a per-ROUTE summary: a route does not start or stop being run inside a few
   *  seconds, and the client's own vehicle poll is what moves faster than this. */
  routes: 15_000,
} as const;

export const SYNC = {
  batchMs: Math.min(...Object.values(SYNC_SOURCE_MS)),
  sourceMs: SYNC_SOURCE_MS,
};

/**
 * TRAMTRACKER IS AN IDENTITY SOURCE, NOT A POSITION ONE.
 *
 * It was switched off entirely, and the reason stands for POSITIONS: those are predictions, not
 * observations — a stop-board sighting advanced along a plan by a clock. In aggregate they measure
 * closer than the reported fix (p50 125 m against 318 m), but when the plan behind one is wrong the
 * marker is wrong by hundreds of metres with nothing to correct it — the dispute mechanism needs a fix
 * within MAX_FIX_OFFSET_METRES of our own estimate, and one further out is discarded as "another
 * street" AND clears the strike count, so the worse the estimate the more certainly it is protected.
 * Measured on one snapshot: 9% of trams were being interpolated along a leg their own matched trip does
 * not contain. The merge therefore takes the fleet number and the matched trip from a sighting and
 * DROPS its coordinates (see app/api/vehicles/snapshot.ts, where the stripping happens).
 *
 * WHAT THAT BUYS is the difference between a trip and a tram. The GTFS-R tram feed carries a fraction
 * of the fleet, so most running trams reach the merge only as a timetable placement for a trip nobody
 * is reporting — a ghost, which claims no more than the timetable and draws the SCHEDULED dot. Naming
 * the tram on it makes it a vehicle we can identify and cannot place, which is Status.RUNNING: a
 * stronger claim, and a true one.
 *
 * THE COST is upstream load. A sweep reads the boards (SWEEP_TTL_MS) whether or not anything asks, so
 * this is a standing poll against TramTracker rather than the per-stop calls the departures board
 * already makes. Everything downstream still degrades rather than breaks when it is unavailable — it
 * went down for a day on 29 Sep 2026 — because the sweep is caught like any other tier.
 */
/**
 * ON, under test as of 13 Oct 2026 — the question being whether the outage was ever ours.
 *
 * It was switched off earlier today because every TramTracker fetch from this machine hung: both hosts
 * resolve (every *.tramtracker.com.au name is the single IP 203.176.103.165) and then accept no TCP
 * connection at all, 20s to a silent timeout, while yarratrams.com.au on a different IP answered in
 * 21ms and PTV in 133ms.
 *
 * WHAT SAYS IT IS NOT THE SERVICE: TransportVic2's live board was serving TramTracker predictions at
 * the same moment — its code destructures `{ responseObject }` with no fallback, so a failed call would
 * break the page rather than degrade it, and the page rendered a full set of departures. The service is
 * up. A documented restriction on non-Australian IPs (from 26 Feb 2024) and the fact that one
 * geolocation database places this ISP's range in Bangladesh — while ipinfo and Cloudflare both read it
 * correctly as Melbourne — make an IP-level filter the likely reading. A blackholed handshake is what a
 * filter looks like; a dead service sends a prompt RST.
 *
 * CONFIRMED 13 Oct 2026: boards come back over an Australian mobile hotspot, from the same machine,
 * minutes after the fixed-line connection was still being dropped. So it is the source address, and
 * the service was never the problem. Note which egresses fail: a VPN'd fixed line is blackholed, and a
 * datacentre host is actively refused on 443 (ECONNREFUSED) rather than dropped — while a consumer
 * carrier range is served. That reads as range-based filtering of non-carrier addresses, which means
 * DEPLOYING THIS ANYWHERE WITH A HOSTING IP WILL HIT THE SAME WALL. Sanctioned access is being pursued
 * (DTP's PT Data Program for the feeds, the tramTRACKER app team for an application id).
 *
 * TRAMTRACKER_TIMEOUT_MS below bounds the damage at ~10s a board when it is blocked, instead of the
 * 23-26s that made a clicked stop spin forever — slow, but it settles.
 */
export const TRAMTRACKER_ENABLED = true;

/**
 * How long any single TramTracker fetch may take before it is abandoned.
 *
 * THE MISSING GUARD. There was none, so an unreachable host cost the OS connect timeout (~20s),
 * several times over: orAshx tries ws3 and then the ashx twin, and the ashx half retried once more
 * after a pause. Measured on one stop board: 22.6s, then 25.9s on the next attempt. The departures
 * route awaits that beside a 489ms PTV call, so a cold stop took 23s to build, and every client
 * re-ask inside that window got the schedule back flagged `pending` — the spinner that never settled.
 *
 * A blocked board now costs about 2x this (ws3, then ashx; the ashx retry is skipped on a timeout
 * because a host that will not complete a handshake in 5s will not complete one a second later), so
 * ~10s worst case against the 23-26s measured. Still slow, but bounded and under the poll interval.
 *
 * 5s is generous on purpose: a healthy board answers in well under a second, and tram-detective has
 * run for years on a 1s connect / 10s total ceiling. This cannot turn a slow-but-working service into
 * a failure; it exists to tell "unreachable" from "slow" in seconds rather than half a minute.
 */
export const TRAMTRACKER_TIMEOUT_MS = 5_000;
