import { BUS_FOLDER } from "@/app/api/gtfs-data";
import { joinArcs } from "@/app/lib/arcs";
import { layerForDate, type Layer } from "@/app/lib/layers";
import { routeGroupKeys } from "@/app/lib/route-group";
import { depotStopIds } from "@/app/lib/tram-sweep-stops";
import type { VariantKind } from "@/app/lib/variants";
import { RouteType } from "@/types/gtfs";
import cache from "memory-cache";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Reading side of the layered GTFS store (see scripts/build-gtfs-layers.ts).
//
// Every weekly feed we have kept lives here as a LAYER, deduplicated by content: journeys shared by the
// trips that run them, arcs shared by the paths that drive over them. Three feeds — timetables, trips,
// calendars, stops, routes and geometry — fit in 370 MB against gtfs.sqlite's 1.48 GB for one.
//
// WHAT THIS SERVES TODAY: the variants the current feed has stopped drawing, so the filter list can show
// them greyed, and their stops so the timeline can lay them out. Unlike the shape archive it replaces,
// this store holds stop_times, so an archived variant is no longer a line with nothing behind it.

const STORE_PATH = "data/gtfs-layers.sqlite";
const ONE_DAY = 86_400_000;

let db: DatabaseSync | null = null;
function getStore(): DatabaseSync | null {
  if (db) return db;
  if (!existsSync(STORE_PATH)) return null;
  db = new DatabaseSync(STORE_PATH, { readOnly: true });
  return db;
}

/** The layers held, oldest first. Empty when the store has not been built. */
export function layers(): (Layer & { label: string })[] {
  const key = "gtfs-layers:layers:v1";
  const hit = cache.get(key) as (Layer & { label: string })[] | null;
  if (hit) return hit;
  const store = getStore();
  if (!store) return [];
  const rows = store
    .prepare(
      "SELECT id, label, covers_from AS coversFrom, covers_to AS coversTo FROM layers ORDER BY id",
    )
    .all() as (Layer & { label: string })[];
  cache.put(key, rows, ONE_DAY);
  return rows;
}

/** The layer describing a service date (YYYYMMDD), or null when none covers it. */
export function layerOn(date: string): (Layer & { label: string }) | null {
  return layerForDate(layers(), date) as (Layer & { label: string }) | null;
}

/** The newest layer's id — the feed currently in force. 0 when the store is empty. */
function newestLayer(): number {
  const all = layers();
  return all.length === 0 ? 0 : Math.max(...all.map((l) => l.id));
}

/** Every arc, by id. Held for the day: it is the whole store's geometry, and heavily shared. */
function arcsById(): Map<number, number[]> {
  const key = "gtfs-layers:arcs:v1";
  const hit = cache.get(key) as Map<number, number[]> | null;
  if (hit) return hit;
  const store = getStore();
  const arcs = new Map<number, number[]>();
  if (store)
    for (const row of store.prepare("SELECT id, coords FROM arcs").iterate()) {
      const r = row as { coords: string; id: number };
      arcs.set(r.id, JSON.parse(r.coords) as number[]);
    }
  cache.put(key, arcs, ONE_DAY);
  return arcs;
}

/**
 * A stored stop row in the shape /api/gtfs/stops serves.
 *
 * The store keeps the raw CSV row, where every field is a string — including the coordinates. The live
 * endpoint serves them as NUMBERS, and the map does arithmetic on them, so a string latitude places the
 * stop nowhere in particular rather than failing loudly. Empty fields are dropped rather than sent as
 * "", which is what the live payload does and what `??` fallbacks downstream expect.
 */
function normaliseStop(row: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === "") continue;
    if (key === "stop_lat" || key === "stop_lon" || key === "location_type")
      out[key] = Number(value);
    else out[key] = value;
  }
  return out;
}

export type DroppedShapeMeta = {
  direction: number;
  /** The MODE whose geometry request carries this shape — the resolved route's feed, the same value the
   *  `feeds` filter matches on. The index names it so a client holding metadata without paths knows
   *  which request would fetch them. */
  feed: string;
  /**
   * The key the client GROUPS this variant by: the STORE's geometry id, which is stable across requests
   * and across modes. Its own geometry normally, but the shared anchor of a merge group when several
   * archived runs are versions of one another — see resolveTarget.
   *
   * Stable, not a payload index, because the index request covers every mode while geometry is fetched
   * per mode: the two have to agree on what makes one variant, and a per-response index cannot.
   * The geometry to DRAW is `shapeIndex[shape_id]`, which IS a payload index and is never rewritten.
   */
  geom: number;
  headsign: string;
  /** The busiest shape of its (layer, route, direction) — this store's `shapes.is_main`. */
  isMain: boolean;
  /** main | depot | other, by the same rule ingest applies to the live feed — see classifyDropped. */
  kind: VariantKind;
  /** Drawn on the default browse map — the live feed's own rule, see canonicalLineShapes. */
  mainLine: boolean;
  /** The CURRENT shape whose variant this belongs in — an express against its all-stops run. The client
   *  adopts that shape's pattern so the two group as one row. Absent when it merges with nothing. */
  mergeWith?: string;
  route_id: string;
  trip_id: string;
  trips: number;
};

export type DroppedPayload = {
  geometries: number[][];
  metadata: Record<string, DroppedShapeMeta>;
  routes: unknown[];
  shapeIndex: Record<string, number>;
  /** Stops the current feed no longer carries — without these an archived timeline prints raw ids. */
  stops: unknown[];
};

export type LayerShapeRow = {
  direction: number;
  folder: string;
  /** The geometry it drew — the merge test has to know whether two runs use the same track. */
  geometryId: number | null;
  headsign: string;
  /** The journey of its longest-serving trip — the run that describes the shape. */
  journeyId: number;
  layerId: number;
  routeId: string;
  shapeId: string;
  trips: number;
};

/**
 * Every shape of every layer: the route and direction that ran it, how many trips did, and the journey
 * behind the longest of them.
 *
 * ALL of them, not just the ones the current feed has since dropped, because classification is relative
 * to a route's main path — and a route's main path is the one least likely to change, so it is usually
 * still being drawn today and never appears among the dropped shapes at all. Electing a "main" from the
 * dropped shapes alone crowns whatever withdrawn short working happened to run the most, which is how a
 * single Camberwell depot run came to be presented as route 70's main line.
 *
 * One 2.9s pass over 41k shapes, held for the day, rather than a lookup per shape: layer_trips is keyed
 * (layer_id, trip_id), so asking it by shape_id scans the layer — 11ms a time, and the payload needs
 * some 650 of them. MAX(calls) picks the representative: with exactly one min/max aggregate SQLite takes
 * every bare column from the row that produced it, so journeyId belongs to the longest trip. Verified
 * against the per-shape query it replaces — same journey, same call count, on every shape sampled.
 */
function layerShapes(): Map<string, LayerShapeRow> {
  const key = "gtfs-layers:layer-shapes:v1";
  const hit = cache.get(key) as Map<string, LayerShapeRow> | null;
  if (hit) return hit;
  const store = getStore();
  const out = new Map<string, LayerShapeRow>();
  if (!store) return out;
  const rows = store
    .prepare(
      `SELECT layerId, shapeId, routeId, direction, folder, headsign, journeyId, geometryId,
              COUNT(*) AS trips, MAX(calls) AS calls
         FROM (
           SELECT lt.layer_id AS layerId, lt.shape_id AS shapeId, t.route_id AS routeId,
                  COALESCE(t.direction, 0) AS direction, t.folder AS folder,
                  COALESCE(t.headsign, '') AS headsign, t.journey_id AS journeyId,
                  ls.geometry_id AS geometryId,
                  (SELECT COUNT(*) FROM journey_calls c WHERE c.journey_id = t.journey_id) AS calls
             FROM layer_trips lt
             JOIN trips t ON t.id = lt.trip
             LEFT JOIN layer_shapes ls
                    ON ls.layer_id = lt.layer_id AND ls.shape_id = lt.shape_id
            WHERE lt.shape_id IS NOT NULL AND lt.shape_id != ''
         )
        GROUP BY layerId, shapeId`,
    )
    .all() as LayerShapeRow[];
  for (const row of rows) out.set(`${row.layerId}|${row.shapeId}`, row);
  cache.put(key, out, ONE_DAY);
  return out;
}

/** The busiest shape of every (layer, route, direction) — this store's answer to ingest's `is_main`,
 *  arrived at the same way: most trips wins, over every shape the layer had. */
function layerMainShapes(): Map<string, LayerShapeRow> {
  const key = "gtfs-layers:layer-mains:v1";
  const hit = cache.get(key) as Map<string, LayerShapeRow> | null;
  if (hit) return hit;
  const best = new Map<string, LayerShapeRow>();
  for (const row of layerShapes().values()) {
    const id = `${row.layerId}|${row.routeId}|${row.direction}`;
    const held = best.get(id);
    if (!held || row.trips > held.trips) best.set(id, row);
  }
  cache.put(key, best, ONE_DAY);
  return best;
}

/** The stop_ids a journey calls at, in order. */
function journeyCalls(store: DatabaseSync, journeyId: number): string[] {
  return (
    store
      .prepare(
        "SELECT stop_id FROM journey_calls WHERE journey_id = ? ORDER BY seq",
      )
      .all(journeyId) as { stop_id: string }[]
  ).map((row) => row.stop_id);
}

/**
 * A route_id reduced to the LINE it names, so an archived id can be matched against the current feed's.
 *
 * PTV names the same line differently in different publications, and not in one way:
 *
 *   bus / regional bus   11-SK4-mjp-1        →  11-SK4-vpt-1          bare in both, version token moves
 *   V/Line regional rail 1-ABY-mjp-11        →  aus:vic:vic-01-ABY:   gains a prefix AND loses a suffix
 *   tram / metro         aus:vic:vic-03-1:   →  aus:vic:vic-03-1:     unchanged throughout
 *
 * So three normalisations, and NOT the prefix on its own — stripping that alone matches none of the
 * 1,239 archived ids the current feed does not literally contain, because the 1,059 bus ones never had
 * a prefix to strip:
 *
 *   · the prefix and its trailing colon, where present;
 *   · the FEED-VERSION token — the trailing `-mjp-11` / `-vpt-1`. The old scheme issued one route_id per
 *     timetable version, which is why 171 archived V/Line ids answer to 13 current ones;
 *   · zero-padding on the leading folder number, so `01-ABY` and `1-ABY` are one line.
 *
 * That maps 932 of the 1,239 (75%). Checked against the routes' own names rather than assumed: 737 agree
 * outright, and the other 195 differ only because PTV reformats the long name between publications
 * ("Ballarat - Melbourne Via Melton" becoming "Melbourne Via Melton", or reversing its endpoints) while
 * the line code and corridor are identical. 7 keys reach more than one current route. The 307 that do not
 * map are genuinely gone — a V/Line-typed Pakenham service, the Geelong–Apollo Bay coach.
 *
 * USED FOR MATCHING ONLY. The stored route_id is what the feed said, and stays that way: route grouping,
 * colours and the generated RouteId enum all key on it, and they should keep seeing the real thing.
 */
function routeLineKey(routeId: string): string {
  return routeId
    .replace(/^aus:vic:vic-/, "")
    .replace(/:$/, "")
    .replace(/-(?:mjp|vpt)-\d+$/, "")
    .replace(/^0+(\d)/, "$1");
}

// How far apart two runs' tracks may be and still count as the same physical path. This is
// build-skips.ts's own EPS_M, and it is here for the same reason: an express that skips a station runs
// the same rails and passes its platform, while a via-the-loop routing that happens to skip the same
// stations does not. 27 of 115 archived runs that look like expresses by their stops are caught by it.
const MERGE_PATH_METRES = 200;
const METRES_PER_DEGREE_LAT = 111_132;
const METRES_PER_DEGREE_LON = 88_000;
const GRID_METRES = 250;

/** A geometry's coordinates as [lon, lat] pairs, cached for the pass that asks repeatedly. */
function pathOfGeometry(
  store: DatabaseSync,
  geometryId: number,
  cache: Map<number, [number, number][]>,
): [number, number][] {
  const held = cache.get(geometryId);
  if (held) return held;
  const row = store
    .prepare("SELECT arc_ids FROM geometries WHERE id = ?")
    .get(geometryId) as { arc_ids: string } | undefined;
  const flat = row
    ? joinArcs(arcsById(), JSON.parse(row.arc_ids) as number[])
    : [];
  const path: [number, number][] = [];
  for (let index = 0; index < flat.length; index += 2)
    path.push([flat[index], flat[index + 1]]);
  cache.set(geometryId, path);
  return path;
}

/** Metres from a point to the segment a→b, flat-earth at Melbourne's latitude. */
function distanceToSegment(
  point: [number, number],
  a: [number, number],
  b: [number, number],
): number {
  const px = (point[0] - a[0]) * METRES_PER_DEGREE_LAT;
  const py = (point[1] - a[1]) * METRES_PER_DEGREE_LON;
  const bx = (b[0] - a[0]) * METRES_PER_DEGREE_LAT;
  const by = (b[1] - a[1]) * METRES_PER_DEGREE_LON;
  const length = bx * bx + by * by;
  const along =
    length === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / length));
  return Math.hypot(px - along * bx, py - along * by);
}

/** A path's segments bucketed into 250 m cells, so a point tests a handful rather than all of them. */
function segmentGrid(path: [number, number][]): Map<string, number[]> {
  const cells = new Map<string, number[]>();
  for (let index = 1; index < path.length; index++) {
    const [ax, ay] = path[index - 1];
    const [bx, by] = path[index];
    const x0 = Math.floor(
      (Math.min(ax, bx) * METRES_PER_DEGREE_LAT) / GRID_METRES,
    );
    const x1 = Math.floor(
      (Math.max(ax, bx) * METRES_PER_DEGREE_LAT) / GRID_METRES,
    );
    const y0 = Math.floor(
      (Math.min(ay, by) * METRES_PER_DEGREE_LON) / GRID_METRES,
    );
    const y1 = Math.floor(
      (Math.max(ay, by) * METRES_PER_DEGREE_LON) / GRID_METRES,
    );
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const cell = `${x}:${y}`;
        const held = cells.get(cell);
        if (held) held.push(index);
        else cells.set(cell, [index]);
      }
  }
  return cells;
}

/** The furthest any point of `from` sits from the path `to`, in metres. Gives up early once it is past
 *  `limit`, since every caller only wants to know which side of a threshold the answer falls on. */
function maxDeviation(
  from: [number, number][],
  to: [number, number][],
  grids: Map<[number, number][], Map<string, number[]>>,
  limit: number,
): number {
  if (from.length === 0 || to.length < 2) return Infinity;
  let grid = grids.get(to);
  if (!grid) grids.set(to, (grid = segmentGrid(to)));
  let worst = 0;
  for (const point of from) {
    const cx = Math.floor((point[0] * METRES_PER_DEGREE_LAT) / GRID_METRES);
    const cy = Math.floor((point[1] * METRES_PER_DEGREE_LON) / GRID_METRES);
    let best = Infinity;
    for (let ring = 0; ring < 400; ring++) {
      for (let x = cx - ring; x <= cx + ring; x++)
        for (let y = cy - ring; y <= cy + ring; y++) {
          if (
            ring > 0 &&
            Math.abs(x - cx) !== ring &&
            Math.abs(y - cy) !== ring
          )
            continue;
          for (const index of grid.get(`${x}:${y}`) ?? [])
            best = Math.min(
              best,
              distanceToSegment(point, to[index - 1], to[index]),
            );
        }
      if (best < Infinity && best <= ring * GRID_METRES) break;
    }
    if (best > worst) worst = best;
    if (worst > limit) return worst; // past the threshold; the exact figure does not matter
  }
  return worst;
}

/** Is `sub` an ordered subsequence of `full` — every station in order, some of `full`'s left out? */
function isSubsequence(sub: string[], full: string[]): boolean {
  let at = 0;
  for (const station of full) if (at < sub.length && sub[at] === station) at++;
  return at === sub.length;
}

/** Whether `sub` ends the way `full` does — a short working that runs the tail of the main route. */
export function isTail(sub: string[], full: string[]): boolean {
  if (sub.length === 0 || sub.length > full.length) return false;
  for (let i = 1; i <= sub.length; i++)
    if (sub[sub.length - i] !== full[full.length - i]) return false;
  return true;
}

/**
 * A dropped shape's role within its route, by the SAME rule ingest applies to the live feed
 * (scripts/ingest-gtfs.ts → classifyShapes), so an archived tram carries the same "a"/"d" suffix and the
 * same hatching as a live one. Without it every archived variant claimed to be a main route: the endpoint
 * hard-coded `isMain: true` and the client read the kind back off it, so route 70's depot run and 22
 * alternative services all rendered as the plain route number.
 *
 * The rule, in ingest's order:
 *   · the layer's busiest shape for this route+direction is `main`;
 *   · otherwise a shape whose LAST call is a tram depot is `depot`;
 *   · otherwise one whose calls end the way the main's do is a short working, promoted to `main`
 *     (it still takes the "a" suffix — `kind` and `isMain` are separate, see variantSuffix);
 *   · otherwise `other`.
 *
 * Buses skip the stop tests exactly as ingest skips them (it never reads the bus folder's stop lists), so
 * they stay main-or-other. Matching ingest matters more here than being right: the two classifications
 * sit in one list, and a bus classified more finely than its live counterpart would sort and label
 * differently for no reason a reader could see.
 */
export function classifyDropped(
  row: LayerShapeRow,
  main: LayerShapeRow | undefined,
  depots: Set<string>,
  callsOf: (row: LayerShapeRow) => string[],
): VariantKind {
  if (main && main.shapeId === row.shapeId) return "main";
  if (row.folder === BUS_FOLDER) return "other";
  const calls = callsOf(row);
  const last = calls[calls.length - 1];
  if (last && depots.has(last)) return "depot";
  if (!main) return "other";
  return isTail(calls, callsOf(main)) ? "main" : "other";
}

// Which route types get a canonical-line set, and which of those are road modes — the same two sets the
// live feed's main-line rule uses (app/api/util.ts → buildMainShapes). Kept here rather than imported
// because that module opens gtfs.sqlite at load and this one must not depend on it.
const CANONICAL_LINE_TYPES = new Set<number>([
  RouteType.UrbanRail,
  RouteType.Bus,
  RouteType.RegionalBus,
  RouteType.RegionalCoach,
  RouteType.ReplacementBus,
]);
const ROAD_TYPES = new Set<number>([
  RouteType.Bus,
  RouteType.RegionalBus,
  RouteType.RegionalCoach,
  RouteType.ReplacementBus,
]);

type StoredRoute = {
  feed: string | null;
  groupKey: string;
  routeType: number;
};

/** Every route the store holds, with the group key that collapses Victoria's split route_ids — the same
 *  union-find the client and ingest use, so a canonical set is scoped the way the live one is. */
function storedRoutes(): Map<string, StoredRoute> {
  const key = "gtfs-layers:routes:v1";
  const hit = cache.get(key) as Map<string, StoredRoute> | null;
  if (hit) return hit;
  const store = getStore();
  const out = new Map<string, StoredRoute>();
  if (!store) return out;
  const rows = store
    .prepare("SELECT route_id, route_type, feed, json FROM routes")
    .all() as {
    feed: string | null;
    json: string;
    route_id: string;
    route_type: number;
  }[];
  const groups = routeGroupKeys(
    rows.map((row) => {
      let parsed: { route_long_name?: string; route_short_name?: string } = {};
      try {
        parsed = JSON.parse(row.json) as typeof parsed;
      } catch {
        /* a route we cannot parse groups alone */
      }
      return {
        routeId: row.route_id,
        feed: row.feed ?? String(row.route_type),
        shortName: parsed.route_short_name ?? "",
        longName: parsed.route_long_name ?? "",
      };
    }),
  );
  for (const row of rows)
    out.set(row.route_id, {
      routeType: row.route_type,
      feed: row.feed,
      groupKey: groups.get(row.route_id) ?? row.route_id,
    });
  cache.put(key, out, ONE_DAY);
  return out;
}

/** stop_id → the station it belongs to, or itself when it stands alone. */
function stationOfStop(): Map<string, string> {
  const key = "gtfs-layers:stations:v1";
  const hit = cache.get(key) as Map<string, string> | null;
  if (hit) return hit;
  const store = getStore();
  const out = new Map<string, string>();
  if (!store) return out;
  for (const row of store
    .prepare("SELECT stop_id, parent_station FROM stops")
    .all() as { parent_station: string | null; stop_id: string }[])
    out.set(row.stop_id, row.parent_station || row.stop_id);
  cache.put(key, out, ONE_DAY);
  return out;
}

/**
 * The archived shapes that are drawn on the DEFAULT map, by the rule the live feed uses for its own
 * (app/api/util.ts → buildMainShapes). An archived variant is a variant: it earns a line on the browse
 * map the same way a current one does, or it does not get one.
 *
 * Per route group and direction, over the current feed's shapes AND the archived ones together — they
 * compete, because the question is whether this line shows track the map is not already drawing:
 *   · a station set that is a strict subset of another's is a short working, and is dropped;
 *   · road modes then merge variants with the same headsign and endpoints, keeping the fullest;
 *   · the busiest survivor of each set represents it.
 * A live shape winning is the normal case and means the archived one stays off the map.
 *
 * Trams are absent from CANONICAL_LINE_TYPES, exactly as in the live rule, so an archived tram draws
 * only if it is its route's is_main winner — which none of the 30 currently served are, their mains all
 * being still in service. So no archived tram line is drawn by default, and that is the correct answer:
 * a live tram alternative is not drawn either. It is in the filter list, greyed, and it draws when it is
 * selected, which is how every alternative service behaves.
 *
 * Returns the surviving STATION SETS, not the shapes that won them — keyed
 * `${routeGroup}|${direction}|${sorted stations}`. Electing a shape was wrong: the set's busiest copy is
 * often in a different layer from the copy the payload actually serves (the archive keeps the NEWEST
 * copy of a pattern, this pass picked the most-used one), and when the two disagreed nothing was drawn
 * at all. RCE's Showgrounds branch went dark that way — elected in the 14 November layer, served from
 * 13 August. A station set either earns a line on the map or it does not; which copy carries it is the
 * archive's business, not this rule's.
 *
 * ONE DIVERGENCE from the live rule, deliberate and recorded: the live version considers only all-stops
 * patterns (`skipsByPattern`), and the layered store has no skips data — that is computed by
 * build-skips.ts against the current feed. So an archived express can represent a set the live rule would
 * have passed over. It cannot cause a short working to be drawn, which is what the subset rule is for.
 */
function canonicalLineShapes(): Set<string> {
  const key = "gtfs-layers:canonical:v2";
  const hit = cache.get(key) as Set<string> | null;
  if (hit) return hit;
  const store = getStore();
  const canonical = new Set<string>();
  if (!store) return canonical;
  const routes = storedRoutes();
  const stations = stationOfStop();

  type Candidate = {
    ends: string;
    headsign: string;
    id: string;
    layerId: number;
    set: Set<string>;
    trips: number;
  };
  const stationCache = new Map<number, { ends: string; set: Set<string> }>();
  const stationsOf = (journeyId: number) => {
    let held = stationCache.get(journeyId);
    if (held === undefined) {
      const calls = journeyCalls(store, journeyId).map(
        (stopId) => stations.get(stopId) ?? stopId,
      );
      stationCache.set(
        journeyId,
        (held = {
          set: new Set(calls),
          ends: `${calls[0] ?? ""}\u001f${calls[calls.length - 1] ?? ""}`,
        }),
      );
    }
    return held;
  };

  const byGroupDirection = new Map<
    string,
    { candidates: Candidate[]; routeType: number }
  >();
  for (const row of layerShapes().values()) {
    const route = routes.get(row.routeId);
    if (!route || !CANONICAL_LINE_TYPES.has(route.routeType)) continue;
    const { set, ends } = stationsOf(row.journeyId);
    if (set.size === 0) continue;
    const groupDirection = `${route.groupKey}|${row.direction}`;
    const candidate: Candidate = {
      id: `${row.layerId}|${row.shapeId}`,
      layerId: row.layerId,
      trips: row.trips,
      headsign: row.headsign,
      set,
      ends,
    };
    const held = byGroupDirection.get(groupDirection);
    if (held) held.candidates.push(candidate);
    else
      byGroupDirection.set(groupDirection, {
        routeType: route.routeType,
        candidates: [candidate],
      });
  }

  for (const [groupDirection, { candidates, routeType }] of byGroupDirection) {
    // Drop the short workings: a station set wholly contained in a longer one adds no track.
    let kept = candidates.filter(
      (candidate) =>
        !candidates.some(
          (other) =>
            other !== candidate &&
            candidate.set.size < other.set.size &&
            [...candidate.set].every((station) => other.set.has(station)),
        ),
    );
    if (ROAD_TYPES.has(routeType)) {
      const byEnds = new Map<string, Candidate>();
      for (const candidate of kept) {
        const endsKey = `${candidate.headsign}\u001f${candidate.ends}`;
        const held = byEnds.get(endsKey);
        if (!held || candidate.set.size > held.set.size)
          byEnds.set(endsKey, candidate);
      }
      kept = [...byEnds.values()];
    }
    for (const candidate of kept)
      canonical.add(`${groupDirection}|${[...candidate.set].sort().join(",")}`);
  }
  cache.put(key, canonical, ONE_DAY);
  return canonical;
}
/**
 * Route variants an older layer had that the current feed no longer offers.
 *
 * Two tests, and a shape has to fail both to be served.
 *
 * DROPPED — the newest layer draws neither this geometry nor this shape_id.
 *
 * The geometry test is the one that matters — a path reissued under a new name is still being drawn, so
 * it is not served. The id test looks redundant and is not: the client keys every map it holds by
 * shape_id and gives the live feed priority on a collision, so a shape whose NAME the feed still carries
 * can never appear as a separate variant however different its old drawing was. Serving it anyway just
 * produced rows the client silently dropped.
 *
 * That leaves 1,675 shapes across three feeds unrepresentable: same id, redrawn path, old version gone.
 * They are real changes and mostly small — PTV moving a few vertices near a stop. Showing them would
 * mean giving archived shapes their own id space rather than borrowing the feed's, which is a bigger
 * change than this one and is not smuggled in here.
 *
 * STILL RUN — the current feed has a shape calling at the same stops, in the same order, on the same
 * route and direction. Then this is the same variant redrawn, not a variant that went away, and it is
 * not served. See stillRun below for what that costs and why the test is exact.
 *
 * The two together are what make the list mean something. Dropped alone served the main line of half the
 * tram network back as "archived" — route 70 to Waterfront City, route 19 to Flinders Street — because
 * PTV had reissued the geometry, which is not news. 326 shapes become 169, and the ones left are
 * alternatives, short workings and depot runs.
 *
 * Capped, last, at the busiest surviving shape per route+direction+layer — for RAIL only, whose variants
 * share track so the extra rows would be the same line over again. Road modes skip the cap: a bus's old
 * stopping patterns are usually different roads (see mainLine below), so capping them would throw away
 * the archive's whole point. It is a size guard and nothing more. It is not a claim that what
 * survives the cap is the main route — `kind` and `isMain` below answer that, from the layer's own shapes
 * (see layerMainShapes), and the one that survives here is routinely an alternative or a depot run.
 * Running it AFTER the duplicate test is what lets route 75's Camberwell depot run appear at all: it had
 * been losing the slot to a redrawn main line that should never have been in the running.
 */
export function droppedShapes(
  options: { busiestOnly?: boolean; feeds?: readonly string[] } = {},
): DroppedPayload | null {
  const { feeds, busiestOnly = true } = options;
  const scope = `${feeds ? [...feeds].sort().join(".") : "all"}:${busiestOnly ? "busiest" : "all"}`;
  // v22: the payload keys are words (geometries / shapeIndex / metadata).
  const key = `gtfs-layers:dropped:v22:${scope}`;
  const hit = cache.get(key) as DroppedPayload | null;
  if (hit) return hit;
  const store = getStore();
  const newest = newestLayer();
  if (!store || newest === 0) return null;

  // One row per (layer, shape): what it was, how many trips ran it, and which geometry it drew. Ordered
  // oldest-first so a shape seen in several layers is described by the most recent one that had it.
  const rows = store
    .prepare(
      `SELECT ls.layer_id AS layerId, ls.shape_id AS shapeId, ls.geometry_id AS geomId,
              t.route_id AS routeId, t.direction AS direction, t.headsign AS headsign,
              MIN(lt.trip_id) AS tripId, COUNT(*) AS trips, r.feed AS feed
         FROM layer_shapes ls
         JOIN layer_trips lt ON lt.layer_id = ls.layer_id AND lt.shape_id = ls.shape_id
         JOIN trips t ON t.id = lt.trip
         JOIN routes r ON r.route_id = t.route_id
        WHERE ls.layer_id < ?
          AND ls.geometry_id NOT IN (SELECT geometry_id FROM layer_shapes WHERE layer_id = ?)
          AND ls.shape_id NOT IN (SELECT shape_id FROM layer_shapes WHERE layer_id = ?)
        GROUP BY ls.layer_id, ls.shape_id
        ORDER BY ls.layer_id`,
    )
    .all(newest, newest, newest) as {
    direction: number | null;
    feed: string | null;
    geomId: number;
    headsign: string | null;
    layerId: number;
    routeId: string;
    shapeId: string;
    tripId: string;
    trips: number;
  }[];

  // Classification inputs, resolved once for the whole payload. `callsOf` is lazy and memoised: only a
  // shape that reaches the stop tests is read, and a layer's main shape is asked for again by every
  // dropped shape of its route and direction.
  const shapesOfLayer = layerShapes();
  const mains = layerMainShapes();
  const canonical = canonicalLineShapes();
  const routes = storedRoutes();
  const depots = depotStopIds();

  /**
   * An archived route_id → the id the CURRENT feed calls that line, where it still names it at all.
   *
   * The client looks a variant's route up by route_id to get its row, its colour and its icon, so an
   * archived shape carrying `1-ABY-mjp-11` landed in a different row from the live `aus:vic:vic-01-ABY:`
   * — and V/Line's regional-train list showed 23 rows where 13 routes run, ten of them archive-only
   * duplicates of a route sitting right above. Matching the two ids was not enough on its own: the
   * archive's own tests were using routeLineKey, but the filter groups by routeGroupKeys (feed + names,
   * unioned with the route_id body), and neither half joins these — the old ids carry no short name and
   * a long name written the other way round ("Melbourne - Albury" against "Albury - Melbourne"), while
   * routeIdBody's `<digits>-` prefix rule does not match the `aus:vic:vic-` form at all.
   *
   * Resolved HERE rather than by widening routeIdBody, which is shared with the live feed's grouping and
   * cannot take a version-stripping rule safely: `6-13-vpt-1` and `7-13-vpt-1` would both reduce to "13"
   * and merge two different towns' route 13. This map only ever affects archived shapes.
   *
   * A key that reaches more than one current route is left alone — a duplicate row is a smaller problem
   * than filing a variant under the wrong route.
   */
  const currentIdOf = new Map<string, string>();
  {
    const byLine = new Map<string, string[]>();
    for (const row of shapesOfLayer.values()) {
      if (row.layerId !== newest) continue;
      const line = routeLineKey(row.routeId);
      const held = byLine.get(line);
      if (held) {
        if (!held.includes(row.routeId)) held.push(row.routeId);
      } else byLine.set(line, [row.routeId]);
    }
    for (const row of shapesOfLayer.values()) {
      if (row.layerId === newest) continue;
      const hits = byLine.get(routeLineKey(row.routeId));
      if (hits?.length === 1 && hits[0] !== row.routeId)
        currentIdOf.set(row.routeId, hits[0]);
    }
  }
  const callsCache = new Map<number, string[]>();
  const callsOf = (row: LayerShapeRow) => {
    let held = callsCache.get(row.journeyId);
    if (held === undefined)
      callsCache.set(
        row.journeyId,
        (held = journeyCalls(store, row.journeyId)),
      );
    return held;
  };

  /**
   * Is this dropped shape just an older DRAWING of a variant the current feed still runs?
   *
   * A variant is its stopping pattern. PTV redraws geometry constantly — a few vertices moved near a
   * stop, a shape_id reissued — and none of that is a change to the service: the same stops in the same
   * order, on the same route, in the same direction, is the same variant however the line was traced.
   * So when the current feed has a shape with that exact sequence, the archived one has nothing to say
   * and is not served. 199 of 326 archived shapes go this way, 31 of the 55 tram ones.
   *
   * Compared by STATION, not by stop: where a stop has a parent station the parent is used, which is the
   * same key the client's variant grouping uses (see parentGroup in app/lib/variants.ts) and so the same
   * definition of "the same variant" the rest of the app already runs on. Sandringham is why — its three
   * archived variants differ from live ones by a single stop_id, the Flinders Street platform (12202 vs
   * 12205), which is the platform a train was booked onto and not a change to the line. Only rail has
   * parent stations at all: trams, buses and coaches have none in this data, so for them the station
   * sequence IS the stop sequence and nothing about them changes.
   *
   * EXACT, deliberately. The sequences match or they do not — there is no tolerance here and no
   * geometric comparison, because a threshold ("close enough") is a judgement about how different two
   * paths have to be before they are different, and that is not a judgement this should be making.
   *
   * What it costs: 34 of them serve identical stops along a materially different path, and their old
   * alignment is no longer drawn. They are regional coaches and the Werribee rail-replacement bus, where
   * the road moved but the towns did not — the largest is a Traralgon coach 2.1 km off its current route.
   * Trams lose nothing: every hidden tram shape is within 25 m of the live path it duplicates, which is
   * what "PTV redrew it" looks like.
   */
  /**
   * The current feed's shapes, by line — WITHOUT direction.
   *
   * direction_id is the feed's own bookkeeping and it has been reassigned: 112 archived ABY runs match a
   * current sequence exactly while carrying the opposite direction_id, because the old feeds called
   * Albury → Southern Cross direction 0 and today's calls it 1. Keying on it meant every one of those
   * runs looked like a variant the feed had dropped, and V/Line's list filled up with inbound copies of
   * outbound services.
   *
   * Safe to drop because the STOP SEQUENCE is ordered, so it already carries the direction: the two legs
   * of a route are reverses of each other and can never match. Nothing is being loosened here — the same
   * exact comparison is simply no longer gated on a label the publisher is free to swap.
   */
  const liveByRoute = new Map<string, LayerShapeRow[]>();
  for (const row of shapesOfLayer.values()) {
    if (row.layerId !== newest) continue;
    const key = routeLineKey(row.routeId);
    const held = liveByRoute.get(key);
    if (held) held.push(row);
    else liveByRoute.set(key, [row]);
  }
  const stations = stationOfStop();
  const sequenceCache = new Map<number, string>();
  const sequenceOf = (row: LayerShapeRow) => {
    let held = sequenceCache.get(row.journeyId);
    if (held === undefined)
      sequenceCache.set(
        row.journeyId,
        (held = callsOf(row)
          .map((stopId) => stations.get(stopId) ?? stopId)
          .join("\u001f")),
      );
    return held;
  };
  const stillRun = (row: LayerShapeRow) => {
    const sequence = sequenceOf(row);
    if (sequence === "") return false; // nothing to compare is not a match
    const live = liveByRoute.get(routeLineKey(row.routeId));
    return !!live?.some((candidate) => sequenceOf(candidate) === sequence);
  };

  /**
   * The CURRENT shape whose variant an archived one belongs in, or null.
   *
   * This is build-skips.ts's merge rule, expressed against the layered store. Live-side it groups
   * patterns by (headsign, full physical path), where the full path is the stopped stations with the
   * skipped ones reinserted — and an express's full path IS the all-stops run's, which is the whole
   * point of reinserting them. So the same question can be asked directly, without rebuilding the
   * station graph the live version needs to discover its skip edges:
   *
   *   · the same route line, and the same headsign;
   *   · the archived run's stations are an ordered SUBSEQUENCE of the current run's, same first and
   *     last — which is what "stops at a subset of the same places, in the same order" means;
   *   · and the two run the same track, within MERGE_PATH_METRES.
   *
   * The last test is not decoration. 115 archived runs pass the stop tests and 27 of those are a
   * different routing that merely happens to skip the same stations — a via-the-loop against a direct
   * run. build-skips has EPS_M for exactly this and rejects them the same way.
   *
   * What the client does with it: it adopts the target's pattern (see useShapeArchive), so the archived
   * express lands in the live variant's row rather than beside it. That row is then not greyed, which is
   * right — the service still runs, and this is an older drawing of it.
   */
  /**
   * The merge pass: which CURRENT variant an archived shape belongs in.
   *
   * This is build-skips.ts's merge rule, expressed against the layered store. Live-side it groups
   * patterns by (headsign, full physical path), where the full path is the stopped stations with the
   * skipped ones reinserted — and an express's full path IS the all-stops run's, which is the whole
   * point of reinserting them. So the same question can be asked directly, without rebuilding the
   * station graph the live version needs in order to discover its skip edges:
   *
   *   · the same route line, and the same headsign;
   *   · the archived run's stations are an ordered SUBSEQUENCE of the current run's, same first and
   *     last — which is what "stops at a subset of the same places, in the same order" means;
   *   · and the two run the same track, within MERGE_PATH_METRES.
   *
   * The last test is not decoration. 115 archived runs pass the stop tests and 27 of those are a
   * different routing that merely happens to skip the same stations — a via-the-loop against a direct
   * run. build-skips has EPS_M for exactly this and rejects them the same way.
   *
   * What the client does with it: it adopts the target's pattern (see adoptMergeTargets), so the archived
   * express lands in the live variant's row rather than beside it. That row is then not greyed, which is
   * right — the service still runs, and this is an older drawing of it.
   */
  const liveByLine = new Map<string, LayerShapeRow[]>();
  for (const row of shapesOfLayer.values()) {
    if (row.layerId !== newest) continue;
    const line = routeLineKey(row.routeId);
    const held = liveByLine.get(line);
    if (held) held.push(row);
    else liveByLine.set(line, [row]);
  }
  const stationListCache = new Map<number, string[]>();
  const stationsOf = (row: LayerShapeRow) => {
    let held = stationListCache.get(row.journeyId);
    if (held === undefined)
      stationListCache.set(
        row.journeyId,
        (held = callsOf(row).map((stopId) => stations.get(stopId) ?? stopId)),
      );
    return held;
  };
  const mergeGeometry = new Map<number, [number, number][]>();
  const mergeGrids = new Map<[number, number][], Map<string, number[]>>();
  const sameTrack = (a: LayerShapeRow, b: LayerShapeRow) => {
    if (a.geometryId == null || b.geometryId == null) return false;
    if (a.geometryId === b.geometryId) return true;
    const pathA = pathOfGeometry(store, a.geometryId, mergeGeometry);
    const pathB = pathOfGeometry(store, b.geometryId, mergeGeometry);
    return (
      maxDeviation(pathA, pathB, mergeGrids, MERGE_PATH_METRES) <=
        MERGE_PATH_METRES &&
      maxDeviation(pathB, pathA, mergeGrids, MERGE_PATH_METRES) <=
        MERGE_PATH_METRES
    );
  };
  /**
   * Which way a run is actually going, by the CURRENT feed's convention.
   *
   * direction_id is the publisher's own label and it has been reassigned: for Bairnsdale the March 2025
   * feed calls Sale → Southern Cross direction 0 while today's calls the opposite direction 0. Matching
   * already ignores it (see liveByRoute), but the filter list files a row into Outbound or Inbound
   * straight from this number — so archived Bairnsdale-bound runs were appearing under Inbound and
   * Melbourne-bound ones under Outbound. The row was right; the heading above it was backwards.
   *
   * Read off the ENDPOINTS instead, which are a fact about the run rather than a label: the current feed
   * says which of its directions goes from here to there, and an archived run going the same way is
   * going the same way whatever its own feed called it. Falls back to the last station alone (a terminus
   * usually belongs to one direction), and then to the archived label when the feed no longer runs the
   * route at all and has no convention left to borrow.
   */
  const dirByEnds = new Map<string, Map<number, number>>();
  const dirByLast = new Map<string, Map<number, number>>();
  const bump = (
    map: Map<string, Map<number, number>>,
    key: string,
    dir: number,
  ) => {
    const held = map.get(key) ?? map.set(key, new Map()).get(key)!;
    held.set(dir, (held.get(dir) ?? 0) + 1);
  };
  const pick = (map: Map<string, Map<number, number>>, key: string) => {
    const counts = map.get(key);
    if (!counts) return null;
    let best: number | null = null;
    let most = -1;
    for (const [dir, count] of counts)
      if (count > most) {
        most = count;
        best = dir;
      }
    return best;
  };
  for (const row of shapesOfLayer.values()) {
    if (row.layerId !== newest) continue;
    const path = stationsOf(row);
    if (path.length < 2) continue;
    const line = routeLineKey(row.routeId);
    bump(
      dirByEnds,
      `${line}|${path[0]}|${path[path.length - 1]}`,
      row.direction,
    );
    bump(dirByLast, `${line}|${path[path.length - 1]}`, row.direction);
  }
  /** The answer the endpoints give, or null when the current feed no longer goes there. */
  const directionFromEnds = (row: LayerShapeRow): number | null => {
    const path = stationsOf(row);
    if (path.length < 2) return null;
    const line = routeLineKey(row.routeId);
    return (
      pick(dirByEnds, `${line}|${path[0]}|${path[path.length - 1]}`) ??
      pick(dirByLast, `${line}|${path[path.length - 1]}`)
    );
  };

  /**
   * Whether a line's archived labels run OPPOSITE to the current feed's, decided once per line from the
   * archived runs whose endpoints the feed still recognises.
   *
   * Needed because the endpoints cannot answer for every run: Bairnsdale's archived Southern Cross → Sale
   * run terminates where nothing terminates today, so there is no current convention to read off it, and
   * falling back to its own label put an outbound service under Inbound. But its NEIGHBOURS in the same
   * feed do resolve, and they agree the labels are reversed — so that verdict carries to the rest.
   *
   * Decided per (LAYER, line), because the reversal belongs to the publication rather than the route.
   * Measured on Bairnsdale: the March 2025 feed ends its direction 0 at Southern Cross 33 times, while
   * every feed after it ends direction 0 at Bairnsdale. Pooling the archive's layers let those six
   * later feeds outvote the one that was actually inverted, and the runs needing the answer most got
   * the wrong one.
   */
  const feedFlipped = new Map<string, boolean>();
  {
    const tally = new Map<string, { agree: number; differ: number }>();
    for (const row of shapesOfLayer.values()) {
      if (row.layerId === newest) continue;
      const found = directionFromEnds(row);
      if (found === null) continue;
      const key = `${row.layerId}|${routeLineKey(row.routeId)}`;
      const held =
        tally.get(key) ?? tally.set(key, { agree: 0, differ: 0 }).get(key)!;
      if (found === row.direction) held.agree++;
      else held.differ++;
    }
    for (const [key, counts] of tally)
      feedFlipped.set(key, counts.differ > counts.agree);
  }

  const directionOf = (row: LayerShapeRow): number => {
    const found = directionFromEnds(row);
    if (found !== null) return found;
    // No shared terminus to read: follow this feed's verdict for the line, else its own label.
    return feedFlipped.get(`${row.layerId}|${routeLineKey(row.routeId)}`)
      ? row.direction === 0
        ? 1
        : 0
      : row.direction;
  };

  /**
   * The run this one is an express OF, current or archived.
   *
   * Candidates are the current feed's runs FIRST and then the archive's, because a row attached to a
   * service that still operates is worth more than one attached to another withdrawn variant. Archived
   * candidates are needed at all because an express's all-stops counterpart can itself be withdrawn:
   * Bairnsdale had three archived "Melbourne" expresses, one of which found a live superset while the
   * other two are subsequences only of OTHER archived runs, so they stood alone as duplicate rows.
   *
   * Called only for shapes the payload actually carries — a few thousand fewer than every archived shape
   * in the store, and the geometry test is reached by barely a hundred of them.
   */
  const archivedByLine = new Map<string, LayerShapeRow[]>();
  for (const row of shapesOfLayer.values()) {
    if (row.layerId === newest) continue;
    const line = routeLineKey(row.routeId);
    const held = archivedByLine.get(line);
    if (held) held.push(row);
    else archivedByLine.set(line, [row]);
  }
  const mergeTargetFor = (
    row: LayerShapeRow,
  ): { live: boolean; row: LayerShapeRow } | null => {
    const mine = stationsOf(row);
    if (mine.length < 2) return null;
    const line = routeLineKey(row.routeId);
    for (const [candidates, live] of [
      [liveByLine.get(line) ?? [], true],
      [archivedByLine.get(line) ?? [], false],
    ] as const) {
      for (const other of candidates) {
        if (other.shapeId === row.shapeId && other.layerId === row.layerId)
          continue;
        if (other.headsign !== row.headsign) continue;
        const theirs = stationsOf(other);
        if (theirs.length <= mine.length) continue;
        if (theirs[0] !== mine[0]) continue;
        if (theirs[theirs.length - 1] !== mine[mine.length - 1]) continue;
        if (!isSubsequence(mine, theirs)) continue;
        if (!sameTrack(row, other)) continue;
        return { row: other, live };
      }
    }
    return null;
  };

  const wanted = feeds?.length ? new Set(feeds) : null;
  // Dropped shapes worth serving: the feed's own, and not a redrawing of something it still runs.
  // Filtered BEFORE the size cap below, not after — the cap keeps one shape per route and direction, so
  // running it first would let a duplicate win the slot and hide the genuinely changed variant behind it.
  const candidates = rows.filter((row) => {
    // Narrowed by the mode of the route the client will FILE this under, which is the resolved one. The
    // old feeds type V/Line coach routes as plain buses, so filtering on the archived route's own feed
    // delivered coach variants to a Bus request and withheld them from a Coach one — the shape would
    // render under a coach route the caller had not asked about, or not arrive when it had.
    const routeId = currentIdOf.get(row.routeId) ?? row.routeId;
    const feed = routes.get(routeId)?.feed ?? row.feed;
    if (wanted && !wanted.has(feed ?? "")) return false;
    const shape = shapesOfLayer.get(`${row.layerId}|${row.shapeId}`);
    return !shape || !stillRun(shape);
  });

  /**
   * One row per VARIANT, not per week.
   *
   * The same withdrawn variant usually survives in several consecutive feeds, and until now each one
   * became its own row: route 75's Camberwell depot run appeared twice, from 18 June and 13 August, with
   * byte-identical stop sequences and nothing to tell them apart but a geometry the feed had nudged. The
   * cap could not collapse them because its key includes the layer.
   *
   * Keyed on the same station sequence `stillRun` compares against the live feed, so "the same variant"
   * means one thing throughout this file. The NEWEST layer's copy wins: it is the last drawing PTV made
   * of the path before dropping it, which is the one worth showing.
   *
   * 523 of 3,462 shapes collapse — regional coach 304, replacement bus 89, tram 32, metro 30.
   */
  const newestOfPattern = new Map<string, (typeof rows)[number]>();
  const unkeyed: (typeof rows)[number][] = [];
  for (const row of candidates) {
    const shape = shapesOfLayer.get(`${row.layerId}|${row.shapeId}`);
    const sequence = shape ? sequenceOf(shape) : "";
    if (!sequence) {
      unkeyed.push(row); // no stops recorded — nothing to match it on, so it stands alone
      continue;
    }
    // No direction here either: the sequence carries it, and two feeds can label the same run
    // differently — see liveByRoute.
    const key = `${routeLineKey(row.routeId)}|${sequence}`;
    const held = newestOfPattern.get(key);
    if (!held || row.layerId > held.layerId) newestOfPattern.set(key, row);
  }
  const distinct = [...newestOfPattern.values(), ...unkeyed];

  // The size cap: one dropped shape per route, direction and layer, the busiest of them.
  const busiest = new Map<string, (typeof rows)[number]>();
  const uncapped: (typeof rows)[number][] = [];
  for (const row of distinct) {
    // ROAD MODES are exempt from the cap. The cap keeps one shape per route and direction, which for a
    // bus throws away the thing that makes the archive worth reading: a route's several old stopping
    // patterns are several different roads, not several drawings of one. Keeping the busiest of them
    // picks by trip count, which has nothing to do with which alignment is interesting. 117 more shapes,
    // 33 more distinct lines. Rail keeps the cap — its variants share track, so the extra rows would be
    // the same line over and over.
    if (ROAD_TYPES.has(routes.get(row.routeId)?.routeType ?? -1)) {
      uncapped.push(row);
      continue;
    }
    const key = `${row.layerId}|${row.routeId}|${row.direction ?? ""}`;
    const held = busiest.get(key);
    if (!held || row.trips > held.trips) busiest.set(key, row);
  }
  const chosen = busiestOnly ? [...busiest.values(), ...uncapped] : distinct;

  const arcs = arcsById();
  const arcIdsOf = store.prepare("SELECT arc_ids FROM geometries WHERE id = ?");
  const geometries: number[][] = [];
  const shapeIndex: Record<string, number> = {};
  const metadata: Record<string, DroppedShapeMeta> = {};
  const indexByGeom = new Map<number, number>();
  const used = new Set<string>();

  /** A geometry's index in `geometries`, materialising it on first ask. Null when it cannot be drawn. */
  const indexOfGeometry = (geometryId: number): number | null => {
    const held = indexByGeom.get(geometryId);
    if (held !== undefined) return held;
    const row = arcIdsOf.get(geometryId) as { arc_ids: string } | undefined;
    if (!row) return null;
    const coords = joinArcs(arcs, JSON.parse(row.arc_ids) as number[]);
    if (coords.length < 4) return null;
    const index = geometries.length;
    geometries.push(coords);
    indexByGeom.set(geometryId, index);
    return index;
  };

  /**
   * The merge target, followed to the end of its chain.
   *
   * A ⊂ B ⊂ C happens — each step adds stops, so the chain cannot loop — and leaving A pointing at B
   * would split one variant across two rows. Followed until it reaches a run the current feed still
   * operates, which is the answer worth having, or the fullest archived run when it does not.
   */
  const targetMemo = new Map<
    string,
    { live: boolean; row: LayerShapeRow } | null
  >();
  const resolveTarget = (
    row: LayerShapeRow,
  ): { live: boolean; row: LayerShapeRow } | null => {
    const key = `${row.layerId}|${row.shapeId}`;
    const seen = targetMemo.get(key);
    if (seen !== undefined) return seen;
    targetMemo.set(key, null); // guard, in case the data ever does contain a loop
    let target = mergeTargetFor(row);
    if (target && !target.live) target = resolveTarget(target.row) ?? target;
    targetMemo.set(key, target);
    return target;
  };

  for (const row of chosen) {
    const index = indexOfGeometry(row.geomId);
    if (index === null) continue;
    const shape = shapesOfLayer.get(`${row.layerId}|${row.shapeId}`);
    // Where this row belongs. A live target is reported as `mergeWith` and the client adopts that
    // variant's pattern. An ARCHIVED target cannot be adopted that way — it has no pattern of its own —
    // so the group is anchored on its GEOMETRY index instead, which is the key the client already
    // groups archived variants by: every member reporting the same anchor becomes one row.
    const target = shape ? resolveTarget(shape) : null;
    const mergeWith = target?.live ? target.row.shapeId : undefined;
    const anchor =
      target && !target.live && target.row.geometryId != null
        ? target.row.geometryId
        : row.geomId;
    const main = mains.get(
      `${row.layerId}|${row.routeId}|${row.direction ?? 0}`,
    );
    // The route icon's suffix asks "is this the main route", and the answer has to be about the network
    // as it stands. A shape that was route 82's busiest in March 2025 is not route 82's main line now —
    // the current feed's is — so presenting it unsuffixed put a withdrawn variant on equal footing with
    // the route it was replaced by. It is the main only when the feed has stopped running this route in
    // this direction altogether, which is the case for a genuinely withdrawn route.
    //
    // `kind` is left alone: that is a statement about the variant within its own feed, and the depot
    // test in particular has to keep working (see classifyDropped). The two combine in variantSuffix,
    // where isMain=false turns kind "main" into an "a" and kind "depot" into a "d".
    const stillRunsThisRoute =
      (liveByRoute.get(routeLineKey(row.routeId))?.length ?? 0) > 0;
    const isMain = !stillRunsThisRoute && main?.shapeId === row.shapeId;
    // Asked by STATION SET, not by shape id — see canonicalLineShapes.
    const stationSet = shape
      ? [
          ...new Set(
            callsOf(shape).map((stopId) => stations.get(stopId) ?? stopId),
          ),
        ]
          .sort()
          .join(",")
      : "";
    const isCanonical =
      stationSet !== "" &&
      canonical.has(
        `${routes.get(row.routeId)?.groupKey ?? row.routeId}|${row.direction ?? 0}|${stationSet}`,
      );
    const routeType = routes.get(row.routeId)?.routeType ?? -1;
    // The line's CURRENT name where the feed still has one, so the variant lands in the live route's row.
    const routeId = currentIdOf.get(row.routeId) ?? row.routeId;
    shapeIndex[row.shapeId] = index;
    metadata[row.shapeId] = {
      route_id: routeId,
      feed: routes.get(routeId)?.feed ?? row.feed ?? "",
      geom: anchor,
      direction: shape ? directionOf(shape) : (row.direction ?? 0),
      headsign: row.headsign ?? "",
      isMain,
      // Drawn on the default browse map or not, by the live feed's own rule — see canonicalLineShapes.
      // Road modes take the canonical set ALONE (their most-served pattern is routinely a short working,
      // so re-adding is_main would contradict the subset rule that just dropped it); everything else
      // takes is_main or canonical, which for a tram means is_main, there being no canonical tram set.
      // Drawn on the default browse map or not.
      //
      // ROAD MODES draw every archived variant they serve. The canonical set that governs a LIVE bus
      // drops a stopping pattern whose stops are a subset of a fuller run's, on the grounds that the
      // fuller run already covers the ground — and for a bus that reasoning does not hold. A bus that
      // skips a stop can leave the road to do it: of 96 archived road variants that skip stops a current
      // variant makes, 75 take a materially different path and 57 of those are more than 500 m off it.
      // Applying the subset rule to them would hide a road the network no longer uses, which is the one
      // thing the archive exists to show. Only ARCHIVED shapes are exempt; the live canonical set is
      // untouched, so a current bus still renders exactly as it did.
      //
      // Everything else keeps the live rule — is_main or canonical — which for a tram means is_main,
      // there being no canonical tram set.
      mainLine: ROAD_TYPES.has(routeType) ? true : isMain || isCanonical,
      // "other" when the shape is somehow absent from the layer table this payload was built from —
      // the neutral answer, and the one the live feed gives an unclassifiable shape.
      kind: shape ? classifyDropped(shape, main, depots, callsOf) : "other",
      ...(mergeWith ? { mergeWith } : {}),
      trips: row.trips,
      trip_id: row.tripId,
    };
    // Only routes the client cannot already have. A resolved id is one the live feed still ships, so its
    // Route is already in the live map and sending the archived copy would only shadow it.
    if (routeId === row.routeId) used.add(routeId);
  }

  const routeRows: unknown[] = [];
  for (const row of store
    .prepare("SELECT route_id, json FROM routes")
    .all() as { json: string; route_id: string }[]) {
    if (!used.has(row.route_id)) continue;
    try {
      const raw = JSON.parse(row.json) as {
        agency_id?: string;
        feed?: string;
        route_color: string;
        route_id: string;
        route_long_name?: string;
        route_short_name?: string;
        route_text_color: string;
        route_type: number;
      };
      // The app's own Route shape, as /api/routes serves it — an archived route is a route, and the
      // client holds one kind of them.
      routeRows.push({
        id: raw.route_id,
        type: raw.route_type,
        color: raw.route_color,
        textColor: raw.route_text_color,
        hasShape: true,
        ...(raw.route_short_name != null
          ? { shortName: raw.route_short_name }
          : {}),
        ...(raw.route_long_name != null
          ? { longName: raw.route_long_name }
          : {}),
        ...(raw.feed != null ? { feed: raw.feed } : {}),
        ...(raw.agency_id != null ? { agencyId: raw.agency_id } : {}),
      });
    } catch {
      /* a route we cannot parse is one we cannot draw */
    }
  }

  // Stops the newest layer has dropped. An archived journey can call at one — the 27 August feed had
  // Showgrounds Station (15526) and the current one does not — and the client resolves names and
  // coordinates from the live stop map, so without these the timeline prints "stop 15526" and the map
  // has nothing to place. 43 of them across three feeds, so they are sent whole rather than filtered to
  // the shapes in this payload: a stop is cheap and the timeline may ask for any of them.
  //
  // `modes` is what makes them DRAW rather than merely resolve. The map builds one stop feature per mode
  // (buildStopFeatures) and skips a stop whose mode list is empty — an explicitly-empty list means
  // nothing serves it — so a raw stops.txt row, which carries no such field, was named correctly in the
  // timeline and then silently dropped from the map. Derived rather than assumed: the modes of the
  // routes whose trips actually call there, which is what the live feed's own `modes` records.
  const modesOf = store.prepare(
    `SELECT DISTINCT r.feed AS feed
       FROM journey_calls c
       JOIN trips t ON t.journey_id = c.journey_id
       JOIN routes r ON r.route_id = t.route_id
      WHERE c.stop_id = ?`,
  );
  const stops: unknown[] = [];
  for (const row of store
    .prepare("SELECT stop_id, json FROM stops WHERE last_layer < ?")
    .all(newest) as { json: string; stop_id: string }[]) {
    try {
      const stop = normaliseStop(
        JSON.parse(row.json) as Record<string, string>,
      );
      stop.modes = (modesOf.all(row.stop_id) as { feed: string | null }[])
        .map((mode) => mode.feed)
        .filter((feed): feed is string => !!feed);
      stops.push(stop);
    } catch {
      /* a stop we cannot parse is one we cannot place */
    }
  }

  const payload: DroppedPayload = {
    geometries,
    shapeIndex,
    metadata,
    routes: routeRows,
    stops,
  };
  cache.put(key, payload, ONE_DAY);
  return payload;
}

/**
 * The stops a dropped shape called at, as the timeline's StopTime rows.
 *
 * This is what the shape archive could never do: it kept geometry alone, so an archived variant opened
 * to an empty timeline. The layered store holds the journey behind every trip of every layer, so the
 * stops — and their times — come back with it.
 *
 * The representative trip is the one with the most calls, matching what a variant means: if the shape
 * was run by a short working and a full-length one, the full-length one describes the line.
 */
export function droppedShapeStops(
  shapeIds: string[],
): { stop_id: string; stop_sequence: number; trip_id: string }[] {
  const store = getStore();
  if (!store || shapeIds.length === 0) return [];
  const lookup = store.prepare(
    `SELECT lt.trip_id AS tripId, t.journey_id AS journeyId,
            (SELECT COUNT(*) FROM journey_calls c WHERE c.journey_id = t.journey_id) AS calls
       FROM layer_shapes ls
       JOIN layer_trips lt ON lt.layer_id = ls.layer_id AND lt.shape_id = ls.shape_id
       JOIN trips t ON t.id = lt.trip
      WHERE ls.shape_id = ?
      ORDER BY calls DESC LIMIT 1`,
  );
  const callsOf = store.prepare(
    "SELECT stop_id, seq FROM journey_calls WHERE journey_id = ? ORDER BY seq",
  );
  const out: { stop_id: string; stop_sequence: number; trip_id: string }[] = [];
  for (const shapeId of shapeIds) {
    const trip = lookup.get(shapeId) as
      { journeyId: number; tripId: string } | undefined;
    if (!trip) continue;
    for (const row of callsOf.all(trip.journeyId) as {
      seq: number;
      stop_id: string;
    }[])
      out.push({
        stop_id: row.stop_id,
        stop_sequence: row.seq,
        trip_id: trip.tripId,
      });
  }
  return out;
}

/**
 * One archived trip's stops, with its times — for the timeline of a selected archived variant.
 *
 * The variant list hands the panel a representative TRIP, not a shape, so this is the lookup the
 * timeline actually makes. gtfs.sqlite has no stop_times for a trip the current feed has dropped; the
 * layered store has the journey behind every trip of every kept feed.
 *
 * Times come back as GTFS clock strings because that is what the live path returns and what the
 * timeline parses. Seconds past the service day are converted back, so 25:10 stays 25:10 rather than
 * wrapping to 01:10 and sorting to the front of the run.
 */
export function droppedTripStops(tripId: string): {
  arrival_time: string | null;
  departure_time: string | null;
  stop_id: string;
  stop_sequence: number;
  trip_id: string;
}[] {
  const store = getStore();
  if (!store) return [];
  const trip = store
    .prepare(
      `SELECT t.journey_id AS journeyId FROM layer_trips lt JOIN trips t ON t.id = lt.trip
        WHERE lt.trip_id = ? LIMIT 1`,
    )
    .get(tripId) as { journeyId: number } | undefined;
  if (!trip) return [];
  const clock = (seconds: number | null) => {
    if (seconds == null) return null;
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };
  return (
    store
      .prepare(
        "SELECT stop_id, seq, arrival, departure FROM journey_calls WHERE journey_id = ? ORDER BY seq",
      )
      .all(trip.journeyId) as {
      arrival: number | null;
      departure: number | null;
      seq: number;
      stop_id: string;
    }[]
  ).map((row) => ({
    trip_id: tripId,
    stop_id: row.stop_id,
    stop_sequence: row.seq,
    arrival_time: clock(row.arrival),
    departure_time: clock(row.departure),
  }));
}
