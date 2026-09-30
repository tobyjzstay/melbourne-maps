// Offline builder for the train-station → route-badge mapping. TramTracker's stop info
// lists a stop's connecting train stations by name (e.g. "Flagstaff Station"); to render
// them as interchange route badges we need the GTFS train routes that actually serve each
// station, and the station's own GTFS id so the panel can badge the station itself. This derives that by inverting the train routes' stop lists (metro route_type
// 400 + V/Line route_type 2, excluding replacement buses), matching each connecting-train
// name to the GTFS stop by a normalised comparison, and writing the result as a hand-
// editable mapping. Names the match misses (e.g. Metro Tunnel stations not yet in the
// GTFS) are written as `[]  // CHECK` for a manual fill.
//
//   pnpm run generate:stations
import { DB_PATH, TRAM_STOP_INFO_PATH } from "@/app/api/gtfs-data";
import { Feed } from "@/types/feed";
import { RouteId } from "@/generated/route-ids";
import { StationId } from "@/generated/station-ids";
import { stationKey } from "@/app/lib/stop-name";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import zlib from "node:zlib";

// route_id value → its RouteId enum key (e.g. "aus:vic:vic-02-ALM:" → "ROUTE_02_ALM"),
// so the generated file references RouteId members like night-routes.ts does.
const ROUTE_KEY_BY_ID = new Map<string, string>(
  Object.entries(RouteId).map(([k, v]) => [v, k]),
);

const STATION_KEY_BY_ID = new Map<string, string>(
  Object.entries(StationId).map(([k, v]) => [v, k]),
);

// Written into app/lib beside route-ids.ts, whose RouteId it imports — the two are generated from the
// same GTFS store, so they are regenerated (and committed) together whenever the feed is re-ingested.
const OUT_PATH = "generated/stations.ts";

// Normalise a station name for matching: drop the "Railway Station"/"Station" suffix and
// all non-alphanumerics (so "Glen Huntly", "Glenhuntly Station" and "GLENHUNTLY" agree).
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/railway station|station|\brail\b/g, "")
    .replace(/[^a-z0-9]+/g, "");

async function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });

  // normalised station name → the train route_ids serving it, and → its parent_station id.
  // The platform stops a train route calls at carry parent_station "vic:rail:XXX"; that parent is
  // the station record the panel badges (its code is the last colon-segment, e.g. MCE), and it's
  // the same id convention disruptions use for affected stations.
  const byStation = new Map<string, Set<string>>();
  const parentByStation = new Map<string, Set<string>>();
  // Lines that RUN. Future rail (SRL East/North, Melbourne Airport Rail) is carried in this store as an
  // ordinary route_type 400 feed, so it would otherwise badge as an interchange at every station it is
  // planned to serve — Box Hill offering SRL East and SRL North beside Belgrave and Lilydale. Those are
  // connections you cannot make, from feeds the map doesn't even draw by default (see
  // DEFAULT_SHOWN_FEEDS).
  //
  // The FEED is what says so. It used to be the agency — the mock feeds declared one of their own — but
  // that put a fact about our pipeline into a field describing who runs the line, and these lines are
  // Transport Victoria's like every other. Feed.SRL / Feed.MAR is how the rest of the app identifies
  // them (the filter groups, the mode list, the route labels), so it is what this asks too.
  const rows = (
    db
      .prepare(
        `SELECT DISTINCT t.route_id AS route_id, r.json AS rj, s.json AS j
       FROM stop_times st
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       JOIN stops s ON s.stop_id = st.stop_id
       WHERE r.route_type IN (2, 400) AND t.route_id NOT LIKE '%-R:'`,
      )
      .all() as { j: string; rj: string; route_id: string }[]
  ).filter((row) => {
    const feed = (JSON.parse(row.rj) as { feed?: string }).feed;
    return feed !== Feed.SRL && feed !== Feed.MAR;
  });
  for (const row of rows) {
    const stop = JSON.parse(row.j) as {
      parent_station?: string;
      stop_name?: string;
    };
    const key = norm(stop.stop_name ?? "");
    if (!key) continue;
    (byStation.get(key) ?? byStation.set(key, new Set()).get(key)!).add(
      row.route_id,
    );
    if (stop.parent_station)
      (
        parentByStation.get(key) ??
        parentByStation.set(key, new Set()).get(key)!
      ).add(stop.parent_station);
  }

  // Distinct connecting-train station names TramTracker actually reports.
  const blob = JSON.parse(
    zlib.gunzipSync(await readFile(TRAM_STOP_INFO_PATH)).toString(),
  ) as Record<string, { connectingTrains: string | null }>;
  // Keyed on the canonical Title Case name, which is what collapses TramTracker's own variants: it
  // reports both "Flagstaff Station" and "Flagstaff station", and the two used to be separate entries
  // carrying the same routes.
  const names = new Map<string, string>();
  for (const v of Object.values(blob)) {
    for (const part of (v.connectingTrains ?? "").split(",")) {
      const t = part.trim();
      if (!t) continue;
      const key = stationKey(t);
      names.set(key.toLowerCase(), key);
    }
  }

  // Shared lookup for both maps: exact normalised match, else a prefix match either way (e.g.
  // "jolimont" → "jolimontmcg"). Safer than a substring match.
  const lookup = (index: Map<string, Set<string>>, name: string): string[] => {
    const key = norm(name);
    const exact = index.get(key);
    if (exact) return [...exact].sort();
    for (const [k, v] of index)
      if (k.startsWith(key) || key.startsWith(k)) return [...v].sort();
    return [];
  };
  const resolve = (name: string): string[] => lookup(byStation, name);
  const resolveParent = (name: string): string | null =>
    lookup(parentByStation, name)[0] ?? null;

  const sorted = [...names.values()].sort((a, b) => a.localeCompare(b));
  let matched = 0;
  const lines = sorted.map((name) => {
    const routes = resolve(name);
    if (routes.length) matched++;
    // Emit RouteId enum members (RouteId.ROUTE_02_ALM), falling back to the raw literal
    // if a route somehow isn't in RouteId (which tsc would then flag).
    const value = `[${routes.map((r) => (ROUTE_KEY_BY_ID.has(r) ? `RouteId.${ROUTE_KEY_BY_ID.get(r)}` : JSON.stringify(r))).join(", ")}]`;
    const check = routes.length
      ? ""
      : " // CHECK — no GTFS match, map manually";
    return `  ${JSON.stringify(name)}: ${value},${check}`;
  });

  // Station name → its GTFS parent-station id, as StationId members so a station the feed drops fails
  // to compile. An unmatched name is emitted COMMENTED OUT — "" is not a StationId, and callers already
  // read a missing name as no station (see getTramTrackerStopInfo).
  let matchedIds = 0;
  const idLines = sorted.flatMap((name) => {
    const parent = resolveParent(name);
    if (!parent)
      return [
        `  // CHECK — no GTFS station match: ${JSON.stringify(name)}: StationId.STATION_,`,
      ];
    matchedIds++;
    const key = STATION_KEY_BY_ID.get(parent);
    // The raw literal keeps the id rather than dropping the station; tsc then flags it.
    return [
      `  ${JSON.stringify(name)}: ${key ? `StationId.${key}` : JSON.stringify(parent)},`,
    ];
  });

  const file = `import { RouteId } from "@/generated/route-ids";
import { StationId } from "@/generated/station-ids";

export const TRAIN_STATION_ROUTES: Record<string, RouteId[]> = {
${lines.join("\n")}
};

export const TRAIN_STATION_IDS: Record<string, StationId> = {
${idLines.join("\n")}
};
`;
  await mkdir(dirname(OUT_PATH), { recursive: true });
  await writeFile(OUT_PATH, file);
  console.log(
    `Wrote ${OUT_PATH} — ${matched}/${sorted.length} stations matched to routes, ` +
      `${matchedIds}/${sorted.length} to a station id ` +
      `(${sorted.length - matched} / ${sorted.length - matchedIds} need manual mapping).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
