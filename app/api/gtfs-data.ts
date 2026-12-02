import { join } from "node:path";

// ─── Shared layout for the pre-built GTFS store ────────────────────────────────
// The ingest script (scripts/ingest-gtfs.ts) builds a single SQLite database offline; the API
// handlers query it at runtime. Everything lives under ./data (gitignored).

export const DATA_DIR =
  process.env.GTFS_DATA_DIR ?? join(process.cwd(), "data");
export const DB_PATH = join(DATA_DIR, "gtfs.sqlite");
export const SOURCE_ZIP = join(DATA_DIR, "source", "gtfs.zip");
// Optional synthetic feed (SRL / Melbourne Airport Rail), built by generate:future-rail. A zip-of-
// zips like the PTV archive (srl/google_transit.zip, mar/google_transit.zip); ingested if present.
export const FUTURE_ZIP = join(DATA_DIR, "source", "future.zip");

// Pre-built OSM tram track layout, gzipped (scripts/build-tram-tracks.ts), so /api/tram-track
// needn't hit Overpass at runtime (slow and often busy). Missing → live fetch.
export const TRAM_TRACK_PATH = join(DATA_DIR, "tram-track.json.gz");

// Pre-built OSM heavy-rail network, gzipped (scripts/build-rail-tracks.ts); a runtime Overpass
// query for all of Victoria is slow. Missing → live fetch.
export const RAIL_TRACK_PATH = join(DATA_DIR, "rail-track.json.gz");

// GTFS-stop ↔ TramTracker-stop bridge, gzipped (scripts/build-tram-stops.ts, matched by
// coordinates). Missing → TramTracker features fall back to PTV.
export const TRAM_STOPS_PATH = join(DATA_DIR, "tram-stops.json.gz");

// Per-stop TramTracker detail keyed by StopNo, gzipped (scripts/build-tram-stop-info.ts, from
// GetStopInformation). Missing → the stop panel omits the extra detail.
export const TRAM_STOP_INFO_PATH = join(DATA_DIR, "tram-stop-info.json.gz");

// Feed folders inside the outer zip-of-zips. Folder 4 is metro+regional bus (its stop_times.txt
// alone is ~565 MB); folder 11 is SkyBus, which shares route_type 3 with buses, hence its own key.
export const BUS_FOLDER = "4";
export const SKYBUS_FOLDER = "11";
