import { RouteType } from "@/types/gtfs";
import maplibregl from "maplibre-gl";
import { COLORS, MAP, STROKE } from "../constants";
import { insertMapLayerBefore } from "./layer-order";
import {
  ARROW_IMAGE_ID,
  ARROW_SS,
  buildHatchImage,
  makeArrowImage,
  makeSwampPattern,
  SWAMP_IMAGE_ID,
} from "./map-images";
import { BASE_LAYERS, hatchEdgeLayer, LAYERS, SOURCES } from "./map-layers";
import { addRouteArrows } from "./route-arrows";
import { ZIndexLayer } from "./z-index";

const EMPTY_GEOJSON = { type: "FeatureCollection" as const, features: [] };

// Routes drawn as a PTV "double line" (Master Style Guide 4.0, Mapping p.166), a coloured line with a
// white centre stripe marking a different service type within a mode: the diesel Stony Point shuttle and
// the special-event Flemington Racecourse line.
export const DOUBLE_LINE_ROUTE_IDS = new Set<string>([
  "aus:vic:vic-02-STY:",
  "aus:vic:vic-02-RCE:",
]);

// Every app-created source, layer and canvas image, installed once on "load". Ordering within each z-tier
// is insertMapLayerBefore's (see layer-order).
export function setupMapLayers(m: maplibregl.Map) {
  // The PTV "Swamp" dot fill is a canvas image, so it can't be baked into the static style (which paints
  // wetlands flat open-land green until this lands).
  if (!m.hasImage(SWAMP_IMAGE_ID))
    m.addImage(SWAMP_IMAGE_ID, makeSwampPattern(), { pixelRatio: 2 });
  if (m.getLayer("landcover_wetland")) {
    m.setPaintProperty("landcover_wetland", "fill-pattern", SWAMP_IMAGE_ID);
    m.setPaintProperty("landcover_wetland", "fill-opacity", 1);
  }

  // Before the first symbol layer, so base place/road labels stay above the extrusions.
  const firstSymbolId = m
    .getStyle()
    .layers.find((l) => l.type === "symbol")?.id;
  m.addLayer(
    {
      id: BASE_LAYERS.buildings,
      source: "openmaptiles",
      "source-layer": "building",
      type: "fill-extrusion",
      minzoom: 14,
      paint: {
        "fill-extrusion-color": COLORS.map.building,
        "fill-extrusion-height": ["get", "render_height"],
        "fill-extrusion-base": ["get", "render_min_height"],
        "fill-extrusion-opacity": 0.7,
      },
    },
    firstSymbolId,
  );

  // Hatch tile for alternative-service lines; see routes-line-hatch below.
  if (!m.hasImage("route-hatch")) m.addImage("route-hatch", buildHatchImage());
  // Populated once GTFS loads.
  m.addSource(SOURCES.routes, {
    type: "geojson",
    data: EMPTY_GEOJSON,
  });
  // Main route lines; visibility via setFilter.
  m.addLayer(
    {
      id: LAYERS.routes.line,
      type: "line",
      source: SOURCES.routes,
      // "square" = flat, squared-off termini (London Underground / tram-map style).
      layout: {
        "line-join": "round",
        "line-cap": "square",
        "line-sort-key": ["get", "sortKey"],
      },
      paint: {
        "line-color": ["get", "color"],
        "line-width": STROKE.route,
      },
      filter: ["==", ["get", "is_main"], true],
    },
    insertMapLayerBefore(m, ZIndexLayer.POLYLINE),
  );
  // Double-line white centre (PTV MSG p.166): white 1/3 x over the coloured line, giving
  // coloured/white/coloured thirds. Filter set in the effect.
  m.addLayer(
    {
      id: LAYERS.routes.double,
      type: "line",
      source: SOURCES.routes,
      layout: { "line-join": "round", "line-cap": "square" },
      paint: {
        "line-color": COLORS.white,
        "line-width": MAP.stroke.double.centreLine,
      },
      filter: [
        "in",
        ["get", "route_id"],
        ["literal", [...DOUBLE_LINE_ROUTE_IDS]],
      ],
    },
    insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
  );
  // The white centre draws over the double-line route's whole geometry, including a trunk merged with an
  // ordinary line (Craigieburn under the Racecourse line looked white-centred). Redraw the non-double
  // rail lines on top, so the white survives only where the double-line route runs alone. Filter/colour
  // synced in the effect.
  m.addLayer(
    {
      id: LAYERS.routes.doubleCover,
      type: "line",
      source: SOURCES.routes,
      layout: {
        "line-join": "round",
        "line-cap": "square",
        "line-sort-key": ["get", "sortKey"],
      },
      paint: {
        "line-color": ["get", "color"],
        "line-width": STROKE.route,
      },
      filter: ["==", ["get", "route_id"], "__none__"],
    },
    insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
  );
  // ...and the trams back on top of that cover. line-sort-key (trams over metro over regional,
  // routeStackOrder) orders features only within a layer, and the cover is a layer, so a tram crossing a
  // railway vanished under it (route 67 over the Frankston line at Glenhuntly). All trams, main and
  // alternative: the alternative ones' hatch goes over this in turn. Filter/colour synced in the effect.
  m.addLayer(
    {
      id: LAYERS.routes.tram,
      type: "line",
      source: SOURCES.routes,
      layout: {
        "line-join": "round",
        "line-cap": "square",
        "line-sort-key": ["get", "sortKey"],
      },
      paint: {
        "line-color": ["get", "color"],
        "line-width": STROKE.route,
      },
      filter: ["==", ["get", "route_type"], RouteType.Tram],
    },
    insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
  );
  // One-way route line (PTV MSG p.175): the route-coloured direction arrow from MAP.zoom.arrow (the white
  // inner arrow is selected-route only). At the bottom of the POLYLINE tier, under the lines, so it shows
  // only where wider than the line and never covers another route on a shared corridor. Visibility
  // mirrors routes-line; sortByKey keeps stacking consistent.
  if (!m.hasImage(ARROW_IMAGE_ID))
    m.addImage(ARROW_IMAGE_ID, makeArrowImage(), {
      pixelRatio: ARROW_SS,
      sdf: true,
    });
  addRouteArrows(
    m,
    SOURCES.routes,
    insertMapLayerBefore(m, ZIndexLayer.POLYLINE),
    {
      variants: ["outer"],
      // Main lines only, minus future rail: single alignments, whose both-way overlap would draw opposing
      // arrows.
      filter: [
        "all",
        ["==", ["get", "is_main"], true],
        ["!=", ["get", "is_future"], true],
      ],
      sortByKey: true,
    },
  );
  // Selected route highlight, above regular lines. Its own source so it can draw any selected shape,
  // including vehicle variants that are never features in the routes source.
  m.addSource(SOURCES.selectedRoute, {
    type: "geojson",
    data: EMPTY_GEOJSON,
  });
  m.addLayer(
    {
      id: LAYERS.selectedRoute.line,
      type: "line",
      source: SOURCES.selectedRoute,
      layout: { "line-join": "round", "line-cap": "square" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": MAP.stroke.selected,
      },
    },
    insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
  );
  // Hatch for a selected alternative-service variant: the same "route-hatch" pattern at the selected
  // width (2x), whose tile height scales with it. Only features with `hatched: true`.
  m.addLayer(
    {
      id: LAYERS.selectedRoute.hatch,
      type: "line",
      source: SOURCES.selectedRoute,
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: {
        "line-width": MAP.stroke.selected,
        "line-pattern": "route-hatch",
      },
      filter: ["==", ["get", "hatched"], true],
    },
    insertMapLayerBefore(m, ZIndexLayer.STOP),
  );
  // Coloured edge lines over a selected disrupted line (p.168): two route-coloured lines, each 1/3 of the
  // selected width, offset into the outer thirds, capping the hatch to the centre third. The hatch means
  // only disruption, derived client-side from the alerts (see useSelection).
  for (const side of [-1, 1] as const) {
    m.addLayer(
      {
        id: hatchEdgeLayer(LAYERS.selectedRoute.line, side < 0 ? "a" : "b"),
        type: "line",
        source: SOURCES.selectedRoute,
        layout: { "line-join": "round", "line-cap": "square" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": MAP.stroke.selected / 3,
          "line-offset": (side * MAP.stroke.selected) / 3,
        },
        filter: ["==", ["get", "hatched"], true],
      },
      insertMapLayerBefore(m, ZIndexLayer.STOP),
    );
  }
  // White centre over a selected double-line service (p.166), as routes-line-double at the selected
  // width. Only features with `double: true`.
  m.addLayer(
    {
      id: LAYERS.selectedRoute.double,
      type: "line",
      source: SOURCES.selectedRoute,
      layout: { "line-join": "round", "line-cap": "square" },
      paint: {
        "line-color": COLORS.white,
        "line-width": MAP.stroke.selected / 3,
      },
      filter: ["==", ["get", "double"], true],
    },
    insertMapLayerBefore(m, ZIndexLayer.STOP),
  );
  // The selected route's white inner arrow, on top of the highlight (above the selected tier, below
  // stops). No outer: the coloured arrow on top hid the white one, which is what made them flicker away.
  // The feature's coordinates are in travel order.
  addRouteArrows(
    m,
    SOURCES.selectedRoute,
    insertMapLayerBefore(m, ZIndexLayer.STOP),
    {
      variants: ["inner"],
    },
  );

  // Combined route-code labels along shared corridors: one per corridor, each route's code in its own
  // colour. Visibility mirrors routes-line via setFilter on the owner.
  m.addSource(SOURCES.routeLabels, {
    type: "geojson",
    data: EMPTY_GEOJSON,
  });
  m.addLayer(
    {
      id: LAYERS.routeLabels.code,
      type: "symbol",
      source: SOURCES.routeLabels,
      minzoom: MAP.zoom.label,
      // Point placement: features are pre-merged points positioned in screen space (see the layout
      // effect). allow-overlap off is a safety net for residual overlap.
      layout: {
        "icon-image": ["get", "icon"],
        // Rotated to the corridor's local bearing; alignment "map" keeps it fixed to the track as the map
        // moves.
        "icon-rotate": ["get", "rotate"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": false,
        "icon-padding": 2,
      },
    },
    insertMapLayerBefore(m, ZIndexLayer.STOP),
  );
}
