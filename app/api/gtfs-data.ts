import { join } from "node:path";

// ─── Shared layout for the pre-built GTFS store ────────────────────────────────
// The ingest script (scripts/ingest-gtfs.ts) builds a single SQLite database
// offline; the API handlers query it at runtime. Everything the client needs —
// including the derived shape structures — now lives in SQLite (no blob files).
// Everything lives under ./data (gitignored).

export const DATA_DIR =
  process.env.GTFS_DATA_DIR ?? join(process.cwd(), "data");
export const DB_PATH = join(DATA_DIR, "gtfs.sqlite");
export const SOURCE_ZIP = join(DATA_DIR, "source", "gtfs.zip");
// Optional synthetic feed (SRL / Melbourne Airport Rail), built by generate:future-rail. A zip-of-
// zips like the PTV archive (srl/google_transit.zip, mar/google_transit.zip); ingested if present.
export const FUTURE_ZIP = join(DATA_DIR, "source", "future.zip");

// Pre-built OSM tram track layout, gzipped. Generated offline by
// scripts/build-tram-tracks.ts so /api/tram-track serves it instantly instead of
// hitting Overpass at runtime (which is slow and often busy). Missing → live fetch.
export const TRAM_TRACK_PATH = join(DATA_DIR, "tram-track.json.gz");

// Pre-built OSM heavy-rail track network, gzipped. Generated offline by
// scripts/build-rail-tracks.ts so /api/rail-track serves it instantly instead of
// hitting Overpass at runtime (a slow whole-of-Victoria query). Missing → live fetch.
export const RAIL_TRACK_PATH = join(DATA_DIR, "rail-track.json.gz");

// Pre-built GTFS-stop ↔ TramTracker-stop bridge, gzipped. Generated offline by
// scripts/build-tram-stops.ts (matches TramTracker's stop directory to GTFS tram
// stops by coordinates), so TramTracker predictions can be mapped to GTFS stops at
// runtime. Missing → TramTracker features fall back to PTV.
export const TRAM_STOPS_PATH = join(DATA_DIR, "tram-stops.json.gz");

// Per-stop TramTracker detail (accessibility, fare zone, shelter, connecting services),
// keyed by TramTracker StopNo, gzipped. Generated offline by scripts/build-tram-stop-info.ts
// from GetStopInformation. Missing → the stop panel simply omits the extra detail.
export const TRAM_STOP_INFO_PATH = join(DATA_DIR, "tram-stop-info.json.gz");

// Feed folders inside the outer zip-of-zips. Folder 4 is metropolitan+regional
// bus (its stop_times.txt alone is ~565 MB); folder 11 is SkyBus, which shares
// route_type 3 with regular buses so it gets a synthetic feed key.
export const BUS_FOLDER = "4";
export const SKYBUS_FOLDER = "11";

// Depot stop IDs. A shape whose last stop is a depot is classified as a "depot"
// variant (ingest → shapes.kind) rather than a real route branch.
export const DEPOT_STOP_IDS = new Set<string>([
  "18396",
  "19072",
  "19264",
  "19602",
  "19369",
  "19721",
  "19443",
  "19759",
  "20532",
  "20533",
  "16767",
  "16747",
  "16720",
  "17319",
  "17318",
  "18343",
  "19389",
  "19742",
  "4204",
  "6103",
]);
