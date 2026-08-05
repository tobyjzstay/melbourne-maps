import { routeZOrder } from "../util";

// Combined route-code labels for shared corridors: where several routes run the same segment,
// emit ONE label showing all their codes as a row of small coloured boxes. Detection is a
// simple ~10m grid: two routes share a segment when they traverse the same cell pair.
//
// Split into two phases so a recolour (service-network / night view) is cheap:
//   buildRouteCorridors — the expensive geometry pass; cache it (colour-independent).
//   labelGeoJSON        — cheap; applies per-route colours to the cached corridors.

export type LabelSpec = { code: string; bg: string; text: string };
// One shared-corridor run: its route set (ordered by RouteId) + geometry. Colour-independent.
export type Corridor = { owner: string; routeIds: string[]; coords: [number, number][] };

// Max codes shown in one combined label (busier corridors truncate to the lowest RouteIds).
export const MAX_LABEL_SLOTS = 8;
// Prefix for the generated label icon ids (the styleimagemissing handler matches on it).
export const LABEL_ICON_PREFIX = "route-codes:";

const Q = 1e-4;
const gk = (lon: number, lat: number) => `${Math.round(lon / Q)}:${Math.round(lat / Q)}`;
const sk = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`); // undirected segment key

// Geometry pass: detect shared corridors. Colour-independent, so memoise on the geometry only.
export function buildRouteCorridors(features: { routeId: string; coords: [number, number][] }[]): Corridor[] {
  const z = new Map<string, number>();
  for (const f of features) z.set(f.routeId, routeZOrder(f.routeId));

  // Which routes traverse each grid segment.
  const segRoutes = new Map<string, Set<string>>();
  for (const f of features) {
    let prev: string | null = f.coords.length ? gk(f.coords[0][0], f.coords[0][1]) : null;
    for (let i = 1; i < f.coords.length; i++) {
      const k = gk(f.coords[i][0], f.coords[i][1]);
      if (prev !== null && k !== prev) {
        const key = sk(prev, k);
        (segRoutes.get(key) ?? segRoutes.set(key, new Set()).get(key)!).add(f.routeId);
      }
      prev = k;
    }
  }

  const corridors: Corridor[] = [];
  for (const f of features) {
    const c = f.coords;
    if (c.length < 2) continue;

    // Route set on each segment (inherits within a cell where the route doesn't cross a boundary).
    const setOf: string[][] = new Array(c.length - 1);
    let prev = gk(c[0][0], c[0][1]);
    for (let i = 1; i < c.length; i++) {
      const k = gk(c[i][0], c[i][1]);
      if (k !== prev) {
        const s = segRoutes.get(sk(prev, k));
        setOf[i - 1] = s ? [...s] : [f.routeId];
        prev = k;
      } else {
        setOf[i - 1] = i > 1 ? setOf[i - 2] : [f.routeId];
      }
    }

    // Group consecutive equal sets into runs; the run is emitted only by its "owner" — the
    // lowest-RouteId route in the set — so a shared corridor is labelled once, not per route.
    let runStart = 0;
    let sig = setOf[0].slice().sort().join(",");
    const flush = (endSeg: number) => {
      const set = setOf[runStart];
      const owner = set.reduce((a, b) => ((z.get(a) ?? Infinity) <= (z.get(b) ?? Infinity) ? a : b));
      if (owner !== f.routeId) return; // someone else emits this run
      const routeIds = set
        .filter((r) => z.has(r))
        .sort((a, b) => z.get(a)! - z.get(b)!)
        .slice(0, MAX_LABEL_SLOTS);
      corridors.push({ owner, routeIds, coords: c.slice(runStart, endSeg + 2) });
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
): { geojson: { type: "FeatureCollection"; features: object[] }; specs: Map<string, LabelSpec[]> } {
  const specs = new Map<string, LabelSpec[]>();
  const out: object[] = [];
  for (const co of corridors) {
    const list = co.routeIds.map((r) => specOf.get(r)).filter((s): s is LabelSpec => !!s);
    if (list.length === 0) continue;
    const icon = LABEL_ICON_PREFIX + list.map((s) => `${s.code}|${s.bg}|${s.text}`).join("~");
    if (!specs.has(icon)) specs.set(icon, list);
    out.push({
      type: "Feature",
      properties: { route_id: co.owner, icon },
      geometry: { type: "LineString", coordinates: co.coords },
    });
  }
  return { geojson: { type: "FeatureCollection", features: out }, specs };
}
