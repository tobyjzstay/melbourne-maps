import { NIGHT_ROUTE_IDS } from "@/app/lib/night-routes";
import { RouteType } from "@/types/gtfs";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS } from "../constants";
import { arrowLayer, hatchEdgeLayer, LAYERS, SOURCES } from "../lib/map-layers";
import { DOUBLE_LINE_ROUTE_IDS } from "../lib/map-setup";
import { MODE_COLORS } from "../lib/modes";

type FilterExpr = Parameters<maplibregl.Map["setFilter"]>[1];

// Syncs the route-line family of layers — the base line, the direction arrows, the double-line centre
// stripe, and the non-main-tram hatch + its edge caps — to the current display state: which routes are
// hidden, the Night Network filter, the service-network single-colour override, and the arrow toggle.
export function useLayerVisibility({
  map,
  hiddenIds,
  networkModes,
  nightMode,
  mainShapeIds,
  showArrows,
  selectedRoute,
}: {
  hiddenIds: Set<string>;
  mainShapeIds: Set<string>;
  map: maplibregl.Map | null;
  networkModes: Set<string>;
  nightMode: boolean;
  // A route/vehicle/trip is selected → collapse the map to just that route's shape.
  selectedRoute: boolean;
  showArrows: boolean;
}) {
  // Route-line isolation + direction-arrow toggle. On a selection the whole base route-line family hides
  // (like the vehicle markers isolating to the selected variant); the selected-route highlight layers,
  // which live on their own source, still draw the selected shape in its colour. Arrows follow the panel
  // toggle — and the per-route (outer) arrows also hide under isolation, while the selected-route (inner)
  // arrow on the highlighted line stays.
  React.useEffect(() => {
    if (!map) return;
    const base = selectedRoute ? "none" : "visible";
    for (const id of [
      LAYERS.routes.line,
      LAYERS.routes.double,
      LAYERS.routes.doubleCover,
      // The tram redraw is part of the base family and has to hide with it. It is listed explicitly
      // because it was added later (for the mode stacking) and inheriting nothing, a selection left every
      // tram line on the map beside the one shape it was meant to isolate.
      LAYERS.routes.tram,
      LAYERS.routes.hatch,
      hatchEdgeLayer(LAYERS.routes.line, "a"),
      hatchEdgeLayer(LAYERS.routes.line, "b"),
    ]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", base);
    }
    const outer = arrowLayer(SOURCES.routes, "outer");
    if (map.getLayer(outer))
      map.setLayoutProperty(
        outer,
        "visibility",
        showArrows && !selectedRoute ? "visible" : "none",
      );
    const inner = arrowLayer(SOURCES.selectedRoute, "inner");
    if (map.getLayer(inner))
      map.setLayoutProperty(
        inner,
        "visibility",
        showArrows ? "visible" : "none",
      );
  }, [map, showArrows, selectedRoute]);

  // Update the routes-line filter + colour whenever visibility/network state
  // changes. Networked modes ("service network" view) render in their single mode
  // colour within this same layer — not a separate overlay — so line-sort-key
  // keeps every route line (networked or not) in one consistent mode z-order.
  React.useEffect(() => {
    if (!map || !map.getLayer(LAYERS.routes.line)) return;
    // Visibility is driven solely by hiddenIds now (a hidden mode = all its routes
    // hidden), so there's no separate per-mode enabled flag to AND in here.
    const notHidden = [
      "!",
      ["in", ["get", "route_id"], ["literal", [...hiddenIds]]],
    ];
    // Night Network view: keep only routes that run all-night services.
    const nightOnly = nightMode
      ? [["in", ["get", "route_id"], ["literal", [...NIGHT_ROUTE_IDS]]]]
      : [];
    const isTram = ["==", ["get", "route_type"], RouteType.Tram];
    // "Not the main route" uses the same set as the a/d icon suffix (mainShapeIds, busiest pattern
    // per direction) — NOT the ingest kind, which can tag a promoted tail "main" even when it shows
    // an "a" suffix. A non-main tram is any tram shape not in that set — an "alternative service".
    //
    // Archived lines are excluded outright. The hatch says "this is the alternative service on a route
    // you can catch today", and a withdrawn variant makes no such offer — it is history, and history is
    // drawn the way the map draws everything else. They only started matching this filter when archived
    // shapes stopped claiming to be their route's main; the greyed name in the filter list is where
    // "archived" is said, not the stroke.
    const nonMainTram = [
      "all",
      isTram,
      ["!", ["in", ["get", "shape_id"], ["literal", [...mainShapeIds]]]],
      ["!=", ["get", "archived"], true],
    ];
    // routes-line draws the "main line" shapes (property main_line): each route's is_main geometry plus,
    // for metro trains, its canonical line shapes (full branch + City Loop, computed by the maximal-pattern
    // rule in getMainShapesData). Only these are downloaded by default, so the source holds nothing else.
    const filter = [
      "all",
      ["==", ["get", "main_line"], true],
      notHidden,
      ...nightOnly,
    ] as unknown as FilterExpr;
    map.setFilter(LAYERS.routes.line, filter);
    // The trams redrawn above the double-line cover (see map-setup): same routes as routes-line, narrowed
    // to trams, so the mode stacking survives a layer that would otherwise paint rail over them.
    if (map.getLayer(LAYERS.routes.tram))
      map.setFilter(LAYERS.routes.tram, [
        "all",
        ["==", ["get", "route_type"], RouteType.Tram],
        ...(filter as unknown as unknown[]).slice(1),
      ] as unknown as FilterExpr);
    // Direction arrows: same routes as routes-line (the layer's minzoom gates when it appears).
    if (map.getLayer(arrowLayer(SOURCES.routes, "outer")))
      map.setFilter(arrowLayer(SOURCES.routes, "outer"), filter);
    // The double-line white centre: same visibility, over the double-line routes (Stony Point,
    // Racecourse) only.
    //
    // ...and NOT while that mode is drawn as a service network. The network view flattens a mode to one
    // colour on purpose — it is showing where the network goes, not which service runs there — and the
    // white centre is a service-type distinction (a diesel shuttle, a special-event line) that would go
    // on being asserted after every other distinction in the mode had been dropped.
    const networkedFeeds = [...networkModes];
    if (map.getLayer(LAYERS.routes.double)) {
      map.setFilter(LAYERS.routes.double, [
        "all",
        notHidden,
        ...nightOnly,
        ["in", ["get", "route_id"], ["literal", [...DOUBLE_LINE_ROUTE_IDS]]],
        ...(networkedFeeds.length > 0
          ? [["!", ["in", ["get", "feed"], ["literal", networkedFeeds]]]]
          : []),
      ] as unknown as FilterExpr);
    }
    // The double-line cover: the ordinary rail lines redrawn over the white centre, so it shows only on a
    // double-line route's own (unshared) track. Rail only — the double-line routes are metro rail, so they
    // can only share a corridor with another rail line; excluding themselves leaves just the line(s) they'd
    // otherwise bleed onto. Must match routes-line's filter (main_line, i.e. is_main OR canonical) — a
    // trunk drawn as a canonical variant that ISN'T the is_main winner (e.g. Craigieburn north of Southern
    // Cross) still needs to cover the white, or the double-line stripe bleeds onto it.
    if (map.getLayer(LAYERS.routes.doubleCover)) {
      map.setFilter(LAYERS.routes.doubleCover, [
        "all",
        ["==", ["get", "main_line"], true],
        [
          "in",
          ["get", "route_type"],
          [
            "literal",
            [RouteType.Rail, RouteType.LongDistanceRail, RouteType.UrbanRail],
          ],
        ],
        [
          "!",
          ["in", ["get", "route_id"], ["literal", [...DOUBLE_LINE_ROUTE_IDS]]],
        ],
        notHidden,
        ...nightOnly,
      ] as unknown as FilterExpr);
    }
    // The hatch marks and the coloured edge lines that cap them: non-main tram variants, same
    // visibility.
    for (const id of [
      LAYERS.routes.hatch,
      hatchEdgeLayer(LAYERS.routes.line, "a"),
      hatchEdgeLayer(LAYERS.routes.line, "b"),
    ]) {
      if (map.getLayer(id)) {
        map.setFilter(id, [
          "all",
          nonMainTram,
          notHidden,
          ...nightOnly,
        ] as unknown as FilterExpr);
      }
    }
    // The combined labels are filtered at build time (hidden/night routes dropped from each label's
    // code set in the layout pass), so the routes-code layer needs no MapLibre filter.

    const networked = networkedFeeds;
    // The service-network single-colour override, keyed by feed — but rail-replacement buses ride in the
    // metro-train feed without being part of that network, so they fall through to their own colour.
    const networkMatch = [
      "case",
      ["==", ["get", "is_replacement"], true],
      ["get", "color"],
      [
        "match",
        ["get", "feed"],
        ...networked.flatMap((f) => [f, MODE_COLORS.get(f) ?? "#000000"]),
        ["get", "color"],
      ],
    ];
    // Night view overrides everything with the single night colour; otherwise the
    // service-network single-colour override, else each route's own colour.
    const colorExpr = (nightMode
      ? COLORS.night
      : networked.length > 0
        ? networkMatch
        : ["get", "color"]) as unknown as maplibregl.ExpressionSpecification;
    map.setPaintProperty(LAYERS.routes.line, "line-color", colorExpr);
    // The tram redraw is the visible tram line, so it takes the same colour (night / service-network /
    // its own) — otherwise a night or network view would leave the trams in their route colours.
    if (map.getLayer(LAYERS.routes.tram))
      map.setPaintProperty(LAYERS.routes.tram, "line-color", colorExpr);
    // The cover redraws the same lines, so it must track the same colour (night / service-network / own).
    if (map.getLayer(LAYERS.routes.doubleCover))
      map.setPaintProperty(LAYERS.routes.doubleCover, "line-color", colorExpr);
    // Direction arrows follow the same colour as the lines: the single mode colour in the
    // service-network view (and the night colour in Night Network), else each route's own colour.
    if (map.getLayer(arrowLayer(SOURCES.routes, "outer")))
      map.setPaintProperty(
        arrowLayer(SOURCES.routes, "outer"),
        "icon-color",
        colorExpr,
      );
  }, [map, hiddenIds, networkModes, nightMode, mainShapeIds]);
}
