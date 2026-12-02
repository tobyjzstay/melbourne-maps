import maplibregl from "maplibre-gl";
import { COLORS, MAP, STROKE } from "../constants";
import { ARROW_IMAGE_ID } from "./map-images";
import { arrowLayer } from "./map-layers";

type FilterExpr = Parameters<maplibregl.Map["setFilter"]>[1];

// One-way direction-arrow variants (PTV MSG p.175). The SDF's logical size is the base arrow (height
// = STROKE.route, width 1.5×), so `size` is a plain multiplier; both render at the selected polyline
// height (2 × route):
//  • inner: white, on the selected route at all zooms.
//  • outer: route-coloured, on any polyline from MAP.zoom.arrow in.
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

// Direction-arrow layers for a route source, in the polyline z-tier via `before` (below
// stops/labels). `sortByKey` orders arrows by the lines' sortKey, so on a shared corridor the top
// route's arrow wins, matching the visible line colour.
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
