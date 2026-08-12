import type { RouteId } from "@/generated/route-ids";
import { Feed } from "@/types/feed";
import { Route } from "@/types/gtfs";
import { OsmNode, OsmWay } from "@/types/tramtracks";
import { getRailNetwork } from "./osmrail";
import { getRailStations } from "./util";

// Shared builder for not-yet-operational rail lines drawn from OpenStreetMap
// (railway=construction|proposed) — the Suburban Rail Loop, Melbourne Airport
// Rail, etc. Each becomes synthetic "routes" that flow through the same pipeline
// as GTFS lines (a dedicated mode, a coloured icon, per-direction variants,
// stops), so a new line is just a config: which ways, how to group them into
// phases, and a curated station list.

// route_type not in the GTFS enum — keeps getRouteCode on its default branch (icon
// shows route_short_name) and never matches the tram/bus night-route paths.
export const FUTURE_ROUTE_TYPE = 900;

export type FutureRailConfig = {
  feed: Feed; // mode key (matches MODES + the client feed tag)
  color: string; // route colour, "#" optional
  shortName: string; // icon text
  // A way's phase name (its own "route"), or null to exclude it. Called for every
  // OSM way; return null for anything that isn't part of this line.
  phaseOf: (way: OsmWay) => string | null;
  // Curated stations along the line, in order. Existing interchanges (no `coord`)
  // resolve from GTFS by name; brand-new stations carry an approximate coord that
  // is snapped onto the drawn alignment.
  stations: { name: string; coord?: [number, number] }[];
};

type FutureRailMeta = {
  route_id: string;
  trip_id: string;
  headsign: string;
  direction: number;
  kind: "main";
  pattern: number;
  trips: number;
  days: number;
};

type FutureRailStop = {
  stop_id: string;
  stop_name: string;
  lat: number;
  lon: number;
};

// Wire shape matching the main-shapes payload ({ g, s, m }) plus routes + stops,
// so the client can decode it with the same helpers.
export type FutureRailPayload = {
  routes: Route[];
  g: number[][]; // geometries as flat [lat, lon, lat, lon, …]
  s: Record<string, number>; // shape_id → geometry index
  m: Record<string, FutureRailMeta>; // shape_id → metadata
  stops: FutureRailStop[]; // curated stations (merged into the client stop map)
  stopsByRoute: Record<string, string[]>; // phase route_id → its stop_ids, in order
};

const STATION_MAX_KM = 3; // a station beyond this from every phase line isn't rendered
const TERMINUS_MAX_KM = 2; // beyond this a line end gets a compass label, not a station name

const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// Compass label for travelling from → to, using the dominant axis — the fallback
// terminus label when no station is near a line's end.
function directionLabel(from: [number, number], to: [number, number]): string {
  const dLat = to[0] - from[0];
  const dLon = to[1] - from[1];
  if (Math.abs(dLat) >= Math.abs(dLon))
    return dLat >= 0 ? "Northbound" : "Southbound";
  return dLon >= 0 ? "Eastbound" : "Westbound";
}

const R_KM = 6371;
const DEG = Math.PI / 180;
function haversineKm(a: [number, number], b: [number, number]): number {
  const dLat = (b[0] - a[0]) * DEG;
  const dLon = (b[1] - a[1]) * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * DEG) * Math.cos(b[0] * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.sqrt(h));
}

type Station = { name: string; lat: number; lon: number };

// Nearest station to a line endpoint, or null when none is within the threshold.
function nearestStation(
  pt: [number, number],
  stations: Station[],
): string | null {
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

// Greedy-stitch ways into one ordered node chain. Seeded with the longest way, it
// repeatedly attaches any way sharing an endpoint node (reversing as needed),
// extending at either end. Spurs that don't share an endpoint are dropped.
function stitch(ways: OsmWay[]): number[] {
  if (ways.length === 0) return [];
  const remaining = ways
    .slice()
    .sort((a, b) => b.nodes.length - a.nodes.length);
  let chain = remaining.shift()!.nodes.slice();
  for (let extended = true; extended;) {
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

// Every maximal chain, not just the seed's — used to detect dual track.
function stitchAll(ways: OsmWay[]): number[][] {
  const remaining = ways
    .slice()
    .sort((a, b) => b.nodes.length - a.nodes.length);
  const chains: number[][] = [];
  while (remaining.length) {
    let chain = remaining.shift()!.nodes.slice();
    for (let extended = true; extended;) {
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

function toCoords(
  chain: number[],
  nodes: Map<number, OsmNode>,
): [number, number][] {
  const out: [number, number][] = [];
  for (const id of chain) {
    const node = nodes.get(id);
    if (node) out.push([node.point.latitude, node.point.longitude]);
  }
  return out;
}

function pathLenKm(coords: [number, number][]): number {
  let s = 0;
  for (let i = 1; i < coords.length; i++)
    s += haversineKm(coords[i - 1], coords[i]);
  return s;
}

// Orient a track so its last point is the end nearest `target`.
function orientTo(
  coords: [number, number][],
  target: [number, number],
): [number, number][] {
  const head = haversineKm(coords[0], target);
  const tail = haversineKm(coords[coords.length - 1], target);
  return tail <= head ? coords : coords.slice().reverse();
}

// Nearest vertex of a line to a point: distance, along-line distance (for ordering
// stops), and the vertex (for snapping approximate stations onto the alignment).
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

// A phase is dual-track when its non-crossover ways stitch into two chains that
// run between the same two termini (the up/down tracks), rather than one line or a
// short spur. Ignore sub-500 m crossovers; require the two chains to be comparable
// in length and to share their endpoints (robust to how far apart the tracks are
// digitised — SRL East's bores sit ~0.2 km apart, the airport line's ~1.7 km).
const LONG_WAY_KM = 0.5;
const PARALLEL_LEN_RATIO = 0.7;
const ENDPOINT_MATCH_KM = 2.5;
function dualTracks(
  ways: OsmWay[],
  nodes: Map<number, OsmNode>,
): [[number, number][], [number, number][]] | null {
  const long = ways.filter(
    (w) => pathLenKm(toCoords(w.nodes, nodes)) >= LONG_WAY_KM,
  );
  const chains = stitchAll(long)
    .map((c) => toCoords(c, nodes))
    .filter((c) => c.length >= 2)
    .sort((a, b) => pathLenKm(b) - pathLenKm(a));
  if (chains.length < 2) return null;
  const [a, b] = chains;
  if (pathLenKm(b) / pathLenKm(a) < PARALLEL_LEN_RATIO) return null; // second chain too short (spur)
  const aS = a[0];
  const aE = a[a.length - 1];
  const bS = b[0];
  const bE = b[b.length - 1];
  // Endpoints coincide under one of the two pairings → same corridor, two tracks.
  const forward = Math.max(haversineKm(aS, bS), haversineKm(aE, bE));
  const reversed = Math.max(haversineKm(aS, bE), haversineKm(aE, bS));
  if (Math.min(forward, reversed) > ENDPOINT_MATCH_KM) return null;
  return [a, b];
}

export async function buildFutureRail(
  config: FutureRailConfig,
): Promise<FutureRailPayload> {
  const tracks = await getRailNetwork();
  const color = config.color.replace(/^#/, ""); // route_color is stored sans "#"

  // Group the line's ways into phases via the config.
  const byPhase = new Map<string, OsmWay[]>();
  for (const way of tracks.ways) {
    const phase = config.phaseOf(way);
    if (!phase) continue;
    let list = byPhase.get(phase);
    if (!list) byPhase.set(phase, (list = []));
    list.push(way);
  }

  // Resolve curated station coordinates (GTFS interchange coords, else the given
  // approximate coord). Both the curated set and GTFS stations feed terminus
  // naming, so a new-only end (e.g. the airport) still gets its real name.
  const gtfsStations = getRailStations();
  const gtfsByName = new Map(
    gtfsStations.map((s) => [
      s.name.toLowerCase(),
      [s.lat, s.lon] as [number, number],
    ]),
  );
  const curated = config.stations
    .map((st) => ({
      name: st.name,
      coord: st.coord ?? gtfsByName.get(st.name.toLowerCase()),
      approx: !!st.coord,
    }))
    .filter(
      (st): st is { name: string; coord: [number, number]; approx: boolean } =>
        !!st.coord,
    );
  const terminusStations: Station[] = [
    ...gtfsStations,
    ...curated.map((c) => ({ name: c.name, lat: c.coord[0], lon: c.coord[1] })),
  ];

  const routes: Route[] = [];
  const g: number[][] = [];
  const s: Record<string, number> = {};
  const m: Record<string, FutureRailMeta> = {};
  const phaseLines: { routeId: string; coords: [number, number][] }[] = [];

  const phaseNames = [...byPhase.keys()].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );

  for (const name of phaseNames) {
    const ways = byPhase.get(name)!;
    // Canonical centreline (all ways stitched) fixes the corridor's start/end and
    // hence the terminus names, whether or not the phase has separate direction tracks.
    const centre = toCoords(stitch(ways), tracks.nodes);
    if (centre.length < 2) continue;

    const start = centre[0];
    const end = centre[centre.length - 1];
    const startName =
      nearestStation(start, terminusStations) ?? directionLabel(end, start);
    const endName =
      nearestStation(end, terminusStations) ?? directionLabel(start, end);

    // Prefer real per-direction geometry where OSM maps two parallel tracks;
    // otherwise both directions share the one centreline, reversed.
    const dual = dualTracks(ways, tracks.nodes);
    const dir0Coords = dual ? orientTo(dual[0], end) : centre;
    const dir1Coords = dual
      ? orientTo(dual[1], start)
      : centre.slice().reverse();

    const routeId = slugify(name);
    phaseLines.push({ routeId, coords: centre });
    routes.push({
      route_id: routeId as RouteId,
      route_short_name: config.shortName,
      route_long_name: name,
      route_type: FUTURE_ROUTE_TYPE as Route["route_type"],
      route_color: color,
      route_text_color: "FFFFFF",
      feed: config.feed,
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
        // No stop-pattern id: these are synthetic (not GTFS). `dir` (0/1) is NOT a real interned
        // pattern — it collides with whatever real shapes hold those ids (ABY holds 0/1) and with every
        // other phase, so grouping by pattern would merge unrelated lines. -1 leaves each phase its own
        // variant (the client falls back to geometry fingerprint — distinct per phase and direction).
        pattern: -1,
        trips: 0, // not operational — no scheduled trips
        days: 0,
      };
    }
  }

  // Curated stations → stops. Assign each to the nearest phase(s), snapping the
  // approximate (new-station) coords onto the line. A station near two phases (an
  // interchange) is listed under each so it highlights either way.
  const stops: FutureRailStop[] = [];
  const stopsByRoute: Record<string, string[]> = {};
  const ordering: Record<string, { id: string; along: number }[]> = {};

  for (const station of curated) {
    const hits = phaseLines
      .map((p) => ({
        routeId: p.routeId,
        ...nearestOnLine(station.coord, p.coords),
      }))
      .filter((h) => h.distKm <= STATION_MAX_KM)
      .sort((a, b) => a.distKm - b.distKm);
    if (hits.length === 0) continue;

    const pos = station.approx ? hits[0].vertex : station.coord;
    const stopId = `${config.feed}-${slugify(station.name)}`;
    stops.push({
      stop_id: stopId,
      stop_name: station.name,
      lat: pos[0],
      lon: pos[1],
    });
    for (const h of hits)
      (ordering[h.routeId] ??= []).push({ id: stopId, along: h.alongKm });
  }
  for (const [routeId, list] of Object.entries(ordering)) {
    stopsByRoute[routeId] = list
      .sort((a, b) => a.along - b.along)
      .map((x) => x.id);
  }

  return { routes, g, s, m, stops, stopsByRoute };
}
