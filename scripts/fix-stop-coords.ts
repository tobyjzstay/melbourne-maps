/**
 * Fix stop coordinates the feed publishes on the wrong side of the road. Melbourne runs on the left, so
 * a platform sits left of its direction of travel; a stop landing right of its track, on the opposite
 * direction's alignment, has its pair swapped, drawing the city-bound stop on the outbound side.
 *
 * Only verified swaps are listed, measured as a signed cross-track offset against each direction's
 * polyline (~2,300 tram stop visits audited, 6 wrong-sided by >3 m). A stop merely a few metres off (St
 * Georges Rd, on the reserve's centreline) is not a swap.
 *
 * A fix applies only while the stop still has the exact coordinate measured, so a feed correction turns
 * it into a no-op, and applying it twice can't undo it.
 *
 * Run at ingest, or standalone against an existing DB: pnpm fix:stop-coords
 */
import { Stop } from "@/types/stop";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";
import { haversine } from "../app/lib/geo";

type StopCoordFix = {
  /** Where it belongs: the coordinate the feed gives its opposite number. */
  corrected: { latitude: number; longitude: number };
  note: string;
  /** What the feed says today. The fix is skipped unless the stop still matches it. */
  published: { latitude: number; longitude: number };
  stopId: string;
};

// Melrose St/Flemington Rd #20 (routes 57/59). As published, 19595 (direction 0) is 6.8 m right of the
// outbound track and 17959 (direction 1) 4.6 m right of the inbound; exchanged, they sit 1.2 m and 3.4 m
// to the left. TramTracker already has both on the correct side (2281 down, 1281 up).
const MELROSE_OUTBOUND = { latitude: -37.79036632, longitude: 144.94347442 };
const MELROSE_INBOUND = { latitude: -37.79050222, longitude: 144.94351607 };

const STOP_COORD_FIXES: StopCoordFix[] = [
  {
    stopId: "19595",
    published: MELROSE_OUTBOUND,
    corrected: MELROSE_INBOUND,
    note: "Melrose St/Flemington Rd #20 (from city) — swapped with 17959",
  },
  {
    stopId: "17959",
    published: MELROSE_INBOUND,
    corrected: MELROSE_OUTBOUND,
    note: "Melrose St/Flemington Rd #20 (to city) — swapped with 19595",
  },
];

// Tight enough that only the coordinate we measured matches, loose enough to survive a re-rounding.
const MATCH_M = 0.5;

export function fixStopCoords(db: DatabaseSync): { moved: number } {
  // The blob is the only store for coordinates (the stop_lat/stop_lon columns were dropped).
  const get = db.prepare("SELECT json FROM stops WHERE stop_id = ?");
  const update = db.prepare("UPDATE stops SET json = ? WHERE stop_id = ?");
  let moved = 0;
  db.exec("BEGIN");
  for (const fix of STOP_COORD_FIXES) {
    const row = get.get(fix.stopId) as { json: string } | undefined;
    if (!row) continue; // not in this feed build
    // Both spellings, read and written. At ingest this runs before buildStopFields, so the blob is the
    // raw GTFS row (stop_lat/stop_lon); standalone afterwards it is the normalised Stop (lat/lon).
    // buildStopFields reads `stop_lat ?? lat`, so writing only lat/lon would lose the fix. snake_case is
    // set only when present.
    const stop = JSON.parse(row.json) as Stop & {
      stop_lat?: number;
      stop_lon?: number;
    };
    const lat = stop.stop_lat ?? stop.lat;
    const lon = stop.stop_lon ?? stop.lon;
    if (lat == null || lon == null) continue;
    if (haversine({ latitude: lat, longitude: lon }, fix.published) > MATCH_M)
      continue; // the feed has moved on
    stop.lat = fix.corrected.latitude;
    stop.lon = fix.corrected.longitude;
    if (stop.stop_lat !== undefined) stop.stop_lat = fix.corrected.latitude;
    if (stop.stop_lon !== undefined) stop.stop_lon = fix.corrected.longitude;
    update.run(JSON.stringify(stop), fix.stopId);
    moved++;
  }
  db.exec("COMMIT");
  return { moved };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH);
  const started = Date.now();
  console.info(`Fixing wrong-sided stop coordinates in ${DB_PATH} …`);
  const { moved } = fixStopCoords(db);
  db.close();
  console.info(
    `Done: ${moved} stops moved, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
