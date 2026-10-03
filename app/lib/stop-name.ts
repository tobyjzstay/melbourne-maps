import { Feed } from "@/types/feed";

export const REPLACEMENT_BUS_PLATFORM_CODE = "Replacement bus";

/** Id prefix for a stop that exists in TramTracker and nowhere in the GTFS feed — `tt:1297`.
 *
 *  These are stops of ours, not the feed's: nothing in stop_times, trips or transfers will ever
 *  reference one, and the prefix is what says so at a glance. Minted by the ingest (see
 *  scripts/build-stop-fields.ts) for every StopNo the bridge maps to `null`. */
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

// A bus/coach stop's passenger number: its PTV Timetable stop id — the "Stop ID" on the physical flag.
// Null for non-bus stops or when the stop has no PTV id. (GTFS stop_code is unusable here — it's always
// a copy of stop_id in this feed.) Read off the stop since ingest derives it; it used to be re-parsed
// out of the stop_url on every call, for every stop in the search index.
export const busStopNumber = (stop: {
  modes?: string[] | null;
  ptvId?: number | null;
}): string | null => {
  if (!stop.modes?.some((mode) => BUS_FLAG_FEEDS.has(mode))) return null;
  return stop.ptvId == null ? null : String(stop.ptvId);
};

/** The name to SHOW for a stop.
 *
 *  There is only one: the stop carries TramTracker's form where TramTracker knows it ("Melrose St &
 *  Flemington Rd", what the stop's own flag says) and the feed's everywhere else, resolved at ingest —
 *  see Stop.name. This just cleans it for display.
 *
 *  It used to take a `debugMode` flag and choose between two names the client carried side by side, so
 *  that the TramTracker overlay's labels and the GTFS stops' labels read differently either side of the
 *  dashed link between them. The overlay draws its own names from its own records, so it did not need
 *  the stops to disagree with themselves to make the point.
 *
 *  One rule in one place because the stop is named in four: the map label, the panel header, the stop
 *  list and the search row. They disagreed — the map said "Melrose St & Flemington Rd" while the panel
 *  and the search row both said "Melrose St/Flemington Rd". */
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

/** The canonical form of a connecting-station name, used as the key in generated/stations.ts.
 *
 *  TramTracker's own capitalisation varies — it reports both "Flagstaff Station" and "Flagstaff
 *  station", which used to be two separate entries in that file. Only the first letter of each word is
 *  touched, never the rest, so names that carry internal capitals survive: "Jolimont-MCG" keeps MCG and
 *  "McKinnon" keeps its K, where a lowercase-then-capitalise pass would give "Jolimont-Mcg" and
 *  "Mckinnon". Match on `stationKey(a) === stationKey(b)` case-insensitively — see getTramTrackerStopInfo. */
export const stationKey = (name: string): string =>
  name
    .trim()
    .replace(/\s+/g, " ")
    .replace(
      /(^|[\s\-(/])([a-z])/g,
      (_, sep, letter) => sep + letter.toUpperCase(),
    );
