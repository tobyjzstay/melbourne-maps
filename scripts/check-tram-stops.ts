// Audits the hand-maintained TramTracker ↔ GTFS bridge (app/lib/tram-stops.ts) for drift.
//
// Offline checks (DB + map only):
//   • GTFS tram stops served by tram trips but mapped to no StopNo (coverage gaps).
//   • Map values pointing at a stop that's missing or not a tram stop (stale entries).
//
// Online checks (default; --offline skips them; scans TramTracker's directory):
//   • Direction mismatches: TramTracker's Up must equal the mapped GTFS stop's direction_id (true ↔
//     1). A crossed pair shows trams heading the wrong way; StopNo prefixes don't encode direction,
//     and directional siblings sit metres apart.
//   • StopNo drift: StopNos the scan sees that aren't mapped, and mapped ones it no longer returns.
//
//   pnpm check:tram-stops [--offline] [--json]
//
// Exits non-zero on a hard problem. Stops TramTracker lists in both directions (CBD/Docklands loops,
// junctions) can't be verified this way and are warnings only.
import { DB_PATH } from "@/app/api/gtfs-data";
import { getTramTrackerRouteStops } from "@/app/api/tramtracker/ws3";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { DatabaseSync } from "node:sqlite";

// GTFS tram stops that legitimately have no StopNo. Keep this list short and justified.
const KNOWN_UNMAPPED_GTFS = new Map<string, string>([
  // Route 59 Airport West terminus loop ("53A-Matthews Ave/Keilor Rd"): TramTracker has no flag here;
  // its nearest StopNo (#2314 "53 Keilor Rd") belongs to a different GTFS stop (19670).
  ["19669", "route 59 Airport West terminus loop — no TramTracker flag"],
]);

const MAX_INTERNAL_ROUTE = 130; // matches build-tram-stops.ts's directory scan
const SCAN_DELAY_MS = 30;

type Db = InstanceType<typeof DatabaseSync>;

// GTFS direction_ids over tram trips: size 1 = one direction (verifiable), 0 = not tram-served, 2 =
// terminus or both.
function tramDirections(db: Db, stopId: string): Set<number> {
  const rows = db
    .prepare(
      `SELECT DISTINCT t.direction_id AS d
       FROM stop_times st
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE st.stop_id = ? AND r.route_type = 0`,
    )
    .all(stopId) as { d: number }[];
  return new Set(rows.map((r) => r.d));
}

function gtfsTramStops(db: Db): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT DISTINCT s.stop_id AS id, s.json AS json
       FROM stops s
       JOIN stop_times st ON st.stop_id = s.stop_id
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE r.route_type = 0`,
    )
    .all() as { id: string; json: string }[];
  const out = new Map<string, string>();
  for (const r of rows) {
    let name = r.id;
    try {
      name = (JSON.parse(r.json).name as string) ?? r.id;
    } catch {
      /* keep id */
    }
    out.set(r.id, name);
  }
  return out;
}

const stopName = (db: Db, stopId: string): string | null => {
  const row = db
    .prepare("SELECT json FROM stops WHERE stop_id = ?")
    .get(stopId) as { json: string } | undefined;
  if (!row) return null;
  try {
    return (JSON.parse(row.json).name as string) ?? stopId;
  } catch {
    return stopId;
  }
};

// Per StopNo, the directions it appears in across TramTracker's internal route directory, and its
// name. Unknown internal route numbers 500 and self-filter.
async function scanTramTrackerDirections(): Promise<
  Map<number, { name: string; up: Set<boolean> }>
> {
  const byStopNo = new Map<number, { name: string; up: Set<boolean> }>();
  let live = 0;
  for (let route = 1; route <= MAX_INTERNAL_ROUTE; route++) {
    let hit = false;
    for (const up of [true, false]) {
      try {
        const stops = await getTramTrackerRouteStops(String(route), up);
        if (stops.length) hit = true;
        for (const s of stops) {
          const entry = byStopNo.get(s.stopNo) ?? {
            up: new Set(),
            name: s.name,
          };
          entry.up.add(up);
          byStopNo.set(s.stopNo, entry);
        }
      } catch {
        // Unknown internal route number → 500; expected across the gaps.
      }
      await new Promise((r) => setTimeout(r, SCAN_DELAY_MS));
    }
    if (hit) live++;
  }
  console.error(
    `Scanned ${live} live internal routes, ${byStopNo.size} distinct StopNos.`,
  );
  return byStopNo;
}

type Report = {
  ambiguous: { gtfsStopId: string; stopNo: number; ttName: string }[];
  directionMismatches: {
    gtfsDir: number;
    gtfsName: string | null;
    gtfsStopId: string;
    stopNo: number;
    ttDir: number;
    ttName: string;
  }[];
  newStopNos: number[];
  removedStopNos: number[];
  scanned: boolean;
  staleValues: { reason: string; stopId: string; stopNo: number }[];
  unmappedGtfs: { name: string; stopId: string }[];
};

async function main() {
  const offline = process.argv.includes("--offline");
  const asJson = process.argv.includes("--json");
  const db = new DatabaseSync(DB_PATH, { readOnly: true });

  const tramStops = gtfsTramStops(db);
  const mappedGtfs = new Set(
    Object.values(TRAM_STOP_MAP).filter((v): v is string => !!v),
  );

  const report: Report = {
    unmappedGtfs: [],
    staleValues: [],
    directionMismatches: [],
    ambiguous: [],
    newStopNos: [],
    removedStopNos: [],
    scanned: !offline,
  };

  // --- Offline: coverage gaps (GTFS tram stops with no StopNo) ---
  for (const [stopId, name] of tramStops)
    if (!mappedGtfs.has(stopId) && !KNOWN_UNMAPPED_GTFS.has(stopId))
      report.unmappedGtfs.push({ stopId, name });

  // --- Offline: stale map values (point at a missing or non-tram stop) ---
  for (const [key, gtfsStopId] of Object.entries(TRAM_STOP_MAP)) {
    if (!gtfsStopId) continue;
    if (!tramStops.has(gtfsStopId))
      report.staleValues.push({
        stopNo: Number(key),
        stopId: gtfsStopId,
        reason: stopName(db, gtfsStopId)
          ? "not a tram-served stop"
          : "stop_id not in GTFS",
      });
  }

  // --- Online: direction + StopNo drift ---
  if (!offline) {
    const scan = await scanTramTrackerDirections();
    const scanStopNos = new Set(scan.keys());
    const mapStopNos = new Set(Object.keys(TRAM_STOP_MAP).map(Number));

    for (const no of scanStopNos)
      if (!mapStopNos.has(no)) report.newStopNos.push(no);
    // Only entries that claim a GTFS stop. Null-entry stops mostly come from GetRouteStopsByRoute,
    // which the direction listings don't carry, so "gone from the scan" would fail on sound decisions.
    for (const no of mapStopNos)
      if (!scanStopNos.has(no) && TRAM_STOP_MAP[no] != null)
        report.removedStopNos.push(no);
    report.newStopNos.sort((a, b) => a - b);
    report.removedStopNos.sort((a, b) => a - b);

    for (const [key, gtfsStopId] of Object.entries(TRAM_STOP_MAP)) {
      if (!gtfsStopId) continue;
      const stopNo = Number(key);
      const tt = scan.get(stopNo);
      if (!tt) continue; // covered by removedStopNos
      if (tt.up.size !== 1) {
        report.ambiguous.push({ stopNo, gtfsStopId, ttName: tt.name });
        continue; // TramTracker lists it both ways — unverifiable
      }
      const gtfsDirs = tramDirections(db, gtfsStopId);
      if (gtfsDirs.size !== 1) continue; // terminus/both → can't be a swap
      const ttDir = [...tt.up][0] ? 1 : 0;
      const gtfsDir = [...gtfsDirs][0];
      if (ttDir !== gtfsDir)
        report.directionMismatches.push({
          stopNo,
          ttName: tt.name,
          ttDir,
          gtfsStopId,
          gtfsName: stopName(db, gtfsStopId),
          gtfsDir,
        });
    }
  }

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }

  // Ambiguous-stop warnings don't fail the run.
  const failures =
    report.directionMismatches.length +
    report.unmappedGtfs.length +
    report.staleValues.length +
    report.newStopNos.length +
    report.removedStopNos.length;
  process.exit(failures > 0 ? 1 : 0);
}

function printReport(r: Report) {
  const dir = (d: number) => (d === 1 ? "1 (citybound)" : "0 (outbound)");
  console.log("\n================ tram-stop bridge audit ================");

  console.log(
    `\nDirection mismatches (swaps): ${r.directionMismatches.length}`,
  );
  for (const m of r.directionMismatches)
    console.log(
      `  ✗ StopNo ${m.stopNo} "${m.ttName}" is TramTracker dir=${dir(m.ttDir)}, ` +
        `but mapped to GTFS ${m.gtfsStopId} "${m.gtfsName}" dir=${dir(m.gtfsDir)}`,
    );

  console.log(`\nUnmapped GTFS tram stops: ${r.unmappedGtfs.length}`);
  for (const u of r.unmappedGtfs)
    console.log(`  ✗ ${u.stopId} "${u.name}" — no TramTracker StopNo`);

  console.log(`\nStale map values: ${r.staleValues.length}`);
  for (const s of r.staleValues)
    console.log(`  ✗ StopNo ${s.stopNo} → ${s.stopId} (${s.reason})`);

  if (r.scanned) {
    console.log(`\nNew StopNos (in scan, not in map): ${r.newStopNos.length}`);
    if (r.newStopNos.length) console.log("  " + r.newStopNos.join(", "));
    console.log(
      `Removed StopNos (in map, gone from scan): ${r.removedStopNos.length}`,
    );
    if (r.removedStopNos.length)
      console.log("  " + r.removedStopNos.join(", "));
    console.log(
      `\nAmbiguous (TramTracker lists both directions — unverified): ${r.ambiguous.length}`,
    );
  } else {
    console.log("\n(direction + StopNo drift checks skipped — --offline)");
  }
  console.log("");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
