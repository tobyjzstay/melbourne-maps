import { NIGHT_ROUTE_IDS } from "@/app/lib/night-routes";
import { RouteType } from "@/types/gtfs";
import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS } from "../constants";
import { arrowLayer, LAYERS, SOURCES } from "../lib/map-layers";
import { DOUBLE_LINE_ROUTE_IDS } from "../lib/map-setup";
import { MODE_COLORS } from "../lib/modes";

type FilterExpr = Parameters<maplibregl.Map["setFilter"]>[1];

// Syncs the route-line family (base line, direction arrows, double-line centre stripe, non-main-tram hatch
// and its caps) to the hidden routes, the Night Network filter, the service-network colour override and the
// arrow toggle.
export function useLayerVisibility({
  map,
  hiddenIds,
  networkModes,
  nightMode,
  showArrows,
  selectedRoute,
}: {
  hiddenIds: Set<string>;
  map: maplibregl.Map | null;
  networkModes: Set<string>;
  nightMode: boolean;
  selectedRoute: boolean;
  showArrows: boolean;
}) {
  // On a selection the whole base route-line family hides; the selected-route highlight layers, on their
  // own source, still draw the selected shape. The per-route (outer) arrows hide with it, while the
  // selected line's (inner) arrow stays.
  React.useEffect(() => {
    if (!map) return;
    const base = selectedRoute ? "none" : "visible";
    for (const id of [
      LAYERS.routes.line,
      LAYERS.routes.double,
      LAYERS.routes.doubleCover,
      // Listed explicitly: the tram redraw was added later and inherits nothing, so a selection left every
      // tram line on the map beside the one shape it was meant to isolate.
      LAYERS.routes.tram,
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

  // Networked modes ("service network" view) recolour within this same layer rather than a separate
  // overlay, so line-sort-key keeps every route line in one mode z-order.
  React.useEffect(() => {
    if (!map || !map.getLayer(LAYERS.routes.line)) return;
    // A hidden mode is all its routes hidden, so hiddenIds is the only visibility input.
    const notHidden = [
      "!",
      ["in", ["get", "route_id"], ["literal", [...hiddenIds]]],
    ];
    const nightOnly = nightMode
      ? [["in", ["get", "route_id"], ["literal", [...NIGHT_ROUTE_IDS]]]]
      : [];
    // main_line: each route's is_main geometry plus, for metro trains, its canonical line shapes (full
    // branch + City Loop, see buildMainShapes). Only these are downloaded by default.
    const filter = [
      "all",
      ["==", ["get", "main_line"], true],
      notHidden,
      ...nightOnly,
    ] as unknown as FilterExpr;
    map.setFilter(LAYERS.routes.line, filter);
    // The trams redrawn above the double-line cover (see map-setup), so the mode stacking survives a layer
    // that would otherwise paint rail over them.
    if (map.getLayer(LAYERS.routes.tram))
      map.setFilter(LAYERS.routes.tram, [
        "all",
        ["==", ["get", "route_type"], RouteType.Tram],
        ...(filter as unknown as unknown[]).slice(1),
      ] as unknown as FilterExpr);
    // The layer's minzoom gates when it appears.
    if (map.getLayer(arrowLayer(SOURCES.routes, "outer")))
      map.setFilter(arrowLayer(SOURCES.routes, "outer"), filter);
    // The double-line white centre, over the double-line routes (Stony Point, Racecourse) only, and not
    // while their mode is drawn as a service network: the network view flattens a mode to one colour on
    // purpose, and the white centre is a service-type distinction it has dropped.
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
    // double-line route's own track. Rail only, since the double-line routes are metro rail. Must match
    // routes-line's main_line filter: a canonical trunk that isn't the is_main winner (Craigieburn north of
    // Southern Cross) still has to cover the white.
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
    // The combined labels drop hidden/night routes at build time, so the routes-code layer needs no filter.

    const networked = networkedFeeds;
    // Keyed by feed, but rail-replacement buses ride in the metro-train feed without being part of that
    // network, so they fall through to their own colour.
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
    // Night colour, else the service-network colour, else each route's own.
    const colorExpr = (nightMode
      ? COLORS.night
      : networked.length > 0
        ? networkMatch
        : ["get", "color"]) as unknown as maplibregl.ExpressionSpecification;
    map.setPaintProperty(LAYERS.routes.line, "line-color", colorExpr);
    // The tram redraw is the visible tram line, so it takes the same colour.
    if (map.getLayer(LAYERS.routes.tram))
      map.setPaintProperty(LAYERS.routes.tram, "line-color", colorExpr);
    if (map.getLayer(LAYERS.routes.doubleCover))
      map.setPaintProperty(LAYERS.routes.doubleCover, "line-color", colorExpr);
    if (map.getLayer(arrowLayer(SOURCES.routes, "outer")))
      map.setPaintProperty(
        arrowLayer(SOURCES.routes, "outer"),
        "icon-color",
        colorExpr,
      );
  }, [map, hiddenIds, networkModes, nightMode]);
}
