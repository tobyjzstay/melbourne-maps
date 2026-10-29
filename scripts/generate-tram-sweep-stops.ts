// Write the DERIVED sweep-stop groups to generated/tram-sweep-stops.ts.
//
//   pnpm generate:tram-sweep-stops
//
// Three of the five groups follow a rule the timetable already states, so they are written from it:
//
//   TRAM_ORIGIN_STOPS       the first stop of every tram pattern — where a run begins, and where a
//                           tram about to start one is first predicted.
//   TRAM_TERMINUS_STOPS     the stop BEFORE each pattern's last. Not the terminus itself: a tram that
//                           has arrived is AtLayover and TramTracker publishes no prediction for it, so
//                           a terminus board is dead. Measured across four full-network scans, only 4 of
//                           35 terminus stops ever returned a row, while 31 of 36 of the stops one back
//                           were live — and finishing trams are most of what the sweep misses.
//   TRAM_CITY_CIRCLE_STOPS  every stop route 35 calls at. Worth sweeping whole because City Circle
//                           trams answer the per-tram endpoint with an empty run 100% of the time (see
//                           tram-sweep.ts), so a board is the only place they appear at all.
//
// The other two groups stay hand-curated in app/lib/tram-sweep-stops.ts: TRAM_CROSSOVER_STOPS (the
// short-working turnback points, found by watching where trams actually turn) and TRAM_TARGETED_STOPS
// (individual stops added to cover a blind spot). Neither is derivable from the timetable — they are
// where a tram does something the pattern does not say it will.
//
// Patterns, not trips, are the unit. A pattern IS one stop sequence, so every trip running it has the
// same first and second-to-last stop — walking all 94,912 tram trips would ask the same question
// hundreds of times over. The count is checked: zero tram trips fall outside a pattern.
//
// The three arrays are written WHOLE to generated/tram-sweep-stops.ts, which the file of the same name
// in app/lib
// re-exports beside the hand-curated groups. Curate them by editing the rules here — there is nothing to
// hand-edit in the output, and `generated/` is rebuilt by `pnpm generate:derived`.
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { getTimestamp } from "@/app/lib/timestamp";
import fs from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const OUT = "generated/tram-sweep-stops.ts";

// TramTracker numbers a terminus's layover flag separately, in the 8xxx/9xxx range, and those boards are
// dead by definition — a tram sitting on one is AtLayover, with nothing predicted. Across eight stored
// full-network scans they returned 0 rows between them. A stop reachable ONLY by such a number (the City
// Circle's 8008, say) is therefore dropped rather than swept.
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

  // GTFS stop_id → TramTracker StopNo. The sweep list speaks StopNos; the pattern speaks GTFS. Lowest
  // number wins where a stop has several, which is what picks the street flag over the layover one.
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

  // The tram City Circle, by id rather than short_name "35" — the column is gone, and the id is the
  // precise handle (short_name "35" is unique today, but "82" already matches both a tram and a
  // regional bus). Route ids do get reissued between feed releases, so if this stops matching, check
  // routes for the current City Circle id rather than assuming the loop was withdrawn.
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
  // 12 per line, like the hand-maintained groups — prettier reflows it anyway.
  const lines: string[] = [];
  for (let index = 0; index < sorted.length; index += 12)
    lines.push(`  ${sorted.slice(index, index + 12).join(", ")},`);
  return `export const ${name}: number[] = [\n${lines.join("\n")}\n];\n\n`;
}

main();
