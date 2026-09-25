// Generates app/lib/station-ids.ts — the StationId union, the station counterpart to route-ids.ts.
// A station id had no type of its own: Stop["stop_id"] is UniqueId, which is `string`.
//
//   pnpm run generate:station-ids
import { DB_PATH } from "@/app/api/gtfs-data";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const OUTPUT_PATH = "generated/station-ids.ts";

type Station = { name: string; stopId: string };

/** `vic:rail:ASY` → `STATION_ASY`; a station outside Victoria keeps its state (`nsw:rail:ABY` →
 *  `STATION_NSW_ABY`). Codes are not unique across states — Boronia and Bordertown are both BOR. */
function keyOf(stopId: string): string {
  const parts = stopId.split(":");
  const code = parts[parts.length - 1];
  const state = parts.length > 2 ? parts[0] : "";
  const prefix = state && state !== "vic" ? `${state}_` : "";
  return `STATION_${prefix}${code}`.toUpperCase().replace(/[^A-Z0-9_]+/g, "_");
}

async function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  // location_type 1 IS the GTFS definition of a station, so no id-prefix filter is needed: the
  // vic:rail namespace also holds the accessibility feed's entrances and lifts, which are 0/2.
  const stations: Station[] = (
    db
      .prepare("SELECT json FROM stops WHERE location_type = 1")
      .all() as Array<{ json: string }>
  )
    .map((row) => JSON.parse(row.json))
    .map((stop) => ({
      name: String(stop.stop_name ?? stop.stop_id),
      stopId: String(stop.stop_id),
    }));
  db.close();
  if (stations.length === 0)
    throw new Error(`${DB_PATH}: no stations — is the store ingested?`);

  stations.sort((a, b) => a.name.localeCompare(b.name, "en"));

  const taken = new Map<string, string>();
  for (const station of stations) {
    const key = keyOf(station.stopId);
    const clash = taken.get(key);
    if (clash)
      throw new Error(
        `${OUTPUT_PATH}: ${key} maps both ${clash} and ${station.stopId}`,
      );
    taken.set(key, station.stopId);
  }

  const output =
    "export const StationId = {\n" +
    stations
      .map(
        (station) =>
          `  ${keyOf(station.stopId)}: ${JSON.stringify(station.stopId)},\n`,
      )
      .join("") +
    "} as const;\n" +
    "\nexport type StationId = (typeof StationId)[keyof typeof StationId];\n";

  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, output);
  console.info(`${OUTPUT_PATH}: ${stations.length} stations`);
}

main();
