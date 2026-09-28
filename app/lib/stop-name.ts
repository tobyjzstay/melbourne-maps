import { Feed } from "@/types/feed";

export const REPLACEMENT_BUS_PLATFORM_CODE = "Replacement bus";

export const isRailReplacementStop = (stop: {
  platform_code?: string | null;
}): boolean => stop.platform_code === REPLACEMENT_BUS_PLATFORM_CODE;

// Road-mode feeds whose passenger stop number is the PTV "Stop ID" printed on the flag (not a tram
// number). Trams carry their own number in the name ("#45"); trains use platforms instead.
const BUS_FLAG_FEEDS = new Set<string>([
  Feed.Bus,
  Feed.RegionalBus,
  Feed.Coach,
]);

// A bus/coach stop's passenger number: the PTV Timetable stop id parsed from its stop_url
// (…/stop/{id}/…) — the "Stop ID" on the physical flag. Null for non-bus stops or when the stop
// carries no PTV url (GTFS stop_code is unusable — it's always a copy of stop_id in this feed).
export const busStopNumber = (stop: {
  modes?: string[] | null;
  stop_url?: string | null;
}): string | null => {
  if (!stop.modes?.some((mode) => BUS_FLAG_FEEDS.has(mode))) return null;
  return stop.stop_url?.match(/\/stop\/(\d+)\//)?.[1] ?? null;
};

/** The name to SHOW for a stop.
 *
 *  TramTracker's where there is one — the cleaner "Melrose St & Flemington Rd" form, and what is printed
 *  on the stop's own flag — falling back to the feed's, which off the tram network is all there is.
 *
 *  DEBUG mode flips it. That is when the TramTracker overlay is on screen drawing its stops at their own
 *  coordinates with their own names beside these, and two labels reading identically either side of the
 *  dashed link would say nothing about the bridge between them. See app/map/stops.tsx.
 *
 *  One rule in one place because the stop is named in four: the map label, the panel header, the stop
 *  list and the search row. They disagreed — the map said "Melrose St & Flemington Rd" while the panel
 *  and the search row both said "Melrose St/Flemington Rd". */
export function stopDisplayName(
  stop:
    { stop_name?: string | null; tt_name?: string | null } | null | undefined,
  debugMode = false,
): string {
  if (!stop) return "";
  return formatStopName(
    debugMode
      ? (stop.stop_name ?? stop.tt_name)
      : (stop.tt_name ?? stop.stop_name),
  );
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
