import { isRailReplacementStop } from "./stop-name";
import { Feed } from "@/types/feed";
import { Stop } from "@/types/stop";

// Rail / regional-rail modes — the modes whose stops are grouped into a station (Metro + Regional).
export const RAIL_MODES = new Set<string>([Feed.Train, Feed.RegionalTrain]);

// A rail station: the parent station's rail platforms, plus its display name.
export type RailStation = { id: string; name: string; stops: Stop[] };

// The short station code from a parent-station id ("vic:rail:MCE" → "MCE"), for the station route-badge.
export const stationCode = (id: string) =>
  id.split(":").pop()?.toUpperCase() ?? "";

// Trim a platform stop name to the station name as a fallback when the parent station record isn't
// in stopMap (e.g. "Southern Cross Station/Platform 1" → "Southern Cross Station").
const stationNameFrom = (name: string | undefined) =>
  (name ?? "")
    .split("/")[0]
    .replace(/\s+Platform.*$/i, "")
    .trim();

// Group boardable rail/regional platforms by parent_station, keeping multi-platform stations. Shared
// by the station hull (app/stations.tsx) and the stop layer (app/map/stops.tsx, to label station
// platforms as "Platform X" instead of repeating the station name). Rail-replacement bus stops are
// excluded by the mode test below — they carry the Replacement Bus mode, never a rail one — so they
// never widen a hull or count as platforms.
export function buildRailStations(
  stopMap: Map<string, Stop> | null | undefined,
): RailStation[] {
  if (!stopMap) return [];
  const groups = new Map<string, Stop[]>();
  stopMap.forEach((s) => {
    if (Number(s.locationType ?? 0) !== 0) return; // boardable stops only
    if (!s.parentStation || s.lat == null || s.lon == null) return;
    if (!(s.modes ?? []).some((m) => RAIL_MODES.has(m))) return;
    const list = groups.get(s.parentStation);
    if (list) list.push(s);
    else groups.set(s.parentStation, [s]);
  });
  const out: RailStation[] = [];
  for (const [id, stops] of groups) {
    if (stops.length < 2) continue;
    const name = stopMap.get(id)?.name || stationNameFrom(stops[0].name);
    out.push({ id, name, stops });
  }
  return out;
}

// Numeric order for a platform code, keeping "9" before "10". Codeless/alpha codes sort last.
function platformOrder(code: string | undefined): number {
  const n = parseInt(code ?? "", 10);
  return Number.isNaN(n) ? Number.MAX_SAFE_INTEGER : n;
}

/**
 * The child platforms of a parent station that carry a real platform_code, sorted by number.
 *
 * Callers use it to tell whether there are any before rendering a tab/section: many stations (e.g.
 * Southern Cross) have no per-platform codes in the feed, so they get no Platforms list.
 * Rail-replacement stops carry a bogus code ("Replacement bus") and are excluded.
 *
 * Here rather than beside the <Platforms /> component it was written for, because the search index
 * needs it and that index is now built on the server too — importing it from a .tsx would drag React
 * into a route handler.
 */
export function platformStops(stops: Stop[] | undefined): Stop[] {
  if (!stops) return [];
  return stops
    .filter((s) => !!s.platformCode && !isRailReplacementStop(s))
    .sort(
      (a, b) => platformOrder(a.platformCode) - platformOrder(b.platformCode),
    );
}
