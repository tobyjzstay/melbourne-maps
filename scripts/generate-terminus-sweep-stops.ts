// Repopulate TRAM_SWEEP_TERMINI in app/lib/tram-sweep-stops.ts.
//
//   pnpm generate:terminus-sweep-stops
//
// The stop BEFORE each terminus, for every tram stop pattern — "last stop minus one", deduped.
//
// Why not the terminus itself: a tram that has arrived is AtLayover and TramTracker publishes no
// prediction for it, so a terminus board is dead. Measured across four full-network scans, only 4 of 35
// terminus stops ever returned a row, while 31 of 36 of the stops one back were live. The stop before the
// terminus is where a tram finishing its run is still predicted, and finishing trams are most of what the
// sweep misses: of nine misses across those scans, six had no swept stop left ahead of them at all.
//
// Patterns, not trips, are the unit. A pattern IS one stop sequence, so every trip running it has the same
// second-to-last stop — walking all 94,912 tram trips would ask the same question hundreds of times over.
// The count is checked: zero tram trips fall outside a pattern.
//
// ONLY the TRAM_SWEEP_TERMINI array is rewritten; the hand-curated groups around it are left alone. Any
// manual edits to THIS array will be overwritten, so curate by editing the rule here, not the output.
import { TRAM_STOP_MAP } from "@/app/lib/tram-stop-map";
import { getTimestamp } from "@/app/lib/timestamp";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

const OUT = "app/lib/tram-sweep-stops.ts";
const MARKER = "export const TRAM_SWEEP_TERMINI: number[] = [";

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

  // GTFS stop_id → TramTracker StopNo. The sweep list speaks StopNos; the pattern speaks GTFS.
  const byGtfsId = new Map<string, number>();
  for (const [stopNo, gtfsId] of Object.entries(TRAM_STOP_MAP))
    if (gtfsId && !byGtfsId.has(gtfsId)) byGtfsId.set(gtfsId, Number(stopNo));

  const stopNos = new Set<number>();
  const unmapped = new Set<string>();
  for (const { tripId } of reps) {
    const rows = (stopsOf.all(tripId) as { stop_id: string }[]).map(
      (row) => row.stop_id,
    );
    if (rows.length < 2) continue; // nothing "one back" from a single-stop pattern
    const gtfsId = rows[rows.length - 2];
    const stopNo = byGtfsId.get(gtfsId);
    if (stopNo == null) unmapped.add(gtfsId);
    else stopNos.add(stopNo);
  }

  const sorted = [...stopNos].sort((a, b) => a - b);
  // Packed the same way as the hand-maintained groups above it — 12 per line, prettier reflows anyway.
  const lines: string[] = [];
  for (let i = 0; i < sorted.length; i += 12)
    lines.push(`  ${sorted.slice(i, i + 12).join(", ")},`);

  const source = fs.readFileSync(OUT, "utf8");
  const start = source.indexOf(MARKER);
  if (start < 0) throw new Error(`${OUT}: ${MARKER} not found`);
  const end = source.indexOf("];", start);
  if (end < 0) throw new Error(`${OUT}: unterminated TRAM_SWEEP_TERMINI`);
  fs.writeFileSync(
    OUT,
    source.slice(0, start + MARKER.length) +
      "\n" +
      lines.join("\n") +
      "\n" +
      source.slice(end),
  );

  console.log(
    `${getTimestamp()} wrote ${OUT}: ${sorted.length} pre-terminus stops from ${reps.length} patterns` +
      ` (${orphans} tram trips outside a pattern, ${unmapped.size} stops with no TramTracker id)`,
  );
}

main();
