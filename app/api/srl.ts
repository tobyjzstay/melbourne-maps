import type { RouteId } from "@/generated/route-ids";
import { Route } from "@/types/gtfs";
import { OsmNode, OsmWay } from "@/types/tramtracks";
import { COLORS } from "../constants";
import { getRailNetwork } from "./osmrail";
import { getRailStations } from "./util";

// The Suburban Rail Loop as synthetic "routes" — one per construction/proposed
// phase (SRL East, North Stage 1/2/2A/2B) — so it renders through the same route
// pipeline as GTFS lines: a dedicated mode, a coloured icon, per-direction
// variants. Geometry comes from OpenStreetMap (railway=construction|proposed
// ways named "SRL"), stitched into one centreline per phase.

// route_type not in the GTFS enum — keeps getRouteCode on its default branch
// (icon shows route_short_name) and never matches the tram/bus night-route paths.
export const SRL_ROUTE_TYPE = 900;
export const SRL_FEED = "srl";
const SRL_COLOR = COLORS.track.srl.replace(/^#/, ""); // route_color is stored sans "#"

export type SrlMeta = {
  route_id: string;
  trip_id: string;
  headsign: string;
  direction: number;
  kind: "main";
  pattern: number;
  trips: number;
  days: number;
};

export type SrlStop = { stop_id: string; stop_name: string; lat: number; lon: number };

// Curated station list for the announced SRL East + North alignment, in order.
// Existing interchanges (no `coord`) resolve their coordinates from GTFS by name;
// the brand-new stations carry an approximate coordinate, snapped onto the OSM
// alignment below so they sit on the drawn line. (GTFS does have a "Burwood"
// station, but it's ~2.5 km from the SRL's Deakin/Burwood precinct — hence the
// explicit coord here.) Each is assigned to the nearest phase for rendering.
const SRL_STATIONS: { name: string; coord?: [number, number] }[] = [
  { name: "Cheltenham" },
  { name: "Clayton" },
  { name: "Monash", coord: [-37.911, 145.133] },
  { name: "Glen Waverley" },
  { name: "Burwood", coord: [-37.847, 145.115] },
  { name: "Box Hill" },
  { name: "Doncaster", coord: [-37.787, 145.125] },
  { name: "Heidelberg" },
  { name: "Bundoora", coord: [-37.701, 145.067] },
  { name: "Reservoir" },
  { name: "Fawkner" },
  { name: "Broadmeadows" },
  { name: "Melbourne Airport", coord: [-37.669, 144.849] },
];
const STATION_MAX_KM = 3; // a station beyond this from every phase line isn't rendered

// Wire shape matching the main-shapes payload ({ g, s, m }) plus the synthetic
// routes, so the client can decode it with the same helpers.
export type SrlPayload = {
  routes: Route[];
  g: number[][]; // geometries as flat [lat, lon, lat, lon, …]
  s: Record<string, number>; // shape_id → geometry index
  m: Record<string, SrlMeta>; // shape_id → metadata
  stops: SrlStop[]; // curated SRL stations (merged into the client stop map)
  stopsByRoute: Record<string, string[]>; // phase route_id → its stop_ids, in order
};

const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// Compass label for travelling from → to, using the dominant axis — the fallback
// terminus label when no rail station is near the line's end (e.g. the airport end
// of SRL North, which has no existing station).
function directionLabel(from: [number, number], to: [number, number]): string {
  const dLat = to[0] - from[0];
  const dLon = to[1] - from[1];
  if (Math.abs(dLat) >= Math.abs(dLon)) return dLat >= 0 ? "Northbound" : "Southbound";
  return dLon >= 0 ? "Eastbound" : "Westbound";
}

const R_KM = 6371;
const DEG = Math.PI / 180;
function haversineKm(a: [number, number], b: [number, number]): number {
  const dLat = (b[0] - a[0]) * DEG;
  const dLon = (b[1] - a[1]) * DEG;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * DEG) * Math.cos(b[0] * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.sqrt(h));
}

// Nearest rail station to a line endpoint, or null when none is within the
// threshold — SRL interchanges (Box Hill, Reservoir, …) are existing stations, but
// new-only ends (Melbourne Airport) have none, so those fall back to a compass label.
const TERMINUS_MAX_KM = 2;
function nearestStation(pt: [number, number], stations: { name: string; lat: number; lon: number }[]): string | null {
  let best = Infinity;
  let name: string | null = null;
  for (const s of stations) {
    const d = haversineKm(pt, [s.lat, s.lon]);
    if (d < best) {
      best = d;
      name = s.name;
    }
  }
  return best <= TERMINUS_MAX_KM ? name : null;
}

// Greedy-stitch a phase's OSM ways into one ordered node chain. Seeded with the
// longest way, it repeatedly attaches any way sharing an endpoint node (reversing
// as needed), extending the chain at either end. Branches/spurs that don't share
// an endpoint with the growing chain are dropped — fine for a schematic overlay.
function stitch(ways: OsmWay[]): number[] {
  if (ways.length === 0) return [];
  const remaining = ways.slice().sort((a, b) => b.nodes.length - a.nodes.length);
  let chain = remaining.shift()!.nodes.slice();
  for (let extended = true; extended; ) {
    extended = false;
    for (let i = 0; i < remaining.length; i++) {
      const n = remaining[i].nodes;
      const wf = n[0];
      const wl = n[n.length - 1];
      const head = chain[0];
      const tail = chain[chain.length - 1];
      if (wf === tail) chain = chain.concat(n.slice(1));
      else if (wl === tail) chain = chain.concat(n.slice(0, -1).reverse());
      else if (wl === head) chain = n.slice(0, -1).concat(chain);
      else if (wf === head) chain = n.slice(1).reverse().concat(chain);
      else continue;
      remaining.splice(i, 1);
      extended = true;
      break;
    }
  }
  return chain;
}

function toCoords(chain: number[], nodes: Map<number, OsmNode>): [number, number][] {
  const out: [number, number][] = [];
  for (const id of chain) {
    const node = nodes.get(id);
    if (node) out.push([node.lat, node.lon]);
  }
  return out;
}

// Every maximal chain, not just the seed's: repeatedly stitch the longest unused
// way and everything that connects to it. Used to detect dual track — two parallel
// running lines surface as two long chains once the short crossovers are excluded.
function stitchAll(ways: OsmWay[]): number[][] {
  const remaining = ways.slice().sort((a, b) => b.nodes.length - a.nodes.length);
  const chains: number[][] = [];
  while (remaining.length) {
    let chain = remaining.shift()!.nodes.slice();
    for (let extended = true; extended; ) {
      extended = false;
      for (let i = 0; i < remaining.length; i++) {
        const n = remaining[i].nodes;
        const wf = n[0];
        const wl = n[n.length - 1];
        const head = chain[0];
        const tail = chain[chain.length - 1];
        if (wf === tail) chain = chain.concat(n.slice(1));
        else if (wl === tail) chain = chain.concat(n.slice(0, -1).reverse());
        else if (wl === head) chain = n.slice(0, -1).concat(chain);
        else if (wf === head) chain = n.slice(1).reverse().concat(chain);
        else continue;
        remaining.splice(i, 1);
        extended = true;
        break;
      }
    }
    chains.push(chain);
  }
  return chains;
}

function pathLenKm(coords: [number, number][]): number {
  let s = 0;
  for (let i = 1; i < coords.length; i++) s += haversineKm(coords[i - 1], coords[i]);
  return s;
}

// Orient a track so its last point is the end nearest `target` (used to point each
// direction's geometry at its destination terminus).
function orientTo(coords: [number, number][], target: [number, number]): [number, number][] {
  const head = haversineKm(coords[0], target);
  const tail = haversineKm(coords[coords.length - 1], target);
  return tail <= head ? coords : coords.slice().reverse();
}

// Nearest vertex of a line to a point: its distance, the along-line distance to it
// (for ordering stops), and the vertex itself (for snapping approximate stations
// onto the drawn alignment).
function nearestOnLine(
  pt: [number, number],
  line: [number, number][],
): { distKm: number; alongKm: number; vertex: [number, number] } {
  let best = Infinity;
  let bestAlong = 0;
  let vertex = line[0];
  let along = 0;
  for (let i = 0; i < line.length; i++) {
    if (i > 0) along += haversineKm(line[i - 1], line[i]);
    const d = haversineKm(pt, line[i]);
    if (d < best) {
      best = d;
      bestAlong = along;
      vertex = line[i];
    }
  }
  return { distKm: best, alongKm: bestAlong, vertex };
}

// A phase is dual-track when its non-crossover ways stitch into two long chains
// that run alongside each other (parallel bores), rather than one line or an
// end-to-end pair. Thresholds: ignore sub-500 m crossovers/turnbacks; require the
// two chains to be comparable in length and closely parallel at their midpoints.
const LONG_WAY_KM = 0.5;
const PARALLEL_MID_GAP_KM = 1;
const PARALLEL_LEN_RATIO = 0.7;
function dualTracks(ways: OsmWay[], nodes: Map<number, OsmNode>): [[number, number][], [number, number][]] | null {
  const long = ways.filter((w) => pathLenKm(toCoords(w.nodes, nodes)) >= LONG_WAY_KM);
  const chains = stitchAll(long)
    .map((c) => toCoords(c, nodes))
    .filter((c) => c.length >= 2)
    .sort((a, b) => pathLenKm(b) - pathLenKm(a));
  if (chains.length < 2) return null;
  const [a, b] = chains;
  const midA = a[Math.floor(a.length / 2)];
  const midB = b[Math.floor(b.length / 2)];
  if (haversineKm(midA, midB) > PARALLEL_MID_GAP_KM) return null; // sequential/spur, not parallel
  if (pathLenKm(b) / pathLenKm(a) < PARALLEL_LEN_RATIO) return null; // second chain too short
  return [a, b];
}

// Assembly is cheap (a handful of ways to stitch); the heavy inputs it draws on —
// the Overpass fetch (getRailNetwork) and the station scan (getRailStations) — are
// cached themselves, so there's no separate SRL cache to go stale on code changes.
export async function getSrlData(): Promise<SrlPayload> {
  const tracks = await getRailNetwork();
  // Future (SRL) ways only, grouped by phase name. The stabling facility is a yard,
  // not a running line — exclude it so each group is a single travellable phase.
  const byPhase = new Map<string, OsmWay[]>();
  for (const way of tracks.ways) {
    if (!way.railway || way.railway === "rail") continue;
    const name = way.name;
    if (!name || !/^SRL/i.test(name) || /stabling/i.test(name)) continue;
    let list = byPhase.get(name);
    if (!list) byPhase.set(name, (list = []));
    list.push(way);
  }

  const stations = getRailStations();
  const routes: Route[] = [];
  const g: number[][] = [];
  const s: Record<string, number> = {};
  const m: Record<string, SrlMeta> = {};
  const phaseLines: { routeId: string; coords: [number, number][] }[] = [];

  // Stable phase order: East first, then North stages ascending.
  const phaseNames = [...byPhase.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  for (const name of phaseNames) {
    const ways = byPhase.get(name)!;
    // Canonical centreline (all ways stitched) fixes the corridor's start/end and
    // hence the terminus names, whether or not the phase has separate direction tracks.
    const centre = toCoords(stitch(ways), tracks.nodes);
    if (centre.length < 2) continue;

    const start = centre[0];
    const end = centre[centre.length - 1];
    // Each variant's headsign is its destination terminus: the nearest rail station
    // to that end, falling back to a compass bearing where none is close.
    const startName = nearestStation(start, stations) ?? directionLabel(end, start);
    const endName = nearestStation(end, stations) ?? directionLabel(start, end);

    // Prefer real per-direction geometry where OSM maps two parallel bores (SRL
    // East); otherwise both directions share the one centreline, reversed.
    const dual = dualTracks(ways, tracks.nodes);
    const dir0Coords = dual ? orientTo(dual[0], end) : centre;
    const dir1Coords = dual ? orientTo(dual[1], start) : centre.slice().reverse();

    const routeId = slugify(name); // e.g. "srl-east", "srl-north-stage-1"
    phaseLines.push({ routeId, coords: centre });
    routes.push({
      route_id: routeId as RouteId,
      route_short_name: "SRL",
      route_long_name: name,
      route_type: SRL_ROUTE_TYPE as Route["route_type"],
      route_color: SRL_COLOR,
      route_text_color: "FFFFFF",
      feed: SRL_FEED,
    });

    for (const [dir, coords, label] of [
      [0, dir0Coords, endName], // bound for the end terminus
      [1, dir1Coords, startName], // bound for the start terminus
    ] as const) {
      const flat = coords.flatMap((c) => c);
      const shapeId = `${routeId}-${dir}`;
      s[shapeId] = g.length;
      g.push(flat);
      m[shapeId] = {
        route_id: routeId,
        trip_id: shapeId,
        headsign: label,
        direction: dir,
        kind: "main",
        pattern: dir, // unique within the phase → one variant per direction
        trips: 0, // not operational — no scheduled trips
        days: 0,
      };
    }
  }

  // Curated stations → stops. Resolve each coordinate (GTFS for interchanges, the
  // approximate coord otherwise), assign it to the nearest phase, and snap the
  // approximate ones onto that phase's line. A station near two phases (an
  // interchange like Box Hill) is listed under each so it highlights either way.
  const gtfsByName = new Map(stations.map((s) => [s.name.toLowerCase(), [s.lat, s.lon] as [number, number]]));
  const stops: SrlStop[] = [];
  const stopsByRoute: Record<string, string[]> = {};
  const ordering: Record<string, { id: string; along: number }[]> = {};

  for (const station of SRL_STATIONS) {
    const coord = station.coord ?? gtfsByName.get(station.name.toLowerCase());
    if (!coord) continue; // no known position — skip rather than guess

    // Nearest phase, and every phase whose line passes within the threshold.
    const hits = phaseLines
      .map((p) => ({ routeId: p.routeId, ...nearestOnLine(coord, p.coords) }))
      .filter((h) => h.distKm <= STATION_MAX_KM)
      .sort((a, b) => a.distKm - b.distKm);
    if (hits.length === 0) continue;

    // Snap an approximate (new-station) coord onto the nearest phase line so it
    // sits on the drawn alignment; keep exact GTFS interchange coords as-is.
    const pos = station.coord ? hits[0].vertex : coord;
    const stopId = `srl-${slugify(station.name)}`;
    stops.push({ stop_id: stopId, stop_name: station.name, lat: pos[0], lon: pos[1] });
    for (const h of hits) (ordering[h.routeId] ??= []).push({ id: stopId, along: h.alongKm });
  }
  for (const [routeId, list] of Object.entries(ordering)) {
    stopsByRoute[routeId] = list.sort((a, b) => a.along - b.along).map((x) => x.id);
  }

  return { routes, g, s, m, stops, stopsByRoute };
}
