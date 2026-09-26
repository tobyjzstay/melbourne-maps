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

// Routes drawn as a PTV "double line" (Master Style Guide 4.0, Mapping p.166) — a coloured line with a
// white centre stripe, marking a different service type within a mode: the diesel Stony Point shuttle
// and the special-event Flemington Racecourse line.
export const DOUBLE_LINE_ROUTE_IDS = new Set<string>([
  "aus:vic:vic-02-STY:",
  "aus:vic:vic-02-RCE:",
]);

// Installs every app-created source, layer, and canvas image onto the map — called once, on the map's
// "load" event. Ordering within each z-tier is handled by insertMapLayerBefore (see layer-order).
export function setupMapLayers(m: maplibregl.Map) {
  // The only base-style bit that can't be baked into static JSON: the PTV "Swamp" dot fill is a
  // canvas-generated image. The baked style paints wetlands flat open-land green, so layering the
  // dot pattern here reaches the same end state without any Liberty pattern flashing first.
  if (!m.hasImage(SWAMP_IMAGE_ID))
    m.addImage(SWAMP_IMAGE_ID, makeSwampPattern(), { pixelRatio: 2 });
  if (m.getLayer("landcover_wetland")) {
    m.setPaintProperty("landcover_wetland", "fill-pattern", SWAMP_IMAGE_ID);
    m.setPaintProperty("landcover_wetland", "fill-opacity", 1);
  }

  // 3D buildings — inserted before the first symbol layer so place/road
  // labels from the base style remain above the extrusions.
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

  // Hatch tile for alternative-service (non-main tram) lines — see routes-line-hatch below.
  if (!m.hasImage("route-hatch")) m.addImage("route-hatch", buildHatchImage());
  // Routes source — data is populated once GTFS loads.
  m.addSource(SOURCES.routes, {
    type: "geojson",
    data: EMPTY_GEOJSON,
  });
  // Main route lines; visibility is controlled via setFilter.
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
  // Double-line white centre (PTV MSG p.166): a white centre line of 1/3 x over the coloured
  // line — coloured/white/coloured thirds. Marks a different service type within a mode (Stony
  // Point, Flemington Racecourse). Filter set in the effect.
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
  // The white centre above draws over the WHOLE double-line route's geometry — including any trunk it
  // shares (merged onto the same nodes) with an ordinary line, where that line is what's actually shown.
  // That made a shared line (e.g. Craigieburn under the Racecourse line) look like it had a white centre.
  // Redraw the non-double rail lines on top of the white so it survives only where the double-line route
  // runs alone (its own branch). Same coloured line as routes-line; filter/colour synced in the effect.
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
  // ...and the trams back on top of that cover.
  //
  // Route lines stack by MODE — trams over metro over regional, and so on down MODES (see
  // routeStackOrder) — which routes-line gets from line-sort-key. But a sort key only orders features
  // WITHIN a layer, and the cover above is a layer: it redraws every main rail line over the whole of
  // routes-line, so a tram crossing a railway disappeared under it. Glenhuntly, where route 67 crosses
  // the Frankston line on the level, is the plain case.
  //
  // So the trams are drawn again here, above the cover. All of them, main and alternative alike: the
  // hatch marks for the alternative ones go over this in turn (below), and their own coloured line is
  // whichever of the two layers is on top. Filter/colour synced in the effect, like the rest.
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
  // Hatched alternative services (PTV MSG p.168): tram routes that aren't the main route are
  // drawn as a solid coloured line (routes-line, whose filter is widened to include them) with
  // angled white hatch marks spanning the full width — the "route-hatch" line-pattern overlaid
  // on top. The pattern's transparent gaps let the coloured base show through, and its height
  // scales to the line width. Added after the tram redraw above, so the marks land on the tram line
  // that is now the visible one. Filter set in the effect.
  m.addLayer(
    {
      id: LAYERS.routes.hatch,
      type: "line",
      source: SOURCES.routes,
      layout: { "line-join": "round", "line-cap": "butt" },
      paint: {
        "line-width": STROKE.route,
        "line-pattern": "route-hatch",
      },
      filter: [
        "all",
        ["==", ["get", "is_main"], false],
        ["==", ["get", "route_type"], RouteType.Tram],
      ],
    },
    insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
  );
  // Coloured edge lines for the hatched non-main tram lines (PTV MSG p.168): the hatch is laid
  // down full-width first, then two route-coloured lines — each 1/3 x, offset into the top and
  // bottom thirds — are drawn over it. That leaves the hatch showing only in the centre third
  // and caps the full-width marks with solid colour, so no ragged ends. Filters set in the
  // effect. Two layers because line-offset is single-sided.
  for (const side of [-1, 1] as const) {
    m.addLayer(
      {
        id: hatchEdgeLayer(LAYERS.routes.line, side < 0 ? "a" : "b"),
        type: "line",
        source: SOURCES.routes,
        layout: { "line-join": "round", "line-cap": "square" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": MAP.stroke.double.colourLine,
          "line-offset": side * MAP.stroke.double.colourLine,
        },
        filter: [
          "all",
          ["==", ["get", "is_main"], false],
          ["==", ["get", "route_type"], RouteType.Tram],
        ],
      },
      insertMapLayerBefore(m, ZIndexLayer.POLYLINE_SELECTED),
    );
  }
  // One-way route line (PTV MSG p.175): the route-coloured direction arrow along every route
  // line, from MAP.zoom.arrow. (The white inner arrow is selected-route only.) Inserted at the
  // BOTTOM of the POLYLINE tier so it renders UNDER the route lines — the arrow only shows where
  // it's wider than the line (poking out beneath it), and never covers another route's line on a
  // shared corridor. Visibility filter mirrors routes-line, set in the filter effect. sortByKey
  // keeps the arrow stacking consistent with the lines.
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
      // Main lines only, excluding future rail (single alignments — their both-way overlap would
      // draw opposing arrows; direction shows via the white selected-route arrow instead).
      filter: [
        "all",
        ["==", ["get", "is_main"], true],
        ["!=", ["get", "is_future"], true],
      ],
      sortByKey: true,
    },
  );
  // Selected route highlight, drawn above regular lines. It has its own source
  // (not "routes") so it can draw *any* selected shape — including the variant
  // shapes vehicles run on, which have no shape metadata and so never become
  // features in the routes source. Populated on selection.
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
  // Hatch overlay for a selected non-main tram variant (an alternative service). Same
  // "route-hatch" line-pattern as routes-line-hatch, but at the selected line-width
  // (`selected` = 2x) — the pattern's height scales with it, so the marks match p.168 at 2x.
  // Drawn above selected-route; only the feature carrying `hatched: true` shows it.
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
  // Coloured edge lines over a selected hatched (non-main tram) line — the p.168 treatment on
  // top of the hatch, matching the base map: two route-coloured lines, each 1/3 of the selected
  // width, offset into the top and bottom thirds, capping the hatch to the centre third.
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
  // White centre stripe over a selected double-line service (p.166): Stony Point / Flemington
  // Racecourse. Same treatment as routes-line-double, but at the selected line-width — a white centre
  // of 1/3 the width over the coloured highlight. Only the feature carrying `double: true` shows it.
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
  // Direction arrows for the selected route — the white inner arrow only, drawn ON TOP of the
  // highlight line (above the selected tier, below stops) so it stays visible inside the line.
  // (No outer here — the coloured arrow belongs to unselected routes; adding it would sit on top
  // of and hide the white one, which is what made the white arrows flicker away.) The
  // selected-route feature's coordinates are in shape (travel) order, so it points the right way.
  addRouteArrows(
    m,
    SOURCES.selectedRoute,
    insertMapLayerBefore(m, ZIndexLayer.STOP),
    {
      variants: ["inner"],
    },
  );

  // Combined route-code labels along shared corridors: one label per corridor listing every
  // route's code (the icon text, sans badge), each code in its own route colour. Built into
  // the route-labels source; visibility mirrors routes-line via setFilter on the owner.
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
      // Point placement: the label features are pre-merged, pre-positioned points computed in
      // screen space (see the layout effect), not lines. Viewport-aligned + upright so combined
      // labels read horizontally. allow-overlap off is a safety net for any residual overlap.
      layout: {
        "icon-image": ["get", "icon"],
        // Rotate each (pre-merged) label to its corridor's local bearing so it reads along the
        // line; alignment "map" keeps it fixed to the track as the map moves.
        "icon-rotate": ["get", "rotate"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": false,
        "icon-padding": 2,
      },
    },
    insertMapLayerBefore(m, ZIndexLayer.STOP),
  );

  // Debug overlay: a numbered dot at every vertex of the selected shape. Empty
  // unless the debug toggle is on and a shape is selected. Added last so it sits
  // on top. Labels declutter (text-allow-overlap false) — zoom in to see more.
  m.addSource(SOURCES.debug, {
    type: "geojson",
    data: EMPTY_GEOJSON,
  });
  m.addLayer({
    id: LAYERS.debug.circle,
    type: "circle",
    source: SOURCES.debug,
    paint: {
      "circle-radius": 3,
      "circle-color": "#ff2d55",
      "circle-stroke-width": 1,
      "circle-stroke-color": "#ffffff",
    },
  });
  m.addLayer({
    id: LAYERS.debug.label,
    type: "symbol",
    source: SOURCES.debug,
    layout: {
      "text-field": ["to-string", ["get", "index"]],
      "text-font": [MAP.font],
      "text-size": 10,
      "text-offset": [0, -0.9],
      "text-allow-overlap": false,
    },
    paint: {
      "text-color": "#ff2d55",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
    },
  });
}
