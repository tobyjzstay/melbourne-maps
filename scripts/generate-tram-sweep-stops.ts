// Write the derived sweep-stop groups to generated/tram-sweep-stops.ts (re-exported by
// app/lib/tram-sweep-stops.ts beside the hand-curated groups). Curate them by editing the rules here.
//
//   pnpm generate:tram-sweep-stops
//
//   TRAM_ORIGIN_STOPS       the first stop of every tram pattern, where a tram about to start a run is
//                           first predicted.
//   TRAM_TERMINUS_STOPS     the stop before each pattern's last. A terminus board is dead (an arrived tram
//                           is AtLayover, with no prediction): across four full scans only 4 of 35 termini
//                           ever returned a row, against 31 of 36 of the stops one back.
//   TRAM_CITY_CIRCLE_STOPS  every stop route 35 calls at, since City Circle trams always answer the
//                           per-tram endpoint with an empty run, so a board is the only place they appear.
//
// TRAM_CROSSOVER_STOPS and TRAM_TARGETED_STOPS stay hand-curated: they are where a tram does something its
// pattern doesn't say. Patterns, not trips, are the unit: every trip of a pattern shares its stops, and the
// count is checked (zero tram trips fall outside a pattern).
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { getTimestamp } from "@/app/lib/timestamp";
import fs from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const OUT = "generated/tram-sweep-stops.ts";

// TramTracker numbers a terminus's layover flag separately (8xxx/9xxx), and those boards are dead: 0 rows
// across eight full scans. A stop reachable only by such a number (the City Circle's 8008) is dropped.
const LAYOVER_FLAG_FROM = 8000;

function main() {
  const db = new DatabaseSync("data/gtfs.sqlite", { readOnly: true });
  const reps = db
    .prepare(
      `SELECT MIN(sh.trip_id) AS tripId
         FROM shapes sh JOIN routes r ON r.route_id = sh.route_id
        WHERE r.route_type = 0 AND sh.pattern >= 0 AND sh.kind IS NOT NULL
        GROUP BY sh.route_id, sh.direction, sh.pattern`,
    )
    .all() as { tripId: string }[];
  const orphans = (
    db
      .prepare(
        `SELECT COUNT(*) n FROM trips t JOIN routes r ON r.route_id = t.route_id
          WHERE r.route_type = 0
            AND t.shape_id NOT IN (SELECT shape_id FROM shapes WHERE pattern >= 0)`,
      )
      .get() as { n: number }
  ).n;
  const stopsOf = db.prepare(
    "SELECT stop_id FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence",
  );

  // GTFS stop_id → StopNo. Lowest number wins where a stop has several: the street flag, not the layover.
  const byGtfsId = new Map<string, number>();
  for (const [stopNo, gtfsId] of Object.entries(TRAM_STOP_MAP))
    if (gtfsId && !byGtfsId.has(gtfsId)) byGtfsId.set(gtfsId, Number(stopNo));
  const unmapped = new Set<string>();
  const toStopNo = (gtfsId: string): number | null => {
    const stopNo = byGtfsId.get(gtfsId);
    if (stopNo == null) {
      unmapped.add(gtfsId);
      return null;
    }
    return stopNo >= LAYOVER_FLAG_FROM ? null : stopNo;
  };

  const origins = new Set<number>();
  const termini = new Set<number>();
  for (const { tripId } of reps) {
    const calls = (stopsOf.all(tripId) as { stop_id: string }[]).map(
      (row) => row.stop_id,
    );
    if (calls.length < 2) continue; // nothing "one back" from a single-stop pattern
    const origin = toStopNo(calls[0]);
    if (origin != null) origins.add(origin);
    const preTerminus = toStopNo(calls[calls.length - 2]);
    if (preTerminus != null) termini.add(preTerminus);
  }

  // By id: short_name isn't unique ("82" matches a tram and a regional bus). Route ids get reissued between
  // feed releases, so if this stops matching, look up the current City Circle id.
  const CITY_CIRCLE_ROUTE_ID = "aus:vic:vic-03-35:";

  const cityCircle = new Set<number>();
  for (const row of db
    .prepare(
      `SELECT DISTINCT st.stop_id AS stopId
         FROM stop_times st
         JOIN trips t ON t.trip_id = st.trip_id
         JOIN routes r ON r.route_id = t.route_id
        WHERE r.route_id = '${CITY_CIRCLE_ROUTE_ID}'`,
    )
    .all() as { stopId: string }[]) {
    const stopNo = toStopNo(row.stopId);
    if (stopNo != null) cityCircle.add(stopNo);
  }
  db.close();

  fs.mkdirSync(dirname(OUT), { recursive: true });
  fs.writeFileSync(
    OUT,
    array("TRAM_ORIGIN_STOPS", origins) +
      array("TRAM_TERMINUS_STOPS", termini) +
      array("TRAM_CITY_CIRCLE_STOPS", cityCircle),
  );

  console.log(
    `${getTimestamp()} wrote ${OUT} from ${reps.length} patterns: ` +
      `${origins.size} origins, ${termini.size} pre-terminus stops, ${cityCircle.size} City Circle stops ` +
      `(${orphans} tram trips outside a pattern, ${unmapped.size} stops with no TramTracker id)`,
  );
}

function array(name: string, stopNos: Set<number>): string {
  const sorted = [...stopNos].sort((a, b) => a - b);
  // 12 per line, like the hand-maintained groups.
  const lines: string[] = [];
  for (let index = 0; index < sorted.length; index += 12)
    lines.push(`  ${sorted.slice(index, index + 12).join(", ")},`);
  return `export const ${name}: number[] = [\n${lines.join("\n")}\n];\n\n`;
}

main();
