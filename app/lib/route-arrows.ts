import maplibregl from "maplibre-gl";
import { COLORS, MAP, STROKE } from "../constants";
import { ARROW_IMAGE_ID } from "./map-images";
import { arrowLayer } from "./map-layers";

type FilterExpr = Parameters<maplibregl.Map["setFilter"]>[1];

// One-way direction-arrow variants (PTV MSG p.175), keyed by name. The shared SDF's logical size is
// the base arrow (height = STROKE.route, width = 1.5×), so `size` (icon-size) is a plain multiplier
// of it. Both use the selected-scale multiplier (selected/route = 2), so both render at the selected
// polyline height (2 × route):
//  • inner — white arrow, on the selected route at all zooms.
//  • outer — route-coloured arrow, on any polyline from MAP.zoom.arrow in.
const ARROW_VARIANTS = {
  outer: {
    minzoom: MAP.zoom.arrow,
    maxzoom: undefined,
    size: MAP.stroke.selected / STROKE.route,
    color: [
      "get",
      "color",
    ] as maplibregl.DataDrivenPropertyValueSpecification<string>,
  },
  inner: {
    minzoom: undefined,
    maxzoom: undefined,
    size: MAP.stroke.selected / STROKE.route - 0.5,
    color:
      COLORS.white as maplibregl.DataDrivenPropertyValueSpecification<string>,
  },
} as const;

// Adds direction-arrow layers for a route source, in the polyline z-tier via `before` so they
// respect the ZIndexLayer order (below stops/labels). Line placement + the feature's travel-order
// coordinates point each arrow the way the route runs. `sortByKey` orders arrows by the same sortKey
// as the lines (higher on top) so, where routes share a corridor, the top route's arrow wins —
// matching the visible line colour instead of an arbitrary overlapping route's.
export function addRouteArrows(
  m: maplibregl.Map,
  source: string,
  before: string | undefined,
  opts: {
    filter?: FilterExpr;
    sortByKey?: boolean;
    variants: ReadonlyArray<keyof typeof ARROW_VARIANTS>;
  },
) {
  for (const name of opts.variants) {
    const v = ARROW_VARIANTS[name];
    const layout: NonNullable<maplibregl.SymbolLayerSpecification["layout"]> = {
      "symbol-placement": "line",
      "icon-image": ARROW_IMAGE_ID,
      "icon-rotation-alignment": "map",
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "icon-size": v.size,
    };
    if (opts.sortByKey) layout["symbol-sort-key"] = ["get", "sortKey"];
    const layer: maplibregl.SymbolLayerSpecification = {
      id: arrowLayer(source, name),
      type: "symbol",
      source,
      minzoom: v.minzoom,
      layout,
      paint: { "icon-color": v.color },
    };
    if (v.maxzoom !== undefined) layer.maxzoom = v.maxzoom;
    if (opts.filter) layer.filter = opts.filter;
    m.addLayer(layer, before);
  }
}
