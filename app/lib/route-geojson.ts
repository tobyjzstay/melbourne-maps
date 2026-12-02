import type { Route } from "@/types/route";
import { latAt, lonAt, pointCount, type ShapePath, ShapeKind } from "@/types/shape";
import { Feed } from "@/types/feed";
import { groupKey, isReplacementBus } from "../filters/groups";
import type { ShapeRender } from "@/types/shape";
import { MODES } from "./modes";
import { getRouteColors } from "./routes";
import { routeZOrder } from "./z-index";

// The synthetic not-yet-operational lines (SRL/MAR; see app/api/future-rail.ts). They ride the metro
// route_type, so "future" keys off their feed.
const FUTURE_FEEDS = new Set<string>([Feed.SRL, Feed.MAR]);

// Mode (feed) → stacking rank (its index in MODES), matching the marker/stop order. MODES rather than
// routeZOrder alone lets the SRL routes (absent from the RouteId enum) slot into their mode position instead
// of the bottom.
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));
const MODE_RANK_SCALE = 100000; // > any within-mode routeZOrder, so mode dominates

// Mode first, then route within the mode. Shared by the route lines (negated) and the corridor code labels,
// so both stack identically.
export function routeStackOrder(feed: string, routeId: string): number {
  return (
    (MODE_RANK.get(feed) ?? MODES.length) * MODE_RANK_SCALE +
    routeZOrder(routeId)
  );
}

// [lon, lat] per shape geometry: the one place the lat-first ShapePath is swapped for GeoJSON, cached by
// reference so rebuilding the source on each selection doesn't re-allocate.
const lineCoordsCache = new WeakMap<ShapePath, [number, number][]>();
export function lineCoords(path: ShapePath): [number, number][] {
  let c = lineCoordsCache.get(path);
  if (!c) {
    c = Array.from({ length: pointCount(path) }, (_, i): [number, number] => [
      lonAt(path, i),
      latAt(path, i),
    ]);
    lineCoordsCache.set(path, c);
  }
  return c;
}

// One line feature per unique (route group, geometry), deduplicated by the shared array reference of the
// compact dedup format.
export function buildRoutesGeoJSON(
  routeMap: Map<string, Route>,
  shapesMap: Map<string, ShapePath>,
  shapeMetaMap: Map<string, ShapeRender>,
): { features: object[]; type: "FeatureCollection" } {
  // Victorian GTFS splits a route across several route_ids with the same geometry ("1 Moe - Traralgon" under
  // 3), which would draw stacked 3×. groupKey (feed + short + long name) collapses those without merging
  // different routes. Shapes sharing a geom_idx are the same array instance (decodeCompactShapes), so Set
  // identity = geometry identity.
  const seenGeom = new Map<string, Set<ShapePath>>(); // groupKey → geometries drawn

  const features: object[] = [];
  for (const [shapeId, shapes] of shapesMap) {
    const meta = shapeMetaMap.get(shapeId);
    if (!meta) continue;
    const route = routeMap.get(meta.routeId);
    if (!route) continue;

    const gk = groupKey(route, routeMap);
    let seen = seenGeom.get(gk);
    if (!seen) seenGeom.set(gk, (seen = new Set()));
    if (seen.has(shapes)) continue;
    seen.add(shapes);

    const { color } = getRouteColors(route);
    const isMain = meta.kind === ShapeKind.Default;
    const feed = route.feed ?? String(route.type);
    // Express/limited, for the "all-stops shapes" debug view.
    const skips = meta.skips === true;
    // Part of the default rendering (is_main or metro canonical line): the routes-line default filter.
    const mainLine = meta.mainLine === true;

    const coords = lineCoords(shapes);

    if (coords.length < 2) continue;

    const sortKey = -routeStackOrder(feed, meta.routeId);
    const props = {
      shape_id: shapeId,
      route_id: meta.routeId,
      route_type: route.type,
      feed,
      color,
      is_main: isMain,
      skips,
      main_line: mainLine,
      // Future lines are single alignments drawn once per direction (overlapping), so a per-line arrow would
      // point both ways; direction shows on selection.
      is_future: FUTURE_FEEDS.has(feed),
      // Rail-replacement buses share the metro-train feed, so the service-network colour override must not
      // paint them as trains.
      is_replacement: isReplacementBus(route),
    };

    features.push({
      // Lets the source update by diff: toggling the archive adds and removes only its own features (see
      // maps.tsx). Unique, as dedup keeps one feature per (route group, geometry), each from a different
      // shape.
      id: shapeId,
      type: "Feature",
      // MapLibre draws higher line-sort-key on top, so negate.
      properties: { ...props, sortKey },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  return { type: "FeatureCollection", features };
}

// One corridor-detection input per rendered main line (deduped by route + geometry). Colour-independent, so
// the corridor pass can be cached across recolours.
export function collectCorridorInput(
  routeMap: Map<string, Route>,
  shapesMap: Map<string, ShapePath>,
  shapeMetaMap: Map<string, ShapeRender>,
): { coords: [number, number][]; routeId: string }[] {
  const seen = new Map<string, Set<ShapePath>>();
  const out: { coords: [number, number][]; routeId: string }[] = [];
  for (const [shapeId, shapes] of shapesMap) {
    const meta = shapeMetaMap.get(shapeId);
    // The same `mainLine` predicate routes-line filters on, not the stricter `kind === "main"`: a label must
    // be built from what is on screen. Through Richmond the only Pakenham (and Alamein) shape drawn is
    // 2-PKM-vpt-63.2.H, is_main=false.
    if (!meta || meta.mainLine !== true) continue;
    if (!routeMap.has(meta.routeId)) continue;
    let s = seen.get(meta.routeId);
    if (!s) seen.set(meta.routeId, (s = new Set()));
    if (s.has(shapes)) continue;
    s.add(shapes);
    const coords = lineCoords(shapes);
    if (coords.length < 2) continue;
    out.push({ routeId: meta.routeId, coords });
  }
  return out;
}
