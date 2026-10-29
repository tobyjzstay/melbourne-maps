/**
 * Fix stop coordinates the feed publishes on the WRONG SIDE of the road.
 *
 * Melbourne runs on the left, so a tram platform sits to the left of its own direction of travel. Where
 * a stop's coordinate lands to the right of the track its trips run on — and, in the cases here, right
 * on top of the OPPOSITE direction's alignment — the feed has the pair the wrong way round. The map then
 * draws the city-bound stop on the outbound side and vice versa, which is the one thing at a tram stop
 * a passenger cannot afford to get wrong.
 *
 * Only pairs verified as swapped are listed: measured as a signed cross-track offset against each
 * direction's own polyline (audited network-wide, ~2,300 tram stop visits, 6 stops wrong-sided by >3 m).
 * A stop merely sitting a few metres off its track — the St Georges Rd stops, which the feed puts on the
 * reserve's centreline — is NOT a swap and is left alone.
 *
 * Conservative by construction: a fix applies only while the stop still carries the exact coordinate we
 * measured it at. Should PTV correct the feed (or move the stop), the entry stops matching and does
 * nothing, rather than pinning a stale position forever. That also makes it idempotent — a swap applied
 * twice would otherwise undo itself.
 *
 * Used at ingest (scripts/ingest-gtfs.ts) and runnable standalone against an existing DB:
 *   tsx scripts/fix-stop-coords.ts   (or: pnpm fix:stop-coords)
 */
import { Stop } from "@/types/stop";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";
import { haversine } from "../app/lib/geo";

type StopCoordFix = {
  /** Where it belongs — here, the coordinate the feed gives its opposite number. */
  corrected: { latitude: number; longitude: number };
  note: string;
  /** What the feed says today. The fix is skipped unless the stop still matches it. */
  published: { latitude: number; longitude: number };
  stopId: string;
};

// Melrose St/Flemington Rd #20, the route 57/59 stop pair either side of Flemington Rd. As published,
// 19595 (direction 0, from the city) is 6.8 m to the RIGHT of the outbound track and 17959 (direction 1,
// to the city) 4.6 m to the right of the inbound one; exchanged, they sit 1.2 m and 3.4 m to the LEFT of
// their own. TramTracker has both on the correct side already (stops 2281 down, 1281 up), so only the
// GTFS coordinates are wrong — see the bridge in app/lib/tram-stops.ts, which maps them by direction and
// is not the cause.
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
  // The blob is the only store for coordinates now — the stop_lat/stop_lon columns were dropped, so
  // both the published-position check and the correction read and write it.
  const get = db.prepare("SELECT json FROM stops WHERE stop_id = ?");
  const update = db.prepare("UPDATE stops SET json = ? WHERE stop_id = ?");
  let moved = 0;
  db.exec("BEGIN");
  for (const fix of STOP_COORD_FIXES) {
    const row = get.get(fix.stopId) as { json: string } | undefined;
    if (!row) continue; // not in this feed build
    // BOTH SPELLINGS, read and written. In the ingest run this pass fires BEFORE buildStopFields, so the
    // blob is still the raw GTFS row (stop_lat/stop_lon); run standalone afterwards it is the normalised
    // Stop (lat/lon). Writing only the camelCase pair silently lost the correction, because
    // buildStopFields reads `stop_lat ?? lat` and the untouched snake_case value won — which is why the
    // two Melrose stops were corrected in the column the map does not read and published-wrong in the
    // blob it does. The snake_case keys are only set when already present, so the normalised blob stays
    // clean.
    const stop = JSON.parse(row.json) as Stop & {
      stop_lat?: number;
      stop_lon?: number;
    };
    const lat = stop.stop_lat ?? stop.lat;
    const lon = stop.stop_lon ?? stop.lon;
    if (lat == null || lon == null) continue;
    if (haversine({ latitude: lat, longitude: lon }, fix.published) > MATCH_M)
      continue; // feed has moved on — leave it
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

// CLI: run directly against the built DB.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH); // read-write
  const started = Date.now();
  console.info(`Fixing wrong-sided stop coordinates in ${DB_PATH} …`);
  const { moved } = fixStopCoords(db);
  db.close();
  console.info(
    `Done: ${moved} stops moved, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
