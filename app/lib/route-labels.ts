import type { Route } from "@/types/route";
import { Feed } from "@/types/feed";
import { RouteType } from "@/types/gtfs";
import { routeZOrder } from "./z-index";

// Combined route-code labels for shared corridors: where several routes run the EXACT same segment,
// emit ONE label showing all their codes as a row of small coloured boxes. "Shared" is exact and
// only exact — two routes share a segment iff their polylines contain the identical vertex pair.
// PTV reissues byte-identical geometry for routes that run the same track, so those match; routes
// that merely run close/parallel (a bus lane beside a tram track) share no exact vertex and are
// never grouped. No distance, angle, or tolerance of any kind is involved.
//
// Split into two phases so a recolour (service-network / night view) is cheap:
//   buildRouteCorridors — the geometry pass; cache it (colour-independent).
//   labelGeoJSON        — cheap; applies per-route colours to the cached corridors.

export type LabelSpec = { bg: string; code: string; text: string };
// One shared-corridor run: its route set (ordered by RouteId) + geometry. Colour-independent.
export type Corridor = {
  coords: [number, number][];
  owner: string;
  routeIds: string[];
};

// Max codes shown in one combined label (busier corridors truncate to the lowest RouteIds).
export const MAX_LABEL_SLOTS = 8;

/** Which modes may share ONE combined label — the grouping the screen-space layout merges within.
 *
 *  Coarser than route_type, deliberately. A corridor is a stretch of physical track or road, and the
 *  thing sharing it is a vehicle class, not a GTFS type code: metro, V/Line, interstate and the future
 *  SRL/MAR lines all run on rails, and buses, regional buses, coaches, SkyBus and rail-replacement buses
 *  all run on roads. Splitting by route_type put two labels at the SAME anchor — Pakenham and Gippsland's
 *  Traralgon share one pair of tracks out of Dandenong — and MapLibre's collision then dropped one, so
 *  the metro code simply vanished for the length of the shared run.
 *
 *  Trams keep a family of their own: they share streets with buses but are drawn on their own
 *  alignments, so a merged label would claim a corridor they don't actually share.
 *
 *  An unrecognised feed gets a family of its own, so a new mode never silently merges into another. */
export function labelFamily(route: Route): string {
  const feed = route.feed ?? String(route.type);
  // Feeds with no distinct route_type of their own.
  if (feed === Feed.SkyBus) return "road";
  if (feed === Feed.SRL || feed === Feed.MAR) return "rail";
  switch (route.type) {
    case RouteType.Tram:
      return "tram";
    case RouteType.Rail:
    case RouteType.UrbanRail:
    case RouteType.LongDistanceRail:
      return "rail";
    case RouteType.Bus:
    case RouteType.RegionalBus:
    case RouteType.RegionalCoach:
    // Rail-replacement buses carry the METRO feed (mode grouping is by folder, not route_type), so they
    // have to be caught here or they would merge into the very rail labels they are replacing.
    case RouteType.ReplacementBus:
      return "road";
    default:
      return feed;
  }
}
// Prefix for the generated label icon ids (the styleimagemissing handler matches on it).
export const LABEL_ICON_PREFIX = "route-codes:";

// Exact keys. A vertex is its raw [lon, lat] pair — shapes are stored at 6 dp, so two routes on one
// track have byte-identical points and identical keys. A segment is the undirected pair of its two
// endpoint vertices (undirected so the two travel directions of a track match).
const vk = (lon: number, lat: number) => `${lon},${lat}`;
const sk = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// Geometry pass: detect shared corridors. Colour-independent, so memoise on the geometry only.
// `keyOf` collapses routes that would show the same box — a route_id → "code|route_type" key — so a
// corridor carrying several route_ids with the same code+type (e.g. the many 207 bus variants) shows
// that code once. Defaults to the route_id (no collapsing) when not supplied.
export function buildRouteCorridors(
  features: { coords: [number, number][]; routeId: string }[],
  keyOf: (routeId: string) => string = (r) => r,
): Corridor[] {
  const z = new Map<string, number>();
  for (const f of features) z.set(f.routeId, routeZOrder(f.routeId));

  // Which routes traverse each exact segment (identical endpoint pair).
  const segRoutes = new Map<string, Set<string>>();
  for (const f of features) {
    const c = f.coords;
    for (let i = 1; i < c.length; i++) {
      const a = vk(c[i - 1][0], c[i - 1][1]);
      const b = vk(c[i][0], c[i][1]);
      if (a === b) continue; // zero-length segment (duplicate point)
      const key = sk(a, b);
      (segRoutes.get(key) ?? segRoutes.set(key, new Set()).get(key)!).add(
        f.routeId,
      );
    }
  }

  const corridors: Corridor[] = [];
  for (const f of features) {
    const c = f.coords;
    if (c.length < 2) continue;

    // Route set on each segment — the routes that share this exact endpoint pair. A duplicate point
    // (zero-length segment) inherits the previous set so it doesn't split an otherwise shared run.
    const setOf: string[][] = new Array(c.length - 1);
    for (let i = 1; i < c.length; i++) {
      const a = vk(c[i - 1][0], c[i - 1][1]);
      const b = vk(c[i][0], c[i][1]);
      if (a === b) {
        setOf[i - 1] = i > 1 ? setOf[i - 2] : [f.routeId];
        continue;
      }
      const s = segRoutes.get(sk(a, b));
      setOf[i - 1] = s ? [...s] : [f.routeId];
    }

    // Group consecutive equal sets into runs; the run is emitted only by its "owner" — the
    // lowest-RouteId route in the set — so a shared corridor is labelled once, not per route.
    let runStart = 0;
    let sig = setOf[0].slice().sort().join(",");
    const flush = (endSeg: number) => {
      const set = setOf[runStart];
      const owner = set.reduce((a, b) =>
        (z.get(a) ?? Infinity) <= (z.get(b) ?? Infinity) ? a : b,
      );
      if (owner !== f.routeId) return; // someone else emits this run
      // Sort by z-order, drop duplicate code+type boxes (keep the lowest-z of each), THEN cap — so
      // duplicates never consume label slots.
      const seenKey = new Set<string>();
      const routeIds = set
        .filter((r) => z.has(r))
        .sort((a, b) => z.get(a)! - z.get(b)!)
        .filter((r) => {
          const k = keyOf(r);
          return seenKey.has(k) ? false : (seenKey.add(k), true);
        })
        .slice(0, MAX_LABEL_SLOTS);
      corridors.push({
        owner,
        routeIds,
        coords: c.slice(runStart, endSeg + 2),
      });
    };
    for (let i = 1; i < setOf.length; i++) {
      const s = setOf[i].slice().sort().join(",");
      if (s !== sig) {
        flush(i - 1);
        runStart = i;
        sig = s;
      }
    }
    flush(setOf.length - 1);
  }
  return corridors;
}

// Colour pass: turn cached corridors into label features + per-icon specs. `specOf` maps a
// routeId to its current code/colours (route colour, or the service-network / night override).
// The icon id encodes codes+colours, so a recolour yields new ids (fresh images) while
// unchanged colours reuse MapLibre's cached images.
export function labelGeoJSON(
  corridors: Corridor[],
  specOf: Map<string, LabelSpec>,
): {
  geojson: { features: object[]; type: "FeatureCollection" };
  specs: Map<string, LabelSpec[]>;
} {
  const specs = new Map<string, LabelSpec[]>();
  const out: object[] = [];
  for (const co of corridors) {
    const list = co.routeIds
      .map((r) => specOf.get(r))
      .filter((s): s is LabelSpec => !!s);
    if (list.length === 0) continue;
    const icon =
      LABEL_ICON_PREFIX +
      list.map((s) => `${s.code}|${s.bg}|${s.text}`).join("~");
    if (!specs.has(icon)) specs.set(icon, list);
    out.push({
      type: "Feature",
      properties: { route_id: co.owner, icon },
      geometry: { type: "LineString", coordinates: co.coords },
    });
  }
  return { geojson: { type: "FeatureCollection", features: out }, specs };
}
