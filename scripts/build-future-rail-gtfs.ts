/**
 * Build a mock GTFS feed for the not-yet-operational rail lines (SRL, Melbourne
 * Airport Rail) and pack it as an outer zip-of-zips at data/source/future.zip:
 *
 *   future.zip
 *     srl/google_transit.zip   (agency/routes/trips/stops/stop_times/shapes .txt)
 *     mar/google_transit.zip
 *
 * The geometry + station snapping is reused verbatim from the existing OSM builder
 * (app/api/future-rail.ts → getSrlData/getMarData); this script only serialises its
 * output to GTFS text. The OSM fetch happens here at build time, not at request time.
 *
 * The lines aren't operational, so stop_times carry no clock times (ordering is by
 * stop_sequence) and there is no calendar (⇒ the ingest reports 0 running days).
 *
 * Run: `pnpm run generate:future-rail`, then `pnpm run ingest` (which ingests this
 * archive alongside the PTV feed) and `pnpm run migrate:skips`.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import JSZip from "jszip";
import type {
  Agency,
  Direction,
  Route,
  Shape,
  GtfsStop,
  StopTime,
  Trip,
} from "@/types/gtfs";
import type { FutureRailPayload } from "../app/api/future-rail";
import { DATA_DIR } from "../app/api/gtfs-data";
import { getMarData } from "../app/api/mar";
import { getSrlData } from "../app/api/srl";

// The real operator's own agency record, copied verbatim from the PTV feed rather than invented.
//
// These lines are Transport Victoria's; a mock feed is how WE carry them until they open, which is a
// fact about our pipeline and not about who runs them. Declaring a separate "Future Rail (mock)" agency
// put that implementation detail in the data — visible wherever an agency is shown, and pointing at
// example.invalid — and made the agency the thing other code reached for when it wanted to ask "is this
// future rail". The FEED answers that question (Feed.SRL / Feed.MAR), which is what the rest of the app
// already keys off; see the station builder, which used to ask about the agency and now asks the feed.
const AGENCY_ID = "1";
const AGENCY_NAME = "Transport Victoria";
const AGENCY_URL =
  "https://transport.vic.gov.au/?utm_source=open_data_click_agency&utm_medium=open_data_agency_click&utm_campaign=open_data_click";
const AGENCY_FARE_URL =
  "https://transport.vic.gov.au/tickets-and-myki?utm_source=open_data_click_fare&utm_medium=open_data_fare_click&utm_campaign=open_data_click";
const AGENCY_LANG = "EN";
const SERVICE_ID = "T0"; // no calendar row ⇒ pat_days = 0 ("not yet operational")
const TIMEZONE = "Australia/Melbourne";

// Minimal RFC-4180 field: quote only when needed.
const csv = (v: unknown): string => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// Serialise typed rows to a GTFS table. `columns` are keys of the row's GTFS record type, so a
// mistyped or drifted column name is a compile error; each row is emitted in column order from the
// same object, so the header and values can't fall out of sync. A column absent from a row → blank.
const table = <T>(
  columns: readonly (keyof T & string)[],
  rows: readonly T[],
): string =>
  [
    columns.join(","),
    ...rows.map((row) => columns.map((c) => csv(row[c])).join(",")),
  ].join("\n") + "\n";

// FutureRailPayload → the six GTFS text files (filename → contents).
function toGtfs(payload: FutureRailPayload): Record<string, string> {
  const meta = payload.metadata;
  const files: Record<string, string> = {
    "agency.txt": table<Agency>(
      [
        "agency_id",
        "agency_name",
        "agency_url",
        "agency_timezone",
        "agency_lang",
        "agency_fare_url",
      ],
      [
        {
          agency_id: AGENCY_ID,
          agency_name: AGENCY_NAME,
          agency_url: AGENCY_URL,
          agency_timezone: TIMEZONE,
          agency_lang: AGENCY_LANG,
          agency_fare_url: AGENCY_FARE_URL,
        },
      ],
    ),
    "routes.txt": table<Route>(
      [
        "route_id",
        "agency_id",
        "route_short_name",
        "route_long_name",
        "route_type",
        "route_color",
        "route_text_color",
      ],
      // payload.routes are already Route[]; just attach the operator.
      payload.routes.map((route) => ({ ...route, agency_id: AGENCY_ID })),
    ),
    // One trip per emitted shape (each variant × direction).
    "trips.txt": table<Trip>(
      [
        "route_id",
        "service_id",
        "trip_id",
        "trip_headsign",
        "direction_id",
        "shape_id",
      ],
      Object.entries(meta).map(([shapeId, m]) => ({
        route_id: m.route_id as Route["route_id"], // synthetic id, not in the generated RouteId union
        service_id: SERVICE_ID,
        trip_id: m.trip_id,
        trip_headsign: m.headsign,
        direction_id: m.direction as Direction,
        shape_id: shapeId,
      })),
    ),
    "stops.txt": table<GtfsStop>(
      ["stop_id", "stop_name", "stop_lat", "stop_lon"],
      payload.stops.map((stop) => ({
        stop_id: stop.stop_id,
        stop_name: stop.stop_name,
        stop_lat: stop.lat,
        stop_lon: stop.lon,
      })),
    ),
  };

  // stop_times: each variant's own ordered stops, no clock times (arrival/departure omitted → blank).
  // stopsByShape is stored in dir-0 order, so reverse it for direction 1 — otherwise both directions
  // share a stop sequence and collapse into one GTFS pattern (only one direction would surface).
  const stopTimeRows: StopTime[] = [];
  for (const [shapeId, stopIds] of Object.entries(payload.stopsByShape)) {
    const m = meta[shapeId];
    if (!m?.trip_id) continue;
    const seq = m.direction === 1 ? [...stopIds].reverse() : stopIds;
    seq.forEach((stopId, i) =>
      stopTimeRows.push({
        trip_id: m.trip_id,
        stop_id: stopId,
        stop_sequence: i + 1,
      }),
    );
  }
  files["stop_times.txt"] = table<StopTime>(
    ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"],
    stopTimeRows,
  );

  // shapes: decode each shape's flat [lat, lon, …] geometry into GTFS points.
  const shapeRows: Shape[] = [];
  for (const [shapeId, idx] of Object.entries(payload.shapeIndex)) {
    const flat = payload.geometries[idx] ?? [];
    for (let i = 0; i + 1 < flat.length; i += 2)
      shapeRows.push({
        shape_id: shapeId,
        shape_pt_lat: flat[i],
        shape_pt_lon: flat[i + 1],
        shape_pt_sequence: i / 2 + 1,
      });
  }
  files["shapes.txt"] = table<Shape>(
    ["shape_id", "shape_pt_lat", "shape_pt_lon", "shape_pt_sequence"],
    shapeRows,
  );

  return files;
}

async function innerZip(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: "nodebuffer" });
}

async function main() {
  const feeds: [string, FutureRailPayload][] = [
    ["srl", await getSrlData()],
    ["mar", await getMarData()],
  ];
  const outer = new JSZip();
  for (const [feed, payload] of feeds) {
    outer.file(`${feed}/google_transit.zip`, await innerZip(toGtfs(payload)));
    console.log(
      `${feed}: ${payload.routes.length} routes, ${Object.keys(payload.metadata).length} trips/shapes, ${payload.stops.length} stops`,
    );
  }
  const out = join(DATA_DIR, "source", "future.zip");
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, await outer.generateAsync({ type: "nodebuffer" }));
  console.log(`Wrote ${out}`);
}

// Exit explicitly: the OSM fetch leaves a keep-alive socket in the agent pool, which
// keeps the event loop alive so the process would otherwise hang after writing the zip.
main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
