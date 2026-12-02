import type { Route } from "@/types/route";
import { Feed } from "@/types/feed";
import { RouteType } from "@/types/gtfs";
import { routeZOrder } from "./z-index";

// Combined route-code labels for shared corridors: where routes run the exact same segment, one label
// shows all their codes as a row of coloured boxes. Shared means an identical vertex pair: PTV reissues
// byte-identical geometry for routes on the same track, while merely parallel routes (a bus lane beside a
// tram track) share none. No distance or angle tolerance.
//
// Two phases, so a recolour (service-network / night view) is cheap:
//   buildRouteCorridors: the geometry pass; cache it (colour-independent).
//   labelGeoJSON:        applies per-route colours to the cached corridors.

export type LabelSpec = { bg: string; code: string; text: string };
// One shared-corridor run: its route set (ordered by RouteId) + geometry.
export type Corridor = {
  coords: [number, number][];
  owner: string;
  routeIds: string[];
};

// Busier corridors truncate to the lowest RouteIds.
export const MAX_LABEL_SLOTS = 8;

/** Which modes may share one combined label. Coarser than route_type: a corridor is physical track or
 *  road, so metro, V/Line, interstate and SRL/MAR are "rail", and buses, coaches, SkyBus and
 *  rail-replacement buses "road". By route_type, Pakenham and the Traralgon line (one pair of tracks out
 *  of Dandenong) got two labels at one anchor and the collision pass dropped the metro code.
 *
 *  Trams keep their own family: they share streets with buses but on their own alignments. An
 *  unrecognised feed gets its own, so a new mode never silently merges. */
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
    // Rail-replacement buses carry the metro feed, so they must be caught here or merge into the rail
    // labels they replace.
    case RouteType.ReplacementBus:
      return "road";
    default:
      return feed;
  }
}
// The styleimagemissing handler matches on this prefix.
export const LABEL_ICON_PREFIX = "route-codes:";

// Exact keys. Shapes are stored at 6 dp, so two routes on one track have byte-identical [lon, lat]
// vertices. A segment is the undirected pair of its endpoints, so both travel directions match.
const vertexKey = (lon: number, lat: number) => `${lon},${lat}`;
const sk = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// Geometry pass, memoised on geometry only. `keyOf` (route_id → "code|route_type") collapses routes that
// would show the same box, so the many 207 bus variants show 207 once; defaults to the route_id.
export function buildRouteCorridors(
  features: { coords: [number, number][]; routeId: string }[],
  keyOf: (routeId: string) => string = (r) => r,
): Corridor[] {
  const z = new Map<string, number>();
  for (const f of features) z.set(f.routeId, routeZOrder(f.routeId));

  const segRoutes = new Map<string, Set<string>>();
  for (const f of features) {
    const c = f.coords;
    for (let i = 1; i < c.length; i++) {
      const a = vertexKey(c[i - 1][0], c[i - 1][1]);
      const b = vertexKey(c[i][0], c[i][1]);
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

    // A duplicate point (zero-length segment) inherits the previous set so it doesn't split a shared run.
    const setOf: string[][] = new Array(c.length - 1);
    for (let i = 1; i < c.length; i++) {
      const a = vertexKey(c[i - 1][0], c[i - 1][1]);
      const b = vertexKey(c[i][0], c[i][1]);
      if (a === b) {
        setOf[i - 1] = i > 1 ? setOf[i - 2] : [f.routeId];
        continue;
      }
      const s = segRoutes.get(sk(a, b));
      setOf[i - 1] = s ? [...s] : [f.routeId];
    }

    // Consecutive equal sets form runs, each emitted only by its lowest-RouteId "owner", so a corridor is
    // labelled once.
    let runStart = 0;
    let sig = setOf[0].slice().sort().join(",");
    const flush = (endSeg: number) => {
      const set = setOf[runStart];
      const owner = set.reduce((a, b) =>
        (z.get(a) ?? Infinity) <= (z.get(b) ?? Infinity) ? a : b,
      );
      if (owner !== f.routeId) return; // someone else emits this run
      // Dedup code+type boxes (keeping the lowest z) before capping, so duplicates never consume slots.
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

// Colour pass: cached corridors → label features + icon specs. `specOf` gives a route's current
// code/colours (its own, or the service-network / night override). The icon id encodes codes+colours, so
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
