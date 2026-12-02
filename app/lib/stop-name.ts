import { Feed } from "@/types/feed";

export const REPLACEMENT_BUS_PLATFORM_CODE = "Replacement bus";

/** Id prefix for a stop that exists only in TramTracker (`tt:1297`), so nothing in stop_times, trips
 *  or transfers references it. Minted by scripts/build-stop-fields.ts for every StopNo the bridge maps
 *  to `null`. */
export const TT_STOP_PREFIX = "tt:";

export const isRailReplacementStop = (stop: {
  platformCode?: string | null;
}): boolean => stop.platformCode === REPLACEMENT_BUS_PLATFORM_CODE;

// Road-mode feeds whose passenger stop number is the PTV "Stop ID" printed on the flag (not a tram
// number). Trams carry their own number in the name ("#45"); trains use platforms instead.
const BUS_FLAG_FEEDS = new Set<string>([
  Feed.Bus,
  Feed.RegionalBus,
  Feed.Coach,
]);

// The PTV "Stop ID" on the physical flag. GTFS stop_code is unusable: it's a copy of stop_id here.
export const busStopNumber = (stop: {
  modes?: string[] | null;
  ptvId?: number | null;
}): string | null => {
  if (!stop.modes?.some((mode) => BUS_FLAG_FEEDS.has(mode))) return null;
  return stop.ptvId == null ? null : String(stop.ptvId);
};

/** The stop name to show. Ingest already resolved TramTracker's form where it has one ("Melrose St &
 *  Flemington Rd") and the feed's elsewhere (see Stop.name); this only cleans it. Used for the map
 *  label, panel header, stop list and search row so they can't disagree. */
export function stopDisplayName(
  stop: { name?: string | null } | null | undefined,
): string {
  return stop ? formatStopName(stop.name) : "";
}

export function formatStopName(name: string | undefined | null): string {
  if (!name) return "";
  const cleaned = name
    .replace(/^\d+[A-Za-z]?-(?=\D)/, "")
    .replace(/\s*#[A-Za-z0-9]+\s*$/, "")
    .replace(/(\bRailway Station\b)\s*\([^)]*\)\s*$/i, "$1")
    .replace(/\bRailway Station\b/gi, "Station")
    .trim();
  return cleaned || name;
}

/** The key for a connecting-station name in generated/stations.ts. TramTracker's capitalisation varies
 *  ("Flagstaff Station"/"Flagstaff station"). Only each word's first letter is touched, so "Jolimont-MCG"
 *  and "McKinnon" survive where lowercase-then-capitalise would give "Jolimont-Mcg". */
export const stationKey = (name: string): string =>
  name
    .trim()
    .replace(/\s+/g, " ")
    .replace(
      /(^|[\s\-(/])([a-z])/g,
      (_, sep, letter) => sep + letter.toUpperCase(),
    );
