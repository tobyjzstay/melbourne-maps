/**
 * Fix missing `platform_code`s that PTV's GTFS omits, so the Platforms list (app/information/
 * Platforms.tsx) can label them, and so a rail-replacement stop carries its "Replacement bus" sentinel
 * code (the one isRailReplacementStop matches on). Only stops that lack a code are touched — a real code
 * from the feed always wins, so this is a no-op once/if PTV starts publishing them.
 *
 * Southern Cross (parent vic:rail:SSS) is the motivating case: the feed gives its platforms no
 * platform_code and an identical name. Its rail service is split across seven GTFS stops — six METRO
 * stops (one per line-group) plus ONE lumped V/Line stop (20043) that covers the whole regional side
 * (platforms 1–8 / 15). We can only label the six metro stops, which map to platforms 9–14 (metro's
 * platform range at Southern Cross); the regional stop spans many platforms so it stays unlabelled.
 *
 * The mapping below is by the stops' geographic order (west by longitude) and anchored by the two City
 * Loop platforms — P9 is the Clifton Hill loop (stop 22188: Mernda/Hurstbridge) and P10 the Burnley
 * loop (22189: Lilydale/Belgrave/Glen Waverley/Alamein) — which fixes both the 9–14 range and the
 * direction; 11–14 follow in order. Derived from the routes actually calling at each stop (stop_times →
 * trips → routes) cross-checked with PTV's published Southern Cross platform allocation.
 *
 * Used at ingest (scripts/ingest-gtfs.ts) and runnable standalone against an existing DB:
 *   tsx scripts/fix-stop-platforms.ts   (or: pnpm fix:stop-platforms)
 */
import { Stop } from "@/types/stop";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";
import { REPLACEMENT_BUS_PLATFORM_CODE } from "../app/lib/stop-name";

// stop_id → platform_code for stops the feed leaves blank. See the file header for how these are derived.
const PLATFORM_PATCH: Record<string, string> = {
  // Southern Cross Station metro platforms 9–14 (parent vic:rail:SSS).
  "22188": "9", // Clifton Hill group via City Loop — Mernda, Hurstbridge
  "22189": "10", // Burnley group via City Loop — Lilydale, Belgrave, Glen Waverley, Alamein
  "22190": "11", // Craigieburn, Upfield (direct)
  "22191": "12", // Frankston via City Loop
  "22192": "13", // Werribee, Williamstown, Sandringham (direct)
  "22193": "14", // Werribee, Williamstown, Craigieburn (direct)
  // The two rail-replacement bus stops the feed leaves without the sentinel platform_code that marks
  // one (fixReplacementBusModes keys the Replacement Bus mode off it, so an unstamped stop is painted
  // as the train it is parented to). Both are named "… Rail Replacement Bus Stop" and parented to a
  // rail station; ANZAC is simply newer than the feed's own data (it opened with the Metro Tunnel).
  "26282": REPLACEMENT_BUS_PLATFORM_CODE, // Southern Cross (vic:rail:SSS)
  "26325": REPLACEMENT_BUS_PLATFORM_CODE, // ANZAC (vic:rail:AZC)
};

export function fixStopPlatforms(db: DatabaseSync): { patched: number } {
  const get = db.prepare("SELECT json FROM stops WHERE stop_id = ?");
  const update = db.prepare("UPDATE stops SET json = ? WHERE stop_id = ?");
  let patched = 0;
  db.exec("BEGIN");
  for (const [stopId, platform] of Object.entries(PLATFORM_PATCH)) {
    const row = get.get(stopId) as { json: string } | undefined;
    if (!row) continue; // stop not present in this feed build — skip
    const s = JSON.parse(row.json) as Stop;
    if (s.platformCode) continue; // never override a real code the feed provides
    s.platformCode = platform;
    update.run(JSON.stringify(s), stopId);
    patched++;
  }

  db.exec("COMMIT");
  return { patched };
}

// CLI: run directly against the built DB.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH); // read-write
  const started = Date.now();
  console.info(`Fixing missing stop platform codes in ${DB_PATH} …`);
  const { patched } = fixStopPlatforms(db);
  db.close();
  console.info(
    `Done: ${patched} stops patched, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
