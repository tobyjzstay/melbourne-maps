// Measure a curated stop list against a full-network scan.
//
//   pnpm compare:tram-stops                 the newest scan in data/tram-stop-scans/
//   pnpm compare:tram-stops <file.json.gz>  a specific one
//
// Everything here is asked of a STORED scan rather than of the live network, so the list and the ground
// truth are the same instant and repeated runs are comparable. Re-scanning to answer a new question would
// silently change what's being compared against.
import { getTramDirectory } from "@/app/api/tram-sweep";
import {
  TRAM_SWEEP_CITY_CIRCLE,
  TRAM_SWEEP_CROSSOVERS,
  TRAM_SWEEP_ORIGINS,
  TRAM_SWEEP_STOPS,
  TRAM_SWEEP_TARGETED,
  TRAM_SWEEP_TERMINI,
} from "@/app/lib/tram-sweep-stops";
import fs from "node:fs";
import { promisify } from "node:util";
import { gunzip as gunzipCb } from "node:zlib";
import { listScans, type StopScan } from "./scan-tram-stops";

const gunzip = promisify(gunzipCb);

/** Trams visible from a set of stops, and how many times each was seen. */
function sightings(scan: StopScan, stops: number[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const stopNo of new Set(stops))
    for (const row of scan.boards[stopNo] ?? [])
      if (row.vehicleNo)
        out.set(row.vehicleNo, (out.get(row.vehicleNo) ?? 0) + 1);
  return out;
}

const pct = (a: number, b: number) =>
  b === 0 ? "—" : `${Math.round((a / b) * 100)}%`;
const quantile = (values: number[], q: number) =>
  values.length === 0
    ? 0
    : [...values].sort((a, b) => a - b)[Math.floor(values.length * q)];

async function main() {
  const file = process.argv[2] ?? listScans().at(-1);
  if (!file) {
    console.error("no scan found — run `pnpm scan:tram-stops` first");
    process.exit(1);
  }
  const scan: StopScan = JSON.parse(
    (await gunzip(fs.readFileSync(file))).toString(),
  );
  // Names come from the directory rather than the scan so old scans stay readable; it's cached for a day.
  const { points } = await getTramDirectory();
  const nameOf = (stopNo: number) => points.get(stopNo)?.name ?? "?";

  // Ground truth: every tram anyone could have seen at that instant, and the route each was running.
  const all = new Map<number, string>();
  for (const board of Object.values(scan.boards))
    for (const row of board)
      if (row.vehicleNo)
        all.set(row.vehicleNo, row.headBoardRouteNo || row.routeNo);

  console.log(`scan ${file}`);
  console.log(
    `  ${scan.scannedAt} · ${scan.stopsPolled} stops · ${all.size} trams running\n`,
  );

  const unique = [...new Set(TRAM_SWEEP_STOPS)];
  if (unique.length !== TRAM_SWEEP_STOPS.length)
    console.log(
      `  note: ${TRAM_SWEEP_STOPS.length - unique.length} StopNos are listed in more than one group. ` +
        `Not a cost — the sweep polls [...new Set(TRAM_SWEEP_STOPS)] — just a reminder that the ` +
        `per-group rows below overlap, so their trams don't sum to the union's\n`,
    );
  const sets: [string, number[]][] = [
    ["origins", TRAM_SWEEP_ORIGINS],
    ["crossovers", TRAM_SWEEP_CROSSOVERS],
    ["targeted", TRAM_SWEEP_TARGETED],
    ["termini", TRAM_SWEEP_TERMINI],
    ["city circle", TRAM_SWEEP_CITY_CIRCLE],
    ["ALL (deduped)", unique],
  ];
  console.log(
    "group           stops   trams   recall   sightings p50/max   seen once",
  );
  for (const [name, stops] of sets) {
    const seen = sightings(scan, stops);
    const counts = [...seen.values()];
    console.log(
      `  ${name.padEnd(14)}${String(new Set(stops).size).padStart(5)}` +
        `${String(seen.size).padStart(8)}${pct(seen.size, all.size).padStart(9)}` +
        `${`${quantile(counts, 0.5)}/${Math.max(0, ...counts)}`.padStart(20)}` +
        `${String(counts.filter((c) => c === 1).length).padStart(12)}`,
    );
  }

  // Leave-one-out: what the union loses if a group is dropped. A group can look strong alone and add
  // nothing, because the trams it sees are already covered — that difference is the only thing that
  // justifies its calls.
  const allSeen = sightings(scan, unique);
  console.log("\ngroup contribution (drop it and see what the union loses)");
  for (const [name, stops] of sets.slice(0, -2)) {
    if (stops.length === 0) continue;
    const without = new Set(stops);
    const rest = unique.filter((s) => !without.has(s));
    const restSeen = sightings(scan, rest);
    const lost = [...allSeen.keys()].filter((v) => !restSeen.has(v));
    console.log(
      `  without ${name.padEnd(13)} ${String(rest.length).padStart(3)} stops → ` +
        `${String(restSeen.size).padStart(3)} trams (${pct(restSeen.size, all.size)}), ` +
        `loses ${lost.length}`,
    );
  }

  // What the list misses, and where those trams actually were — the only stops that could have caught
  // them. Ranked by how many misses each would recover, so "add these N" is answerable rather than a
  // guess. Stops already in the list are excluded.
  const seen = sightings(scan, unique);
  const missed = [...all.keys()].filter((v) => !seen.has(v));
  console.log(`\nmissed ${missed.length} of ${all.size} trams`);
  const byRoute = new Map<string, number>();
  for (const v of missed)
    byRoute.set(all.get(v)!, (byRoute.get(all.get(v)!) ?? 0) + 1);
  console.log(
    "  by route: " +
      [...byRoute]
        .sort((a, b) => b[1] - a[1])
        .map(([r, n]) => `${r}:${n}`)
        .join("  "),
  );

  const inList = new Set(unique);
  const candidates = new Map<number, Set<number>>();
  for (const [stopNo, board] of Object.entries(scan.boards)) {
    if (inList.has(Number(stopNo))) continue;
    for (const row of board)
      if (row.vehicleNo && !seen.has(row.vehicleNo)) {
        if (!candidates.has(Number(stopNo)))
          candidates.set(Number(stopNo), new Set());
        candidates.get(Number(stopNo))!.add(row.vehicleNo);
      }
  }
  // Greedy cover: take the stop that recovers the most still-missing trams, repeat.
  const remaining = new Set(missed);
  const picks: [number, number][] = [];
  while (remaining.size > 0) {
    let best = -1,
      bestN = 0;
    for (const [stopNo, trams] of candidates) {
      const n = [...trams].filter((v) => remaining.has(v)).length;
      if (n > bestN) {
        bestN = n;
        best = stopNo;
      }
    }
    if (best < 0) break;
    for (const v of candidates.get(best)!) remaining.delete(v);
    picks.push([best, bestN]);
  }
  console.log(
    `\nstops that would close the gap: ${picks.length}` +
      (remaining.size ? ` (+${remaining.size} unreachable)` : ""),
  );
  let cum = 0;
  const marks = picks
    .map(([, n], i) => {
      cum += n;
      return [i + 1, cum] as const;
    })
    .filter(([i]) => [5, 10, 20, 40, 80].includes(i));
  console.log(
    "  " +
      marks.map(([i, c]) => `top ${i} → ${c}/${missed.length}`).join("   "),
  );
  console.log("  best 10:");
  for (const [stopNo, n] of picks.slice(0, 10))
    console.log(
      `    ${String(n).padStart(2)} trams  ${stopNo}  ${nameOf(stopNo)}`,
    );

  const dead = unique.filter((s) => (scan.boards[s] ?? []).length === 0);
  console.log(`\nstops in the list whose board was empty: ${dead.length}`);
  for (const stopNo of dead) console.log(`    ${stopNo}  ${nameOf(stopNo)}`);

  // Per-route recall. A route whose trams TramTracker won't describe individually has nothing to fall
  // back on, so a gap there costs more than the headline number suggests — route 35 above all.
  const perRoute = new Map<string, { seen: number; total: number }>();
  for (const [vehicleNo, route] of all) {
    if (!perRoute.has(route)) perRoute.set(route, { seen: 0, total: 0 });
    const entry = perRoute.get(route)!;
    entry.total++;
    if (seen.has(vehicleNo)) entry.seen++;
  }
  const partial = [...perRoute].filter(([, c]) => c.seen < c.total);
  console.log(
    `\nroutes not fully covered: ${partial.length} of ${perRoute.size}`,
  );
  for (const [route, c] of partial.sort(
    (a, b) => a[1].seen / a[1].total - b[1].seen / b[1].total,
  ))
    console.log(`    route ${route.padEnd(4)} ${c.seen}/${c.total}`);
  const r35 = perRoute.get("35");
  if (r35) {
    const counts = [...all]
      .filter(([, r]) => r === "35")
      .map(([v]) => seen.get(v) ?? 0);
    console.log(
      `\nroute 35 (no per-tram endpoint, boards are its only source):`,
    );
    console.log(
      `    ${r35.seen}/${r35.total} trams · sightings each: ${counts.join(", ")}`,
    );
  }
  process.exit(0);
}

void main();
