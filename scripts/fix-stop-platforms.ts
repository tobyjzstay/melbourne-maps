/**
 * Fill `platform_code`s PTV's GTFS omits, so the Platforms list (app/information/Platforms.tsx) can label
 * them and rail-replacement stops carry the "Replacement bus" sentinel isRailReplacementStop matches on.
 * A real code from the feed always wins.
 *
 * Southern Cross (vic:rail:SSS) gives its platforms no code and identical names. Its rail service is six
 * metro stops (one per line-group) plus one lumped V/Line stop (20043) spanning platforms 1–8/15, which
 * stays unlabelled. The metro stops map to platforms 9–14 by longitude, anchored by the two City Loop
 * platforms (P9 Clifton Hill loop, stop 22188; P10 Burnley loop, 22189), cross-checked against the routes
 * calling at each and PTV's published platform allocation.
 *
 * Run at ingest, or standalone against an existing DB: pnpm fix:stop-platforms
 */
import { Stop } from "@/types/stop";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";
import { REPLACEMENT_BUS_PLATFORM_CODE } from "../app/lib/stop-name";

// stop_id → platform_code for stops the feed leaves blank.
const PLATFORM_PATCH: Record<string, string> = {
  // Southern Cross Station metro platforms 9–14 (parent vic:rail:SSS).
  "22188": "9", // Clifton Hill group via City Loop — Mernda, Hurstbridge
  "22189": "10", // Burnley group via City Loop — Lilydale, Belgrave, Glen Waverley, Alamein
  "22190": "11", // Craigieburn, Upfield (direct)
  "22191": "12", // Frankston via City Loop
  "22192": "13", // Werribee, Williamstown, Sandringham (direct)
  "22193": "14", // Werribee, Williamstown, Craigieburn (direct)
  // Rail-replacement stops the feed leaves without the sentinel code, which fixReplacementBusModes keys
  // the mode off (else they paint as the train they're parented to). ANZAC postdates the feed's data.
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
    if (!row) continue; // not in this feed build
    const s = JSON.parse(row.json) as Stop;
    if (s.platformCode) continue;
    s.platformCode = platform;
    update.run(JSON.stringify(s), stopId);
    patched++;
  }

  db.exec("COMMIT");
  return { patched };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH);
  const started = Date.now();
  console.info(`Fixing missing stop platform codes in ${DB_PATH} …`);
  const { patched } = fixStopPlatforms(db);
  db.close();
  console.info(
    `Done: ${patched} stops patched, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
