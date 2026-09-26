import { DB_PATH } from "@/app/api/gtfs-data";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const OUTPUT_PATH = "generated/station-ids.ts";

type Station = {
  name: string;
  stopId: string;
};

async function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const stations: Station[] = (
    db
      .prepare("SELECT json FROM stops WHERE location_type = 1")
      .all() as Array<{ json: string }>
  ).map((row) => {
    const stop = JSON.parse(row.json) as {
      stop_id: string;
      stop_name?: string;
    };
    return { name: stop.stop_name ?? stop.stop_id, stopId: stop.stop_id };
  });
  db.close();

  if (stations.length === 0)
    throw new Error(`${DB_PATH}: no stations — is the store ingested?`);

  stations.sort(compareStations);
  assertUniqueKeys(stations);

  const output =
    `export const StationId = {\n${entries(stations)}} as const;\n` +
    `\nexport type StationId = (typeof StationId)[keyof typeof StationId];\n`;

  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, output);
  console.info(`${OUTPUT_PATH}: ${stations.length} stations`);
}

function compareStations(stationA: Station, stationB: Station): number {
  return stationA.name.localeCompare(stationB.name, "en");
}

function assertUniqueKeys(stations: Station[]): void {
  const taken = new Map<string, string>();
  for (const station of stations) {
    const key = getStationIdKey(station.stopId);
    const clash = taken.get(key);
    if (clash)
      throw new Error(
        `${OUTPUT_PATH}: ${key} maps both ${clash} and ${station.stopId}`,
      );
    taken.set(key, station.stopId);
  }
}

function entries(stations: Station[]): string {
  let output = "";
  for (const station of stations) {
    output += `  ${getStationIdKey(station.stopId)}: "${station.stopId}",\n`;
  }
  return output;
}

function getStationIdKey(stopId: string): string {
  const parts = stopId.split(":");
  const code = parts[parts.length - 1];
  const state = parts.length > 2 ? parts[0] : "";
  const prefix = state && state !== "vic" ? `${state}_` : "";
  return `STATION_${prefix}${code}`.toUpperCase().replace(/[^A-Z0-9_]+/g, "_");
}

main();
