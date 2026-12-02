export const SOURCES = {
  railStations: "rail-stations",
  railTrack: "rail-track",
  routes: "routes",
  routeLabels: "route-labels",
  selectedRoute: "selected-route",
  shapeFixes: "shape-fixes",
  stops: "stops",
  stopTicks: "stop-ticks",
  tramTrack: "tram-track",
  tramTrackerStops: "tramtracker-stops",
  tramTrackerStopLinks: "tramtracker-stop-links",
  tramSweepStops: "tram-sweep-stops",
  userLocation: "user-location",
} as const;

export const LAYERS = {
  railStations: {
    fill: "rail-stations-fill",
    outline: "rail-stations-outline",
    label: "rail-stations-label",
    selectedFill: "rail-stations-selected-fill",
    selectedOutline: "rail-stations-selected-outline",
    selectedLabel: "rail-stations-selected-label",
  },
  railTrack: {
    line: "rail-track-line",
  },
  routes: {
    line: "routes-line",
    double: "routes-double",
    // Redraws the non-double rail lines over the double-line white centre, so it shows only where a
    // double-line route (Racecourse/Stony Point) runs alone, not on a merged corridor it shares. See
    // map-setup.ts / useLayerVisibility.ts.
    doubleCover: "routes-double-cover",
    // Tram lines redrawn above doubleCover, which paints every rail line over the whole route layer: a
    // layer beats line-sort-key, so trams-over-rail (routeStackOrder) was lost wherever a tram crossed a
    // railway.
    tram: "routes-line-tram",
  },
  routeLabels: {
    code: "route-labels-code",
  },
  selectedRoute: {
    line: "selected-route-line",
    hatch: "selected-route-hatch",
    double: "selected-route-double",
  },
  // Debug only: the hand-written corrections in app/lib/shape-fixes.ts, as a diff. See
  // app/map/shape-fixes.tsx.
  shapeFixes: {
    // What the map draws today.
    added: "shape-fixes-added",
    // Nothing on the map runs here any more.
    deleted: "shape-fixes-deleted",
  },
  stops: {
    circle: "stops-circle",
    label: "stops-label",
    platform: "stops-platform",
    selectedCircle: "stops-selected-circle",
    selectedLabel: "stops-selected-label",
    selectedPlatform: "stops-selected-platform",
  },
  stopTicks: {
    symbol: "stop-ticks-symbol",
    // The selected route's terminus caps, above the selection highlight (the base `symbol` layer sits under
    // the lines). See app/map/stops.tsx.
    terminusSelected: "stop-ticks-terminus-selected",
  },
  tramTrack: {
    line: "tram-track-line",
  },
  // Debug only: concentric rings for each swept stop's sweep groups. One layer per group because groups
  // overlap, and the overlap is the interesting part (a stop can be an origin and a crossover).
  tramSweepStops: {
    cityCircle: "tram-sweep-stops-city-circle",
    crossover: "tram-sweep-stops-crossover",
    depot: "tram-sweep-stops-depot",
    origin: "tram-sweep-stops-origin",
    targeted: "tram-sweep-stops-targeted",
    terminus: "tram-sweep-stops-terminus",
  },
  // Debug only: TramTracker's stop directory at its own coordinates, showing the offset from the matched
  // GTFS stop. See app/map/tt-stops.tsx.
  tramTrackerStops: {
    circle: "tramtracker-stops-circle",
    // TramTracker's own name beside its circle, against the GTFS names debug mode shows on GTFS stops.
    label: "tramtracker-stops-label",
    // The tie from a TramTracker coordinate to the GTFS stop it bridges to.
    link: "tramtracker-stops-link",
  },
  userLocation: {
    // Halo then dot, so the dot sits on top; both above every other canvas layer.
    halo: "user-location-halo",
    dot: "user-location-dot",
  },
} as const;

export const BASE_LAYERS = {
  buildings: "3d-buildings",
} as const;

// Per route source (see addRouteArrows); one formula for creation and reference so the ids can't drift.
export const arrowLayer = (source: string, name: "inner" | "outer"): string =>
  `${source}-arrow-${name}`;

// Per side (a/b) from a base line layer, for the double-line hatch edges.
export const hatchEdgeLayer = (base: string, side: "a" | "b"): string =>
  `${base}-hatch-edge-${side}`;
