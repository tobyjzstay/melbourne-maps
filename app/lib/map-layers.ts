export const SOURCES = {
  debug: "debug",
  navigation: "navigation",
  rail: "rail",
  railStations: "rail-stations",
  routes: "routes",
  routeLabels: "route-labels",
  runStops: "run-stops",
  selectedRoute: "selected-route",
  stops: "stops",
  stopTicks: "stop-ticks",
  tram: "tram",
} as const;

export const LAYERS = {
  debug: {
    circle: "debug-circle",
    label: "debug-label",
  },
  navigation: {
    line: "navigation-line",
  },
  rail: {
    line: "rail-line",
    service: "rail-service",
  },
  railStations: {
    fill: "rail-stations-fill",
    outline: "rail-stations-outline",
    label: "rail-stations-label",
    selectedFill: "rail-stations-selected-fill",
    selectedOutline: "rail-stations-selected-outline",
    selectedLabel: "rail-stations-selected-label",
  },
  routes: {
    line: "routes-line",
    double: "routes-double",
    // Redraws the non-double rail lines OVER the double-line white centre, so that white shows only
    // where a double-line route (Racecourse/Stony Point) runs alone — not bleeding onto a route it
    // shares a (merged) corridor with. See map-setup.ts / useLayerVisibility.ts.
    doubleCover: "routes-double-cover",
    hatch: "routes-hatch",
  },
  routeLabels: {
    code: "route-labels-code",
  },
  runStops: {
    circle: "run-stops-circle",
    label: "run-stops-label",
  },
  selectedRoute: {
    line: "selected-route-line",
    hatch: "selected-route-hatch",
    double: "selected-route-double",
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
    // layer sits under the lines). See app/stops.tsx.
    terminusSelected: "stop-ticks-terminus-selected",
  },
  tram: {
    line: "tram-line",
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
