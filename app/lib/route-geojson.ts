import type { Route } from "@/types/route";
import { latAt, lonAt, pointCount, type ShapePath, ShapeKind } from "@/types/shape";
import { Feed } from "@/types/feed";
import { groupKey, isReplacementBus } from "../filters/groups";
import type { ShapeRender } from "@/types/shape";
import { MODES } from "./modes";
import { getRouteColors } from "./routes";
import { routeZOrder } from "./z-index";

// The synthetic not-yet-operational lines (SRL/MAR) — see app/api/future-rail.ts. They ride the metro
// route_type, so the "future" flag keys off their dedicated feed (mode) instead of route_type.
const FUTURE_FEEDS = new Set<string>([Feed.SRL, Feed.MAR]);

// Mode (feed) → stacking rank (its index in MODES). Route lines stack by mode first (trams on top …
// through to interstate), matching the marker/stop order, then by route within a mode. Using MODES
// here — rather than routeZOrder alone — is what lets the synthetic SRL routes (absent from the
// RouteId enum) slot into their mode position (above buses, below regional rail) instead of the bottom.
const MODE_RANK = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));
const MODE_RANK_SCALE = 100000; // > any within-mode routeZOrder, so mode dominates

// The stacking order for a route: mode first, then route within the mode. Shared by the route lines
// (negated → higher on top) and the corridor code labels, so both stack identically.
export function routeStackOrder(feed: string, routeId: string): number {
  return (
    (MODE_RANK.get(feed) ?? MODES.length) * MODE_RANK_SCALE +
    routeZOrder(routeId)
  );
}

// [lon, lat] path per shape geometry, cached by reference. A ShapePath is lat-first and already in
// sequence order, so this is the ONE place that swaps the pair round for GeoJSON — and the cache just
// avoids re-allocating every time the routes source is rebuilt (e.g. on each selection).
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

// Build the GeoJSON for all route lines. One line feature per unique (route, geometry) pair —
// deduplicated via the shared array reference that the server sends in compact dedup format.
export function buildRoutesGeoJSON(
  routeMap: Map<string, Route>,
  shapesMap: Map<string, ShapePath>,
  shapeMetaMap: Map<string, ShapeRender>,
): { features: object[]; type: "FeatureCollection" } {
  // Dedup by (route group, geometry): draw each distinct geometry once per route. Victorian GTFS splits
  // one route across several route_ids (operator/contract variants — e.g. "1 Moe - Traralgon" under 3
  // route_ids), all carrying the SAME geometry, which would otherwise draw stacked 3× over. Grouping by
  // groupKey (feed + short + long name) collapses those while never merging two genuinely different
  // routes (distinct groupKey). Shapes sharing a geom_idx are the SAME array instance (decodeCompactShapes),
  // so reference identity in the Set = geometry identity.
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
    // Whether this variant skips stops (express/limited) — for the "all-stops shapes" debug view.
    const skips = meta.skips === true;
    // Whether this shape is part of the default map rendering (is_main or metro canonical line) — the
    // routes-line layer's default filter.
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
      // Future lines are single alignments drawn once per direction (overlapping), so a per-line
      // direction arrow would show BOTH ways — suppress the base arrow; direction shows on selection.
      is_future: FUTURE_FEEDS.has(feed),
      // Rail-replacement buses share the metro-train feed but aren't part of that network — flagged so
      // the service-network colour override keeps their own colour instead of painting them as trains.
      is_replacement: isReplacementBus(route),
      // Drawn from a previous weekly feed rather than the current one (see useShapeArchive). Carried as
      // a property because the map has to be able to tell them apart at style level: an archived tram is
      // not its route's main shape, and the alternative-service HATCH keys on exactly that — so without
      // this flag every archived tram line came out striped, which is not how the network was drawn when
      // it ran. An archived line renders like any other; only the filter list says it is historical.
      archived: meta.archived != null,
    };

    features.push({
      // The shape_id, so the source can be updated by DIFF rather than replaced wholesale — toggling the
      // archive adds and removes its own features and leaves every live line alone (see maps.tsx).
      // Unique by construction: dedup below keeps one feature per (route group, geometry), and each is
      // named for a different shape.
      id: shapeId,
      type: "Feature",
      // Stack lines by mode first (matching the markers/stops), then by route
      // within the mode. MapLibre draws higher line-sort-key on top, so negate.
      properties: { ...props, sortKey },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  return { type: "FeatureCollection", features };
}

// Collect one corridor-detection input per rendered main line (deduped by route + geometry).
// Colour-independent (just id + geometry), so the corridor pass can be cached across recolours.
export function collectCorridorInput(
  routeMap: Map<string, Route>,
  shapesMap: Map<string, ShapePath>,
  shapeMetaMap: Map<string, ShapeRender>,
): { coords: [number, number][]; routeId: string }[] {
  const seen = new Map<string, Set<ShapePath>>();
  const out: { coords: [number, number][]; routeId: string }[] = [];
  for (const [shapeId, shapes] of shapesMap) {
    const meta = shapeMetaMap.get(shapeId);
    // `mainLine`, the SAME predicate the routes-line layer filters on (see the feature props above) —
    // not `kind === "main"`, which is stricter. The two differ for a metro line whose canonical drawn
    // alignment isn't its is_main shape, and the gap showed on the map: through Richmond the only
    // Pakenham shape rendered is 2-PKM-vpt-63.2.H with is_main=false, so the line was drawn and could
    // never be labelled. Same for Alamein there. A label describes what is on screen, so it has to be
    // built from what is on screen.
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
