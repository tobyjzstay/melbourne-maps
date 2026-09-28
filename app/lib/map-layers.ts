export const SOURCES = {
  debug: "debug",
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
  tramTrackerSelectedStop: "tramtracker-selected-stop",
  tramSweepStops: "tram-sweep-stops",
  userLocation: "user-location",
} as const;

export const LAYERS = {
  debug: {
    circle: "debug-circle",
    label: "debug-label",
  },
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
    // Redraws the non-double rail lines OVER the double-line white centre, so that white shows only
    // where a double-line route (Racecourse/Stony Point) runs alone — not bleeding onto a route it
    // shares a (merged) corridor with. See map-setup.ts / useLayerVisibility.ts.
    doubleCover: "routes-double-cover",
    hatch: "routes-hatch",
    // Tram lines redrawn ABOVE doubleCover. That cover paints every rail line over the whole route
    // layer, and a MapLibre layer beats line-sort-key — so without this the mode stacking (trams over
    // rail, see routeStackOrder) was lost wherever a tram crossed a railway.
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
  // Debug only: the hand-written geometry corrections in app/lib/shape-fixes.ts, as a DIFF of what each
  // one takes out and puts back. See app/map/shape-fixes.tsx.
  shapeFixes: {
    // Track the correction adds, which is what the map draws today.
    added: "shape-fixes-added",
    // Track the correction removes — nothing on the map runs here any more.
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
    // Terminus caps of the selected route, drawn ABOVE the selection highlight (the base `symbol`
    // layer sits under the lines). See app/map/stops.tsx.
    terminusSelected: "stop-ticks-terminus-selected",
  },
  tramTrack: {
    line: "tram-track-line",
  },
  // Debug only: the TramTracker stop directory at TramTracker's own coordinates, so its offset from the
  // GTFS stop it was matched to is visible. See app/map/tt-stops.tsx.
  // Which sweep group each swept stop belongs to, as concentric rings around it — debug only. One layer
  // per group rather than one coloured layer, because the groups OVERLAP and the overlap is the
  // interesting part (a stop can be an origin and a crossover at once).
  tramSweepStops: {
    cityCircle: "tram-sweep-stops-city-circle",
    crossover: "tram-sweep-stops-crossover",
    depot: "tram-sweep-stops-depot",
    origin: "tram-sweep-stops-origin",
    targeted: "tram-sweep-stops-targeted",
    terminus: "tram-sweep-stops-terminus",
  },
  tramTrackerStops: {
    circle: "tramtracker-stops-circle",
    // TramTracker's OWN name for the stop, beside its own circle — the other half of the comparison
    // the overlay exists to make (the GTFS stops carry their GTFS names while debug mode is on).
    label: "tramtracker-stops-label",
    // The tie from a TramTracker coordinate to the GTFS stop it bridges to — the offset, drawn.
    link: "tramtracker-stops-link",
    // The ONE selected TramTracker-only stop, drawn in every mode (the rest of this group is debug-only)
    // so selecting one from search puts something on the map to look at.
    selectedCircle: "tramtracker-stops-selected-circle",
    selectedLabel: "tramtracker-stops-selected-label",
  },
  userLocation: {
    // The accuracy halo, and the dot at the middle of it. Added in that order (halo first) so the dot
    // sits on top of its own halo; both go above every other canvas layer.
    halo: "user-location-halo",
    dot: "user-location-dot",
  },
} as const;

export const BASE_LAYERS = {
  buildings: "3d-buildings",
} as const;

// Direction-arrow layers are created per route source (see addRouteArrows): "<source>-arrow-<inner|outer>".
// Same formula at both the creation and reference sites so the ids can't drift.
export const arrowLayer = (source: string, name: "inner" | "outer"): string =>
  `${source}-arrow-${name}`;

// Hatch-edge layers are created per side (a/b) from a base line layer (the double-line "hatch" edges):
// "<base>-hatch-edge-<a|b>".
export const hatchEdgeLayer = (base: string, side: "a" | "b"): string =>
  `${base}-hatch-edge-${side}`;
