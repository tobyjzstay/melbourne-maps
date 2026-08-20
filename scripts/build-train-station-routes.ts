// Offline builder for the train-station → route-badge mapping. TramTracker's stop info
// lists a stop's connecting train stations by name (e.g. "Flagstaff Station"); to render
// them as interchange route badges we need the GTFS train routes that actually serve each
// station. This derives that by inverting the train routes' stop lists (metro route_type
// 400 + V/Line route_type 2, excluding replacement buses), matching each connecting-train
// name to the GTFS stop by a normalised comparison, and writing the result as a hand-
// editable mapping. Names the match misses (e.g. Metro Tunnel stations not yet in the
// GTFS) are written as `[]  // CHECK` for a manual fill.
//
//   pnpm run generate:train-station-routes
import { DB_PATH, TRAM_STOP_INFO_PATH } from "@/app/api/gtfs-data";
import { RouteId } from "@/generated/route-ids";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import zlib from "node:zlib";

// route_id value → its RouteId enum key (e.g. "aus:vic:vic-02-ALM:" → "ROUTE_02_ALM"),
// so the generated file references RouteId members like night-routes.ts does.
const ROUTE_KEY_BY_ID = new Map<string, string>(
  Object.entries(RouteId).map(([k, v]) => [v, k]),
);

// Top-level generated/ dir (== the `@/generated/…` import path, alongside route-ids.ts).
const OUT_PATH = "generated/train-station-routes.ts";

// Normalise a station name for matching: drop the "Railway Station"/"Station" suffix and
// all non-alphanumerics (so "Glen Huntly", "Glenhuntly Station" and "GLENHUNTLY" agree).
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/railway station|station|\brail\b/g, "")
    .replace(/[^a-z0-9]+/g, "");

async function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });

  // normalised station name → the train route_ids serving it.
  const byStation = new Map<string, Set<string>>();
  const rows = db
    .prepare(
      `SELECT DISTINCT t.route_id AS route_id, s.json AS j
       FROM stop_times st
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       JOIN stops s ON s.stop_id = st.stop_id
       WHERE r.route_type IN (2, 400) AND t.route_id NOT LIKE '%-R:'`,
    )
    .all() as { route_id: string; j: string }[];
  for (const row of rows) {
    const key = norm(JSON.parse(row.j).stop_name ?? "");
    if (!key) continue;
    (byStation.get(key) ?? byStation.set(key, new Set()).get(key)!).add(
      row.route_id,
    );
  }

  // Distinct connecting-train station names TramTracker actually reports.
  const blob = JSON.parse(
    zlib.gunzipSync(await readFile(TRAM_STOP_INFO_PATH)).toString(),
  ) as Record<string, { connectingTrains: string | null }>;
  const names = new Set<string>();
  for (const v of Object.values(blob)) {
    for (const part of (v.connectingTrains ?? "").split(",")) {
      const t = part.trim();
      if (t) names.add(t);
    }
  }

  const resolve = (name: string): string[] => {
    const key = norm(name);
    const exact = byStation.get(key);
    if (exact) return [...exact].sort();
    // Fallback: a GTFS station whose normalised name starts with this one (e.g.
    // "jolimont" → "jolimontmcg"). Safer than a substring match.
    for (const [k, v] of byStation)
      if (k.startsWith(key) || key.startsWith(k)) return [...v].sort();
    return [];
  };

  const sorted = [...names].sort((a, b) => a.localeCompare(b));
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

  const file = `import { RouteId } from "@/generated/route-ids";

// Connecting-train station name (as TramTracker reports it) → the GTFS train route_ids
// (metro lines + V/Line) that serve that station, for rendering interchange route badges
// in the stop panel. Bootstrapped by scripts/build-train-station-routes.ts from the GTFS
// stops the train routes serve; hand-editable for names the match misses (flagged CHECK).
export const TRAIN_STATION_ROUTES: Record<string, RouteId[]> = {
${lines.join("\n")}
};
`;
  await mkdir(dirname(OUT_PATH), { recursive: true });
  await writeFile(OUT_PATH, file);
  console.log(
    `Wrote ${OUT_PATH} — ${matched}/${sorted.length} stations matched (${sorted.length - matched} need manual mapping).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
