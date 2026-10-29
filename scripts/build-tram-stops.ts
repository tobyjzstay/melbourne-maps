// Offline builder for the TramTracker stop directory, and for the generated mirror of the bridge.
//
// It does NOT match anything. Pairing a TramTracker StopNo with a GTFS stop is a decision recorded by
// hand in app/lib/tram-stops.ts, audited by `pnpm check:tram-stops`; an automatic matcher used to
// propose those pairs here, and re-running it produced a fresh opinion on 1600 stops that were already
// settled — noise around the handful that actually changed.
//
// So this asks a narrower question: what has TramTracker ADDED? Every StopNo it currently lists is
// written to generated/tram-stops.ts with the bridge's own value for it, and a StopNo the bridge has
// never seen is written as `null`. Diff that file against app/lib/tram-stops.ts and the only lines that
// differ are the new stops, each waiting for a decision.
//
//   pnpm run generate:tram-stops
import { DB_PATH, TRAM_STOPS_PATH } from "@/app/api/gtfs-data";
import { ttGetRouteStopsByRoute } from "@/app/api/tramtracker/ws3";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gzip = promisify(zlib.gzip);

// The bridge as it should look for TramTracker's CURRENT directory: every StopNo it lists, against the
// value app/lib/tram-stops.ts holds for it (`null` where the bridge has none, and `null` for a StopNo
// the bridge has never seen). Same declaration as the hand-maintained file so the two diff line for line.
const MIRROR_PATH = "generated/tram-stops.ts";
const BRIDGE_PATH = "app/lib/tram-stops.ts";

async function main() {
  const routeNos = loadTramRouteNumbers();
  console.log(`Fetching TramTracker stops for ${routeNos.length} routes…`);
  const ttStops = await fetchTramTrackerStops(routeNos);
  console.log(`TramTracker stops: ${ttStops.length}`);

  const bridge = TRAM_STOP_MAP as Record<number, string | null>;
  const known = (stopNo: number) =>
    Object.prototype.hasOwnProperty.call(bridge, stopNo);

  // The directory itself: TramTracker's stops at TramTracker's own coordinates, with nothing of ours
  // added. What the debug overlay draws (see app/map/tt-stops.tsx) and what the stop-info builder reads.
  const stops = ttStops.map((ttStop) => ({
    stopNo: ttStop.stopNo,
    name: ttStop.name,
    description: ttStop.description,
    suburb: ttStop.suburb,
    lat: ttStop.lat,
    lon: ttStop.lon,
    isCityStop: ttStop.isCityStop,
    isPlatformStop: ttStop.isPlatformStop,
    stopLength: ttStop.stopLength,
    connections: ttStop.connections,
    routes: ttStop.routes,
  }));

  const added = stops.filter((stop) => !known(stop.stopNo));
  const gone = Object.keys(bridge)
    .map(Number)
    .filter((stopNo) => !stops.some((stop) => stop.stopNo === stopNo));
  console.log(
    `In the bridge: ${stops.length - added.length}/${stops.length}. New StopNos (written as null): ${added.length}`,
  );
  for (const stop of added)
    console.log(`  + ${stop.stopNo} "${stop.name}" (${stop.suburb})`);
  // Not written anywhere — the mirror only covers what TramTracker lists — but worth saying out loud,
  // since a StopNo that has left the directory is the other half of the same drift.
  if (gone.length > 0)
    console.log(
      `Bridge entries TramTracker no longer lists: ${gone.length} (${gone.join(", ")})`,
    );

  const body = await gzip(JSON.stringify({ stops }));
  await writeFile(TRAM_STOPS_PATH, body);
  console.log(
    `Wrote ${TRAM_STOPS_PATH} — ${stops.length} stops, ${body.length} bytes gz`,
  );

  await mkdir(dirname(MIRROR_PATH), { recursive: true });
  await writeFile(
    MIRROR_PATH,
    mirrorModule(
      stops.map((stop) => stop.stopNo),
      await bridgeComments(),
    ),
  );
  console.log(`Wrote ${MIRROR_PATH} — ${stops.length} stops`);
}

/** The trailing comment on each bridge entry ("// terminus"), read off the file itself — the imported
 *  object has values only. Carried into the mirror so a diff of the two files shows the StopNos that
 *  differ and nothing else; without them, forty annotated lines differ on every run and bury the one
 *  that matters. */
async function bridgeComments(): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  for (const line of (await readFile(BRIDGE_PATH, "utf8")).split("\n")) {
    const match = /^ {2}(\d+): (?:null|"[^"]*"),(\s*\/\/.*)$/.exec(line);
    if (match) out.set(Number(match[1]), match[2]);
  }
  return out;
}

function mirrorModule(
  stopNos: number[],
  comments: Map<number, string>,
): string {
  const bridge = TRAM_STOP_MAP as Record<number, string | null>;
  let body = "";
  for (const stopNo of [...stopNos].sort((a, b) => a - b)) {
    const stopId = bridge[stopNo] ?? null;
    const value = stopId === null ? "null" : `"${stopId}"`;
    body += `  ${stopNo}: ${value},${comments.get(stopNo) ?? ""}\n`;
  }
  return `export const TRAM_STOP_MAP: Record<number, string | null> = {\n${body}};\n`;
}

// ─── TramTracker's directory ───────────────────────────────────────────────────
// GetRouteStopsByRoute: one call per route covers BOTH directions and carries the sequence, suburb and
// connection flags that GetListOfStopsByRouteNoAndDirection drops. 24 calls instead of 260.

type TramTrackerStop = {
  connections: { buses: boolean; trains: boolean; trams: boolean };
  description: string;
  isCityStop: boolean;
  isPlatformStop: boolean;
  lat: number;
  lon: number;
  name: string;
  routes: { routeNo: string; sequence: number; up: boolean }[];
  stopLength: number;
  stopNo: number;
  suburb: string;
};

function loadTramRouteNumbers(): string[] {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const rows = db
    .prepare(
      `SELECT DISTINCT json_extract(json, '$.route_short_name') AS short_name
         FROM routes
        WHERE route_type = 0 AND json_extract(json, '$.route_short_name') != ''`,
    )
    .all() as { short_name: string }[];
  db.close();
  return rows.map((row) => row.short_name).filter(Boolean);
}

async function fetchTramTrackerStops(
  routeNos: string[],
): Promise<TramTrackerStop[]> {
  const byStopNo = new Map<number, TramTrackerStop>();
  for (const routeNo of routeNos) {
    let rows;
    try {
      rows = await ttGetRouteStopsByRoute(routeNo);
    } catch (error) {
      console.warn(`  route ${routeNo}: ${String(error)}`);
      continue;
    }
    for (const row of rows ?? []) {
      let stop = byStopNo.get(row.StopNo);
      if (!stop) {
        stop = {
          stopNo: row.StopNo,
          name: row.StopName,
          description: row.Description,
          suburb: row.SuburbName,
          lat: row.Latitude,
          lon: row.Longitude,
          isCityStop: row.IsCityStop,
          isPlatformStop: row.IsPlatformStop,
          stopLength: row.StopLength,
          connections: {
            buses: row.HasConnectingBuses,
            trains: row.HasConnectingTrains,
            trams: row.HasConnectingTrams,
          },
          routes: [],
        };
        byStopNo.set(row.StopNo, stop);
      }
      stop.routes.push({ routeNo, up: row.UpStop, sequence: row.StopSequence });
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return [...byStopNo.values()].sort((a, b) => a.stopNo - b.stopNo);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
