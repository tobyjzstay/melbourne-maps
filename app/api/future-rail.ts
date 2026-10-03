import type { RouteId } from "@/generated/route-ids";
import { Feed } from "@/types/feed";
import { Route, RouteType } from "@/types/gtfs";
import { OsmNode, OsmWay } from "@/types/tramtracks";
import { ROUTE_ID_PREFIX } from "../lib/routes";
import { formatStopName } from "../lib/stop-name";
import { getRailNetwork } from "./osmrail";
import { getRailStations } from "./util";

// Shared builder for not-yet-operational rail lines drawn from OpenStreetMap
// (railway=construction|proposed) — the Suburban Rail Loop, Melbourne Airport
// Rail, etc. Each becomes synthetic "routes" that flow through the same pipeline
// as GTFS lines (a dedicated mode, a coloured icon, per-direction variants,
// stops), so a new line is just a config: which ways, how to group them into
// phases, and a curated station list.

export type FutureRailConfig = {
  color: string; // route colour, "#" optional
  feed: Feed; // mode key (matches MODES + the client feed tag)
  // Optional: full-corridor variants for a multi-phase route, keyed by route long name. Each joins the
  // listed phases (trunk first) into one end-to-end line, labelled by the route's termini plus `suffix`
  // — SRL North runs two ("… via 2A" / "… via 2B") for its two airport options, which share termini but
  // take different alignments. List the MAIN option first (it should take sub 1). Without this, a
  // multi-phase route draws only its stage variants, no full-corridor line.
  fullCorridors?: (routeName: string) => FullCorridorSpec[] | undefined;
  // Optional: supply your own ids per phase, overriding the derived defaults
  //   routeId = slugify(phaseName),  shapeId = tripId = `${routeId}-${dir}`  (dir 0/1).
  // Return only the fields you want to override; the rest fall back to the defaults. Several phases
  // may share a routeId to become ONE route whose stages are its variants — then give each a distinct
  // shapeId/tripId and a shared `routeName` for the route's long name. Keep routeId stable across a
  // phase's directions. The route's full-corridor variant(s) are defined separately via `fullCorridors`.
  ids?: (phaseName: string) =>
    | {
        // Headsign for this stage's variant in a multi-phase route (e.g. "Stage 1"); defaults to the
        // phase name. The route's own full-corridor variant is labelled by its termini instead.
        label?: string;
        routeId?: string;
        routeName?: string;
        shapeId?: (dir: number) => string;
        tripId?: (dir: number) => string;
      }
    | undefined;
  // For a multi-phase route, direction 0 (Outbound) heads toward this station, orienting the whole
  // corridor and every stage consistently. Unset → the merged centreline's own (arbitrary) end.
  outboundStation?: string;
  // A way's phase name (its own "route"), or null to exclude it. Called for every OSM way; return
  // null for anything not part of this line. Return an array to place a shared way in several phases.
  phaseOf: (way: OsmWay) => string | string[] | null;
  shortName: string; // icon text
  // Draw a single centreline for both directions instead of reconstructing two parallel bores. Use
  // when the OSM alignment is one line, or too fragmented for the dual-bore stitch (MAR — its segments
  // have node-id gaps mid-corridor that truncate the bore reconstruction short of the terminus).
  singleTrack?: boolean;
  // Curated stations along the line, in order. Existing interchanges (no `coord`)
  // resolve from GTFS by name; brand-new stations carry an approximate coord that
  // is snapped onto the drawn alignment.
  stations: {
    /** The stop id's code, as `srl:BOX` / `mar:SUN` — the station's PTV code where it already has one,
     *  invented for the stations that do not exist yet. Namespaced by feed, so the two Melbourne Airport
     *  stations (one per project) are `srl:MAP` and `mar:MAP` rather than colliding, and reusing a real
     *  code is unambiguous: `srl:BOX` is the SRL stop at Box Hill, not metro's `vic:rail:BOX`. */
    code: string;
    coord?: [number, number];
    name: string;
  }[];
};

type FullCorridorSpec = {
  phases: string[]; // phase names to join, trunk first
  shapeId: (dir: number) => string;
  suffix?: string; // headsign disambiguator, e.g. "via 2A"
  tripId: (dir: number) => string;
};

type FutureRailMeta = {
  days: number;
  direction: number;
  headsign: string;
  kind: "main";
  pattern: number;
  route_id: string;
  trip_id: string;
  trips: number;
};

type FutureRailStop = {
  lat: number;
  lon: number;
  stop_id: string;
  stop_name: string;
};

// Wire shape matching the main-shapes payload ({ geometries, shapeIndex, metadata }) plus routes +
// stops, so the client can decode it with the same helpers.
export type FutureRailPayload = {
  geometries: number[][]; // flat [lat, lon, lat, lon, …]
  metadata: Record<string, FutureRailMeta>; // shape_id → metadata
  routes: Route[];
  shapeIndex: Record<string, number>; // shape_id → geometry index
  stops: FutureRailStop[]; // curated stations (merged into the client stop map)
  stopsByRoute: Record<string, string[]>; // route_id → all its stop_ids, in order (map highlighting)
  stopsByShape: Record<string, string[]>; // shape_id → that variant's stop_ids, dir-0 order (timeline)
};

const STATION_MAX_KM = 3; // a station beyond this from every phase line isn't rendered

// Match a station by name regardless of the "… Railway Station" suffix GTFS uses — so a config
// station can carry the full GTFS name ("Sunshine Railway Station") or the short form ("Sunshine")
// and still resolve to the GTFS coordinate. (getRailStations already trims the suffix from its
// side; normalising both here keeps the two spellings interchangeable.)
const stationKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/\s+railway station\b.*$/, "")
    .trim();

// Terminus headsign: the bare place name WITHOUT the "… Station" suffix — matching the real feed,
// whose trip_headsign reads "Flinders Street" while the stop keeps "Flinders St Station". formatStopName
// tidies "… Railway Station" → "… Station"; we then drop the trailing "Station" (a GTFS-resolved
// interchange like Sunshine arrives already suffix-free, so it passes through unchanged).
const terminusHeadsign = (raw: string): string =>
  formatStopName(raw)
    .replace(/\s+station$/i, "")
    .trim();

const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// GTFS-style ids for a synthetic metro line, mimicking the real feed's scheme so the ids look native:
//   route_id  aus:vic:vic-02-<CODE>:            (02 = the Metro partition)
//   shape_id  2-<CODE>-vpt-1.<SUB>.<H|R>        (SUB = pattern/variant; H = dir 0, R = dir 1)
//   trip_id   02-<CODE>--1-T0-<SUB><1|2>        (T0 = service/calendar group, as in the live feed;
//                                                the run-number slot carries SUB + direction)
// `CODE` is a short line mnemonic like the real ones (CBE, ALM, …). Keep it unique and NOT a real GTFS
// code, so these synthetic shapes never collide with a live line. `sub` (a pattern number) lets several
// variants share one route_id but carry distinct shape/trip ids — e.g. the SRL North stages. In the
// live feed T<n> is the calendar group; these routes aren't operational, so they all use T0.
export function gtfsMetaIds(code: string, sub = 1) {
  return {
    routeId: `${ROUTE_ID_PREFIX}02-${code}:`,
    shapeId: (dir: number) => `2-${code}-vpt-1.${sub}.${dir === 0 ? "H" : "R"}`,
    tripId: (dir: number) => `02-${code}--1-T0-${sub}${dir + 1}`,
  };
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

type Station = { lat: number; lon: number; name: string };

// Nearest station to a line endpoint — every curated line terminates at (or within ~2 km of) a
// station, so the closest is always the terminus name.
function nearestStation(pt: [number, number], stations: Station[]): string {
  let best = Infinity;
  let name = "";
  for (const station of stations) {
    const distance = haversineKm(pt, [station.lat, station.lon]);
    if (distance < best) {
      best = distance;
      name = station.name;
    }
  }
  return name;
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

// Like `stitch`, but never doubles back: a way is only attached if all its new nodes are unvisited.
// So a corridor with two alternative branches to the same terminus (SRL North's Stage 2A/2B, both
// Broadmeadows→Airport) yields ONE simple Box Hill→Airport path, not an out-and-back through it.
function stitchSimple(ways: OsmWay[]): number[] {
  if (ways.length === 0) return [];
  const remaining = ways
    .slice()
    .sort((a, b) => b.nodes.length - a.nodes.length);
  let chain = remaining.shift()!.nodes.slice();
  const inChain = new Set(chain);
  for (let extended = true; extended;) {
    extended = false;
    for (let i = 0; i < remaining.length; i++) {
      const n = remaining[i].nodes;
      const wf = n[0];
      const wl = n[n.length - 1];
      const head = chain[0];
      const tail = chain[chain.length - 1];
      let add: number[] | null = null;
      let front = false;
      if (wf === tail) add = n.slice(1);
      else if (wl === tail) add = n.slice(0, -1).reverse();
      else if (wl === head) {
        add = n.slice(0, -1);
        front = true;
      } else if (wf === head) {
        add = n.slice(1).reverse();
        front = true;
      } else continue;
      if (add.some((x) => inChain.has(x))) continue; // would double back / overlap
      chain = front ? add.concat(chain) : chain.concat(add);
      for (const x of add) inChain.add(x);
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

// Midpoint between the two parallel tracks at a station, so its icon sits on the
// corridor centreline — drawn between the two tunnels, like a Metro Tunnel station —
// rather than snapped onto one track. For a single-track phase both direction lines
// are the same centreline, so the two nearest points coincide and this reduces to a
// plain snap onto that line.
function centreBetween(
  pt: [number, number],
  dir0: [number, number][],
  dir1: [number, number][],
): [number, number] {
  const a = nearestPointOnPath(pt, dir0);
  const b = nearestPointOnPath(pt, dir1);
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

// Nearest point to `pt` on a polyline, projected onto its segments (not just the
// nearest vertex) — so a station sitting between two sparsely-spaced vertices still
// lands on the line rather than jumping to whichever vertex happens to be closest.
// Uses an equirectangular projection (longitude scaled by cos(lat)) — fine over the
// few-hundred-metre span of a station's surrounds.
function nearestPointOnPath(
  pt: [number, number],
  line: [number, number][],
): [number, number] {
  const cos = Math.cos(pt[0] * DEG);
  const px = pt[1] * cos;
  const py = pt[0];
  let best = Infinity;
  let foot: [number, number] = line[0];
  for (let i = 1; i < line.length; i++) {
    const ax = line[i - 1][1] * cos;
    const ay = line[i - 1][0];
    const bx = line[i][1] * cos;
    const by = line[i][0];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2
      ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
      : 0;
    const fx = ax + t * dx;
    const fy = ay + t * dy;
    const d = (px - fx) ** 2 + (py - fy) ** 2;
    if (d < best) {
      best = d;
      foot = [fy, fx / cos];
    }
  }
  return foot;
}

// Nearest vertex of a line to a point: distance, along-line distance (for ordering
// stops), and the vertex (for snapping approximate stations onto the alignment).
function nearestOnLine(
  pt: [number, number],
  line: [number, number][],
): { alongKm: number; distKm: number; vertex: [number, number] } {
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

// Order a phase's two bores for LEFT-hand running (Melbourne convention): the track
// carrying travel toward `end` sits on the left of the start→end heading. Returns
// [left, right] so dir 0 (toward `end`) draws on `left` and its on-map arrows point
// the right way. Uses an equirectangular local frame (lon scaled by cos(lat)) and a
// 2-D cross product to test which side bore[0] lies relative to bore[1].
function leftHandTracks(
  dual: [[number, number][], [number, number][]],
  start: [number, number],
  end: [number, number],
): [[number, number][], [number, number][]] {
  const cos = Math.cos(start[0] * DEG);
  const fx = (end[1] - start[1]) * cos; // forward heading (start → end)
  const fy = end[0] - start[0];
  const a = dual[0][Math.floor(dual[0].length / 2)];
  let b = dual[1][0];
  let bestKm = Infinity;
  for (const p of dual[1]) {
    const d = haversineKm(a, p);
    if (d < bestKm) {
      bestKm = d;
      b = p;
    }
  }
  const ox = (a[1] - b[1]) * cos; // bore[0] offset relative to bore[1]
  const oy = a[0] - b[0];
  const cross = fx * oy - fy * ox; // > 0 ⇒ bore[0] is left of the forward heading
  return cross > 0 ? [dual[0], dual[1]] : [dual[1], dual[0]];
}

// Extend a bore to a corridor terminus along the short "throat" ways that dualTracks
// drops (each shares an exact endpoint with the bore). At whichever bore end is nearer
// `terminus`, greedily append the throat segment whose far end gets CLOSEST to the
// terminus — always moving toward it, so sideways crossover ways are skipped and the
// two bores stay ordered (parallel into the station box, not pinched to one point).
const THROAT_JOIN_KM = 0.005; // shared-endpoint tolerance (~5 m)
function reachTerminus(
  chain: [number, number][],
  throats: [number, number][][],
  terminus: [number, number],
): [number, number][] {
  let out = chain.slice();
  for (let guard = 0; guard < 8; guard++) {
    const tailNear =
      haversineKm(out[out.length - 1], terminus) <=
      haversineKm(out[0], terminus);
    const end = tailNear ? out[out.length - 1] : out[0];
    let bestKm = haversineKm(end, terminus);
    if (bestKm < 0.03) break; // already at the terminus
    let bestSeg: [number, number][] | null = null;
    for (const w of throats) {
      if (w.length < 2) continue;
      for (const seg of [w, w.slice().reverse()]) {
        if (haversineKm(end, seg[0]) > THROAT_JOIN_KM) continue; // must join this bore end
        const d = haversineKm(seg[seg.length - 1], terminus);
        if (d < bestKm) {
          bestKm = d;
          bestSeg = seg;
        }
      }
    }
    if (!bestSeg) break;
    const ext = bestSeg.slice(1);
    out = tailNear ? out.concat(ext) : ext.slice().reverse().concat(out);
  }
  return out;
}

// Join already-oriented stage polylines into one continuous path, reusing their exact coords (so the
// full-route line overlaps the stages perfectly). Simple path: a branch that would double back onto
// the chain (SRL North's other airport option) is dropped — the full line follows one branch (the
// other still ships as its own stage variant/shape).
const JOIN_KM = 0.05; // endpoint-match tolerance (~50 m)
function joinPolylines(polys: [number, number][][]): [number, number][] {
  const rem = polys
    .filter((p) => p.length >= 2)
    .sort((a, b) => b.length - a.length);
  if (rem.length === 0) return [];
  let chain = rem.shift()!.slice();
  const near = (a: [number, number], b: [number, number]) =>
    haversineKm(a, b) < JOIN_KM;
  for (let extended = true; extended;) {
    extended = false;
    for (let i = 0; i < rem.length; i++) {
      const p = rem[i];
      const head = chain[0];
      const tail = chain[chain.length - 1];
      let add: [number, number][] | null = null;
      let far: [number, number] | null = null;
      let front = false;
      if (near(p[0], tail)) {
        add = p.slice(1);
        far = p[p.length - 1];
      } else if (near(p[p.length - 1], tail)) {
        add = p.slice(0, -1).reverse();
        far = p[0];
      } else if (near(p[p.length - 1], head)) {
        add = p.slice(0, -1);
        far = p[0];
        front = true;
      } else if (near(p[0], head)) {
        add = p.slice(1).reverse();
        far = p[p.length - 1];
        front = true;
      } else continue;
      rem.splice(i, 1);
      extended = true;
      // Alternative branch (its far end already sits on the chain) — drop, don't double back.
      if (far && chain.some((c) => near(c, far!))) break;
      chain = front ? add.concat(chain) : chain.concat(add);
      break;
    }
  }
  return chain;
}

export async function buildFutureRail(
  config: FutureRailConfig,
): Promise<FutureRailPayload> {
  const tracks = await getRailNetwork();
  const color = config.color.replace(/^#/, ""); // route_color is stored sans "#"

  // Group the line's ways into phases via the config. A way may belong to several phases (a shared
  // trunk feeding two alternative branches, e.g. SRL North's Stage 2 into options 2A and 2B).
  const byPhase = new Map<string, OsmWay[]>();
  for (const way of tracks.ways) {
    const phase = config.phaseOf(way);
    if (!phase) continue;
    for (const name of Array.isArray(phase) ? phase : [phase]) {
      let list = byPhase.get(name);
      if (!list) byPhase.set(name, (list = []));
      list.push(way);
    }
  }

  // Resolve curated station coordinates (GTFS interchange coords, else the given
  // approximate coord). Both the curated set and GTFS stations feed terminus
  // naming, so a new-only end (e.g. the airport) still gets its real name.
  const gtfsStations = getRailStations();
  const gtfsByName = new Map(
    gtfsStations.map((s) => [
      stationKey(s.name),
      [s.lat, s.lon] as [number, number],
    ]),
  );
  const curated = config.stations
    .map((st) => ({
      code: st.code,
      name: st.name,
      coord: st.coord ?? gtfsByName.get(stationKey(st.name)),
      approx: !!st.coord,
    }))
    .filter(
      (
        st,
      ): st is {
        approx: boolean;
        code: string;
        coord: [number, number];
        name: string;
      } => !!st.coord,
    );
  const terminusStations: Station[] = [
    ...gtfsStations,
    ...curated.map((c) => ({ name: c.name, lat: c.coord[0], lon: c.coord[1] })),
  ];

  const routes: Route[] = [];
  const geometries: number[][] = [];
  const shapeIndex: Record<string, number> = {};
  const metadata: Record<string, FutureRailMeta> = {};
  const phaseLines: {
    coords: [number, number][]; // centreline (for stop ordering + distance)
    dir0: [number, number][]; // the two direction tracks — a station is centred
    dir1: [number, number][]; // between them (both equal the centreline if single-track)
    name: string; // phase name (a stage's key for its per-stage stop list)
    routeId: string;
  }[] = [];

  const phaseNames = [...byPhase.keys()].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );

  // A route_id may span several phases (e.g. the SRL North stages → one "SRL North" route, each
  // stage a variant). Group phases by route_id: push the route once (with its shared long name) and
  // stitch a merged centreline per route so its stops order along the whole corridor, not per stage.
  const routeIdOf = (name: string) =>
    config.ids?.(name)?.routeId ?? slugify(name);
  const routeLongName = new Map<string, string>();
  const routeWays = new Map<string, OsmWay[]>();
  const phasesPerRoute = new Map<string, number>();
  for (const name of phaseNames) {
    const rid = routeIdOf(name);
    const c = config.ids?.(name);
    if (!routeLongName.has(rid)) routeLongName.set(rid, c?.routeName ?? name);
    phasesPerRoute.set(rid, (phasesPerRoute.get(rid) ?? 0) + 1);
    const list = routeWays.get(rid);
    if (list) list.push(...byPhase.get(name)!);
    else routeWays.set(rid, [...byPhase.get(name)!]);
  }
  // Full-corridor variants per route_id (from the config) — emitted after the stage geometry is built,
  // by joining each variant's named phases into one line.
  const routeFullCorridors = new Map<string, FullCorridorSpec[]>();
  for (const [rid, longName] of routeLongName) {
    const fc = config.fullCorridors?.(longName);
    if (fc?.length) routeFullCorridors.set(rid, fc);
  }
  // Simple-path stitch: a route's merged centreline must not double back through a branch (Stage
  // 2A/2B), so the full corridor reads Box Hill → Airport and the two termini are its actual ends.
  const routeCentre = new Map<string, [number, number][]>();
  for (const [rid, ways] of routeWays)
    routeCentre.set(rid, toCoords(stitchSimple(ways), tracks.nodes));

  // Direction-0 corridor per route: a multi-phase route is oriented so its END is the outbound
  // terminus, so every stage and its full-line variant share one Outbound(→ end)/Inbound heading.
  const outboundKey = config.outboundStation
    ? stationKey(config.outboundStation)
    : null;
  const outboundStop = outboundKey
    ? terminusStations.find((st) => stationKey(st.name) === outboundKey)
    : undefined;
  const outboundCoord: [number, number] | null = outboundStop
    ? [outboundStop.lat, outboundStop.lon]
    : null;
  const routeCorridor = new Map<string, [number, number][]>();
  for (const [rid, centre] of routeCentre) {
    const multi = (phasesPerRoute.get(rid) ?? 0) >= 2;
    routeCorridor.set(
      rid,
      multi && outboundCoord ? orientTo(centre, outboundCoord) : centre,
    );
  }

  for (const [rid, longName] of routeLongName)
    routes.push({
      route_id: rid as RouteId,
      route_short_name: config.shortName,
      route_long_name: longName,
      // SRL and MAR both ride the metro network → metro route_type. The line's distinct SRL/MAR identity
      // (colour, icon, "future" styling) comes from its `feed`, not route_type.
      route_type: RouteType.UrbanRail,
      route_color: color,
      route_text_color: "FFFFFF",
      feed: config.feed,
    });

  // shape_id → where its timeline stops come from: a stage's own phase, else the whole route.
  const shapeStopSource: {
    phaseName: string | null;
    routeId: string;
    shapeId: string;
  }[] = [];
  // Emit one variant shape (geometry + meta) for a direction.
  const emitShape = (
    shapeId: string,
    tripId: string,
    routeId: string,
    coords: [number, number][],
    headsign: string,
    dir: number,
    phaseName: string | null,
  ) => {
    shapeIndex[shapeId] = geometries.length;
    geometries.push(coords.flatMap((coord) => coord));
    metadata[shapeId] = {
      route_id: routeId,
      trip_id: tripId,
      headsign,
      direction: dir,
      kind: "main",
      pattern: -1, // synthetic — the client keys variants by geometry fingerprint, not pattern
      trips: 0,
      days: 0,
    };
    shapeStopSource.push({ shapeId, phaseName, routeId });
  };

  for (const name of phaseNames) {
    const ways = byPhase.get(name)!;
    // Canonical centreline (all ways stitched) fixes the corridor's start/end and
    // hence the terminus names, whether or not the phase has separate direction tracks.
    const centre = toCoords(stitch(ways), tracks.nodes);
    if (centre.length < 2) continue;

    const custom = config.ids?.(name) ?? undefined;
    const routeId = custom?.routeId ?? slugify(name);
    const multi = (phasesPerRoute.get(routeId) ?? 0) >= 2;

    let dir0Coords: [number, number][];
    let dir1Coords: [number, number][];
    let dir0Head: string;
    let dir1Head: string;
    if (multi) {
      // A stage of a multi-phase route: a single line oriented to the shared corridor (dir 0 toward
      // its outbound end), labelled by the stage's short `label` (else the phase name) — the route's
      // own full-corridor variant carries the termini.
      const corridor = routeCorridor.get(routeId)!;
      dir0Coords = orientTo(centre, corridor[corridor.length - 1]);
      dir1Coords = orientTo(centre, corridor[0]);
      dir0Head = custom?.label ?? name;
      dir1Head = dir0Head;
    } else {
      // A single-phase route: dual geometry where OSM maps two tracks (else the reversed centreline),
      // labelled by its two termini. dir 0 heads toward `end`.
      const start = centre[0];
      const end = centre[centre.length - 1];
      dir0Head = terminusHeadsign(nearestStation(end, terminusStations));
      dir1Head = terminusHeadsign(nearestStation(start, terminusStations));
      // Dual-bore reconstruction assumes two cleanly-digitised parallel ways joined only by short
      // throats at the ends. Where the alignment is fragmented into many segments with node-id gaps
      // mid-corridor (MAR), that reconstruction stalls at the first long gap and truncates the line —
      // so `singleTrack` opts out and draws the node-stitched centreline, which spans the full corridor.
      const dual = config.singleTrack ? null : dualTracks(ways, tracks.nodes);
      let left = centre;
      let right = centre;
      if (dual) {
        // Bores come from the long parallel ways only, so extend each to the termini along the short
        // throat ways dualTracks drops, then order for left-hand running (Melbourne).
        const throats = ways
          .filter(
            (w) => pathLenKm(toCoords(w.nodes, tracks.nodes)) < LONG_WAY_KM,
          )
          .map((w) => toCoords(w.nodes, tracks.nodes));
        const b0 = reachTerminus(
          reachTerminus(dual[0], throats, start),
          throats,
          end,
        );
        const b1 = reachTerminus(
          reachTerminus(dual[1], throats, start),
          throats,
          end,
        );
        [left, right] = leftHandTracks([b0, b1], start, end);
      }
      dir0Coords = dual ? orientTo(left, end) : centre;
      dir1Coords = dual ? orientTo(right, start) : centre.slice().reverse();
    }

    phaseLines.push({
      name,
      routeId,
      coords: centre,
      dir0: dir0Coords,
      dir1: dir1Coords,
    });

    for (const [dir, coords, label] of [
      [0, dir0Coords, dir0Head],
      [1, dir1Coords, dir1Head],
    ] as const) {
      const shapeId = custom?.shapeId?.(dir) ?? `${routeId}-${dir}`;
      const tripId = custom?.tripId?.(dir) ?? shapeId;
      // A stage's timeline is its own stops; a single-phase route's is the whole route.
      emitShape(
        shapeId,
        tripId,
        routeId,
        coords,
        label,
        dir,
        multi ? name : null,
      );
    }
  }

  // Curated stations → stops. Assign each to the nearest phase(s), snapping the
  // approximate (new-station) coords onto the line. A station near two phases (an
  // interchange) is listed under each so it highlights either way.
  const stops: FutureRailStop[] = [];
  const byRoute: Record<string, { along: number; id: string }[]> = {};
  const byPhaseStops: Record<string, { along: number; id: string }[]> = {};

  for (const station of curated) {
    const hits = phaseLines
      .map((p) => ({ p, ...nearestOnLine(station.coord, p.coords) }))
      .filter((h) => h.distKm <= STATION_MAX_KM)
      .sort((a, b) => a.distKm - b.distKm);
    if (hits.length === 0) continue;

    // A new station's approximate coord is snapped onto its nearest phase, centred
    // between that phase's two tracks. An existing interchange keeps its real GTFS coord.
    const near = hits[0].p;
    const pos = station.approx
      ? centreBetween(station.coord, near.dir0, near.dir1)
      : station.coord;
    const stopId = `${config.feed}:${station.code}`;
    stops.push({
      stop_id: stopId,
      stop_name: station.name,
      lat: pos[0],
      lon: pos[1],
    });
    // Order every stop along its route's dir-0 corridor (shared by all its stages), so the whole
    // route AND each stage read in one consistent order. A boundary station lands in both stages.
    const seen = new Set<string>();
    for (const h of hits) {
      const corridor = routeCorridor.get(h.p.routeId);
      const along = corridor
        ? nearestOnLine(station.coord, corridor).alongKm
        : h.alongKm;
      if (!seen.has(h.p.routeId)) {
        seen.add(h.p.routeId);
        (byRoute[h.p.routeId] ??= []).push({ id: stopId, along });
      }
      (byPhaseStops[h.p.name] ??= []).push({ id: stopId, along });
    }
  }
  const ordered = (list: { along: number; id: string }[]) =>
    list
      .slice()
      .sort((a, b) => a.along - b.along)
      .map((x) => x.id);
  const stopsByRoute: Record<string, string[]> = {};
  for (const [routeId, list] of Object.entries(byRoute))
    stopsByRoute[routeId] = ordered(list);
  const stopsByPhase: Record<string, string[]> = {};
  for (const [phase, list] of Object.entries(byPhaseStops))
    stopsByPhase[phase] = ordered(list);

  // Full-corridor variants per multi-phase route: each spans the whole corridor by joining its named
  // phases' STAGE coords (so it overlaps the stages exactly), disambiguated by its `suffix`. The termini
  // are the route's OUTERMOST stops (dir-0 order is Airport → Box Hill), which name the headsigns — more
  // reliable than the geometry's raw end, which can stop a few km short of the last station.
  const phaseByName = new Map(phaseLines.map((p) => [p.name, p]));
  const stopName = new Map(stops.map((s) => [s.stop_id, s.stop_name]));
  const headOf = (stopId: string | undefined) =>
    terminusHeadsign(stopId ? (stopName.get(stopId) ?? "") : "");
  for (const [routeId, corridors] of routeFullCorridors) {
    const corridor = routeCorridor.get(routeId);
    const routeStops = stopsByRoute[routeId];
    if (!corridor || (routeStops?.length ?? 0) < 2) continue;
    const endName = headOf(routeStops[routeStops.length - 1]); // dir-0 terminus (e.g. Box Hill)
    const startName = headOf(routeStops[0]); // dir-1 terminus (e.g. Melbourne Airport)
    for (const fc of corridors) {
      // Join this variant's phases (Stage 1 trunk + one branch) in dir-0 order into one line.
      const dir0Parts = fc.phases
        .map((n) => phaseByName.get(n)?.dir0)
        .filter((c): c is [number, number][] => !!c && c.length >= 2);
      if (dir0Parts.length === 0) continue;
      const dir0Line = orientTo(
        joinPolylines(dir0Parts),
        corridor[corridor.length - 1],
      );
      if (dir0Line.length < 2) continue;
      const suffix = fc.suffix ? ` ${fc.suffix}` : "";
      emitShape(fc.shapeId(0), fc.tripId(0), routeId, dir0Line, `${endName}${suffix}`, 0, null); // prettier-ignore
      emitShape(fc.shapeId(1), fc.tripId(1), routeId, dir0Line.slice().reverse(), `${startName}${suffix}`, 1, null); // prettier-ignore
    }
  }

  // Per-shape timeline: a stage shape → its own stops; a full-line / single-phase shape → the route's.
  const stopsByShape: Record<string, string[]> = {};
  for (const src of shapeStopSource)
    stopsByShape[src.shapeId] = src.phaseName
      ? (stopsByPhase[src.phaseName] ?? [])
      : (stopsByRoute[src.routeId] ?? []);

  return {
    routes,
    geometries,
    shapeIndex,
    metadata,
    stops,
    stopsByRoute,
    stopsByShape,
  };
}
