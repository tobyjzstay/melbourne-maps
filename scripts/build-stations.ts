// Offline builder for the train-station → route-badge mapping. TramTracker names a stop's connecting
// stations ("Flagstaff Station"); this matches each name to its GTFS station (normalised comparison) and the
// metro + V/Line routes serving it, inverted from the train routes' stop lists. Unmatched names (e.g. Metro
// Tunnel stations not yet in GTFS) are written as `[]  // CHECK` for a manual fill.
//
//   pnpm run generate:stations
import { DB_PATH, TRAM_STOP_INFO_PATH } from "@/app/api/gtfs-data";
import { Feed } from "@/types/feed";
import type { Stop } from "@/types/stop";
import { RouteId } from "@/generated/route-ids";
import { StationId } from "@/generated/station-ids";
import { stationKey } from "@/app/lib/stop-name";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import zlib from "node:zlib";

// route_id → its RouteId enum key ("aus:vic:vic-02-ALM:" → "ROUTE_02_ALM").
const ROUTE_KEY_BY_ID = new Map<string, string>(
  Object.entries(RouteId).map(([k, v]) => [v, k]),
);

const STATION_KEY_BY_ID = new Map<string, string>(
  Object.entries(StationId).map(([k, v]) => [v, k]),
);

// Generated from the same GTFS store as route-ids.ts, whose RouteId it imports, so the two are regenerated
// together whenever the feed is re-ingested.
const OUT_PATH = "generated/stations.ts";

// Drop the "Railway Station"/"Station" suffix and all non-alphanumerics, so "Glen Huntly", "Glenhuntly
// Station" and "GLENHUNTLY" agree.
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/railway station|station|\brail\b/g, "")
    .replace(/[^a-z0-9]+/g, "");

async function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });

  // Platform stops carry parent_station "vic:rail:XXX": the station record the panel badges (code MCE etc.),
  // and the id convention disruptions use.
  const byStation = new Map<string, Set<string>>();
  const parentByStation = new Map<string, Set<string>>();
  // Lines that run. Future rail is an ordinary route_type 400 feed here, so it would badge as an interchange
  // at every planned station (Box Hill offering SRL East and North). Identified by feed (Feed.SRL/Feed.MAR),
  // as everywhere else in the app.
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
    const stop = JSON.parse(row.j) as Stop;
    const key = norm(stop.name ?? "");
    if (!key) continue;
    (byStation.get(key) ?? byStation.set(key, new Set()).get(key)!).add(
      row.route_id,
    );
    if (stop.parentStation)
      (
        parentByStation.get(key) ??
        parentByStation.set(key, new Set()).get(key)!
      ).add(stop.parentStation);
  }

  // Distinct connecting-train station names TramTracker actually reports.
  const blob = JSON.parse(
    zlib.gunzipSync(await readFile(TRAM_STOP_INFO_PATH)).toString(),
  ) as Record<string, { connectingTrains: string | null }>;
  // Keyed on the Title Case name, collapsing TramTracker's "Flagstaff Station" and "Flagstaff station".
  const names = new Map<string, string>();
  for (const v of Object.values(blob)) {
    for (const part of (v.connectingTrains ?? "").split(",")) {
      const t = part.trim();
      if (!t) continue;
      const key = stationKey(t);
      names.set(key.toLowerCase(), key);
    }
  }

  // Exact normalised match, else a prefix match either way ("jolimont" → "jolimontmcg"); safer than substring.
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
    // Falls back to the raw literal if a route isn't in RouteId, which tsc then flags.
    const value = `[${routes.map((r) => (ROUTE_KEY_BY_ID.has(r) ? `RouteId.${ROUTE_KEY_BY_ID.get(r)}` : JSON.stringify(r))).join(", ")}]`;
    const check = routes.length
      ? ""
      : " // CHECK — no GTFS match, map manually";
    return `  ${JSON.stringify(name)}: ${value},${check}`;
  });

  // As StationId members, so a station the feed drops fails to compile. An unmatched name is emitted commented
  // out: "" is not a StationId, and callers read a missing name as no station.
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
